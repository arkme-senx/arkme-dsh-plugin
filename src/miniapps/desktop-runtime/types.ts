import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import type http from 'node:http'
import type https from 'node:https'
import type { ArkmeSourceItem } from '../../types.js'
import type {
  MiniAppPlatformCapability,
} from '../../extensions/types.js'
import type { MiniAppAuditIssue } from '../audit.js'
import type { DesktopMiniAppChatArchiveBridge } from '../chat-import-host-bridge.js'
import type { MiniAppAuthedPost } from '../publisher.js'
import type {
  DesktopMiniAppSystemAccountBridge,
  SystemAccountPreparedAction,
} from '../system-account-host-bridge.js'
import type {
  DesktopMiniAppSystemHardwareBridge,
  HardwareNativeFlowDirective,
} from '../system-hardware-host-bridge.js'
import {
  ARKME_MINIAPP_LIMITS,
  type DesktopMiniAppCommonGroupTarget,
  type DesktopMiniAppConversationContext,
  type MiniAppConversationKind,
  type MiniAppDisplayDeclaration,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRule,
  type MiniAppPrivacyTier,
  type MiniAppTrustTier,
} from '../types.js'

export const DEFAULT_CACHE_MAX_ENTRIES = 32
export const DEFAULT_CACHE_MAX_BYTES = 256 * 1024 * 1024

export const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
export const SYSTEM_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/

export function isValidSystemMiniAppId(extensionId: string, systemSlug: string): boolean {
  const cleanId = extensionId.trim()
  const cleanSlug = systemSlug.trim()
  if (MINIAPP_ID_RE.test(cleanId)) return true
  return SYSTEM_SLUG_RE.test(cleanSlug) && cleanId === `sys-${cleanSlug}`
}

