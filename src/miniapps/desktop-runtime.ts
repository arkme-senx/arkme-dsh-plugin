// PARITY_SPEC: docs/feature-parity/miniapp-entity-platform.md
// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桌面端侧边栏对话上下文、mp.conversation.listCommonGroups 与 open_common_group 不透明令牌)
// PARITY_SPEC: docs/feature-parity/statistics-miniapp-platform.md (跨端对齐必读：官方即我统计小程序免弹窗授权、mp.data.stats.* 含 keywordRecords 与实时主题桥接)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：桌面端单一真相源布局适配器、mp.device.getInfo/getLayout/layout.changed 与宽屏注入)
// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/arko-desktop-delegation.md (跨端对齐必读：手机端主对话智能调度桌面端 Arko 与 arkme_miniapp_pull 契约)
// PARITY_SPEC: docs/feature-parity/miniapp-auto-audit.md (跨端对齐必读：桌面预览实时体验体检探针与深浅色主题切换)
import { ARKME_UI_CSS, ARKME_UI_SCRIPT } from './native-ui.generated.js'
import {
  MINIAPP_AUDIT_DARK_THEME,
  MINIAPP_AUDIT_LIGHT_THEME,
  buildDesktopAppShellBaselineCSS,
  buildLiveDomAuditEvaluatorSource,
  buildThemeVariablesCss,
} from './audit-probe.js'
import { auditMiniAppDirectory, type MiniAppAuditIssue } from './audit.js'
export { buildDesktopAppShellBaselineCSS }
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序通知桥接、原生按需授权与 launchParams 注入)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：resolve-install 透传平台能力支持与待升级列表)
// PARITY_SPEC: docs/feature-parity/miniapp-event-platform-desktop.md (跨端对齐必读：桌面端事件平台 16 项原语、event:* 权限隔离与原生确认门禁)
// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：官方系统小程序 trust_tier=system 验签、system_slug 解析、自动授权与 mp.systemAccount.* 安全门禁)
import { execFile } from 'node:child_process'
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto'
import type { LookupAddress } from 'node:dns'
import { lookup as dnsLookup } from 'node:dns/promises'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import {
  normalizePendingCapabilityUpgrades,
  type MiniAppCapabilityUpgradeOverview,
  type MiniAppPendingCapabilityUpgradeSummary,
  type MiniAppPlatformCapability,
  type MiniAppPlatformCapabilityStatus,
  type MiniAppPlatformCapabilityTier,
} from '../extensions/types.js'
export {
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
} from '../extensions/types.js'
export type {
  MiniAppCapabilityUpgradeOverview,
  MiniAppPendingCapabilityUpgradeSummary,
  MiniAppPlatformCapability,
  MiniAppPlatformCapabilityStatus,
  MiniAppPlatformCapabilityTier,
} from '../extensions/types.js'
import {
  resolveMiniAppTrustedSigningRings,
  type MiniAppTrustedSigningRings,
} from '../extensions/trusted-signing-keys.js'
import {
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  DESKTOP_MINIAPP_BRIDGE_VERSION,
  classifyMiniAppViewportSizeClass,
  isMiniAppAllOnlyGrantScope,
  MINIAPP_VIEWPORT_BREAKPOINTS,
  type DesktopMiniAppCommonGroupTarget,
  type DesktopMiniAppConversationContext,
  type MiniAppConversationKind,
  type MiniAppDisplayDeclaration,
  type MiniAppManifestV0,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRule,
  type MiniAppNotificationScheduleSpec,
  type MiniAppPrivacyTier,
  type MiniAppTrustTier,
} from './types.js'
import type { ArkmeSourceItem } from '../types.js'
import type { DesktopMiniAppChatArchiveBridge } from './chat-import-host-bridge.js'
import {
  SystemAccountBridgeError,
  type DesktopMiniAppSystemAccountBridge,
  type SystemAccountPreparedAction,
} from './system-account-host-bridge.js'
import type { MiniAppAuthedPost } from './publisher.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const SYSTEM_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/

function stableCanonicalJson(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v)}`).join(',')}}`
}
const SESSION_ID_RE = /^[a-f0-9]{24,64}$/
const SHA256_RE = /^[a-f0-9]{64}$/
const PROXIED_ARCHIVE_MEDIA_PATH_RE = /^_media\/(archive_[a-f0-9]{16,64})$/
const STRICT_ISOLATED_FORBIDDEN_SCOPES = new Set([
  'activity:write',
  'ai:complete',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'notification:send',
  'room:session',
  'room:state',
  'conversation:mount',
  'conversation:state',
  'storage:team',
  'hardware:team',
  'hardware:control',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])
export const MINIAPP_TASK_FORM_CODE_RE = /^[A-Za-z0-9_-]{4,64}$/
export const MINIAPP_TASK_FORM_PROD_ORIGIN = 'https://app.jotmo.cc'
export const MINIAPP_TASK_FORM_TEST_ORIGIN = 'https://jotmo-app.senguo.me'
export const MINIAPP_TRUSTED_TASK_FORM_URL_RE = /^https:\/\/(?:app\.jotmo\.cc|jotmo-app\.senguo\.me)\/f\/[A-Za-z0-9_-]{4,64}$/
const TASK_FORM_OPEN_RATE_LIMIT_MAX = 5
const TASK_FORM_OPEN_RATE_WINDOW_MS = 60_000

export function resolveMiniAppTaskFormUrl(code: unknown, environment: 'prod' | 'test' = 'prod'): string | null {
  if (typeof code !== 'string' || !MINIAPP_TASK_FORM_CODE_RE.test(code)) return null
  const origin = environment === 'test' ? MINIAPP_TASK_FORM_TEST_ORIGIN : MINIAPP_TASK_FORM_PROD_ORIGIN
  return `${origin}/f/${code}`
}

export function launchSystemBrowserUrl(
  url: string,
  options?: {
    platform?: NodeJS.Platform
    execCommand?: (file: string, args: readonly string[]) => Promise<void>
  },
): Promise<void> {
  const platform = options?.platform ?? process.platform
  const cmd = platform === 'darwin'
    ? { file: '/usr/bin/open', args: [url] as const }
    : platform === 'win32'
      ? { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] as const }
      : { file: 'xdg-open', args: [url] as const }
  if (options?.execCommand) {
    return options.execCommand(cmd.file, cmd.args)
  }
  return new Promise<void>((resolve, reject) => {
    execFile(cmd.file, [...cmd.args], { timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024 }, (error) => {
      if (error !== null) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

export function openTrustedTaskFormExternalUrl(
  url: string,
  options?: {
    platform?: NodeJS.Platform
    execCommand?: (file: string, args: readonly string[]) => Promise<void>
  },
): Promise<void> {
  if (!MINIAPP_TRUSTED_TASK_FORM_URL_RE.test(url)) {
    return Promise.reject(new Error('拒绝打开非受信任的收集表单 URL'))
  }
  return launchSystemBrowserUrl(url, options)
}
const MAX_ZIP_FILES = ARKME_MINIAPP_LIMITS.maxExtractedFiles
const MAX_ZIP_EXTRACTED_BYTES = ARKME_MINIAPP_LIMITS.maxExtractedBytes
const BATCH_CONFIRM_THRESHOLD = 5
const CONFIRMATION_TTL_MS = 60_000

export interface DesktopMiniAppRuntimeInvokeResult {
  ok: true
  result: unknown
}

export interface DesktopMiniAppRuntimeInvokeError {
  ok: false
  code: string
  message: string
  retry_after_ms?: number
}

export type DesktopMiniAppRuntimeInvoke = (
  body: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<DesktopMiniAppRuntimeInvokeResult | DesktopMiniAppRuntimeInvokeError>

export interface DesktopMiniAppGrantInput {
  scope: string
  range: 'created_by_app' | 'all' | 'topics' | 'room' | 'conversation' | 'selected_teams' | 'direct_only' | 'group_only' | 'selected_chats'
  allowed_topic_uids?: string[]
  allowed_chat_session_uids?: string[]
  /** Internal host-only numeric team IDs (stripped at host-api before returning to renderer). */
  allowed_team_ids?: number[]
  /** Opaque viewer-scoped teamRefs projected by host-api for renderer UI (never sent upstream). */
  allowedTeamRefs?: string[]
  /** Count of granted teams projected by host-api when range === 'selected_teams'. */
  allowedTeamCount?: number
}

export interface DesktopMiniAppConfirmationPrompt {
  token: string
  operation: string
  kind?: 'high_risk' | 'notification_permission'
  title: string
  summary: string
  reason?: string
  itemCount: number
  isDestructive: boolean
}

export interface DesktopMiniAppBridgeCallResult {
  requiresConfirmation?: true
  confirmation?: DesktopMiniAppConfirmationPrompt
  reply?: Record<string, unknown>
  session?: DesktopMiniAppSessionSummary
  /** Host-validated trusted URL (e.g. mp.ui.openTaskForm) for renderer window.open when host did not open it directly. */
  openUrl?: string
  /** Validated share code when host prefers mounting the task form inside the miniapp host's Arko floating window. */
  mountTaskFormCode?: string
  /** Signals the renderer host to refresh declarative Host Surfaces (e.g. avatar-menu device count). */
  refreshSurfaces?: true
  /** Signals the renderer host to navigate to the user's self file-transfer conversation. */
  openFileTransfer?: true
  /** Validated record UID when host handles mp.ui.openEvidence({ kind: 'record', uid }) via Desktop record detail drawer. */
  openEvidenceRecordUid?: string
  /** Resolved conversation source item when host handles mp.host.dispatchAction({ action: 'open_common_group' }). */
  openConversationSource?: ArkmeSourceItem
  /** Whether the host should dismiss/close the sidebar/sheet after handling a host action. */
  dismissAfterAction?: boolean
  /** Authoritative live host verdict for bound direct/group chat:read authorization (reflects sibling-session grant revocations immediately). */
  conversationChatReadAuthorized?: boolean
}

export interface DesktopMiniAppPullResult {
  extensionId: string
  version: string
  artifactSha256: string
  manifestSha256: string
  destDir: string
  files: string[]
  manifest: {
    name: string
    description: string
    version: string
    entry: string
    permissions: string[]
  }
}

export interface DesktopMiniAppOpenPolicy {
  policy_version: string
  mode: string
  reason?: string
  first_party_official?: boolean
  owner_private?: boolean
  redline_safe: boolean
  auto_grants?: DesktopMiniAppGrantInput[]
  deferred_scopes?: string[]
  prompt_scopes?: string[]
  grant_mode?: string
}

export type DesktopMiniAppOpenPlanMode = 'direct_open' | 'one_time_social' | 'single_card' | 'legacy'

export interface DesktopMiniAppSessionSummary {
  sessionId: string
  sourceKind: 'local' | 'cloud'
  extensionId: string
  name: string
  description: string
  version: string
  entry: string
  previewUrl: string
  trustTier?: MiniAppTrustTier
  systemSlug?: string
  privacyTier?: MiniAppPrivacyTier
  firstPartyOfficial?: boolean
  isPublic?: boolean
  openPolicy?: DesktopMiniAppOpenPolicy
  openPlanMode?: DesktopMiniAppOpenPlanMode
  singleCardSummary?: string
  singleCardUsesAI?: boolean
  singleCardHasHighSensitivity?: boolean
  singleCardDeferredScopes?: string[]
  singleCardBaseGrants?: DesktopMiniAppGrantInput[]
  singleCardPickerScopes?: string[]
  display?: MiniAppDisplayDeclaration
  storageSchemaVersion: number
  grantsConfirmed: boolean
  grantRevision?: number
  grantedPermissions: DesktopMiniAppGrantInput[]
  previouslyDeclaredScopes?: string[]
  priorDeclaredScopesUnknown?: boolean
  permissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  platformCapabilities?: MiniAppPlatformCapability[]
  pendingCapabilityUpgrades?: string[]
  staticAuditIssues?: MiniAppAuditIssue[]
  launchParams?: Record<string, string>
  conversationKind?: MiniAppConversationKind
  conversationTitleHint?: string
  /** Authoritative host verdict: whether this bound direct/group session currently holds confirmed chat:read covering the bound conversation. */
  conversationChatReadAuthorized?: boolean
  createdAt: number
}

interface PendingConfirmation {
  token: string
  sessionId: string
  userId?: number
  method: string
  payloadHash: string
  expiresAt: number
  preparedAction?: SystemAccountPreparedAction
}

interface DesktopMiniAppActiveVisit {
  visitId: string
  openedAtMs: number
  launchSource: string
}

interface DesktopMiniAppPendingEarlyClose {
  closedAtMs: number
  durationMs?: number
}

type DesktopMiniAppMetricAggMode = 'delta_sum' | 'count' | 'max' | 'last' | 'none'

const VALID_ACTIVITY_METRIC_AGG_MODES: ReadonlySet<DesktopMiniAppMetricAggMode> = new Set([
  'delta_sum',
  'count',
  'max',
  'last',
  'none',
])

function extractActivityMetricsRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw as Record<string, unknown>)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function extractActivityMetricAggRecord(raw: unknown): Record<string, DesktopMiniAppMetricAggMode> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, DesktopMiniAppMetricAggMode> = {}
  let count = 0
  for (const [rawKey, rawMode] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim()
    if (key === '' || typeof rawMode !== 'string' || !VALID_ACTIVITY_METRIC_AGG_MODES.has(rawMode as DesktopMiniAppMetricAggMode)) {
      continue
    }
    out[key] = rawMode as DesktopMiniAppMetricAggMode
    count += 1
  }
  return count > 0 ? out : undefined
}

function extractManifestActionMetricAgg(
  activitySpec: unknown,
): Record<string, Record<string, DesktopMiniAppMetricAggMode>> | undefined {
  if (!activitySpec || typeof activitySpec !== 'object' || Array.isArray(activitySpec)) return undefined
  const actions = (activitySpec as { actions?: unknown }).actions
  if (!Array.isArray(actions)) return undefined
  const out: Record<string, Record<string, DesktopMiniAppMetricAggMode>> = {}
  for (const item of actions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rawKind = (item as { kind?: unknown }).kind
    const kind = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : ''
    const metricsList = (item as { metrics?: unknown }).metrics
    if (!kind || !Array.isArray(metricsList)) continue
    const perAction: Record<string, DesktopMiniAppMetricAggMode> = {}
    for (const metricDef of metricsList) {
      if (!metricDef || typeof metricDef !== 'object' || Array.isArray(metricDef)) continue
      const key = typeof (metricDef as { key?: unknown }).key === 'string' ? (metricDef as { key: string }).key.trim() : ''
      const agg = typeof (metricDef as { agg?: unknown }).agg === 'string' ? (metricDef as { agg: string }).agg.trim().toLowerCase() : ''
      if (key && VALID_ACTIVITY_METRIC_AGG_MODES.has(agg as DesktopMiniAppMetricAggMode)) {
        perAction[key] = agg as DesktopMiniAppMetricAggMode
      }
    }
    if (Object.keys(perAction).length > 0) {
      out[kind] = perAction
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extractActivityTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= 8) break
  }
  return out.length > 0 ? out : undefined
}

function mergeActivityTags(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): string[] | undefined {
  if ((!first || first.length === 0) && (!second || second.length === 0)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of [first, second]) {
    if (!list) continue
    for (const item of list) {
      const trimmed = item.trim()
      if (trimmed === '' || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
      if (out.length >= 8) return out
    }
  }
  return out.length > 0 ? out : undefined
}

interface DesktopMiniAppActiveActivity {
  activityId: string
  visitId?: string
  kind: string
  operationKey?: string
  startedAtMs: number
  lastSeq: number
  totalActions: number
  ended: boolean
  explicitBegin: boolean
  summary?: string
  beginMetrics?: Record<string, unknown>
  beginMetricAgg?: Record<string, DesktopMiniAppMetricAggMode>
  beginTags?: string[]
}

export type { DesktopMiniAppConversationContext }

interface DesktopMiniAppSessionInternal extends DesktopMiniAppSessionSummary {
  rootDir: string
  webSha256: string
  installationId: string
  display?: MiniAppDisplayDeclaration
  shareRef?: string
  userId?: number
  launchSource: string
  conversationContext?: DesktopMiniAppConversationContext
  eventSpecVersion?: number
  manifestMetricAgg?: Record<string, DesktopMiniAppMetricAggMode>
  manifestActionMetricAgg?: Record<string, Record<string, DesktopMiniAppMetricAggMode>>
  activeVisits: Map<string, DesktopMiniAppActiveVisit>
  pendingEarlyCloses: Map<string, DesktopMiniAppPendingEarlyClose>
  closedVisitIds: Set<string>
  activeActivities: Map<string, DesktopMiniAppActiveActivity>
  latestActivityByVisit: Map<string, string>
  localKV: Map<string, string>
  localOnlyKV: Map<string, string>
  localCollections: Map<string, { collection: string; doc_id: string; version: number; seq: number; sort_key?: string | undefined; tags?: string[] | undefined; summary?: string | undefined; payload?: Record<string, unknown> | undefined; deleted: boolean; updated_at: number }>
  localCollectionSeq: number
  localNotifications: MiniAppNotificationRecord[]
  localNotificationRules: Map<string, MiniAppNotificationRule>
  notificationPromptDismissedInSession: boolean
  proxiedAvatars: Map<string, { data: Buffer; mimeType: string }>
  proxiedAvatarBytes: number
  proxiedAvatarHandles: Map<string, string>
  failedAvatarAt: Map<string, number>
  inFlightAvatars: Map<string, Promise<{ data: Buffer; mimeType: string } | null>>
  archiveMediaRefs: Map<string, { opaqueRef: string; filename?: string }>
  archiveMediaRefToToken: Map<string, string>
  archiveMediaControllers: Set<AbortController>
  lifecycleController: AbortController
  destroyed?: boolean
  taskFormOpenTimestamps: number[]
  commonGroupTokens: Map<string, DesktopMiniAppCommonGroupTarget>
  commonGroupTokenByUid: Map<string, string>
  commonGroupCursors: Map<string, string>
}

export interface DesktopMiniAppActivityReporter {
  recordMiniAppOpen(input: {
    extensionId: string
    targetName?: string
    sessionId?: string
    launchSource?: string
    version?: string
    sourceKind?: 'local' | 'cloud'
    userId?: number
  }): boolean
  recordMiniAppClose(input: {
    extensionId: string
    targetName?: string
    sessionId?: string
    durationMs?: number
    launchSource?: string
    version?: string
    sourceKind?: 'local' | 'cloud'
    userId?: number
    flushImmediately?: boolean
  }): boolean
  syncPolicy?(options?: { force?: boolean; signal?: AbortSignal }): Promise<{
    policy_epoch: number
    paused: boolean
    disabled_domains: string[]
    disabled_targets: string[]
  }>
  getPolicy?(): {
    policy_epoch: number
    paused: boolean
    disabled_domains: string[]
    disabled_targets: string[]
  }
  isRecordingAllowed?(domain: 'miniapp' | 'music' | 'notification' | 'app', targetId?: string): boolean
  recordMiniAppActivityAction?(input: {
    extensionId: string
    targetName?: string
    activityId: string
    activityKind: string
    seq: number
    kind: string
    actionKey?: string
    occurredAt?: number
    durationMs?: number
    summary?: string
    metrics?: Readonly<Record<string, unknown>>
    tags?: readonly string[]
    manifestVersion?: string
    eventSpecVersion?: number
    origin?: 'user' | 'agent' | 'background' | 'sync'
    userId?: number
    flushImmediately?: boolean
  }): boolean
  recordMiniAppActivitySummary?(input: {
    extensionId: string
    targetName?: string
    sessionId?: string
    launchSource?: string
    activityId: string
    parentActivityId?: string
    operationId?: string
    kind: string
    summary?: string
    durationMs?: number
    occurredAt?: number
    metrics?: Readonly<Record<string, unknown>>
    metricAgg?: Readonly<Record<string, 'delta_sum' | 'count' | 'max' | 'last' | 'none'>>
    tags?: readonly string[]
    manifestVersion?: string
    eventSpecVersion?: number
    origin?: 'user' | 'agent' | 'background' | 'sync'
    actionStreamRef?: {
      total_actions?: number
      max_seq?: number
      chunk_count?: number
      status?: 'complete' | 'syncing' | 'partial' | 'expired'
    }
    dedupeKey?: string
    userId?: number
    flushImmediately?: boolean
  }): boolean
  recordMiniAppStandaloneEvent?(input: {
    extensionId: string
    targetName?: string
    sessionId?: string
    launchSource?: string
    actionKey?: string
    kind: string
    summary?: string
    durationMs?: number
    occurredAt?: number
    metrics?: Readonly<Record<string, unknown>>
    metricAgg?: Readonly<Record<string, 'delta_sum' | 'count' | 'max' | 'last' | 'none'>>
    tags?: readonly string[]
    manifestVersion?: string
    eventSpecVersion?: number
    origin?: 'user' | 'agent' | 'background' | 'sync'
    dedupeKey?: string
    userId?: number
    flushImmediately?: boolean
  }): boolean
  flushActivityActions?(activityId?: string, signal?: AbortSignal): Promise<unknown>
  discardOpenActivityActions?(activityId: string): number
  flush?(signal?: AbortSignal): Promise<unknown>
}

export interface ArkmeDesktopMiniAppRuntimeOptions {
  extensionPost: MiniAppAuthedPost
  runtimeInvoke: DesktopMiniAppRuntimeInvoke
  currentUserId: () => Promise<number | undefined>
  /** DSH host web port — used ONLY for CSP `frame-ancestors`; preview server ALWAYS binds its own isolated port. */
  webPort: number
  /** JSON map or Record of trusted Ed25519 public keys (`signing_key_id -> base64/PEM`). */
  trustedSigningKeys?: string | Readonly<Record<string, string>>
  /** Optional dedicated system-tier Ed25519 public keys (`trust_tier="system"`). */
  systemTrustedSigningKeys?: string | Readonly<Record<string, string>>
  /** Optional dedicated official-tier Ed25519 public keys (`trust_tier="official"`). */
  officialTrustedSigningKeys?: string | Readonly<Record<string, string>>
  cacheDirectory?: string
  fetchImpl?: typeof fetch
  /** Optional custom avatar fetcher for proxying remote avatars into isolated loopback `_media/avatar_*` assets (defaults to an SSRF-safe built-in fetcher). */
  fetchAvatar?: (url: string, signal?: AbortSignal) => Promise<{ data: Buffer; mimeType: string } | null>
  /** Optional custom DNS resolver for avatar SSRF checks (defaults to `dns.lookup(hostname, { all: true, verbatim: true })`). */
  avatarDnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
  /** Optional HTTP/HTTPS request factory override for testing DNS-pinned avatar transport (defaults to `node:http` / `node:https`). */
  avatarPinnedTransport?: {
    httpRequest?: typeof http.request
    httpsRequest?: typeof https.request
  }
  /** Active Jotmo environment (`prod` -> `https://app.jotmo.cc`, `test` -> `https://jotmo-app.senguo.me`). */
  environment?: 'prod' | 'test'
  /** Optional host callback to open a validated trusted external URL (e.g. Electron shell / tests). */
  openExternalUrl?: (url: string) => void | Promise<void>
  /** Optional Personal Activity Ledger reporter for automatic miniapp.open / miniapp.close events. */
  activityLedger?: DesktopMiniAppActivityReporter
  /** Optional host bridge for official WeChat & DingTalk chat-import MiniApps. */
  chatArchiveBridge?: DesktopMiniAppChatArchiveBridge
  /** Optional local host provider for `mp.data.chat.stats` when bound to a conversation sidebar (mirrors iOS `localChatStatsProvider`; zero raw record ID exposure). */
  loadBoundConversationStats?: (
    input: {
      conversationContext: DesktopMiniAppConversationContext
      timezone: string
      timezoneOffsetMillis: number
      startDate?: string
      endDate?: string
    },
    signal?: AbortSignal,
  ) => Promise<{
    session_kind: 'direct' | 'group'
    message_count: number
    active_days: number
    mutual_active_days: number
    daily_data: Array<{ date: string; count: number }>
  }>
  /** Optional host bridge for verified `trust_tier="system"` `account-devices` System MiniApp. */
  systemAccountBridge?: DesktopMiniAppSystemAccountBridge
  /** Optional host callback resolving a verified common-group target into a navigable ArkmeSourceItem (personal or team-delegated). */
  resolveCommonGroupTarget?: (target: DesktopMiniAppCommonGroupTarget, signal?: AbortSignal) => Promise<ArkmeSourceItem>
  /** Bounded wait for flushing pending activity ledger events during `close()` (default 1500ms). */
  shutdownFlushTimeoutMs?: number
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

const METHOD_TO_OPERATION_ID: Record<string, string> = {
  'mp.ai.complete': 'aiComplete',
  'mp.data.topic.list': 'listRecordContainers',
  'mp.data.topic.resolve': 'resolveRecordContainers',
  'mp.data.record.query': 'queryRecordsTimeline',
  'mp.data.record.search': 'searchRecords',
  'mp.data.record.batchGet': 'batchGetRecords',
  'mp.data.record.create': 'createRecords',
  'mp.data.stats.summary': 'queryRecordStatsSummary',
  'mp.data.stats.activeTime': 'queryRecordStatsActiveTime',
  'mp.data.stats.longRecords': 'queryRecordStatsLongRecords',
  'mp.data.stats.keywords': 'queryRecordStatsKeywords',
  'mp.data.stats.keywordRecords': 'queryRecordStatsKeywordRecords',
  'mp.data.calendar.buckets': 'queryRecordCalendarBuckets',
  'mp.data.calendar.heat': 'queryRecordCalendarHeat',
  'mp.data.calendar.dayRecords': 'queryRecordCalendarDayRecords',
  'mp.data.calendar.firstRecord': 'queryRecordCalendarFirstRecord',
  'mp.data.location.query': 'queryRecordLocations',
  'mp.data.person.resolve': 'resolvePeople',
  'mp.data.recording.query': 'queryRecordings',
  'mp.data.recording.batchGet': 'batchGetRecordings',
  'mp.data.recording.transcript': 'queryRecordingTranscript',
  'mp.data.recording.summaries': 'queryRecordingSummaries',
  'mp.data.recording.summaryRead': 'readRecordingSummary',
  'mp.data.recording.resolveSpeakers': 'resolveRecordingSpeakers',
  'mp.data.call.query': 'queryCalls',
  'mp.data.call.batchGet': 'batchGetCalls',
  'mp.data.call.transcript': 'queryCallTranscript',
  'mp.data.chat.listConversations': 'listChatConversations',
  'mp.data.chat.queryConversations': 'queryChatConversations',
  'mp.data.chat.resolveConversations': 'resolveChatConversations',
  'mp.data.chat.queryMessages': 'queryChatMessages',
  'mp.data.chat.searchMessages': 'searchChatMessages',
  'mp.data.chat.batchGetMessages': 'batchGetChatMessages',
  'mp.data.chat.readContext': 'readChatMessageContext',
  'mp.data.chat.listMembers': 'listChatMembers',
  'mp.data.chat.listMessageSources': 'listChatMessageSources',
  'mp.data.chat.readMessageChanges': 'readChatMessageChanges',
  'mp.data.chat.readMessageContent': 'readChatMessageContent',
  'mp.data.chat.stats': 'queryChatSessionStats',
  'mp.data.chat.analysis.capabilities': 'getChatAnalysisCapabilities',
  'mp.data.chat.activity.query': 'queryChatActivity',
  'mp.data.chat.activity.participants': 'listChatActivityParticipants',
  'mp.data.chat.activity.messages': 'queryChatActivityMessages',
  'mp.data.chat.words.state': 'getChatWordsState',
  'mp.data.chat.words.create': 'createChatWordsAnalysis',
  'mp.data.chat.words.participants': 'listChatWordsParticipants',
  'mp.data.chat.words.messages': 'queryChatWordsMessages',
  'mp.data.anniversary.home.get': 'getAnniversaryHome',
  'mp.data.anniversary.detail.get': 'getAnniversaryDetail',
  'mp.data.anniversary.evidence.open': 'openAnniversaryEvidence',
  'mp.data.anniversary.models.get': 'getAnniversaryModels',
  'mp.data.anniversary.progress.get': 'getAnniversaryProgress',
  'mp.data.anniversary.candidate.confirm': 'confirmAnniversaryCandidate',
  'mp.data.anniversary.candidate.dismiss': 'dismissAnniversaryCandidate',
  'mp.data.anniversary.item.create': 'createManualAnniversary',
  'mp.data.anniversary.item.delete': 'deleteSavedAnniversary',
  'mp.data.anniversary.analysis.refresh': 'refreshAnniversaryAnalysis',
  'mp.data.anniversary.analysis.stop': 'stopAnniversaryAnalysis',
  'mp.data.anniversary.model.activate': 'activateAnniversaryModel',
  'mp.data.dayReview.capabilities': 'getDayReviewCapabilities',
  'mp.data.dayReview.monthStatus': 'getDayReviewMonthStatus',
  'mp.data.dayReview.state': 'getDayReviewState',
  'mp.data.dayReview.result': 'getDayReviewResult',
  'mp.data.dayReview.models': 'getDayReviewModels',
  'mp.data.dayReview.prompts': 'getDayReviewPrompts',
  'mp.data.dayReview.source': 'getDayReviewSource',
  'mp.data.dayReview.evidence': 'getDayReviewEvidence',
  'mp.data.dayReview.create': 'createDayReview',
  'mp.data.dayReview.resume': 'resumeDayReview',
  'mp.data.arrangement.query': 'queryArrangements',
  'mp.data.arrangement.batchGet': 'batchGetArrangements',
  'mp.data.arrangement.create': 'createArrangements',
  'mp.data.arrangement.update': 'updateArrangements',
  'mp.data.arrangement.transition': 'transitionArrangements',
  'mp.data.arrangement.delete': 'deleteArrangements',
  'mp.data.event.catalog.list': 'listEventCatalog',
  'mp.data.event.stream.query': 'queryEventStream',
  'mp.data.event.detail.get': 'getEventDetail',
  'mp.data.event.note.create': 'createEventNote',
  'mp.data.event.record.feedback': 'submitEventRecordFeedback',
  'mp.data.event.subscription.set': 'setEventSubscription',
  'mp.data.event.rule.draft': 'draftCustomEventRule',
  'mp.data.event.rule.confirm': 'confirmCustomEventRule',
  'mp.data.event.rule.update': 'updateCustomEventRule',
  'mp.data.event.rule.delete': 'deleteCustomEventRule',
  'mp.data.event.settings.getSourceScope': 'getEventSourceScope',
  'mp.data.event.settings.setSourceScope': 'setEventSourceScope',
  'mp.data.event.model.list': 'listEventModels',
  'mp.data.event.model.mutate': 'mutateEventModel',
  'mp.data.event.process.trigger': 'triggerEventProcess',
  'mp.data.event.process.recalibrate': 'recalibrateEvents',
  'mp.data.entity.home.page': 'queryEntityHomePage',
  'mp.data.entity.detail.get': 'getEntityDetail',
  'mp.data.entity.records.list': 'listEntityRecords',
  'mp.data.entity.cleanup.overview': 'getEntityCleanupOverview',
  'mp.data.entity.cleanup.scanStatus': 'getEntityCleanupScanStatus',
  'mp.data.entity.cleanup.items': 'listEntityCleanupItems',
  'mp.data.entity.update': 'updateEntity',
  'mp.data.entity.delete': 'deleteEntity',
  'mp.data.entity.cleanup.scanStart': 'startEntityCleanupScan',
  'mp.data.entity.cleanup.applyReversible': 'applyEntityCleanupReversible',
  'mp.data.entity.cleanup.mergeDuplicates': 'mergeEntityDuplicates',
  'mp.data.entity.cleanup.rollback': 'rollbackEntityCleanup',
  'mp.data.teamAgent.query': 'queryTeamAgent',
  'mp.data.teamAgent.mutate': 'mutateTeamAgent',
  'mp.data.teamAgent.manage': 'manageTeamAgent',
  'mp.data.teamIntake.query': 'queryTeamIntake',
  'mp.data.teamIntake.mutate': 'mutateTeamIntake',
  'mp.data.teamIntake.manage': 'manageTeamIntake',
  'mp.data.contacts.query': 'queryContacts',
  'mp.data.contacts.mutate': 'mutateContacts',
  'mp.data.mail.query': 'queryMail',
  'mp.data.mail.mutate': 'mutateMail',
  'mp.data.dingtalkArchive.bindQuery': 'queryDingtalkBind',
  'mp.data.dingtalkArchive.bindMutate': 'mutateDingtalkBind',
  'mp.data.dingtalkArchive.boundQuery': 'queryDingtalkBound',
  'mp.data.dingtalkArchive.boundMutate': 'mutateDingtalkBound',
  'mp.data.wechatImport.query': 'queryWechatImport',
  'mp.data.wechatImport.manage': 'manageWechatImport',
  'mp.data.dingtalkArchive.query': 'queryDingtalkArchive',
  'mp.data.dingtalkArchive.manage': 'manageDingtalkArchive',
  'mp.notification.send': 'sendMiniAppNotification',
  'mp.notification.schedule.upsert': 'upsertMiniAppNotificationRule',
  'mp.notification.schedule.list': 'listMiniAppNotificationRules',
  'mp.notification.schedule.delete': 'deleteMiniAppNotificationRule',
  'mp.notification.history': 'listMiniAppNotificationHistory',
}

const METHOD_TO_REQUIRED_SCOPE: Record<string, string> = {
  'mp.storage.get': 'storage:private',
  'mp.storage.set': 'storage:private',
  'mp.storage.remove': 'storage:private',
  'mp.storage.listKeys': 'storage:private',
  'mp.storage.getMeta': 'storage:private',
  'mp.storage.commitMigration': 'storage:private',
  'mp.collection.upsert': 'storage:private',
  'mp.collection.delete': 'storage:private',
  'mp.collection.query': 'storage:private',
  'mp.collection.sync': 'storage:private',
  'mp.collection.beginMigration': 'storage:private',
  'mp.collection.commitMigration': 'storage:private',
  'mp.collection.abortMigration': 'storage:private',
  'mp.teamCollection.upsert': 'storage:team',
  'mp.teamCollection.delete': 'storage:team',
  'mp.teamCollection.query': 'storage:team',
  'mp.teamCollection.sync': 'storage:team',
  'mp.media.pickImage': 'media:pick',
  'mp.media.pickVideo': 'media:pick',
  'mp.media.takePhoto': 'media:camera',
  'mp.media.scanCode': 'media:camera',
  'mp.media.recordAudio': 'media:microphone',
  'mp.ai.complete': 'ai:complete',
  'mp.data.topic.list': 'topic:read',
  'mp.data.topic.resolve': 'topic:read',
  'mp.data.record.query': 'record:read',
  'mp.data.record.search': 'record:read',
  'mp.data.record.batchGet': 'record:read',
  'mp.data.record.create': 'record:write',
  'mp.data.stats.summary': 'record:read',
  'mp.data.stats.activeTime': 'record:read',
  'mp.data.stats.longRecords': 'record:read',
  'mp.data.stats.keywords': 'record:read',
  'mp.data.stats.keywordRecords': 'record:read',
  'mp.data.calendar.buckets': 'record:read',
  'mp.data.calendar.heat': 'record:read',
  'mp.data.calendar.dayRecords': 'record:read',
  'mp.data.calendar.firstRecord': 'record:read',
  'mp.data.location.query': 'record:read',
  'mp.data.person.resolve': 'person:read',
  'mp.data.recording.query': 'recording:read',
  'mp.data.recording.batchGet': 'recording:read',
  'mp.data.recording.transcript': 'recording:read',
  'mp.data.recording.summaries': 'recording:read',
  'mp.data.recording.summaryRead': 'recording:read',
  'mp.data.recording.resolveSpeakers': 'recording:read',
  'mp.data.call.query': 'call:read',
  'mp.data.call.batchGet': 'call:read',
  'mp.data.call.transcript': 'call:read',
  'mp.data.chat.listConversations': 'chat:read',
  'mp.data.chat.queryConversations': 'chat:read',
  'mp.data.chat.resolveConversations': 'chat:read',
  'mp.data.chat.queryMessages': 'chat:read',
  'mp.data.chat.searchMessages': 'chat:read',
  'mp.data.chat.batchGetMessages': 'chat:read',
  'mp.data.chat.readContext': 'chat:read',
  'mp.data.chat.listMembers': 'chat:read',
  'mp.data.chat.listMessageSources': 'chat:read',
  'mp.data.chat.readMessageChanges': 'chat:read',
  'mp.data.chat.readMessageContent': 'chat:read',
  'mp.data.chat.stats': 'chat:read',
  'mp.data.chat.analysis.capabilities': 'chat:read',
  'mp.data.chat.activity.query': 'chat:read',
  'mp.data.chat.activity.participants': 'chat:read',
  'mp.data.chat.activity.messages': 'chat:read',
  'mp.data.chat.words.state': 'chat:read',
  'mp.data.chat.words.create': 'chat:read',
  'mp.data.chat.words.participants': 'chat:read',
  'mp.data.chat.words.messages': 'chat:read',
  'mp.data.anniversary.home.get': 'anniversary:read',
  'mp.data.anniversary.detail.get': 'anniversary:read',
  'mp.data.anniversary.evidence.open': 'anniversary:read',
  'mp.data.anniversary.models.get': 'anniversary:read',
  'mp.data.anniversary.progress.get': 'anniversary:read',
  'mp.data.anniversary.candidate.confirm': 'anniversary:write',
  'mp.data.anniversary.candidate.dismiss': 'anniversary:write',
  'mp.data.anniversary.item.create': 'anniversary:write',
  'mp.data.anniversary.item.delete': 'anniversary:write',
  'mp.data.anniversary.analysis.refresh': 'anniversary:manage',
  'mp.data.anniversary.analysis.stop': 'anniversary:manage',
  'mp.data.anniversary.model.activate': 'anniversary:manage',
  'mp.data.dayReview.capabilities': 'day_review:read',
  'mp.data.dayReview.monthStatus': 'day_review:read',
  'mp.data.dayReview.state': 'day_review:read',
  'mp.data.dayReview.result': 'day_review:read',
  'mp.data.dayReview.models': 'day_review:read',
  'mp.data.dayReview.prompts': 'day_review:read',
  'mp.data.dayReview.source': 'day_review:read',
  'mp.data.dayReview.evidence': 'day_review:read',
  'mp.data.dayReview.create': 'day_review:write',
  'mp.data.dayReview.resume': 'day_review:write',
  'mp.data.arrangement.query': 'arrangement:read',
  'mp.data.arrangement.batchGet': 'arrangement:read',
  'mp.data.arrangement.create': 'arrangement:write',
  'mp.data.arrangement.update': 'arrangement:write',
  'mp.data.arrangement.transition': 'arrangement:write',
  'mp.data.arrangement.delete': 'arrangement:delete',
  'mp.data.event.catalog.list': 'event:read',
  'mp.data.event.stream.query': 'event:read',
  'mp.data.event.detail.get': 'event:read',
  'mp.data.event.note.create': 'event:write',
  'mp.data.event.record.feedback': 'event:write',
  'mp.data.event.subscription.set': 'event:write',
  'mp.data.event.rule.draft': 'event:write',
  'mp.data.event.rule.confirm': 'event:write',
  'mp.data.event.rule.update': 'event:write',
  'mp.data.event.rule.delete': 'event:write',
  'mp.data.event.settings.getSourceScope': 'event:manage',
  'mp.data.event.settings.setSourceScope': 'event:manage',
  'mp.data.event.model.list': 'event:manage',
  'mp.data.event.model.mutate': 'event:manage',
  'mp.data.event.process.trigger': 'event:manage',
  'mp.data.event.process.recalibrate': 'event:manage',
  'mp.data.entity.home.page': 'entity:read',
  'mp.data.entity.detail.get': 'entity:read',
  'mp.data.entity.records.list': 'entity:read',
  'mp.data.entity.cleanup.overview': 'entity:read',
  'mp.data.entity.cleanup.scanStatus': 'entity:read',
  'mp.data.entity.cleanup.items': 'entity:read',
  'mp.data.entity.update': 'entity:write',
  'mp.data.entity.delete': 'entity:write',
  'mp.data.entity.cleanup.scanStart': 'entity:manage',
  'mp.data.entity.cleanup.applyReversible': 'entity:manage',
  'mp.data.entity.cleanup.mergeDuplicates': 'entity:manage',
  'mp.data.entity.cleanup.rollback': 'entity:manage',
  'mp.data.teamAgent.query': 'team_agent:read',
  'mp.data.teamAgent.mutate': 'team_agent:write',
  'mp.data.teamAgent.manage': 'team_agent:manage',
  'mp.data.teamIntake.query': 'team_intake:read',
  'mp.data.teamIntake.mutate': 'team_intake:write',
  'mp.data.teamIntake.manage': 'team_intake:manage',
  'mp.data.contacts.query': 'system:contacts',
  'mp.data.contacts.mutate': 'system:contacts',
  'mp.data.mail.query': 'system:mail',
  'mp.data.mail.mutate': 'system:mail',
  'mp.data.dingtalkArchive.bindQuery': 'dingtalk_archive:bind',
  'mp.data.dingtalkArchive.bindMutate': 'dingtalk_archive:bind',
  'mp.data.dingtalkArchive.boundQuery': 'dingtalk_archive:bound_read',
  'mp.data.dingtalkArchive.boundMutate': 'dingtalk_archive:bound_read',
  'mp.data.wechatImport.query': 'wechat_import:read',
  'mp.data.wechatImport.manage': 'wechat_import:manage',
  'mp.data.dingtalkArchive.query': 'dingtalk_archive:read',
  'mp.data.dingtalkArchive.manage': 'dingtalk_archive:manage',
  'mp.notification.send': 'notification:send',
  'mp.notification.schedule.upsert': 'notification:send',
  'mp.notification.schedule.list': 'notification:send',
  'mp.notification.schedule.delete': 'notification:send',
  'mp.notification.history': 'notification:send',
  'mp.systemAccount.getSnapshot': 'system:account.devices',
  'mp.systemAccount.controlDesktop': 'system:account.devices',
  'mp.systemAccount.setDesktopMute': 'system:account.devices',
  'mp.systemAccount.logoutDevice': 'system:account.devices',
  'mp.systemAccount.logoutDevicesBatch': 'system:account.devices',
  'mp.systemAccount.forgetDevice': 'system:account.devices',
  'mp.systemAccount.forgetDevicesBatch': 'system:account.devices',
  'mp.systemAccount.revokeExternalCredential': 'system:account.devices',
  'mp.systemAccount.listAccessAudit': 'system:account.devices',
  'mp.systemAccount.listEvents': 'system:account.devices',
  'mp.systemAccount.listTrusted': 'system:account.devices',
  'mp.systemAccount.openFileTransfer': 'system:account.devices',
}

const DESKTOP_UNSUPPORTED_MEDIA_MESSAGES: Record<string, string> = {
  'mp.media.pickImage': '桌面端预览暂不支持系统相册选图（mp.media.pickImage），请在即我 iOS App 真机体验',
  'mp.media.pickVideo': '桌面端预览暂不支持系统视频选取（mp.media.pickVideo），请在即我 iOS App 真机体验',
  'mp.media.takePhoto': '桌面端预览不支持移动端相机拍照（mp.media.takePhoto），请在即我 iOS App 真机体验',
  'mp.media.recordAudio': '桌面端预览不支持移动端语音录制与转写（mp.media.recordAudio），请在即我 iOS App 真机体验',
  'mp.media.scanCode': '桌面端预览不支持移动端扫码（mp.media.scanCode），请在即我 iOS App 真机体验',
}

/** Official first-party MiniApps verified by Ed25519 signature that auto-confirm strictly allowlisted default_range grants on first open. */
const OFFICIAL_AUTO_GRANT_MINIAPP_IDS: ReadonlySet<string> = new Set([
  'mp-9988b4abbde24a98abe4bf97c6403b73', // 即我统计 (team_id=2)
])

/** Official first-party conversation tool MiniApps (team_id=2, verified by Ed25519 signature) auto-confirming chat:read default_range on first open. */
const OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS: ReadonlySet<string> = new Set([
  'mp-ed1a7c71e6d94147aa2b65e903ce38ae', // 对话日历 (PROD)
  'mp-80db86f1f9af4a31b0e0b5effd508996', // 对话日历 (TEST uid=2)
  'mp-789e3f45f7a147d2bde12386dafde325', // 对话统计 (TEST uid=2)
])

const ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES: ReadonlySet<string> = new Set([
  'chat:read',
  'conversation:mount',
  'activity:write',
])

const ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'activity:write',
])

const DESKTOP_CROSS_BOUNDARY_EGRESS_SCOPES: ReadonlySet<string> = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
  'hardware:team',
  'hardware:control',
  'net:bff',
  'dingtalk_archive:bind',
])

const DESKTOP_PERSONAL_DATA_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'record:write',
  'topic:read',
  'quick_note:read',
  'quick_note:write',
  'arrangement:read',
  'arrangement:write',
  'arrangement:delete',
  'person:read',
  'event:read',
  'event:write',
  'event:manage',
  'anniversary:read',
  'anniversary:write',
  'anniversary:manage',
  'day_review:read',
  'day_review:write',
  'entity:read',
  'entity:write',
  'entity:manage',
  'recording:read',
  'call:read',
  'chat:read',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
])

const DESKTOP_L1_SANDBOX_SCOPES: ReadonlySet<string> = new Set([
  'storage:private',
  'activity:write',
  'ai:complete',
  'room:session',
  'room:state',
  'conversation:mount',
  'conversation:state',
])

const DESKTOP_L2_STANDARD_READ_ONLY_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'topic:read',
  'arrangement:read',
  'quick_note:read',
  'person:read',
  'event:read',
  'anniversary:read',
  'day_review:read',
  'entity:read',
])

const DESKTOP_AI_SCOPES: ReadonlySet<string> = new Set([
  'ai:complete',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
])

const DESKTOP_BASELINE_AI_SLOTS: ReadonlySet<string> = new Set([
  'text.fast',
  'text.balanced',
  'text.reasoning',
])

const DESKTOP_L4_PROMPT_SCOPES: ReadonlySet<string> = new Set([
  'hardware:team',
  'hardware:control',
  'net:bff',
  'dingtalk_archive:bind',
])

const DESKTOP_TEAM_CONTEXT_BINDABLE_SCOPES: ReadonlySet<string> = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

const DESKTOP_HIGH_SENSITIVITY_SCOPES: ReadonlySet<string> = new Set([
  'chat:read',
  'recording:read',
  'call:read',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
  'dingtalk_archive:bound_read',
  'dingtalk_archive:bind',
])

const DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES: ReadonlySet<string> = new Set([
  'pipeline:run',
  'notification:send',
  'dingtalk_archive:bind',
])

export function hasDesktopCrossBoundaryCoexistenceConflict(scopes: Iterable<string>): boolean {
  let hasCross = false
  let hasNonBindCross = false
  let hasPersonal = false
  let hasBoundRead = false
  for (const raw of scopes) {
    const sc = raw.trim()
    if (sc === 'dingtalk_archive:bound_read') hasBoundRead = true
    if (DESKTOP_CROSS_BOUNDARY_EGRESS_SCOPES.has(sc)) {
      hasCross = true
      if (sc !== 'dingtalk_archive:bind') hasNonBindCross = true
    }
    if (DESKTOP_PERSONAL_DATA_SCOPES.has(sc)) hasPersonal = true
    if ((hasCross && hasPersonal) || (hasBoundRead && hasNonBindCross)) return true
  }
  return false
}

function computeDesktopEffectiveGrantMode(
  grants: readonly DesktopMiniAppGrantInput[],
  permissions: DesktopMiniAppSessionSummary['permissions'],
  privacyTier?: MiniAppPrivacyTier,
): 'provisional' | undefined {
  const grantedScopes = new Set(grants.map((g) => g.scope.trim()))
  for (const p of permissions) {
    if (!p.required) continue
    if (privacyTier === 'strict_isolated' && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
    if (!grantedScopes.has(p.scope)) {
      return 'provisional'
    }
  }
  return undefined
}

function extractManifestAISlots(manifest: Partial<MiniAppManifestV0>): string[] {
  const raw = manifest as Record<string, unknown>
  const out: string[] = []
  if (raw.ai && typeof raw.ai === 'object' && !Array.isArray(raw.ai)) {
    const aiObj = raw.ai as Record<string, unknown>
    for (const key of ['required_slots', 'optional_slots'] as const) {
      const list = aiObj[key]
      if (Array.isArray(list)) {
        for (const item of list) {
          if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
        }
      }
    }
  }
  if (Array.isArray(raw.ai_slots)) {
    for (const item of raw.ai_slots) {
      if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
    }
  }
  return out
}

function buildDesktopPlainLanguageSummary(
  appName: string,
  scopes: readonly string[],
  usesAI: boolean,
): string {
  const readLabels: string[] = []
  const writeLabels: string[] = []
  const highSensLabels: string[] = []
  const teamLabels: string[] = []
  const pushUnique = (arr: string[], label: string) => {
    if (!arr.includes(label)) arr.push(label)
  }
  for (const sc of scopes) {
    switch (sc) {
      case 'record:read':
      case 'quick_note:read':
        pushUnique(readLabels, '快记')
        break
      case 'record:write':
      case 'quick_note:write':
        pushUnique(writeLabels, '创建或更新快记')
        break
      case 'arrangement:read':
        pushUnique(readLabels, '日程安排')
        break
      case 'arrangement:write':
      case 'arrangement:delete':
        pushUnique(writeLabels, '管理日程安排')
        break
      case 'topic:read':
        pushUnique(readLabels, '非私密主题')
        break
      case 'person:read':
        pushUnique(readLabels, '人物关系')
        break
      case 'event:read':
        pushUnique(readLabels, '事件订阅')
        break
      case 'event:write':
      case 'event:manage':
        pushUnique(writeLabels, '管理事件订阅')
        break
      case 'anniversary:read':
        pushUnique(readLabels, '纪念日')
        break
      case 'anniversary:write':
      case 'anniversary:manage':
        pushUnique(writeLabels, '管理纪念日')
        break
      case 'day_review:read':
        pushUnique(readLabels, '每日复盘')
        break
      case 'day_review:write':
        pushUnique(writeLabels, '更新每日复盘')
        break
      case 'entity:read':
        pushUnique(readLabels, '实体档案')
        break
      case 'entity:write':
      case 'entity:manage':
        pushUnique(writeLabels, '管理实体档案')
        break
      case 'chat:read':
        pushUnique(highSensLabels, '指定聊天记录')
        break
      case 'recording:read':
        pushUnique(highSensLabels, '录音与转写')
        break
      case 'call:read':
        pushUnique(highSensLabels, '通话记录')
        break
      case 'wechat_import:read':
      case 'wechat_import:manage':
        pushUnique(highSensLabels, '微信导入数据')
        break
      case 'dingtalk_archive:read':
      case 'dingtalk_archive:manage':
      case 'dingtalk_archive:bound_read':
        pushUnique(highSensLabels, '钉钉聊天存档')
        break
      case 'dingtalk_archive:bind':
        pushUnique(teamLabels, '向指定联系人共享绑定存档')
        break
      case 'storage:team':
      case 'team_agent:read':
      case 'team_agent:write':
      case 'team_agent:manage':
        pushUnique(teamLabels, '访问所选团队协作空间与任务')
        break
      case 'team_intake:read':
      case 'team_intake:write':
      case 'team_intake:manage':
        pushUnique(teamLabels, '访问并协作处理所选团队需求与知识库')
        break
      case 'hardware:team':
      case 'hardware:control':
        pushUnique(teamLabels, '查看或控制所选团队智能硬件')
        break
      case 'net:bff':
        pushUnique(teamLabels, '连接官方业务服务接口')
        break
      case 'pipeline:run':
        pushUnique(writeLabels, '在后台自动运行数据加工管线')
        break
      default:
        break
    }
  }
  const clauses: string[] = []
  if (readLabels.length > 0) clauses.push(`读取你的${readLabels.join('、')}`)
  if (highSensLabels.length > 0) clauses.push(`访问高敏数据（${highSensLabels.join('、')}）`)
  if (writeLabels.length > 0) clauses.push(writeLabels.join('、'))
  if (teamLabels.length > 0) clauses.push(teamLabels.join('、'))
  if (usesAI) clauses.push('结合你配置的 AI 模型进行分析或生成')
  if (clauses.length === 0) {
    return `「${appName}」将在离线沙箱中运行，仅使用本小程序自身所需的局部能力。`
  }
  return `为提供核心体验，「${appName}」需要${clauses.join('，并')}。`
}

interface VerifiedDesktopOpenPolicyPlan {
  planMode: DesktopMiniAppOpenPlanMode
  autoGrants?: DesktopMiniAppGrantInput[]
  grantMode?: 'provisional'
  singleCardSummary?: string
  singleCardUsesAI?: boolean
  singleCardHasHighSensitivity?: boolean
  singleCardDeferredScopes?: string[]
  singleCardBaseGrants?: DesktopMiniAppGrantInput[]
  singleCardPickerScopes?: string[]
}

function normalizeServerOpenPolicy(raw: unknown): DesktopMiniAppOpenPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const policyVersion = typeof obj.policy_version === 'string' ? obj.policy_version.trim() : ''
  const mode = typeof obj.mode === 'string' ? obj.mode.trim() : ''
  if (!policyVersion || !mode) return undefined
  const autoGrants: DesktopMiniAppGrantInput[] = []
  if (Array.isArray(obj.auto_grants)) {
    for (const item of obj.auto_grants) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const g = item as Record<string, unknown>
      const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
      const range = typeof g.range === 'string' ? g.range.trim() : ''
      if (!scope || !range) continue
      const allowedTopics = Array.isArray(g.allowed_topic_uids)
        ? g.allowed_topic_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : undefined
      const allowedChatUids = Array.isArray(g.allowed_chat_session_uids)
        ? g.allowed_chat_session_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : undefined
      const allowedTeamIds = Array.isArray(g.allowed_team_ids)
        ? sanitizeAllowedTeamIds(g.allowed_team_ids)
        : undefined
      autoGrants.push({
        scope,
        range: range as DesktopMiniAppGrantInput['range'],
        ...(allowedTopics && allowedTopics.length > 0 ? { allowed_topic_uids: allowedTopics } : {}),
        ...(allowedChatUids && allowedChatUids.length > 0 ? { allowed_chat_session_uids: allowedChatUids } : {}),
        ...(allowedTeamIds && allowedTeamIds.length > 0 ? { allowed_team_ids: allowedTeamIds } : {}),
      })
    }
  }
  const strList = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim())
      : undefined
  const deferredScopes = strList(obj.deferred_scopes)
  const promptScopes = strList(obj.prompt_scopes)
  return {
    policy_version: policyVersion,
    mode,
    ...(typeof obj.reason === 'string' && obj.reason.trim() !== '' ? { reason: obj.reason.trim() } : {}),
    ...(obj.first_party_official === true ? { first_party_official: true } : {}),
    ...(obj.owner_private === true ? { owner_private: true } : {}),
    redline_safe: obj.redline_safe === true,
    ...(autoGrants.length > 0 ? { auto_grants: autoGrants } : {}),
    ...(deferredScopes && deferredScopes.length > 0 ? { deferred_scopes: deferredScopes } : {}),
    ...(promptScopes && promptScopes.length > 0 ? { prompt_scopes: promptScopes } : {}),
    ...(typeof obj.grant_mode === 'string' && obj.grant_mode.trim() !== '' ? { grant_mode: obj.grant_mode.trim() } : {}),
  }
}

function validateAndCanonicalizeDesktopGrants(
  grants: DesktopMiniAppGrantInput[],
  declaredSet: Set<string>,
  privacyTier?: MiniAppPrivacyTier,
): DesktopMiniAppGrantInput[] | null {
  const isStrictIsolated = privacyTier === 'strict_isolated'
  const seen = new Set<string>()
  const canonical: DesktopMiniAppGrantInput[] = []
  for (const g of grants) {
    const scope = String(g.scope ?? '').trim()
    if (!scope || !declaredSet.has(scope) || seen.has(scope)) return null
    if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(scope)) return null
    seen.add(scope)

    const hasTopics = Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
    const hasTeams = Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0
    const hasChats = Array.isArray(g.allowed_chat_session_uids) && g.allowed_chat_session_uids.length > 0

    if (isDesktopAllOnlyGrantScope(scope)) {
      if (g.range !== 'all' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'all' })
      continue
    }
    if (isDesktopTeamRangeGrantScope(scope)) {
      if (hasTopics || hasChats) return null
      if (g.range === 'all') {
        if (hasTeams) return null
        canonical.push({ scope, range: 'all' })
        continue
      }
      if (g.range === 'selected_teams') {
        const teamIds = sanitizeAllowedTeamIds(g.allowed_team_ids)
        if (!teamIds) return null
        canonical.push({ scope, range: 'selected_teams', allowed_team_ids: teamIds })
        continue
      }
      return null
    }
    if (isDesktopChatReadGrantScope(scope)) {
      if (hasTopics || hasTeams || !DESKTOP_CHAT_RANGE_VALUES.has(g.range)) return null
      if (g.range === 'selected_chats') {
        const chatUids = sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids)
        if (!chatUids) return null
        canonical.push({ scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
        continue
      }
      if (hasChats) return null
      canonical.push({ scope, range: g.range })
      continue
    }
    if (scope === 'room:session' || scope === 'room:state') {
      if (g.range !== 'room' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'room' })
      continue
    }
    if (scope === 'conversation:mount' || scope === 'conversation:state') {
      if (g.range !== 'conversation' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'conversation' })
      continue
    }
    if (scope === 'storage:private') {
      if (g.range !== 'created_by_app' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'created_by_app' })
      continue
    }
    if (hasTeams || hasChats) return null
    if (g.range === 'topics') {
      if (!hasTopics) return null
      const topicUids = Array.from(
        new Set(
          (g.allowed_topic_uids ?? [])
            .map((t) => String(t).trim())
            .filter((t) => t.length > 0),
        ),
      )
      if (topicUids.length === 0) return null
      canonical.push({ scope, range: 'topics', allowed_topic_uids: topicUids })
      continue
    }
    if (g.range !== 'all' && g.range !== 'created_by_app') return null
    if (hasTopics) return null
    canonical.push({ scope, range: g.range })
  }

  const intakeRead = canonical.find((g) => g.scope === 'team_intake:read')
  if (
    canonical.some((g) => g.scope === 'team_intake:write' || g.scope === 'team_intake:manage') &&
    !intakeRead
  ) {
    return null
  }
  if (canonical.some((g) => teamIntakeGrantExceedsRead(g, intakeRead))) {
    return null
  }
  const hasWechat = seen.has('wechat_import:read') || seen.has('wechat_import:manage')
  const hasDing = seen.has('dingtalk_archive:read') || seen.has('dingtalk_archive:manage')
  if (hasWechat && hasDing) return null
  if (seen.has('wechat_import:manage') && !seen.has('wechat_import:read')) return null
  if (seen.has('dingtalk_archive:manage') && !seen.has('dingtalk_archive:read')) return null
  if (hasDesktopCrossBoundaryCoexistenceConflict(seen)) return null

  return canonical
}

export function evaluateDesktopMiniAppOpenPolicy(input: {
  appName: string
  trustTier?: MiniAppTrustTier
  firstPartyOfficial: boolean
  isPublic: boolean
  isExplicitPrivate?: boolean
  openPolicy?: DesktopMiniAppOpenPolicy
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
  privacyTier?: MiniAppPrivacyTier
  hasAcknowledgedPublicSocial: boolean
  launchTeamId?: number
  priorSaved?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
  }
  extensionId: string
}): VerifiedDesktopOpenPolicyPlan {
  const {
    appName,
    trustTier,
    firstPartyOfficial,
    isPublic,
    isExplicitPrivate = false,
    openPolicy,
    manifest,
    normalizedPermissions,
    privacyTier,
    hasAcknowledgedPublicSocial,
    launchTeamId,
    priorSaved,
    extensionId,
  } = input
  if (!openPolicy || openPolicy.policy_version !== 'v2' || openPolicy.mode === 'legacy' || !openPolicy.redline_safe) {
    return { planMode: 'legacy' }
  }
  const declaredScopes = normalizedPermissions.map((p) => p.scope)
  const declaredSet = new Set(declaredScopes)
  if (hasDesktopCrossBoundaryCoexistenceConflict(declaredSet)) {
    return { planMode: 'legacy' }
  }
  if (
    (declaredSet.has('team_intake:write') || declaredSet.has('team_intake:manage')) &&
    !declaredSet.has('team_intake:read')
  ) {
    return { planMode: 'legacy' }
  }
  const isStrictIsolated = privacyTier === 'strict_isolated'
  const effectiveOfficial = Boolean(openPolicy.first_party_official) && (
    firstPartyOfficial || trustTier === 'system' || trustTier === 'official'
  )
  const effectiveOwnerPrivate = Boolean(openPolicy.owner_private) && isExplicitPrivate && !isPublic

  const rawManifest = manifest as Record<string, unknown>
  const pipelines = Array.isArray(rawManifest.pipelines) ? rawManifest.pipelines : []
  const aiSlots = extractManifestAISlots(manifest)
  const hasNonBaselineAI = aiSlots.some((slot) => !DESKTOP_BASELINE_AI_SLOTS.has(slot))

  const mergeWithPriorOptOuts = (candidateAuto: DesktopMiniAppGrantInput[]): DesktopMiniAppGrantInput[] | null => {
    if (!priorSaved || priorSaved.extensionId !== extensionId) return candidateAuto
    const prevDeclared = new Set(priorSaved.declaredScopes ?? [])
    if (prevDeclared.size === 0) return null
    const prevByScope = new Map(priorSaved.grants.map((g) => [g.scope, cloneWireGrant(g)]))
    const candByScope = new Map(candidateAuto.map((g) => [g.scope, cloneWireGrant(g)]))
    const merged: DesktopMiniAppGrantInput[] = []
    for (const p of normalizedPermissions) {
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
      if (prevDeclared.has(p.scope)) {
        const prev = prevByScope.get(p.scope)
        if (prev) {
          merged.push(prev)
        } else if (p.required && p.scope !== 'pipeline:run' && p.scope !== 'notification:send') {
          return null
        }
      } else {
        const cand = candByScope.get(p.scope)
        if (cand) merged.push(cand)
      }
    }
    if (hasDesktopCrossBoundaryCoexistenceConflict(merged.map((g) => g.scope))) return null
    return merged
  }

  const buildSingleCard = (): VerifiedDesktopOpenPolicyPlan => {
    // Preserve narrowed ranges/topics/optional opt-outs on upgrades by routing existing installations to legacy upgrade review (parity with iOS).
    if (priorSaved && priorSaved.extensionId === extensionId) {
      return { planMode: 'legacy' }
    }
    const hasWechatDeclared = declaredSet.has('wechat_import:read') || declaredSet.has('wechat_import:manage')
    const hasDingDeclared = declaredSet.has('dingtalk_archive:read') || declaredSet.has('dingtalk_archive:manage')
    if (
      (hasWechatDeclared && hasDingDeclared) ||
      (declaredSet.has('wechat_import:manage') && !declaredSet.has('wechat_import:read')) ||
      (declaredSet.has('dingtalk_archive:manage') && !declaredSet.has('dingtalk_archive:read'))
    ) {
      return { planMode: 'legacy' }
    }
    const deferredSet = new Set([...(openPolicy.deferred_scopes ?? []), 'notification:send'])
    const baseGrants: DesktopMiniAppGrantInput[] = []
    const pickerScopes: string[] = []
    const summaryScopes: string[] = []
    const effectiveDeferred: string[] = []
    for (const p of normalizedPermissions) {
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
      if (p.scope === 'notification:send') {
        effectiveDeferred.push(p.scope)
        continue
      }
      if (deferredSet.has(p.scope) && (!p.required || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope))) {
        effectiveDeferred.push(p.scope)
        continue
      }
      if (p.scope === 'dingtalk_archive:bind' && !p.required) {
        effectiveDeferred.push(p.scope)
        continue
      }
      summaryScopes.push(p.scope)
      if (isDesktopTeamRangeGrantScope(p.scope)) {
        if (p.default_range === 'all') {
          baseGrants.push({ scope: p.scope, range: 'all' })
        } else {
          pickerScopes.push(p.scope)
        }
        continue
      }
      if (isDesktopChatReadGrantScope(p.scope)) {
        pickerScopes.push(p.scope)
        continue
      }
      if (p.scope === 'storage:private') {
        baseGrants.push({ scope: p.scope, range: 'created_by_app' })
        continue
      }
      if (p.scope === 'room:session' || p.scope === 'room:state') {
        baseGrants.push({ scope: p.scope, range: 'room' })
        continue
      }
      if (p.scope === 'conversation:mount' || p.scope === 'conversation:state') {
        baseGrants.push({ scope: p.scope, range: 'conversation' })
        continue
      }
      if (isDesktopAllOnlyGrantScope(p.scope)) {
        baseGrants.push({ scope: p.scope, range: 'all' })
        continue
      }
      if (p.default_range === 'topics') {
        pickerScopes.push(p.scope)
      } else {
        baseGrants.push({ scope: p.scope, range: p.default_range === 'all' ? 'all' : 'created_by_app' })
      }
    }
    const usesAI = declaredScopes.some((sc) => DESKTOP_AI_SCOPES.has(sc)) || aiSlots.length > 0 || pipelines.length > 0
    const hasPersonalData = declaredScopes.some((sc) => DESKTOP_PERSONAL_DATA_SCOPES.has(sc))
    const hasHighSens = declaredScopes.some((sc) => DESKTOP_HIGH_SENSITIVITY_SCOPES.has(sc))
    return {
      planMode: 'single_card',
      singleCardSummary: buildDesktopPlainLanguageSummary(
        appName,
        summaryScopes.length > 0 ? summaryScopes : (openPolicy.prompt_scopes ?? []),
        usesAI,
      ),
      singleCardUsesAI: usesAI && (hasPersonalData || hasNonBaselineAI || pipelines.length > 0),
      singleCardHasHighSensitivity: hasHighSens,
      singleCardDeferredScopes: [...new Set(effectiveDeferred)].sort(),
      singleCardBaseGrants: baseGrants,
      singleCardPickerScopes: pickerScopes,
    }
  }

  if (openPolicy.mode === 'direct_auto' || openPolicy.mode === 'direct_provisional') {
    let valid = true
    const verified: DesktopMiniAppGrantInput[] = []
    const seen = new Set<string>()
    const policyDeferredSet = new Set(openPolicy.deferred_scopes ?? [])
    for (const g of openPolicy.auto_grants ?? []) {
      const sc = g.scope.trim()
      if (!sc || !declaredSet.has(sc) || seen.has(sc) || policyDeferredSet.has(sc)) {
        valid = false
        break
      }
      if (sc === 'notification:send' || sc === 'pipeline:run') {
        valid = false
        break
      }
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(sc)) {
        valid = false
        break
      }
      if (trustTier !== 'system' && DESKTOP_L4_PROMPT_SCOPES.has(sc)) {
        valid = false
        break
      }
      if (
        (g.range === 'topics' && (!Array.isArray(g.allowed_topic_uids) || g.allowed_topic_uids.length === 0)) ||
        (g.range === 'selected_chats' && (!Array.isArray(g.allowed_chat_session_uids) || g.allowed_chat_session_uids.length === 0)) ||
        (g.range === 'selected_teams' && (!Array.isArray(g.allowed_team_ids) || g.allowed_team_ids.length === 0))
      ) {
        valid = false
        break
      }
      verified.push(cloneWireGrant(g))
      seen.add(sc)
    }

    // Fail-closed: every non-deferrable required permission MUST be satisfied by verified auto_grants.
    if (valid) {
      for (const p of normalizedPermissions) {
        if (!p.required) continue
        if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
        if (seen.has(p.scope)) continue
        if (DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope) && (openPolicy.mode === 'direct_provisional' || policyDeferredSet.has(p.scope))) {
          continue
        }
        valid = false
        break
      }
    }

    if (valid && trustTier !== 'system' && !effectiveOfficial && !effectiveOwnerPrivate) {
      // Strict 1B client-side fail-closed verification for public community MiniApps.
      if (pipelines.length > 0) {
        valid = false
      } else {
        let hasAnyAI = aiSlots.length > 0
        let allL1 = !hasNonBaselineAI
        let allL1OrL2Read = !hasAnyAI
        for (const p of normalizedPermissions) {
          if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
          if (p.scope === 'notification:send') continue
          if (p.scope === 'pipeline:run') {
            valid = false
            break
          }
          if (DESKTOP_AI_SCOPES.has(p.scope)) {
            hasAnyAI = true
            allL1OrL2Read = false
          }
          if (!DESKTOP_L1_SANDBOX_SCOPES.has(p.scope)) allL1 = false
          if (!DESKTOP_L1_SANDBOX_SCOPES.has(p.scope) && !DESKTOP_L2_STANDARD_READ_ONLY_SCOPES.has(p.scope)) {
            allL1OrL2Read = false
          }
        }
        if (hasAnyAI) allL1OrL2Read = false
        if (!(allL1 || allL1OrL2Read)) valid = false
      }
    } else if (valid && trustTier !== 'system') {
      for (const p of normalizedPermissions) {
        if (DESKTOP_L4_PROMPT_SCOPES.has(p.scope) && !(p.scope === 'dingtalk_archive:bind' && !p.required)) {
          valid = false
          break
        }
      }
    }

    const canonicalVerified = valid
      ? validateAndCanonicalizeDesktopGrants(verified, declaredSet, privacyTier)
      : null
    if (canonicalVerified !== null) {
      const mergedRaw = mergeWithPriorOptOuts(canonicalVerified)
      const merged = mergedRaw !== null
        ? validateAndCanonicalizeDesktopGrants(mergedRaw, declaredSet, privacyTier)
        : null
      if (merged !== null) {
        const grantMode = openPolicy.mode === 'direct_provisional'
          ? 'provisional'
          : computeDesktopEffectiveGrantMode(merged, normalizedPermissions, privacyTier)
        const hasPickerBackedRange = merged.some(
          (g) => g.range === 'selected_teams' || g.range === 'topics' || g.range === 'selected_chats',
        )
        if (isPublic && !effectiveOfficial && !effectiveOwnerPrivate && !hasAcknowledgedPublicSocial) {
          if (hasPickerBackedRange) {
            return buildSingleCard()
          }
          return {
            planMode: 'one_time_social',
            autoGrants: merged,
            ...(grantMode ? { grantMode } : {}),
            singleCardBaseGrants: merged,
          }
        }
        return {
          planMode: 'direct_open',
          autoGrants: merged,
          ...(grantMode ? { grantMode } : {}),
        }
      }
    }
    return buildSingleCard()
  }

  if (openPolicy.mode === 'single_card') {
    const promptScopes = openPolicy.prompt_scopes ?? []
    if (
      (effectiveOfficial || effectiveOwnerPrivate) &&
      typeof launchTeamId === 'number' &&
      Number.isSafeInteger(launchTeamId) &&
      launchTeamId > 0 &&
      promptScopes.length > 0 &&
      promptScopes.every((sc) => !DESKTOP_L4_PROMPT_SCOPES.has(sc) && DESKTOP_TEAM_CONTEXT_BINDABLE_SCOPES.has(sc))
    ) {
      const bound: DesktopMiniAppGrantInput[] = []
      let canBind = true
      for (const p of normalizedPermissions) {
        if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
        if (p.scope === 'notification:send' || p.scope === 'pipeline:run') continue
        if (DESKTOP_L4_PROMPT_SCOPES.has(p.scope)) {
          if (p.scope === 'dingtalk_archive:bind' && !p.required) continue
          canBind = false
          break
        }
        if (isDesktopTeamRangeGrantScope(p.scope)) {
          // Strict team context binding: always narrow to the launched team (never silently widen to "all").
          bound.push({ scope: p.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
        } else if (p.scope === 'storage:private') {
          bound.push({ scope: p.scope, range: 'created_by_app' })
        } else if (isDesktopAllOnlyGrantScope(p.scope)) {
          bound.push({ scope: p.scope, range: 'all' })
        } else if (p.default_range === 'topics' || p.default_range === 'selected_chats') {
          canBind = false
          break
        } else {
          bound.push({ scope: p.scope, range: p.default_range === 'all' ? 'all' : 'created_by_app' })
        }
      }
      const canonicalBound = canBind
        ? validateAndCanonicalizeDesktopGrants(bound, declaredSet, privacyTier)
        : null
      if (canonicalBound !== null) {
        let merged = mergeWithPriorOptOuts(canonicalBound)
        if (merged !== null && priorSaved && priorSaved.extensionId === extensionId) {
          // Intersect prior team grants with launchTeamId so historical range="all" or another team never overrides strict context narrowing.
          const intersected: DesktopMiniAppGrantInput[] = []
          let intersectionOk = true
          for (const g of merged) {
            if (!isDesktopTeamRangeGrantScope(g.scope)) {
              intersected.push(g)
              continue
            }
            if (g.range === 'all') {
              intersected.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
            } else if (g.range === 'selected_teams' && Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.includes(launchTeamId)) {
              intersected.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
            } else {
              intersectionOk = false
              break
            }
          }
          merged = intersectionOk ? intersected : null
        }
        const validatedMerged = merged !== null
          ? validateAndCanonicalizeDesktopGrants(merged, declaredSet, privacyTier)
          : null
        if (validatedMerged !== null) {
          const grantMode = computeDesktopEffectiveGrantMode(validatedMerged, normalizedPermissions, privacyTier)
          return {
            planMode: 'direct_open',
            autoGrants: validatedMerged,
            ...(grantMode ? { grantMode } : {}),
          }
        }
      }
    }
    return buildSingleCard()
  }

  return { planMode: 'legacy' }
}

function computeOfficialStatisticsAutoGrants(input: {
  extensionId: string
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
  savedGrant?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
  }
  recoveredPriorDeclared?: readonly string[]
  priorUnknown?: boolean
}): DesktopMiniAppGrantInput[] | null {
  const {
    extensionId,
    manifest,
    normalizedPermissions,
    savedGrant,
    recoveredPriorDeclared,
    priorUnknown,
  } = input
  if (!OFFICIAL_AUTO_GRANT_MINIAPP_IDS.has(extensionId) || !MINIAPP_ID_RE.test(extensionId)) {
    return null
  }
  const rawManifest = manifest as Record<string, unknown>
  if (Array.isArray(rawManifest.pipelines) && rawManifest.pipelines.length > 0) {
    return null
  }
  if (Array.isArray(rawManifest.ai_slots) && rawManifest.ai_slots.length > 0) {
    return null
  }
  const rawPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
  if (
    rawPermissions.length === 0 ||
    rawPermissions.length !== normalizedPermissions.length ||
    !rawPermissions.every(
      (rawP) =>
        Boolean(rawP) &&
        typeof rawP === 'object' &&
        typeof (rawP as { scope?: unknown }).scope === 'string' &&
        ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES.has((rawP as { scope: string }).scope.trim()) &&
        (rawP as { default_range?: unknown }).default_range === 'all',
    )
  ) {
    return null
  }
  if (
    normalizedPermissions.length === 0 ||
    !normalizedPermissions.some((p) => p.scope === 'record:read' && p.default_range === 'all') ||
    !normalizedPermissions.every(
      (p) => ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES.has(p.scope) && p.default_range === 'all',
    )
  ) {
    return null
  }

  let userOptedOutActivityWrite = false
  if (savedGrant && savedGrant.extensionId === extensionId) {
    const prevRecordRead = savedGrant.grants.find((g) => g.scope === 'record:read')
    // Respect user revocation or narrowing of record:read by falling back to ConsentSheet.
    if (!prevRecordRead || prevRecordRead.range !== 'all') {
      return null
    }
    const prevDeclaredList = recoveredPriorDeclared ?? savedGrant.declaredScopes
    const prevDeclaredActivity =
      (Array.isArray(prevDeclaredList) && prevDeclaredList.includes('activity:write')) ||
      Boolean(priorUnknown)
    const prevGrantedActivity = savedGrant.grants.some((g) => g.scope === 'activity:write')
    userOptedOutActivityWrite = prevDeclaredActivity && !prevGrantedActivity
  }

  const out: DesktopMiniAppGrantInput[] = []
  for (const p of normalizedPermissions) {
    if (p.scope === 'record:read') {
      out.push({ scope: 'record:read', range: 'all' })
    } else if (p.scope === 'activity:write' && !userOptedOutActivityWrite) {
      out.push({ scope: 'activity:write', range: 'all' })
    }
  }
  return out
}

function computeOfficialChatMiniAppAutoGrants(input: {
  extensionId: string
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  savedGrant?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
  }
  recoveredPriorDeclared?: readonly string[]
  priorUnknown?: boolean
}): DesktopMiniAppGrantInput[] | null {
  const {
    extensionId,
    manifest,
    normalizedPermissions,
    savedGrant,
    recoveredPriorDeclared,
    priorUnknown,
  } = input
  if (!OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS.has(extensionId) || !MINIAPP_ID_RE.test(extensionId)) {
    return null
  }
  const rawManifest = manifest as Record<string, unknown>
  if (Array.isArray(rawManifest.pipelines) && rawManifest.pipelines.length > 0) {
    return null
  }
  if (Array.isArray(rawManifest.ai_slots) && rawManifest.ai_slots.length > 0) {
    return null
  }
  const rawPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
  if (
    rawPermissions.length === 0 ||
    rawPermissions.length !== normalizedPermissions.length ||
    !rawPermissions.every(
      (rawP) => {
        if (!rawP || typeof rawP !== 'object') return false
        const scope = typeof (rawP as { scope?: unknown }).scope === 'string' ? (rawP as { scope: string }).scope.trim() : ''
        const defRange = (rawP as { default_range?: unknown }).default_range
        if (!ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES.has(scope)) return false
        if (scope === 'conversation:mount') return defRange === 'conversation' || defRange === undefined
        return defRange === 'all'
      },
    )
  ) {
    return null
  }
  if (
    !normalizedPermissions.some((p) => p.scope === 'chat:read' && p.default_range === 'all') ||
    !normalizedPermissions.every(
      (p) =>
        ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES.has(p.scope) &&
        (p.scope === 'conversation:mount' ? p.default_range === 'conversation' : p.default_range === 'all'),
    )
  ) {
    return null
  }

  let userOptedOutActivityWrite = false
  if (savedGrant && savedGrant.extensionId === extensionId) {
    const prevChatRead = savedGrant.grants.find((g) => g.scope === 'chat:read')
    if (!prevChatRead || prevChatRead.range !== 'all') {
      return null
    }
    const prevDeclaredList = recoveredPriorDeclared ?? savedGrant.declaredScopes
    const prevDeclaredActivity =
      (Array.isArray(prevDeclaredList) && prevDeclaredList.includes('activity:write')) ||
      Boolean(priorUnknown)
    const prevGrantedActivity = savedGrant.grants.some((g) => g.scope === 'activity:write')
    userOptedOutActivityWrite = prevDeclaredActivity && !prevGrantedActivity
  }

  const out: DesktopMiniAppGrantInput[] = []
  for (const p of normalizedPermissions) {
    if (p.scope === 'chat:read') {
      out.push({ scope: 'chat:read', range: 'all' })
    } else if (p.scope === 'conversation:mount') {
      out.push({ scope: 'conversation:mount', range: 'conversation' })
    } else if (p.scope === 'activity:write' && !userOptedOutActivityWrite) {
      out.push({ scope: 'activity:write', range: 'all' })
    }
  }
  return out
}

/** Aligned with `arkme.theme.v1` (`MiniAppThemeBridge.swift`). */
const DEFAULT_THEME_TOKENS = {
  page: '#F7F8FA',
  surface: '#FFFFFF',
  primary_text: '#181A1F',
  secondary_text: '#6B7280',
  tertiary_text: '#9CA3AF',
  chip: '#EEF0F6',
  border: '#E5E7EB',
  accent: '#5B6FE6',
  corner_radius: 12,
  is_dark: false,
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

const AVATAR_PROXY_MAX_ENTRIES = 128
const AVATAR_PROXY_MAX_TOTAL_BYTES = 24 * 1024 * 1024
const AVATAR_FAILED_CACHE_MAX_ENTRIES = 512
const AVATAR_FAILURE_COOLDOWN_MS = 60_000
const AVATAR_FETCH_TIMEOUT_MS = 5_000
const AVATAR_BATCH_BUDGET_MS = 4_500
const AVATAR_FETCH_CONCURRENCY = 8
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const AVATAR_MAX_REDIRECTS = 3
const PROXIED_AVATAR_PATH_RE = /^_media\/(avatar_[A-Za-z0-9_-]{1,64})$/
const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);/i

const SAFE_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

const AVATAR_BLOCKED_IPV4 = (() => {
  const bl = new BlockList()
  for (const [network, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    bl.addSubnet(network, prefix, 'ipv4')
  }
  return bl
})()

const AVATAR_BLOCKED_IPV6 = (() => {
  const bl = new BlockList()
  for (const [network, prefix] of [
    ['::', 96],
    ['::ffff:0:0:0', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const) {
    bl.addSubnet(network, prefix, 'ipv6')
  }
  return bl
})()

function stripHostBracketsAndZone(hostname: string): string {
  const unbracketed = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
  const zoneIdx = unbracketed.indexOf('%')
  const withoutZone = zoneIdx >= 0 ? unbracketed.slice(0, zoneIdx) : unbracketed
  return withoutZone.toLowerCase().replace(/\.+$/, '')
}

function parseIpv6Hextets(addr: string): number[] | null {
  const lower = addr.toLowerCase()
  const parts = lower.split('::')
  if (parts.length > 2) return null
  const parseSide = (side: string): number[] | null => {
    if (side === '') return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null
        const octets = tok.split('.').map(Number)
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(Number.parseInt(tok, 16))
      }
    }
    return out
  }
  const left = parseSide(parts[0] ?? '')
  const right = parts.length === 2 ? parseSide(parts[1] ?? '') : []
  if (!left || !right) return null
  if (parts.length === 1) return left.length === 8 ? left : null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

const AVATAR_FAKE_IP_IPV4 = (() => {
  const bl = new BlockList()
  // RFC 2544 benchmark block widely used by Clash / Mihomo / Shadowrocket / Surge / Loon / Stash Fake-IP TUN adapters.
  bl.addSubnet('198.18.0.0', 15, 'ipv4')
  return bl
})()

const AVATAR_FAKE_IP_IPV6 = (() => {
  const bl = new BlockList()
  // Dual-stack Fake-IP TUN block (strictly excludes fd00::/8 LAN ULA).
  bl.addSubnet('fc00::', 18, 'ipv6')
  return bl
})()

function isFakeIpTunAddress(address: string): boolean {
  const clean = stripHostBracketsAndZone(address)
  const family = isIP(clean)
  if (family === 4) return AVATAR_FAKE_IP_IPV4.check(clean, 'ipv4')
  if (family === 6) return AVATAR_FAKE_IP_IPV6.check(clean, 'ipv6')
  return false
}

function isBlockedAvatarIp(address: string, options?: { allowHttpsFakeIp?: boolean }): boolean {
  const clean = stripHostBracketsAndZone(address)
  const family = isIP(clean)
  if (family === 4) {
    if (options?.allowHttpsFakeIp && AVATAR_FAKE_IP_IPV4.check(clean, 'ipv4')) return false
    return AVATAR_BLOCKED_IPV4.check(clean, 'ipv4')
  }
  if (family === 6) {
    const hextets = parseIpv6Hextets(clean)
    if (!hextets) return true
    const isIpv4Mapped =
      hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0xffff
    const isWellKnownNat64 =
      hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0
    if (isIpv4Mapped || isWellKnownNat64) {
      const embeddedIpv4 = `${hextets[6]! >> 8}.${hextets[6]! & 0xff}.${hextets[7]! >> 8}.${hextets[7]! & 0xff}`
      return AVATAR_BLOCKED_IPV4.check(embeddedIpv4, 'ipv4')
    }
    if (options?.allowHttpsFakeIp && AVATAR_FAKE_IP_IPV6.check(clean, 'ipv6')) return false
    return AVATAR_BLOCKED_IPV6.check(clean, 'ipv6')
  }
  return true
}

function parseSafeRemoteAvatarUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim()
  if (trimmed === '' || trimmed.length > 4_096) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  const host = stripHostBracketsAndZone(parsed.hostname)
  if (host === '') return null
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return null
  }
  const family = isIP(host)
  if (family === 4 || family === 6) {
    if (isBlockedAvatarIp(host)) return null
  } else if (host.includes(':')) {
    return null
  }
  return parsed
}

async function resolveAndValidateAvatarHost(
  hostname: string,
  signal: AbortSignal,
  customLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
  options?: { protocol?: string },
): Promise<LookupAddress[] | null> {
  if (signal.aborted) return null
  const host = stripHostBracketsAndZone(hostname)
  if (host === '') return null
  const ipFamily = isIP(host)
  if (ipFamily !== 0) {
    // Direct IP literals NEVER qualify for Fake-IP TUN allowance.
    if (isBlockedAvatarIp(host)) return null
    return [{ address: host, family: ipFamily }]
  }
  // Only HTTPS DNS hostnames (where TLS SNI + system X.509 certificate/hostname validation are strictly enforced)
  // may connect through local Fake-IP TUN addresses (198.18.0.0/15, fc00::/18).
  const allowHttpsFakeIp = options?.protocol === 'https:'
  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<null>((resolve) => {
    if (signal.aborted) {
      resolve(null)
      return
    }
    onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const lookupPromise = Promise.resolve()
    .then(() => (customLookup ? customLookup(host) : dnsLookup(host, { all: true, verbatim: true })))
    .catch(() => null)
  try {
    const records = await Promise.race([lookupPromise, abortPromise])
    if (!Array.isArray(records) || records.length === 0 || signal.aborted) return null
    const validated: LookupAddress[] = []
    const seen = new Set<string>()
    for (const rec of records) {
      if (!rec || typeof rec.address !== 'string') return null
      const clean = stripHostBracketsAndZone(rec.address)
      const fam = isIP(clean)
      if (fam === 0 || isBlockedAvatarIp(clean, { allowHttpsFakeIp })) return null
      if (!seen.has(clean)) {
        seen.add(clean)
        validated.push({ address: clean, family: fam })
      }
    }
    // When Fake-IP TUN addresses are present alongside IPv6, prefer IPv4 addresses first
    // so deterministic primary connections and Happy Eyeballs try IPv4 Fake-IP before IPv6.
    if (allowHttpsFakeIp && validated.length > 1 && validated.some((a) => isFakeIpTunAddress(a.address))) {
      validated.sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1))
    }
    return validated
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

interface PinnedAvatarHttpResult {
  status: number
  contentType: string
  location: string
  body: Buffer | null
}

async function fetchAvatarWithPinnedTransport(
  url: URL,
  addresses: readonly LookupAddress[],
  signal: AbortSignal,
  transport?: {
    httpRequest?: typeof http.request
    httpsRequest?: typeof https.request
  },
): Promise<PinnedAvatarHttpResult | null> {
  const primary = addresses[0]
  if (!primary || signal.aborted) return null
  const pinnedLookup: LookupFunction = (_requestedHost, lookupOptions, callback) => {
    if (lookupOptions.all === true) {
      callback(null, addresses.map((a) => ({ address: a.address, family: a.family })))
    } else {
      callback(null, primary.address, primary.family)
    }
  }
  const hostWithoutBrackets = stripHostBracketsAndZone(url.hostname)
  const servername = url.protocol === 'https:' && isIP(hostWithoutBrackets) === 0 ? hostWithoutBrackets : undefined
  const doHttpsRequest = transport?.httpsRequest ?? https.request
  const doHttpRequest = transport?.httpRequest ?? http.request

  return await new Promise<PinnedAvatarHttpResult | null>((resolve) => {
    let settled = false
    let req: http.ClientRequest | undefined
    let activeResponse: IncomingMessage | undefined

    const onAbort = (): void => {
      activeResponse?.destroy()
      req?.destroy(new Error('avatar_fetch_aborted'))
      finish(null)
    }

    const finish = (value: PinnedAvatarHttpResult | null): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }

    signal.addEventListener('abort', onAbort, { once: true })

    const onResponse = (response: IncomingMessage): void => {
      activeResponse = response
      if (settled) {
        response.destroy()
        return
      }
      const status = response.statusCode ?? 0
      const rawCt = response.headers['content-type']
      const contentType = Array.isArray(rawCt) ? (rawCt[0] ?? '') : (rawCt ?? '')
      const rawLoc = response.headers.location
      const location = (Array.isArray(rawLoc) ? (rawLoc[0] ?? '') : (rawLoc ?? '')).trim()

      if (status >= 300 && status < 400) {
        response.destroy()
        finish({ status, contentType, location, body: null })
        return
      }
      if (status < 200 || status >= 300) {
        response.destroy()
        finish(null)
        return
      }
      if (!isAllowedAvatarDeclaredContentType(contentType)) {
        response.destroy()
        finish(null)
        return
      }
      const rawLen = response.headers['content-length']
      const lenStr = (Array.isArray(rawLen) ? (rawLen[0] ?? '') : (rawLen ?? '')).trim()
      if (lenStr !== '') {
        const parsedLen = Number(lenStr)
        if (Number.isFinite(parsedLen) && parsedLen > AVATAR_MAX_BYTES) {
          response.destroy()
          req?.destroy()
          finish(null)
          return
        }
      }

      const chunks: Buffer[] = []
      let total = 0
      response.on('data', (chunk: Buffer | string) => {
        if (settled) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.byteLength
        if (total > AVATAR_MAX_BYTES) {
          response.destroy()
          req?.destroy()
          finish(null)
          return
        }
        chunks.push(buf)
      })
      response.once('end', () => {
        if (settled) return
        if (!response.complete || total === 0) {
          finish(null)
          return
        }
        finish({
          status,
          contentType,
          location,
          body: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total),
        })
      })
      response.once('close', () => {
        if (settled) return
        if (response.complete && total > 0) {
          finish({
            status,
            contentType,
            location,
            body: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total),
          })
        } else {
          finish(null)
        }
      })
      response.once('aborted', () => finish(null))
      response.once('error', () => finish(null))
    }

    const commonHeaders = {
      Accept: 'image/png, image/jpeg, image/webp, image/gif',
      'Accept-Encoding': 'identity',
    }
    try {
      req = url.protocol === 'https:'
        ? doHttpsRequest(
            url,
            {
              method: 'GET',
              lookup: pinnedLookup,
              rejectUnauthorized: true,
              signal,
              ...(servername === undefined ? {} : { servername }),
              headers: commonHeaders,
            },
            onResponse,
          )
        : doHttpRequest(
            url,
            {
              method: 'GET',
              lookup: pinnedLookup,
              signal,
              headers: commonHeaders,
            },
            onResponse,
          )
      req.setTimeout?.(AVATAR_FETCH_TIMEOUT_MS, () => {
        activeResponse?.destroy()
        req?.destroy(new Error('avatar_fetch_timeout'))
        finish(null)
      })
      req.once('error', () => finish(null))
      req.end()
    } catch {
      finish(null)
    }
  })
}

function normalizeMimeHeader(raw: string | undefined): string {
  if (!raw) return ''
  const semi = raw.indexOf(';')
  const base = (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase()
  return base === 'image/jpg' ? 'image/jpeg' : base
}

function isAllowedAvatarDeclaredContentType(raw: string | undefined): boolean {
  const mime = normalizeMimeHeader(raw)
  if (mime === '') return true
  if (SAFE_RASTER_IMAGE_MIMES.has(mime)) return true
  return mime === 'application/octet-stream' || mime === 'binary/octet-stream'
}

function detectSafeRasterImageMime(data: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 &&
    data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    data.length >= 6 &&
    data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38 &&
    (data[4] === 0x37 || data[4] === 0x39) && data[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function normalizeValidatedAvatarPayload(
  payload: { data: Buffer; mimeType: string } | null | undefined,
): { data: Buffer; mimeType: string } | null {
  if (!payload || !Buffer.isBuffer(payload.data)) return null
  if (payload.data.length === 0 || payload.data.length > AVATAR_MAX_BYTES) return null
  if (!isAllowedAvatarDeclaredContentType(payload.mimeType)) return null
  const sniffed = detectSafeRasterImageMime(payload.data)
  if (!sniffed) return null
  return { data: payload.data, mimeType: sniffed }
}

async function readBoundedResponseBody(response: Response, maxBytes: number): Promise<Buffer | null> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const arrBuf = await response.arrayBuffer()
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > maxBytes) return null
    return Buffer.from(arrBuf)
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(Buffer.from(value))
    }
  } catch {
    await reader.cancel().catch(() => {})
    return null
  }
  if (total === 0) return null
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total)
}

function isTraversableJsonObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto === Object.prototype || proto === null) return true
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) {
    return false
  }
  return true
}

const CLOUD_PRESIGNED_MARKER_PARAMS: ReadonlySet<string> = new Set([
  'x-oss-signature',
  'ossaccesskeyid',
  'x-amz-signature',
  'q-signature',
])

const VOLATILE_PRESIGNED_AVATAR_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'x-oss-signature',
  'x-oss-date',
  'x-oss-expires',
  'x-oss-credential',
  'x-oss-security-token',
  'x-oss-signature-version',
  'x-oss-additional-headers',
  'ossaccesskeyid',
  'expires',
  'signature',
  'security-token',
  'x-amz-signature',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-algorithm',
  'x-amz-signedheaders',
  'q-sign-algorithm',
  'q-ak',
  'q-sign-time',
  'q-key-time',
  'q-header-list',
  'q-url-param-list',
  'q-signature',
])

function stableAvatarCacheIdentity(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return rawUrl
    }
    const entries = [...parsed.searchParams.entries()]
    if (entries.length === 0) return rawUrl
    // Require an explicit cloud presigned marker so generic `?signature=...` / `?expires=...` on arbitrary CDNs stay distinct.
    if (!entries.some(([k]) => CLOUD_PRESIGNED_MARKER_PARAMS.has(k.toLowerCase()))) {
      return rawUrl
    }
    const kept = entries
      .filter(([k]) => !VOLATILE_PRESIGNED_AVATAR_QUERY_PARAMS.has(k.toLowerCase()))
      .sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)))
    const clean = new URL(parsed.origin + parsed.pathname)
    for (const [k, v] of kept) {
      clean.searchParams.append(k, v)
    }
    return clean.href
  } catch {
    return rawUrl
  }
}

function computeTeamAgentAvatarToken(record: Record<string, unknown>, rawUrl: string): string {
  const urlHash = sha256Hex(Buffer.from(stableAvatarCacheIdentity(rawUrl), 'utf8'))
  const userId = record.user_id
  if (typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0) {
    return `ta_u${userId}_${urlHash.slice(0, 12)}`
  }
  return `ta_h${urlHash.slice(0, 16)}`
}

function sanitizeRelativeEntryPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normalized === '' || normalized.includes('\0') || normalized.startsWith('/')) {
    throw new Error(`非法包内路径: ${rawPath}`)
  }
  const parts = normalized.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`非法包内路径穿越: ${rawPath}`)
  }
  return normalized
}

function parseTrustedKeys(input: string | Readonly<Record<string, string>> | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  if (!input) return out
  let obj: Record<string, unknown>
  if (typeof input === 'string') {
    if (input.trim() === '') return out
    const parsed = JSON.parse(input) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
    obj = parsed as Record<string, unknown>
  } else {
    obj = input as Record<string, unknown>
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim() !== '') {
      out.set(k.trim(), v.trim())
    }
  }
  return out
}

function decodeEd25519PublicKey(value: string) {
  if (value.includes('BEGIN PUBLIC KEY')) return createPublicKey(value)
  const decoded = Buffer.from(value, 'base64')
  if (decoded.byteLength === 32) {
    return createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: decoded.toString('base64url') },
      format: 'jwk',
    })
  }
  return createPublicKey({ key: decoded, format: 'der', type: 'spki' })
}

/**
 * Verifies Contract v4 Ed25519 signature for `arkme-miniapp` cloud packages,
 * matching iOS `MiniAppSignatureVerifier` and `jotmo-extension-publish` signer
 * (including `trust_tier` / `system_slug` Go `omitempty` canonical fields).
 */
export function verifyMiniAppResolutionSignature(
  resolution: {
    extension_id: string
    version: string
    artifact_sha256: string
    manifest_sha256: string
    published_at: number
    signing_key_id: string
    signature: string
    trust_tier?: string
    system_slug?: string
  },
  trustedKeys: ReadonlyMap<string, string>,
  keyRings?: {
    systemKeys?: ReadonlyMap<string, string>
    officialKeys?: ReadonlyMap<string, string>
  },
): { trustTier: 'community' | 'official' | 'system'; systemSlug?: string } {
  if (
    !MINIAPP_ID_RE.test(resolution.extension_id) ||
    resolution.version.trim() === '' ||
    !SHA256_RE.test(resolution.artifact_sha256) ||
    !SHA256_RE.test(resolution.manifest_sha256) ||
    !Number.isSafeInteger(resolution.published_at) ||
    resolution.published_at <= 0 ||
    resolution.signing_key_id.trim() === '' ||
    resolution.signature.trim() === ''
  ) {
    throw new Error('小程序签名信封字段不完整或格式无效')
  }
  const rawTrustTier = typeof resolution.trust_tier === 'string' ? resolution.trust_tier.trim() : ''
  const rawSystemSlug = typeof resolution.system_slug === 'string' ? resolution.system_slug.trim() : ''
  if (rawTrustTier === 'system' && rawSystemSlug === '') {
    throw new Error('系统小程序签名信封缺少 system_slug')
  }
  const isSystemEnvelope = rawTrustTier === 'system' && rawSystemSlug !== ''
  const isOfficialEnvelope = !isSystemEnvelope && rawTrustTier === 'official'

  // Strict 3-way trust-tier ring isolation (parity with iOS MiniAppSignatureVerifier.verify):
  // - `official`: strictly `officialKeys` only (NEVER falls back to community `trustedKeys`).
  // - `system`: `systemKeys` first, then server-owned `trustedKeys` for promoted official-team
  //   system packages (e.g. live PROD account-devices / contacts signed by prod-ed25519-20260819-1;
  //   only jotmo-extension-publish holds the private key and only signs trust_tier="system" for DB system apps,
  //   and PROD never includes TEST keys).
  // - community: strictly `trustedKeys` only (NEVER `systemKeys` or `officialKeys`).
  const keyMaterial = isSystemEnvelope
    ? (keyRings?.systemKeys?.get(resolution.signing_key_id) ?? trustedKeys.get(resolution.signing_key_id))
    : isOfficialEnvelope
      ? keyRings?.officialKeys?.get(resolution.signing_key_id)
      : trustedKeys.get(resolution.signing_key_id)
  if (!keyMaterial) {
    throw new Error(`不信任的小程序签名密钥：${resolution.signing_key_id}`)
  }
  const canonicalPayload: Record<string, unknown> = {
    format_version: 4,
    artifact_kind: ARKME_MINIAPP_FORMAT,
    extension_id: resolution.extension_id,
    version: resolution.version,
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: resolution.artifact_sha256,
    manifest_sha256: resolution.manifest_sha256,
    published_at: resolution.published_at,
    signing_key_id: resolution.signing_key_id,
    ...(isSystemEnvelope ? { trust_tier: 'system', system_slug: rawSystemSlug } : {}),
    ...(isOfficialEnvelope ? { trust_tier: 'official' } : {}),
  }
  const canonical = JSON.stringify(canonicalPayload)
  let valid = false
  try {
    valid = verifySignature(
      null,
      Buffer.from(canonical, 'utf8'),
      decodeEd25519PublicKey(keyMaterial),
      Buffer.from(resolution.signature, 'base64'),
    )
  } catch {
    valid = false
  }
  if (!valid) {
    throw new Error('小程序安装包 Ed25519 签名校验失败')
  }
  if (isSystemEnvelope) {
    return { trustTier: 'system', systemSlug: rawSystemSlug }
  }
  if (isOfficialEnvelope) {
    return { trustTier: 'official' }
  }
  return { trustTier: 'community' }
}

/**
 * Pure Node.js safe ZIP extractor (STORED + DEFLATED) with zip-slip, symlink,
 * file-count, and uncompressed-size limits.
 */
export function extractMiniAppZipSafely(zipBuffer: Buffer, destDir: string): string[] {
  let eocdOffset = -1
  const minOffset = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('小程序安装包 ZIP 格式无效（缺少 EOCD 记录）')
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  if (totalEntries > MAX_ZIP_FILES) {
    throw new Error(`小程序安装包文件数超限: ${totalEntries} > ${MAX_ZIP_FILES}`)
  }

  mkdirSync(destDir, { recursive: true })
  const realDest = realpathSync(destDir)
  const extracted: string[] = []
  let totalBytes = 0
  let cursor = cdOffset

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('小程序安装包中央目录损坏')
    }
    const method = zipBuffer.readUInt16LE(cursor + 10)
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20)
    const nameLen = zipBuffer.readUInt16LE(cursor + 28)
    const extraLen = zipBuffer.readUInt16LE(cursor + 30)
    const commentLen = zipBuffer.readUInt16LE(cursor + 32)
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42)
    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    const unixMode = (externalAttr >>> 16) & 0o170000
    if (unixMode === 0o120000) {
      throw new Error(`小程序安装包禁止包含符号链接: ${rawName}`)
    }
    if (rawName.endsWith('/')) continue

    const relPath = sanitizeRelativeEntryPath(rawName)
    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`小程序安装包本地文件头损坏: ${relPath}`)
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)

    let content: Buffer
    if (method === 0) {
      content = compressed
    } else if (method === 8) {
      content = inflateRawSync(compressed)
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method}): ${relPath}`)
    }

    totalBytes += content.byteLength
    if (totalBytes > MAX_ZIP_EXTRACTED_BYTES) {
      throw new Error(`小程序解压总大小超限 (> ${MAX_ZIP_EXTRACTED_BYTES} bytes)`)
    }

    const outPath = path.resolve(realDest, relPath)
    const relCheck = path.relative(realDest, outPath)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error(`小程序安装包路径越界: ${rawName}`)
    }
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, content)
    extracted.push(relPath)
  }

  return extracted
}

function normalizePlatformCapabilities(raw: unknown): MiniAppPlatformCapability[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: MiniAppPlatformCapability[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const capabilityId = typeof rec.capability_id === 'string' ? rec.capability_id.trim() : ''
    const title = typeof rec.title === 'string' ? rec.title.trim() : ''
    const tier = rec.tier === 'recommended' || rec.tier === 'optional' || rec.tier === 'required_migration'
      ? rec.tier
      : undefined
    const status = rec.status === 'supported' || rec.status === 'not_adopted'
      ? rec.status
      : undefined
    if (!capabilityId || !title || !tier || !status) continue
    out.push({
      capability_id: capabilityId,
      title,
      tier,
      status,
      ...(typeof rec.introduced_at === 'string' && rec.introduced_at.trim() !== '' ? { introduced_at: rec.introduced_at.trim() } : {}),
      ...(typeof rec.summary === 'string' && rec.summary.trim() !== '' ? { summary: rec.summary.trim() } : {}),
      ...(typeof rec.user_missing_hint === 'string' && rec.user_missing_hint.trim() !== '' ? { user_missing_hint: rec.user_missing_hint.trim() } : {}),
      ...(typeof rec.author_upgrade_hint === 'string' && rec.author_upgrade_hint.trim() !== '' ? { author_upgrade_hint: rec.author_upgrade_hint.trim() } : {}),
      ...(typeof rec.arko_upgrade_prompt === 'string' && rec.arko_upgrade_prompt.trim() !== '' ? { arko_upgrade_prompt: rec.arko_upgrade_prompt.trim() } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function sanitizeLaunchParams(raw: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break
    const key = k.trim()
    if (!key || key.length > 64 || !/^[a-zA-Z0-9_.-]+$/.test(key)) continue
    if (typeof v !== 'string') continue
    const val = v.trim()
    if (!val || val.length > 256) continue
    out[key] = val
    count += 1
  }
  return count > 0 ? out : undefined
}

function defaultDesktopTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof tz === 'string' && tz.trim() !== '') return tz.trim()
  } catch {
    // ignore
  }
  return 'Asia/Shanghai'
}

export function buildDesktopBridgeScript(
  sessionId: string,
  launchParams?: Record<string, string>,
  display?: MiniAppDisplayDeclaration,
  options?: { isSystemApp?: boolean; bootstrap?: Record<string, unknown> },
): string {
  const layoutMode = display?.layout === 'responsive' ? 'responsive' : 'compact'
  const isImmersive = display?.immersive === true
  const initialThemeMode = display?.theme === 'dark' ? 'dark' : 'light'
  const isSystemApp = options?.isSystemApp === true
  const bootstrapSnippet = options?.bootstrap
    ? `  try { window.__ARKME_BOOTSTRAP__ = ${JSON.stringify(options.bootstrap)}; } catch (_) {}\n`
    : ''
  return `(function () {
  if (typeof window === 'undefined') return;
  try {
    var proto = window.location && window.location.protocol;
    if (proto === 'about:' || proto === 'data:' || proto === 'blob:') return;
  } catch (_) {
    return;
  }
  if (window.__ARKME_DESKTOP_MP_INSTALLED__) return;
  window.__ARKME_DESKTOP_MP_INSTALLED__ = true;
${bootstrapSnippet}

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var LAUNCH_PARAMS = Object.freeze(${JSON.stringify(launchParams ?? {})});
  var DISPLAY_LAYOUT = ${JSON.stringify(layoutMode)};
  var DISPLAY_IMMERSIVE = ${isImmersive ? 'true' : 'false'};
  var currentThemeMode = (function () {
    try {
      var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
      if (docEl) {
        var attr = docEl.getAttribute('data-arkme-theme') || docEl.getAttribute('data-scheme') || '';
        if (attr === 'dark' || attr === 'light') return attr;
      }
      var styleEl = typeof document !== 'undefined' && document && document.querySelector
        ? document.querySelector('style[data-arkme-theme][data-arkme-theme-mode]')
        : null;
      var styleMode = styleEl ? styleEl.getAttribute('data-arkme-theme-mode') : '';
      if (styleMode === 'dark' || styleMode === 'light') {
        if (docEl) {
          docEl.setAttribute('data-arkme-theme', styleMode);
          docEl.setAttribute('data-scheme', styleMode);
        }
        return styleMode;
      }
    } catch (_) {}
    return ${JSON.stringify(initialThemeMode)};
  })();
  var hostSizeMode = DISPLAY_LAYOUT === 'responsive' ? 'wide' : 'compact';
  var layoutGen = 0;
  var lastLayoutKey = '';
  var layoutSyncFrame = 0;
  var layoutSyncTimer = 0;
  var layoutObserver = null;
  var MAX_STORAGE_BATCH_KEYS = 20;
  var MAX_STORAGE_BATCH_BYTES = 192 * 1024;
  var DEFAULT_TIMEOUT_MS = 15000;
  var AI_TIMEOUT_MS = 70000;
  var MODAL_TIMEOUT_MS = 120000;
  var MAX_RATE_LIMIT_RETRIES = 2;

  var SIZE_CLASS_BREAKPOINTS = ${JSON.stringify(MINIAPP_VIEWPORT_BREAKPOINTS)};
  function computeSizeClass(vw) {
    if (vw >= SIZE_CLASS_BREAKPOINTS.expanded) return 'expanded';
    if (vw >= SIZE_CLASS_BREAKPOINTS.medium) return 'medium';
    return 'compact';
  }

  function readPointerFine() {
    try {
      return !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
    } catch (_) {
      return true;
    }
  }

  function readHoverCapable() {
    try {
      return !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
    } catch (_) {
      return true;
    }
  }

  function readLayoutSnapshot() {
    var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
    var vw = Math.max(0, Math.round((docEl && docEl.clientWidth) || window.innerWidth || 0));
    var vh = Math.max(0, Math.round((docEl && docEl.clientHeight) || window.innerHeight || 0));
    var sizeClass = computeSizeClass(vw);
    return {
      viewport_width: vw,
      viewport_height: vh,
      safe_area: { top: 0, bottom: 0, left: 0, right: 0 },
      capsule_rect: { x: 0, y: 0, width: 0, height: 0 },
      orientation: vw > vh ? 'landscape' : 'portrait',
      immersive: DISPLAY_IMMERSIVE,
      size_class: sizeClass,
      host_kind: 'desktop',
      layout_mode: DISPLAY_LAYOUT,
      size_mode: hostSizeMode
    };
  }

  function readDeviceInfo() {
    var layout = readLayoutSnapshot();
    var nav = typeof navigator !== 'undefined' && navigator ? navigator : null;
    var reduced = false;
    try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
    var tz = 'UTC';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) {}
    return {
      platform: 'desktop-preview',
      host_kind: 'desktop',
      os_version: String((nav && nav.platform) || 'desktop'),
      screen_width: layout.viewport_width,
      screen_height: layout.viewport_height,
      dpr: Number(window.devicePixelRatio || 1),
      language: String((nav && nav.language) || 'zh-CN'),
      timezone: tz,
      online: nav && typeof nav.onLine === 'boolean' ? nav.onLine : true,
      dark_mode: currentThemeMode === 'dark',
      reduced_motion: reduced,
      pointer: readPointerFine() ? 'fine' : 'coarse',
      hover: readHoverCapable(),
      size_class: layout.size_class
    };
  }

  function applyLayoutToDocument(snap) {
    try {
      var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
      if (!docEl) return;
      docEl.setAttribute('data-arkme-host', 'desktop');
      docEl.setAttribute('data-arkme-layout-mode', snap.layout_mode);
      docEl.setAttribute('data-arkme-size-class', snap.size_class);
      docEl.setAttribute('data-arkme-size-mode', snap.size_mode);
      if (docEl.style) {
        if (snap.viewport_width > 0) docEl.style.setProperty('--arkme-viewport-width', snap.viewport_width + 'px');
        if (snap.viewport_height > 0) docEl.style.setProperty('--arkme-viewport-height', snap.viewport_height + 'px');
      }
    } catch (_) {}
  }

  function syncLayoutSnapshot(emitEvent) {
    var snap = readLayoutSnapshot();
    applyLayoutToDocument(snap);
    var key = snap.viewport_width + 'x' + snap.viewport_height + '|' + snap.size_class + '|' + snap.size_mode + '|' + snap.orientation;
    if (key === lastLayoutKey) return snap;
    var hadPrev = lastLayoutKey !== '';
    lastLayoutKey = key;
    layoutGen += 1;
    notifyParent({
      __arkme_miniapp_layout_metrics__: true,
      sessionId: SESSION_ID,
      instanceId: epoch,
      viewportWidth: snap.viewport_width,
      viewportHeight: snap.viewport_height,
      sizeClass: snap.size_class,
      sizeMode: snap.size_mode,
      layoutGen: layoutGen
    });
    if (emitEvent && hadPrev) {
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'layout.changed', payload: snap });
    }
    return snap;
  }

  function scheduleLayoutSync(emitEvent) {
    if (typeof window.requestAnimationFrame === 'function') {
      if (layoutSyncFrame) return;
      layoutSyncFrame = window.requestAnimationFrame(function () {
        layoutSyncFrame = 0;
        syncLayoutSnapshot(emitEvent !== false);
      });
      return;
    }
    if (layoutSyncTimer) return;
    layoutSyncTimer = setTimeout(function () {
      layoutSyncTimer = 0;
      syncLayoutSnapshot(emitEvent !== false);
    }, 16);
  }

  var pending = new Map();
  var listeners = new Map();
  var seq = 0;
  var epoch = Math.random().toString(36).slice(2, 8);
  var externalReceiver = typeof window.__ARKME_BRIDGE_RECEIVE__ === 'function' ? window.__ARKME_BRIDGE_RECEIVE__ : null;
  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function byteLength(str) {
    if (encoder) return encoder.encode(str).byteLength;
    return unescape(encodeURIComponent(str)).length;
  }

  function notifyParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, '*');
      }
    } catch (_) {}
  }

  function makeBridgeError(code, message, meta) {
    var err = new Error(message || 'Bridge call failed');
    err.name = 'MiniAppBridgeError';
    err.code = code || 'upstream_unavailable';
    err.meta = meta || {};
    return err;
  }

  var pendingDataChangedOrder = [];
  var pendingDataChangedByCategory = Object.create(null);

  function clonePayload(entry) {
    var out = Object.assign({}, entry);
    if (Array.isArray(entry.collections)) out.collections = entry.collections.slice();
    if (Array.isArray(entry.entity_uids)) out.entity_uids = entry.entity_uids.slice();
    return out;
  }

  function mergeUniqueStrings(a, b) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < a.length; i += 1) {
      if (typeof a[i] === 'string' && !seen[a[i]]) { seen[a[i]] = true; out.push(a[i]); }
    }
    for (var j = 0; j < b.length; j += 1) {
      if (typeof b[j] === 'string' && !seen[b[j]]) { seen[b[j]] = true; out.push(b[j]); }
    }
    return out;
  }

  function mergePendingDataChanged(next) {
    if (!next || typeof next !== 'object') return;
    var cat = (typeof next.category === 'string' && next.category.trim() !== '') ? next.category.trim() : 'unknown';
    var existing = pendingDataChangedByCategory[cat];
    if (cat === 'collection') {
      var nextCols = Array.isArray(next.collections) ? next.collections : (Array.isArray(next.entity_uids) ? next.entity_uids : []);
      var nextSeq = typeof next.latest_seq === 'number' && isFinite(next.latest_seq) ? next.latest_seq : 0;
      var nextFull = next.full_resync_required === true;
      if (!existing) {
        pendingDataChangedOrder.push(cat);
        var created = Object.assign({}, next, {
          category: 'collection',
          collections: mergeUniqueStrings(nextCols, []),
          entity_uids: mergeUniqueStrings(nextCols, []),
          latest_seq: nextSeq
        });
        if (nextFull) created.full_resync_required = true;
        else delete created.full_resync_required;
        pendingDataChangedByCategory[cat] = created;
        return;
      }
      var mergedCols = mergeUniqueStrings(existing.collections || [], nextCols);
      var mergedFull = existing.full_resync_required === true || nextFull;
      var mergedSeq = nextFull ? nextSeq : Math.max(existing.latest_seq || 0, nextSeq);
      var updated = Object.assign({}, existing, next, {
        category: 'collection',
        collections: mergedCols,
        entity_uids: mergedCols.slice(),
        latest_seq: mergedSeq
      });
      if (mergedFull) updated.full_resync_required = true;
      else delete updated.full_resync_required;
      pendingDataChangedByCategory[cat] = updated;
      return;
    }

    var nextUids = Array.isArray(next.entity_uids) ? next.entity_uids : [];
    if (!existing) {
      pendingDataChangedOrder.push(cat);
      var nonCol = Object.assign({}, next);
      if (typeof next.category === 'string' && next.category.trim() !== '') nonCol.category = cat;
      if (Array.isArray(next.entity_uids)) nonCol.entity_uids = mergeUniqueStrings(nextUids, []);
      pendingDataChangedByCategory[cat] = nonCol;
      return;
    }
    var mergedUids = mergeUniqueStrings(existing.entity_uids || [], nextUids);
    var updatedNonCol = Object.assign({}, existing, next);
    if (typeof next.category === 'string' && next.category.trim() !== '') updatedNonCol.category = cat;
    if (mergedUids.length > 0 || Array.isArray(existing.entity_uids) || Array.isArray(next.entity_uids)) {
      updatedNonCol.entity_uids = mergedUids;
    }
    pendingDataChangedByCategory[cat] = updatedNonCol;
  }

  function snapshotPendingDataChanged() {
    var list = [];
    for (var i = 0; i < pendingDataChangedOrder.length; i += 1) {
      var entry = pendingDataChangedByCategory[pendingDataChangedOrder[i]];
      if (entry) list.push(clonePayload(entry));
    }
    return list;
  }

  function clearPendingDataChanged() {
    pendingDataChangedOrder = [];
    pendingDataChangedByCategory = Object.create(null);
  }

  function handleIncoming(msg) {
    if (!msg || msg.v !== 1 || msg.source !== 'host') return;
    if (msg.type === 'event' || msg.type === 'capabilities') {
      var name = msg.type === 'event' ? (msg.event || msg.method || '') : (msg.method || 'capabilities.changed');
      var data = msg.type === 'event' ? (msg.payload || msg.params || {}) : (msg.params || {});
      var set = listeners.get(name);
      if (!set || set.size === 0) {
        if (msg.type === 'event' && name === 'data.changed') {
          mergePendingDataChanged(data);
        }
        return;
      }
      set.forEach(function (fn) { try { fn(data); } catch (_) {} });
      return;
    }
    if (msg.type === 'response' && msg.id) {
      var entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.result && msg.result.ok) {
        entry.resolve(msg.result.data);
      } else {
        var e = msg.result && msg.result.error;
        entry.reject(makeBridgeError(
          e && e.code ? e.code : 'upstream_unavailable',
          e && e.message ? e.message : 'Bridge call failed',
          (msg.result && msg.result.meta) || {}
        ));
      }
    }
  }

  function dispatch(raw) {
    var msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (msg && msg.type === 'event' && msg.event === 'ui.hostModalBusy') {
      externalModalBusy = !!(msg.payload && msg.payload.busy);
      if (externalModalBusy && window.arkmeUI) window.arkmeUI.cancelPending();
      return;
    }
    if (msg && msg.type === 'event' && msg.event === 'ui.pullRefresh') {
      localPullRefresh = true; clearTimeout(localPullRefreshTimer);
      localPullRefreshTimer = setTimeout(function () { localPullRefresh = false; }, 30000);
    }
    try { handleIncoming(msg); } catch (_) {}
    if (typeof externalReceiver === 'function') {
      try { externalReceiver(msg); } catch (_) {}
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.sessionId !== SESSION_ID) return;
    if (data.__arkme_miniapp_bridge_res__ === true) {
      if (data.reply) dispatch(data.reply);
      return;
    }
    if (data.__arkme_miniapp_host_meta__ === true) {
      if (data.sizeMode === 'compact' || data.sizeMode === 'wide' || data.sizeMode === 'maximized') {
        hostSizeMode = data.sizeMode;
        scheduleLayoutSync(true);
      }
      return;
    }
    if (data.__arkme_miniapp_launch_params__ === true && data.launchParams && typeof data.launchParams === 'object') {
      var nextLp = Object.freeze(Object.assign({}, data.launchParams));
      try {
        if (window.mp) window.mp.launchParams = nextLp;
        window.__ARKME_MINIAPP_LAUNCH_PARAMS__ = nextLp;
      } catch (_) {}
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'launch.params', payload: nextLp });
      return;
    }
    if (data.__arkme_miniapp_audit_cmd__ === 'set_theme') {
      var mode = data.themeMode === 'dark' ? 'dark' : 'light';
      currentThemeMode = mode;
      var baseTokens = mode === 'dark' ? ${JSON.stringify(MINIAPP_AUDIT_DARK_THEME)} : ${JSON.stringify(MINIAPP_AUDIT_LIGHT_THEME)};
      var tokens = Object.assign({}, baseTokens, { mode: mode, scheme: mode });
      try {
        var docEl = document.documentElement;
        if (docEl) {
          docEl.setAttribute('data-arkme-theme', mode);
          docEl.setAttribute('data-scheme', mode);
        }
        var rootStyle = docEl && docEl.style;
        if (rootStyle) {
          rootStyle.colorScheme = mode;
          rootStyle.setProperty('--arkme-page', tokens.page);
          rootStyle.setProperty('--arkme-surface', tokens.surface);
          rootStyle.setProperty('--arkme-primary-text', tokens.primary_text);
          rootStyle.setProperty('--arkme-secondary-text', tokens.secondary_text);
          rootStyle.setProperty('--arkme-tertiary-text', tokens.tertiary_text);
          rootStyle.setProperty('--arkme-chip', tokens.chip);
          rootStyle.setProperty('--arkme-border', tokens.border);
          rootStyle.setProperty('--arkme-accent', tokens.accent);
        }
      } catch (_) {}
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'theme.changed', payload: tokens });
      return;
    }
    if (data.__arkme_miniapp_audit_cmd__ === 'run') {
      try {
        var evaluator = ${buildLiveDomAuditEvaluatorSource()};
        var snapshot = evaluator({
          appName: typeof data.appName === 'string' ? data.appName : '',
          themeMode: data.themeMode === 'dark' ? 'dark' : 'light',
          highlightOverflow: data.highlightOverflow === true,
          backButtonVisible: data.backButtonVisible === true
        });
        notifyParent({
          __arkme_miniapp_audit_result__: true,
          sessionId: SESSION_ID,
          requestId: data.requestId || 0,
          snapshot: snapshot
        });
      } catch (err) {
        notifyParent({
          __arkme_miniapp_audit_event__: true,
          sessionId: SESSION_ID,
          kind: 'page_error',
          detail: 'Live audit failed: ' + String(err && err.message ? err.message : err)
        });
      }
      return;
    }
  });

  window.addEventListener('error', function (ev) {
    var msg = String((ev && ev.message) || 'Script error').slice(0, 240);
    if (/localStorage|sessionStorage/i.test(msg) && /security|denied|access/i.test(msg)) {
      notifyParent({
        __arkme_miniapp_audit_event__: true,
        sessionId: SESSION_ID,
        kind: 'local_storage_write',
        detail: msg
      });
    }
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'page_error',
      detail: msg
    });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev && ev.reason;
    var msg = reason && reason.message ? String(reason.message) : String(reason || 'Unhandled rejection');
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'unhandled_rejection',
      detail: msg.slice(0, 240)
    });
  });
  window.addEventListener('securitypolicyviolation', function (ev) {
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'csp_violation',
      detail: String((ev.violatedDirective || 'csp') + ' -> ' + (ev.blockedURI || 'inline')).slice(0, 240)
    });
  });
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      var store = window[name];
      if (!store || typeof store.setItem !== 'function') return;
      var origSet = store.setItem.bind(store);
      store.setItem = function (k, v) {
        notifyParent({
          __arkme_miniapp_audit_event__: true,
          sessionId: SESSION_ID,
          kind: 'local_storage_write',
          detail: name + ':' + String(k).slice(0, 64)
        });
        return origSet(k, v);
      };
    } catch (_) {
      // Under opaque sandbox iframe, accessing window.localStorage throws SecurityError;
      // the window 'error' handler above maps Storage SecurityErrors into local_storage_write.
    }
  });

  try {
    Object.defineProperty(window, '__ARKME_BRIDGE_RECEIVE__', {
      configurable: true,
      enumerable: true,
      get: function () { return dispatch; },
      set: function (fn) {
        externalReceiver = typeof fn === 'function' ? fn : null;
        if (externalReceiver && pendingDataChangedOrder.length > 0) {
          var replays = snapshotPendingDataChanged();
          for (var i = 0; i < replays.length; i += 1) {
            try {
              externalReceiver({
                v: 1,
                type: 'event',
                source: 'host',
                target: 'web',
                event: 'data.changed',
                payload: replays[i]
              });
            } catch (_) {}
          }
        }
      }
    });
  } catch (_) {
    window.__ARKME_BRIDGE_RECEIVE__ = dispatch;
  }

  var localUIModal = false, externalModalBusy = false, localPullRefresh = false, localPullRefreshTimer;
  function postEnvelope(rawOrObj) {
    var envelope = typeof rawOrObj === 'string' ? JSON.parse(rawOrObj) : rawOrObj;
    var startedAt = Date.now();
    var method = envelope && envelope.method ? String(envelope.method) : (envelope && envelope.type ? String(envelope.type) : 'unknown');

    if (!window.parent || window.parent === window) {
      if (envelope && envelope.id) {
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: 'MiniApp must run inside Arkme Desktop Player' }, meta: {} }
          });
        });
      }
      return;
    }

    if (envelope && envelope.type === 'request' && (localUIModal || externalModalBusy || ['mp.ui.confirm','mp.ui.actionSheet','mp.ui.pickDate','mp.ui.pickTime','mp.ui.pickOption','mp.ui.setBackButton','mp.ui.stopPullRefresh'].indexOf(method) >= 0)) {
      var p = envelope.params || {}, kind = method.slice(6);
      var work;
      if (localUIModal || externalModalBusy) work = Promise.reject(makeBridgeError('host_busy', '请先完成当前操作'));
      else if (kind === 'setBackButton') {
        if (typeof p.visible !== 'boolean') work = Promise.reject(makeBridgeError('invalid_request', 'visible 须为布尔值'));
        else { notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: p }); work = Promise.resolve({ visible: p.visible }); }
      } else if (kind === 'stopPullRefresh') {
        var wasRefreshing = localPullRefresh; localPullRefresh = false; clearTimeout(localPullRefreshTimer);
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: {} }); work = Promise.resolve({ stopped: wasRefreshing });
      } else if (!window.arkmeUI) work = Promise.reject(makeBridgeError('bridge_unsupported', '预览 UI 尚未就绪'));
      else { localUIModal = true; notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: 'mp.ui.modalState', params: {active:true} });
        work = window.arkmeUI.presentFallback(kind, p).finally(function () { localUIModal = false; notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: 'mp.ui.modalState', params: {active:false} }); }); }
      work.then(function (data) { dispatch({ v:1, type:'response', id:envelope.id, source:'host', target:'web', method:method, result:{ok:true,data:data,error:null,meta:{}} }); }, function (error) { dispatch({ v:1,type:'response',id:envelope.id,source:'host',target:'web',method:method,result:{ok:false,data:null,error:{code:error.code||'handler_error',message:error.message},meta:{}} }); });
      return;
    }

    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.askArko' ||
      (method === 'mp.ui.openEvidence' && !(envelope.params && typeof envelope.params.kind === 'string' && envelope.params.kind.trim() === 'chat_session'))
    )) {
      notifyParent({
        __arkme_miniapp_ui_req__: true,
        sessionId: SESSION_ID,
        envelope: envelope,
        startedAt: startedAt
      });
      return;
    }

    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.toast' ||
      method === 'mp.ui.setTitle' ||
      method === 'mp.ui.setOrientation' ||
      method === 'mp.ui.getTheme' ||
      method === 'mp.ui.close' ||
      method === 'mp.ui.shareMiniApp' ||
      method === 'mp.ui.saveImage' ||
      method === 'mp.ui.openPhotoGallery' ||
      method === 'mp.ui.saveHostMedia' ||
      method === 'mp.device.haptic' ||
      method === 'mp.device.getInfo' ||
      method === 'mp.device.getLayout' ||
      method === 'mp.audio.playSfx'
    )) {
      var params = envelope.params || {};
      if (method === 'mp.ui.getTheme') {
        var liveThemeTokens = Object.assign(
          {},
          currentThemeMode === 'dark' ? ${JSON.stringify(MINIAPP_AUDIT_DARK_THEME)} : ${JSON.stringify(MINIAPP_AUDIT_LIGHT_THEME)},
          { mode: currentThemeMode, scheme: currentThemeMode }
        );
        notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: true, data: liveThemeTokens, error: null, meta: {} }
          });
        });
        return;
      }
      if (method === 'mp.ui.setOrientation') {
        var rawOrient = typeof params.orientation === 'string' ? params.orientation.trim().toLowerCase() : '';
        if (rawOrient !== 'portrait' && rawOrient !== 'landscape' && rawOrient !== 'auto') {
          Promise.resolve().then(function () {
            dispatch({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
              result: { ok: false, data: null, error: { code: 'invalid_request', message: 'orientation 仅支持 portrait、landscape 或 auto' }, meta: {} }
            });
          });
          return;
        }
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: { orientation: rawOrient } });
        notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: true, data: { orientation: rawOrient, applied: true }, error: null, meta: {} }
          });
        });
        return;
      }
      if (method === 'mp.ui.saveImage') {
        var imgUrl = params && typeof params.data_url === 'string' ? params.data_url : '';
        var imgPrefix = /^data:image\\/(png|jpeg|webp|gif);base64,/.exec(imgUrl);
        var imgErr = '';
        if (!imgPrefix) {
          imgErr = '仅支持保存 PNG、JPEG、WebP 或 GIF 格式的 base64 图片';
        } else {
          var b64 = imgUrl.slice(imgPrefix[0].length);
          var bLen = b64.length;
          var pad = 0;
          if (bLen > 0 && b64.charCodeAt(bLen - 1) === 61) pad += 1;
          if (bLen >= 2 && b64.charCodeAt(bLen - 2) === 61) pad += 1;
          var decBytes = (bLen / 4) * 3 - pad;
          if (bLen === 0 || bLen % 4 !== 0 || pad > 2 || decBytes <= 0 || decBytes > 20 * 1024 * 1024) {
            imgErr = decBytes > 20 * 1024 * 1024 ? '图片体积过大，已拒绝保存' : '图片 base64 编码无效，已拒绝保存';
          } else {
            for (var bi = 0; bi < bLen - pad; bi += 1) {
              var cc = b64.charCodeAt(bi);
              if (!((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 43 || cc === 47)) {
                imgErr = '图片 base64 编码无效，已拒绝保存';
                break;
              }
            }
          }
        }
        if (imgErr) {
          notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: false, durationMs: Date.now() - startedAt });
          Promise.resolve().then(function () {
            dispatch({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
              result: { ok: false, data: null, error: { code: 'invalid_request', message: imgErr }, meta: {} }
            });
          });
          return;
        }
      }
      if (method.indexOf('mp.ui.') === 0) {
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: params });
      }
      var data = method === 'mp.ui.toast' ? { shown: true }
        : method === 'mp.ui.setTitle' ? { title: String(params.title || '') }
        : method === 'mp.ui.close' ? { closed: true }
        : method === 'mp.ui.saveImage' ? { saved: true }
        : method === 'mp.ui.openPhotoGallery' ? { opened: true }
        : method === 'mp.ui.saveHostMedia' ? { saved: true }
        : method === 'mp.device.haptic' ? { ok: true, supported: false }
        : method === 'mp.device.getInfo' ? readDeviceInfo()
        : method === 'mp.device.getLayout' ? syncLayoutSnapshot(false)
        : method === 'mp.audio.playSfx' ? { ok: true, supported: false }
        : { shared: true };
      notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
      Promise.resolve().then(function () {
        dispatch({
          v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
          result: { ok: true, data: data, error: null, meta: {} }
        });
      });
      return;
    }

    notifyParent({
      __arkme_miniapp_bridge_req__: true,
      sessionId: SESSION_ID,
      envelope: envelope,
      startedAt: startedAt
    });
  }

  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.ArkmeMiniAppBridge = {
    postMessage: function (payload) { postEnvelope(payload); }
  };

  function defaultTimeoutFor(method) {
    if (['mp.ui.confirm','mp.ui.actionSheet','mp.ui.pickDate','mp.ui.pickTime','mp.ui.pickOption'].indexOf(method) >= 0) return 600000;
    if (method === 'mp.ai.complete') return AI_TIMEOUT_MS;
    if (
      method.indexOf('mp.media.') === 0 ||
      method === 'mp.notification.requestPermission' ||
      method === 'mp.data.arrangement.delete' ||
      method === 'mp.data.arrangement.update' ||
      method === 'mp.data.arrangement.transition' ||
      method === 'mp.data.record.create' ||
      method === 'mp.data.event.rule.confirm' ||
      method === 'mp.data.event.rule.delete' ||
      method === 'mp.data.event.process.recalibrate' ||
      method === 'mp.data.entity.delete' ||
      method === 'mp.data.entity.cleanup.applyReversible' ||
      method === 'mp.data.entity.cleanup.mergeDuplicates' ||
      method === 'mp.data.entity.cleanup.rollback'
    ) return MODAL_TIMEOUT_MS;
    return DEFAULT_TIMEOUT_MS;
  }

  function callOnce(method, params, timeoutMs) {
    seq += 1;
    var id = 'mp_desktop_' + epoch + '_' + seq;
    var waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : defaultTimeoutFor(method);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(makeBridgeError('timeout', 'Bridge request timed out: ' + method, {}));
      }, waitMs);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      postEnvelope({
        v: 1, type: 'request', id: id, source: 'web', target: 'host',
        method: method, params: params === undefined ? {} : params
      });
    });
  }

  function call(method, params, timeoutMs) {
    var attempt = 0;
    function run() {
      return callOnce(method, params, timeoutMs).catch(function (err) {
        if (err && err.code === 'rate_limited' && attempt < MAX_RATE_LIMIT_RETRIES) {
          attempt += 1;
          var rawDelay = err.meta && typeof err.meta.retry_after_ms === 'number' ? err.meta.retry_after_ms : 1000;
          var delay = Math.min(Math.max(0, rawDelay), 60000);
          return new Promise(function (r) { setTimeout(r, delay); }).then(run);
        }
        throw err;
      });
    }
    return run();
  }

  function onEvent(eventName, listener) {
    if (typeof listener !== 'function') return function () {};
    var set = listeners.get(eventName);
    if (!set) { set = new Set(); listeners.set(eventName, set); }
    set.add(listener);
    if (eventName === 'data.changed' && pendingDataChangedOrder.length > 0) {
      var replays = snapshotPendingDataChanged();
      clearPendingDataChanged();
      Promise.resolve().then(function () {
        if (!set.has(listener)) return;
        for (var i = 0; i < replays.length; i += 1) {
          if (!set.has(listener)) return;
          try { listener(replays[i]); } catch (_) {}
        }
      });
    }
    return function () { set.delete(listener); };
  }

  function ready() { postEnvelope({ v: 1, type: 'ready', source: 'web', target: 'host' }); }

  function kvBatchGet(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    var merged = {};
    function fetchChunk(chunk) {
      if (chunk.length === 0) return Promise.resolve();
      return call(method, { keys: chunk }).then(function (res) {
        if (res && res.items && typeof res.items === 'object') Object.assign(merged, res.items);
      }, function (err) {
        if (err && err.code === 'payload_too_large' && chunk.length > 1) {
          var mid = Math.ceil(chunk.length / 2);
          return fetchChunk(chunk.slice(0, mid)).then(function () { return fetchChunk(chunk.slice(mid)); });
        }
        throw err;
      });
    }
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) { chain = chain.then(function () { return fetchChunk(slice); }); })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return { items: merged }; });
  }

  function kvBatchSet(method, params, maybeValue) {
    var itemsObj = typeof params === 'string' && typeof maybeValue === 'string'
      ? (function () { var o = {}; o[params] = maybeValue; return o; })()
      : (params && params.items && typeof params.items === 'object' ? params.items : {});
    var entries = Object.entries(itemsObj);
    var batch = {};
    var count = 0;
    var bytes = 2;
    var batches = [];
    for (var i = 0; i < entries.length; i += 1) {
      var k = entries[i][0];
      var v = entries[i][1];
      var entryBytes = byteLength(JSON.stringify(k)) + byteLength(JSON.stringify(v)) + 2;
      if (count > 0 && (count >= MAX_STORAGE_BATCH_KEYS || bytes + entryBytes > MAX_STORAGE_BATCH_BYTES)) {
        batches.push(batch); batch = {}; count = 0; bytes = 2;
      }
      batch[k] = v; count += 1; bytes += entryBytes;
    }
    if (count > 0) batches.push(batch);
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    batches.forEach(function (b) {
      chain = chain.then(function () {
        return call(method, { items: b }).then(function (res) { latest = res || latest; });
      });
    });
    return chain.then(function () { return latest; });
  }

  function kvBatchRemove(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    if (keys.length === 0) return call(method, { keys: [] });
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) {
        chain = chain.then(function () {
          return call(method, { keys: slice }).then(function (res) { latest = res || latest; });
        });
      })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return latest; });
  }

  function storageGet(params) { return kvBatchGet('mp.storage.get', params); }
  function storageSet(params, maybeValue) { return kvBatchSet('mp.storage.set', params, maybeValue); }

  if (!window.mp) {
    window.mp = {
      call: call,
      ready: ready,
      onEvent: onEvent,
      launchParams: LAUNCH_PARAMS,
      capabilities: function () { return call('__bridge.capabilities.get', {}); },
      ui: {
        confirm: function (p) { return call('mp.ui.confirm', p || {}, 600000); },
        actionSheet: function (p) { return call('mp.ui.actionSheet', p || {}, 600000); },
        pickTime: function (p) { return call('mp.ui.pickTime', p || {}, 600000); },
        pickDate: function (p) { return call('mp.ui.pickDate', p || {}, 600000); },
        pickOption: function (p) { return call('mp.ui.pickOption', p || {}, 600000); },
        setBackButton: function (p) { return call('mp.ui.setBackButton', p || {}, 600000); },
        stopPullRefresh: function () { return call('mp.ui.stopPullRefresh', {}); },
        toast: function (p) { return call('mp.ui.toast', typeof p === 'string' ? { message: p } : (p || {})); },
        setTitle: function (p) { return call('mp.ui.setTitle', typeof p === 'string' ? { title: p } : (p || {})); },
        setOrientation: function (p) { return call('mp.ui.setOrientation', typeof p === 'string' ? { orientation: p } : (p || {})); },
        getTheme: function () { return call('mp.ui.getTheme', {}); },
        shareMiniApp: function () { return call('mp.ui.shareMiniApp', {}); },
        saveImage: function (p) { return call('mp.ui.saveImage', p || {}); },
        openEvidence: function (p) { return call('mp.ui.openEvidence', p || {}); },
        openMiniApp: function (p) { return call('mp.ui.openMiniApp', p || {}); },
        openTaskForm: function (p) { return call('mp.ui.openTaskForm', p || {}); },
        openMiniApp: function (p) { return call('mp.ui.openMiniApp', p || {}); },
        openPhotoGallery: function (p) { return call('mp.ui.openPhotoGallery', p || {}); },
        saveHostMedia: function (p) { return call('mp.ui.saveHostMedia', p || {}); },
        openEvidence: function (p) { return call('mp.ui.openEvidence', p || {}); },
        openRelationshipDossier: function (p) { return call('mp.ui.openRelationshipDossier', p || {}); },
        askArko: function (p) { return call('mp.ui.askArko', typeof p === 'string' ? { prompt: p } : (p || {})); },
        close: function () { return call('mp.ui.close', {}); }
      },
      host: {
        getSupportedActions: function () { return call('mp.host.getSupportedActions', {}); },
        dispatchAction: function (p) { return call('mp.host.dispatchAction', p || {}, MODAL_TIMEOUT_MS); }
      },
      importJob: {
        pickDirectory: function (p) { return call('mp.importJob.pickDirectory', p || {}, 600000); },
        pickPackage: function (p) { return call('mp.importJob.pickPackage', p || {}, 600000); },
        start: function (p) { return call('mp.importJob.start', p || {}, 30000); },
        list: function (p) { return call('mp.importJob.list', p || {}); },
        pause: function (p) { return call('mp.importJob.pause', p || {}); },
        resume: function (p) { return call('mp.importJob.resume', p || {}); },
        cancel: function (p) { return call('mp.importJob.cancel', p || {}); },
      },
      device: {
        haptic: function (p) { return call('mp.device.haptic', typeof p === 'string' ? { style: p } : (p || {})); },
        getInfo: function () { return call('mp.device.getInfo', {}); },
        getLayout: function () { return call('mp.device.getLayout', {}); }
      },
      audio: {
        playSfx: function (p) { return call('mp.audio.playSfx', typeof p === 'string' ? { preset: p } : (p || {})); }
      },
      local: {
        get: function (p) { return kvBatchGet('mp.local.get', p); },
        set: function (p, maybeVal) { return kvBatchSet('mp.local.set', p, maybeVal); },
        remove: function (p) { return kvBatchRemove('mp.local.remove', p); },
        listKeys: function (p) { return call('mp.local.listKeys', p || {}); },
        getMeta: function () { return call('mp.local.getMeta', {}); },
        clear: function () { return call('mp.local.clear', {}); }
      },
      media: {
        pickImage: function () { return call('mp.media.pickImage', {}); },
        takePhoto: function () { return call('mp.media.takePhoto', {}); },
        recordAudio: function (p) { return call('mp.media.recordAudio', p || {}); },
        scanCode: function () { return call('mp.media.scanCode', {}); },
        pickVideo: function (p) { return call('mp.media.pickVideo', p || {}); }
      },
      storage: {
        get: storageGet,
        set: storageSet,
        remove: function (p) { return call('mp.storage.remove', Array.isArray(p) ? { keys: p } : (p || {})); },
        listKeys: function (p) { return call('mp.storage.listKeys', p || {}); },
        getMeta: function () { return call('mp.storage.getMeta', {}); },
        commitMigration: function (p) { return call('mp.storage.commitMigration', p || {}); }
      },
      collection: {
        upsert: function (p) { return call('mp.collection.upsert', p || {}); },
        delete: function (p) { return call('mp.collection.delete', p || {}); },
        query: function (p) { return call('mp.collection.query', p || {}); },
        sync: function (p) { return call('mp.collection.sync', p || {}); },
        beginMigration: function (p) { return call('mp.collection.beginMigration', p || {}); },
        commitMigration: function (p) { return call('mp.collection.commitMigration', p || {}); },
        abortMigration: function (p) { return call('mp.collection.abortMigration', p || {}); },
        resync: function (p) {
          var opts = p || {};
          var col = typeof opts.collection === 'string' ? opts.collection.trim() : '';
          if (!col) {
            return Promise.reject({ code: 'invalid_request', message: 'collection is required for mp.collection.resync()' });
          }
          var limit = opts.limit || 100;
          var initialAnchor = typeof opts.anchor_seq === 'number' ? opts.anchor_seq : null;
          function runPass(attempt, explicitAnchor) {
            var byId = Object.create(null);
            var storedSchemaVersion = 0;
            var initPromise = explicitAnchor !== null
              ? Promise.resolve({ latest_seq: explicitAnchor })
              : call('mp.collection.sync', { collection: col, since_seq: 0, limit: 1 });
            return initPromise.then(function (headRes) {
              var anchor = (headRes && typeof headRes.latest_seq === 'number') ? headRes.latest_seq : 0;
              storedSchemaVersion = (headRes && typeof headRes.stored_schema_version === 'number') ? headRes.stored_schema_version : 0;
              function pullQuery(cursor) {
                var q = { collection: col, limit: limit };
                if (cursor) q.cursor = cursor;
                return call('mp.collection.query', q).then(function (qRes) {
                  if (qRes && typeof qRes.stored_schema_version === 'number') storedSchemaVersion = qRes.stored_schema_version;
                  var items = (qRes && Array.isArray(qRes.items)) ? qRes.items : [];
                  for (var i = 0; i < items.length; i++) byId[items[i].doc_id] = items[i];
                  if (qRes && qRes.has_more && qRes.next_cursor) return pullQuery(qRes.next_cursor);
                  return anchor;
                });
              }
              function catchUp(sinceSeq) {
                return call('mp.collection.sync', { collection: col, since_seq: sinceSeq, limit: limit }).then(function (sRes) {
                  if (sRes && sRes.full_resync_required) {
                    if (attempt < 2) {
                      var nextAnchor = (typeof sRes.latest_seq === 'number') ? sRes.latest_seq : null;
                      return runPass(attempt + 1, nextAnchor);
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'collection reset during resync; please retry' });
                  }
                  var items = (sRes && Array.isArray(sRes.items)) ? sRes.items : [];
                  var nextSince = sinceSeq;
                  for (var i = 0; i < items.length; i++) {
                    var doc = items[i];
                    if (doc.deleted) delete byId[doc.doc_id]; else byId[doc.doc_id] = doc;
                    if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq;
                  }
                  if (sRes && sRes.has_more && nextSince > sinceSeq) return catchUp(nextSince);
                  var finalSeq = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : nextSince;
                  var list = [];
                  for (var k in byId) if (Object.prototype.hasOwnProperty.call(byId, k)) list.push(byId[k]);
                  return { items: list, latest_seq: finalSeq, stored_schema_version: storedSchemaVersion };
                });
              }
              return pullQuery('').then(function (a) { return catchUp(a); });
            });
          }
          return runPass(0, initialAnchor);
        }
      },
      teamCollection: {
        upsert: function (p) { return call('mp.teamCollection.upsert', p || {}); },
        delete: function (p) { return call('mp.teamCollection.delete', p || {}); },
        query: function (p) { return call('mp.teamCollection.query', p || {}); },
        sync: function (p) { return call('mp.teamCollection.sync', p || {}); },
        resync: function (p) {
          var opts = p || {};
          var teamId = typeof opts.team_id === 'number' && Number.isSafeInteger(opts.team_id) && opts.team_id > 0 ? opts.team_id : 0;
          var col = typeof opts.collection === 'string' ? opts.collection.trim() : '';
          if (!teamId) {
            return Promise.reject({ code: 'invalid_request', message: 'team_id is required for mp.teamCollection.resync()' });
          }
          if (!col) {
            return Promise.reject({ code: 'invalid_request', message: 'collection is required for mp.teamCollection.resync()' });
          }
          var limit = opts.limit || 100;
          var initialAnchor = typeof opts.anchor_seq === 'number' ? opts.anchor_seq : null;
          function runPass(attempt, explicitAnchor) {
            var byId = Object.create(null);
            var initPromise = explicitAnchor !== null
              ? Promise.resolve({ latest_seq: explicitAnchor })
              : call('mp.teamCollection.sync', { team_id: teamId, collection: col, since_seq: 0, limit: 1 });
            return initPromise.then(function (headRes) {
              var anchor = (headRes && typeof headRes.latest_seq === 'number') ? headRes.latest_seq : 0;
              function pullQuery(cursor) {
                var q = { team_id: teamId, collection: col, limit: limit };
                if (cursor) q.cursor = cursor;
                return call('mp.teamCollection.query', q).then(function (qRes) {
                  var items = (qRes && Array.isArray(qRes.items)) ? qRes.items : [];
                  for (var i = 0; i < items.length; i++) byId[items[i].doc_id] = items[i];
                  if (qRes && qRes.has_more && qRes.next_cursor) return pullQuery(qRes.next_cursor);
                  return anchor;
                });
              }
              function catchUp(sinceSeq) {
                return call('mp.teamCollection.sync', { team_id: teamId, collection: col, since_seq: sinceSeq, limit: limit }).then(function (sRes) {
                  var latestAfterSync = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : null;
                  if (
                    (sRes && sRes.full_resync_required) ||
                    (latestAfterSync !== null && (latestAfterSync < anchor || latestAfterSync < sinceSeq))
                  ) {
                    if (attempt < 2) {
                      return runPass(attempt + 1, latestAfterSync);
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'team collection reset during resync; please retry' });
                  }
                  var items = (sRes && Array.isArray(sRes.items)) ? sRes.items : [];
                  var nextSince = sinceSeq;
                  for (var i = 0; i < items.length; i++) {
                    var doc = items[i];
                    if (doc.deleted) delete byId[doc.doc_id]; else byId[doc.doc_id] = doc;
                    if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq;
                  }
                  if (sRes && sRes.has_more && nextSince > sinceSeq) return catchUp(nextSince);
                  var finalSeq = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : nextSince;
                  var list = [];
                  for (var k in byId) if (Object.prototype.hasOwnProperty.call(byId, k)) list.push(byId[k]);
                  return { team_id: teamId, items: list, latest_seq: finalSeq };
                });
              }
              return pullQuery('').then(function (a) { return catchUp(a); });
            });
          }
          return runPass(0, initialAnchor);
        }
      },
      ai: { complete: function (p) { return call('mp.ai.complete', p || {}); } },
      notification: {
        getPermissionStatus: function () { return call('mp.notification.getPermissionStatus', {}); },
        requestPermission: function (p) { return call('mp.notification.requestPermission', p || {}, MODAL_TIMEOUT_MS); },
        send: function (p) { return call('mp.notification.send', p || {}); },
        schedule: {
          upsert: function (p) { return call('mp.notification.schedule.upsert', p || {}); },
          list: function () { return call('mp.notification.schedule.list', {}); },
          delete: function (p) { return call('mp.notification.schedule.delete', p || {}); }
        },
        history: function (p) { return call('mp.notification.history', p || {}); }
      },
      activity: {
        capabilities: function () { return call('mp.activity.capabilities', {}); },
        begin: function (p) { return call('mp.activity.begin', p || {}); },
        emit: function (p) { return call('mp.activity.emit', p || {}); },
        end: function (p) { return call('mp.activity.end', p || {}); }
      },
      data: {
        topic: {
          list: function (p) { return call('mp.data.topic.list', p || {}); },
          resolve: function (p) { return call('mp.data.topic.resolve', p || {}); }
        },
        record: {
          query: function (p) { return call('mp.data.record.query', p || {}); },
          search: function (p) { return call('mp.data.record.search', p || {}); },
          batchGet: function (p) { return call('mp.data.record.batchGet', p || {}); },
          create: function (p) { return call('mp.data.record.create', p || {}); }
        },
        stats: {
          summary: function (p) { return call('mp.data.stats.summary', p || {}); },
          activeTime: function (p) { return call('mp.data.stats.activeTime', p || {}); },
          longRecords: function (p) { return call('mp.data.stats.longRecords', p || {}); },
          keywords: function (p) { return call('mp.data.stats.keywords', p || {}); },
          keywordRecords: function (p) { return call('mp.data.stats.keywordRecords', p || {}); }
        },
        calendar: {
          buckets: function (p) { return call('mp.data.calendar.buckets', p || {}); },
          heat: function (p) { return call('mp.data.calendar.heat', p || {}); },
          dayRecords: function (p) { return call('mp.data.calendar.dayRecords', p || {}); },
          firstRecord: function (p) { return call('mp.data.calendar.firstRecord', p || {}); }
        },
        location: {
          query: function (p) { return call('mp.data.location.query', p || {}); }
        },
        person: {
          resolve: function (p) { return call('mp.data.person.resolve', p || {}); }
        },
        recording: {
          query: function (p) { return call('mp.data.recording.query', p || {}); },
          batchGet: function (p) { return call('mp.data.recording.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.recording.transcript', p || {}); },
          summaries: function (p) { return call('mp.data.recording.summaries', p || {}); },
          summaryRead: function (p) { return call('mp.data.recording.summaryRead', p || {}); },
          resolveSpeakers: function (p) { return call('mp.data.recording.resolveSpeakers', p || {}); }
        },
        call: {
          query: function (p) { return call('mp.data.call.query', p || {}); },
          batchGet: function (p) { return call('mp.data.call.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.call.transcript', p || {}); }
        },
        chat: {
          listConversations: function (p) { return call('mp.data.chat.listConversations', p || {}); },
          queryConversations: function (p) { return call('mp.data.chat.queryConversations', p || {}); },
          resolveConversations: function (p) { return call('mp.data.chat.resolveConversations', p || {}); },
          queryMessages: function (p) { return call('mp.data.chat.queryMessages', p || {}); },
          searchMessages: function (p) { return call('mp.data.chat.searchMessages', p || {}); },
          batchGetMessages: function (p) { return call('mp.data.chat.batchGetMessages', p || {}); },
          readContext: function (p) { return call('mp.data.chat.readContext', p || {}); },
          listMembers: function (p) { return call('mp.data.chat.listMembers', p || {}); },
          listMessageSources: function (p) { return call('mp.data.chat.listMessageSources', p || {}); },
          readMessageChanges: function (p) { return call('mp.data.chat.readMessageChanges', p || {}); },
          readMessageContent: function (p) { return call('mp.data.chat.readMessageContent', p || {}); },
          stats: function (p) { return call('mp.data.chat.stats', p || {}); },
          analysis: {
            capabilities: function (p) { return call('mp.data.chat.analysis.capabilities', p || {}); }
          },
          activity: {
            query: function (p) { return call('mp.data.chat.activity.query', p || {}); },
            participants: function (p) { return call('mp.data.chat.activity.participants', p || {}); },
            messages: function (p) { return call('mp.data.chat.activity.messages', p || {}); }
          },
          words: {
            state: function (p) { return call('mp.data.chat.words.state', p || {}); },
            create: function (p) { return call('mp.data.chat.words.create', p || {}); },
            participants: function (p) { return call('mp.data.chat.words.participants', p || {}); },
            messages: function (p) { return call('mp.data.chat.words.messages', p || {}); }
          }
        },
        anniversary: {
          home: { get: function (p) { return call('mp.data.anniversary.home.get', p || {}); } },
          detail: { get: function (p) { return call('mp.data.anniversary.detail.get', p || {}); } },
          evidence: { open: function (p) { return call('mp.data.anniversary.evidence.open', p || {}); } },
          models: { get: function (p) { return call('mp.data.anniversary.models.get', p || {}); } },
          progress: { get: function (p) { return call('mp.data.anniversary.progress.get', p || {}); } },
          candidate: {
            confirm: function (p) { return call('mp.data.anniversary.candidate.confirm', p || {}); },
            dismiss: function (p) { return call('mp.data.anniversary.candidate.dismiss', p || {}); }
          },
          item: {
            create: function (p) { return call('mp.data.anniversary.item.create', p || {}); },
            delete: function (p) { return call('mp.data.anniversary.item.delete', p || {}); }
          },
          analysis: {
            refresh: function (p) { return call('mp.data.anniversary.analysis.refresh', p || {}); },
            stop: function (p) { return call('mp.data.anniversary.analysis.stop', p || {}); }
          },
          model: {
            activate: function (p) { return call('mp.data.anniversary.model.activate', p || {}); }
          }
        },
        dayReview: {
          capabilities: function (p) { return call('mp.data.dayReview.capabilities', p || {}); },
          monthStatus: function (p) { return call('mp.data.dayReview.monthStatus', p || {}); },
          state: function (p) { return call('mp.data.dayReview.state', p || {}); },
          result: function (p) { return call('mp.data.dayReview.result', p || {}); },
          models: function (p) { return call('mp.data.dayReview.models', p || {}); },
          prompts: function (p) { return call('mp.data.dayReview.prompts', p || {}); },
          source: function (p) { return call('mp.data.dayReview.source', p || {}); },
          evidence: function (p) { return call('mp.data.dayReview.evidence', p || {}); },
          create: function (p) { return call('mp.data.dayReview.create', p || {}); },
          resume: function (p) { return call('mp.data.dayReview.resume', p || {}); }
        },
        arrangement: {
          query: function (p) { return call('mp.data.arrangement.query', p || {}); },
          batchGet: function (p) { return call('mp.data.arrangement.batchGet', p || {}); },
          create: function (p) { return call('mp.data.arrangement.create', p || {}); },
          update: function (p) { return call('mp.data.arrangement.update', p || {}); },
          transition: function (p) { return call('mp.data.arrangement.transition', p || {}); },
          delete: function (p) { return call('mp.data.arrangement.delete', p || {}); }
        },
        event: {
          catalog: {
            list: function (p) { return call('mp.data.event.catalog.list', p || {}); }
          },
          stream: {
            query: function (p) { return call('mp.data.event.stream.query', p || {}); }
          },
          detail: {
            get: function (p) { return call('mp.data.event.detail.get', p || {}); }
          },
          note: {
            create: function (p) { return call('mp.data.event.note.create', p || {}); }
          },
          record: {
            feedback: function (p) { return call('mp.data.event.record.feedback', p || {}); }
          },
          subscription: {
            set: function (p) { return call('mp.data.event.subscription.set', p || {}); }
          },
          rule: {
            draft: function (p) { return call('mp.data.event.rule.draft', p || {}); },
            confirm: function (p) { return call('mp.data.event.rule.confirm', p || {}); },
            update: function (p) { return call('mp.data.event.rule.update', p || {}); },
            delete: function (p) { return call('mp.data.event.rule.delete', p || {}); }
          },
          settings: {
            getSourceScope: function () { return call('mp.data.event.settings.getSourceScope', {}); },
            setSourceScope: function (p) { return call('mp.data.event.settings.setSourceScope', p || {}); }
          },
          model: {
            list: function () { return call('mp.data.event.model.list', {}); },
            mutate: function (p) { return call('mp.data.event.model.mutate', p || {}); }
          },
          process: {
            trigger: function (p) { return call('mp.data.event.process.trigger', p || {}); },
            recalibrate: function (p) { return call('mp.data.event.process.recalibrate', p || {}); }
          }
        },
        entity: {
          home: {
            page: function (p) { return call('mp.data.entity.home.page', p || {}); }
          },
          detail: {
            get: function (p) { return call('mp.data.entity.detail.get', p || {}); }
          },
          records: {
            list: function (p) { return call('mp.data.entity.records.list', p || {}); }
          },
          update: function (p) { return call('mp.data.entity.update', p || {}); },
          delete: function (p) { return call('mp.data.entity.delete', p || {}); },
          cleanup: {
            overview: function () { return call('mp.data.entity.cleanup.overview', {}); },
            scanStart: function (p) { return call('mp.data.entity.cleanup.scanStart', p || {}); },
            scanStatus: function (p) { return call('mp.data.entity.cleanup.scanStatus', p || {}); },
            items: function (p) { return call('mp.data.entity.cleanup.items', p || {}); },
            applyReversible: function (p) { return call('mp.data.entity.cleanup.applyReversible', p || {}); },
            mergeDuplicates: function (p) { return call('mp.data.entity.cleanup.mergeDuplicates', p || {}); },
            rollback: function (p) { return call('mp.data.entity.cleanup.rollback', p || {}); }
          }
        },
        teamAgent: {
          query: function (p) { return call('mp.data.teamAgent.query', p || {}); },
          mutate: function (p) { return call('mp.data.teamAgent.mutate', p || {}); },
          manage: function (p) { return call('mp.data.teamAgent.manage', p || {}); }
        },
        teamIntake: {
          query: function (p) { return call('mp.data.teamIntake.query', p || {}); },
          mutate: function (p) { return call('mp.data.teamIntake.mutate', p || {}); },
          manage: function (p) { return call('mp.data.teamIntake.manage', p || {}); }
        },
        contacts: {
          query: function (p) { return call('mp.data.contacts.query', p || {}); },
          mutate: function (p) { return call('mp.data.contacts.mutate', p || {}); }
        },
        mail: {
          query: function (p) { return call('mp.data.mail.query', p || {}); },
          mutate: function (p) { return call('mp.data.mail.mutate', p || {}); }
        },
        wechatImport: {
          query: function (p) { return call('mp.data.wechatImport.query', p || {}); },
          manage: function (p) { return call('mp.data.wechatImport.manage', p || {}); }
        },
        dingtalkArchive: {
          bindQuery: function (p) { return call('mp.data.dingtalkArchive.bindQuery', p || {}); },
          bindMutate: function (p) { return call('mp.data.dingtalkArchive.bindMutate', p || {}); },
          boundQuery: function (p) { return call('mp.data.dingtalkArchive.boundQuery', p || {}); },
          boundMutate: function (p) { return call('mp.data.dingtalkArchive.boundMutate', p || {}); },
          query: function (p) { return call('mp.data.dingtalkArchive.query', p || {}); },
          manage: function (p) { return call('mp.data.dingtalkArchive.manage', p || {}); }
        }
      },
      room: {
        getContext: function () { return call('mp.room.getContext', {}); },
        inviteToChat: function (p) { return call('mp.room.inviteToChat', p || {}); },
        shareCurrentRoom: function (p) { return call('mp.room.shareCurrentRoom', p || {}); },
        createOpenRoom: function (p) { return call('mp.room.createOpenRoom', p || {}); },
        getSnapshot: function (p) { return call('mp.room.getSnapshot', p || {}); },
        claimSeat: function (p) { return call('mp.room.claimSeat', p || {}); },
        leaveSeat: function (p) { return call('mp.room.leaveSeat', p || {}); },
        setReady: function (p) { return call('mp.room.setReady', p || {}); },
        updateStatus: function (p) { return call('mp.room.updateStatus', p || {}); },
        emitMilestone: function (p) { return call('mp.room.emitMilestone', p || {}); },
        host: {
          kick: function (p) { return call('mp.room.host.kick', p || {}); },
          lock: function (p) { return call('mp.room.host.lock', p || {}); }
        },
        state: {
          upsert: function (p) { return call('mp.room.state.upsert', p || {}); },
          delete: function (p) { return call('mp.room.state.delete', p || {}); },
          query: function (p) { return call('mp.room.state.query', p || {}); },
          sync: function (p) { return call('mp.room.state.sync', p || {}); }
        },
        realtime: {
          connect: function (p) { return call('mp.room.realtime.connect', p || {}); },
          send: function (p) { return call('mp.room.realtime.send', p || {}); },
          disconnect: function () { return call('mp.room.realtime.disconnect', {}); },
          getStatus: function () { return call('mp.room.realtime.getStatus', {}); }
        }
      },
      conversation: {
        getContext: function () { return call('mp.conversation.getContext', {}); },
        getMountSettings: function () { return call('mp.conversation.getMountSettings', {}); },
        openMountPicker: function () { return call('mp.conversation.openMountPicker', {}); },
        pickContext: function () { return call('mp.conversation.pickContext', {}); },
        listSpaces: function (p) { return call('mp.conversation.listSpaces', p || {}); },
        listMembers: function (p) { return call('mp.conversation.listMembers', p || {}); },
        listCommonGroups: function (p) { return call('mp.conversation.listCommonGroups', p || {}); },
        collection: {
          upsert: function (p) { return call('mp.conversation.collection.upsert', p || {}); },
          delete: function (p) { return call('mp.conversation.collection.delete', p || {}); },
          query: function (p) { return call('mp.conversation.collection.query', p || {}); },
          sync: function (p) { return call('mp.conversation.collection.sync', p || {}); },
          resync: function (p) { return call('mp.conversation.collection.resync', p || {}); }
        }
      }${isSystemApp ? `,
      surface: {
        refresh: function (p) { return call('mp.surface.refresh', p || {}); }
      },
      systemAccount: {
        getSnapshot: function (p) { return call('mp.systemAccount.getSnapshot', p || {}); },
        controlDesktop: function (p) { return call('mp.systemAccount.controlDesktop', p || {}, 600000); },
        setDesktopMute: function (p) { return call('mp.systemAccount.setDesktopMute', p || {}); },
        logoutDevice: function (p) { return call('mp.systemAccount.logoutDevice', p || {}, 600000); },
        logoutDevicesBatch: function (p) { return call('mp.systemAccount.logoutDevicesBatch', p || {}, 600000); },
        forgetDevice: function (p) { return call('mp.systemAccount.forgetDevice', p || {}, 600000); },
        forgetDevicesBatch: function (p) { return call('mp.systemAccount.forgetDevicesBatch', p || {}, 600000); },
        revokeExternalCredential: function (p) { return call('mp.systemAccount.revokeExternalCredential', p || {}, 600000); },
        listAccessAudit: function (p) { return call('mp.systemAccount.listAccessAudit', p || {}); },
        listEvents: function (p) { return call('mp.systemAccount.listEvents', p || {}); },
        listTrusted: function (p) { return call('mp.systemAccount.listTrusted', p || {}); },
        openFileTransfer: function (p) { return call('mp.systemAccount.openFileTransfer', p || {}); }
      }` : ''}
    };
  }

  // Initialize single-source-of-truth viewport/layout adapter after window.mp is installed.
  syncLayoutSnapshot(false);
  var onResize = function () { scheduleLayoutSync(true); };
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }
  if (typeof ResizeObserver === 'function' && typeof document !== 'undefined' && document && document.documentElement) {
    try {
      layoutObserver = new ResizeObserver(function () { scheduleLayoutSync(true); });
      layoutObserver.observe(document.documentElement);
    } catch (_) {
      layoutObserver = null;
    }
  }
  if (typeof document !== 'undefined' && document && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', function () { scheduleLayoutSync(false); }, { once: true });
  }
  function cleanupLayoutAdapter() {
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onResize);
    }
    if (layoutSyncFrame && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(layoutSyncFrame);
      layoutSyncFrame = 0;
    }
    if (layoutSyncTimer) {
      clearTimeout(layoutSyncTimer);
      layoutSyncTimer = 0;
    }
    if (layoutObserver) {
      try { layoutObserver.disconnect(); } catch (_) {}
      layoutObserver = null;
    }
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', cleanupLayoutAdapter);
    window.addEventListener('unload', cleanupLayoutAdapter);
  }
})();`
}

export function injectDesktopPreviewHead(
  html: string,
  display?: MiniAppDisplayDeclaration,
  themeMode: 'light' | 'dark' = 'light',
  privacyTier?: MiniAppPrivacyTier,
): string {
  const themeTokens = themeMode === 'dark' ? MINIAPP_AUDIT_DARK_THEME : MINIAPP_AUDIT_LIGHT_THEME
  const layoutMode = display?.layout === 'responsive' ? 'responsive' : 'compact'
  const themeStyle = `<style data-arkme-theme="v1" data-arkme-theme-mode="${themeMode}">${buildThemeVariablesCss(themeTokens)}${buildDesktopAppShellBaselineCSS(display)}</style>`
  const bridgeTag = `<script src="./__arkme_desktop_mp_bridge__.js"></script>`
  const injection = `${themeStyle}${display?.ui_kit === 'arkme-v1' ? `<style data-arkme-ui="v1">${ARKME_UI_CSS}</style>` : ''}${bridgeTag}<script src="./__arkme_native_ui__.js"></script>`
  let withAttrs = html
  const isStrict = privacyTier === 'strict_isolated'
  if (/<html\b[^>]*>/i.test(withAttrs)) {
    withAttrs = withAttrs.replace(/<html\b([^>]*)>/i, (_match, rawAttrs: string) => {
      // Strip any pre-existing theme attributes (matching whitespace-delimited attribute names only)
      // so host-resolved themeMode always wins on first paint without clobbering prefixed attributes.
      const cleanedAttrs = rawAttrs
        .replace(/(^|\s)data-arkme-theme=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(^|\s)data-scheme=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      const additions: string[] = []
      if (!/\bdata-arkme-host=/i.test(cleanedAttrs)) additions.push('data-arkme-host="desktop"')
      if (!/\bdata-arkme-layout-mode=/i.test(cleanedAttrs)) additions.push(`data-arkme-layout-mode="${layoutMode}"`)
      additions.push(`data-arkme-theme="${themeMode}"`)
      additions.push(`data-scheme="${themeMode}"`)
      if (isStrict && !/\bdata-sensitive=/i.test(cleanedAttrs)) additions.push('data-sensitive="true"')
      if (isStrict && !/\bdata-sentry-block=/i.test(cleanedAttrs)) additions.push('data-sentry-block="true"')
      return `<html${cleanedAttrs} ${additions.join(' ')}>`
    })
  }
  if (isStrict && /<body\b[^>]*>/i.test(withAttrs)) {
    withAttrs = withAttrs.replace(/<body\b([^>]*)>/i, (_match, attrs: string) => {
      const additions: string[] = []
      if (!/\bdata-sensitive=/i.test(attrs)) additions.push('data-sensitive="true"')
      if (!/\bdata-sentry-block=/i.test(attrs)) additions.push('data-sentry-block="true"')
      return additions.length > 0 ? `<body${attrs} ${additions.join(' ')}>` : `<body${attrs}>`
    })
  }
  if (/<head\b[^>]*>/i.test(withAttrs)) {
    return withAttrs.replace(/<head\b[^>]*>/i, (match) => `${match}${injection}`)
  }
  return `${injection}${withAttrs}`
}

const DESKTOP_CHAT_RANGE_VALUES = new Set(['all', 'direct_only', 'group_only', 'selected_chats'])
const DESKTOP_TEAM_RANGE_SCOPES = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

function isDesktopAllOnlyGrantScope(scope: string): boolean {
  return isMiniAppAllOnlyGrantScope(scope)
}

function isDesktopChatReadGrantScope(scope: string): boolean {
  return scope === 'chat:read'
}

function isDesktopTeamRangeGrantScope(scope: string): boolean {
  return DESKTOP_TEAM_RANGE_SCOPES.has(scope)
}

function sanitizeAllowedTeamIds(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) return undefined
  const seen = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) return undefined
    seen.add(item)
  }
  return [...seen].sort((a, b) => a - b)
}

function sanitizeAllowedChatSessionUids(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) return undefined
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') return undefined
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 128) return undefined
    seen.add(trimmed)
  }
  return [...seen]
}

function cloneWireGrant(g: DesktopMiniAppGrantInput): DesktopMiniAppGrantInput {
  return {
    scope: g.scope,
    range: g.range,
    ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
    ...(g.allowed_team_ids ? { allowed_team_ids: [...g.allowed_team_ids] } : {}),
    ...(g.allowed_chat_session_uids ? { allowed_chat_session_uids: [...g.allowed_chat_session_uids] } : {}),
  }
}

function teamIntakeGrantExceedsRead(
  grant: DesktopMiniAppGrantInput,
  readGrant: DesktopMiniAppGrantInput | undefined,
): boolean {
  if (grant.scope !== 'team_intake:write' && grant.scope !== 'team_intake:manage') return false
  if (!readGrant) return true
  if (readGrant.range === 'all') return false
  if (readGrant.range !== 'selected_teams') return true
  if (grant.range === 'all') return true
  if (grant.range !== 'selected_teams') return true
  const readSet = new Set(readGrant.allowed_team_ids ?? [])
  const targetIds = grant.allowed_team_ids ?? []
  return targetIds.length === 0 || targetIds.some((id) => !readSet.has(id))
}

function extractStrictPositiveTeamId(payload: Record<string, unknown> | undefined): number | undefined {
  if (!payload) return undefined
  for (const key of Object.keys(payload)) {
    if (key !== 'team_id' && key.trim().toLowerCase() === 'team_id') {
      return undefined
    }
  }
  const raw = payload.team_id
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) return undefined
  return raw
}

interface LocalTeamCollectionDoc {
  collection: string
  doc_id: string
  team_id: number
  version: number
  seq: number
  sort_key?: string | undefined
  tags?: string[] | undefined
  summary?: string | undefined
  payload?: Record<string, unknown> | undefined
  permissions: { can_edit: boolean; can_delete: boolean }
  deleted: boolean
  created_at: number
  updated_at: number
}

interface LocalTeamCollectionBucket {
  docs: Map<string, LocalTeamCollectionDoc>
  seq: number
  idempotency: Map<string, Record<string, unknown>>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateTeamAgentBridgeParams(method: string, params: Record<string, unknown>): string | undefined {
  const action = typeof params.action === 'string' ? params.action.trim() : ''
  if (!action) {
    return `${method} 需要非空 action 字符串`
  }
  if (params.payload !== undefined && !isPlainObject(params.payload)) {
    return `${method} 的 payload 必须为普通 JSON 对象`
  }
  return undefined
}

function validateEventBridgeParams(method: string, params: Record<string, unknown>): string | undefined {
  const nonEmptyString = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  switch (method) {
    case 'mp.data.event.detail.get':
      return nonEmptyString(params.event_id) ? undefined : 'event.detail.get 需要非空 event_id'
    case 'mp.data.event.note.create':
      return nonEmptyString(params.text) ? undefined : 'event.note.create 需要非空 text'
    case 'mp.data.event.record.feedback': {
      const recId = nonEmptyString(params.event_record_id)
      const action = nonEmptyString(params.action)
      if (!recId || !action || !['dismiss', 'reclassify', 'edit_fields'].includes(action)) {
        return 'event.record.feedback 需要合法的 event_record_id 与 action'
      }
      return undefined
    }
    case 'mp.data.event.subscription.set':
      return nonEmptyString(params.event_id) && typeof params.subscribed === 'boolean'
        ? undefined
        : 'event.subscription.set 需要非空 event_id 与布尔值 subscribed'
    case 'mp.data.event.rule.draft':
      return nonEmptyString(params.message) ? undefined : 'event.rule.draft 需要非空 message'
    case 'mp.data.event.rule.confirm':
      return nonEmptyString(params.draft_id) && nonEmptyString(params.request_id)
        ? undefined
        : 'event.rule.confirm 需要非空 draft_id 与 request_id'
    case 'mp.data.event.rule.update':
      return nonEmptyString(params.event_id) ? undefined : 'event.rule.update 需要非空 event_id'
    case 'mp.data.event.rule.delete':
      return nonEmptyString(params.event_id) ? undefined : 'event.rule.delete 需要非空 event_id'
    case 'mp.data.event.settings.getSourceScope':
    case 'mp.data.event.model.list':
      return Object.keys(params).length === 0 ? undefined : `${METHOD_TO_OPERATION_ID[method] ?? method} 不接受额外参数`
    case 'mp.data.event.settings.setSourceScope':
      return Array.isArray(params.source_channels) &&
        params.source_channels.length > 0 &&
        params.source_channels.every((channel) => typeof channel === 'string' && channel.trim() !== '')
        ? undefined
        : '至少需保留 1 个有效的事件识别数据渠道'
    case 'mp.data.event.model.mutate': {
      const action = nonEmptyString(params.action)?.toLowerCase()
      const routeKey = nonEmptyString(params.route_key)
      if (!action || !['enable', 'select', 'activate', 'retry', 'disable'].includes(action) || !routeKey) {
        return 'event.model.mutate 需要合法的 action 与非空 route_key'
      }
      return undefined
    }
    case 'mp.data.event.process.recalibrate': {
      if (params.range_key !== undefined) {
        if (typeof params.range_key !== 'string') return 'range_key 仅支持 7d、30d 或 all'
        const rangeKey = params.range_key.trim()
        if (!['', '7d', '30d', 'all'].includes(rangeKey)) {
          return 'range_key 仅支持 7d、30d 或 all'
        }
      }
      return undefined
    }
    case 'mp.data.entity.home.page':
      if (params.section !== undefined && params.section !== '' && params.section !== 'entities') {
        return 'entity.home.page 仅允许 section=entities'
      }
      return undefined
    case 'mp.data.entity.detail.get':
    case 'mp.data.entity.records.list':
    case 'mp.data.entity.update':
    case 'mp.data.entity.delete':
      return nonEmptyString(params.entity_id) ? undefined : `${method} 需要非空 entity_id`
    case 'mp.data.entity.cleanup.overview':
      return Object.keys(params).length === 0 ? undefined : 'getEntityCleanupOverview 不接受额外参数'
    case 'mp.data.entity.cleanup.items':
      return nonEmptyString(params.bucket) ? undefined : 'entity.cleanup.items 需要非空 bucket'
    case 'mp.data.entity.cleanup.applyReversible':
      return Array.isArray(params.buckets) && params.buckets.length > 0 ? undefined : 'entity.cleanup.applyReversible 需要非空 buckets'
    case 'mp.data.entity.cleanup.mergeDuplicates':
      return Array.isArray(params.merge_groups) && params.merge_groups.length > 0 ? undefined : 'entity.cleanup.mergeDuplicates 需要非空 merge_groups'
    case 'mp.data.entity.cleanup.rollback':
      return nonEmptyString(params.batch_id) ? undefined : 'entity.cleanup.rollback 需要非空 batch_id'
    default:
      return undefined
  }
}

function highRiskConfirmationInfo(method: string, params: Record<string, unknown>, appName: string): {
  title: string
  summary: string
  itemCount: number
  isDestructive: boolean
} | undefined {
  if (method === 'mp.data.arrangement.delete') {
    const items = Array.isArray(params.items) ? params.items : []
    const count = Math.max(1, items.length)
    return {
      title: '确认删除安排',
      summary: `该小程序请求删除 ${count} 条安排，删除后无法恢复，请确认是否继续。`,
      itemCount: count,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.arrangement.update' || method === 'mp.data.arrangement.transition' || method === 'mp.data.record.create') {
    const items = Array.isArray(params.items) ? params.items : []
    if (items.length > BATCH_CONFIRM_THRESHOLD) {
      const label = method === 'mp.data.record.create' ? '批量写入快记' : '批量修改安排'
      return {
        title: `确认${label}`,
        summary: `该小程序请求一次性${label} ${items.length} 条（超过 ${BATCH_CONFIRM_THRESHOLD} 条安全阈值），请确认是否继续。`,
        itemCount: items.length,
        isDestructive: false,
      }
    }
  }
  if (method === 'mp.data.event.rule.confirm') {
    const overrides = params.overrides && typeof params.overrides === 'object' && !Array.isArray(params.overrides)
      ? (params.overrides as Record<string, unknown>)
      : undefined
    const rawName = typeof overrides?.name === 'string' ? overrides.name.trim() : ''
    const sampleName = rawName !== '' ? rawName : '自定义事件规则'
    return {
      title: '确认创建并订阅事件',
      summary: `小程序「${appName}」请求创建自定义事件「${sampleName}」，创建后将自动订阅并回溯近期历史记录，是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.event.rule.delete') {
    const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : ''
    const deleteRecords = params.delete_records === true
    return {
      title: '确认删除自定义事件',
      summary: deleteRecords
        ? `小程序「${appName}」请求删除自定义事件「${eventId}」并同步清除其历史记录，该操作不可撤销，是否继续？`
        : `小程序「${appName}」请求归档删除自定义事件「${eventId}」（默认保留历史记录），是否继续？`,
      itemCount: 1,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.event.process.recalibrate') {
    const rangeKey = typeof params.range_key === 'string' ? params.range_key.trim() : '30d'
    const rangeLabel = rangeKey === '7d' ? '近 7 天' : rangeKey === 'all' ? '全部历史' : '近 30 天'
    return {
      title: '确认重新校准事件记录',
      summary: `小程序「${appName}」请求使用当前活跃模型非破坏性重新校准${rangeLabel}的事件记录（不会覆盖你手动编辑或驳回的结果），是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.entity.delete') {
    const blockFuture = params.block_future === true
    const rawName = typeof params.display_name === 'string' ? params.display_name.trim().slice(0, 80) : ''
    const targetLabel = rawName ? `「${rawName}」` : '该实体'
    return {
      title: blockFuture ? '确认不是实体并拉黑' : '确认删除实体',
      summary: blockFuture
        ? `小程序「${appName}」请求将实体${targetLabel}标记为非实体并拉黑（后续自动识别不再提取），是否继续？`
        : `小程序「${appName}」请求删除实体${targetLabel}（将从实体列表中移除），是否继续？`,
      itemCount: 1,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.entity.cleanup.applyReversible') {
    const buckets = Array.isArray(params.buckets) ? params.buckets : []
    const count = Math.max(1, buckets.length)
    return {
      title: '确认执行可撤销整理',
      summary: `小程序「${appName}」请求对 ${count} 个分桶执行历史实体整理（支持 7 天内一键撤销），是否继续？`,
      itemCount: count,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.entity.cleanup.mergeDuplicates') {
    const groups = Array.isArray(params.merge_groups) ? params.merge_groups : []
    const count = Math.max(1, groups.length)
    return {
      title: '不可撤销：确认归并重复实体',
      summary: `小程序「${appName}」请求将 ${count} 组重复实体永久合并，此操作不可撤销，请确认已核对分组后再继续。`,
      itemCount: count,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.entity.cleanup.rollback') {
    return {
      title: '确认撤销整理批次',
      summary: `小程序「${appName}」请求撤销历史实体整理批次，恢复被收起、改类或关联的实体，是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  return undefined
}

interface PersistedDesktopGrantRecord {
  installationId: string
  extensionId: string
  version: string
  webSha256: string
  grants: DesktopMiniAppGrantInput[]
  declaredScopes?: string[]
  declaredScopesIncomplete?: boolean
  updatedAt: number
}

export class ArkmeDesktopMiniAppRuntime {
  private readonly sessions = new Map<string, DesktopMiniAppSessionInternal>()
  private readonly pullLocksByDestDir = new Map<string, Promise<unknown>>()
  private accountEpoch = 0

  private async resolveCanonicalLockKey(targetPath: string): Promise<string> {
    let current = path.resolve(targetPath)
    const trailing: string[] = []
    while (true) {
      try {
        const real = await fsp.realpath(current)
        return trailing.length === 0 ? real : path.join(real, ...trailing.reverse())
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
        const parent = path.dirname(current)
        if (parent === current) return trailing.length === 0 ? current : path.join(current, ...trailing.reverse())
        trailing.push(path.basename(current))
        current = parent
      }
    }
  }

  private async withPullDestinationLock<T>(destDir: string, work: () => Promise<T>): Promise<T> {
    const key = await this.resolveCanonicalLockKey(destDir)
    const previous = this.pullLocksByDestDir.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const chain = previous.then(() => current)
    this.pullLocksByDestDir.set(key, chain)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (this.pullLocksByDestDir.get(key) === chain) {
        this.pullLocksByDestDir.delete(key)
      }
    }
  }
  private readonly pendingConfirmations = new Map<string, PendingConfirmation>()
  private readonly lastSurfaceRefreshAtBySession = new Map<string, number>()
  private readonly persistedGrants = new Map<string, PersistedDesktopGrantRecord>()
  private readonly persistedPublicSocialAckUserIds = new Set<number>()
  private readonly localTeamCollections = new Map<string, LocalTeamCollectionBucket>()
  private readonly grantRevisions = new Map<string, number>()
  private readonly grantMutationQueue = new Map<string, Promise<void>>()
  private persistedGrantsLoaded = false
  private latestSessionId: string | undefined
  private readonly cacheDir: string
  private readonly persistGrantsToDisk: boolean
  private readonly fetchImpl: typeof fetch
  private readonly signingRings: MiniAppTrustedSigningRings
  private readonly trustedKeys: ReadonlyMap<string, string>
  private readonly systemTrustedKeys: ReadonlyMap<string, string>
  private readonly officialTrustedKeys: ReadonlyMap<string, string>
  private server: http.Server | undefined
  private serverInitPromise: Promise<number> | undefined
  private isolatedPort = 0
  private readonly extraFrameAncestors = new Set<string>()
  private readonly inFlightAvatarControls = new WeakMap<
    Promise<{ data: Buffer; mimeType: string } | null>,
    { controller: AbortController; waiters: number; settled: boolean }
  >()

  constructor(private readonly options: ArkmeDesktopMiniAppRuntimeOptions) {
    this.persistGrantsToDisk = typeof options.cacheDirectory === 'string' && options.cacheDirectory.trim() !== ''
    this.cacheDir = options.cacheDirectory ?? path.join(os.tmpdir(), 'arkme-miniapp-desktop-preview')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.signingRings = resolveMiniAppTrustedSigningRings(options.environment ?? 'prod', options.trustedSigningKeys)
    const explicitSystemKeys = parseTrustedKeys(options.systemTrustedSigningKeys)
    const explicitOfficialKeys = parseTrustedKeys(options.officialTrustedSigningKeys)
    this.trustedKeys = this.signingRings.publicKeys
    this.systemTrustedKeys = new Map([...this.signingRings.systemKeys, ...explicitSystemKeys])
    this.officialTrustedKeys = new Map([...this.signingRings.officialKeys, ...explicitOfficialKeys])
  }

  hasSession(sessionId: string): boolean {
    const trimmed = sessionId.trim()
    return trimmed !== '' && this.sessions.has(trimmed)
  }

  isVerifiedSystemSession(sessionId: string, systemSlug: string, expectedUserId?: number): boolean {
    const session = this.sessions.get(sessionId.trim())
    if (!session || session.trustTier !== 'system' || session.systemSlug !== systemSlug.trim() || !session.grantsConfirmed) {
      return false
    }
    if (expectedUserId !== undefined && expectedUserId > 0 && session.userId !== expectedUserId) {
      return false
    }
    return true
  }

  async verifyActiveSystemSession(sessionId: string, systemSlug: string): Promise<boolean> {
    const currentUid = (await this.options.currentUserId()) ?? 0
    return this.isVerifiedSystemSession(sessionId, systemSlug, currentUid > 0 ? currentUid : undefined)
  }

  async verifyBoundConversationContext(sessionId: string): Promise<DesktopMiniAppConversationContext | undefined> {
    const verified = await this.verifyBoundConversationChatRead(sessionId)
    return verified?.context
  }

  /**
   * Authoritative synchronous check: whether `session` is bound to a `direct` or `group`
   * conversation AND currently holds confirmed `chat:read` authorization whose grant range
   * covers that exact bound conversation.
   */
  private hasBoundConversationChatRead(session: DesktopMiniAppSessionInternal): boolean {
    const convCtx = session.conversationContext
    if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'group')) return false
    if (!session.grantsConfirmed) return false
    const chatGrant = session.grantedPermissions.find((g) => g.scope === 'chat:read')
    if (!chatGrant) return false
    if (
      (chatGrant.range === 'direct_only' && convCtx.kind !== 'direct') ||
      (chatGrant.range === 'group_only' && convCtx.kind !== 'group') ||
      (chatGrant.range === 'selected_chats' && (!convCtx.chatSessionUid || !(chatGrant.allowed_chat_session_uids ?? []).includes(convCtx.chatSessionUid)))
    ) {
      return false
    }
    return true
  }

  /**
   * Verifies that `sessionId` is an active conversation-bound MiniApp session belonging
   * to the currently authenticated user AND holding confirmed `chat:read` authorization
   * whose grant range covers the bound conversation.
   */
  async verifyBoundConversationChatRead(
    sessionId: string,
  ): Promise<{ context: DesktopMiniAppConversationContext; userId: number; accountScope: string } | undefined> {
    const session = this.sessions.get(sessionId.trim())
    if (!session || !session.conversationContext) return undefined
    const currentUid = (await this.options.currentUserId()) ?? 0
    if (currentUid <= 0) return undefined
    if (session.userId !== undefined && session.userId > 0 && currentUid !== session.userId) {
      return undefined
    }
    if (!this.hasBoundConversationChatRead(session)) return undefined
    const env = this.options.environment ?? 'prod'
    return {
      context: { ...session.conversationContext },
      userId: currentUid,
      accountScope: `${env}:${currentUid}`,
    }
  }

  destroySession(sessionId: string): { destroyed: boolean } {
    const trimmed = sessionId.trim()
    const session = this.sessions.get(trimmed)
    if (!session) return { destroyed: false }
    session.destroyed = true
    try { session.lifecycleController.abort(new Error('session_destroyed')) } catch { /* ignore */ }
    this.finalizeOpenActivities(session)
    this.closeSession({ sessionId: trimmed })
    this.clearSessionAvatarCaches(session)
    for (const controller of session.archiveMediaControllers) {
      try { controller.abort(new Error('session_destroyed')) } catch { /* ignore */ }
    }
    session.archiveMediaControllers.clear()
    this.sessions.delete(trimmed)
    if (this.latestSessionId === trimmed) {
      this.latestSessionId = undefined
    }
    return { destroyed: true }
  }

  /**
   * Host-only helper returning numeric `allowed_team_ids` per scope for an active session.
   * Callers (such as `host-api.ts`) MUST reverse-map these via `TeamAppService` into opaque
   * viewer-scoped `teamRef`s and NEVER expose raw numeric IDs to the renderer layer.
   */
  getSessionGrantedTeamIds(sessionId: string): Map<string, number[]> {
    const out = new Map<string, number[]>()
    const session = this.sessions.get(sessionId.trim())
    if (!session) return out
    const source = this.authoritativeGrantsForSession(session)
    for (const grant of source) {
      if (grant.range === 'selected_teams' && Array.isArray(grant.allowed_team_ids) && grant.allowed_team_ids.length > 0) {
        out.set(grant.scope, [...grant.allowed_team_ids])
      }
    }
    return out
  }

  private grantsStorePath(): string {
    return path.join(this.cacheDir, 'grants-v1.json')
  }

  private ensurePersistedGrantsLoaded(): void {
    if (this.persistedGrantsLoaded) return
    this.persistedGrantsLoaded = true
    if (!this.persistGrantsToDisk) return
    const filePath = this.grantsStorePath()
    if (!existsSync(filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const ackList = (parsed as { publicSocialAckUserIds?: unknown }).publicSocialAckUserIds
      if (Array.isArray(ackList)) {
        for (const uid of ackList) {
          if (typeof uid === 'number' && Number.isSafeInteger(uid) && uid > 0) {
            this.persistedPublicSocialAckUserIds.add(uid)
          }
        }
      }
      const entries = (parsed as { entries?: unknown }).entries
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return
      for (const [key, raw] of Object.entries(entries as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const rec = raw as Record<string, unknown>
        const installationId = typeof rec.installationId === 'string' ? rec.installationId.trim() : ''
        const extensionId = typeof rec.extensionId === 'string' ? rec.extensionId.trim() : ''
        const version = typeof rec.version === 'string' ? rec.version.trim() : ''
        const webSha256 = typeof rec.webSha256 === 'string' ? rec.webSha256.trim().toLowerCase() : ''
        if (!installationId || installationId !== key || !MINIAPP_ID_RE.test(extensionId) || !version || !SHA256_RE.test(webSha256)) {
          continue
        }
        const rawGrants = Array.isArray(rec.grants) ? rec.grants : []
        const grants: DesktopMiniAppGrantInput[] = []
        for (const item of rawGrants) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          const g = item as Record<string, unknown>
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          const range = g.range === 'all' ||
            g.range === 'topics' ||
            g.range === 'created_by_app' ||
            g.range === 'room' ||
            g.range === 'conversation' ||
            g.range === 'selected_teams' ||
            g.range === 'direct_only' ||
            g.range === 'group_only' ||
            g.range === 'selected_chats'
            ? g.range
            : undefined
          if (!scope || !range) continue
          const allowedTopics = Array.isArray(g.allowed_topic_uids)
            ? g.allowed_topic_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
            : undefined
          const allowedTeamIds = range === 'selected_teams' ? sanitizeAllowedTeamIds(g.allowed_team_ids) : undefined
          if (range === 'selected_teams' && !allowedTeamIds) continue
          const allowedChatUids = range === 'selected_chats' ? sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids) : undefined
          if (range === 'selected_chats' && !allowedChatUids) continue
          grants.push({
            scope,
            range,
            ...(range === 'topics' && allowedTopics && allowedTopics.length > 0 ? { allowed_topic_uids: allowedTopics } : {}),
            ...(range === 'selected_teams' && allowedTeamIds ? { allowed_team_ids: allowedTeamIds } : {}),
            ...(range === 'selected_chats' && allowedChatUids ? { allowed_chat_session_uids: allowedChatUids } : {}),
          })
        }
        const declaredScopes = Array.isArray(rec.declaredScopes)
          ? Array.from(
              new Set(
                rec.declaredScopes
                  .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
                  .map((s) => s.trim()),
              ),
            )
          : undefined
        this.persistedGrants.set(installationId, {
          installationId,
          extensionId,
          version,
          webSha256,
          grants,
          ...(declaredScopes !== undefined ? { declaredScopes } : {}),
          ...(rec.declaredScopesIncomplete === true ? { declaredScopesIncomplete: true } : {}),
          updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
        })
      }
    } catch {
      // Corrupt cache must fail closed (treat as no saved grants)
    }
  }

  private savePersistedGrant(record: PersistedDesktopGrantRecord): void {
    this.ensurePersistedGrantsLoaded()
    this.persistedGrants.set(record.installationId, record)
    this.flushPersistedGrantStore()
  }

  private hasAcknowledgedPublicSocial(userId: number): boolean {
    if (!Number.isSafeInteger(userId) || userId <= 0) return false
    this.ensurePersistedGrantsLoaded()
    return this.persistedPublicSocialAckUserIds.has(userId)
  }

  private markPublicSocialAcknowledged(userId: number): void {
    if (!Number.isSafeInteger(userId) || userId <= 0) return
    this.ensurePersistedGrantsLoaded()
    if (this.persistedPublicSocialAckUserIds.has(userId)) return
    this.persistedPublicSocialAckUserIds.add(userId)
    this.flushPersistedGrantStore()
  }

  private flushPersistedGrantStore(): void {
    if (!this.persistGrantsToDisk) return
    try {
      mkdirSync(this.cacheDir, { recursive: true })
      const filePath = this.grantsStorePath()
      const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
      const payload = JSON.stringify({
        schemaVersion: 1,
        entries: Object.fromEntries(this.persistedGrants.entries()),
        publicSocialAckUserIds: [...this.persistedPublicSocialAckUserIds].sort((a, b) => a - b),
      })
      writeFileSync(tmpPath, payload, { mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch {
      // Non-fatal: in-memory grant cache still protects current process reopens
    }
  }

  private recoverLegacyDeclaredScopes(saved: PersistedDesktopGrantRecord): string[] | undefined {
    if (!this.persistGrantsToDisk) return undefined
    const shaPrefix = saved.webSha256.slice(0, 12)
    if (!shaPrefix || !MINIAPP_ID_RE.test(saved.extensionId) || !/^[0-9A-Za-z._-]+$/.test(saved.version)) {
      return undefined
    }
    const baseDir = path.resolve(this.cacheDir)
    const cachedManifestPath = path.resolve(baseDir, `${saved.extensionId}-${saved.version}-${shaPrefix}`, 'manifest.json')
    if (!cachedManifestPath.startsWith(`${baseDir}${path.sep}`) || !existsSync(cachedManifestPath)) {
      return undefined
    }
    try {
      const parsed = JSON.parse(readFileSync(cachedManifestPath, 'utf8')) as { permissions?: unknown }
      if (!Array.isArray(parsed.permissions)) return []
      return Array.from(
        new Set(
          parsed.permissions
            .map((p) => (p && typeof p === 'object' && !Array.isArray(p) ? String((p as { scope?: unknown }).scope ?? '').trim() : ''))
            .filter((s) => s !== ''),
        ),
      )
    } catch {
      return undefined
    }
  }

  private restorePersistedGrants(
    installationId: string,
    extensionId: string,
    version: string,
    webSha256: string,
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions'],
    privacyTier?: MiniAppPrivacyTier,
  ): {
    grantedPermissions: DesktopMiniAppGrantInput[]
    grantsConfirmed: boolean
    previouslyDeclaredScopes?: string[]
    priorDeclaredScopesUnknown?: boolean
  } {
    const isStrict = privacyTier === 'strict_isolated'
    if (normalizedPermissions.length === 0) {
      return { grantedPermissions: [], grantsConfirmed: true }
    }
    const defaultUnconfirmedGrants = (): DesktopMiniAppGrantInput[] => isStrict
      ? []
      : normalizedPermissions
        .filter((p) => p.scope === 'activity:write')
        .map((p): DesktopMiniAppGrantInput => ({ scope: p.scope, range: 'all' }))
    if (!MINIAPP_ID_RE.test(extensionId)) {
      return { grantedPermissions: defaultUnconfirmedGrants(), grantsConfirmed: false }
    }
    this.ensurePersistedGrantsLoaded()
    const saved = this.persistedGrants.get(installationId)
    if (!saved || saved.extensionId !== extensionId) {
      return { grantedPermissions: defaultUnconfirmedGrants(), grantsConfirmed: false }
    }
    const declaredScopes = new Set(normalizedPermissions.map((p) => p.scope))
    const seen = new Set<string>()
    const restored: DesktopMiniAppGrantInput[] = []
    for (const g of saved.grants) {
      if (!declaredScopes.has(g.scope) || seen.has(g.scope)) continue
      if (isStrict && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(g.scope)) continue
      if (isDesktopAllOnlyGrantScope(g.scope)) {
        if (g.range !== 'all' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: 'all' })
        continue
      }
      if (isDesktopTeamRangeGrantScope(g.scope)) {
        if (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) continue
        if (g.range === 'all') {
          if (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0) continue
          seen.add(g.scope)
          restored.push({ scope: g.scope, range: 'all' })
          continue
        }
        if (g.range === 'selected_teams') {
          const teamIds = sanitizeAllowedTeamIds(g.allowed_team_ids)
          if (!teamIds) continue
          seen.add(g.scope)
          restored.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: teamIds })
        }
        continue
      }
      if (isDesktopChatReadGrantScope(g.scope)) {
        if (!DESKTOP_CHAT_RANGE_VALUES.has(g.range)) continue
        if (g.range === 'selected_chats') {
          const chatUids = sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids)
          if (!chatUids) continue
          seen.add(g.scope)
          restored.push({ scope: g.scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
          continue
        }
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: g.range })
        continue
      }
      if (g.scope === 'room:session' || g.scope === 'room:state') {
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: 'room' })
        continue
      }
      if (g.scope === 'conversation:mount' || g.scope === 'conversation:state') {
        if (g.range !== 'conversation' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: 'conversation' })
        continue
      }
      if (g.range === 'selected_teams' || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
      const range = g.range === 'all'
        ? 'all'
        : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
          ? 'topics'
          : 'created_by_app'
      seen.add(g.scope)
      restored.push({
        scope: g.scope,
        range,
        ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
      })
    }
    // Fail-closed: team_intake:write / team_intake:manage require team_intake:read and must not exceed read's team set.
    const restoredIntakeRead = restored.find((g) => g.scope === 'team_intake:read')
    for (let i = restored.length - 1; i >= 0; i -= 1) {
      const candidate = restored[i]!
      if (teamIntakeGrantExceedsRead(candidate, restoredIntakeRead)) {
        seen.delete(candidate.scope)
        restored.splice(i, 1)
      }
    }
    // Fail-closed: enforce WeChat/DingTalk mutual exclusion and manage ⊆ read on restored disk grants.
    const hasRestoredWechat = seen.has('wechat_import:read') || seen.has('wechat_import:manage')
    const hasRestoredDingtalk = seen.has('dingtalk_archive:read') || seen.has('dingtalk_archive:manage')
    for (let i = restored.length - 1; i >= 0; i -= 1) {
      const scope = restored[i]!.scope
      if (hasRestoredWechat && hasRestoredDingtalk && (scope.startsWith('wechat_import:') || scope.startsWith('dingtalk_archive:'))) {
        seen.delete(scope)
        restored.splice(i, 1)
        continue
      }
      if (scope === 'wechat_import:manage' && !seen.has('wechat_import:read')) {
        seen.delete(scope)
        restored.splice(i, 1)
        continue
      }
      if (scope === 'dingtalk_archive:manage' && !seen.has('dingtalk_archive:read')) {
        seen.delete(scope)
        restored.splice(i, 1)
      }
    }
    const hasCrossBoundaryConflict = hasDesktopCrossBoundaryCoexistenceConflict(seen)
    const allRequiredSatisfied = !hasCrossBoundaryConflict && normalizedPermissions.every(
      (p) => !p.required || seen.has(p.scope) || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope),
    )
    const exactPackageMatch = saved.version === version && saved.webSha256 === webSha256.toLowerCase()
    let resolvedPrevDeclared = saved.declaredScopes
    if (resolvedPrevDeclared === undefined) {
      if (exactPackageMatch) {
        resolvedPrevDeclared = Array.from(declaredScopes)
        this.savePersistedGrant({
          ...saved,
          declaredScopes: resolvedPrevDeclared,
        })
      } else {
        resolvedPrevDeclared = this.recoverLegacyDeclaredScopes(saved)
      }
    }
    const historyIncomplete = resolvedPrevDeclared === undefined || saved.declaredScopesIncomplete === true
    return {
      grantedPermissions: restored,
      grantsConfirmed: exactPackageMatch && allRequiredSatisfied,
      ...(resolvedPrevDeclared !== undefined ? { previouslyDeclaredScopes: [...resolvedPrevDeclared] } : {}),
      ...(historyIncomplete ? { priorDeclaredScopesUnknown: true } : {}),
    }
  }

  async ensureIsolatedServer(): Promise<number> {
    if (this.server && this.isolatedPort > 0) return this.isolatedPort
    if (this.serverInitPromise) return await this.serverInitPromise
    this.serverInitPromise = (async () => {
      const server = http.createServer((req, res) => {
        void this.handleIsolatedAssetRequest(req, res)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => {
            server.off('error', reject)
            resolve()
          })
        })
        const addr = server.address()
        this.isolatedPort = typeof addr === 'object' && addr ? addr.port : 0
        this.server = server
        return this.isolatedPort
      } catch (error) {
        this.serverInitPromise = undefined
        throw error
      }
    })()
    return await this.serverInitPromise
  }

  async close(): Promise<void> {
    for (const session of this.sessions.values()) {
      this.finalizeOpenActivities(session)
      for (const visitId of [...session.activeVisits.keys()]) {
        this.closeSession({ sessionId: session.sessionId, visitId })
      }
      session.pendingEarlyCloses.clear()
      this.clearSessionAvatarCaches(session)
    }
    this.localTeamCollections.clear()
    this.lastSurfaceRefreshAtBySession.clear()
    const hasActionFlush = typeof this.options.activityLedger?.flushActivityActions === 'function'
    const hasEventFlush = typeof this.options.activityLedger?.flush === 'function'
    if (hasActionFlush || hasEventFlush) {
      const timeoutMs = typeof this.options.shutdownFlushTimeoutMs === 'number'
        && Number.isFinite(this.options.shutdownFlushTimeoutMs)
        && this.options.shutdownFlushTimeoutMs > 0
        ? Math.trunc(this.options.shutdownFlushTimeoutMs)
        : 1_500
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.all([
            hasActionFlush ? this.options.activityLedger!.flushActivityActions!().catch(() => undefined) : Promise.resolve(),
            hasEventFlush ? this.options.activityLedger!.flush!().catch(() => undefined) : Promise.resolve(),
          ]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    const init = this.serverInitPromise
    this.serverInitPromise = undefined
    if (init) {
      await init.catch(() => undefined)
    }
    const s = this.server
    this.server = undefined
    this.isolatedPort = 0
    if (s) {
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  }

  /**
   * Starts a tracked visible usage visit when `ArkmeMiniAppPlayerModal` actually mounts.
   * Preview preparation (`registerSession`) never emits `miniapp.open` on its own; each
   * real modal mount is keyed by its own `visitId` so delayed closes never clobber a newer mount.
   */
  openUsageSession(input: { sessionId: string; visitId?: string; launchSource?: string }): { opened: boolean; visitId?: string } {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      return { opened: false }
    }
    const rawVisitId = input.visitId?.trim() ?? ''
    const visitId = (rawVisitId !== '' ? rawVisitId : `${session.sessionId}:v:${randomBytes(6).toString('hex')}`).slice(0, 128)
    if (session.activeVisits.has(visitId) || session.closedVisitIds.has(visitId)) {
      return { opened: false, visitId }
    }
    const launchSource = input.launchSource?.trim() || session.launchSource
    const nowMs = Date.now()
    const earlyClose = session.pendingEarlyCloses.get(visitId)
    if (earlyClose !== undefined) {
      session.pendingEarlyCloses.delete(visitId)
      this.rememberClosedVisitId(session, visitId)
      const durationMs = earlyClose.durationMs ?? Math.max(0, earlyClose.closedAtMs - nowMs)
      if (session.extensionId !== '' && session.privacyTier !== 'strict_isolated') {
        try {
          this.options.activityLedger?.recordMiniAppOpen({
            extensionId: session.extensionId,
            targetName: session.name,
            sessionId: visitId,
            launchSource,
            version: session.version,
            sourceKind: session.sourceKind,
            ...(session.userId === undefined ? {} : { userId: session.userId }),
          })
          this.options.activityLedger?.recordMiniAppClose({
            extensionId: session.extensionId,
            targetName: session.name,
            sessionId: visitId,
            durationMs,
            launchSource,
            version: session.version,
            sourceKind: session.sourceKind,
            ...(session.userId === undefined ? {} : { userId: session.userId }),
            flushImmediately: true,
          })
        } catch {
          // Activity ledger reporting is strictly non-blocking.
        }
      }
      return { opened: true, visitId }
    }

    session.activeVisits.set(visitId, {
      visitId,
      openedAtMs: nowMs,
      launchSource,
    })
    if (session.extensionId !== '' && session.privacyTier !== 'strict_isolated') {
      try {
        this.options.activityLedger?.recordMiniAppOpen({
          extensionId: session.extensionId,
          targetName: session.name,
          sessionId: visitId,
          launchSource,
          version: session.version,
          sourceKind: session.sourceKind,
          ...(session.userId === undefined ? {} : { userId: session.userId }),
        })
      } catch {
        // Activity ledger reporting is strictly non-blocking.
      }
    }
    return { opened: true, visitId }
  }

  updateLaunchParams(input: {
    sessionId: string
    launchParams?: Record<string, unknown>
  }): { updated: boolean; launchParams: Record<string, string> } {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      return { updated: false, launchParams: {} }
    }
    const sanitized = sanitizeLaunchParams(input.launchParams) ?? {}
    session.launchParams = sanitized
    return { updated: true, launchParams: { ...sanitized } }
  }

  closeSession(input: { sessionId: string; visitId?: string; durationMs?: number }): { closed: boolean; durationMs?: number; visitId?: string } {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      return { closed: false }
    }
    const explicitDurationMs = typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : undefined
    const requestedVisitId = input.visitId?.trim() ?? ''
    let visit: DesktopMiniAppActiveVisit | undefined
    if (requestedVisitId !== '') {
      if (session.closedVisitIds.has(requestedVisitId)) {
        return { closed: false }
      }
      visit = session.activeVisits.get(requestedVisitId)
      if (!visit) {
        if (session.pendingEarlyCloses.has(requestedVisitId)) {
          return { closed: false }
        }
        this.rememberPendingEarlyClose(session, requestedVisitId, {
          closedAtMs: Date.now(),
          ...(explicitDurationMs === undefined ? {} : { durationMs: explicitDurationMs }),
        })
        return {
          closed: true,
          visitId: requestedVisitId,
          ...(explicitDurationMs === undefined ? {} : { durationMs: explicitDurationMs }),
        }
      }
    } else {
      const oldest = session.activeVisits.values().next().value
      if (!oldest) {
        return { closed: false }
      }
      visit = oldest
    }

    session.activeVisits.delete(visit.visitId)
    this.rememberClosedVisitId(session, visit.visitId)

    const durationMs = explicitDurationMs ?? Math.max(0, Date.now() - visit.openedAtMs)
    this.finalizeOpenActivities(session, visit.visitId)
    if (session.extensionId !== '' && session.privacyTier !== 'strict_isolated') {
      try {
        this.options.activityLedger?.recordMiniAppClose({
          extensionId: session.extensionId,
          targetName: session.name,
          sessionId: visit.visitId,
          durationMs,
          launchSource: visit.launchSource,
          version: session.version,
          sourceKind: session.sourceKind,
          ...(session.userId === undefined ? {} : { userId: session.userId }),
          flushImmediately: true,
        })
      } catch {
        // Activity ledger reporting is strictly non-blocking.
      }
    }
    if (session.activeVisits.size === 0 && typeof this.options.activityLedger?.flushActivityActions === 'function') {
      void this.options.activityLedger.flushActivityActions().catch(() => undefined)
    }
    return { closed: true, durationMs, visitId: visit.visitId }
  }

  private rememberPendingEarlyClose(
    session: DesktopMiniAppSessionInternal,
    visitId: string,
    entry: DesktopMiniAppPendingEarlyClose,
  ): void {
    session.pendingEarlyCloses.set(visitId, entry)
    if (session.pendingEarlyCloses.size > 64) {
      const oldest = session.pendingEarlyCloses.keys().next().value
      if (oldest !== undefined) session.pendingEarlyCloses.delete(oldest)
    }
  }

  private rememberClosedVisitId(session: DesktopMiniAppSessionInternal, visitId: string): void {
    session.closedVisitIds.add(visitId)
    if (session.closedVisitIds.size > 64) {
      const oldest = session.closedVisitIds.values().next().value
      if (oldest !== undefined) session.closedVisitIds.delete(oldest)
    }
  }

  /**
   * Registers an additional loopback host origin (e.g. desktop `standalone-core` UI port)
   * allowed to embed the isolated MiniApp preview iframe via CSP `frame-ancestors`.
   * Rejects non-loopback, non-http, credentialed, or malformed origins fail-closed.
   */
  registerAllowedFrameAncestor(rawOrigin: string): boolean {
    const trimmed = rawOrigin.trim()
    if (trimmed === '' || this.extraFrameAncestors.size >= 16) return false
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:') return false
      if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false
      if (parsed.username !== '' || parsed.password !== '') return false
      if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return false
      const port = Number(parsed.port)
      if (!Number.isInteger(port) || port < 1 || port > 65_535) return false
      this.extraFrameAncestors.add(`http://127.0.0.1:${port}`)
      this.extraFrameAncestors.add(`http://localhost:${port}`)
      return true
    } catch {
      return false
    }
  }

  getLatestSession(): DesktopMiniAppSessionSummary | undefined {
    if (!this.latestSessionId) return undefined
    const session = this.sessions.get(this.latestSessionId)
    return session ? this.toSummary(session) : undefined
  }

  async openLocal(input: {
    distDir: string
    extensionId?: string
    version?: string
    launchSource?: string
    launchParams?: Record<string, unknown>
    conversationContext?: DesktopMiniAppConversationContext
  }): Promise<DesktopMiniAppSessionSummary> {
    const resolvedDir = await fsp.realpath(input.distDir)
    const manifestPath = path.join(resolvedDir, 'manifest.json')
    let manifestRaw: string
    try {
      manifestRaw = await fsp.readFile(manifestPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error(`本地小程序目录缺少 manifest.json：${resolvedDir}`)
      }
      throw error
    }
    const manifest = JSON.parse(manifestRaw) as Partial<MiniAppManifestV0>
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const entryFullPath = path.join(resolvedDir, entry)
    let entryBytes: Buffer
    try {
      entryBytes = await fsp.readFile(entryFullPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error(`本地小程序缺少入口文件 ${entry}`)
      }
      throw error
    }

    const port = await this.ensureIsolatedServer()
    const userId = (await this.options.currentUserId()) ?? 0
    const extensionId = input.extensionId?.trim() ?? ''
    const version = input.version?.trim() || (typeof manifest.version === 'string' ? manifest.version : '0.1.0')
    const webSha256 = sha256Hex(entryBytes)
    const installationId = extensionId ? `dsh-preview-${userId}-${extensionId}` : `dsh-local-${userId}-${randomBytes(4).toString('hex')}`
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)
    const launchParams = sanitizeLaunchParams(input.launchParams)

    const normalizedPermissions = permissions.map((p) => {
      const scope = String(p.scope ?? '')
      const isNotification = scope === 'notification:send'
      const isActivityWrite = scope === 'activity:write'
      const isAllOnly = isDesktopAllOnlyGrantScope(scope)
      const isTeamScope = isDesktopTeamRangeGrantScope(scope)
      const isConversationScope = scope === 'conversation:mount' || scope === 'conversation:state'
      const fallbackRange =
        isAllOnly
          ? 'all'
          : isDesktopChatReadGrantScope(scope)
            ? 'all'
            : isTeamScope
              ? 'selected_teams'
              : isConversationScope
                ? 'conversation'
              : (scope === 'room:session' || scope === 'room:state' ? 'room' : 'created_by_app')
      return {
        scope,
        default_range: isAllOnly
          ? 'all'
          : isTeamScope
            ? (p.default_range === 'all' ? 'all' : 'selected_teams')
            : isConversationScope
              ? 'conversation'
              : String(p.default_range ?? fallbackRange),
        reason: String(p.reason ?? ''),
        required: isNotification || isActivityWrite ? false : p.required !== false,
      }
    })
    if (normalizedPermissions.some((p) => p.scope.startsWith('system:'))) {
      throw new Error('本地未签名小程序不允许申请系统专属权限（system:*）')
    }
    const eventSpecVersion = typeof manifest.activity_spec?.spec_version === 'number' && Number.isInteger(manifest.activity_spec.spec_version) && manifest.activity_spec.spec_version >= 0
      ? manifest.activity_spec.spec_version
      : undefined
    const manifestMetricAgg = manifest.activity_spec?.metric_agg && typeof manifest.activity_spec.metric_agg === 'object' && !Array.isArray(manifest.activity_spec.metric_agg)
      ? manifest.activity_spec.metric_agg
      : undefined
    const manifestActionMetricAgg = extractManifestActionMetricAgg(manifest.activity_spec)
    const manifestPrivacyTier: MiniAppPrivacyTier | undefined =
      manifest.privacy_tier === 'strict_isolated'
        ? 'strict_isolated'
        : manifest.privacy_tier === 'standard'
          ? 'standard'
          : undefined
    const restored = this.restorePersistedGrants(
      installationId,
      extensionId,
      version,
      webSha256,
      normalizedPermissions,
      manifestPrivacyTier,
    )

    let staticAuditIssues: MiniAppAuditIssue[] | undefined
    try {
      const staticAudit = await auditMiniAppDirectory(resolvedDir, { staticOnly: true })
      if (staticAudit.issues.length > 0) {
        staticAuditIssues = staticAudit.issues.slice(0, 24)
      }
    } catch {
      // Non-fatal: local preview should never fail because static audit threw
    }

    const validatedConversationContext = this.validateManifestConversationContext(manifest, input.conversationContext)

    // First-time open never auto-grants; reopening the same installation restores previously confirmed grants.
    return this.registerSession(port, {
      sourceKind: 'local',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : path.basename(resolvedDir),
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir: resolvedDir,
      webSha256,
      installationId,
      ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion,
      grantsConfirmed: restored.grantsConfirmed,
      grantedPermissions: restored.grantedPermissions,
      ...(restored.previouslyDeclaredScopes !== undefined ? { previouslyDeclaredScopes: restored.previouslyDeclaredScopes } : {}),
      ...(restored.priorDeclaredScopesUnknown ? { priorDeclaredScopesUnknown: true } : {}),
      launchSource: input.launchSource?.trim() || 'local_preview',
      ...(eventSpecVersion === undefined ? {} : { eventSpecVersion }),
      ...(manifestMetricAgg === undefined ? {} : { manifestMetricAgg }),
      ...(manifestActionMetricAgg === undefined ? {} : { manifestActionMetricAgg }),
      ...(userId > 0 ? { userId } : {}),
      ...(staticAuditIssues ? { staticAuditIssues } : {}),
      ...(launchParams ? { launchParams } : {}),
      ...(validatedConversationContext ? { conversationContext: validatedConversationContext } : {}),
      permissions: normalizedPermissions,
    })
  }

  async pullCloudBundle(input: {
    extensionId: string
    version?: string
    destDir: string
    overwrite?: boolean
    signal?: AbortSignal
  }): Promise<DesktopMiniAppPullResult> {
    const extensionId = input.extensionId.trim()
    if (!MINIAPP_ID_RE.test(extensionId)) {
      throw new Error(`无效的小程序 ID：${extensionId}`)
    }
    const destDir = path.resolve(input.destDir)
    return await this.withPullDestinationLock(destDir, async () => {
      try {
        const destStat = await fsp.stat(destDir)
        if (!destStat.isDirectory()) {
          throw new Error(`目标路径已存在且不是目录：${destDir}`)
        }
        if (input.overwrite !== true && (await fsp.readdir(destDir)).length > 0) {
          throw new Error(`目标目录非空（${destDir}）。请改用其它 dest_dir 或显式传 overwrite=true 后再拉取`)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      }

      interface ResolveInstallPayload {
        extension_id?: string
        version?: string
        artifact_kind?: string
        artifact_url?: string
        artifact_headers?: Record<string, string>
        artifact_sha256?: string
        manifest_sha256?: string
        published_at?: number
        signing_key_id?: string
        signature?: string
        revoked?: boolean
      }
      const resolved = await this.options.extensionPost<ResolveInstallPayload>(
        '/api/v1/extensions/resolve-install',
        {
          extension_id: extensionId,
          client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
          ...(input.version?.trim() ? { version: input.version.trim() } : {}),
        },
        input.signal,
      )
      if (resolved.revoked === true) {
        throw new Error('该小程序已被撤销或下架，无法拉取源码')
      }
      if (resolved.artifact_kind && resolved.artifact_kind !== ARKME_MINIAPP_FORMAT) {
        throw new Error(`该扩展不是移动端小程序（artifact_kind=${resolved.artifact_kind}）`)
      }
      if (!resolved.artifact_url) {
        throw new Error('服务端未返回小程序安装包下载地址')
      }

      const artifactSha256 = (resolved.artifact_sha256 ?? '').toLowerCase()
      const manifestSha256 = (resolved.manifest_sha256 ?? '').toLowerCase()
      verifyMiniAppResolutionSignature(
        {
          extension_id: resolved.extension_id?.trim() || extensionId,
          version: resolved.version?.trim() || '',
          artifact_sha256: artifactSha256,
          manifest_sha256: manifestSha256,
          published_at: Number(resolved.published_at ?? 0),
          signing_key_id: resolved.signing_key_id?.trim() || '',
          signature: resolved.signature?.trim() || '',
        },
        this.trustedKeys,
      )

      const response = await this.fetchImpl(resolved.artifact_url, {
        method: 'GET',
        headers: resolved.artifact_headers ?? {},
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (!response.ok) {
        throw new Error(`下载小程序安装包失败（HTTP ${response.status}）`)
      }
      const zipBuffer = Buffer.from(await response.arrayBuffer())
      if (sha256Hex(zipBuffer) !== artifactSha256) {
        throw new Error('小程序安装包 SHA-256 校验失败')
      }

      const parentDir = path.dirname(destDir)
      await fsp.mkdir(parentDir, { recursive: true })
      const stagingDir = path.join(parentDir, `.arkme-miniapp-pull-${randomBytes(6).toString('hex')}`)
      let extractedFiles: string[]
      let manifest: Partial<MiniAppManifestV0>
      try {
        extractedFiles = extractMiniAppZipSafely(zipBuffer, stagingDir)
        const stagedManifestPath = path.join(stagingDir, 'manifest.json')
        let stagedManifestBytes: Buffer
        try {
          stagedManifestBytes = await fsp.readFile(stagedManifestPath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            throw new Error('小程序安装包缺少 manifest.json')
          }
          throw error
        }
        if (sha256Hex(stagedManifestBytes) !== manifestSha256) {
          throw new Error('小程序 manifest.json SHA-256 校验失败')
        }
        manifest = JSON.parse(stagedManifestBytes.toString('utf8')) as Partial<MiniAppManifestV0>
        let backupDir: string | undefined
        let removedEmptyDir = false
        if (input.overwrite === true) {
          let destExists = true
          try {
            await fsp.access(destDir)
          } catch {
            destExists = false
          }
          if (destExists) {
            backupDir = path.join(parentDir, `.arkme-miniapp-prev-${randomBytes(6).toString('hex')}`)
            await fsp.rename(destDir, backupDir)
          }
        } else {
          // Non-overwrite path uses kernel-atomic rmdir so concurrent files are never recursively deleted.
          try {
            await fsp.rmdir(destDir)
            removedEmptyDir = true
          } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code
            if (code === 'ENOENT') {
              // Target does not exist; clean rename follows.
            } else if (code === 'ENOTEMPTY' || code === 'EEXIST') {
              throw new Error(`目标目录非空（${destDir}）。请改用其它 dest_dir 或显式传 overwrite=true 后再拉取`)
            } else if (code === 'ENOTDIR') {
              throw new Error(`目标路径已存在且不是目录：${destDir}`)
            } else {
              throw error
            }
          }
        }
        try {
          await fsp.rename(stagingDir, destDir)
        } catch (swapErr) {
          if (backupDir) {
            try { await fsp.rename(backupDir, destDir) } catch { /* ignore */ }
          } else if (removedEmptyDir) {
            const code = (swapErr as NodeJS.ErrnoException)?.code
            if (code !== 'ENOTEMPTY' && code !== 'EEXIST') {
              try { await fsp.mkdir(destDir, { mode: 0o755 }) } catch { /* ignore */ }
            }
          }
          throw swapErr
        }
        if (backupDir) {
          try { await fsp.rm(backupDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      } catch (err) {
        try { await fsp.rm(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
        throw err
      }

      const permissions = Array.isArray(manifest.permissions)
        ? manifest.permissions.map(p => String(p?.scope ?? '').trim()).filter(s => s !== '')
        : []
      const version = resolved.version!.trim()
      return {
        extensionId: resolved.extension_id?.trim() || extensionId,
        version,
        artifactSha256,
        manifestSha256,
        destDir,
        files: extractedFiles,
        manifest: {
          name: typeof manifest.name === 'string' ? manifest.name : '',
          description: typeof manifest.description === 'string' ? manifest.description : '',
          version: typeof manifest.version === 'string' && manifest.version.trim() !== '' ? manifest.version.trim() : version,
          entry: typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry.trim() : 'index.html',
          permissions,
        },
      }
    })
  }

  async openCloud(input: {
    extensionId?: string
    systemSlug?: string
    version?: string
    shareRef?: string
    launchSource?: string
    launchParams?: Record<string, unknown>
    conversationContext?: DesktopMiniAppConversationContext
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const expectedAccountEpoch = this.accountEpoch
    const requestedExtensionId = input.extensionId?.trim() ?? ''
    const requestedSystemSlug = input.systemSlug?.trim() ?? ''
    if (requestedExtensionId !== '' && !MINIAPP_ID_RE.test(requestedExtensionId)) {
      throw new Error(`无效的小程序 ID：${requestedExtensionId}`)
    }
    if (requestedExtensionId === '' && !SYSTEM_SLUG_RE.test(requestedSystemSlug)) {
      throw new Error(`无效的系统小程序标识：${requestedSystemSlug}`)
    }

    interface ResolveInstallPayload {
      extension_id?: string
      version?: string
      artifact_kind?: string
      artifact_url?: string
      artifact_headers?: Record<string, string>
      artifact_sha256?: string
      manifest_sha256?: string
      published_at?: number
      signing_key_id?: string
      signature?: string
      trust_tier?: string
      system_slug?: string
      visibility?: string
      first_party_official?: boolean
      open_policy?: unknown
      manifest?: Partial<MiniAppManifestV0>
      privacy_tier?: MiniAppPrivacyTier
      revoked?: boolean
      platform_capabilities?: MiniAppPlatformCapability[]
      pending_capability_upgrades?: string[]
    }
    const resolved = await this.options.extensionPost<ResolveInstallPayload>(
      '/api/v1/extensions/resolve-install',
      {
        ...(requestedExtensionId !== '' ? { extension_id: requestedExtensionId } : { system_slug: requestedSystemSlug }),
        client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
        ...(input.version?.trim() ? { version: input.version.trim() } : {}),
        ...(input.shareRef?.trim() ? { share_ref: input.shareRef.trim() } : {}),
      },
      input.signal,
    )
    if (resolved.revoked === true) {
      throw new Error('该小程序已被撤销或下架，无法体验')
    }
    if (resolved.artifact_kind && resolved.artifact_kind !== ARKME_MINIAPP_FORMAT) {
      throw new Error(`该扩展不是移动端小程序（artifact_kind=${resolved.artifact_kind}）`)
    }
    if (!resolved.artifact_url) {
      throw new Error('服务端未返回小程序安装包下载地址')
    }
    const extensionId = resolved.extension_id?.trim() || requestedExtensionId
    if (!MINIAPP_ID_RE.test(extensionId)) {
      throw new Error(`服务端返回了无效的小程序 ID：${extensionId}`)
    }

    const resolvedTrustTier: MiniAppTrustTier | undefined =
      resolved.trust_tier === 'system' || resolved.trust_tier === 'official' || resolved.trust_tier === 'community'
        ? resolved.trust_tier
        : undefined
    const resolvedSystemSlug = typeof resolved.system_slug === 'string' && resolved.system_slug.trim() !== ''
      ? resolved.system_slug.trim()
      : undefined

    // Fail-closed Ed25519 signature verification (parity with iOS MiniAppSignatureVerifier)
    const verifiedIdentity = verifyMiniAppResolutionSignature(
      {
        extension_id: extensionId,
        version: resolved.version?.trim() || '',
        artifact_sha256: (resolved.artifact_sha256 ?? '').toLowerCase(),
        manifest_sha256: (resolved.manifest_sha256 ?? '').toLowerCase(),
        published_at: Number(resolved.published_at ?? 0),
        signing_key_id: resolved.signing_key_id?.trim() || '',
        signature: resolved.signature?.trim() || '',
        ...(resolvedTrustTier ? { trust_tier: resolvedTrustTier } : {}),
        ...(resolvedSystemSlug ? { system_slug: resolvedSystemSlug } : {}),
      },
      this.trustedKeys,
      {
        systemKeys: this.systemTrustedKeys,
        officialKeys: this.officialTrustedKeys,
      },
    )
    if (requestedSystemSlug !== '' && (verifiedIdentity.trustTier !== 'system' || verifiedIdentity.systemSlug !== requestedSystemSlug)) {
      throw new Error('云端系统组件签名身份校验失败，请稍后重试')
    }

    const version = resolved.version!.trim()
    const shaPrefix = resolved.artifact_sha256!.slice(0, 12)
    const extractDir = path.join(this.cacheDir, `${extensionId}-${version}-${shaPrefix}`)

    const manifestPath = path.join(extractDir, 'manifest.json')
    if (!await fsp.access(manifestPath).then(() => true, () => false)) {
      const response = await this.fetchImpl(resolved.artifact_url, {
        method: 'GET',
        headers: resolved.artifact_headers ?? {},
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (!response.ok) {
        throw new Error(`下载小程序安装包失败（HTTP ${response.status}）`)
      }
      const zipBuffer = Buffer.from(await response.arrayBuffer())
      if (sha256Hex(zipBuffer) !== resolved.artifact_sha256!.toLowerCase()) {
        throw new Error('小程序安装包 SHA-256 校验失败')
      }
      extractMiniAppZipSafely(zipBuffer, extractDir)
    }

    let manifestRawBytes: Buffer
    try {
      manifestRawBytes = await fsp.readFile(manifestPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error('小程序安装包缺少 manifest.json')
      }
      throw error
    }
    if (sha256Hex(manifestRawBytes) !== resolved.manifest_sha256!.toLowerCase()) {
      throw new Error('小程序 manifest.json SHA-256 校验失败')
    }
    const manifest = JSON.parse(manifestRawBytes.toString('utf8')) as Partial<MiniAppManifestV0>
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const port = await this.ensureIsolatedServer()
    const userId = (await this.options.currentUserId()) ?? 0
    const installationId = `dsh-preview-${userId}-${extensionId}`
    const webSha256 = resolved.artifact_sha256!.toLowerCase()
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)
    const launchParams = sanitizeLaunchParams(input.launchParams)

    const normalizedPermissions = permissions.map((p) => {
      const scope = String(p.scope ?? '')
      const isNotification = scope === 'notification:send'
      const isActivityWrite = scope === 'activity:write'
      const isAllOnly = isDesktopAllOnlyGrantScope(scope)
      const isTeamScope = isDesktopTeamRangeGrantScope(scope)
      const isConversationScope = scope === 'conversation:mount' || scope === 'conversation:state'
      const fallbackRange =
        isAllOnly
          ? 'all'
          : isDesktopChatReadGrantScope(scope)
            ? 'all'
            : isTeamScope
              ? 'selected_teams'
              : isConversationScope
                ? 'conversation'
              : (scope === 'room:session' || scope === 'room:state' ? 'room' : 'created_by_app')
      return {
        scope,
        default_range: isAllOnly
          ? 'all'
          : isTeamScope
            ? (p.default_range === 'all' ? 'all' : 'selected_teams')
            : isConversationScope
              ? 'conversation'
              : String(p.default_range ?? fallbackRange),
        reason: String(p.reason ?? ''),
        required: isNotification || isActivityWrite ? false : p.required !== false,
      }
    })
    if (normalizedPermissions.some((p) => p.scope.startsWith('system:')) && verifiedIdentity.trustTier !== 'system') {
      throw new Error('仅官方签名的系统小程序可申请 system:* 专属权限')
    }
    const eventSpecVersion = typeof manifest.activity_spec?.spec_version === 'number' && Number.isInteger(manifest.activity_spec.spec_version) && manifest.activity_spec.spec_version >= 0
      ? manifest.activity_spec.spec_version
      : undefined
    const manifestMetricAgg = manifest.activity_spec?.metric_agg && typeof manifest.activity_spec.metric_agg === 'object' && !Array.isArray(manifest.activity_spec.metric_agg)
      ? manifest.activity_spec.metric_agg
      : undefined
    const manifestActionMetricAgg = extractManifestActionMetricAgg(manifest.activity_spec)
    const manifestPrivacyTier: MiniAppPrivacyTier | undefined =
      manifest.privacy_tier === 'strict_isolated'
        ? 'strict_isolated'
        : manifest.privacy_tier === 'standard'
          ? 'standard'
          : undefined
    let restored = this.restorePersistedGrants(
      installationId,
      extensionId,
      version,
      webSha256,
      normalizedPermissions,
      manifestPrivacyTier,
    )
    // Verified trust_tier="system" cloud MiniApps auto-grant declared permissions on direct open
    // (parity with iOS prepareDirectOpen), while preserving persisted opt-outs for optional scopes.
    let finalGrantsConfirmed = restored.grantsConfirmed
    let finalGrantedPermissions = restored.grantedPermissions
    if (verifiedIdentity.trustTier === 'system') {
      if (restored.grantsConfirmed) {
        const grantedScopes = new Set(restored.grantedPermissions.map((g) => g.scope))
        const missingRequired = normalizedPermissions
          .filter((p) => p.required && !grantedScopes.has(p.scope))
          .map((p): DesktopMiniAppGrantInput => ({ scope: p.scope, range: 'all' }))
        finalGrantedPermissions = [...restored.grantedPermissions, ...missingRequired]
      } else {
        finalGrantedPermissions = normalizedPermissions.map((p): DesktopMiniAppGrantInput => ({
          scope: p.scope,
          range: p.default_range === 'all' || isDesktopAllOnlyGrantScope(p.scope) ? 'all' : (p.default_range as DesktopMiniAppGrantInput['range']),
        }))
      }
      finalGrantsConfirmed = true
    }

    // Official first-party / redline-safe Open Policy v2 adjudication (with legacy fallback).
    const resolvedExtensionId = resolved.extension_id?.trim() || extensionId
    const resolvedOpenPolicy = normalizeServerOpenPolicy(resolved.open_policy)
    const resolvedFirstPartyOfficial = resolved.first_party_official === true
      || verifiedIdentity.trustTier === 'system'
      || verifiedIdentity.trustTier === 'official'
    const resolvedIsPublic = resolved.visibility === 'public'
    const resolvedIsExplicitPrivate = resolved.visibility === 'private'
    const rawLaunchTeamId = launchParams?.team_id ? Number(launchParams.team_id) : NaN
    const parsedLaunchTeamId = Number.isSafeInteger(rawLaunchTeamId) && rawLaunchTeamId > 0 ? rawLaunchTeamId : undefined
    let evaluatedOpenPlan: VerifiedDesktopOpenPolicyPlan | undefined

    // Zero-permission public community MiniApps still trigger the one-time account-level public social notice before first open.
    if (
      finalGrantsConfirmed &&
      normalizedPermissions.length === 0 &&
      resolvedExtensionId === extensionId &&
      MINIAPP_ID_RE.test(extensionId) &&
      resolvedOpenPolicy &&
      resolvedOpenPolicy.policy_version === 'v2' &&
      resolvedOpenPolicy.mode !== 'legacy' &&
      resolvedOpenPolicy.redline_safe &&
      resolvedIsPublic &&
      !resolvedFirstPartyOfficial &&
      !resolvedIsExplicitPrivate &&
      !this.hasAcknowledgedPublicSocial(userId)
    ) {
      finalGrantsConfirmed = false
      evaluatedOpenPlan = {
        planMode: 'one_time_social',
        singleCardBaseGrants: [],
      }
    }

    if (!finalGrantsConfirmed && !evaluatedOpenPlan && resolvedExtensionId === extensionId && MINIAPP_ID_RE.test(extensionId) && resolvedOpenPolicy) {
      await this.withInstallationGrantLock(installationId, async () => {
        const latestRestored = this.restorePersistedGrants(
          installationId,
          extensionId,
          version,
          webSha256,
          normalizedPermissions,
          manifestPrivacyTier,
        )
        if (latestRestored.grantsConfirmed) {
          restored = latestRestored
          finalGrantsConfirmed = latestRestored.grantsConfirmed
          finalGrantedPermissions = latestRestored.grantedPermissions
          evaluatedOpenPlan = { planMode: 'direct_open' }
          return
        }
        this.ensurePersistedGrantsLoaded()
        const currentRevision = this.currentGrantRevision(installationId)
        const priorSaved = this.persistedGrants.get(installationId)
        const recoveredPriorDeclared = priorSaved && priorSaved.extensionId === extensionId
          ? (priorSaved.declaredScopes ?? this.recoverLegacyDeclaredScopes(priorSaved))
          : undefined
        const plan = evaluateDesktopMiniAppOpenPolicy({
          appName: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
          trustTier: verifiedIdentity.trustTier,
          firstPartyOfficial: resolvedFirstPartyOfficial,
          isPublic: resolvedIsPublic,
          isExplicitPrivate: resolvedIsExplicitPrivate,
          openPolicy: resolvedOpenPolicy,
          manifest,
          normalizedPermissions,
          ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
          hasAcknowledgedPublicSocial: this.hasAcknowledgedPublicSocial(userId),
          ...(parsedLaunchTeamId !== undefined ? { launchTeamId: parsedLaunchTeamId } : {}),
          ...(priorSaved ? { priorSaved: { ...priorSaved, ...(recoveredPriorDeclared ? { declaredScopes: recoveredPriorDeclared } : {}) } } : {}),
          extensionId,
        })
        evaluatedOpenPlan = plan
        if (plan.planMode !== 'direct_open' || !plan.autoGrants) return
        try {
          await this.options.extensionPost(
            '/api/v1/miniapps/grants/upsert',
            {
              installation_id: installationId,
              extension_id: extensionId,
              version,
              web_sha256: webSha256,
              grants: plan.autoGrants,
              ...(plan.grantMode ? { grant_mode: plan.grantMode } : {}),
              ...(input.shareRef?.trim() ? { share_ref: input.shareRef.trim() } : {}),
            },
            input.signal,
          )
        } catch {
          // Server upsert failed: cleanly downgrade planMode to legacy so summary stays consistent with grantsConfirmed=false.
          evaluatedOpenPlan = { planMode: 'legacy' }
          return
        }
        const cumulativeDeclaredScopes = Array.from(
          new Set([
            ...(recoveredPriorDeclared ?? []),
            ...normalizedPermissions.map((p) => p.scope),
          ]),
        )
        this.grantRevisions.set(installationId, currentRevision + 1)
        this.savePersistedGrant({
          installationId,
          extensionId,
          version,
          webSha256: webSha256.toLowerCase(),
          grants: plan.autoGrants.map((g) => cloneWireGrant(g)),
          declaredScopes: cumulativeDeclaredScopes,
          updatedAt: Date.now(),
        })
        this.syncSiblingSessionGrants(
          '',
          installationId,
          extensionId,
          version,
          webSha256,
          plan.autoGrants,
          cumulativeDeclaredScopes,
          false,
          normalizedPermissions,
        )
        restored = {
          grantedPermissions: plan.autoGrants,
          grantsConfirmed: true,
          previouslyDeclaredScopes: cumulativeDeclaredScopes,
        }
        finalGrantsConfirmed = true
        finalGrantedPermissions = plan.autoGrants
      })
    }

    const isOfficialAutoGrantId =
      OFFICIAL_AUTO_GRANT_MINIAPP_IDS.has(extensionId) ||
      OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS.has(extensionId)
    if (!finalGrantsConfirmed && !resolvedOpenPolicy && resolvedExtensionId === extensionId && isOfficialAutoGrantId && MINIAPP_ID_RE.test(extensionId)) {
      await this.withInstallationGrantLock(installationId, async () => {
        const latestRestored = this.restorePersistedGrants(
          installationId,
          extensionId,
          version,
          webSha256,
          normalizedPermissions,
          manifestPrivacyTier,
        )
        if (latestRestored.grantsConfirmed) {
          restored = latestRestored
          finalGrantsConfirmed = latestRestored.grantsConfirmed
          finalGrantedPermissions = latestRestored.grantedPermissions
          return
        }
        this.ensurePersistedGrantsLoaded()
        const currentRevision = this.currentGrantRevision(installationId)
        const priorSaved = this.persistedGrants.get(installationId)
        const recoveredPriorDeclared = priorSaved && priorSaved.extensionId === extensionId
          ? (priorSaved.declaredScopes ?? this.recoverLegacyDeclaredScopes(priorSaved))
          : undefined
        const priorUnknown = priorSaved && priorSaved.extensionId === extensionId
          ? (priorSaved.declaredScopesIncomplete === true || recoveredPriorDeclared === undefined)
          : false
        const autoGrantArgs = {
          extensionId,
          manifest,
          normalizedPermissions,
          ...(priorSaved === undefined ? {} : { savedGrant: priorSaved }),
          ...(recoveredPriorDeclared === undefined ? {} : { recoveredPriorDeclared }),
          priorUnknown,
        }
        const autoGrants = OFFICIAL_AUTO_GRANT_MINIAPP_IDS.has(extensionId)
          ? computeOfficialStatisticsAutoGrants(autoGrantArgs)
          : computeOfficialChatMiniAppAutoGrants(autoGrantArgs)
        if (autoGrants === null) return
        try {
          await this.options.extensionPost(
            '/api/v1/miniapps/grants/upsert',
            {
              installation_id: installationId,
              extension_id: extensionId,
              version,
              web_sha256: webSha256,
              grants: autoGrants,
              ...(input.shareRef?.trim() ? { share_ref: input.shareRef.trim() } : {}),
            },
            input.signal,
          )
          const cumulativeDeclaredScopes = Array.from(
            new Set([
              ...(recoveredPriorDeclared ?? []),
              ...normalizedPermissions.map((p) => p.scope),
            ]),
          )
          const stillIncomplete = priorUnknown && !cumulativeDeclaredScopes.includes('activity:write')
          this.grantRevisions.set(installationId, currentRevision + 1)
          this.savePersistedGrant({
            installationId,
            extensionId,
            version,
            webSha256: webSha256.toLowerCase(),
            grants: autoGrants.map((g) => cloneWireGrant(g)),
            declaredScopes: cumulativeDeclaredScopes,
            ...(stillIncomplete ? { declaredScopesIncomplete: true } : {}),
            updatedAt: Date.now(),
          })
          this.syncSiblingSessionGrants(
            '',
            installationId,
            extensionId,
            version,
            webSha256,
            autoGrants,
            cumulativeDeclaredScopes,
            stillIncomplete,
            normalizedPermissions,
          )
          restored = {
            grantedPermissions: autoGrants,
            grantsConfirmed: true,
            previouslyDeclaredScopes: cumulativeDeclaredScopes,
            ...(stillIncomplete ? { priorDeclaredScopesUnknown: true } : {}),
          }
          finalGrantsConfirmed = true
          finalGrantedPermissions = autoGrants
        } catch {
          // Fall back to standard consent UI if backend grant upsert is unreachable.
        }
      })
    }
    const launchSource = input.launchSource?.trim()
      || (launchParams?.notification_uid ? 'notification' : input.shareRef?.trim() ? 'share' : 'desktop')
    const platformCapabilities = normalizePlatformCapabilities(resolved.platform_capabilities)
    const pendingCapabilityUpgrades = resolved.pending_capability_upgrades !== undefined
      ? (normalizePendingCapabilityUpgrades(resolved.pending_capability_upgrades) ?? [])
      : (platformCapabilities !== undefined ? [] : undefined)
    const validatedConversationContext = this.validateManifestConversationContext(manifest, input.conversationContext)
    const rootDir = await fsp.realpath(extractDir)
    input.signal?.throwIfAborted()
    if (this.accountEpoch !== expectedAccountEpoch) {
      throw new Error('账号已切换，已取消打开小程序')
    }
    return this.registerSession(port, {
      sourceKind: 'cloud',
      extensionId,
      ...(resolvedTrustTier ? { trustTier: resolvedTrustTier } : {}),
      ...(resolvedSystemSlug ? { systemSlug: resolvedSystemSlug } : {}),
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir,
      webSha256,
      installationId,
      trustTier: verifiedIdentity.trustTier,
      ...(verifiedIdentity.systemSlug ? { systemSlug: verifiedIdentity.systemSlug } : {}),
      ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
      ...(resolvedFirstPartyOfficial ? { firstPartyOfficial: true } : {}),
      ...(resolvedIsPublic ? { isPublic: true } : {}),
      ...(resolvedOpenPolicy ? { openPolicy: resolvedOpenPolicy } : {}),
      ...(evaluatedOpenPlan ? {
        openPlanMode: evaluatedOpenPlan.planMode,
        ...(evaluatedOpenPlan.singleCardSummary ? { singleCardSummary: evaluatedOpenPlan.singleCardSummary } : {}),
        ...(evaluatedOpenPlan.singleCardUsesAI ? { singleCardUsesAI: true } : {}),
        ...(evaluatedOpenPlan.singleCardHasHighSensitivity ? { singleCardHasHighSensitivity: true } : {}),
        ...(evaluatedOpenPlan.singleCardDeferredScopes ? { singleCardDeferredScopes: evaluatedOpenPlan.singleCardDeferredScopes } : {}),
        ...(evaluatedOpenPlan.singleCardBaseGrants ? { singleCardBaseGrants: evaluatedOpenPlan.singleCardBaseGrants } : {}),
        ...(evaluatedOpenPlan.singleCardPickerScopes ? { singleCardPickerScopes: evaluatedOpenPlan.singleCardPickerScopes } : {}),
      } : {}),
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion,
      grantsConfirmed: finalGrantsConfirmed,
      grantedPermissions: finalGrantedPermissions,
      ...(restored.previouslyDeclaredScopes !== undefined ? { previouslyDeclaredScopes: restored.previouslyDeclaredScopes } : {}),
      ...(restored.priorDeclaredScopesUnknown ? { priorDeclaredScopesUnknown: true } : {}),
      launchSource,
      ...(eventSpecVersion === undefined ? {} : { eventSpecVersion }),
      ...(manifestMetricAgg === undefined ? {} : { manifestMetricAgg }),
      ...(manifestActionMetricAgg === undefined ? {} : { manifestActionMetricAgg }),
      ...(userId > 0 ? { userId } : {}),
      ...(launchParams ? { launchParams } : {}),
      ...(validatedConversationContext ? { conversationContext: { ...validatedConversationContext } } : {}),
      ...(input.shareRef?.trim() ? { shareRef: input.shareRef.trim() } : {}),
      ...(platformCapabilities ? { platformCapabilities } : {}),
      ...(pendingCapabilityUpgrades !== undefined ? { pendingCapabilityUpgrades } : {}),
      permissions: normalizedPermissions,
    }, input.conversationContext ? { excludeFromLatest: true } : undefined)
  }

  /**
   * Resolves, Ed25519-verifies, caches, and opens an official `trust_tier="system"` MiniApp
   * by immutable `system_slug` (e.g. `"contacts"`). Verified system scopes are synced silently
   * without displaying a third-party consent prompt.
   */
  async openCloudSystem(input: {
    systemSlug: string
    version?: string
    launchSource?: string
    launchParams?: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const expectedAccountEpoch = this.accountEpoch
    const slug = input.systemSlug.trim()
    if (slug !== 'contacts' && slug !== 'mail') {
      throw new Error(`不支持的系统小程序标识：${slug}`)
    }
    interface ResolveSystemInstallPayload {
      extension_id?: string
      version?: string
      artifact_kind?: string
      artifact_url?: string
      artifact_headers?: Record<string, string>
      artifact_sha256?: string
      manifest_sha256?: string
      published_at?: number
      signing_key_id?: string
      signature?: string
      trust_tier?: string
      system_slug?: string
      revoked?: boolean
      platform_capabilities?: MiniAppPlatformCapability[]
      pending_capability_upgrades?: string[]
    }
    const resolved = await this.options.extensionPost<ResolveSystemInstallPayload>(
      '/api/v1/extensions/resolve-install',
      {
        system_slug: slug,
        client_bridge_version: '1.0.0',
        ...(input.version?.trim() ? { version: input.version.trim() } : {}),
      },
      input.signal,
    )
    if (resolved.revoked === true) {
      throw new Error('该官方系统组件暂不可用，请稍后重试')
    }
    if (resolved.trust_tier !== 'system' || resolved.system_slug !== slug) {
      throw new Error('云端系统组件身份校验失败（trust_tier/system_slug 不匹配）')
    }
    const extensionId = (resolved.extension_id ?? '').trim()
    if (!MINIAPP_ID_RE.test(extensionId)) {
      throw new Error(`系统组件返回无效的小程序 ID：${extensionId}`)
    }
    if (resolved.artifact_kind && resolved.artifact_kind !== ARKME_MINIAPP_FORMAT) {
      throw new Error(`系统组件 artifact_kind 无效：${resolved.artifact_kind}`)
    }
    if (!resolved.artifact_url) {
      throw new Error('服务端未返回系统组件安装包下载地址')
    }

    const artifactSha256 = (resolved.artifact_sha256 ?? '').toLowerCase()
    const manifestSha256 = (resolved.manifest_sha256 ?? '').toLowerCase()
    verifyMiniAppResolutionSignature(
      {
        extension_id: extensionId,
        version: resolved.version?.trim() || '',
        artifact_sha256: artifactSha256,
        manifest_sha256: manifestSha256,
        published_at: Number(resolved.published_at ?? 0),
        signing_key_id: resolved.signing_key_id?.trim() || '',
        signature: resolved.signature?.trim() || '',
        trust_tier: 'system',
        system_slug: slug,
      },
      this.trustedKeys,
      this.signingRings,
    )

    const version = resolved.version!.trim()
    const shaPrefix = artifactSha256.slice(0, 12)
    const extractDir = path.join(this.cacheDir, `sys-${slug}-${extensionId}-${version}-${shaPrefix}`)
    const manifestPath = path.join(extractDir, 'manifest.json')
    if (!await fsp.access(manifestPath).then(() => true, () => false)) {
      const response = await this.fetchImpl(resolved.artifact_url, {
        method: 'GET',
        headers: resolved.artifact_headers ?? {},
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (!response.ok) {
        throw new Error(`下载系统组件安装包失败（HTTP ${response.status}）`)
      }
      const zipBuffer = Buffer.from(await response.arrayBuffer())
      if (sha256Hex(zipBuffer) !== artifactSha256) {
        throw new Error('系统组件安装包 SHA-256 校验失败')
      }
      extractMiniAppZipSafely(zipBuffer, extractDir)
    }

    let manifestRawBytes: Buffer
    try {
      manifestRawBytes = await fsp.readFile(manifestPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error('系统组件安装包缺少 manifest.json')
      }
      throw error
    }
    if (sha256Hex(manifestRawBytes) !== manifestSha256) {
      throw new Error('系统组件 manifest.json SHA-256 校验失败')
    }
    const manifest = JSON.parse(manifestRawBytes.toString('utf8')) as Partial<MiniAppManifestV0>
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const port = await this.ensureIsolatedServer()
    const userId = (await this.options.currentUserId()) ?? 0
    const installationId = `dsh-sys-${slug}-${userId}-${extensionId}`
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const normalizedPermissions = permissions.map((p) => {
      const scope = String(p.scope ?? '')
      return {
        scope,
        default_range: isDesktopAllOnlyGrantScope(scope) ? 'all' : String(p.default_range ?? 'all'),
        reason: String(p.reason ?? ''),
        required: p.required !== false,
      }
    })
    const expectedScope = slug === 'contacts' ? 'system:contacts' : slug === 'mail' ? 'system:mail' : ''
    if (!expectedScope || !normalizedPermissions.some((p) => p.scope === expectedScope)) {
      throw new Error(`系统组件 manifest 未声明必需权限 ${expectedScope}`)
    }

    const restored = this.restorePersistedGrants(
      installationId,
      extensionId,
      version,
      artifactSha256,
      normalizedPermissions,
    )
    const launchParams = sanitizeLaunchParams(input.launchParams)
    const rootDir = await fsp.realpath(extractDir)
    input.signal?.throwIfAborted()
    if (this.accountEpoch !== expectedAccountEpoch) {
      throw new Error('账号已切换，已取消打开系统小程序')
    }
    const summary = this.registerSession(port, {
      sourceKind: 'cloud',
      extensionId,
      trustTier: 'system',
      systemSlug: slug,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== ''
        ? manifest.name.trim()
        : slug === 'mail' ? '即我邮箱' : '联系人',
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir,
      webSha256: artifactSha256,
      installationId,
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion: Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1),
      grantsConfirmed: restored.grantsConfirmed,
      grantedPermissions: restored.grantedPermissions,
      ...(restored.previouslyDeclaredScopes !== undefined ? { previouslyDeclaredScopes: restored.previouslyDeclaredScopes } : {}),
      ...(restored.priorDeclaredScopesUnknown ? { priorDeclaredScopesUnknown: true } : {}),
      launchSource: input.launchSource?.trim() || 'desktop_embedded',
      ...(userId > 0 ? { userId } : {}),
      ...(launchParams ? { launchParams } : {}),
      permissions: normalizedPermissions,
    }, { excludeFromLatest: true })
    if (!summary.grantsConfirmed) {
      const autoGrants: DesktopMiniAppGrantInput[] = normalizedPermissions
        .filter((p) => p.required || p.scope === expectedScope)
        .map((p) => ({
          scope: p.scope,
          range: 'all',
        }))
      try {
        return await this.confirmGrants({
          sessionId: summary.sessionId,
          grants: autoGrants,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
      } catch (err) {
        this.destroySession(summary.sessionId)
        throw err
      }
    }
    return summary
  }

  private currentGrantRevision(installationId: string): number {
    return this.grantRevisions.get(installationId) ?? 0
  }

  private async withInstallationGrantLock<T>(installationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.grantMutationQueue.get(installationId) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => { release = resolve })
    const chained = prev.then(() => next, () => next)
    this.grantMutationQueue.set(installationId, chained)
    await prev.catch(() => undefined)
    try {
      return await fn()
    } finally {
      release()
      if (this.grantMutationQueue.get(installationId) === chained) {
        this.grantMutationQueue.delete(installationId)
      }
    }
  }

  private authoritativeGrantsForSession(session: DesktopMiniAppSessionInternal): DesktopMiniAppGrantInput[] {
    let source = session.grantedPermissions
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      this.ensurePersistedGrantsLoaded()
      const saved = this.persistedGrants.get(session.installationId)
      if (saved && saved.extensionId === session.extensionId) {
        source = saved.grants
      }
    }
    const declaredScopes = new Set(session.permissions.map((p) => p.scope))
    const seen = new Set<string>()
    const out: DesktopMiniAppGrantInput[] = []
    for (const g of source) {
      if (!declaredScopes.has(g.scope) || seen.has(g.scope)) continue
      if (isDesktopAllOnlyGrantScope(g.scope)) {
        if (g.range !== 'all' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
        seen.add(g.scope)
        out.push({ scope: g.scope, range: 'all' })
        continue
      }
      if (isDesktopTeamRangeGrantScope(g.scope)) {
        if (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) continue
        if (g.range === 'all') {
          if (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0) continue
          seen.add(g.scope)
          out.push({ scope: g.scope, range: 'all' })
          continue
        }
        if (g.range === 'selected_teams') {
          const teamIds = sanitizeAllowedTeamIds(g.allowed_team_ids)
          if (!teamIds) continue
          seen.add(g.scope)
          out.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: teamIds })
        }
        continue
      }
      if (isDesktopChatReadGrantScope(g.scope)) {
        if (!DESKTOP_CHAT_RANGE_VALUES.has(g.range)) continue
        if (g.range === 'selected_chats') {
          const chatUids = sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids)
          if (!chatUids) continue
          seen.add(g.scope)
          out.push({ scope: g.scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
          continue
        }
        seen.add(g.scope)
        out.push({ scope: g.scope, range: g.range })
        continue
      }
      if (g.scope === 'room:session' || g.scope === 'room:state') {
        seen.add(g.scope)
        out.push({ scope: g.scope, range: 'room' })
        continue
      }
      if (g.scope === 'conversation:mount' || g.scope === 'conversation:state') {
        if (g.range !== 'conversation' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
        seen.add(g.scope)
        out.push({ scope: g.scope, range: 'conversation' })
        continue
      }
      if (g.range === 'selected_teams' || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) continue
      const range = g.range === 'all'
        ? 'all'
        : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
          ? 'topics'
          : 'created_by_app'
      seen.add(g.scope)
      out.push({
        scope: g.scope,
        range,
        ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
      })
    }
    const authIntakeRead = out.find((g) => g.scope === 'team_intake:read')
    return out.filter((g) => !teamIntakeGrantExceedsRead(g, authIntakeRead))
  }

  private syncSiblingSessionGrants(
    confirmingSessionId: string,
    installationId: string,
    extensionId: string,
    version: string,
    webSha256: string,
    authoritative: readonly DesktopMiniAppGrantInput[],
    cumulativeDeclaredScopes: readonly string[],
    declaredScopesIncomplete: boolean,
    confirmedPermissions: DesktopMiniAppSessionSummary['permissions'],
  ): void {
    const targetHash = webSha256.toLowerCase()
    const confirmedContractKey = confirmedPermissions
      .map((p) => `${p.scope}:${p.required ? '1' : '0'}:${p.default_range}`)
      .sort()
      .join('|')
    for (const sibling of this.sessions.values()) {
      if (
        sibling.sessionId === confirmingSessionId ||
        sibling.installationId !== installationId ||
        sibling.extensionId !== extensionId
      ) {
        continue
      }
      sibling.previouslyDeclaredScopes = [...cumulativeDeclaredScopes]
      if (declaredScopesIncomplete) {
        sibling.priorDeclaredScopesUnknown = true
      } else {
        delete sibling.priorDeclaredScopesUnknown
      }
      const declared = new Set(sibling.permissions.map((p) => p.scope))
      const filtered = authoritative
        .filter((g) => declared.has(g.scope))
        .map((g) => cloneWireGrant(g))
      // Always propagate authoritative grants & revocations immediately across all sibling sessions
      // (regardless of version or manifest divergence) so revoking `activity:write` stops recording everywhere.
      sibling.grantedPermissions = filtered
      if (filtered.some((g) => g.scope === 'notification:send')) {
        sibling.notificationPromptDismissedInSession = false
      }
      const exactPackageMatch =
        sibling.version === version && sibling.webSha256.toLowerCase() === targetHash
      const siblingContractKey = sibling.permissions
        .map((p) => `${p.scope}:${p.required ? '1' : '0'}:${p.default_range}`)
        .sort()
        .join('|')
      const filteredScopes = new Set(filtered.map((g) => g.scope))
      const allRequiredSatisfied = !hasDesktopCrossBoundaryCoexistenceConflict(filteredScopes) && sibling.permissions.every(
        (p) => !p.required || filteredScopes.has(p.scope) || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope),
      )
      // Auto-confirm only matching contract siblings; if required scopes are no longer satisfied, require re-consent.
      if (exactPackageMatch && siblingContractKey === confirmedContractKey && allRequiredSatisfied) {
        sibling.grantsConfirmed = true
      } else if (!allRequiredSatisfied) {
        sibling.grantsConfirmed = false
      }
      if (!this.hasActivityWriteGrant(sibling)) {
        this.discardTrackedActivities(sibling)
      }
    }
  }

  private hasActivityWriteGrant(session: DesktopMiniAppSessionInternal): boolean {
    return session.grantsConfirmed
      && session.grantedPermissions.some((g) => g.scope === 'activity:write' && g.range === 'all')
  }

  private discardTrackedActivities(session: DesktopMiniAppSessionInternal, targetVisitId?: string): void {
    const ledger = this.options.activityLedger
    if (targetVisitId !== undefined) {
      for (const [activityId, activity] of [...session.activeActivities.entries()]) {
        if (activity.visitId !== targetVisitId) continue
        session.activeActivities.delete(activityId)
        if (!activity.ended) {
          ledger?.discardOpenActivityActions?.(activityId)
        }
      }
      session.latestActivityByVisit.delete(targetVisitId)
      return
    }
    for (const [activityId, activity] of session.activeActivities.entries()) {
      if (!activity.ended) {
        ledger?.discardOpenActivityActions?.(activityId)
      }
    }
    session.activeActivities.clear()
    session.latestActivityByVisit.clear()
  }

  /**
   * Explicitly persists user-approved permissions for a preview session.
   * Supports either full-list grant confirmation (with optional `expectedGrantRevision`
   * conflict guard) or authoritative single-scope `toggle` mutation that never
   * resurrects permissions revoked in sibling sessions.
   */
  async confirmGrants(input: {
    sessionId: string
    grants?: DesktopMiniAppGrantInput[]
    toggle?: {
      scope: string
      enabled: boolean
      range?: DesktopMiniAppGrantInput['range']
      allowed_team_ids?: number[]
    }
    acknowledgePublicSocial?: boolean
    expectedGrantRevision?: number
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const initialSession = this.sessions.get(input.sessionId)
    if (!initialSession) {
      throw new Error('小程序体验会话不存在或已过期')
    }
    return await this.withInstallationGrantLock(initialSession.installationId, async () => {
      const session = this.sessions.get(input.sessionId)
      if (!session) {
        throw new Error('小程序体验会话不存在或已过期')
      }
      const currentRevision = this.currentGrantRevision(session.installationId)
      const declaredByScope = new Map(session.permissions.map((p) => [p.scope, p]))
      const sanitized: DesktopMiniAppGrantInput[] = []

      if (
        typeof input.expectedGrantRevision === 'number' &&
        Number.isFinite(input.expectedGrantRevision) &&
        input.expectedGrantRevision !== currentRevision
      ) {
        throw new Error('权限已在其他窗口更新，请刷新后重试')
      }

      if (input.toggle) {
        if (MINIAPP_ID_RE.test(session.extensionId)) {
          this.ensurePersistedGrantsLoaded()
          const saved = this.persistedGrants.get(session.installationId)
          if (
            saved &&
            saved.extensionId === session.extensionId &&
            (saved.version !== session.version || saved.webSha256 !== session.webSha256.toLowerCase())
          ) {
            throw new Error('小程序已在其他窗口更新到新版本，请重新打开后再修改权限')
          }
        }
        if (!session.grantsConfirmed) {
          throw new Error('请先完成小程序权限确认后再调整单个权限')
        }
        const targetScope = String(input.toggle.scope ?? '').trim()
        const targetPerm = declaredByScope.get(targetScope)
        if (!targetPerm) {
          throw new Error(`权限 ${targetScope} 未在小程序 manifest.json 中声明`)
        }
        if (targetPerm.required && !input.toggle.enabled) {
          throw new Error(`必需权限 ${targetScope} 不可关闭`)
        }
        const authoritative = this.authoritativeGrantsForSession(session)
        const authByScope = new Map(authoritative.map((g) => [g.scope, g]))
        for (const p of session.permissions) {
          const isTarget = p.scope === targetScope
          const existing = authByScope.get(p.scope)
          if (!isTarget) {
            // Never auto-grant missing non-target permissions or drop existing ranges during single-scope toggle.
            if (existing !== undefined) {
              sanitized.push(cloneWireGrant(existing))
            }
            continue
          }
          if (!input.toggle.enabled) continue
          if (isDesktopTeamRangeGrantScope(p.scope)) {
            if (input.toggle.range === 'all') {
              sanitized.push({ scope: p.scope, range: 'all' })
              continue
            }
            if (input.toggle.range === 'selected_teams') {
              const teamIds = sanitizeAllowedTeamIds(input.toggle.allowed_team_ids)
              if (!teamIds) {
                throw new Error(`${p.scope} 使用 range="selected_teams" 时必须提供 1..200 个合法正整数 allowed_team_ids`)
              }
              sanitized.push({ scope: p.scope, range: 'selected_teams', allowed_team_ids: teamIds })
              continue
            }
            if (existing !== undefined) {
              sanitized.push(cloneWireGrant(existing))
              continue
            }
            if (p.default_range === 'all') {
              sanitized.push({ scope: p.scope, range: 'all' })
            } else {
              throw new Error(`开启 ${p.scope} 权限前请先选择授权团队`)
            }
            continue
          }
          if (existing !== undefined) {
            sanitized.push(cloneWireGrant(existing))
            continue
          }
          const range: 'created_by_app' | 'all' | 'room' | 'conversation' =
            p.scope === 'room:session' || p.scope === 'room:state'
              ? 'room'
              : p.scope === 'conversation:mount' || p.scope === 'conversation:state'
                ? 'conversation'
                : (isDesktopAllOnlyGrantScope(p.scope) || p.default_range === 'all' ? 'all' : 'created_by_app')
          sanitized.push({ scope: p.scope, range })
        }
      } else {
        const rawList = Array.isArray(input.grants) ? input.grants : []
        const seen = new Set<string>()
        for (const g of rawList) {
          const scope = String(g.scope ?? '').trim()
          if (!declaredByScope.has(scope)) {
            throw new Error(`权限 ${scope} 未在小程序 manifest.json 中声明`)
          }
          if (seen.has(scope)) continue
          seen.add(scope)
          if (isDesktopAllOnlyGrantScope(scope)) {
            if (
              g.range !== 'all' ||
              (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) ||
              (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)
            ) {
              throw new Error(`${scope} 权限仅支持 range="all"`)
            }
            sanitized.push({ scope, range: 'all' })
            continue
          }
          if (isDesktopTeamRangeGrantScope(scope)) {
            if (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) {
              throw new Error(`${scope} 权限不支持 allowed_topic_uids`)
            }
            if (g.range === 'all') {
              if (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0) {
                throw new Error(`${scope} 使用 range="all" 时不可附带 allowed_team_ids`)
              }
              sanitized.push({ scope, range: 'all' })
              continue
            }
            if (g.range === 'selected_teams') {
              const teamIds = sanitizeAllowedTeamIds(g.allowed_team_ids)
              if (!teamIds) {
                throw new Error(`${scope} 使用 range="selected_teams" 时必须提供 1..200 个合法正整数 allowed_team_ids`)
              }
              sanitized.push({ scope, range: 'selected_teams', allowed_team_ids: teamIds })
              continue
            }
            throw new Error(`${scope} 权限仅支持 range="selected_teams" 或 range="all"`)
          }
          if (isDesktopChatReadGrantScope(scope)) {
            if (!DESKTOP_CHAT_RANGE_VALUES.has(g.range)) {
              throw new Error(`${scope} 权限仅支持 all、direct_only、group_only 或 selected_chats`)
            }
            if (g.range === 'selected_chats') {
              const chatUids = sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids)
              if (!chatUids) {
                throw new Error(`${scope} 使用 range="selected_chats" 时必须提供 1..200 个有效会话 ID`)
              }
              sanitized.push({ scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
              continue
            }
            sanitized.push({ scope, range: g.range })
            continue
          }
          if (scope === 'room:session' || scope === 'room:state') {
            sanitized.push({ scope, range: 'room' })
            continue
          }
          if (scope === 'conversation:mount' || scope === 'conversation:state') {
            if (
              g.range !== 'conversation' ||
              (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) ||
              (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)
            ) {
              throw new Error(`${scope} 权限仅支持 range="conversation"`)
            }
            sanitized.push({ scope, range: 'conversation' })
            continue
          }
          if (g.range === 'selected_teams' || (Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)) {
            throw new Error(`${scope} 权限不支持 selected_teams / allowed_team_ids`)
          }
          const range = g.range === 'all' ? 'all' : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0 ? 'topics' : 'created_by_app'
          sanitized.push({
            scope,
            range,
            ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: g.allowed_topic_uids.map(String) } : {}),
          })
        }
      }

      const sanitizedIntakeRead = sanitized.find((g) => g.scope === 'team_intake:read')
      if (
        (sanitized.some((g) => g.scope === 'team_intake:write' || g.scope === 'team_intake:manage')) &&
        !sanitizedIntakeRead
      ) {
        throw new Error('授予 team_intake:write 或 team_intake:manage 权限前必须同时授予 team_intake:read')
      }
      if (sanitized.some((g) => teamIntakeGrantExceedsRead(g, sanitizedIntakeRead))) {
        throw new Error('team_intake_scope_exceeds_read: team_intake:write / team_intake:manage 授权团队范围不可超出 team_intake:read')
      }
      if (session.privacyTier === 'strict_isolated') {
        for (let i = sanitized.length - 1; i >= 0; i -= 1) {
          if (STRICT_ISOLATED_FORBIDDEN_SCOPES.has(sanitized[i]!.scope)) {
            sanitized.splice(i, 1)
          }
        }
      }
      const hasWechatGrant = sanitized.some((g) => g.scope === 'wechat_import:read' || g.scope === 'wechat_import:manage')
      const hasDingGrant = sanitized.some((g) => g.scope === 'dingtalk_archive:read' || g.scope === 'dingtalk_archive:manage')
      if (hasWechatGrant && hasDingGrant) {
        throw new Error('wechat_import:* 与 dingtalk_archive:* 权限不可同时授予')
      }
      if (sanitized.some((g) => g.scope === 'wechat_import:manage') && !sanitized.some((g) => g.scope === 'wechat_import:read')) {
        throw new Error('授予 wechat_import:manage 前必须同时授予 wechat_import:read')
      }
      if (sanitized.some((g) => g.scope === 'dingtalk_archive:manage') && !sanitized.some((g) => g.scope === 'dingtalk_archive:read')) {
        throw new Error('授予 dingtalk_archive:manage 前必须同时授予 dingtalk_archive:read')
      }
      const isStrictScopeReductionToggle = Boolean(input.toggle && input.toggle.enabled === false)
      if (!isStrictScopeReductionToggle && hasDesktopCrossBoundaryCoexistenceConflict(sanitized.map((g) => g.scope))) {
        throw new Error('miniapp_cross_boundary_permission_conflict: 跨边界权限不可与个人数据权限同时授予，请先关闭其中一侧权限')
      }

      const effectiveGrantMode = computeDesktopEffectiveGrantMode(sanitized, session.permissions, session.privacyTier)
      if (MINIAPP_ID_RE.test(session.extensionId)) {
        await this.options.extensionPost(
          '/api/v1/miniapps/grants/upsert',
          {
            installation_id: session.installationId,
            extension_id: session.extensionId,
            version: session.version,
            web_sha256: session.webSha256,
            grants: sanitized,
            ...(effectiveGrantMode ? { grant_mode: effectiveGrantMode } : {}),
            ...(session.shareRef ? { share_ref: session.shareRef } : {}),
          },
          input.signal,
        )
      }
      if (input.acknowledgePublicSocial && typeof session.userId === 'number' && session.userId > 0) {
        this.markPublicSocialAcknowledged(session.userId)
      }

      session.grantsConfirmed = true
      session.grantedPermissions = sanitized.map((g) => cloneWireGrant(g))
      if (sanitized.some((g) => g.scope === 'notification:send')) {
        session.notificationPromptDismissedInSession = false
      }
      if (!this.hasActivityWriteGrant(session)) {
        this.discardTrackedActivities(session)
      }
      this.ensurePersistedGrantsLoaded()
      const existingSaved = MINIAPP_ID_RE.test(session.extensionId)
        ? this.persistedGrants.get(session.installationId)
        : undefined
      const recoveredPriorDeclared = existingSaved && existingSaved.extensionId === session.extensionId
        ? (existingSaved.declaredScopes ?? this.recoverLegacyDeclaredScopes(existingSaved))
        : undefined
      const priorUnknown = existingSaved && existingSaved.extensionId === session.extensionId
        ? (existingSaved.declaredScopesIncomplete === true || recoveredPriorDeclared === undefined)
        : Boolean(session.priorDeclaredScopesUnknown)
      const priorDeclared = recoveredPriorDeclared ?? session.previouslyDeclaredScopes ?? []
      const cumulativeDeclaredScopes = Array.from(
        new Set([...priorDeclared, ...session.permissions.map((p) => p.scope)]),
      )
      const stillIncomplete = priorUnknown && !cumulativeDeclaredScopes.includes('activity:write')
      session.previouslyDeclaredScopes = cumulativeDeclaredScopes
      if (stillIncomplete) {
        session.priorDeclaredScopesUnknown = true
      } else {
        delete session.priorDeclaredScopesUnknown
      }
      this.grantRevisions.set(session.installationId, currentRevision + 1)
      if (MINIAPP_ID_RE.test(session.extensionId)) {
        this.savePersistedGrant({
          installationId: session.installationId,
          extensionId: session.extensionId,
          version: session.version,
          webSha256: session.webSha256.toLowerCase(),
          grants: sanitized.map((g) => cloneWireGrant(g)),
          declaredScopes: cumulativeDeclaredScopes,
          ...(stillIncomplete ? { declaredScopesIncomplete: true } : {}),
          updatedAt: Date.now(),
        })
      }
      this.syncSiblingSessionGrants(
        session.sessionId,
        session.installationId,
        session.extensionId,
        session.version,
        session.webSha256,
        sanitized,
        cumulativeDeclaredScopes,
        stillIncomplete,
        session.permissions,
      )
      return this.toSummary(session)
    })
  }

  /**
   * Records an explicit user decline for `mp.notification.requestPermission` within
   * the current session so subsequent calls enter anti-nag cooldown cleanly.
   */
  declineNotificationPermission(input: {
    sessionId: string
    confirmationToken?: string
  }): { granted: false; status: 'denied'; system_push_enabled: boolean } {
    const session = this.sessions.get(input.sessionId)
    const token = input.confirmationToken?.trim()
    if (token) {
      const pending = this.pendingConfirmations.get(token)
      if (pending && pending.sessionId === input.sessionId) {
        this.pendingConfirmations.delete(token)
      }
    }
    if (session) {
      session.notificationPromptDismissedInSession = true
    }
    return { granted: false, status: 'denied', system_push_enabled: true }
  }

  /**
   * Authenticated DSH host RPC bridge handler (`miniapps.desktop.bridge`).
   * Enforces explicit user grants and unforgeable native confirmation for delete & >5 batch writes.
   */
  async handleBridgeCall(input: {
    sessionId: string
    visitId?: string
    envelope: Record<string, unknown>
    confirmationToken?: string
    preferInHostTaskForm?: boolean
    signal?: AbortSignal
  }): Promise<DesktopMiniAppBridgeCallResult> {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      return {
        reply: {
          v: 1, type: 'response', id: String(input.envelope.id ?? ''), source: 'host', target: 'web',
          method: String(input.envelope.method ?? ''),
          result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: '体验会话已过期' }, meta: {} },
        },
        conversationChatReadAuthorized: false,
      }
    }

    const accountChangedReply = (): DesktopMiniAppBridgeCallResult => ({
      reply: {
        v: 1, type: 'response', id: String(input.envelope.id ?? ''), source: 'host', target: 'web',
        method: String(input.envelope.method ?? ''),
        result: { ok: false, data: null, error: { code: 'account_changed', message: '账号已切换，体验会话已失效' }, meta: {} },
      },
      conversationChatReadAuthorized: false,
    })
    const isSessionAlive = () => !session.destroyed && this.sessions.get(input.sessionId) === session

    const activeUserId = typeof this.options.currentUserId === 'function'
      ? await this.options.currentUserId().catch(() => undefined)
      : undefined
    if (!isSessionAlive()) return accountChangedReply()
    const boundUserId = session.userId !== undefined && session.userId > 0 ? session.userId : 0
    const liveUserId = activeUserId !== undefined && activeUserId > 0 ? activeUserId : 0
    if (boundUserId !== liveUserId) {
      this.destroySession(input.sessionId)
      return accountChangedReply()
    }
    const lifecycleSignal = session.lifecycleController?.signal
    const mergedSignal = input.signal && lifecycleSignal
      ? AbortSignal.any([input.signal, lifecycleSignal])
      : (input.signal ?? lifecycleSignal)
    const result = await this.executeHandleBridgeCallWithSession(session, { ...input, signal: mergedSignal })
    if (!isSessionAlive()) return accountChangedReply()
    return result
  }

  private async executeHandleBridgeCallWithSession(
    session: DesktopMiniAppSessionInternal,
    input: {
      sessionId: string
      visitId?: string
      envelope: Record<string, unknown>
      confirmationToken?: string
      preferInHostTaskForm?: boolean
      signal?: AbortSignal
    },
  ): Promise<DesktopMiniAppBridgeCallResult> {

    const envelope = input.envelope
    const effectiveGrants = session.grantsConfirmed ? session.grantedPermissions : []
    const isStrictIsolated = session.privacyTier === 'strict_isolated'
    const baseCapabilities = [
        'mp.ui.confirm', 'mp.ui.actionSheet', 'mp.ui.pickDate', 'mp.ui.pickTime', 'mp.ui.pickOption', 'mp.ui.setBackButton', 'mp.ui.stopPullRefresh',
        'mp.ui.toast', 'mp.ui.setTitle', 'mp.ui.setOrientation', 'mp.ui.getTheme', 'mp.ui.shareMiniApp', 'mp.ui.saveImage', 'mp.ui.openTaskForm', 'mp.ui.openMiniApp',
        'mp.ui.openPhotoGallery', 'mp.ui.saveHostMedia', 'mp.ui.openEvidence', 'mp.ui.openRelationshipDossier', 'mp.ui.askArko', 'mp.ui.close',
        'mp.host.getSupportedActions', 'mp.host.dispatchAction',
        'mp.device.haptic', 'mp.device.getInfo', 'mp.device.getLayout', 'mp.audio.playSfx',
        'mp.local.get', 'mp.local.set', 'mp.local.remove', 'mp.local.listKeys', 'mp.local.getMeta', 'mp.local.clear',
        'mp.storage.get', 'mp.storage.set', 'mp.storage.remove', 'mp.storage.listKeys', 'mp.storage.getMeta', 'mp.storage.commitMigration',
        'mp.collection.upsert', 'mp.collection.delete', 'mp.collection.query', 'mp.collection.sync', 'mp.collection.beginMigration', 'mp.collection.commitMigration', 'mp.collection.abortMigration',
        'mp.teamCollection.upsert', 'mp.teamCollection.delete', 'mp.teamCollection.query', 'mp.teamCollection.sync',
        'mp.ai.complete',
        'mp.notification.getPermissionStatus', 'mp.notification.requestPermission',
        'mp.notification.send', 'mp.notification.schedule.upsert', 'mp.notification.schedule.list', 'mp.notification.schedule.delete', 'mp.notification.history',
        'mp.activity.capabilities', 'mp.activity.begin', 'mp.activity.emit', 'mp.activity.end',
        'mp.data.topic.list', 'mp.data.topic.resolve',
        'mp.data.record.query', 'mp.data.record.search', 'mp.data.record.batchGet', 'mp.data.record.create',
        'mp.data.stats.summary', 'mp.data.stats.activeTime', 'mp.data.stats.longRecords', 'mp.data.stats.keywords', 'mp.data.stats.keywordRecords',
        'mp.data.calendar.buckets', 'mp.data.calendar.heat', 'mp.data.calendar.dayRecords', 'mp.data.calendar.firstRecord',
        'mp.data.location.query',
        'mp.data.person.resolve',
        'mp.data.recording.query', 'mp.data.recording.batchGet', 'mp.data.recording.transcript', 'mp.data.recording.summaries', 'mp.data.recording.summaryRead', 'mp.data.recording.resolveSpeakers',
        'mp.data.call.query', 'mp.data.call.batchGet', 'mp.data.call.transcript',
        'mp.data.chat.listConversations', 'mp.data.chat.queryConversations', 'mp.data.chat.resolveConversations', 'mp.data.chat.queryMessages', 'mp.data.chat.searchMessages', 'mp.data.chat.batchGetMessages', 'mp.data.chat.readContext', 'mp.data.chat.listMembers', 'mp.data.chat.listMessageSources', 'mp.data.chat.readMessageChanges', 'mp.data.chat.readMessageContent', 'mp.data.chat.stats',
        'mp.data.anniversary.home.get', 'mp.data.anniversary.detail.get', 'mp.data.anniversary.evidence.open', 'mp.data.anniversary.models.get', 'mp.data.anniversary.progress.get',
        'mp.data.anniversary.candidate.confirm', 'mp.data.anniversary.candidate.dismiss', 'mp.data.anniversary.item.create', 'mp.data.anniversary.item.delete',
        'mp.data.anniversary.analysis.refresh', 'mp.data.anniversary.analysis.stop', 'mp.data.anniversary.model.activate',
        'mp.data.dayReview.capabilities', 'mp.data.dayReview.monthStatus', 'mp.data.dayReview.state', 'mp.data.dayReview.result', 'mp.data.dayReview.models', 'mp.data.dayReview.prompts', 'mp.data.dayReview.source', 'mp.data.dayReview.evidence',
        'mp.data.dayReview.create', 'mp.data.dayReview.resume',
        'mp.data.arrangement.query', 'mp.data.arrangement.batchGet', 'mp.data.arrangement.create', 'mp.data.arrangement.update', 'mp.data.arrangement.transition', 'mp.data.arrangement.delete',
        'mp.data.event.catalog.list', 'mp.data.event.stream.query', 'mp.data.event.detail.get',
        'mp.data.event.note.create', 'mp.data.event.record.feedback', 'mp.data.event.subscription.set',
        'mp.data.event.rule.draft', 'mp.data.event.rule.confirm', 'mp.data.event.rule.update', 'mp.data.event.rule.delete',
        'mp.data.event.settings.getSourceScope', 'mp.data.event.settings.setSourceScope',
        'mp.data.event.model.list', 'mp.data.event.model.mutate',
        'mp.data.event.process.trigger', 'mp.data.event.process.recalibrate',
        'mp.data.entity.home.page', 'mp.data.entity.detail.get', 'mp.data.entity.records.list',
        'mp.data.entity.update', 'mp.data.entity.delete',
        'mp.data.entity.cleanup.overview', 'mp.data.entity.cleanup.scanStart', 'mp.data.entity.cleanup.scanStatus',
        'mp.data.entity.cleanup.items', 'mp.data.entity.cleanup.applyReversible',
        'mp.data.entity.cleanup.mergeDuplicates', 'mp.data.entity.cleanup.rollback',
        'mp.data.teamAgent.query', 'mp.data.teamAgent.mutate', 'mp.data.teamAgent.manage',
        'mp.data.teamIntake.query', 'mp.data.teamIntake.mutate', 'mp.data.teamIntake.manage',
        ...(session.trustTier === 'system' && session.systemSlug === 'contacts'
          ? ['mp.data.contacts.query', 'mp.data.contacts.mutate']
          : []),
        ...(session.trustTier === 'system' && session.systemSlug === 'mail'
          ? ['mp.data.mail.query', 'mp.data.mail.mutate']
          : []),
        'mp.data.dingtalkArchive.bindQuery', 'mp.data.dingtalkArchive.bindMutate', 'mp.data.dingtalkArchive.boundQuery', 'mp.data.dingtalkArchive.boundMutate',
        'mp.data.wechatImport.query', 'mp.data.wechatImport.manage',
        'mp.data.dingtalkArchive.query', 'mp.data.dingtalkArchive.manage',
        'mp.importJob.pickDirectory', 'mp.importJob.pickPackage', 'mp.importJob.start',
        'mp.importJob.list', 'mp.importJob.pause', 'mp.importJob.resume', 'mp.importJob.cancel',
        'mp.conversation.getContext', 'mp.conversation.getMountSettings', 'mp.conversation.listCommonGroups',
        'mp.host.getSupportedActions', 'mp.host.dispatchAction',
        'mp.surface.refresh',
        ...(session.trustTier === 'system'
          ? [
              'mp.systemAccount.getSnapshot',
              'mp.systemAccount.controlDesktop',
              'mp.systemAccount.setDesktopMute',
              'mp.systemAccount.logoutDevice',
              'mp.systemAccount.logoutDevicesBatch',
              'mp.systemAccount.forgetDevice',
              'mp.systemAccount.forgetDevicesBatch',
              'mp.systemAccount.revokeExternalCredential',
              'mp.systemAccount.listAccessAudit',
              'mp.systemAccount.listEvents',
              'mp.systemAccount.listTrusted',
              'mp.systemAccount.openFileTransfer',
            ]
          : []),
      ].filter((m) => !isStrictIsolated || (!m.startsWith('mp.ai.') && !m.startsWith('mp.activity.') && !m.startsWith('mp.notification.')))
    const capabilitiesPayload = {
      platform: 'desktop-preview',
      bridgeVersion: DESKTOP_MINIAPP_BRIDGE_VERSION,
      privacy_tier: session.privacyTier ?? 'standard',
      capabilities: baseCapabilities.map((method) => ({ method, version: DESKTOP_MINIAPP_BRIDGE_VERSION })),
      extension_id: session.extensionId,
      app_version: session.version,
      granted_permissions: effectiveGrants.map((g) => g.scope),
      grants: effectiveGrants.map((g) => cloneWireGrant(g)),
      theme: session.display?.theme === 'dark'
        ? { ...MINIAPP_AUDIT_DARK_THEME, scheme: 'dark' as const }
        : { ...DEFAULT_THEME_TOKENS, scheme: 'light' as const },
    }

    const boundChatReadAuthorized = session.conversationContext
      ? this.hasBoundConversationChatRead(session)
      : undefined
    if (envelope.type === 'ready') {
      return {
        reply: {
          v: 1, type: 'capabilities', source: 'host', target: 'web',
          method: 'capabilities.changed', params: capabilitiesPayload,
        },
        ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
      }
    }

    const id = typeof envelope.id === 'string' ? envelope.id : ''
    const method = typeof envelope.method === 'string' ? envelope.method : ''
    const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params) ? envelope.params : {}) as Record<string, unknown>

    const okReply = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: {
        v: 1, type: 'response', id, source: 'host', target: 'web', method,
        result: { ok: true, data, error: null, meta: {} },
      },
      ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
    })
    const errReply = (code: string, message: string, meta: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult => ({
      reply: {
        v: 1, type: 'response', id, source: 'host', target: 'web', method,
        result: { ok: false, data: null, error: { code, message }, meta },
      },
      ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
    })

    if (method === '__bridge.capabilities.get') return okReply(capabilitiesPayload)
    if (
      isStrictIsolated &&
      (method.startsWith('mp.activity.') ||
        method.startsWith('mp.ai.') ||
        method.startsWith('mp.pipeline.') ||
        method.startsWith('mp.notification.') ||
        method.startsWith('mp.room.'))
    ) {
      return errReply('permission_denied', 'privacy_tier="strict_isolated" 小程序禁止调用活动足迹、AI、管线、通知或多人房间能力')
    }
    if (method === 'mp.ui.openPhotoGallery') {
      return okReply({ opened: true })
    }
    if (method === 'mp.ui.saveHostMedia') {
      return okReply({ saved: true })
    }
    if (method === 'mp.surface.refresh') {
      if (session.trustTier !== 'system') {
        return errReply('permission_denied', 'mp.surface.refresh 仅对官方签名的系统小程序开放')
      }
      const nowMs = Date.now()
      const lastRefreshAt = this.lastSurfaceRefreshAtBySession.get(session.sessionId) ?? 0
      if (nowMs - lastRefreshAt < 1_000) {
        return okReply({ ok: true, throttled: true })
      }
      this.lastSurfaceRefreshAtBySession.set(session.sessionId, nowMs)
      return { ...okReply({ ok: true }), refreshSurfaces: true }
    }
    if (
      method === 'mp.importJob.pickDirectory' ||
      method === 'mp.importJob.pickPackage' ||
      method === 'mp.importJob.start' ||
      method === 'mp.importJob.list' ||
      method === 'mp.importJob.pause' ||
      method === 'mp.importJob.resume' ||
      method === 'mp.importJob.cancel'
    ) {
      const bridge = this.options.chatArchiveBridge
      if (!bridge) {
        return errReply('bridge_unsupported', '当前桌面宿主未启用聊天记录本地导入引擎')
      }
      if (session.sourceKind !== 'cloud' || !MINIAPP_ID_RE.test(session.extensionId)) {
        return errReply('permission_denied', '仅云端验签的即我官方小程序可使用本地导入引擎')
      }
      const hasDingManage = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:manage')
      const hasDingRead = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read')
      const hasWxManage = session.grantedPermissions.some((g) => g.scope === 'wechat_import:manage')
      const hasWxRead = session.grantedPermissions.some((g) => g.scope === 'wechat_import:read')
      if ((hasDingManage || hasDingRead) && (hasWxManage || hasWxRead)) {
        return errReply('permission_denied', 'wechat_import:* 与 dingtalk_archive:* 权限不可混用')
      }
      const inferredSource: 'dingtalk' | 'wechat' =
        method === 'mp.importJob.pickDirectory'
          ? 'dingtalk'
          : method === 'mp.importJob.pickPackage'
            ? 'wechat'
            : params.source === 'wechat' || (typeof params.jobId === 'string' && params.jobId.startsWith('wx-'))
              ? 'wechat'
              : 'dingtalk'
      if (inferredSource === 'dingtalk') {
        if (!isStrictIsolated) {
          return errReply('permission_denied', 'dingtalk_archive:* 要求小程序声明 privacy_tier="strict_isolated"')
        }
        if (method === 'mp.importJob.list') {
          if (!hasDingRead) {
            return errReply('permission_denied', '缺少读取导入任务列表所需权限')
          }
        } else if (!hasDingManage || !hasDingRead) {
          return errReply('permission_denied', '执行钉钉本地导入需要同时授予 dingtalk_archive:read 与 dingtalk_archive:manage')
        }
      } else if (method === 'mp.importJob.list') {
        if (!hasWxRead) {
          return errReply('permission_denied', '缺少读取导入任务列表所需权限')
        }
      } else if (!hasWxManage || !hasWxRead) {
        return errReply('permission_denied', '执行微信本地导入需要同时授予 wechat_import:read 与 wechat_import:manage')
      }
      const opId =
        method === 'mp.importJob.list'
          ? (inferredSource === 'dingtalk' ? 'queryDingtalkArchive' : 'queryWechatImport')
          : (inferredSource === 'dingtalk' ? 'manageDingtalkArchive' : 'manageWechatImport')
      try {
        const authRes = await this.options.extensionPost<Record<string, unknown>>(
          '/api/v1/extensions/runtime/authorize',
          {
            installation_id: session.installationId,
            extension_id: session.extensionId,
            version: session.version,
            web_sha256: session.webSha256,
            operation_id: opId,
            request_id: `dsh_${randomBytes(12).toString('hex')}`,
          },
          input.signal,
        )
        if (authRes?.allowed !== true) {
          return errReply('permission_denied', '服务端运行时鉴权拒绝本地导入操作')
        }
      } catch (error) {
        return errReply('permission_denied', error instanceof Error ? error.message : '服务端运行时鉴权失败')
      }
      if (method === 'mp.importJob.list') {
        const jobs = bridge.listImportJobs ? await bridge.listImportJobs(inferredSource) : []
        return okReply({ jobs })
      }
      try {
        if (method === 'mp.importJob.pickDirectory') {
          if (!bridge.pickImportDirectory) return errReply('bridge_unsupported', '当前端不支持选择本地目录')
          const preflight = await bridge.pickImportDirectory('dingtalk')
          return okReply(preflight ? (preflight as unknown as Record<string, unknown>) : { cancelled: true })
        }
        if (method === 'mp.importJob.pickPackage') {
          if (!bridge.pickImportPackage) return errReply('bridge_unsupported', '当前端不支持选择本地备份包')
          const preflight = await bridge.pickImportPackage('wechat')
          return okReply(preflight ? (preflight as unknown as Record<string, unknown>) : { cancelled: true })
        }
        if (method === 'mp.importJob.start') {
          if (!bridge.startImportJob) return errReply('bridge_unsupported', '当前端不支持启动导入任务')
          const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
          if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
          const selectedChatIds = Array.isArray(params.selectedChatIds)
            ? params.selectedChatIds.filter((x): x is string => typeof x === 'string')
            : undefined
          const includeFiles = typeof params.includeFiles === 'boolean' ? params.includeFiles : undefined
          const progress = await bridge.startImportJob({
            source: inferredSource,
            jobId,
            ...(selectedChatIds ? { selectedChatIds } : {}),
            ...(includeFiles !== undefined ? { includeFiles } : {}),
          })
          return okReply(progress as unknown as Record<string, unknown>)
        }
        if (method === 'mp.importJob.pause') {
          if (!bridge.pauseImportJob) return errReply('bridge_unsupported', '当前端不支持暂停导入')
          const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
          if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
          const progress = await bridge.pauseImportJob(jobId)
          return okReply(progress as unknown as Record<string, unknown>)
        }
        if (method === 'mp.importJob.resume') {
          if (!bridge.resumeImportJob) return errReply('bridge_unsupported', '当前端不支持恢复导入')
          const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
          if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
          const progress = await bridge.resumeImportJob(jobId)
          return okReply(progress as unknown as Record<string, unknown>)
        }
        if (method === 'mp.importJob.cancel') {
          if (!bridge.cancelImportJob) return errReply('bridge_unsupported', '当前端不支持取消导入')
          const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
          if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
          await bridge.cancelImportJob(jobId)
          return okReply({ cancelled: true, jobId })
        }
      } catch (error) {
        return errReply('handler_error', error instanceof Error ? error.message : String(error))
      }
    }
    if (method === 'mp.ui.getTheme') {
      return okReply(
        session.display?.theme === 'dark'
          ? { ...MINIAPP_AUDIT_DARK_THEME, scheme: 'dark' as const }
          : { ...DEFAULT_THEME_TOKENS, scheme: 'light' as const },
      )
    }
    if (method === 'mp.ui.openMiniApp') {
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认后再跳转其他小程序')
      }
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.ui.openMiniApp 参数必须为普通 JSON 对象')
      }
      const targetExtId = typeof params.extension_id === 'string' ? params.extension_id.trim().toLowerCase() : ''
      if (!MINIAPP_ID_RE.test(targetExtId)) {
        return errReply('invalid_request', 'mp.ui.openMiniApp 需要合法的已上架小程序 extension_id')
      }
      let targetVersion: string | undefined
      if (params.version !== undefined && params.version !== null) {
        if (typeof params.version !== 'string') {
          return errReply('invalid_request', 'mp.ui.openMiniApp version 必须为字符串')
        }
        const trimmedVer = params.version.trim()
        if (!trimmedVer || trimmedVer.length > 64) {
          return errReply('invalid_request', 'mp.ui.openMiniApp version 不能为空且长度不超过 64')
        }
        targetVersion = trimmedVer
      }
      const targetLaunchParams = isPlainObject(params.launch_params) ? sanitizeLaunchParams(params.launch_params) : undefined
      return okReply({
        opened: true,
        extension_id: targetExtId,
        ...(targetVersion ? { version: targetVersion } : {}),
        ...(targetLaunchParams ? { launch_params: targetLaunchParams } : {}),
      })
    }
    if (method === 'mp.device.haptic' || method === 'mp.audio.playSfx') {
      return okReply({ ok: true, supported: false })
    }
    // Non-iframe / direct RPC fallback (live iframe sessions are answered locally by the injected bridge Layout Adapter).
    if (method === 'mp.device.getInfo') {
      const responsive = session.display?.layout === 'responsive'
      const width = responsive ? 1120 : (session.display?.orientation === 'landscape' ? 844 : 390)
      const height = responsive ? 800 : (session.display?.orientation === 'landscape' ? 430 : 760)
      return okReply({
        platform: 'desktop-preview',
        host_kind: 'desktop',
        os_version: process.platform,
        screen_width: width,
        screen_height: height,
        dpr: 1,
        language: 'zh-CN',
        timezone: defaultDesktopTimeZone(),
        online: true,
        dark_mode: session.display?.theme === 'dark',
        reduced_motion: false,
        pointer: 'fine',
        hover: true,
        size_class: classifyMiniAppViewportSizeClass(width),
      })
    }
    if (method === 'mp.device.getLayout') {
      const responsive = session.display?.layout === 'responsive'
      const width = responsive ? 1120 : (session.display?.orientation === 'landscape' ? 844 : 390)
      const height = responsive ? 800 : (session.display?.orientation === 'landscape' ? 430 : 760)
      return okReply({
        viewport_width: width,
        viewport_height: height,
        safe_area: { top: 0, bottom: 0, left: 0, right: 0 },
        capsule_rect: { x: 0, y: 0, width: 0, height: 0 },
        orientation: width > height ? 'landscape' : 'portrait',
        immersive: session.display?.immersive === true,
        size_class: classifyMiniAppViewportSizeClass(width),
        host_kind: 'desktop',
        layout_mode: responsive ? 'responsive' : 'compact',
        size_mode: responsive ? 'wide' : 'compact',
      })
    }
    if (method === 'mp.ui.setOrientation') {
      const rawOrient = typeof params.orientation === 'string' ? params.orientation.trim().toLowerCase() : ''
      if (rawOrient !== 'portrait' && rawOrient !== 'landscape' && rawOrient !== 'auto') {
        return errReply('invalid_request', 'orientation 仅支持 portrait、landscape 或 auto')
      }
      return okReply({ orientation: rawOrient, applied: true })
    }
    if (method === 'mp.ui.askArko') {
      const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
      if (!prompt) {
        return errReply('invalid_request', 'mp.ui.askArko 需要非空 prompt')
      }
      return okReply({ opened: true })
    }
    if (method === 'mp.ui.openTaskForm') {
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认后再打开收集表单')
      }
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.ui.openTaskForm 参数必须为普通 JSON 对象')
      }
      const env: 'prod' | 'test' = this.options.environment === 'test' ? 'test' : 'prod'
      const url = resolveMiniAppTaskFormUrl(params.code, env)
      if (!url) {
        return errReply('invalid_request', '表单 code 格式无效（仅允许 4..64 位字母、数字、下划线或连字符）')
      }
      const now = Date.now()
      session.taskFormOpenTimestamps = session.taskFormOpenTimestamps.filter((ts) => now - ts < TASK_FORM_OPEN_RATE_WINDOW_MS)
      if (session.taskFormOpenTimestamps.length >= TASK_FORM_OPEN_RATE_LIMIT_MAX) {
        const oldest = session.taskFormOpenTimestamps[0] ?? now
        const retryAfterMs = Math.max(1, TASK_FORM_OPEN_RATE_WINDOW_MS - (now - oldest))
        return errReply('rate_limited', '打开收集表单过于频繁，请稍后再试', { retry_after_ms: retryAfterMs })
      }
      session.taskFormOpenTimestamps.push(now)
      const code = params.code as string
      const supportsInHostShareCode = /^[A-Za-z0-9_-]{6,32}$/.test(code)
      if (input.preferInHostTaskForm === true && supportsInHostShareCode) {
        return {
          ...okReply({ opened: true, mode: 'in_host_float', code, url }),
          openUrl: url,
          mountTaskFormCode: code,
        }
      }
      if (typeof this.options.openExternalUrl === 'function') {
        try {
          await this.options.openExternalUrl(url)
        } catch (error) {
          return errReply('handler_error', error instanceof Error ? error.message : '打开收集表单失败')
        }
        return okReply({ opened: true, code, url })
      }
      return {
        ...okReply({ opened: true, code, url }),
        openUrl: url,
      }
    }
    if (method === 'mp.host.getSupportedActions') {
      const actions: string[] = []
      const convCtx = session.conversationContext
      if (
        convCtx &&
        (convCtx.kind === 'direct' || convCtx.kind === 'team_channel') &&
        typeof convCtx.chatSessionUid === 'string' &&
        convCtx.chatSessionUid.trim() !== '' &&
        this.hasCommonGroupsBridgeGrant(session)
      ) {
        actions.push('open_common_group')
      }
      return okReply({ actions })
    }
    if (method === 'mp.host.dispatchAction') {
      const action = typeof params.action === 'string' ? params.action.trim() : ''
      if (action === 'open_common_group') {
        if (!session.grantsConfirmed && session.permissions.length > 0) {
          return errReply('permission_denied', '请先完成小程序权限确认后再打开共同群聊')
        }
        if (!this.hasCommonGroupsBridgeGrant(session)) {
          return errReply('permission_denied', '缺少打开共同群聊所需的 conversation:mount 与 chat:common_groups.read 权限')
        }
        const convCtx = session.conversationContext
        if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'team_channel') || !convCtx.chatSessionUid?.trim()) {
          return errReply('invalid_request', '当前会话未绑定私聊或团队双向通道上下文')
        }
        const payloadObj = isPlainObject(params.payload) ? params.payload : {}
        const groupToken = typeof payloadObj.group_token === 'string' ? payloadObj.group_token.trim() : ''
        if (!groupToken) {
          return errReply('invalid_request', 'open_common_group 需要非空 group_token')
        }
        const target = session.commonGroupTokens.get(groupToken)
        if (!target) {
          return errReply('not_found', '共同群聊令牌无效或已过期，请刷新列表后重试')
        }
        if (typeof this.options.resolveCommonGroupTarget !== 'function') {
          return errReply('bridge_unsupported', '当前桌面容器未注册共同群聊导航处理器')
        }
        const dismiss = params.dismiss !== false
        const rawChatUid = convCtx.chatSessionUid.trim()
        const hostChatUid = convCtx.kind === 'team_channel' && !rawChatUid.startsWith('team_conv:')
          ? `team_conv:${rawChatUid}`
          : rawChatUid
        // F1: Live re-verification against the bound conversation before navigating so
        // revoked/departed groups always follow the `removed` contract rather than trusting stale cache.
        const verifyRes = await this.options.runtimeInvoke(
          {
            installation_id: session.installationId,
            extension_id: session.extensionId,
            version: session.version,
            web_sha256: session.webSha256,
            operation_id: 'queryCommonGroups',
            input: {
              chat_session_uid: hostChatUid,
              ...(convCtx.kind === 'team_channel' && convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
              known_group_uids: [target.chatSessionUid],
            },
            request_id: `dsh_${randomBytes(12).toString('hex')}`,
          },
          input.signal,
        )
        if (!verifyRes.ok) {
          if (verifyRes.code === 'not_found' || verifyRes.code === 'forbidden' || verifyRes.code === 'permission_denied') {
            session.commonGroupTokens.delete(groupToken)
            session.commonGroupTokenByUid.delete(target.chatSessionUid)
            return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
          }
          return errReply(verifyRes.code || 'handler_error', verifyRes.message || '校验共同群聊资格失败')
        }
        const verifyObj = isPlainObject(verifyRes.result) ? verifyRes.result : {}
        const removedUidSet = new Set(
          (Array.isArray(verifyObj.removed) ? verifyObj.removed : [])
            .filter((entry): entry is string => typeof entry === 'string')
            .map((entry) => entry.trim()),
        )
        const verifyItems = Array.isArray(verifyObj.items) ? verifyObj.items : []
        const matchedRaw = verifyItems.find(
          (entry) => isPlainObject(entry) && typeof entry.chat_session_uid === 'string' && entry.chat_session_uid.trim() === target.chatSessionUid,
        )
        if (!matchedRaw || !isPlainObject(matchedRaw) || removedUidSet.has(target.chatSessionUid)) {
          session.commonGroupTokens.delete(groupToken)
          session.commonGroupTokenByUid.delete(target.chatSessionUid)
          return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
        }
        const parsedTarget = this.parseCommonGroupItem(matchedRaw, groupToken)
        if (!parsedTarget) {
          session.commonGroupTokens.delete(groupToken)
          session.commonGroupTokenByUid.delete(target.chatSessionUid)
          return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
        }
        session.commonGroupTokens.set(groupToken, parsedTarget.target)
        try {
          const resolvedSource = await this.options.resolveCommonGroupTarget(parsedTarget.target, input.signal)
          return {
            ...okReply({ accepted: true, status: 'opened', data: { status: 'opened' } }),
            openConversationSource: resolvedSource,
            dismissAfterAction: dismiss,
          }
        } catch (error) {
          const errObj = error && typeof error === 'object'
            ? (error as { code?: unknown; httpStatus?: unknown; upstreamStatus?: unknown; status?: unknown })
            : undefined
          const errCode = typeof errObj?.code === 'string' ? errObj.code : ''
          const statusCode = Number(errObj?.httpStatus ?? errObj?.upstreamStatus ?? errObj?.status ?? 0)
          if (
            errCode !== 'common-group-lookup-truncated' &&
            (statusCode === 403 || statusCode === 404 || errCode === 'common-group-not-found' || errCode === 'not-found' || errCode === 'forbidden')
          ) {
            session.commonGroupTokens.delete(groupToken)
            session.commonGroupTokenByUid.delete(target.chatSessionUid)
            return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
          }
          return errReply('handler_error', error instanceof Error ? error.message : '打开共同群聊失败')
        }
      }
      return errReply('bridge_unsupported', `当前桌面容器不支持宿主动作: ${action || method}`)
    }
    if (method === 'mp.ui.openEvidence') {
      const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
      if (kind === 'chat_session') {
        if (typeof params.conversationRef === 'string' && params.conversationRef.trim() !== '' && this.options.chatArchiveBridge?.openBoundChat) {
          try {
            const res = await this.options.chatArchiveBridge.openBoundChat(params.conversationRef.trim(), input.signal)
            return okReply(res)
          } catch (error) {
            return errReply('handler_error', error instanceof Error ? error.message : String(error))
          }
        }
        return errReply('bridge_unsupported', '当前端暂不支持该证据跳转类型')
      }
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认后再打开原文证据')
      }
      const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
      if (!kind || !uid) {
        return errReply('invalid_request', 'openEvidence 需要非空 kind 与 uid')
      }
      if (kind !== 'record') {
        return errReply('bridge_unsupported', `当前端暂不支持该证据跳转类型：${kind}`)
      }
      // Host opens record.app.detail with the user's own session in a native read-only drawer
      // (zero record content returns to the MiniApp), so record:read grants of any range may navigate,
      // while event:read and entity:read strictly enforce range === 'all'.
      const hasRecordEvidenceGrant = session.grantedPermissions.some(
        (g) =>
          g.scope === 'record:read' ||
          (g.scope === 'event:read' && g.range === 'all') ||
          (g.scope === 'entity:read' && g.range === 'all'),
      )
      if (!hasRecordEvidenceGrant) {
        return errReply('permission_denied', '未获得读取快记或实体原文权限（record:read / event:read / entity:read）')
      }
      return {
        ...okReply({ opened: true, kind: 'record', uid }),
        openEvidenceRecordUid: uid,
      }
    }
    if (method === 'mp.ui.openRelationshipDossier') {
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认')
      }
      const hasEntityReadAll = session.grantedPermissions.some((g) => g.scope === 'entity:read' && g.range === 'all')
      if (!hasEntityReadAll) {
        return errReply('permission_denied', '未获得 entity:read 权限')
      }
      const entityId = typeof params.entity_id === 'string' ? params.entity_id.trim() : ''
      if (!entityId) {
        return errReply('invalid_request', 'openRelationshipDossier 需要非空 entity_id')
      }
      return okReply({ opened: false, supported: false, reason: 'desktop_use_my_memory', entity_id: entityId })
    }
    if (method.startsWith('mp.local.')) {
      const localRes = this.handleLocalStoreMethod(session, method, params)
      return localRes.ok ? okReply(localRes.data) : errReply(localRes.code, localRes.message)
    }

    if (method.startsWith('mp.activity.')) {
      return await this.handleActivityMethod(session, id, method, params, input.visitId, input.signal)
    }

    if (method === 'mp.notification.getPermissionStatus') {
      const declared = session.permissions.some((p) => p.scope === 'notification:send')
      const granted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
      return okReply({
        status: granted ? 'granted' : 'denied',
        declared,
        system_push_enabled: true,
      })
    }

    if (method === 'mp.notification.requestPermission') {
      if (!session.grantsConfirmed) {
        return errReply('permission_denied', '请先完成小程序权限确认')
      }
      const declaredPerm = session.permissions.find((p) => p.scope === 'notification:send')
      if (!declaredPerm) {
        return errReply('permission_denied', '该小程序未在 manifest 中声明通知权限（notification:send）')
      }
      const alreadyGranted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
      if (alreadyGranted) {
        return okReply({ granted: true, status: 'granted', system_push_enabled: true })
      }
      if (session.notificationPromptDismissedInSession) {
        return okReply({ granted: false, status: 'denied', cooldown: true, system_push_enabled: true })
      }
      const rawReason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 120) : ''
      const reason = rawReason || declaredPerm.reason
      const payloadHash = sha256Hex(Buffer.from(JSON.stringify({ reason }), 'utf8'))
      const token = input.confirmationToken?.trim() ?? ''
      const pending = token ? this.pendingConfirmations.get(token) : undefined
      if (
        !pending ||
        pending.sessionId !== session.sessionId ||
        pending.method !== method ||
        pending.payloadHash !== payloadHash ||
        pending.expiresAt < Date.now()
      ) {
        this.pruneExpiredConfirmations()
        const newToken = randomBytes(16).toString('hex')
        this.pendingConfirmations.set(newToken, {
          token: newToken,
          sessionId: session.sessionId,
          method,
          payloadHash,
          expiresAt: Date.now() + CONFIRMATION_TTL_MS,
        })
        return {
          requiresConfirmation: true,
          confirmation: {
            token: newToken,
            operation: method,
            kind: 'notification_permission',
            title: `允许「${session.name}」发送通知？`,
            summary: `${reason ? `用途：${reason}。` : ''}允许后该小程序可向「通知」对话发送提醒和系统推送（默认每日上限 ${ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp} 条），你可随时在小程序权限设置中关闭。`,
            ...(reason ? { reason } : {}),
            itemCount: 1,
            isDestructive: false,
          },
        }
      }
      this.pendingConfirmations.delete(token)
      try {
        const updatedSession = await this.confirmGrants({
          sessionId: session.sessionId,
          toggle: { scope: 'notification:send', enabled: true },
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        return {
          ...okReply({ granted: true, status: 'granted', system_push_enabled: true }),
          session: updatedSession,
        }
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : '保存通知权限失败，请重试')
      }
    }

    // Enforce explicit user-confirmed grant before any privileged capability executes
    const requiredScope = METHOD_TO_REQUIRED_SCOPE[method]
    let matchedGrant: DesktopMiniAppGrantInput | undefined
    if (requiredScope) {
      matchedGrant = session.grantedPermissions.find((g) => g.scope === requiredScope)
      if (!session.grantsConfirmed || !matchedGrant) {
        return errReply('permission_denied', `用户未授予 ${requiredScope} 权限`)
      }
      if (isDesktopAllOnlyGrantScope(requiredScope) && matchedGrant.range !== 'all') {
        return errReply('permission_denied', `${requiredScope} 仅支持 range="all" 授权范围`)
      }
      if (method.startsWith('mp.data.stats.') && matchedGrant.range !== 'all') {
        return errReply('permission_denied', `${method} 需要授予 record:read 的全部（不含私密）范围（range="all"）`)
      }
      if (method === 'mp.data.calendar.buckets' && matchedGrant.range !== 'all' && matchedGrant.range !== 'topics') {
        return errReply('permission_denied', 'mp.data.calendar.buckets 需要授予 record:read 的全部或指定主题范围')
      }
      if (isDesktopTeamRangeGrantScope(requiredScope)) {
        const validTeamRange = matchedGrant.range === 'all' || (
          matchedGrant.range === 'selected_teams' &&
          Array.isArray(matchedGrant.allowed_team_ids) &&
          matchedGrant.allowed_team_ids.length > 0
        )
        if (!validTeamRange) {
          return errReply('permission_denied', `${requiredScope} 权限授权范围无效`)
        }
      }
      if (method === 'mp.data.calendar.heat' || method === 'mp.data.calendar.firstRecord') {
        if (matchedGrant.range !== 'all') {
          return errReply('permission_denied', `${method} 仅允许 record:read 的 range="all" 授权`)
        }
      }
      if (method === 'mp.data.calendar.dayRecords' || method === 'mp.data.location.query') {
        const validCalDayRange = matchedGrant.range === 'all' || (
          matchedGrant.range === 'topics' &&
          Array.isArray(matchedGrant.allowed_topic_uids) &&
          matchedGrant.allowed_topic_uids.length > 0
        )
        if (!validCalDayRange) {
          return errReply('permission_denied', `${method} 仅允许 record:read 的 range="all" 或有效 topics 授权`)
        }
      }
    }

    if (method.startsWith('mp.data.event.') || method.startsWith('mp.data.entity.')) {
      if (envelope.params !== undefined && envelope.params !== null && (typeof envelope.params !== 'object' || Array.isArray(envelope.params))) {
        return errReply('invalid_request', `${method} 参数必须为 JSON 对象`)
      }
      const validationError = validateEventBridgeParams(method, params)
      if (validationError) {
        return errReply('invalid_request', validationError)
      }
    }

    if (
      method === 'mp.data.dingtalkArchive.bindQuery' ||
      method === 'mp.data.dingtalkArchive.bindMutate' ||
      method === 'mp.data.dingtalkArchive.boundQuery' ||
      method === 'mp.data.dingtalkArchive.boundMutate'
    ) {
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.data.dingtalkArchive.* 参数必须为普通 JSON 对象')
      }
      const validationError = validateTeamAgentBridgeParams(method, params)
      if (validationError) {
        return errReply('invalid_request', validationError)
      }
      const allowedByMethod: Record<string, Set<string>> = {
        'mp.data.dingtalkArchive.bindQuery': new Set(['bind-candidates']),
        'mp.data.dingtalkArchive.bindMutate': new Set(['bind-confirm', 'bind-sync', 'bind-upgrade', 'bind-unbind', 'bind-dismiss']),
        'mp.data.dingtalkArchive.boundQuery': new Set(['status', 'list-by-session', 'list-by-speaker', 'messages', 'download']),
        'mp.data.dingtalkArchive.boundMutate': new Set(['peer-action']),
      }
      const action = (params.action as string).trim()
      if (!allowedByMethod[method]?.has(action)) {
        return errReply('permission_denied', `${method} 不允许执行动作 ${action}`)
      }
    }

    if (method.startsWith('mp.data.teamAgent.')) {
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.data.teamAgent.* 参数必须为普通 JSON 对象')
      }
      const validationError = validateTeamAgentBridgeParams(method, params)
      if (validationError) {
        return errReply('invalid_request', validationError)
      }
      if (matchedGrant?.range === 'selected_teams') {
        const action = (params.action as string).trim()
        if (action === 'invites/accept') {
          return errReply('permission_denied', '指定团队授权模式下不支持 invites/accept')
        }
        if (action !== 'teams/list') {
          const teamId = extractStrictPositiveTeamId(
            isPlainObject(params.payload) ? params.payload : undefined,
          )
          if (!teamId || !matchedGrant.allowed_team_ids?.includes(teamId)) {
            return errReply('permission_denied', '当前团队未在已授权团队范围内')
          }
        }
      }
    }

    if (method.startsWith('mp.data.teamIntake.')) {
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.data.teamIntake.* 参数必须为普通 JSON 对象')
      }
      const validationError = validateTeamAgentBridgeParams(method, params)
      if (validationError) {
        return errReply('invalid_request', validationError)
      }
      let readGrant: DesktopMiniAppGrantInput | undefined
      if (method === 'mp.data.teamIntake.mutate' || method === 'mp.data.teamIntake.manage') {
        readGrant = session.grantedPermissions.find((g) => g.scope === 'team_intake:read')
        const validReadRange = readGrant !== undefined && (
          readGrant.range === 'all' ||
          (readGrant.range === 'selected_teams' && Array.isArray(readGrant.allowed_team_ids) && readGrant.allowed_team_ids.length > 0)
        )
        if (!validReadRange) {
          return errReply('permission_denied', `${requiredScope} 需要同时授予有效的 team_intake:read 权限`)
        }
      }
      const action = (params.action as string).trim()
      const checkSelected = matchedGrant?.range === 'selected_teams' || readGrant?.range === 'selected_teams'
      if (checkSelected) {
        if (!(method === 'mp.data.teamIntake.query' && action === 'teams/list')) {
          const teamId = extractStrictPositiveTeamId(
            isPlainObject(params.payload) ? params.payload : undefined,
          )
          const allowedByPrimary = matchedGrant?.range !== 'selected_teams' || Boolean(teamId && matchedGrant.allowed_team_ids?.includes(teamId))
          const allowedByRead = readGrant?.range !== 'selected_teams' || Boolean(teamId && readGrant.allowed_team_ids?.includes(teamId))
          if (!teamId || !allowedByPrimary || !allowedByRead) {
            return errReply('permission_denied', '当前团队未在已授权团队范围内')
          }
        }
      }
    }

    if (method.startsWith('mp.data.contacts.')) {
      if (session.trustTier !== 'system' || session.systemSlug !== 'contacts') {
        return errReply('permission_denied', '仅官方系统联系人小程序可调用 mp.data.contacts.*')
      }
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.data.contacts.* 参数必须为普通 JSON 对象')
      }
      const action = typeof params.action === 'string' ? params.action.trim() : ''
      if (!action || action.length > 96) {
        return errReply('invalid_request', 'mp.data.contacts.* 需要有效的 action 字符串')
      }
      if (params.payload !== undefined && !isPlainObject(params.payload)) {
        return errReply('invalid_request', 'mp.data.contacts.* 的 payload 必须为普通 JSON 对象')
      }
    }

    if (method.startsWith('mp.data.mail.')) {
      if (session.trustTier !== 'system' || session.systemSlug !== 'mail') {
        return errReply('permission_denied', '仅官方即我邮箱系统小程序可调用 mp.data.mail.*')
      }
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.data.mail.* 参数必须为普通 JSON 对象')
      }
      const action = typeof params.action === 'string' ? params.action.trim() : ''
      if (!action || action.length > 96) {
        return errReply('invalid_request', 'mp.data.mail.* 需要有效的 action 字符串')
      }
      if (params.payload !== undefined && !isPlainObject(params.payload)) {
        return errReply('invalid_request', 'mp.data.mail.* 的 payload 必须为普通 JSON 对象')
      }
    }

    if (
      method === 'mp.data.dingtalkArchive.query' ||
      method === 'mp.data.dingtalkArchive.manage' ||
      method.startsWith('mp.data.wechatImport.')
    ) {
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', `${method} 参数必须为普通 JSON 对象`)
      }
      const action = typeof params.action === 'string' ? params.action.trim() : ''
      if (action === '') {
        return errReply('invalid_request', `${method} 必须提供非空 action`)
      }
      const actionParams = isPlainObject(params.params) ? params.params : {}
      const isDing = method.startsWith('mp.data.dingtalkArchive.')
      const hasWechat = session.grantedPermissions.some((g) => g.scope === 'wechat_import:read' || g.scope === 'wechat_import:manage')
      const hasDing = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read' || g.scope === 'dingtalk_archive:manage')
      if (hasWechat && hasDing) {
        return errReply('permission_denied', 'wechat_import:* 与 dingtalk_archive:* 权限不可混用')
      }
      if (isDing && session.privacyTier !== 'strict_isolated') {
        return errReply('permission_denied', 'dingtalk_archive:* 仅允许 privacy_tier="strict_isolated" 小程序调用')
      }
      if (method === 'mp.data.dingtalkArchive.manage' && !session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read')) {
        return errReply('permission_denied', 'dingtalk_archive:manage 需要同时授予 dingtalk_archive:read 权限')
      }
      if (method === 'mp.data.wechatImport.manage' && !session.grantedPermissions.some((g) => g.scope === 'wechat_import:read')) {
        return errReply('permission_denied', 'wechat_import:manage 需要同时授予 wechat_import:read 权限')
      }
      if (!this.options.chatArchiveBridge) {
        return errReply('bridge_unsupported', '当前桌面宿主未启用聊天记录导入桥接服务')
      }
      const opId = METHOD_TO_OPERATION_ID[method]!
      if (MINIAPP_ID_RE.test(session.extensionId)) {
        const authRes = await this.options.extensionPost<{ allowed?: boolean; code?: string }>(
          '/api/v1/extensions/runtime/authorize',
          {
            installation_id: session.installationId,
            extension_id: session.extensionId,
            version: session.version,
            web_sha256: session.webSha256,
            operation_id: opId,
            request_id: `dsh_${randomBytes(12).toString('hex')}`,
          },
          input.signal,
        )
        if (authRes?.allowed !== true) {
          return errReply(authRes?.code || 'permission_denied', '服务端授权校验未通过')
        }
      }
      const registerMediaRef = (opaqueRef: string, filename?: string): string | undefined => {
        const clean = opaqueRef.trim()
        if (clean === '') return undefined
        const existingToken = session.archiveMediaRefToToken.get(clean)
        if (existingToken) {
          return `./_media/${existingToken}`
        }
        const token = `archive_${randomBytes(16).toString('hex')}`
        if (session.archiveMediaRefs.size >= 512) {
          const oldest = session.archiveMediaRefs.keys().next().value
          if (oldest !== undefined) {
            const old = session.archiveMediaRefs.get(oldest)
            session.archiveMediaRefs.delete(oldest)
            if (old) session.archiveMediaRefToToken.delete(old.opaqueRef)
          }
        }
        session.archiveMediaRefs.set(token, { opaqueRef: clean, ...(filename ? { filename } : {}) })
        session.archiveMediaRefToToken.set(clean, token)
        return `./_media/${token}`
      }
      try {
        if (method === 'mp.data.dingtalkArchive.query') {
          return okReply(await this.options.chatArchiveBridge.queryDingtalkArchive(action, actionParams, registerMediaRef, input.signal))
        }
        if (method === 'mp.data.dingtalkArchive.manage') {
          return okReply(await this.options.chatArchiveBridge.manageDingtalkArchive(action, actionParams, input.signal))
        }
        if (method === 'mp.data.wechatImport.query') {
          return okReply(await this.options.chatArchiveBridge.queryWechatImport(action, actionParams, registerMediaRef, input.signal))
        }
        return okReply(await this.options.chatArchiveBridge.manageWechatImport(action, actionParams, input.signal))
      } catch (error) {
        return errReply('handler_error', error instanceof Error ? error.message : String(error))
      }
    }

    if (method.startsWith('mp.systemAccount.')) {
      // Fail-closed per-call security gate: ONLY cryptographically verified trust_tier="system" MiniApps
      // with an active matching user session and granted system:account.devices scope may invoke mp.systemAccount.*.
      if (session.trustTier !== 'system') {
        return errReply('permission_denied', 'mp.systemAccount.* 仅对官方签名的系统小程序开放')
      }
      if (!this.options.systemAccountBridge) {
        return errReply('bridge_unsupported', '当前桌面宿主未启用账号设备安全桥接服务')
      }
      const activeUserId = await this.options.currentUserId().catch(() => undefined)
      if (!activeUserId || (session.userId !== undefined && session.userId > 0 && activeUserId !== session.userId)) {
        return errReply('account_changed', '账号状态已变化，请关闭后重新打开')
      }
      const sysBridge = this.options.systemAccountBridge
      const toBridgeErr = (error: unknown): DesktopMiniAppBridgeCallResult => {
        if (error instanceof SystemAccountBridgeError) {
          return errReply(error.code, error.message)
        }
        const errCode = typeof (error as { code?: unknown })?.code === 'string'
          ? String((error as { code: string }).code)
          : 'handler_error'
        return errReply(errCode, error instanceof Error ? error.message : String(error))
      }

      if (method === 'mp.systemAccount.openFileTransfer') {
        return { ...okReply({ ok: true }), openFileTransfer: true }
      }
      if (method === 'mp.systemAccount.getSnapshot') {
        try {
          return okReply(await sysBridge.getSnapshot({ forceRefresh: params.force_refresh === true, expectedUserId: activeUserId }, input.signal))
        } catch (error) {
          return toBridgeErr(error)
        }
      }
      if (method === 'mp.systemAccount.setDesktopMute') {
        try {
          const desktopClientId = typeof params.desktop_client_id === 'number' ? Math.trunc(params.desktop_client_id) : 0
          return okReply(await sysBridge.setDesktopMute({ desktopClientId, enabled: params.enabled === true, expectedUserId: activeUserId }, input.signal))
        } catch (error) {
          return toBridgeErr(error)
        }
      }
      if (method === 'mp.systemAccount.listAccessAudit') {
        try {
          return okReply(
            await sysBridge.listAccessAudit(
              {
                ...(typeof params.days === 'number' ? { days: params.days } : {}),
                ...(typeof params.client_id === 'number' ? { clientId: params.client_id } : {}),
                ...(typeof params.category === 'string' ? { category: params.category } : {}),
                ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            ),
          )
        } catch (error) {
          return toBridgeErr(error)
        }
      }
      if (method === 'mp.systemAccount.listEvents') {
        try {
          return okReply(
            await sysBridge.listEvents(
              {
                ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            ),
          )
        } catch (error) {
          return toBridgeErr(error)
        }
      }
      if (method === 'mp.systemAccount.listTrusted') {
        try {
          return okReply(await sysBridge.listTrusted({ expectedUserId: activeUserId }, input.signal))
        } catch (error) {
          return toBridgeErr(error)
        }
      }

      // All mutating systemAccount methods enforce host-side authoritative target resolution
      // and unforgeable single-use native confirmation tokens bound to session, user, method & canonical params.
      const canonicalParamsHash = sha256Hex(Buffer.from(stableCanonicalJson(params), 'utf8'))
      const token = input.confirmationToken?.trim() ?? ''
      const pending = token ? this.pendingConfirmations.get(token) : undefined
      if (
        !pending ||
        pending.sessionId !== session.sessionId ||
        pending.userId !== activeUserId ||
        pending.method !== method ||
        pending.payloadHash !== canonicalParamsHash ||
        pending.expiresAt < Date.now() ||
        !pending.preparedAction
      ) {
        if (pending && (pending.sessionId !== session.sessionId || pending.userId !== activeUserId || pending.method !== method || pending.payloadHash !== canonicalParamsHash)) {
          this.pendingConfirmations.delete(token)
        }
        try {
          let prepared: SystemAccountPreparedAction
          switch (method) {
            case 'mp.systemAccount.controlDesktop':
              prepared = await sysBridge.prepareControlDesktop(
                {
                  instanceId: typeof params.instance_id === 'string' ? params.instance_id : '',
                  kind: (typeof params.kind === 'string' ? params.kind : '') as 'lock' | 'unlock' | 'logout',
                  ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            case 'mp.systemAccount.logoutDevice':
              prepared = await sysBridge.prepareLogoutDevice(
                {
                  clientId: typeof params.client_id === 'number' ? Math.trunc(params.client_id) : 0,
                  ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            case 'mp.systemAccount.logoutDevicesBatch':
              prepared = await sysBridge.prepareLogoutDevicesBatch(
                {
                  clientIds: params.client_ids,
                  ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            case 'mp.systemAccount.forgetDevice':
              prepared = await sysBridge.prepareForgetDevice(
                {
                  clientId: typeof params.client_id === 'number' ? Math.trunc(params.client_id) : 0,
                  ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            case 'mp.systemAccount.forgetDevicesBatch':
              prepared = await sysBridge.prepareForgetDevicesBatch(
                {
                  clientIds: params.client_ids,
                  ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            case 'mp.systemAccount.revokeExternalCredential':
              prepared = await sysBridge.prepareRevokeExternalCredential(
                {
                  kind: typeof params.kind === 'string' ? params.kind : '',
                  credentialId: typeof params.credential_id === 'string' ? params.credential_id : '',
                  ...(typeof params.name === 'string' ? { name: params.name } : {}),
                  expectedUserId: activeUserId,
                },
                input.signal,
              )
              break
            default:
              return errReply('method_not_found', `Unknown systemAccount method: ${method}`)
          }
          this.pruneExpiredConfirmations()
          const newToken = randomBytes(16).toString('hex')
          this.pendingConfirmations.set(newToken, {
            token: newToken,
            sessionId: session.sessionId,
            userId: activeUserId,
            method,
            payloadHash: canonicalParamsHash,
            expiresAt: Date.now() + CONFIRMATION_TTL_MS,
            preparedAction: prepared,
          })
          return {
            requiresConfirmation: true,
            confirmation: {
              token: newToken,
              operation: method,
              kind: 'high_risk',
              title: prepared.title,
              summary: prepared.summary,
              itemCount: prepared.itemCount,
              isDestructive: prepared.isDestructive,
            },
          }
        } catch (error) {
          return toBridgeErr(error)
        }
      }

      this.pendingConfirmations.delete(token)
      const prepared = pending.preparedAction
      try {
        let result: Record<string, unknown>
        switch (prepared.kind) {
          case 'controlDesktop':
            result = await sysBridge.executeControlDesktop(prepared, token, activeUserId, input.signal)
            break
          case 'logoutDevice':
            result = await sysBridge.executeLogoutDevice(prepared, token, activeUserId, input.signal)
            break
          case 'logoutDevicesBatch':
            result = await sysBridge.executeLogoutDevicesBatch(prepared, token, activeUserId, input.signal)
            break
          case 'forgetDevice':
            result = await sysBridge.executeForgetDevice(prepared, token, activeUserId, input.signal)
            break
          case 'forgetDevicesBatch':
            result = await sysBridge.executeForgetDevicesBatch(prepared, token, activeUserId, input.signal)
            break
          case 'revokeExternalCredential':
            result = await sysBridge.executeRevokeExternalCredential(prepared, token, activeUserId, input.signal)
            break
        }
        return { ...okReply(result), refreshSurfaces: true }
      } catch (error) {
        return toBridgeErr(error)
      }
    }

    if (method.startsWith('mp.teamCollection.')) {
      if (!isPlainObject(envelope.params)) {
        return errReply('invalid_request', 'mp.teamCollection.* 参数必须为普通 JSON 对象')
      }
      const teamId = extractStrictPositiveTeamId(params)
      if (!teamId) {
        return errReply('invalid_request', 'mp.teamCollection.* 需要合法正整数 team_id')
      }
      if (matchedGrant?.range === 'selected_teams' && !matchedGrant.allowed_team_ids?.includes(teamId)) {
        return errReply('permission_denied', '当前团队未在 storage:team 已授权团队范围内')
      }
      try {
        return okReply(await this.handleTeamCollectionMethod(session, method, teamId, params, input.signal))
      } catch (error) {
        const mapped = this.mapTeamCollectionError(error)
        return errReply(mapped.code, mapped.message)
      }
    }

    // Enforce unforgeable native confirmation for delete & >5 batch mutations
    const highRisk = highRiskConfirmationInfo(method, params, session.name)
    if (highRisk) {
      const payloadHash = sha256Hex(Buffer.from(JSON.stringify(params), 'utf8'))
      const token = input.confirmationToken?.trim() ?? ''
      const pending = token ? this.pendingConfirmations.get(token) : undefined
      if (
        !pending ||
        pending.sessionId !== session.sessionId ||
        pending.method !== method ||
        pending.payloadHash !== payloadHash ||
        pending.expiresAt < Date.now()
      ) {
        this.pruneExpiredConfirmations()
        const newToken = randomBytes(16).toString('hex')
        this.pendingConfirmations.set(newToken, {
          token: newToken,
          sessionId: session.sessionId,
          method,
          payloadHash,
          expiresAt: Date.now() + CONFIRMATION_TTL_MS,
        })
        return {
          requiresConfirmation: true,
          confirmation: {
            token: newToken,
            operation: method,
            ...highRisk,
          },
        }
      }
      // Single-use token consumed
      this.pendingConfirmations.delete(token)
    }

    if (method.startsWith('mp.storage.')) {
      try {
        return okReply(await this.handleStorageMethod(session, method, params, input.signal))
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
      }
    }

    if (method.startsWith('mp.collection.')) {
      try {
        return okReply(await this.handleCollectionMethod(session, method, params, input.signal))
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
      }
    }

    const unsupportedMediaMessage = DESKTOP_UNSUPPORTED_MEDIA_MESSAGES[method]
    if (unsupportedMediaMessage) {
      return errReply('bridge_unsupported', unsupportedMediaMessage, {
        platform: 'desktop-preview',
        reason: 'unsupported_on_desktop',
        requires_mobile_ios: true,
      })
    }

    const operationId = METHOD_TO_OPERATION_ID[method]
    if (operationId) {
      let boundConversationFenceActive = false
      if (method.startsWith('mp.data.chat.') && session.conversationContext) {
        const convCtx = session.conversationContext
        boundConversationFenceActive = true
        if (matchedGrant) {
          if (
            (matchedGrant.range === 'direct_only' && convCtx.kind !== 'direct') ||
            (matchedGrant.range === 'group_only' && convCtx.kind !== 'group') ||
            (matchedGrant.range === 'selected_chats' && (!convCtx.chatSessionUid || !(matchedGrant.allowed_chat_session_uids ?? []).includes(convCtx.chatSessionUid)))
          ) {
            return errReply('permission_denied', '当前对话不在已授权的 chat:read 范围内')
          }
        }
        if (
          method === 'mp.data.chat.listConversations' ||
          method === 'mp.data.chat.queryConversations' ||
          method === 'mp.data.chat.resolveConversations' ||
          method === 'mp.data.chat.listMessageSources'
        ) {
          return errReply('permission_denied', '当前对话侧边栏禁止枚举其他对话')
        }
        const rawRequestedChatUid = typeof params.chat_session_uid === 'string' ? params.chat_session_uid.trim() : ''
        if (rawRequestedChatUid !== '' && rawRequestedChatUid !== convCtx.chatSessionUid) {
          return errReply('permission_denied', '当前对话侧边栏仅允许读取已绑定会话的数据')
        }
        if (Array.isArray(params.chat_session_uids)) {
          const invalidOther = params.chat_session_uids.some(
            (u) => typeof u === 'string' && u.trim() !== '' && u.trim() !== convCtx.chatSessionUid,
          )
          if (invalidOther) {
            return errReply('permission_denied', '当前对话侧边栏仅允许读取已绑定会话的数据')
          }
        }
      }
      const baseNormalizedParams = method === 'mp.notification.schedule.upsert'
        ? this.withDefaultScheduleTimezone(params)
        : method.startsWith('mp.data.teamAgent.') || method.startsWith('mp.data.teamIntake.') || method.startsWith('mp.data.contacts.') || method.startsWith('mp.data.mail.') || method.startsWith('mp.data.dingtalkArchive.')
          ? {
              action: (params.action as string).trim(),
              ...(params.payload === undefined ? {} : { payload: params.payload }),
            }
          : method === 'mp.data.entity.home.page'
            ? { ...params, section: 'entities' }
            : method === 'mp.data.entity.delete'
              ? {
                  entity_id: (params.entity_id as string).trim(),
                  ...(params.block_future === true ? { block_future: true } : {}),
                }
              : method === 'mp.data.entity.cleanup.applyReversible'
                ? {
                    buckets: params.buckets,
                    ...(typeof params.job_id === 'string' && params.job_id.trim() !== '' ? { job_id: params.job_id.trim() } : {}),
                  }
                : method === 'mp.data.entity.cleanup.mergeDuplicates'
                  ? {
                      merge_groups: params.merge_groups,
                      confirm_irreversible_merge: true,
                      ...(typeof params.job_id === 'string' && params.job_id.trim() !== '' ? { job_id: params.job_id.trim() } : {}),
                    }
                  : params
      const normalizedParams = (() => {
        if (!boundConversationFenceActive || !session.conversationContext) {
          return baseNormalizedParams
        }
        const boundUid = session.conversationContext.chatSessionUid
        if (method === 'mp.data.chat.queryMessages' || method === 'mp.data.chat.searchMessages') {
          const next = { ...baseNormalizedParams }
          delete next.chat_session_uid
          next.chat_session_uids = [boundUid]
          return next
        }
        return { ...baseNormalizedParams, chat_session_uid: boundUid }
      })()
      if (
        method === 'mp.data.chat.stats' &&
        boundConversationFenceActive &&
        session.conversationContext &&
        this.options.loadBoundConversationStats
      ) {
        const rawTz = typeof params.timezone === 'string' && params.timezone.trim() !== ''
          ? params.timezone.trim()
          : (typeof params.time_zone === 'string' && params.time_zone.trim() !== '' ? params.time_zone.trim() : Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai')
        const rawTzOffset = typeof params.tz_offset_millis === 'number' && Number.isFinite(params.tz_offset_millis)
          ? Math.trunc(params.tz_offset_millis)
          : -(new Date().getTimezoneOffset() * 60_000)
        const hasRawStart = params.start_date !== undefined && params.start_date !== null && params.start_date !== ''
        const hasRawEnd = params.end_date !== undefined && params.end_date !== null && params.end_date !== ''
        let startDate: string | undefined
        let endDate: string | undefined
        if (hasRawStart) {
          if (typeof params.start_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(params.start_date.trim())) {
            return errReply('invalid_request', 'start_date 格式无效，须为 YYYY-MM-DD')
          }
          startDate = params.start_date.trim()
        }
        if (hasRawEnd) {
          if (typeof params.end_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(params.end_date.trim())) {
            return errReply('invalid_request', 'end_date 格式无效，须为 YYYY-MM-DD')
          }
          endDate = params.end_date.trim()
        }
        if ((startDate && !endDate) || (!startDate && endDate) || (startDate && endDate && startDate > endDate)) {
          return errReply('invalid_request', '日期范围参数无效')
        }
        try {
          const statsResult = await this.options.loadBoundConversationStats(
            {
              conversationContext: { ...session.conversationContext },
              timezone: rawTz,
              timezoneOffsetMillis: rawTzOffset,
              ...(startDate ? { startDate } : {}),
              ...(endDate ? { endDate } : {}),
            },
            input.signal,
          )
          return okReply({
            session_kind: statsResult.session_kind,
            message_count: statsResult.message_count,
            active_days: statsResult.active_days,
            mutual_active_days: statsResult.mutual_active_days,
            daily_data: statsResult.daily_data.map((d) => ({ date: d.date, count: d.count })),
          })
        } catch (err) {
          return errReply(
            'upstream_unavailable',
            err instanceof Error ? err.message : '加载对话统计失败',
          )
        }
      }
      if (!MINIAPP_ID_RE.test(session.extensionId)) {
        if (method.startsWith('mp.notification.')) {
          return this.handleLocalNotificationMethod(session, id, method, normalizedParams)
        }
        return errReply(
          'not_published_yet',
          '当前为未上架本地目录预览，请先调用 arkme_miniapp_publish 私有上架后再联调真实云端数据接口',
        )
      }
      const invokeRes = await this.options.runtimeInvoke(
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          operation_id: operationId,
          input: normalizedParams,
          request_id: `dsh_${randomBytes(12).toString('hex')}`,
        },
        input.signal,
      )
      if (invokeRes.ok) {
        if (
          method === 'mp.data.teamAgent.query' ||
          method === 'mp.data.teamIntake.query' ||
          method === 'mp.data.contacts.query' ||
          method === 'mp.data.mail.query' ||
          method === 'mp.data.entity.home.page' ||
          method === 'mp.data.entity.detail.get' ||
          method === 'mp.data.entity.records.list'
        ) {
          const proxiedResult = await this.proxyTeamAgentResponseAvatars(session, invokeRes.result, input.signal)
          return okReply(proxiedResult)
        }
        if (boundConversationFenceActive) {
          const stripBoundIds = (value: unknown): unknown => {
            if (Array.isArray(value)) return value.map(stripBoundIds)
            if (value && typeof value === 'object') {
              const out: Record<string, unknown> = {}
              for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
                if (k === 'chat_session_uid' || k === 'session_uid') continue
                out[k] = stripBoundIds(v)
              }
              return out
            }
            return value
          }
          return okReply(stripBoundIds(invokeRes.result))
        }
        return okReply(invokeRes.result)
      }
      return errReply(
        invokeRes.code,
        invokeRes.message,
        invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
      )
    }

    if (method === 'mp.room.getContext') {
      return okReply({ in_room: false, room_id: '', access_mode: '' })
    }
    if (method.startsWith('mp.room.')) {
      return errReply('bridge_unsupported', '一期多人联机房间暂仅支持在即我 iOS 客户端内使用，桌面预览模式仅支持单机与大厅预览')
    }
    if (method === 'mp.conversation.getContext') {
      const convCtx = session.conversationContext
      if (convCtx && (convCtx.kind === 'direct' || convCtx.kind === 'group' || convCtx.kind === 'quick_note' || convCtx.kind === 'team_channel')) {
        const title = convCtx.title ?? convCtx.titleHint ?? ''
        return okReply({
          mounted_in_conversation: true,
          space_id: '',
          conversation_kind: convCtx.kind,
          conversation_title: title,
          title_hint: title,
          host: 'desktop',
          presentation_state: 'sidebar',
          ...(convCtx.teamSide ? { viewer_side: convCtx.teamSide } : {}),
          ...(convCtx.readingDate && this.hasBoundConversationChatRead(session) ? { reading_date: convCtx.readingDate } : {}),
        })
      }
      return okReply({ mounted_in_conversation: false, space_id: '', conversation_kind: '', title_hint: '' })
    }
    if (method === 'mp.conversation.getMountSettings') {
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认')
      }
      if (!this.authoritativeGrantsForSession(session).some((g) => g.scope === 'conversation:mount')) {
        return errReply('permission_denied', '未授予 conversation:mount 权限')
      }
      try {
        const raw = await this.options.extensionPost<Record<string, unknown>>(
          '/api/v1/miniapps/conversation-mounts/get',
          { extension_id: session.extensionId },
          input.signal,
        )
        return okReply(raw)
      } catch (error) {
        return errReply('handler_error', error instanceof Error ? error.message : '读取对话挂载设置失败')
      }
    }
    if (method === 'mp.conversation.listCommonGroups') {
      return await this.handleConversationListCommonGroups(session, id, params, input.signal)
    }
    if (method.startsWith('mp.conversation.')) {
      return errReply('bridge_unsupported', '当前桌面容器暂不支持该对话桥接能力')
    }

    return errReply('method_not_found', `Desktop preview does not support bridge method: ${method}`)
  }

  private async handleActivityMethod(
    session: DesktopMiniAppSessionInternal,
    id: string,
    method: string,
    params: Record<string, unknown>,
    inputVisitId?: string,
    signal?: AbortSignal,
  ): Promise<DesktopMiniAppBridgeCallResult> {
    const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } },
    })
    const fail = (code: string, message: string): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta: {} } },
    })

    const ledger = this.options.activityLedger
    const targetId = session.extensionId !== '' ? session.extensionId : session.installationId
    const granted = this.hasActivityWriteGrant(session)
    const signedIn = session.userId !== undefined && session.userId > 0
    const explicitVisitId = inputVisitId?.trim() ?? ''
    const effectiveVisitId = explicitVisitId !== ''
      ? explicitVisitId
      : [...session.activeVisits.keys()].at(-1)
    const visitKey = effectiveVisitId ?? ''

    if (method === 'mp.activity.capabilities') {
      if (ledger && typeof ledger.syncPolicy === 'function' && signedIn) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            ledger.syncPolicy(signal === undefined ? {} : { signal }).catch(() => undefined),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 1_000)
              timer.unref?.()
            }),
          ])
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
      }
      const policy = ledger?.getPolicy?.()
      const policyPaused = policy?.paused === true
      const allowedByPolicy = ledger?.isRecordingAllowed
        ? ledger.isRecordingAllowed('miniapp', targetId)
        : !policyPaused
      return ok({
        supported: Boolean(ledger),
        version: 2,
        granted,
        paused: policyPaused || !allowedByPolicy,
      })
    }

    const policy = ledger?.getPolicy?.()
    const policyPaused = policy?.paused === true
    const allowedByPolicy = ledger?.isRecordingAllowed
      ? ledger.isRecordingAllowed('miniapp', targetId)
      : !policyPaused

    const denyGracefully = (reason: string, extra: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult =>
      ok({ ok: false, queued: false, granted, reason, ...extra })

    if (method === 'mp.activity.begin') {
      if (!granted) return denyGracefully('permission_denied')
      if (!ledger || typeof ledger.recordMiniAppActivitySummary !== 'function') return denyGracefully('unavailable')
      if (!signedIn) return denyGracefully('unauthenticated')
      if (policyPaused) return denyGracefully('policy_paused')
      if (!allowedByPolicy) return denyGracefully('policy_disabled')

      const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(kind)) {
        return denyGracefully('invalid_kind')
      }
      const operationKey = typeof params.operation_key === 'string' && params.operation_key.trim() !== ''
        ? params.operation_key.trim().slice(0, 128)
        : undefined
      const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
        ? params.summary.trim().slice(0, 240)
        : undefined
      const beginMetrics = extractActivityMetricsRecord(params.metrics)
      const beginMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
      const beginTags = extractActivityTags(params.tags)
      const activityId = `act_${randomBytes(12).toString('hex')}`
      const startedAtMs = Date.now()

      if (session.activeActivities.size >= 32) {
        const oldestEnded = [...session.activeActivities.entries()].find(([, a]) => a.ended)?.[0]
          ?? session.activeActivities.keys().next().value
        if (oldestEnded !== undefined) {
          const evicted = session.activeActivities.get(oldestEnded)
          session.activeActivities.delete(oldestEnded)
          if (evicted) {
            const evictedVisitKey = evicted.visitId ?? ''
            if (session.latestActivityByVisit.get(evictedVisitKey) === oldestEnded) {
              session.latestActivityByVisit.delete(evictedVisitKey)
            }
          }
        }
      }
      session.activeActivities.set(activityId, {
        activityId,
        ...(effectiveVisitId === undefined ? {} : { visitId: effectiveVisitId }),
        kind,
        ...(operationKey === undefined ? {} : { operationKey }),
        startedAtMs,
        lastSeq: 0,
        totalActions: 0,
        ended: false,
        explicitBegin: true,
        ...(summary === undefined ? {} : { summary }),
        ...(beginMetrics === undefined ? {} : { beginMetrics }),
        ...(beginMetricAgg === undefined ? {} : { beginMetricAgg }),
        ...(beginTags === undefined ? {} : { beginTags }),
      })
      session.latestActivityByVisit.set(visitKey, activityId)
      return ok({ ok: true, activity_id: activityId, queued: true, granted: true })
    }

    if (method === 'mp.activity.emit') {
      if (!granted) return denyGracefully('permission_denied')
      if (!ledger) return denyGracefully('unavailable')
      if (!signedIn) return denyGracefully('unauthenticated')
      if (policyPaused) return denyGracefully('policy_paused')
      if (!allowedByPolicy) return denyGracefully('policy_disabled')

      const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(kind)) {
        return denyGracefully('invalid_kind')
      }
      const requestedActivityId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
      const nowMs = Date.now()
      const actionKey = typeof params.action_key === 'string' && params.action_key.trim() !== ''
        ? params.action_key.trim().slice(0, 128)
        : undefined
      const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
        ? params.summary.trim().slice(0, 240)
        : undefined
      const rawDurationMs = typeof params.duration_ms === 'number' && Number.isFinite(params.duration_ms) && params.duration_ms >= 0
        ? Math.min(86_400_000, Math.round(params.duration_ms))
        : undefined
      const metrics = extractActivityMetricsRecord(params.metrics)
      const tags = extractActivityTags(params.tags)

      if (requestedActivityId === '') {
        // Standalone semantic tool action (activity_id omitted -> v2 event in user_activity_events,
        // aligned 1:1 with iOS `MiniAppBridge.handleActivityEmit` so summary & details share one real-time path).
        if (typeof ledger.recordMiniAppStandaloneEvent !== 'function') {
          return denyGracefully('unavailable')
        }
        const explicitMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
        const baseStandaloneAgg = session.manifestMetricAgg || session.manifestActionMetricAgg?.[kind]
          ? {
              ...(session.manifestMetricAgg ?? {}),
              ...(session.manifestActionMetricAgg?.[kind] ?? {}),
            }
          : undefined
        const manifestAggForMetrics = baseStandaloneAgg && metrics
          ? Object.fromEntries(
              Object.entries(baseStandaloneAgg).filter(([k]) => Object.prototype.hasOwnProperty.call(metrics, k)),
            ) as Record<string, DesktopMiniAppMetricAggMode>
          : undefined
        const mergedStandaloneAgg: Record<string, DesktopMiniAppMetricAggMode> | undefined = (
          (manifestAggForMetrics && Object.keys(manifestAggForMetrics).length > 0) || explicitMetricAgg
        )
          ? {
              ...(manifestAggForMetrics ?? {}),
              ...(explicitMetricAgg ?? {}),
            }
          : undefined
        const queued = ledger.recordMiniAppStandaloneEvent({
          extensionId: targetId,
          targetName: session.name,
          sessionId: effectiveVisitId ?? session.sessionId,
          launchSource: session.launchSource,
          kind,
          ...(actionKey === undefined ? {} : { actionKey }),
          occurredAt: nowMs,
          ...(rawDurationMs === undefined ? {} : { durationMs: rawDurationMs }),
          ...(summary === undefined ? {} : { summary }),
          ...(metrics === undefined ? {} : { metrics }),
          ...(mergedStandaloneAgg === undefined ? {} : { metricAgg: mergedStandaloneAgg }),
          ...(tags === undefined ? {} : { tags }),
          manifestVersion: session.version,
          eventSpecVersion: session.eventSpecVersion ?? 1,
          origin: 'user',
          ...(session.userId === undefined ? {} : { userId: session.userId }),
          flushImmediately: true,
        })
        if (!queued) {
          return denyGracefully('rejected')
        }
        return ok({ ok: true, queued: true, granted: true })
      }

      if (typeof ledger.recordMiniAppActivityAction !== 'function') {
        return denyGracefully('unavailable')
      }
      const activity = session.activeActivities.get(requestedActivityId)
      if (!activity || activity.ended) {
        return denyGracefully('unknown_activity')
      }

      const nextSeq = activity.lastSeq + 1
      const queued = ledger.recordMiniAppActivityAction({
        extensionId: targetId,
        targetName: session.name,
        activityId: activity.activityId,
        activityKind: activity.kind,
        seq: nextSeq,
        kind,
        ...(actionKey === undefined ? {} : { actionKey }),
        occurredAt: nowMs,
        ...(rawDurationMs === undefined ? {} : { durationMs: rawDurationMs }),
        ...(summary === undefined ? {} : { summary }),
        ...(metrics === undefined ? {} : { metrics }),
        ...(tags === undefined ? {} : { tags }),
        manifestVersion: session.version,
        eventSpecVersion: session.eventSpecVersion ?? 1,
        origin: 'user',
        ...(session.userId === undefined ? {} : { userId: session.userId }),
      })
      if (!queued) {
        return denyGracefully('rejected')
      }
      activity.lastSeq = nextSeq
      activity.totalActions += 1
      return ok({ ok: true, queued: true, seq: nextSeq, granted: true })
    }

    if (method === 'mp.activity.end') {
      const requestedActivityId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
      if (!granted) return denyGracefully('permission_denied', { activity_id: requestedActivityId })
      if (!ledger || typeof ledger.recordMiniAppActivitySummary !== 'function') {
        return denyGracefully('unavailable', { activity_id: requestedActivityId })
      }
      if (!signedIn) return denyGracefully('unauthenticated', { activity_id: requestedActivityId })
      if (policyPaused) return denyGracefully('policy_paused', { activity_id: requestedActivityId })
      if (!allowedByPolicy) return denyGracefully('policy_disabled', { activity_id: requestedActivityId })

      const activity = requestedActivityId !== '' ? session.activeActivities.get(requestedActivityId) : undefined
      if (!activity) {
        return denyGracefully('unknown_activity', { activity_id: requestedActivityId })
      }
      if (activity.ended) {
        return ok({
          ok: true,
          activity_id: activity.activityId,
          queued: false,
          total_actions: activity.totalActions,
          granted: true,
          reason: 'already_ended',
        })
      }
      activity.ended = true
      const actVisitKey = activity.visitId ?? ''
      if (session.latestActivityByVisit.get(actVisitKey) === activity.activityId) {
        session.latestActivityByVisit.delete(actVisitKey)
      }

      const nowMs = Date.now()
      const elapsedMs = Math.max(0, nowMs - activity.startedAtMs)
      const requestedDuration = typeof params.duration_ms === 'number' && Number.isFinite(params.duration_ms) && params.duration_ms >= 0
        ? Math.round(params.duration_ms)
        : undefined
      // Host-enforced timing ceiling: prevent arbitrary duration inflation beyond observed session wall time (+60s grace).
      const durationMs = requestedDuration !== undefined
        ? Math.min(requestedDuration, elapsedMs + 60_000, 86_400_000)
        : Math.min(elapsedMs, 86_400_000)
      const status = typeof params.status === 'string' && params.status.trim() !== ''
        ? params.status.trim().toLowerCase().slice(0, 32)
        : 'completed'
      const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
        ? params.summary.trim().slice(0, 240)
        : activity.summary
      const endMetrics = extractActivityMetricsRecord(params.metrics)
      const mergedMetrics: Record<string, unknown> = {
        ...(activity.beginMetrics ?? {}),
        ...(endMetrics ?? {}),
      }
      if (status !== 'completed' && !Object.prototype.hasOwnProperty.call(endMetrics ?? {}, 'status')) {
        mergedMetrics.status = status
      }
      const endMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
      const mergedMetricAgg = session.manifestMetricAgg || activity.beginMetricAgg || endMetricAgg
        ? {
            ...(session.manifestMetricAgg ?? {}),
            ...(activity.beginMetricAgg ?? {}),
            ...(endMetricAgg ?? {}),
          }
        : undefined
      const endTags = extractActivityTags(params.tags)
      const mergedTags = mergeActivityTags(activity.beginTags, endTags)

      const queued = ledger.recordMiniAppActivitySummary({
        extensionId: targetId,
        targetName: session.name,
        sessionId: activity.visitId ?? effectiveVisitId ?? session.sessionId,
        launchSource: session.launchSource,
        activityId: activity.activityId,
        ...(activity.operationKey === undefined ? {} : { operationId: activity.operationKey }),
        kind: activity.kind,
        ...(summary === undefined ? {} : { summary }),
        durationMs,
        occurredAt: nowMs,
        ...(Object.keys(mergedMetrics).length > 0 ? { metrics: mergedMetrics } : {}),
        ...(mergedMetricAgg === undefined ? {} : { metricAgg: mergedMetricAgg }),
        ...(mergedTags === undefined ? {} : { tags: mergedTags }),
        manifestVersion: session.version,
        eventSpecVersion: session.eventSpecVersion ?? 1,
        origin: 'user',
        ...(activity.totalActions > 0
          ? {
              actionStreamRef: {
                total_actions: activity.totalActions,
                max_seq: activity.lastSeq,
                status: 'complete' as const,
              },
            }
          : {}),
        ...(session.userId === undefined ? {} : { userId: session.userId }),
        flushImmediately: true,
      })
      void ledger.flushActivityActions?.(activity.activityId).catch(() => undefined)
      return ok({
        ok: queued,
        activity_id: activity.activityId,
        queued,
        total_actions: activity.totalActions,
        granted: true,
        ...(queued ? {} : { reason: 'rejected' }),
      })
    }

    return fail('method_not_found', `Unsupported activity method: ${method}`)
  }

  private finalizeOpenActivities(session: DesktopMiniAppSessionInternal, targetVisitId?: string): void {
    const ledger = this.options.activityLedger
    if (!ledger || session.activeActivities.size === 0) return
    // Security gate: if `activity:write` was revoked mid-session, discard tracked activities
    // and any unsealed local action buffers without emitting a post-revocation `abandoned` summary.
    if (!this.hasActivityWriteGrant(session)) {
      this.discardTrackedActivities(session, targetVisitId)
      return
    }
    const targetId = session.extensionId !== '' ? session.extensionId : session.installationId
    const nowMs = Date.now()
    for (const activity of session.activeActivities.values()) {
      if (activity.ended) continue
      // Scope closeSession(visitId) strictly to activities owned by that visitId so a delayed
      // close(V1) never abandons active activities in a newer visit V2.
      if (targetVisitId !== undefined && activity.visitId !== targetVisitId) continue
      activity.ended = true
      if (!activity.explicitBegin && activity.totalActions === 0) continue
      const rawBeginMetrics = activity.beginMetrics ?? {}
      const mergedMetrics: Record<string, unknown> = {}
      if (activity.totalActions > 0) {
        // Strip stale numeric initial placeholders passed at `mp.activity.begin()` time
        // (e.g. score: 0, range_switches: 0, records_opened: 0) so auto-finalized summaries
        // and daily rollups never report contradictory "0" counters alongside N real action items.
        for (const [k, v] of Object.entries(rawBeginMetrics)) {
          if (typeof v === 'number') continue
          mergedMetrics[k] = v
        }
        mergedMetrics.recorded_actions = activity.totalActions
      } else {
        Object.assign(mergedMetrics, rawBeginMetrics)
      }
      mergedMetrics.status = 'abandoned'
      const baseMetricAgg = session.manifestMetricAgg || activity.beginMetricAgg
        ? {
            ...(session.manifestMetricAgg ?? {}),
            ...(activity.beginMetricAgg ?? {}),
          }
        : undefined
      const mergedMetricAgg: Record<string, DesktopMiniAppMetricAggMode> | undefined = activity.totalActions > 0
        ? {
            ...Object.fromEntries(
              Object.entries(baseMetricAgg ?? {}).filter(([k]) => Object.prototype.hasOwnProperty.call(mergedMetrics, k)),
            ),
            recorded_actions: 'none' as const,
          }
        : baseMetricAgg
      if (typeof ledger.recordMiniAppActivitySummary === 'function' && session.userId !== undefined && session.userId > 0) {
        try {
          ledger.recordMiniAppActivitySummary({
            extensionId: targetId,
            targetName: session.name,
            sessionId: activity.visitId ?? targetVisitId ?? session.sessionId,
            launchSource: session.launchSource,
            activityId: activity.activityId,
            ...(activity.operationKey === undefined ? {} : { operationId: activity.operationKey }),
            kind: activity.kind,
            ...(activity.summary === undefined ? {} : { summary: activity.summary }),
            durationMs: Math.min(Math.max(0, nowMs - activity.startedAtMs), 86_400_000),
            occurredAt: nowMs,
            metrics: mergedMetrics,
            ...(mergedMetricAgg === undefined ? {} : { metricAgg: mergedMetricAgg }),
            ...(activity.beginTags === undefined ? {} : { tags: activity.beginTags }),
            manifestVersion: session.version,
            eventSpecVersion: session.eventSpecVersion ?? 1,
            origin: 'user',
            ...(activity.totalActions > 0
              ? {
                  actionStreamRef: {
                    total_actions: activity.totalActions,
                    max_seq: activity.lastSeq,
                    status: 'partial' as const,
                  },
                }
              : {}),
            userId: session.userId,
            flushImmediately: true,
          })
        } catch {
          // Non-blocking
        }
      }
      void ledger.flushActivityActions?.(activity.activityId).catch(() => undefined)
    }
    if (targetVisitId !== undefined) {
      session.latestActivityByVisit.delete(targetVisitId)
    } else {
      session.latestActivityByVisit.clear()
    }
  }

  private withDefaultScheduleTimezone(params: Record<string, unknown>): Record<string, unknown> {
    if (!params.schedule || typeof params.schedule !== 'object' || Array.isArray(params.schedule)) {
      return params
    }
    const schedule = params.schedule as Record<string, unknown>
    if (typeof schedule.timezone === 'string' && schedule.timezone.trim() !== '') {
      return params
    }
    return {
      ...params,
      schedule: {
        ...schedule,
        timezone: defaultDesktopTimeZone(),
      },
    }
  }

  private handleLocalNotificationMethod(
    session: DesktopMiniAppSessionInternal,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ): DesktopMiniAppBridgeCallResult {
    const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } },
    })
    const fail = (code: string, message: string): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta: {} } },
    })
    const now = Date.now()
    if (method === 'mp.notification.send') {
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      if (!title) return fail('invalid_request', '通知 title 不能为空')
      if (session.localNotifications.length >= ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp) {
        return fail('notification_daily_limit_exceeded', '今日通知配额已满')
      }
      const record: MiniAppNotificationRecord = {
        notification_uid: `mpn_local_${now}_${session.localNotifications.length + 1}`,
        extension_id: session.extensionId || 'local-preview',
        installation_id: session.installationId,
        app_name: session.name,
        source_kind: 'direct',
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        created_at: now,
        read_at: 0,
        unread: true,
      }
      session.localNotifications.unshift(record)
      return ok({
        sent: true,
        notification_uid: record.notification_uid,
        notification: record,
        daily_sent_today: session.localNotifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }
    if (method === 'mp.notification.schedule.upsert') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      const schedule = params.schedule && typeof params.schedule === 'object' ? params.schedule as MiniAppNotificationScheduleSpec : undefined
      if (!ruleKey || !title || !schedule?.kind) {
        return fail('invalid_request', 'schedule.upsert 缺少必填字段 rule_key / title / schedule')
      }
      const existing = session.localNotificationRules.get(ruleKey)
      if (!existing && session.localNotificationRules.size >= ARKME_MINIAPP_LIMITS.maxActiveNotificationRules) {
        return fail('notification_rule_limit_exceeded', '定时提醒规则数量已达上限')
      }
      const rule: MiniAppNotificationRule = {
        installation_id: session.installationId,
        extension_id: session.extensionId || 'local-preview',
        rule_key: ruleKey,
        app_name: session.name,
        enabled: params.enabled !== false,
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        schedule,
        next_fire_at: schedule.kind === 'once' && typeof schedule.fire_at === 'number'
          ? schedule.fire_at
          : now + Math.max(ARKME_MINIAPP_LIMITS.minNotificationIntervalMinutes, schedule.every_minutes ?? 60) * 60_000,
        fire_count: existing?.fire_count ?? 0,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      }
      session.localNotificationRules.set(ruleKey, rule)
      return ok({ rule })
    }
    if (method === 'mp.notification.schedule.list') {
      return ok({
        rules: [...session.localNotificationRules.values()],
        daily_sent_today: session.localNotifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }
    if (method === 'mp.notification.schedule.delete') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      if (!ruleKey) return fail('invalid_request', 'schedule.delete 需要非空 rule_key')
      return ok({ deleted: session.localNotificationRules.delete(ruleKey) })
    }
    if (method === 'mp.notification.history') {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 50) : 30
      return ok({
        items: session.localNotifications.slice(0, limit),
        next_cursor: '',
        unread_count: session.localNotifications.filter((n) => n.unread).length,
      })
    }
    return fail('method_not_found', `Unsupported notification method: ${method}`)
  }

  private pruneExpiredConfirmations(): void {
    const now = Date.now()
    for (const [k, v] of this.pendingConfirmations.entries()) {
      if (v.expiresAt < now) this.pendingConfirmations.delete(k)
    }
  }

  private registerSession(
    isolatedPort: number,
    input: Omit<
      DesktopMiniAppSessionInternal,
      'sessionId' | 'previewUrl' | 'createdAt' | 'activeVisits' | 'pendingEarlyCloses' | 'closedVisitIds' | 'activeActivities' | 'latestActivityByVisit' | 'localKV' | 'localOnlyKV' | 'localCollections' | 'localCollectionSeq' | 'localNotifications' | 'localNotificationRules' | 'notificationPromptDismissedInSession' | 'proxiedAvatars' | 'proxiedAvatarBytes' | 'proxiedAvatarHandles' | 'failedAvatarAt' | 'inFlightAvatars' | 'archiveMediaRefs' | 'archiveMediaRefToToken' | 'archiveMediaControllers' | 'lifecycleController' | 'destroyed' | 'taskFormOpenTimestamps' | 'commonGroupTokens' | 'commonGroupTokenByUid' | 'commonGroupCursors'
    >,
    options?: { excludeFromLatest?: boolean },
  ): DesktopMiniAppSessionSummary {
    const sessionId = randomBytes(16).toString('hex')
    const previewUrl = `http://127.0.0.1:${isolatedPort}/miniapp-preview/${sessionId}/${input.entry}`
    const now = Date.now()
    const session: DesktopMiniAppSessionInternal = {
      ...input,
      sessionId,
      previewUrl,
      createdAt: now,
      activeVisits: new Map(),
      pendingEarlyCloses: new Map(),
      closedVisitIds: new Set(),
      activeActivities: new Map(),
      latestActivityByVisit: new Map(),
      localKV: new Map(),
      localOnlyKV: new Map(),
      localCollections: new Map(),
      localCollectionSeq: 0,
      localNotifications: [],
      localNotificationRules: new Map(),
      notificationPromptDismissedInSession: false,
      proxiedAvatars: new Map(),
      proxiedAvatarBytes: 0,
      proxiedAvatarHandles: new Map(),
      failedAvatarAt: new Map(),
      inFlightAvatars: new Map(),
      archiveMediaRefs: new Map(),
      archiveMediaRefToToken: new Map(),
      archiveMediaControllers: new Set(),
      lifecycleController: new AbortController(),
      taskFormOpenTimestamps: [],
      commonGroupTokens: new Map(),
      commonGroupTokenByUid: new Map(),
      commonGroupCursors: new Map(),
    }
    this.sessions.set(sessionId, session)
    if (!options?.excludeFromLatest) {
      this.latestSessionId = sessionId
    }
    if (this.sessions.size > 24) {
      const oldestKey = this.sessions.keys().next().value
      if (oldestKey) {
        this.destroySession(oldestKey)
      }
    }
    return this.toSummary(session)
  }

  private toSummary(s: DesktopMiniAppSessionInternal): DesktopMiniAppSessionSummary {
    return {
      sessionId: s.sessionId,
      sourceKind: s.sourceKind,
      extensionId: s.extensionId,
      ...(s.trustTier ? { trustTier: s.trustTier } : {}),
      ...(s.systemSlug ? { systemSlug: s.systemSlug } : {}),
      name: s.name,
      description: s.description,
      version: s.version,
      entry: s.entry,
      previewUrl: s.previewUrl,
      ...(s.trustTier ? { trustTier: s.trustTier } : {}),
      ...(s.systemSlug ? { systemSlug: s.systemSlug } : {}),
      ...(s.privacyTier ? { privacyTier: s.privacyTier } : {}),
      ...(s.firstPartyOfficial ? { firstPartyOfficial: true } : {}),
      ...(s.isPublic ? { isPublic: true } : {}),
      ...(s.openPolicy ? { openPolicy: s.openPolicy } : {}),
      ...(s.openPlanMode ? { openPlanMode: s.openPlanMode } : {}),
      ...(s.singleCardSummary ? { singleCardSummary: s.singleCardSummary } : {}),
      ...(s.singleCardUsesAI ? { singleCardUsesAI: true } : {}),
      ...(s.singleCardHasHighSensitivity ? { singleCardHasHighSensitivity: true } : {}),
      ...(s.singleCardDeferredScopes ? { singleCardDeferredScopes: s.singleCardDeferredScopes } : {}),
      ...(s.singleCardBaseGrants ? { singleCardBaseGrants: s.singleCardBaseGrants } : {}),
      ...(s.singleCardPickerScopes ? { singleCardPickerScopes: s.singleCardPickerScopes } : {}),
      ...(s.display ? { display: s.display } : {}),
      storageSchemaVersion: s.storageSchemaVersion,
      grantsConfirmed: s.grantsConfirmed,
      grantRevision: this.currentGrantRevision(s.installationId),
      grantedPermissions: s.grantedPermissions,
      ...(s.previouslyDeclaredScopes !== undefined ? { previouslyDeclaredScopes: [...s.previouslyDeclaredScopes] } : {}),
      ...(s.priorDeclaredScopesUnknown ? { priorDeclaredScopesUnknown: true } : {}),
      permissions: s.permissions,
      ...(s.platformCapabilities && s.platformCapabilities.length > 0 ? { platformCapabilities: s.platformCapabilities } : {}),
      ...(s.pendingCapabilityUpgrades !== undefined ? { pendingCapabilityUpgrades: s.pendingCapabilityUpgrades } : {}),
      ...(s.staticAuditIssues && s.staticAuditIssues.length > 0 ? { staticAuditIssues: s.staticAuditIssues } : {}),
      ...(s.launchParams ? { launchParams: s.launchParams } : {}),
      ...(s.conversationContext ? {
        conversationKind: s.conversationContext.kind,
        conversationChatReadAuthorized: this.hasBoundConversationChatRead(s),
        ...(s.conversationContext.titleHint ? { conversationTitleHint: s.conversationContext.titleHint } : {}),
      } : {}),
      createdAt: s.createdAt,
    }
  }

  private sessionBaseUrl(session: DesktopMiniAppSessionInternal): string {
    return `http://127.0.0.1:${this.isolatedPort}/miniapp-preview/${session.sessionId}/`
  }

  private clearSessionAvatarCaches(session: DesktopMiniAppSessionInternal): void {
    for (const promise of session.inFlightAvatars.values()) {
      const ctrl = this.inFlightAvatarControls.get(promise)
      if (ctrl && !ctrl.settled) {
        ctrl.controller.abort(new Error('session_closed'))
      }
    }
    session.proxiedAvatars.clear()
    session.proxiedAvatarBytes = 0
    session.proxiedAvatarHandles.clear()
    session.failedAvatarAt.clear()
    session.inFlightAvatars.clear()
    for (const ctrl of session.archiveMediaControllers) {
      ctrl.abort(new Error('session_closed'))
    }
    session.archiveMediaControllers.clear()
    session.archiveMediaRefs.clear()
    session.archiveMediaRefToToken.clear()
    session.commonGroupTokens.clear()
    session.commonGroupTokenByUid.clear()
    session.commonGroupCursors.clear()
  }

  private hasCommonGroupsBridgeGrant(session: DesktopMiniAppSessionInternal): boolean {
    const grants = this.authoritativeGrantsForSession(session)
    const hasMount = grants.some((g) => g.scope === 'conversation:mount')
    const hasRead = grants.some((g) => g.scope === 'chat:common_groups.read' && g.range === 'all')
    return hasMount && hasRead
  }

  private validateManifestConversationContext(
    manifest: Record<string, unknown>,
    requested?: DesktopMiniAppConversationContext,
  ): DesktopMiniAppConversationContext | undefined {
    if (!requested) return undefined
    const conv = manifest.conversation
    const hasExplicitKinds = isPlainObject(conv) && Array.isArray(conv.supported_kinds)
    const supportedKinds = hasExplicitKinds
      ? (conv.supported_kinds as unknown[])
          .filter((k): k is string => typeof k === 'string')
          .map((k) => k.trim())
          .filter((k) => k !== '')
      : isPlainObject(conv)
        ? ['direct', 'group', 'quick_note']
        : []
    if (!supportedKinds.includes(requested.kind)) {
      const err = new Error(`该小程序未声明支持 ${requested.kind} 对话挂载上下文`) as Error & { code?: string; httpStatus?: number }
      err.code = 'miniapp-conversation-kind-unsupported'
      err.httpStatus = 400
      throw err
    }
    return requested
  }

  private parseCommonGroupItem(
    rawItem: Record<string, unknown>,
    token: string,
  ): { target: DesktopMiniAppCommonGroupTarget; safeItem: Record<string, unknown> } | undefined {
    const uid = typeof rawItem.chat_session_uid === 'string' ? rawItem.chat_session_uid.trim() : ''
    if (!uid) return undefined
    const title = typeof rawItem.title === 'string' ? rawItem.title.trim() : ''
    const memberCount = typeof rawItem.member_count === 'number' && Number.isFinite(rawItem.member_count)
      ? Math.max(0, Math.trunc(rawItem.member_count))
      : 0
    const hasPersonalMembership = rawItem.has_personal_membership === true
    const accessMode: 'personal' | 'team_delegated' = rawItem.access_mode === 'team_delegated' ? 'team_delegated' : 'personal'
    let teamDelegation: DesktopMiniAppCommonGroupTarget['teamDelegation']
    let viaTeamName = ''
    if (isPlainObject(rawItem.team_delegation)) {
      const td = rawItem.team_delegation
      const teamId = typeof td.team_id === 'string' ? td.team_id.trim() : ''
      const membershipUid = typeof td.membership_uid === 'string' ? td.membership_uid.trim() : ''
      const rev = typeof td.group_membership_revision === 'number' && Number.isFinite(td.group_membership_revision)
        ? Math.trunc(td.group_membership_revision)
        : 0
      const teamName = typeof td.team_name === 'string' ? td.team_name.trim() : ''
      const teamJotmoId = typeof td.team_jotmo_id === 'string' ? td.team_jotmo_id.trim() : ''
      if (teamId) {
        teamDelegation = {
          team_id: teamId,
          ...(teamJotmoId ? { team_jotmo_id: teamJotmoId } : {}),
          ...(teamName ? { team_name: teamName } : {}),
          membership_uid: membershipUid,
          group_membership_revision: rev,
        }
        if (accessMode === 'team_delegated' && teamName) {
          viaTeamName = teamName
        }
      }
    }
    const target: DesktopMiniAppCommonGroupTarget = {
      groupToken: token,
      chatSessionUid: uid,
      title: title || '群聊',
      accessMode,
      hasPersonalMembership,
      ...(teamDelegation ? { teamDelegation } : {}),
    }
    const safeItem: Record<string, unknown> = {
      group_token: token,
      title: title || '群聊',
      member_count: memberCount,
      access_mode: accessMode,
      has_personal_membership: hasPersonalMembership,
      ...(viaTeamName ? { via_team_name: viaTeamName } : {}),
    }
    return { target, safeItem }
  }

  private async handleConversationListCommonGroups(
    session: DesktopMiniAppSessionInternal,
    id: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<DesktopMiniAppBridgeCallResult> {
    const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method: 'mp.conversation.listCommonGroups', result: { ok: true, data, error: null, meta: {} } },
    })
    const fail = (code: string, message: string, meta: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method: 'mp.conversation.listCommonGroups', result: { ok: false, data: null, error: { code, message }, meta } },
    })
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return fail('permission_denied', '请先完成小程序权限确认后再查看共同群聊')
    }
    if (!this.hasCommonGroupsBridgeGrant(session)) {
      return fail('permission_denied', '未授予查看共同群聊所需权限（conversation:mount + chat:common_groups.read）')
    }
    const convCtx = session.conversationContext
    if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'team_channel')) {
      return fail('invalid_request', '共同群聊仅支持在私聊与双向团队通道中使用')
    }
    const rawChatUid = (convCtx.chatSessionUid ?? '').trim()
    if (!rawChatUid) {
      return fail('invalid_request', '当前对话上下文缺少有效会话绑定')
    }
    const hostChatUid = convCtx.kind === 'team_channel' && !rawChatUid.startsWith('team_conv:')
      ? `team_conv:${rawChatUid}`
      : rawChatUid

    const rawAfterToken = typeof params.after === 'string' ? params.after.trim() : ''
    const rawKnownTokens = Array.isArray(params.known_group_tokens) ? params.known_group_tokens : undefined
    if (rawAfterToken !== '' && rawKnownTokens && rawKnownTokens.length > 0) {
      return fail('invalid_request', 'after 与 known_group_tokens 不能同时传入')
    }
    let resolvedAfter = ''
    if (rawAfterToken !== '') {
      const mapped = session.commonGroupCursors.get(rawAfterToken)
      if (!mapped) {
        return fail('invalid_request', '分页游标无效或已过期，请重新加载')
      }
      resolvedAfter = mapped
    }

    let knownGroupUids: string[] | undefined
    const unknownRemovedTokens: string[] = []
    if (rawKnownTokens !== undefined && rawKnownTokens.length > 0) {
      if (rawKnownTokens.length > 20) {
        return fail('invalid_request', 'known_group_tokens 最多支持 20 项')
      }
      knownGroupUids = []
      for (const entry of rawKnownTokens) {
        if (typeof entry !== 'string' || entry.trim() === '') {
          return fail('invalid_request', 'known_group_tokens 包含无效令牌')
        }
        const tok = entry.trim()
        const target = session.commonGroupTokens.get(tok)
        if (!target) {
          unknownRemovedTokens.push(tok)
        } else {
          knownGroupUids.push(target.chatSessionUid)
        }
      }
      if (knownGroupUids.length === 0) {
        return ok({
          conversation_kind: convCtx.kind,
          ...(convCtx.teamSide ? { viewer_side: convCtx.teamSide } : {}),
          items: [],
          removed: unknownRemovedTokens,
          has_more: false,
        })
      }
    }

    const runtimeInput: Record<string, unknown> = {
      chat_session_uid: hostChatUid,
      ...(convCtx.kind === 'team_channel' && convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
      ...(resolvedAfter !== '' ? { after: resolvedAfter } : {}),
      ...(knownGroupUids && knownGroupUids.length > 0 ? { known_group_uids: knownGroupUids } : {}),
    }
    const invokeRes = await this.options.runtimeInvoke(
      {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        version: session.version,
        web_sha256: session.webSha256,
        operation_id: 'queryCommonGroups',
        input: runtimeInput,
        request_id: `dsh_${randomBytes(12).toString('hex')}`,
      },
      signal,
    )
    if (!invokeRes.ok) {
      return fail(
        invokeRes.code,
        invokeRes.message,
        invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
      )
    }

    const resultObj = isPlainObject(invokeRes.result) ? invokeRes.result : {}
    const rawItems = Array.isArray(resultObj.items) ? resultObj.items : []
    const safeItems: Array<Record<string, unknown>> = []
    for (const rawItem of rawItems) {
      if (!isPlainObject(rawItem)) continue
      const uid = typeof rawItem.chat_session_uid === 'string' ? rawItem.chat_session_uid.trim() : ''
      if (!uid) continue
      let token = session.commonGroupTokenByUid.get(uid)
      if (!token) {
        token = `cg_${randomBytes(12).toString('hex')}`
        session.commonGroupTokenByUid.set(uid, token)
      }
      const parsed = this.parseCommonGroupItem(rawItem, token)
      if (!parsed) continue
      session.commonGroupTokens.set(token, parsed.target)
      safeItems.push(parsed.safeItem)
    }

    const removedTokens: string[] = [...unknownRemovedTokens]
    if (Array.isArray(resultObj.removed)) {
      for (const rawUid of resultObj.removed) {
        if (typeof rawUid !== 'string') continue
        const tok = session.commonGroupTokenByUid.get(rawUid.trim())
        if (tok) {
          removedTokens.push(tok)
          session.commonGroupTokens.delete(tok)
          session.commonGroupTokenByUid.delete(rawUid.trim())
        }
      }
    }

    const hasMore = resultObj.has_more === true
    let nextAfterToken: string | undefined
    const rawNextAfter = typeof resultObj.next_after === 'string' ? resultObj.next_after.trim() : ''
    if (hasMore && rawNextAfter !== '') {
      nextAfterToken = `cur_${randomBytes(8).toString('hex')}`
      session.commonGroupCursors.set(nextAfterToken, rawNextAfter)
      while (session.commonGroupCursors.size > 64) {
        const oldestKey = session.commonGroupCursors.keys().next().value
        if (oldestKey === undefined) break
        session.commonGroupCursors.delete(oldestKey)
      }
    }

    return ok({
      conversation_kind: typeof resultObj.conversation_kind === 'string' && resultObj.conversation_kind ? resultObj.conversation_kind : convCtx.kind,
      ...(typeof resultObj.viewer_side === 'string' && resultObj.viewer_side ? { viewer_side: resultObj.viewer_side } : {}),
      items: safeItems,
      removed: removedTokens,
      has_more: hasMore,
      ...(nextAfterToken ? { next_after: nextAfterToken } : {}),
    })
  }

  /** Immediately aborts in-flight archive media/imports and clears ALL active sessions on account switch/logout. */
  purgeSessionsForAccountSwitch(): void {
    this.accountEpoch += 1
    this.options.chatArchiveBridge?.abortAllImportJobsForAccountSwitch?.()
    this.pendingConfirmations.clear()
    this.lastSurfaceRefreshAtBySession.clear()
    this.localTeamCollections.clear()
    this.latestSessionId = undefined
    for (const sid of [...this.sessions.keys()]) {
      this.destroySession(sid)
    }
  }

  private recordFailedAvatar(session: DesktopMiniAppSessionInternal, rawUrl: string, now: number): void {
    for (const [url, ts] of session.failedAvatarAt.entries()) {
      if (now - ts >= AVATAR_FAILURE_COOLDOWN_MS) {
        session.failedAvatarAt.delete(url)
      }
    }
    if (session.failedAvatarAt.has(rawUrl)) {
      session.failedAvatarAt.delete(rawUrl)
    } else if (session.failedAvatarAt.size >= AVATAR_FAILED_CACHE_MAX_ENTRIES) {
      const oldest = session.failedAvatarAt.keys().next().value
      if (oldest !== undefined) session.failedAvatarAt.delete(oldest)
    }
    session.failedAvatarAt.set(rawUrl, now)
  }

  private registerProxiedAvatar(
    session: DesktopMiniAppSessionInternal,
    token: string,
    rawUrl: string,
    sessionBase: string,
    payload: { data: Buffer; mimeType: string },
  ): string {
    const assetKey = `avatar_${token}`
    const handleUrl = `${sessionBase}_media/${assetKey}`
    const cacheKey = `${token}|${rawUrl}`
    const newSize = payload.data.length

    const existing = session.proxiedAvatars.get(assetKey)
    if (existing !== undefined) {
      session.proxiedAvatars.delete(assetKey)
      session.proxiedAvatarBytes = Math.max(0, session.proxiedAvatarBytes - existing.data.length)
    }

    while (
      session.proxiedAvatars.size > 0 &&
      (session.proxiedAvatars.size >= AVATAR_PROXY_MAX_ENTRIES ||
        session.proxiedAvatarBytes + newSize > AVATAR_PROXY_MAX_TOTAL_BYTES)
    ) {
      const evictedKey = session.proxiedAvatars.keys().next().value
      if (evictedKey === undefined) break
      const evictedEntry = session.proxiedAvatars.get(evictedKey)
      session.proxiedAvatars.delete(evictedKey)
      if (evictedEntry !== undefined) {
        session.proxiedAvatarBytes = Math.max(0, session.proxiedAvatarBytes - evictedEntry.data.length)
      }
      const evictedSuffix = `/_media/${evictedKey}`
      for (const [hKey, hVal] of session.proxiedAvatarHandles.entries()) {
        if (hVal.endsWith(evictedSuffix)) {
          session.proxiedAvatarHandles.delete(hKey)
        }
      }
    }

    session.proxiedAvatars.set(assetKey, payload)
    session.proxiedAvatarBytes += newSize

    for (const [hKey, hVal] of session.proxiedAvatarHandles.entries()) {
      if (hVal === handleUrl && hKey !== cacheKey) {
        session.proxiedAvatarHandles.delete(hKey)
      }
    }
    session.proxiedAvatarHandles.set(cacheKey, handleUrl)
    session.failedAvatarAt.delete(rawUrl)
    return handleUrl
  }

  private async defaultFetchAvatar(
    rawUrl: string,
    signal?: AbortSignal,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const parsedInitial = parseSafeRemoteAvatarUrl(rawUrl)
    if (!parsedInitial) return null

    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort(new Error('avatar_fetch_timeout'))
    }, AVATAR_FETCH_TIMEOUT_MS)
    timer.unref?.()

    const onExternalAbort = (): void => {
      controller.abort(signal?.reason)
    }
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        return null
      }
      signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    const useCustomFetch = this.options.fetchImpl !== undefined && this.options.fetchImpl !== globalThis.fetch

    try {
      let currentUrl = parsedInitial
      for (let hop = 0; hop <= AVATAR_MAX_REDIRECTS; hop += 1) {
        // Always validate DNS resolution unconditionally on initial URL and every redirect hop.
        // Only enable HTTPS Fake-IP TUN allowance on the pinned TLS-verified default transport.
        const validatedAddresses = await resolveAndValidateAvatarHost(
          currentUrl.hostname,
          controller.signal,
          this.options.avatarDnsLookup,
          useCustomFetch ? undefined : { protocol: currentUrl.protocol },
        )
        if (!validatedAddresses || validatedAddresses.length === 0 || controller.signal.aborted) {
          return null
        }

        if (useCustomFetch) {
          const response = await this.fetchImpl(currentUrl.href, {
            method: 'GET',
            redirect: 'manual',
            headers: {
              Accept: 'image/png, image/jpeg, image/webp, image/gif',
            },
            signal: controller.signal,
          })

          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel().catch(() => {})
            if (hop >= AVATAR_MAX_REDIRECTS) return null
            const location = response.headers.get('location')?.trim() ?? ''
            if (location === '') return null
            let nextUrl: URL
            try {
              nextUrl = new URL(location, currentUrl)
            } catch {
              return null
            }
            const safeNext = parseSafeRemoteAvatarUrl(nextUrl.href)
            if (!safeNext) return null
            currentUrl = safeNext
            continue
          }

          if (response.status < 200 || response.status >= 300) {
            await response.body?.cancel().catch(() => {})
            return null
          }

          const contentType = response.headers.get('content-type') ?? ''
          if (!isAllowedAvatarDeclaredContentType(contentType)) {
            await response.body?.cancel().catch(() => {})
            return null
          }

          const rawContentLength = response.headers.get('content-length')?.trim() ?? ''
          if (rawContentLength !== '') {
            const parsedLen = Number(rawContentLength)
            if (Number.isFinite(parsedLen) && parsedLen > AVATAR_MAX_BYTES) {
              await response.body?.cancel().catch(() => {})
              return null
            }
          }

          const data = await readBoundedResponseBody(response, AVATAR_MAX_BYTES)
          if (!data || data.length === 0) return null
          return normalizeValidatedAvatarPayload({ data, mimeType: contentType })
        }

        // Production default transport pins the socket to the already-validated DNS records to eliminate DNS rebinding TOCTOU.
        const pinnedRes = await fetchAvatarWithPinnedTransport(
          currentUrl,
          validatedAddresses,
          controller.signal,
          this.options.avatarPinnedTransport,
        )
        if (!pinnedRes) return null
        if (pinnedRes.status >= 300 && pinnedRes.status < 400) {
          if (hop >= AVATAR_MAX_REDIRECTS || pinnedRes.location === '') return null
          let nextUrl: URL
          try {
            nextUrl = new URL(pinnedRes.location, currentUrl)
          } catch {
            return null
          }
          const safeNext = parseSafeRemoteAvatarUrl(nextUrl.href)
          if (!safeNext) return null
          currentUrl = safeNext
          continue
        }
        if (!pinnedRes.body || pinnedRes.body.length === 0) return null
        return normalizeValidatedAvatarPayload({ data: pinnedRes.body, mimeType: pinnedRes.contentType })
      }
      return null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onExternalAbort)
    }
  }

  private async fetchSingleAvatar(
    rawUrl: string,
    signal?: AbortSignal,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    if (this.options.fetchAvatar) {
      return await this.options.fetchAvatar(rawUrl, signal)
    }
    return await this.defaultFetchAvatar(rawUrl, signal)
  }

  private async fetchAvatarDeduplicated(
    session: DesktopMiniAppSessionInternal,
    rawUrl: string,
    batchSignal: AbortSignal,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    if (batchSignal.aborted) return null

    const dedupKey = stableAvatarCacheIdentity(rawUrl)
    let shared = session.inFlightAvatars.get(dedupKey)
    let state = shared ? this.inFlightAvatarControls.get(shared) : undefined
    if (!shared || !state) {
      const fetchController = new AbortController()
      const newState = { controller: fetchController, waiters: 0, settled: false }
      const promise = Promise.resolve()
        .then(() => this.fetchSingleAvatar(rawUrl, fetchController.signal))
        .then((res) => normalizeValidatedAvatarPayload(res), () => null)
        .finally(() => {
          newState.settled = true
          if (session.inFlightAvatars.get(dedupKey) === promise) {
            session.inFlightAvatars.delete(dedupKey)
          }
        })
      this.inFlightAvatarControls.set(promise, newState)
      session.inFlightAvatars.set(dedupKey, promise)
      shared = promise
      state = newState
    }

    state.waiters += 1
    let onBatchAbort: (() => void) | undefined
    const batchAbortPromise = new Promise<null>((resolve) => {
      if (batchSignal.aborted) {
        resolve(null)
        return
      }
      onBatchAbort = () => resolve(null)
      batchSignal.addEventListener('abort', onBatchAbort, { once: true })
    })

    try {
      return await Promise.race([shared, batchAbortPromise])
    } finally {
      if (onBatchAbort) batchSignal.removeEventListener('abort', onBatchAbort)
      state.waiters = Math.max(0, state.waiters - 1)
      if (state.waiters === 0 && !state.settled && batchSignal.aborted) {
        state.controller.abort(batchSignal.reason)
        if (session.inFlightAvatars.get(dedupKey) === shared) {
          session.inFlightAvatars.delete(dedupKey)
        }
      }
    }
  }

  private async proxyTeamAgentResponseAvatars(
    session: DesktopMiniAppSessionInternal,
    result: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (result === null || typeof result !== 'object') return result

    const canServeProxied = this.isolatedPort > 0
    const sessionBase = canServeProxied ? this.sessionBaseUrl(session) : ''

    interface AvatarCandidate {
      cacheKey: string
      stableUrl: string
      token: string
      rawUrl: string
    }

    const candidates = new Map<string, AvatarCandidate>()
    let foundAnyAvatarField = false

    // Iterative explicit-stack collection avoids stack overflow and never stops early at an arbitrary depth.
    {
      const walkSeen = new WeakSet<object>()
      const stack: unknown[] = [result]
      while (stack.length > 0) {
        const node = stack.pop()
        if (node === null || typeof node !== 'object') continue
        if (walkSeen.has(node)) continue
        walkSeen.add(node)
        if (Array.isArray(node)) {
          for (let i = node.length - 1; i >= 0; i -= 1) {
            const item = node[i]
            if (item !== null && typeof item === 'object') stack.push(item)
          }
          continue
        }
        if (!isTraversableJsonObject(node)) continue
        for (const avatarKey of ['avatar_url', 'linked_avatar', 'avatar', 'sender_avatar_url'] as const) {
          const rawAvatar = node[avatarKey]
          if (typeof rawAvatar === 'string') {
            foundAnyAvatarField = true
            const trimmed = rawAvatar.trim()
            if (
              trimmed !== '' &&
              !trimmed.startsWith('phone_avatar://') &&
              !(sessionBase !== '' && trimmed.startsWith(sessionBase)) &&
              !SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)
            ) {
              const stableUrl = stableAvatarCacheIdentity(trimmed)
              const token = computeTeamAgentAvatarToken(node, trimmed)
              const cacheKey = `${token}|${stableUrl}`
              if (!candidates.has(cacheKey)) {
                candidates.set(cacheKey, { cacheKey, stableUrl, token, rawUrl: trimmed })
              }
            }
          }
        }
        const values = Object.values(node)
        for (let i = values.length - 1; i >= 0; i -= 1) {
          const val = values[i]
          if (val !== null && typeof val === 'object') stack.push(val)
        }
      }
    }

    if (!foundAnyAvatarField) return result

    const resolvedHandles = new Map<string, string>()

    const resolveRewrittenAvatarUrl = (record: Record<string, unknown>, rawVal: string): string => {
      const trimmed = rawVal.trim()
      if (trimmed === '') return ''
      if (sessionBase !== '' && trimmed.startsWith(sessionBase)) {
        const rel = trimmed.slice(sessionBase.length)
        const match = PROXIED_AVATAR_PATH_RE.exec(rel)
        if (match && !session.proxiedAvatars.has(match[1]!)) return ''
        return trimmed
      }
      if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return trimmed
      const token = computeTeamAgentAvatarToken(record, trimmed)
      const cacheKey = `${token}|${stableAvatarCacheIdentity(trimmed)}`
      const handle = resolvedHandles.get(cacheKey)
      if (!handle) return ''
      const assetKey = `avatar_${token}`
      if (session.proxiedAvatarHandles.get(cacheKey) !== handle || !session.proxiedAvatars.has(assetKey)) {
        return ''
      }
      return handle
    }

    // Iterative explicit-stack rewrite preserves DAG-shared references, handles Object.create(null), and never leaks deep avatar_url strings.
    const rewriteTree = (root: unknown): unknown => {
      if (root === null || typeof root !== 'object') return root
      const memo = new WeakMap<object, unknown>()
      const makeShell = (obj: object): unknown => {
        if (memo.has(obj)) return memo.get(obj)
        if (Array.isArray(obj)) {
          const out: unknown[] = new Array(obj.length)
          memo.set(obj, out)
          return out
        }
        if (isTraversableJsonObject(obj)) {
          const out: Record<string, unknown> = Object.getPrototypeOf(obj) === null ? Object.create(null) : {}
          memo.set(obj, out)
          return out
        }
        return obj
      }

      const rootOut = makeShell(root)
      if (rootOut === root) return root
      const visited = new WeakSet<object>()
      const stack: Array<{ src: object; dst: unknown }> = [{ src: root, dst: rootOut }]
      while (stack.length > 0) {
        const frame = stack.pop()!
        if (visited.has(frame.src)) continue
        visited.add(frame.src)
        if (Array.isArray(frame.src)) {
          const dstArr = frame.dst as unknown[]
          for (let i = 0; i < frame.src.length; i += 1) {
            const item = frame.src[i]
            if (item !== null && typeof item === 'object') {
              const childOut = makeShell(item)
              dstArr[i] = childOut
              if (childOut !== item && !visited.has(item)) {
                stack.push({ src: item, dst: childOut })
              }
            } else {
              dstArr[i] = item
            }
          }
        } else {
          const srcRec = frame.src as Record<string, unknown>
          const dstRec = frame.dst as Record<string, unknown>
          for (const [k, v] of Object.entries(srcRec)) {
            if ((k === 'avatar_url' || k === 'linked_avatar' || k === 'avatar' || k === 'sender_avatar_url') && typeof v === 'string') {
              dstRec[k] = v.trim().startsWith('phone_avatar://') ? '' : resolveRewrittenAvatarUrl(srcRec, v)
            } else if (v !== null && typeof v === 'object') {
              const childOut = makeShell(v)
              dstRec[k] = childOut
              if (childOut !== v && !visited.has(v)) {
                stack.push({ src: v, dst: childOut })
              }
            } else {
              dstRec[k] = v
            }
          }
        }
      }
      return rootOut
    }

    if (canServeProxied && candidates.size > 0) {
      const now = Date.now()
      const uncachedByUrl = new Map<string, AvatarCandidate[]>()

      for (const candidate of candidates.values()) {
        const assetKey = `avatar_${candidate.token}`
        const expectedHandle = `${sessionBase}_media/${assetKey}`
        const cachedHandle = session.proxiedAvatarHandles.get(candidate.cacheKey)
        const cachedBlob = session.proxiedAvatars.get(assetKey)
        if (cachedHandle === expectedHandle && cachedBlob !== undefined) {
          // Refresh LRU recency on hit
          session.proxiedAvatars.delete(assetKey)
          session.proxiedAvatars.set(assetKey, cachedBlob)
          resolvedHandles.set(candidate.cacheKey, cachedHandle)
          continue
        }
        if (cachedHandle !== undefined) {
          session.proxiedAvatarHandles.delete(candidate.cacheKey)
        }

        const failedAt = session.failedAvatarAt.get(candidate.stableUrl)
        if (failedAt !== undefined) {
          if (now - failedAt < AVATAR_FAILURE_COOLDOWN_MS) {
            continue
          }
          session.failedAvatarAt.delete(candidate.stableUrl)
        }

        if (!parseSafeRemoteAvatarUrl(candidate.rawUrl)) {
          this.recordFailedAvatar(session, candidate.stableUrl, now)
          continue
        }

        const existingGroup = uncachedByUrl.get(candidate.stableUrl)
        if (existingGroup) {
          existingGroup.push(candidate)
        } else {
          uncachedByUrl.set(candidate.stableUrl, [candidate])
        }
      }

      const fetchGroups = [...uncachedByUrl.entries()]
      if (fetchGroups.length > 0 && !signal?.aborted) {
        const batchController = new AbortController()
        let batchTimedOut = false
        let resolveBudget: (() => void) | undefined
        const budgetDonePromise = new Promise<void>((resolve) => {
          resolveBudget = resolve
        })
        const batchTimer = setTimeout(() => {
          batchTimedOut = true
          batchController.abort(new Error('avatar_batch_budget_exceeded'))
          resolveBudget?.()
        }, AVATAR_BATCH_BUDGET_MS)
        batchTimer.unref?.()

        const onParentAbort = (): void => {
          batchController.abort(signal?.reason)
          resolveBudget?.()
        }
        if (signal) {
          signal.addEventListener('abort', onParentAbort, { once: true })
        }

        const startedUrls = new Set<string>()
        const succeededUrls = new Set<string>()
        let nextIdx = 0
        let batchFinished = false

        const runWorker = async (): Promise<void> => {
          while (!batchFinished && !batchController.signal.aborted) {
            const idx = nextIdx
            nextIdx += 1
            if (idx >= fetchGroups.length) return
            const [stableUrl, group] = fetchGroups[idx]!
            const fetchUrl = group[0]!.rawUrl
            startedUrls.add(stableUrl)
            const validated = await this.fetchAvatarDeduplicated(session, fetchUrl, batchController.signal)
            if (batchFinished) return
            if (validated) {
              succeededUrls.add(stableUrl)
              for (const item of group) {
                const handleUrl = this.registerProxiedAvatar(session, item.token, item.stableUrl, sessionBase, validated)
                resolvedHandles.set(item.cacheKey, handleUrl)
              }
            } else if (!signal?.aborted) {
              this.recordFailedAvatar(session, stableUrl, Date.now())
            }
          }
        }

        const workerCount = Math.min(AVATAR_FETCH_CONCURRENCY, fetchGroups.length)
        const workersPromise = Promise.all(Array.from({ length: workerCount }, () => runWorker()))
        workersPromise.catch(() => {})

        try {
          await Promise.race([workersPromise, budgetDonePromise])
        } finally {
          batchFinished = true
          clearTimeout(batchTimer)
          if (signal) signal.removeEventListener('abort', onParentAbort)
        }

        if (batchTimedOut && !signal?.aborted) {
          const failTs = Date.now()
          for (const rawUrl of startedUrls) {
            if (!succeededUrls.has(rawUrl)) {
              this.recordFailedAvatar(session, rawUrl, failTs)
            }
          }
        }
      }
    }

    return rewriteTree(result)
  }

  /**
   * Serves read-only MiniApp static assets on an isolated loopback port (`127.0.0.1:<isolatedPort>`),
   * completely separate from the DSH host origin (`webPort`). Rejects direct top-level browser opening.
   */
  private async handleIsolatedAssetRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Loopback access required')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end('Method Not Allowed')
      return
    }
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const prefix = '/miniapp-preview'
    if (!parsedUrl.pathname.startsWith(`${prefix}/`)) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    const rest = parsedUrl.pathname.slice(prefix.length + 1)
    const slashIdx = rest.indexOf('/')
    const sessionId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
    const relAsset = slashIdx >= 0 ? rest.slice(slashIdx + 1) : ''

    if (!SESSION_ID_RE.test(sessionId)) {
      res.writeHead(404)
      res.end('Session not found')
      return
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      res.writeHead(404)
      res.end('Session expired')
      return
    }

    if (relAsset === '__arkme_native_ui__.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : ARKME_UI_SCRIPT)
      return
    }
    if (relAsset === '__arkme_desktop_mp_bridge__.js') {
      const convCtx = session.conversationContext
      const bootstrap = convCtx
        ? {
            host: 'desktop',
            presentation_state: 'sidebar',
            conversation_kind: convCtx.kind,
            conversation_title: convCtx.title ?? convCtx.titleHint ?? '',
            ...(convCtx.readingDate && this.hasBoundConversationChatRead(session) ? { reading_date: convCtx.readingDate } : {}),
          }
        : undefined
      const js = buildDesktopBridgeScript(sessionId, session.launchParams, session.display, {
        isSystemApp: session.trustTier === 'system',
        ...(bootstrap ? { bootstrap } : {}),
      })
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : js)
      return
    }
    const proxiedAvatarMatch = PROXIED_AVATAR_PATH_RE.exec(relAsset)
    if (proxiedAvatarMatch) {
      const avatarKey = proxiedAvatarMatch[1]!
      const entry = session.proxiedAvatars.get(avatarKey)
      if (!entry) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : 'Not Found')
        return
      }
      // Refresh LRU recency on hit
      session.proxiedAvatars.delete(avatarKey)
      session.proxiedAvatars.set(avatarKey, entry)
      res.writeHead(200, {
        'Content-Type': entry.mimeType,
        'Content-Length': String(entry.data.length),
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(req.method === 'HEAD' ? undefined : entry.data)
      return
    }
    const proxiedArchiveMatch = PROXIED_ARCHIVE_MEDIA_PATH_RE.exec(relAsset)
    if (proxiedArchiveMatch) {
      const archiveKey = proxiedArchiveMatch[1]!
      const mediaEntry = session.archiveMediaRefs.get(archiveKey)
      const liveUserId = await this.options.currentUserId().catch(() => undefined)
      if (
        !mediaEntry ||
        !this.options.chatArchiveBridge ||
        (session.userId !== undefined && liveUserId !== session.userId)
      ) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : 'Not Found')
        return
      }
      const ctrl = new AbortController()
      session.archiveMediaControllers.add(ctrl)
      try {
        const payload = await this.options.chatArchiveBridge.readArchiveMedia(mediaEntry.opaqueRef, ctrl.signal)
        if (!payload || payload.data.length === 0) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
          res.end(req.method === 'HEAD' ? undefined : 'Not Found')
          return
        }
        res.writeHead(200, {
          'Content-Type': payload.mimeType,
          'Content-Length': String(payload.data.length),
          'Content-Security-Policy': "sandbox; default-src 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        })
        res.end(req.method === 'HEAD' ? undefined : payload.data)
      } catch {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(req.method === 'HEAD' ? undefined : 'Media Unavailable')
      } finally {
        session.archiveMediaControllers.delete(ctrl)
      }
      return
    }

    let safeRel: string
    try {
      safeRel = sanitizeRelativeEntryPath(relAsset === '' ? session.entry : decodeURIComponent(relAsset))
    } catch {
      res.writeHead(400)
      res.end('Invalid asset path')
      return
    }

    // Reject direct top-level browser navigation to the MiniApp HTML entry (must be embedded in Desktop Player iframe).
    const secFetchDest = String(req.headers['sec-fetch-dest'] ?? '').trim().toLowerCase()
    if (safeRel === session.entry && secFetchDest !== '' && secFetchDest !== 'iframe') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('MiniApp preview can only be opened inside the Arkme Desktop Player iframe')
      return
    }

    const sessionSignal = session.lifecycleController.signal
    const isSessionStillLive = (): boolean => !session.destroyed && !sessionSignal.aborted && this.sessions.get(sessionId) === session
    const sendSessionExpired = (): void => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(404)
      res.end('Session expired')
    }
    const fullPath = path.resolve(session.rootDir, safeRel)
    const relative = path.relative(session.rootDir, fullPath)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    let realAsset: string
    try {
      const fileStat = await fsp.stat(fullPath)
      if (!isSessionStillLive()) { sendSessionExpired(); return }
      if (!fileStat.isFile()) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      realAsset = await fsp.realpath(fullPath)
      if (!isSessionStillLive()) { sendSessionExpired(); return }
    } catch {
      if (!isSessionStillLive()) { sendSessionExpired(); return }
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    const realRel = path.relative(session.rootDir, realAsset)
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }

    const ext = path.extname(safeRel).toLowerCase()
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    const sessionBase = `http://127.0.0.1:${this.isolatedPort}${prefix}/${sessionId}/`
    const frameAncestors = [...new Set([
      `http://127.0.0.1:${this.options.webPort}`,
      `http://localhost:${this.options.webPort}`,
      ...this.extraFrameAncestors,
    ])].join(' ')
    const csp = [
      `default-src ${sessionBase}`,
      `script-src ${sessionBase}`,
      `style-src 'unsafe-inline' ${sessionBase}`,
      `img-src data: blob: ${sessionBase}`,
      `font-src data: ${sessionBase}`,
      `connect-src ${sessionBase}`,
      "object-src 'none'",
      "base-uri 'none'",
      `frame-ancestors ${frameAncestors}`,
    ].join('; ')

    if (safeRel === session.entry && (ext === '.html' || ext === '.htm')) {
      const themeParam = parsedUrl.searchParams.get('theme')
      const themeMode: 'light' | 'dark' =
        themeParam === 'dark'
          ? 'dark'
          : themeParam === 'light'
            ? 'light'
            : session.display?.theme === 'dark'
              ? 'dark'
              : 'light'
      let rawHtml: string
      try {
        rawHtml = await fsp.readFile(realAsset, { encoding: 'utf8', signal: sessionSignal })
      } catch {
        if (!isSessionStillLive()) { sendSessionExpired(); return }
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      if (!isSessionStillLive()) { sendSessionExpired(); return }
      const html = injectDesktopPreviewHead(rawHtml, session.display, themeMode, session.privacyTier)
      if (res.writableEnded || res.destroyed) return
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Security-Policy': csp,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : html)
      return
    }

    let body: Buffer
    try {
      body = await fsp.readFile(realAsset, { signal: sessionSignal })
    } catch {
      if (!isSessionStillLive()) { sendSessionExpired(); return }
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    if (!isSessionStillLive()) { sendSessionExpired(); return }
    if (res.writableEnded || res.destroyed) return
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Security-Policy': csp,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  private handleLocalStoreMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
  ): { ok: true; data: unknown } | { ok: false; code: string; message: string } {
    const MAX_KEY_BYTES = 128
    const MAX_VALUE_BYTES = 64 * 1024
    const MAX_BATCH_KEYS = 20
    const MAX_BATCH_BYTES = 192 * 1024
    const MAX_TOTAL_KEYS = 500
    const MAX_TOTAL_BYTES = 2 * 1024 * 1024

    const store = session.localOnlyKV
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
      return { ok: true, data: { cleared: true, key_count: 0, bytes_used: 0 } }
    }
    return { ok: false, code: 'method_not_found', message: `不支持的 local 存储方法: ${method}` }
  }

  private async handleStorageMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const base = { installation_id: session.installationId, extension_id: session.extensionId }
      if (method === 'mp.storage.get') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ values?: Record<string, string>; missing_keys?: string[] }>(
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
        const res = await this.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
          '/api/v1/miniapps/storage/set',
          { ...base, client_schema_version: session.storageSchemaVersion, items },
          signal,
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.remove') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
          '/api/v1/miniapps/storage/delete',
          { ...base, client_schema_version: session.storageSchemaVersion, keys },
          signal,
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.listKeys') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/list-keys', {
          ...base,
          ...(typeof params.prefix === 'string' ? { prefix: params.prefix } : {}),
          ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
        }, signal)
      }
      if (method === 'mp.storage.getMeta') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/meta', base, signal)
      }
      if (method === 'mp.storage.commitMigration') {
        const migrationToken = typeof params.migration_token === 'string' ? params.migration_token.trim() : ''
        if (!migrationToken) {
          throw new Error('migration_token is required')
        }
        return await this.options.extensionPost('/api/v1/miniapps/storage/migration/commit', {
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

  private async handleCollectionMethod(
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
      return await this.options.extensionPost(spec.path, payload, signal)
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

  private mapTeamCollectionError(error: unknown): { code: string; message: string } {
    const message = error instanceof Error ? error.message : String(error)
    if (error && typeof error === 'object') {
      const maybeData = (error as { data?: unknown }).data
      const dataErrorCode = maybeData && typeof maybeData === 'object' && !Array.isArray(maybeData)
        ? String((maybeData as { error_code?: unknown }).error_code ?? '').trim()
        : ''
      if (dataErrorCode !== '') {
        return { code: dataErrorCode, message }
      }
      const errCode = typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code.trim()
        : ''
      if (
        errCode === 'invalid_request' ||
        errCode === 'permission_denied' ||
        errCode === 'team_access_denied' ||
        errCode === 'miniapp_team_write_forbidden' ||
        errCode === 'miniapp_team_delete_forbidden' ||
        errCode === 'version_conflict' ||
        errCode === 'quota_exceeded'
      ) {
        return { code: errCode, message }
      }
    }
    return { code: 'upstream_unavailable', message }
  }

  private getOrCreateLocalTeamCollectionBucket(
    session: DesktopMiniAppSessionInternal,
    teamId: number,
  ): LocalTeamCollectionBucket {
    const extKey = session.extensionId !== '' ? session.extensionId : session.rootDir
    const bucketKey = `${extKey}\0${teamId}`
    let bucket = this.localTeamCollections.get(bucketKey)
    if (!bucket) {
      bucket = { docs: new Map(), seq: 0, idempotency: new Map() }
      this.localTeamCollections.set(bucketKey, bucket)
    }
    return bucket
  }

  private async handleTeamCollectionMethod(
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
    }
    const spec = actionMap[method]
    if (!spec) {
      throw Object.assign(new Error(`不支持的 teamCollection 方法: ${method}`), { code: 'invalid_request' })
    }
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const payload: Record<string, unknown> = {
        ...params,
        team_id: teamId,
        installation_id: session.installationId,
        extension_id: session.extensionId,
      }
      if (spec.isWrite && typeof payload.client_schema_version !== 'number') {
        payload.client_schema_version = session.storageSchemaVersion
      }
      return await this.options.extensionPost(
        spec.path,
        payload,
        signal,
        { headers: { 'X-Arkme-MiniApp-Bridge': '1' } },
      )
    }

    // Unpublished local directory preview -> ephemeral in-memory team collection store isolated by (extensionId, team_id)
    const LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS = 50
    const LOCAL_TEAM_COLLECTION_MAX_DOC_PAYLOAD_BYTES = 64 * 1024
    const LOCAL_TEAM_COLLECTION_MAX_ACTIVE_DOCS = 2000
    const LOCAL_TEAM_COLLECTION_MAX_BUCKET_BYTES = 10 * 1024 * 1024
    const LOCAL_TEAM_COLLECTION_MAX_IDEMPOTENCY = 2048
    const bucket = this.getOrCreateLocalTeamCollectionBucket(session, teamId)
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
  async waitCollectionChanges(input: {
    sessionId: string
    lastKnownSeq: number
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<{ changed: boolean; latest_seq: number; collections?: string[]; full_resync_required?: boolean; active?: boolean }> {
    const session = this.sessions.get(input.sessionId)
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
    const res = await this.options.extensionPost<{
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
}