export function stableCanonicalJson(value: unknown): string {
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
export const SESSION_ID_RE = /^[a-f0-9]{24,64}$/
export const SHA256_RE = /^[a-f0-9]{64}$/
export const PROXIED_ARCHIVE_MEDIA_PATH_RE = /^_media\/(archive_[a-f0-9]{16,64})$/
export const STRICT_ISOLATED_FORBIDDEN_SCOPES = new Set([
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
export const TASK_FORM_OPEN_RATE_LIMIT_MAX = 5
export const TASK_FORM_OPEN_RATE_WINDOW_MS = 60_000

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
export const MAX_ZIP_FILES = ARKME_MINIAPP_LIMITS.maxExtractedFiles
export const MAX_ZIP_EXTRACTED_BYTES = ARKME_MINIAPP_LIMITS.maxExtractedBytes
export const BATCH_CONFIRM_THRESHOLD = 5
export const CONFIRMATION_TTL_MS = 60_000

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
  /** Signals the renderer host to open a native hardware sub-flow (e.g. legacy USB recorder workspace or switch back). */
  hardwareNativeFlow?: HardwareNativeFlowDirective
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
  executionModel?: string
  privacyTier?: MiniAppPrivacyTier
  firstPartyOfficial?: boolean
  isPublic?: boolean
  visibility?: string
  miniAppKind?: string
  hasRoomCapability?: boolean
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

export interface PendingConfirmation {
  token: string
  sessionId: string
  userId?: number
  method: string
  payloadHash: string
  expiresAt: number
  preparedAction?: SystemAccountPreparedAction
}

export interface DesktopMiniAppActiveVisit {
  visitId: string
  openedAtMs: number
  launchSource: string
}

export interface DesktopMiniAppPendingEarlyClose {
  closedAtMs: number
  durationMs?: number
}

export type DesktopMiniAppMetricAggMode = 'delta_sum' | 'count' | 'max' | 'last' | 'none'

export const VALID_ACTIVITY_METRIC_AGG_MODES: ReadonlySet<DesktopMiniAppMetricAggMode> = new Set([
  'delta_sum',
  'count',
  'max',
  'last',
  'none',
])

export function extractActivityMetricsRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw as Record<string, unknown>)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

export function extractActivityMetricAggRecord(raw: unknown): Record<string, DesktopMiniAppMetricAggMode> | undefined {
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

export function extractManifestActionMetricAgg(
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

export function extractActivityTags(raw: unknown): string[] | undefined {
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

export function mergeActivityTags(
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

export interface DesktopMiniAppActiveActivity {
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

export interface DesktopMiniAppSessionInternal extends DesktopMiniAppSessionSummary {
  rootDir: string
  webSha256: string
  installationId: string
  cloudGrantRevision?: number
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

export interface DesktopBoundConversationStatsSnapshot {
  session_kind: 'direct' | 'group' | 'quick_note'
  message_count: number
  active_days: number
  mutual_active_days: number
  daily_data: Array<{ date: string; count: number }>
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
  ) => Promise<DesktopBoundConversationStatsSnapshot>
  /**
   * Optional pure-local-cache reader for Frame-0 `window.__ARKME_BOOTSTRAP__.chat_stats`
   * (mirrors iOS `MiniAppChatSheetBootstrap`; MUST never hit network and MUST omit all raw IDs).
   */
  readCachedBoundConversationStats?: (
    input: {
      conversationContext: DesktopMiniAppConversationContext
      timezone: string
      timezoneOffsetMillis: number
    },
  ) => Promise<DesktopBoundConversationStatsSnapshot | undefined>
  /** Optional hook invoked when MiniApp rebuildable cache is cleared (globally or for an extensionId). */
  onClearMiniAppCache?: (input: {
    environment: 'prod' | 'test'
    userId: number
    extensionId?: string
  }) => Promise<void>
  /** Optional host bridge for verified `trust_tier="system"` `account-devices` System MiniApp. */
  systemAccountBridge?: DesktopMiniAppSystemAccountBridge
  /** Optional host bridge for verified `trust_tier="system"` `hardware-devices` System MiniApp. */
  systemHardwareBridge?: DesktopMiniAppSystemHardwareBridge
  /** Optional host callback resolving a verified common-group target into a navigable ArkmeSourceItem (personal or team-delegated). */
  resolveCommonGroupTarget?: (target: DesktopMiniAppCommonGroupTarget, signal?: AbortSignal) => Promise<ArkmeSourceItem>
  /** Bounded wait for flushing pending activity ledger events during `close()` (default 1500ms). */
  shutdownFlushTimeoutMs?: number
  /** Maximum number of unpacked cloud/system MiniApp bundle directories retained in `cacheDirectory` (default 32). */
  cacheMaxEntries?: number
  /** Maximum total bytes of unpacked cloud/system MiniApp bundle directories retained in `cacheDirectory` (default 256 MiB). */
  cacheMaxBytes?: number
  /**
   * Optional host-role identifier (e.g. `'dsh-plugin'`, `'standalone-core'`) isolating unpacked
   * reclaimable bundle directories under `<cacheDirectory>/bundles-<cacheOwner>` while keeping
   * `grants-v1.json` shared in `<cacheDirectory>`.
   */
  cacheOwner?: string
}

export const MIME_BY_EXT: Record<string, string> = {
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

export const DESKTOP_UNSUPPORTED_MEDIA_MESSAGES: Record<string, string> = {
  'mp.media.pickImage': '桌面端预览暂不支持系统相册选图（mp.media.pickImage），请在即我 iOS App 真机体验',
  'mp.media.pickVideo': '桌面端预览暂不支持系统视频选取（mp.media.pickVideo），请在即我 iOS App 真机体验',
  'mp.media.takePhoto': '桌面端预览不支持移动端相机拍照（mp.media.takePhoto），请在即我 iOS App 真机体验',
  'mp.media.recordAudio': '桌面端预览不支持移动端语音录制与转写（mp.media.recordAudio），请在即我 iOS App 真机体验',
  'mp.media.scanCode': '桌面端预览不支持移动端扫码（mp.media.scanCode），请在即我 iOS App 真机体验',
}

/** Aligned with `arkme.theme.v1` (`MiniAppThemeBridge.swift`). */
export const DEFAULT_THEME_TOKENS = {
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

export function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function normalizePlatformCapabilities(raw: unknown): MiniAppPlatformCapability[] | undefined {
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

export function sanitizeLaunchParams(raw: Record<string, unknown> | undefined): Record<string, string> | undefined {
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

export function defaultDesktopTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof tz === 'string' && tz.trim() !== '') return tz.trim()
  } catch {
    // ignore
  }
  return 'Asia/Shanghai'
}

export interface LocalTeamCollectionDoc {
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

export interface LocalTeamCollectionBucket {
  docs: Map<string, LocalTeamCollectionDoc>
  seq: number
  idempotency: Map<string, Record<string, unknown>>
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export interface PersistedDesktopGrantRecord {
  installationId: string
  extensionId: string
  version: string
  webSha256: string
  grants: DesktopMiniAppGrantInput[]
  declaredScopes?: string[]
  declaredRequiredScopes?: string[]
  declaredScopesIncomplete?: boolean
  updatedAt: number
}
