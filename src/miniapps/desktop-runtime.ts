// PARITY_SPEC: docs/feature-parity/miniapp-compliance-killswitch.md (跨端对齐必读：桌面端小程序监管应急关停策略、离线拦截与运行中会话关闭)
// PARITY_SPEC: docs/feature-parity/miniapp-unified-cache.md (跨端对齐必读：桌面端 Local-First 0ms 秒开、mp.cache 隔离与双入口缓存管理)
// PARITY_SPEC: docs/feature-parity/miniapp-entity-platform.md
// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桌面端侧边栏对话上下文、mp.conversation.listCommonGroups 与 open_common_group 不透明令牌)
// PARITY_SPEC: docs/feature-parity/statistics-miniapp-platform.md (跨端对齐必读：官方即我统计小程序免弹窗授权、mp.data.stats.* 含 keywordRecords 与实时主题桥接)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：桌面端单一真相源布局适配器、mp.device.getInfo/getLayout/layout.changed 与宽屏注入)
// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/arko-desktop-delegation.md (跨端对齐必读：手机端主对话智能调度桌面端 Arko 与 arkme_miniapp_pull 契约)
// PARITY_SPEC: docs/feature-parity/miniapp-auto-audit.md (跨端对齐必读：桌面预览实时体验体检探针与深浅色主题切换)
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序通知桥接、原生按需授权与 launchParams 注入)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：resolve-install 透传平台能力支持与待升级列表)
// PARITY_SPEC: docs/feature-parity/miniapp-event-platform-desktop.md (跨端对齐必读：桌面端事件平台 16 项原语、event:* 权限隔离与原生确认门禁)
// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：官方系统小程序 trust_tier=system 验签、system_slug 解析、自动授权与 mp.systemAccount.* 安全门禁)
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import semver from 'semver'
import { buildDesktopAppShellBaselineCSS } from './audit-probe.js'
import { auditMiniAppDirectory, type MiniAppAuditIssue } from './audit.js'
import {
  createDefaultMiniAppCompliancePolicy,
  evaluateDesktopMiniAppLaunchCompliance,
  parseMiniAppFeatureStateResponse,
  type MiniAppCompliancePolicy,
  type MiniAppFeatureStateResponse,
} from './compliance-policy.js'
import {
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
  type MiniAppCapabilityUpgradeOverview,
  type MiniAppPendingCapabilityUpgradeSummary,
  type MiniAppPlatformCapability,
  type MiniAppPlatformCapabilityStatus,
  type MiniAppPlatformCapabilityTier,
} from '../extensions/types.js'
import {
  resolveMiniAppTrustedSigningRings,
  type MiniAppTrustedSigningRings,
} from '../extensions/trusted-signing-keys.js'
import {
  ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB,
  ARKME_MINIAPP_FORMAT,
  DESKTOP_MINIAPP_BRIDGE_VERSION,
  type DesktopMiniAppConversationContext,
  type MiniAppDisplayDeclaration,
  type MiniAppManifestV0,
  type MiniAppPrivacyTier,
  type MiniAppTrustTier,
} from './types.js'
import {
  finalizeOpenActivities as finalizeSessionOpenActivities,
  validateManifestConversationContext,
} from './desktop-runtime/bridge-activity-notifications.js'
import { executeHandleBridgeCallWithSession, type BridgeDispatchHost } from './desktop-runtime/bridge-dispatch.js'
import { buildDesktopBridgeScript, injectDesktopPreviewHead } from './desktop-runtime/bridge-script.js'
import { waitCollectionChanges as waitSessionCollectionChanges, type BridgeStorageHost } from './desktop-runtime/bridge-storage.js'
import {
  CACHE_VERSION_RE,
  DEFAULT_CACHE_MAX_BYTES,
  DEFAULT_CACHE_MAX_ENTRIES,
  acquireBundleCacheOwner,
  extractMiniAppZipSafely,
  parseTrustedKeys,
  pruneCacheDirectories,
  resolveCacheExtractDir,
  sanitizeRelativeEntryPath,
  touchCacheDirectoryAsync,
  verifyMiniAppResolutionSignature,
  type BundleCacheOwnerLease,
} from './desktop-runtime/bundle-store.js'
import { handleIsolatedAssetRequest, type IsolatedAssetServerHost } from './desktop-runtime/http-server.js'
import {
  DESKTOP_CHAT_RANGE_VALUES,
  DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES,
  OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS,
  OFFICIAL_AUTO_GRANT_MINIAPP_IDS,
  cloneWireGrant,
  computeDesktopEffectiveGrantMode,
  computeOfficialChatMiniAppAutoGrants,
  computeOfficialStatisticsAutoGrants,
  evaluateDesktopMiniAppOpenPolicy,
  hasDesktopCrossBoundaryCoexistenceConflict,
  isDesktopAllOnlyGrantScope,
  isDesktopChatReadGrantScope,
  isDesktopTeamRangeGrantScope,
  normalizeServerOpenPolicy,
  sanitizeAllowedChatSessionUids,
  sanitizeAllowedTeamIds,
  teamIntakeGrantExceedsRead,
  validateAndCanonicalizeDesktopGrants,
  type VerifiedDesktopOpenPolicyPlan,
} from './desktop-runtime/open-policy.js'
import {
  isValidSystemMiniAppId,
  MINIAPP_ID_RE,
  MINIAPP_TASK_FORM_CODE_RE,
  MINIAPP_TASK_FORM_PROD_ORIGIN,
  MINIAPP_TASK_FORM_TEST_ORIGIN,
  MINIAPP_TRUSTED_TASK_FORM_URL_RE,
  SHA256_RE,
  STRICT_ISOLATED_FORBIDDEN_SCOPES,
  SYSTEM_SLUG_RE,
  stableCanonicalJson,
  extractManifestActionMetricAgg,
  launchSystemBrowserUrl,
  normalizePlatformCapabilities,
  openTrustedTaskFormExternalUrl,
  resolveMiniAppTaskFormUrl,
  sanitizeLaunchParams,
  sha256Hex,
  type ArkmeDesktopMiniAppRuntimeOptions,
  type DesktopMiniAppActiveVisit,
  type DesktopMiniAppActivityReporter,
  type DesktopMiniAppBridgeCallResult,
  type DesktopMiniAppConfirmationPrompt,
  type DesktopMiniAppGrantInput,
  type DesktopMiniAppOpenPlanMode,
  type DesktopMiniAppOpenPolicy,
  type DesktopMiniAppPendingEarlyClose,
  type DesktopMiniAppPullResult,
  type DesktopMiniAppRuntimeInvoke,
  type DesktopMiniAppRuntimeInvokeError,
  type DesktopMiniAppRuntimeInvokeResult,
  type DesktopMiniAppSessionInternal,
  type DesktopMiniAppSessionSummary,
  type LocalTeamCollectionBucket,
  type PendingConfirmation,
  type PersistedDesktopGrantRecord,
} from './desktop-runtime/types.js'
import {
  DesktopMiniAppLocalStorageManager,
  LOCAL_FIRST_META_MAX_AGE_MS,
  LOCAL_FIRST_OFFLINE_MAX_AGE_MS,
  type DesktopMiniAppStorageItemStats,
  type DesktopMiniAppStorageSummary,
  type DesktopResolvedCloudMeta,
} from './desktop-runtime/local-store.js'
import { isOfflineTransportError } from '../services/http-transport.js'
import { normalizeClientBridgeUpgradeError } from '../services/service-error.js'

/**
 * Server `open_policy.mode` values eligible for Local-First instant reopen once the user has
 * ALREADY confirmed grants (`restored.grantsConfirmed === true` for the exact SHA-256-verified
 * `(extensionId, version, artifactSha256)` bundle on disk, non-`strict_isolated`, non-team-scoped).
 *
 * `single_card` ONLY governs first-install / ungranted consent UX (verified against both desktop
 * `openCloud` and iOS `NativeMiniAppShellView`); before grants are confirmed, `tryOpenCloudFromLocalCache`
 * still fails closed (`!restored.grantsConfirmed -> return undefined`) and routes through live
 * `resolve-install` + single-card consent.
 */
export const LOCAL_FIRST_CACHEABLE_OPEN_POLICY_MODES = new Set<string>(['direct_auto', 'single_card'])

export function isLocalFirstCacheableOpenPolicyMode(mode: string | undefined): boolean {
  return mode === undefined || LOCAL_FIRST_CACHEABLE_OPEN_POLICY_MODES.has(mode)
}

export {
  buildDesktopAppShellBaselineCSS,
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
  MINIAPP_TASK_FORM_CODE_RE,
  MINIAPP_TASK_FORM_PROD_ORIGIN,
  MINIAPP_TASK_FORM_TEST_ORIGIN,
  MINIAPP_TRUSTED_TASK_FORM_URL_RE,
  resolveMiniAppTaskFormUrl,
  launchSystemBrowserUrl,
  openTrustedTaskFormExternalUrl,
  hasDesktopCrossBoundaryCoexistenceConflict,
  evaluateDesktopMiniAppOpenPolicy,
  verifyMiniAppResolutionSignature,
  extractMiniAppZipSafely,
  buildDesktopBridgeScript,
  injectDesktopPreviewHead,
}
export type {
  MiniAppCapabilityUpgradeOverview,
  MiniAppPendingCapabilityUpgradeSummary,
  MiniAppPlatformCapability,
  MiniAppPlatformCapabilityStatus,
  MiniAppPlatformCapabilityTier,
  DesktopMiniAppConversationContext,
  DesktopMiniAppRuntimeInvokeResult,
  DesktopMiniAppRuntimeInvokeError,
  DesktopMiniAppRuntimeInvoke,
  DesktopMiniAppGrantInput,
  DesktopMiniAppConfirmationPrompt,
  DesktopMiniAppBridgeCallResult,
  DesktopMiniAppPullResult,
  DesktopMiniAppOpenPolicy,
  DesktopMiniAppOpenPlanMode,
  DesktopMiniAppSessionSummary,
  DesktopMiniAppActivityReporter,
  ArkmeDesktopMiniAppRuntimeOptions,
  DesktopMiniAppStorageItemStats,
  DesktopMiniAppStorageSummary,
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
  private readonly systemCloudGrantWriteSeq = new Map<string, number>()
  private readonly grantMutationQueue = new Map<string, Promise<void>>()
  private persistedGrantsLoaded = false
  private persistedGrantsMtimeMs = -1
  private persistedGrantsSize = -1
  private latestSessionId: string | undefined
  private readonly cacheDir: string
  private readonly bundleCacheOwnerLease: BundleCacheOwnerLease
  private readonly bundleCacheDir: string
  private readonly localStorageManager: DesktopMiniAppLocalStorageManager
  private readonly backgroundRefreshInFlight = new Set<string>()
  private readonly compliancePolicyCache = new Map<string, MiniAppFeatureStateResponse>()
  private readonly compliancePolicyRefreshAt = new Map<string, number>()
  private readonly compliancePolicyInFlight = new Map<string, Promise<MiniAppFeatureStateResponse>>()
  private readonly cacheMaxEntries: number
  private readonly cacheMaxBytes: number
  private readonly activeExtractDirs = new Map<string, number>()
  private cachePrunePromise: Promise<void> | undefined
  private cachePruneDirty = false
  private cachePruneDeferred = false
  private initialCachePruneScheduled = false
  private cacheProtectionReleaseEpoch = 0
  private closed = false
  private readonly activeDirMutations = new Set<Promise<unknown>>()
  private readonly cacheGcAbortController = new AbortController()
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
    this.bundleCacheOwnerLease = acquireBundleCacheOwner(this.cacheDir, options.cacheOwner)
    this.bundleCacheDir = this.bundleCacheOwnerLease.bundleCacheDir
    this.localStorageManager = new DesktopMiniAppLocalStorageManager(
      this.cacheDir,
      this.bundleCacheDir,
      this.persistGrantsToDisk,
    )
    this.cacheMaxEntries = typeof options.cacheMaxEntries === 'number' && Number.isFinite(options.cacheMaxEntries) && options.cacheMaxEntries >= 0
      ? Math.trunc(options.cacheMaxEntries)
      : DEFAULT_CACHE_MAX_ENTRIES
    this.cacheMaxBytes = typeof options.cacheMaxBytes === 'number' && Number.isFinite(options.cacheMaxBytes) && options.cacheMaxBytes >= 0
      ? Math.trunc(options.cacheMaxBytes)
      : DEFAULT_CACHE_MAX_BYTES
    this.fetchImpl = options.fetchImpl ?? fetch
    this.signingRings = resolveMiniAppTrustedSigningRings(options.environment ?? 'prod', options.trustedSigningKeys)
    const explicitSystemKeys = parseTrustedKeys(options.systemTrustedSigningKeys)
    const explicitOfficialKeys = parseTrustedKeys(options.officialTrustedSigningKeys)
    this.trustedKeys = this.signingRings.publicKeys
    this.systemTrustedKeys = new Map([...this.signingRings.systemKeys, ...explicitSystemKeys])
    this.officialTrustedKeys = new Map([...this.signingRings.officialKeys, ...explicitOfficialKeys])
  }

  private createBridgeHost(): BridgeDispatchHost & IsolatedAssetServerHost & BridgeStorageHost {
    return {
      options: this.options,
      fetchImpl: this.fetchImpl,
      inFlightAvatarControls: this.inFlightAvatarControls,
      sessions: this.sessions,
      extraFrameAncestors: this.extraFrameAncestors,
      localTeamCollections: this.localTeamCollections,
      localStorageManager: this.localStorageManager,
      runtimeEnvironment: this.options.environment ?? 'prod',
      pendingConfirmations: this.pendingConfirmations,
      lastSurfaceRefreshAtBySession: this.lastSurfaceRefreshAtBySession,
      getIsolatedPort: () => this.isolatedPort,
      sessionBaseUrl: (session) => this.sessionBaseUrl(session),
      pruneExpiredConfirmations: () => this.pruneExpiredConfirmations(),
      hasBoundConversationChatRead: (session) => this.hasBoundConversationChatRead(session),
      getSystemCloudGrantWriteSeq: (installationId, version, webSha256) =>
        this.getSystemCloudGrantWriteSeq(installationId, version, webSha256),
      resyncVerifiedSystemCloudGrants: (session, writeSeqBefore, signal) =>
        this.resyncVerifiedSystemCloudGrants(session, writeSeqBefore, signal),
      getCachedBoundConversationStatsForSession: async (session) => {
        if (!this.options.readCachedBoundConversationStats) return undefined
        if (session.privacyTier === 'strict_isolated' || !this.hasBoundConversationChatRead(session)) return undefined
        const convCtx = session.conversationContext
        if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'group' && convCtx.kind !== 'quick_note')) {
          return undefined
        }
        const timezone = convCtx.timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
        const timezoneOffsetMillis =
          typeof convCtx.timezoneOffsetMillis === 'number' && Number.isSafeInteger(convCtx.timezoneOffsetMillis)
            ? convCtx.timezoneOffsetMillis
            : -new Date().getTimezoneOffset() * 60_000
        return await this.options.readCachedBoundConversationStats({
          conversationContext: convCtx,
          timezone,
          timezoneOffsetMillis,
        })
      },
      getBootCacheForSession: (session) => this.localStorageManager.readBootSnapshotObject(this.options.environment ?? 'prod', session),
      getBootCacheEpochForSession: (session) => {
        if (session.privacyTier === 'strict_isolated') return undefined
        const uid = typeof session.userId === 'number' && session.userId > 0 ? session.userId : 0
        return this.localStorageManager.getCacheEpoch(this.options.environment ?? 'prod', uid, session.extensionId)
      },
      hasActivityWriteGrant: (session) => this.hasActivityWriteGrant(session),
      discardTrackedActivities: (session, targetVisitId) => this.discardTrackedActivities(session, targetVisitId),
      authoritativeGrantsForSession: (session) => this.authoritativeGrantsForSession(session),
      assertSessionArtifactMatchesInstallation: (session) => this.assertSessionArtifactMatchesInstallation(session),
      confirmGrants: (confirmInput) => this.confirmGrants(confirmInput),
    }
  }

  /**
   * Fail-closed guard for shared `installation_id` windows: prevents a superseded old-version
   * window from calling cloud `mp.teamCollection.*` after another window updated the installation.
   */
  private assertSessionArtifactMatchesInstallation(session: DesktopMiniAppSessionInternal): void {
    if (!MINIAPP_ID_RE.test(session.extensionId)) return
    this.ensurePersistedGrantsLoaded()
    const saved = this.persistedGrants.get(session.installationId)
    if (
      saved &&
      saved.extensionId === session.extensionId &&
      (saved.version !== session.version || saved.webSha256.toLowerCase() !== session.webSha256.toLowerCase())
    ) {
      throw Object.assign(
        new Error('该小程序已在其他窗口更新到新版本，当前旧窗口已暂停访问团队数据，请重新打开最新版本'),
        { code: 'team_data_space_mount_reapproval_required' },
      )
    }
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
   * Authoritative synchronous check: whether `session` is bound to a `direct`, `group`,
   * or `quick_note` conversation AND currently holds confirmed `chat:read` authorization
   * whose grant range covers that exact bound conversation.
   */
  private hasBoundConversationChatRead(session: DesktopMiniAppSessionInternal): boolean {
    const convCtx = session.conversationContext
    if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'group' && convCtx.kind !== 'quick_note')) return false
    if (!session.grantsConfirmed) return false
    const chatGrant = session.grantedPermissions.find((g) => g.scope === 'chat:read')
    if (!chatGrant) return false
    if (convCtx.kind === 'quick_note') {
      // Parity with iOS NativeQuickNoteCalendarMiniAppHost.hasLiveChatReadGrant:
      // quick_note reads only host-sanitized personal daily counts, never peer chats.
      return true
    }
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

  /**
   * Verifies that `sessionId` is an active quick_note conversation-bound MiniApp session
   * belonging to the currently authenticated user and holding confirmed `record:read`
   * with `range === 'all'` so quick_note record locate never relies on optional `chat:read`
   * and cannot probe cross-topic records when narrowed to `topics`.
   */
  async verifyBoundConversationQuickNoteRecordRead(
    sessionId: string,
  ): Promise<{ context: DesktopMiniAppConversationContext; userId: number; accountScope: string } | undefined> {
    const session = this.sessions.get(sessionId.trim())
    if (!session || !session.conversationContext || session.conversationContext.kind !== 'quick_note') return undefined
    const currentUid = (await this.options.currentUserId()) ?? 0
    if (currentUid <= 0) return undefined
    if (session.userId !== undefined && session.userId > 0 && currentUid !== session.userId) {
      return undefined
    }
    if (!session.grantsConfirmed) return undefined
    const recordGrant = session.grantedPermissions.find((g) => g.scope === 'record:read')
    const hasFullRecordAccess = Boolean(recordGrant && recordGrant.range === 'all')
    if (!hasFullRecordAccess) return undefined
    const env = this.options.environment ?? 'prod'
    return {
      context: { ...session.conversationContext },
      userId: currentUid,
      accountScope: `${env}:${currentUid}`,
    }
  }

  private notifyCacheProtectionReleased(): void {
    this.cacheProtectionReleaseEpoch += 1
    if (this.cachePruneDeferred && !this.cacheGcAbortController.signal.aborted) {
      this.cachePruneDeferred = false
      this.scheduleCachePrune()
    }
  }

  private retainActiveExtractDir(dirPath: string): () => void {
    const key = path.resolve(dirPath)
    this.activeExtractDirs.set(key, (this.activeExtractDirs.get(key) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const next = (this.activeExtractDirs.get(key) ?? 1) - 1
      if (next <= 0) {
        this.activeExtractDirs.delete(key)
        this.notifyCacheProtectionReleased()
      } else {
        this.activeExtractDirs.set(key, next)
      }
    }
  }

  private collectProtectedCacheDirs(): string[] {
    const protectedDirs: string[] = [...this.activeExtractDirs.keys()]
    for (const session of this.sessions.values()) {
      if (session.rootDir) {
        protectedDirs.push(session.rootDir)
      }
    }
    return protectedDirs
  }

  private scheduleCachePruneAfterOpen(extractedFresh: boolean): void {
    if (extractedFresh || !this.initialCachePruneScheduled) {
      this.initialCachePruneScheduled = true
      this.scheduleCachePrune()
    }
  }

  private trackDirMutation<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed || this.cacheGcAbortController.signal.aborted) {
      return Promise.reject(new Error('运行时已关闭，已取消缓存目录变更'))
    }
    const promise = work()
    this.activeDirMutations.add(promise)
    const cleanup = () => { this.activeDirMutations.delete(promise) }
    promise.then(cleanup, cleanup)
    return promise
  }

  private scheduleCachePrune(): void {
    if (this.closed || this.cacheGcAbortController.signal.aborted) return
    if (this.cachePrunePromise) {
      this.cachePruneDirty = true
      return
    }
    const signal = this.cacheGcAbortController.signal
    const run = async (): Promise<void> => {
      try {
        while (!this.closed && !signal.aborted) {
          this.cachePruneDirty = false
          const releaseEpoch = this.cacheProtectionReleaseEpoch
          const result = await pruneCacheDirectories({
            cacheDir: this.bundleCacheDir,
            parentCacheDir: this.cacheDir,
            ...(this.bundleCacheOwnerLease.owner ? { cacheOwner: this.bundleCacheOwnerLease.owner } : {}),
            isCanonicalOwner: !this.bundleCacheOwnerLease.isEphemeral && Boolean(this.bundleCacheOwnerLease.owner),
            maxEntries: this.cacheMaxEntries,
            maxBytes: this.cacheMaxBytes,
            getProtectedDirs: () => this.collectProtectedCacheDirs(),
            withEntryLock: (entryPath, work) => this.withPullDestinationLock(entryPath, work),
            trackDirMutation: (work) => this.trackDirMutation(work),
            signal,
          })
          if (result.aborted || signal.aborted) break
          if (this.cachePruneDirty) continue
          if (result.deferredDueToProtection) {
            if (this.cacheProtectionReleaseEpoch !== releaseEpoch) continue
            this.cachePruneDeferred = true
          } else {
            this.cachePruneDeferred = false
          }
          break
        }
      } catch {
        // Cache GC is best-effort and must never fail callers.
      } finally {
        if (this.cachePrunePromise === current) {
          this.cachePrunePromise = undefined
        }
      }
    }
    const current = run()
    this.cachePrunePromise = current
  }

  private async ensureCachedBundleExtracted(input: {
    dirName: string
    artifactUrl: string
    artifactHeaders?: Record<string, string>
    artifactSha256: string
    downloadErrorLabel: string
    shaErrorLabel: string
    signal?: AbortSignal
  }): Promise<{ extractDir: string; manifestPath: string; releaseExtractDir: () => void }> {
    const mergedSignal = input.signal
      ? AbortSignal.any([input.signal, this.cacheGcAbortController.signal])
      : this.cacheGcAbortController.signal
    const extractDir = resolveCacheExtractDir(this.bundleCacheDir, input.dirName)
    const manifestPath = path.join(extractDir, 'manifest.json')
    const releaseExtractDir = this.retainActiveExtractDir(extractDir)
    try {
      await this.withPullDestinationLock(extractDir, async () => {
        if (this.closed || mergedSignal.aborted) {
          throw new Error('运行时已关闭或请求已取消')
        }
        const exists = await fsp.access(manifestPath).then(() => true, () => false)
        if (exists) {
          void touchCacheDirectoryAsync(extractDir)
          this.scheduleCachePruneAfterOpen(false)
          return
        }
        const response = await this.fetchImpl(input.artifactUrl, {
          method: 'GET',
          headers: input.artifactHeaders ?? {},
          signal: mergedSignal,
        })
        if (!response.ok) {
          throw new Error(`${input.downloadErrorLabel}（HTTP ${response.status}）`)
        }
        const zipBuffer = Buffer.from(await response.arrayBuffer())
        if (sha256Hex(zipBuffer) !== input.artifactSha256) {
          throw new Error(input.shaErrorLabel)
        }
        if (this.closed || mergedSignal.aborted) {
          throw new Error('运行时已关闭或请求已取消，已放弃写入缓存')
        }
        await fsp.mkdir(this.bundleCacheDir, { recursive: true })
        const stagingDir = path.join(this.bundleCacheDir, `.arkme-miniapp-cache-${randomBytes(6).toString('hex')}`)
        try {
          extractMiniAppZipSafely(zipBuffer, stagingDir)
          if (this.closed || mergedSignal.aborted) {
            throw new Error('运行时已关闭或请求已取消，已放弃发布缓存')
          }
          await this.trackDirMutation(async () => {
            if (this.closed || mergedSignal.aborted) {
              throw new Error('运行时已关闭或请求已取消，已放弃发布缓存')
            }
            await fsp.rm(extractDir, { recursive: true, force: true })
            if (this.closed || mergedSignal.aborted) {
              throw new Error('运行时已关闭或请求已取消，已放弃发布缓存')
            }
            await fsp.rename(stagingDir, extractDir)
          })
          // Schedule GC immediately on publish so cancels before registerSession still converge to quota.
          this.scheduleCachePruneAfterOpen(true)
        } catch (error) {
          await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
          throw error
        }
      })
      return { extractDir, manifestPath, releaseExtractDir }
    } catch (error) {
      releaseExtractDir()
      throw error
    }
  }

  private touchSession(sessionId: string, session: DesktopMiniAppSessionInternal): void {
    if (this.sessions.get(sessionId) !== session) return
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, session)
  }

  destroySession(sessionId: string): { destroyed: boolean } {
    const trimmed = sessionId.trim()
    const session = this.sessions.get(trimmed)
    if (!session) return { destroyed: false }
    session.destroyed = true
    try { session.lifecycleController.abort(new Error('session_destroyed')) } catch { /* ignore */ }
    this.finalizeOpenActivities(session)
    for (const visitId of [...session.activeVisits.keys()]) {
      this.closeSession({ sessionId: trimmed, visitId })
    }
    this.clearSessionAvatarCaches(session)
    for (const controller of session.archiveMediaControllers) {
      try { controller.abort(new Error('session_destroyed')) } catch { /* ignore */ }
    }
    session.archiveMediaControllers.clear()
    for (const [token, pending] of this.pendingConfirmations.entries()) {
      if (pending.sessionId === trimmed) {
        this.pendingConfirmations.delete(token)
      }
    }
    this.lastSurfaceRefreshAtBySession.delete(trimmed)
    this.sessions.delete(trimmed)
    if (this.latestSessionId === trimmed) {
      this.latestSessionId = undefined
    }
    this.notifyCacheProtectionReleased()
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
    if (!this.persistGrantsToDisk) {
      this.persistedGrantsLoaded = true
      return
    }
    const filePath = this.grantsStorePath()
    let stat: { mtimeMs: number; size: number } | undefined
    try {
      stat = statSync(filePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        if (this.persistedGrantsLoaded && this.persistedGrantsMtimeMs !== -1) {
          this.persistedGrants.clear()
        }
        this.persistedGrantsLoaded = true
        this.persistedGrantsMtimeMs = -1
        this.persistedGrantsSize = -1
        return
      }
      return
    }
    if (
      this.persistedGrantsLoaded &&
      stat.mtimeMs === this.persistedGrantsMtimeMs &&
      stat.size === this.persistedGrantsSize
    ) {
      return
    }
    this.persistedGrantsLoaded = true
    this.persistedGrantsMtimeMs = stat.mtimeMs
    this.persistedGrantsSize = stat.size
    this.persistedGrants.clear()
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
        const declaredRequiredScopes = Array.isArray(rec.declaredRequiredScopes)
          ? Array.from(
              new Set(
                rec.declaredRequiredScopes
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
          ...(declaredRequiredScopes !== undefined ? { declaredRequiredScopes } : {}),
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
      const stat = statSync(filePath)
      this.persistedGrantsMtimeMs = stat.mtimeMs
      this.persistedGrantsSize = stat.size
    } catch {
      // Non-fatal: in-memory grant cache still protects current process reopens
    }
  }

  private recoverLegacyManifestScopes(
    saved: PersistedDesktopGrantRecord,
  ): { declaredScopes: string[]; declaredRequiredScopes: string[] } | undefined {
    if (!this.persistGrantsToDisk) return undefined
    const shaPrefix = saved.webSha256.slice(0, 12)
    if (!shaPrefix || !MINIAPP_ID_RE.test(saved.extensionId) || !/^[0-9A-Za-z._-]+$/.test(saved.version)) {
      return undefined
    }
    const candidateBaseDirs = this.bundleCacheDir === this.cacheDir
      ? [path.resolve(this.cacheDir)]
      : [path.resolve(this.bundleCacheDir), path.resolve(this.cacheDir)]
    let cachedManifestPath: string | undefined
    for (const baseDir of candidateBaseDirs) {
      const candidate = path.resolve(baseDir, `${saved.extensionId}-${saved.version}-${shaPrefix}`, 'manifest.json')
      if (candidate.startsWith(`${baseDir}${path.sep}`) && existsSync(candidate)) {
        cachedManifestPath = candidate
        break
      }
    }
    if (!cachedManifestPath) {
      return undefined
    }
    try {
      const parsed = JSON.parse(readFileSync(cachedManifestPath, 'utf8')) as { permissions?: unknown }
      if (!Array.isArray(parsed.permissions)) return { declaredScopes: [], declaredRequiredScopes: [] }
      const declared = new Set<string>()
      const required = new Set<string>()
      for (const p of parsed.permissions) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue
        const scope = String((p as { scope?: unknown }).scope ?? '').trim()
        if (!scope) continue
        declared.add(scope)
        if ((p as { required?: unknown }).required === true) required.add(scope)
      }
      return {
        declaredScopes: Array.from(declared),
        declaredRequiredScopes: Array.from(required),
      }
    } catch {
      return undefined
    }
  }

  private recoverLegacyDeclaredScopes(saved: PersistedDesktopGrantRecord): string[] | undefined {
    return this.recoverLegacyManifestScopes(saved)?.declaredScopes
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
    let resolvedPrevRequired = saved.declaredRequiredScopes
    if (resolvedPrevDeclared === undefined || resolvedPrevRequired === undefined) {
      if (exactPackageMatch) {
        const nextDeclared = resolvedPrevDeclared ?? Array.from(declaredScopes)
        const nextRequired = resolvedPrevRequired ?? normalizedPermissions.filter((p) => p.required).map((p) => p.scope)
        resolvedPrevDeclared = nextDeclared
        resolvedPrevRequired = nextRequired
        this.savePersistedGrant({
          ...saved,
          declaredScopes: nextDeclared,
          declaredRequiredScopes: nextRequired,
        })
      } else {
        const recovered = this.recoverLegacyManifestScopes(saved)
        if (resolvedPrevDeclared === undefined) resolvedPrevDeclared = recovered?.declaredScopes
        if (resolvedPrevRequired === undefined) resolvedPrevRequired = recovered?.declaredRequiredScopes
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

  private static parseGrantInputs(raw: unknown, strict = false): DesktopMiniAppGrantInput[] | null {
    if (!Array.isArray(raw)) return strict ? null : []
    const grants: DesktopMiniAppGrantInput[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        if (strict) return null
        continue
      }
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
      if (!scope || !range) {
        if (strict) return null
        continue
      }
      const allowedTopics = Array.isArray(g.allowed_topic_uids)
        ? g.allowed_topic_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : undefined
      const allowedTeamIds = range === 'selected_teams' ? sanitizeAllowedTeamIds(g.allowed_team_ids) : undefined
      if (range === 'selected_teams' && !allowedTeamIds) {
        if (strict) return null
        continue
      }
      const allowedChatUids = range === 'selected_chats' ? sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids) : undefined
      if (range === 'selected_chats' && !allowedChatUids) {
        if (strict) return null
        continue
      }
      grants.push({
        scope,
        range,
        ...(range === 'topics' && allowedTopics && allowedTopics.length > 0 ? { allowed_topic_uids: allowedTopics } : {}),
        ...(range === 'selected_teams' && allowedTeamIds ? { allowed_team_ids: allowedTeamIds } : {}),
        ...(range === 'selected_chats' && allowedChatUids ? { allowed_chat_session_uids: allowedChatUids } : {}),
      })
    }
    return grants
  }

  private static isGrantNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const e = error as { code?: unknown; httpStatus?: unknown; upstreamStatus?: unknown; status?: unknown; statusCode?: unknown }
    const code = typeof e.code === 'string' ? e.code.trim().toLowerCase() : ''
    if (code === 'grant_not_found' || code === 'not_found' || code === 'arkme-code-404') return true
    const status = Number(e.upstreamStatus ?? e.status ?? e.statusCode ?? e.httpStatus ?? 0)
    return status === 404
  }

  private static isGrantConflictError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const e = error as { code?: unknown; httpStatus?: unknown; upstreamStatus?: unknown; status?: unknown; statusCode?: unknown }
    const code = typeof e.code === 'string' ? e.code.trim().toLowerCase() : ''
    if (code === 'grant_conflict') return true
    const status = Number(e.upstreamStatus ?? e.status ?? e.statusCode ?? e.httpStatus ?? 0)
    return status === 409
  }

  private static extractNextCloudGrantRevision(writeRes: unknown, expectedGrantRevision: number): number {
    if (
      writeRes
      && typeof writeRes === 'object'
      && !Array.isArray(writeRes)
      && typeof (writeRes as { grant_revision?: unknown }).grant_revision === 'number'
      && Number.isSafeInteger((writeRes as { grant_revision: number }).grant_revision)
      && (writeRes as { grant_revision: number }).grant_revision >= 0
    ) {
      return (writeRes as { grant_revision: number }).grant_revision
    }
    return expectedGrantRevision < 0 ? 1 : expectedGrantRevision + 1
  }

  /**
   * Projects authoritative cloud grants into Desktop's view while preserving explicit local
   * opt-outs of `activity:write` (the backend may auto-fill baseline `activity:write`).
   */
  private static doesCloudGrantMatchSessionArtifact(
    cloudAuth: Pick<PersistedDesktopGrantRecord, 'version' | 'webSha256'>,
    session: Pick<DesktopMiniAppSessionInternal, 'version' | 'webSha256'>,
  ): boolean {
    const cloudVersion = cloudAuth.version.trim()
    const cloudSha = cloudAuth.webSha256.trim().toLowerCase()
    if (cloudVersion === '' && cloudSha === '') return true
    if (cloudVersion !== '' && cloudVersion !== session.version) return false
    if (cloudSha !== '' && cloudSha !== session.webSha256.toLowerCase()) return false
    return true
  }

  private static canSessionWriteOverCloudArtifact(
    cloudAuth: Pick<PersistedDesktopGrantRecord, 'version' | 'webSha256'> | undefined,
    target: Pick<DesktopMiniAppSessionInternal, 'version' | 'webSha256'>,
    allowForwardUpgrade: boolean,
  ): boolean {
    if (!cloudAuth) return true
    if (ArkmeDesktopMiniAppRuntime.doesCloudGrantMatchSessionArtifact(cloudAuth, target)) {
      return true
    }
    if (!allowForwardUpgrade) return false
    const cloudVersion = cloudAuth.version.trim()
    return cloudVersion !== ''
      && semver.valid(target.version) !== null
      && semver.valid(cloudVersion) !== null
      && semver.gt(target.version, cloudVersion)
  }

  private static clearSingleCardPlan(session: DesktopMiniAppSessionInternal): void {
    if (session.openPlanMode === 'single_card') {
      session.openPlanMode = 'legacy'
    } else if (session.openPlanMode === 'one_time_social') {
      if (session.permissions.length > 0) {
        session.openPlanMode = 'legacy'
      } else {
        session.singleCardBaseGrants = []
        return
      }
    }
    delete session.singleCardSummary
    delete session.singleCardUsesAI
    delete session.singleCardHasHighSensitivity
    delete session.singleCardDeferredScopes
    delete session.singleCardBaseGrants
    delete session.singleCardPickerScopes
  }

  private resolveLocalDeclaredScopes(saved: PersistedDesktopGrantRecord | undefined): string[] | undefined {
    if (!saved) return undefined
    return saved.declaredScopes ?? this.recoverLegacyDeclaredScopes(saved)
  }

  private resolveLocalDeclaredRequiredScopes(saved: PersistedDesktopGrantRecord | undefined): string[] | undefined {
    if (!saved) return undefined
    return saved.declaredRequiredScopes ?? this.recoverLegacyManifestScopes(saved)?.declaredRequiredScopes
  }

  private projectCloudGrantsForDesktop(
    cloudGrants: readonly DesktopMiniAppGrantInput[],
    localPriorSaved: PersistedDesktopGrantRecord | undefined,
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions'],
    installationId: string,
    extensionId: string,
  ): { all: DesktopMiniAppGrantInput[]; forSession: DesktopMiniAppGrantInput[]; localOptedOutActivity: boolean } {
    const localEffectiveDeclared = localPriorSaved
      && localPriorSaved.installationId === installationId
      && localPriorSaved.extensionId === extensionId
      ? this.resolveLocalDeclaredScopes(localPriorSaved)
      : undefined
    const localOptedOutActivity = Boolean(
      localPriorSaved
      && Array.isArray(localEffectiveDeclared)
      && localEffectiveDeclared.includes('activity:write')
      && !localPriorSaved.grants.some((g) => g.scope === 'activity:write'),
    )
    const all = cloudGrants
      .filter((g) => !(localOptedOutActivity && g.scope === 'activity:write'))
      .map((g) => cloneWireGrant(g))
    const declaredSet = new Set(normalizedPermissions.map((p) => p.scope))
    const forSession = all.filter((g) => declaredSet.has(g.scope)).map((g) => cloneWireGrant(g))
    return { all, forSession, localOptedOutActivity }
  }

  private static canonicalGrantsKey(grants: readonly DesktopMiniAppGrantInput[]): string {
    return stableCanonicalJson(
      [...grants]
        .map((g) => ({
          scope: g.scope,
          range: g.range,
          ...(g.allowed_team_ids ? { allowed_team_ids: [...g.allowed_team_ids].sort((a, b) => a - b) } : {}),
          ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids].sort() } : {}),
          ...(g.allowed_chat_session_uids ? { allowed_chat_session_uids: [...g.allowed_chat_session_uids].sort() } : {}),
        }))
        .sort((a, b) => (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0)),
    )
  }

  private static buildToggledGrants(
    session: DesktopMiniAppSessionInternal,
    declaredByScope: ReadonlyMap<string, DesktopMiniAppSessionSummary['permissions'][number]>,
    toggle: { scope: string; enabled: boolean; range?: DesktopMiniAppGrantInput['range']; allowed_team_ids?: number[] },
    baseGrants: readonly DesktopMiniAppGrantInput[],
  ): DesktopMiniAppGrantInput[] {
    const targetScope = String(toggle.scope ?? '').trim()
    const targetPerm = declaredByScope.get(targetScope)
    if (!targetPerm) {
      throw new Error(`权限 ${targetScope} 未在小程序 manifest.json 中声明`)
    }
    if (targetPerm.required && !toggle.enabled) {
      throw new Error(`必需权限 ${targetScope} 不可关闭`)
    }
    const authByScope = new Map(baseGrants.map((g) => [g.scope, g]))
    const out: DesktopMiniAppGrantInput[] = []
    for (const p of session.permissions) {
      const isTarget = p.scope === targetScope
      const existing = authByScope.get(p.scope)
      if (!isTarget) {
        if (existing !== undefined) {
          out.push(cloneWireGrant(existing))
        }
        continue
      }
      if (!toggle.enabled) continue
      if (isDesktopTeamRangeGrantScope(p.scope)) {
        if (toggle.range === 'all') {
          out.push({ scope: p.scope, range: 'all' })
          continue
        }
        if (toggle.range === 'selected_teams') {
          const teamIds = sanitizeAllowedTeamIds(toggle.allowed_team_ids)
          if (!teamIds) {
            throw new Error(`${p.scope} 使用 range="selected_teams" 时必须提供 1..200 个合法正整数 allowed_team_ids`)
          }
          out.push({ scope: p.scope, range: 'selected_teams', allowed_team_ids: teamIds })
          continue
        }
        if (existing !== undefined) {
          out.push(cloneWireGrant(existing))
          continue
        }
        if (p.default_range === 'all') {
          out.push({ scope: p.scope, range: 'all' })
        } else {
          throw new Error(`开启 ${p.scope} 权限前请先选择授权团队`)
        }
        continue
      }
      if (existing !== undefined) {
        out.push(cloneWireGrant(existing))
        continue
      }
      const range: 'created_by_app' | 'all' | 'room' | 'conversation' =
        p.scope === 'room:session' || p.scope === 'room:state'
          ? 'room'
          : p.scope === 'conversation:mount' || p.scope === 'conversation:state'
            ? 'conversation'
            : (isDesktopAllOnlyGrantScope(p.scope) || p.default_range === 'all' ? 'all' : 'created_by_app')
      out.push({ scope: p.scope, range })
    }
    return out
  }

  private static validateSanitizedGrantInvariants(
    session: DesktopMiniAppSessionInternal,
    sanitized: DesktopMiniAppGrantInput[],
    isStrictScopeReductionToggle: boolean,
  ): void {
    const sanitizedIntakeRead = sanitized.find((g) => g.scope === 'team_intake:read')
    if (
      sanitized.some((g) => g.scope === 'team_intake:write' || g.scope === 'team_intake:manage')
      && !sanitizedIntakeRead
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
    if (!isStrictScopeReductionToggle && hasDesktopCrossBoundaryCoexistenceConflict(sanitized.map((g) => g.scope))) {
      throw new Error('miniapp_cross_boundary_permission_conflict: 跨边界权限不可与个人数据权限同时授予，请先关闭其中一侧权限')
    }
  }

  private refreshSessionFromCloudConflict(
    session: DesktopMiniAppSessionInternal,
    localPriorForCloud: PersistedDesktopGrantRecord | undefined,
    currentRevision: number,
    latest:
      | { ok: true; exists: false; revoked: false; grantRevision: -1; authoritativePrior: undefined; recoveredPriorDeclared: undefined; priorUnknown: false }
      | { ok: true; exists: true; revoked: true; grantRevision: number; authoritativePrior: undefined; recoveredPriorDeclared: undefined; priorUnknown: true }
      | { ok: true; exists: true; revoked: false; grantRevision: number; authoritativePrior: PersistedDesktopGrantRecord; recoveredPriorDeclared?: string[]; recoveredPriorRequiredDeclared?: string[]; priorUnknown: boolean }
      | { ok: false },
  ): never {
    this.grantRevisions.set(session.installationId, currentRevision + 1)
    if (!latest.ok) {
      delete session.cloudGrantRevision
    } else {
      const refreshedDeclaredBase = latest.recoveredPriorDeclared ?? localPriorForCloud?.declaredScopes ?? session.previouslyDeclaredScopes ?? []
      if (latest.revoked || !latest.exists) {
        if (latest.revoked) {
          delete session.cloudGrantRevision
          ArkmeDesktopMiniAppRuntime.clearSingleCardPlan(session)
        } else {
          session.cloudGrantRevision = latest.grantRevision
        }
        session.grantedPermissions = []
        session.grantsConfirmed = false
        if (!this.hasActivityWriteGrant(session)) this.discardTrackedActivities(session)
        this.syncSiblingSessionGrants(
          session.sessionId,
          session.installationId,
          session.extensionId,
          session.version,
          session.webSha256,
          [],
          refreshedDeclaredBase,
          latest.priorUnknown,
          session.permissions,
          latest.revoked ? undefined : latest.grantRevision,
        )
      } else {
        const cloudAuth = latest.authoritativePrior
        const projected = this.projectCloudGrantsForDesktop(
          cloudAuth.grants,
          localPriorForCloud,
          session.permissions,
          session.installationId,
          session.extensionId,
        )
        const preservedDeclared = projected.localOptedOutActivity
          ? Array.from(new Set([...refreshedDeclaredBase, 'activity:write']))
          : refreshedDeclaredBase
        const filteredScopes = new Set(projected.forSession.map((g) => g.scope))
        const allRequiredSatisfied = !hasDesktopCrossBoundaryCoexistenceConflict(filteredScopes)
          && session.permissions.every(
            (p) => !p.required || filteredScopes.has(p.scope) || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope),
          )
        const exactMatch = ArkmeDesktopMiniAppRuntime.doesCloudGrantMatchSessionArtifact(cloudAuth, session)
        const canWriteOver = ArkmeDesktopMiniAppRuntime.canSessionWriteOverCloudArtifact(cloudAuth, session, !exactMatch)
        if (canWriteOver) {
          session.cloudGrantRevision = latest.grantRevision
        } else {
          delete session.cloudGrantRevision
        }
        ArkmeDesktopMiniAppRuntime.clearSingleCardPlan(session)
        session.grantedPermissions = projected.forSession
        session.grantsConfirmed = exactMatch && allRequiredSatisfied
        session.previouslyDeclaredScopes = preservedDeclared
        if (latest.priorUnknown) {
          session.priorDeclaredScopesUnknown = true
        } else {
          delete session.priorDeclaredScopesUnknown
        }
        if (!this.hasActivityWriteGrant(session)) this.discardTrackedActivities(session)
        this.savePersistedGrant({
          installationId: session.installationId,
          extensionId: session.extensionId,
          version: cloudAuth.version || session.version,
          webSha256: cloudAuth.webSha256 || session.webSha256.toLowerCase(),
          grants: projected.all,
          ...(preservedDeclared.length > 0 ? { declaredScopes: preservedDeclared } : {}),
          ...(latest.recoveredPriorRequiredDeclared !== undefined ? { declaredRequiredScopes: latest.recoveredPriorRequiredDeclared } : {}),
          ...(latest.priorUnknown ? { declaredScopesIncomplete: true } : {}),
          updatedAt: Date.now(),
        })
        this.syncSiblingSessionGrants(
          session.sessionId,
          session.installationId,
          session.extensionId,
          cloudAuth.version || session.version,
          cloudAuth.webSha256 || session.webSha256,
          projected.all,
          preservedDeclared,
          latest.priorUnknown,
          session.permissions,
          latest.grantRevision,
        )
      }
    }
    throw Object.assign(
      new Error('grant_conflict: 该小程序权限已在其他设备或窗口更新，已刷新为最新权限状态，请确认后再提交'),
      { code: 'grant_conflict', status: 409 },
    )
  }

  /**
   * Reads the authoritative cloud grant state and revision via `/api/v1/miniapps/grants/get`.
   * Explicit 404 maps to `grantRevision = -1` (create-only CAS). Legacy active records that
   * omit `grant_revision` (must carry `extension_id`, array `grants`, and `revoked !== true`)
   * map to `0`. Non-grant payloads (e.g. `{ ok: true }`) fail closed.
   */
  private async fetchCloudGrantState(
    installationId: string,
    extensionId: string,
    localPriorSaved: PersistedDesktopGrantRecord | undefined,
    signal?: AbortSignal,
  ): Promise<
    | {
        ok: true
        exists: false
        revoked: false
        grantRevision: -1
        authoritativePrior: undefined
        recoveredPriorDeclared: undefined
        priorUnknown: false
      }
    | {
        ok: true
        exists: true
        revoked: true
        grantRevision: number
        authoritativePrior: undefined
        recoveredPriorDeclared: undefined
        priorUnknown: true
      }
    | {
        ok: true
        exists: true
        revoked: false
        grantRevision: number
        authoritativePrior: PersistedDesktopGrantRecord
        recoveredPriorDeclared?: string[]
        recoveredPriorRequiredDeclared?: string[]
        priorUnknown: boolean
      }
    | { ok: false }
  > {
    try {
      const cloud = await this.options.extensionPost<{
        extension_id?: unknown
        grant_revision?: unknown
        revoked?: unknown
        version?: unknown
        web_sha256?: unknown
        grants?: unknown
      }>(
        '/api/v1/miniapps/grants/get',
        {
          installation_id: installationId,
          extension_id: extensionId,
        },
        signal,
      )
      if (!cloud || typeof cloud !== 'object' || Array.isArray(cloud)) {
        return { ok: false }
      }
      let grantRevision: number
      if (typeof cloud.grant_revision === 'number' && Number.isSafeInteger(cloud.grant_revision) && cloud.grant_revision >= 0) {
        grantRevision = cloud.grant_revision
      } else if (
        cloud.grant_revision === undefined
        && typeof cloud.extension_id === 'string'
        && cloud.extension_id.trim() !== ''
        && Array.isArray(cloud.grants)
        && cloud.revoked !== true
      ) {
        grantRevision = 0
      } else {
        return { ok: false }
      }
      if (cloud.revoked === true) {
        return {
          ok: true,
          exists: true,
          revoked: true,
          grantRevision,
          authoritativePrior: undefined,
          recoveredPriorDeclared: undefined,
          priorUnknown: true,
        }
      }
      const cloudGrants = ArkmeDesktopMiniAppRuntime.parseGrantInputs(cloud.grants, true)
      if (!cloudGrants) {
        return { ok: false }
      }
      const cloudVersion = typeof cloud.version === 'string' ? cloud.version.trim() : ''
      const cloudWebSha256 = typeof cloud.web_sha256 === 'string' ? cloud.web_sha256.trim().toLowerCase() : ''

      const localMatchesCloudArtifactExact = Boolean(
        localPriorSaved
        && localPriorSaved.installationId === installationId
        && localPriorSaved.extensionId === extensionId
        && cloudVersion !== ''
        && cloudWebSha256 !== ''
        && localPriorSaved.version === cloudVersion
        && localPriorSaved.webSha256.toLowerCase() === cloudWebSha256,
      )
      const localMatchesCloudArtifactForDeclared = Boolean(
        localMatchesCloudArtifactExact
        && localPriorSaved?.declaredScopesIncomplete !== true,
      )
      const localDeclared = localMatchesCloudArtifactForDeclared && localPriorSaved
        ? this.resolveLocalDeclaredScopes(localPriorSaved)
        : undefined
      // `declaredRequiredScopes` is an exact per-artifact snapshot, never masked by cumulative `declaredScopesIncomplete`.
      const localRequiredDeclared = localMatchesCloudArtifactExact && localPriorSaved
        ? this.resolveLocalDeclaredRequiredScopes(localPriorSaved)
        : undefined
      const hasLocalDeclared = Array.isArray(localDeclared) && localDeclared.length > 0
      const recoveredPriorDeclared = hasLocalDeclared ? localDeclared : undefined
      const recoveredPriorRequiredDeclared = Array.isArray(localRequiredDeclared)
        ? localRequiredDeclared
        : undefined
      const priorUnknown = !hasLocalDeclared
      const authoritativePrior: PersistedDesktopGrantRecord = {
        installationId,
        extensionId,
        version: cloudVersion,
        webSha256: cloudWebSha256,
        grants: cloudGrants,
        ...(recoveredPriorDeclared ? { declaredScopes: recoveredPriorDeclared } : {}),
        ...(recoveredPriorRequiredDeclared !== undefined ? { declaredRequiredScopes: recoveredPriorRequiredDeclared } : {}),
        ...(priorUnknown ? { declaredScopesIncomplete: true } : {}),
        updatedAt: Date.now(),
      }
      return {
        ok: true,
        exists: true,
        revoked: false,
        grantRevision,
        authoritativePrior,
        ...(recoveredPriorDeclared ? { recoveredPriorDeclared } : {}),
        ...(recoveredPriorRequiredDeclared !== undefined ? { recoveredPriorRequiredDeclared } : {}),
        priorUnknown,
      }
    } catch (error) {
      if (!ArkmeDesktopMiniAppRuntime.isGrantNotFoundError(error)) {
        return { ok: false }
      }
      return {
        ok: true,
        exists: false,
        revoked: false,
        grantRevision: -1,
        authoritativePrior: undefined,
        recoveredPriorDeclared: undefined,
        priorUnknown: false,
      }
    }
  }

  /**
   * Fetches the authoritative cloud grant record before any silent auto-grant upgrade
   * and writes back via CAS (`/grants/upsert-conditional`) so a fresh device or cleared
   * local cache can never widen a narrowed grant or overwrite a revocation/concurrent edit.
   */
  private async tryAutoGrantWithCloudCas(input: {
    installationId: string
    extensionId: string
    version: string
    webSha256: string
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
    shareRef?: string
    signal?: AbortSignal
    resolveAutoGrants: (ctx: {
      authoritativePrior?: PersistedDesktopGrantRecord
      recoveredPriorDeclared?: string[]
      recoveredPriorRequiredDeclared?: string[]
      priorUnknown: boolean
    }) => {
      autoGrants: DesktopMiniAppGrantInput[]
      grantMode?: string
    } | {
      autoGrants: null
      fallbackPlan?: VerifiedDesktopOpenPolicyPlan
    }
  }): Promise<
    | {
        ok: true
        autoGrants: DesktopMiniAppGrantInput[]
        cumulativeDeclaredScopes: string[]
        stillIncomplete: boolean
        cloudGrantRevision: number
      }
    | { ok: false; fallbackPlan?: VerifiedDesktopOpenPolicyPlan }
  > {
    this.ensurePersistedGrantsLoaded()
    const currentRevision = this.currentGrantRevision(input.installationId)
    const localPriorSaved = this.persistedGrants.get(input.installationId)

    const cloudState = await this.fetchCloudGrantState(
      input.installationId,
      input.extensionId,
      localPriorSaved,
      input.signal,
    )
    if (!cloudState.ok || cloudState.revoked) {
      return { ok: false }
    }
    if (
      cloudState.exists
      && cloudState.authoritativePrior
      && !ArkmeDesktopMiniAppRuntime.canSessionWriteOverCloudArtifact(cloudState.authoritativePrior, input, true)
    ) {
      return { ok: false }
    }
    const expectedGrantRevision = cloudState.grantRevision
    let authoritativePrior = cloudState.authoritativePrior
    const recoveredPriorDeclared = cloudState.recoveredPriorDeclared
    const recoveredPriorRequiredDeclared = cloudState.exists ? cloudState.recoveredPriorRequiredDeclared : undefined
    const priorUnknown = cloudState.priorUnknown
    let localOptedOutActivity = false
    if (authoritativePrior) {
      const projected = this.projectCloudGrantsForDesktop(
        authoritativePrior.grants,
        localPriorSaved,
        input.normalizedPermissions,
        input.installationId,
        input.extensionId,
      )
      localOptedOutActivity = projected.localOptedOutActivity
      authoritativePrior = {
        ...authoritativePrior,
        grants: projected.all,
      }
    }

    const decision = input.resolveAutoGrants({
      ...(authoritativePrior ? { authoritativePrior } : {}),
      ...(recoveredPriorDeclared ? { recoveredPriorDeclared } : {}),
      ...(recoveredPriorRequiredDeclared !== undefined ? { recoveredPriorRequiredDeclared } : {}),
      priorUnknown,
    })
    if (decision.autoGrants === null) {
      return { ok: false, ...(decision.fallbackPlan ? { fallbackPlan: decision.fallbackPlan } : {}) }
    }

    let writeRes: unknown
    try {
      writeRes = await this.options.extensionPost(
        '/api/v1/miniapps/grants/upsert-conditional',
        {
          installation_id: input.installationId,
          extension_id: input.extensionId,
          version: input.version,
          web_sha256: input.webSha256,
          grants: decision.autoGrants,
          expected_grant_revision: expectedGrantRevision,
          ...(decision.grantMode ? { grant_mode: decision.grantMode } : {}),
          ...(input.shareRef ? { share_ref: input.shareRef } : {}),
        },
        input.signal,
      )
    } catch {
      // CAS conflict (409 grant_conflict) or upstream failure: fail closed to explicit consent.
      return { ok: false }
    }

    const nextCloudRev = ArkmeDesktopMiniAppRuntime.extractNextCloudGrantRevision(writeRes, expectedGrantRevision)
    const cumulativeDeclaredScopes = Array.from(
      new Set([
        ...(recoveredPriorDeclared ?? []),
        ...(localOptedOutActivity ? ['activity:write'] : []),
        ...input.normalizedPermissions.map((p) => p.scope),
      ]),
    )
    const stillIncomplete = priorUnknown
    this.grantRevisions.set(input.installationId, currentRevision + 1)
    this.savePersistedGrant({
      installationId: input.installationId,
      extensionId: input.extensionId,
      version: input.version,
      webSha256: input.webSha256.toLowerCase(),
      grants: decision.autoGrants.map((g) => cloneWireGrant(g)),
      declaredScopes: cumulativeDeclaredScopes,
      declaredRequiredScopes: input.normalizedPermissions.filter((p) => p.required).map((p) => p.scope),
      ...(stillIncomplete ? { declaredScopesIncomplete: true } : {}),
      updatedAt: Date.now(),
    })
    this.syncSiblingSessionGrants(
      '',
      input.installationId,
      input.extensionId,
      input.version,
      input.webSha256,
      decision.autoGrants,
      cumulativeDeclaredScopes,
      stillIncomplete,
      input.normalizedPermissions,
      nextCloudRev,
    )
    return {
      ok: true,
      autoGrants: decision.autoGrants,
      cumulativeDeclaredScopes,
      stillIncomplete,
      cloudGrantRevision: nextCloudRev,
    }
  }

  private static systemCloudGrantWriteSeqKey(installationId: string, version: string, webSha256: string): string {
    return `${installationId}\0${version.trim()}\0${webSha256.trim().toLowerCase()}`
  }

  private getSystemCloudGrantWriteSeq(installationId: string, version: string, webSha256: string): number {
    return this.systemCloudGrantWriteSeq.get(
      ArkmeDesktopMiniAppRuntime.systemCloudGrantWriteSeqKey(installationId, version, webSha256),
    ) ?? 0
  }

  /**
   * Ensures a cryptographically verified `trust_tier="system"` cloud MiniApp (such as `mail` or `contacts`,
   * whose `mp.data.*` calls are authorized by `jotmo-extension-publish` `RuntimeAuthorize` against the
   * cloud installation grant table) has an active, artifact-matching cloud grant record before invoking
   * `runtimeInvoke`. Preserves user opt-outs of optional scopes (e.g. `activity:write`) while guaranteeing
   * required system scopes are always granted with `range="all"`. Never overwrites a newer or divergent
   * non-forward cloud artifact revision.
   */
  private async syncVerifiedSystemCloudGrants(input: {
    installationId: string
    extensionId: string
    version: string
    webSha256: string
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
    privacyTier?: MiniAppPrivacyTier
    shareRef?: string
    fallbackGrants?: readonly DesktopMiniAppGrantInput[]
    signal?: AbortSignal
  }): Promise<{
    grantedPermissions: DesktopMiniAppGrantInput[]
    cloudGrantRevision: number
    cumulativeDeclaredScopes: string[]
    stillIncomplete: boolean
    wroteCloudGrant: boolean
    localStateChanged: boolean
  }> {
    return await this.withInstallationGrantLock(input.installationId, async () =>
      await this.syncVerifiedSystemCloudGrantsUnlocked(input),
    )
  }

  private async syncVerifiedSystemCloudGrantsUnlocked(input: {
    installationId: string
    extensionId: string
    version: string
    webSha256: string
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
    privacyTier?: MiniAppPrivacyTier
    shareRef?: string
    fallbackGrants?: readonly DesktopMiniAppGrantInput[]
    signal?: AbortSignal
  }): Promise<{
    grantedPermissions: DesktopMiniAppGrantInput[]
    cloudGrantRevision: number
    cumulativeDeclaredScopes: string[]
    stillIncomplete: boolean
    wroteCloudGrant: boolean
    localStateChanged: boolean
  }> {
    this.ensurePersistedGrantsLoaded()
    const currentRevision = this.currentGrantRevision(input.installationId)
    const rawLocalPrior = this.persistedGrants.get(input.installationId)
    const localPriorSaved = rawLocalPrior?.extensionId === input.extensionId ? rawLocalPrior : undefined
    const declaredRequiredScopes = input.normalizedPermissions.filter((p) => p.required).map((p) => p.scope)
    const writeSeqKey = ArkmeDesktopMiniAppRuntime.systemCloudGrantWriteSeqKey(
      input.installationId,
      input.version,
      input.webSha256,
    )
    const computeDesiredSystemGrants = (
      priorGrants?: readonly DesktopMiniAppGrantInput[],
    ): DesktopMiniAppGrantInput[] => {
      if (priorGrants && priorGrants.length > 0) {
        const retained = priorGrants
          .filter((g) => input.normalizedPermissions.some((p) => p.scope === g.scope))
          .map((g): DesktopMiniAppGrantInput => (
            isDesktopAllOnlyGrantScope(g.scope)
              ? { scope: g.scope, range: 'all' }
              : cloneWireGrant(g)
          ))
        const grantedScopes = new Set(retained.map((g) => g.scope))
        const missingRequired = input.normalizedPermissions
          .filter((p) => p.required && !grantedScopes.has(p.scope))
          .map((p): DesktopMiniAppGrantInput => ({
            scope: p.scope,
            range: p.default_range === 'all' || isDesktopAllOnlyGrantScope(p.scope)
              ? 'all'
              : (p.default_range as DesktopMiniAppGrantInput['range']),
          }))
        return [...retained, ...missingRequired]
      }
      return input.normalizedPermissions.map((p): DesktopMiniAppGrantInput => ({
        scope: p.scope,
        range: p.default_range === 'all' || isDesktopAllOnlyGrantScope(p.scope)
          ? 'all'
          : (p.default_range as DesktopMiniAppGrantInput['range']),
      }))
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const cloudState = await this.fetchCloudGrantState(
        input.installationId,
        input.extensionId,
        localPriorSaved,
        input.signal,
      )
      if (!cloudState.ok) {
        throw new Error('无法读取云端系统组件权限状态，请稍后重试')
      }
      if (cloudState.revoked) {
        throw new Error('系统组件云端授权已被撤销，请重新登录后重试')
      }

      let desiredGrants: DesktopMiniAppGrantInput[]
      let expectedGrantRevision: number
      let localOptedOutActivity = false
      if (cloudState.exists && cloudState.authoritativePrior) {
        const projected = this.projectCloudGrantsForDesktop(
          cloudState.authoritativePrior.grants,
          localPriorSaved,
          input.normalizedPermissions,
          input.installationId,
          input.extensionId,
        )
        localOptedOutActivity = projected.localOptedOutActivity
        const artifactMatches = ArkmeDesktopMiniAppRuntime.doesCloudGrantMatchSessionArtifact(
          cloudState.authoritativePrior,
          { version: input.version, webSha256: input.webSha256 },
        )
        const allRequiredGranted = input.normalizedPermissions.every(
          (p) => !p.required || projected.forSession.some(
            (g) => g.scope === p.scope && (!isDesktopAllOnlyGrantScope(p.scope) || g.range === 'all'),
          ),
        )
        if (artifactMatches && allRequiredGranted) {
          const cumulativeDeclaredScopes = Array.from(
            new Set([
              ...(cloudState.recoveredPriorDeclared ?? []),
              ...(localOptedOutActivity ? ['activity:write'] : []),
              ...input.normalizedPermissions.map((p) => p.scope),
            ]),
          )
          const healedByConcurrentWrite = attempt > 0
          if (healedByConcurrentWrite) {
            this.systemCloudGrantWriteSeq.set(
              writeSeqKey,
              (this.systemCloudGrantWriteSeq.get(writeSeqKey) ?? 0) + 1,
            )
          }
          const localAlreadyMatches = Boolean(
            !healedByConcurrentWrite &&
            localPriorSaved &&
            localPriorSaved.version === input.version &&
            localPriorSaved.webSha256.toLowerCase() === input.webSha256.toLowerCase() &&
            ArkmeDesktopMiniAppRuntime.canonicalGrantsKey(localPriorSaved.grants) ===
              ArkmeDesktopMiniAppRuntime.canonicalGrantsKey(projected.forSession) &&
            Boolean(localPriorSaved.declaredScopesIncomplete) === Boolean(cloudState.priorUnknown),
          )
          if (!localAlreadyMatches) {
            this.grantRevisions.set(input.installationId, currentRevision + 1)
            this.savePersistedGrant({
              installationId: input.installationId,
              extensionId: input.extensionId,
              version: input.version,
              webSha256: input.webSha256.toLowerCase(),
              grants: projected.forSession.map((g) => cloneWireGrant(g)),
              declaredScopes: cumulativeDeclaredScopes,
              declaredRequiredScopes,
              ...(cloudState.priorUnknown ? { declaredScopesIncomplete: true } : {}),
              updatedAt: Date.now(),
            })
            this.syncSiblingSessionGrants(
              '',
              input.installationId,
              input.extensionId,
              input.version,
              input.webSha256,
              projected.forSession,
              cumulativeDeclaredScopes,
              cloudState.priorUnknown,
              input.normalizedPermissions,
              cloudState.grantRevision,
            )
          }
          return {
            grantedPermissions: projected.forSession,
            cloudGrantRevision: cloudState.grantRevision,
            cumulativeDeclaredScopes,
            stillIncomplete: cloudState.priorUnknown,
            wroteCloudGrant: healedByConcurrentWrite,
            localStateChanged: !localAlreadyMatches,
          }
        }
        // Fail closed against downgrading or overwriting a newer/divergent cloud artifact
        // (same forward-upgrade guard as `tryAutoGrantWithCloudCas`, preventing cross-window
        // CAS ping-pong between stale and upgraded sessions).
        if (
          !ArkmeDesktopMiniAppRuntime.canSessionWriteOverCloudArtifact(
            cloudState.authoritativePrior,
            { version: input.version, webSha256: input.webSha256 },
            true,
          )
        ) {
          throw new Error('云端系统组件授权已升级至新版本，请重新打开系统小程序以加载最新版本')
        }
        desiredGrants = computeDesiredSystemGrants(projected.all)
        expectedGrantRevision = cloudState.grantRevision
      } else {
        desiredGrants = computeDesiredSystemGrants(localPriorSaved?.grants ?? input.fallbackGrants)
        expectedGrantRevision = -1
      }

      const grantMode = computeDesktopEffectiveGrantMode(
        desiredGrants,
        input.normalizedPermissions,
        input.privacyTier,
      )
      let writeRes: unknown
      try {
        writeRes = await this.options.extensionPost(
          '/api/v1/miniapps/grants/upsert-conditional',
          {
            installation_id: input.installationId,
            extension_id: input.extensionId,
            version: input.version,
            web_sha256: input.webSha256.toLowerCase(),
            grants: desiredGrants,
            expected_grant_revision: expectedGrantRevision,
            ...(grantMode ? { grant_mode: grantMode } : {}),
            ...(input.shareRef ? { share_ref: input.shareRef } : {}),
          },
          input.signal,
        )
      } catch (err) {
        if (ArkmeDesktopMiniAppRuntime.isGrantConflictError(err)) {
          if (attempt === 0) continue
          throw new Error('同步系统组件云端授权冲突，请稍后重试')
        }
        throw err
      }

      const nextCloudRev = ArkmeDesktopMiniAppRuntime.extractNextCloudGrantRevision(
        writeRes,
        expectedGrantRevision,
      )
      const cumulativeDeclaredScopes = Array.from(
        new Set([
          ...(cloudState.recoveredPriorDeclared ?? []),
          ...(localOptedOutActivity ? ['activity:write'] : []),
          ...input.normalizedPermissions.map((p) => p.scope),
        ]),
      )
      const stillIncomplete = cloudState.priorUnknown
      this.grantRevisions.set(input.installationId, currentRevision + 1)
      this.systemCloudGrantWriteSeq.set(
        writeSeqKey,
        (this.systemCloudGrantWriteSeq.get(writeSeqKey) ?? 0) + 1,
      )
      this.savePersistedGrant({
        installationId: input.installationId,
        extensionId: input.extensionId,
        version: input.version,
        webSha256: input.webSha256.toLowerCase(),
        grants: desiredGrants.map((g) => cloneWireGrant(g)),
        declaredScopes: cumulativeDeclaredScopes,
        declaredRequiredScopes,
        ...(stillIncomplete ? { declaredScopesIncomplete: true } : {}),
        updatedAt: Date.now(),
      })
      this.syncSiblingSessionGrants(
        '',
        input.installationId,
        input.extensionId,
        input.version,
        input.webSha256,
        desiredGrants,
        cumulativeDeclaredScopes,
        stillIncomplete,
        input.normalizedPermissions,
        nextCloudRev,
      )
      return {
        grantedPermissions: desiredGrants,
        cloudGrantRevision: nextCloudRev,
        cumulativeDeclaredScopes,
        stillIncomplete,
        wroteCloudGrant: true,
        localStateChanged: true,
      }
    }
    throw new Error('同步系统组件云端授权冲突，请稍后重试')
  }

  async resyncVerifiedSystemCloudGrants(
    session: DesktopMiniAppSessionInternal,
    writeSeqBefore?: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (
      session.destroyed ||
      signal?.aborted ||
      session.trustTier !== 'system' ||
      (session.systemSlug !== 'mail' && session.systemSlug !== 'contacts') ||
      !MINIAPP_ID_RE.test(session.extensionId)
    ) {
      return false
    }
    return await this.withInstallationGrantLock(session.installationId, async () => {
      if (session.destroyed || signal?.aborted) {
        return false
      }
      if (
        typeof writeSeqBefore === 'number' &&
        this.getSystemCloudGrantWriteSeq(session.installationId, session.version, session.webSha256) > writeSeqBefore
      ) {
        return true
      }
      const synced = await this.syncVerifiedSystemCloudGrantsUnlocked({
        installationId: session.installationId,
        extensionId: session.extensionId,
        version: session.version,
        webSha256: session.webSha256,
        normalizedPermissions: session.permissions,
        fallbackGrants: session.grantedPermissions,
        ...(session.privacyTier ? { privacyTier: session.privacyTier } : {}),
        ...(session.shareRef ? { shareRef: session.shareRef } : {}),
        ...(signal ? { signal } : {}),
      })
      if (session.destroyed || signal?.aborted) {
        return false
      }
      if (synced.wroteCloudGrant || synced.localStateChanged) {
        session.grantedPermissions = synced.grantedPermissions.map((g) => cloneWireGrant(g))
        session.grantsConfirmed = true
        session.cloudGrantRevision = synced.cloudGrantRevision
        session.previouslyDeclaredScopes = [...synced.cumulativeDeclaredScopes]
        session.priorDeclaredScopesUnknown = synced.stillIncomplete
      }
      return synced.wroteCloudGrant
    })
  }

  private async handleIsolatedAssetRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await handleIsolatedAssetRequest(this.createBridgeHost(), req, res)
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
    this.closed = true
    this.cachePruneDeferred = false
    this.cachePruneDirty = false
    this.cacheGcAbortController.abort()
    for (const session of this.sessions.values()) {
      this.finalizeOpenActivities(session)
      for (const visitId of [...session.activeVisits.keys()]) {
        this.closeSession({ sessionId: session.sessionId, visitId })
      }
      session.pendingEarlyCloses.clear()
      this.clearSessionAvatarCaches(session)
    }
    this.localTeamCollections.clear()
    this.pendingConfirmations.clear()
    this.lastSurfaceRefreshAtBySession.clear()
    this.latestSessionId = undefined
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
    if (this.activeDirMutations.size > 0) {
      await Promise.allSettled([...this.activeDirMutations])
    }
    this.bundleCacheOwnerLease.release()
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
    this.touchSession(input.sessionId, session)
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

  getSessionSummary(sessionId: string): DesktopMiniAppSessionSummary | undefined {
    const session = this.sessions.get(sessionId)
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

    const validatedConversationContext = this.validateManifestConversationContext(manifest, input.conversationContext, extensionId)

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
    }, input.conversationContext ? { excludeFromLatest: true } : undefined)
  }

  async pullCloudBundle(input: {
    extensionId: string
    version?: string
    teamId?: number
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
      const pullTeamId = typeof input.teamId === 'number' && Number.isSafeInteger(input.teamId) && input.teamId > 0 ? input.teamId : undefined
      let resolved: ResolveInstallPayload
      try {
        resolved = await this.options.extensionPost<ResolveInstallPayload>(
          '/api/v1/extensions/resolve-install',
          {
            extension_id: extensionId,
            client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
            ...(pullTeamId !== undefined ? { team_id: pullTeamId } : {}),
            ...(input.version?.trim() ? { version: input.version.trim() } : {}),
          },
          input.signal,
        )
      } catch (resolveErr) {
        throw normalizeClientBridgeUpgradeError(resolveErr, { path: '/api/v1/extensions/resolve-install' })
      }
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

  private complianceScopeKey(userId: number): string {
    return `${this.options.environment ?? 'prod'}:${userId}`
  }

  getCachedComplianceState(userId: number): MiniAppFeatureStateResponse {
    if (userId <= 0) {
      return { enabled: true, policy: createDefaultMiniAppCompliancePolicy() }
    }
    const key = this.complianceScopeKey(userId)
    const mem = this.compliancePolicyCache.get(key)
    if (mem) return mem
    const persisted = this.localStorageManager.readCompliancePolicy(this.options.environment ?? 'prod', userId)
    if (persisted) {
      const state: MiniAppFeatureStateResponse = { enabled: true, policy: persisted }
      this.compliancePolicyCache.set(key, state)
      return state
    }
    return { enabled: true, policy: createDefaultMiniAppCompliancePolicy() }
  }

  private evictComplianceBlockedSessions(userId: number, policy: MiniAppCompliancePolicy): void {
    const effectiveMarketBlocked = (policy.effectiveForUser && policy.mode === 'market_off') || !policy.marketMiniAppEntryEnabled
    const effectiveGamesBlocked = (policy.effectiveForUser && policy.mode !== 'normal') || !policy.gameEntryEnabled || effectiveMarketBlocked
    if (!effectiveGamesBlocked && !effectiveMarketBlocked) return
    for (const [sid, session] of [...this.sessions.entries()]) {
      if (session.sourceKind !== 'cloud') continue
      if (session.userId !== undefined && session.userId !== userId) continue
      const cachedMeta = this.localStorageManager.readResolvedCloudMeta(
        this.options.environment ?? 'prod',
        userId,
        session.extensionId,
      )
      const declaredMiniAppKind = session.miniAppKind ?? cachedMeta?.miniAppKind
      const hasRoomCapability = session.hasRoomCapability === true
        || cachedMeta?.hasRoomCapability === true
        || session.permissions.some((p) => p.scope.startsWith('room:'))
      const isTeamCapableApp = cachedMeta?.hasTeamScopes === true
        || session.permissions.some((p) => isDesktopTeamRangeGrantScope(p.scope) || p.scope.startsWith('hardware:'))
      const decision = evaluateDesktopMiniAppLaunchCompliance({
        policy,
        extensionId: session.extensionId,
        trustTier: session.trustTier,
        declaredMiniAppKind,
        hasRoomCapability,
        isTeamCapableApp,
        visibility: session.visibility ?? cachedMeta?.visibility,
      })
      if (decision.kind === 'blocked') {
        this.destroySession(sid)
      }
    }
  }

  async refreshCompliancePolicy(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<MiniAppFeatureStateResponse> {
    const userId = (await this.options.currentUserId()) ?? 0
    if (userId <= 0) {
      return { enabled: true, policy: createDefaultMiniAppCompliancePolicy() }
    }
    const key = this.complianceScopeKey(userId)
    const now = Date.now()
    const lastAt = this.compliancePolicyRefreshAt.get(key) ?? 0
    if (!options.force && now - lastAt < 30_000 && this.compliancePolicyCache.has(key)) {
      return this.compliancePolicyCache.get(key)!
    }
    const waitWithSignal = async <T>(promise: Promise<T>): Promise<T> => {
      if (!options.signal) return await promise
      if (options.signal.aborted) return this.getCachedComplianceState(userId) as unknown as T
      return await new Promise<T>((resolve, reject) => {
        const onAbort = () => resolve(this.getCachedComplianceState(userId) as unknown as T)
        options.signal!.addEventListener('abort', onAbort, { once: true })
        promise.then(
          (val) => {
            options.signal!.removeEventListener('abort', onAbort)
            resolve(val)
          },
          (err) => {
            options.signal!.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
    }
    const existingFlight = this.compliancePolicyInFlight.get(key)
    if (existingFlight) {
      if (!options.force) {
        return await waitWithSignal(existingFlight)
      }
      // Honor force=true by letting the prior non-force fetch settle, then issuing a fresh forced fetch.
      await waitWithSignal(existingFlight).catch(() => undefined)
      if (options.signal?.aborted) {
        return this.getCachedComplianceState(userId)
      }
    }

    // Never tie the shared leader request to an individual caller's AbortSignal.
    let run: Promise<MiniAppFeatureStateResponse> | null = null
    const pending = (async (): Promise<MiniAppFeatureStateResponse> => {
      try {
        const existingState = this.getCachedComplianceState(userId)
        const raw = await this.options.extensionPost<unknown>(
          '/api/v1/miniapps/feature',
          { policy_v: 2 },
        )
        const parsed = parseMiniAppFeatureStateResponse(raw, Date.now(), existingState.policy)
        this.compliancePolicyCache.set(key, parsed)
        this.compliancePolicyRefreshAt.set(key, Date.now())
        try {
          this.localStorageManager.writeCompliancePolicy(this.options.environment ?? 'prod', userId, parsed.policy)
        } catch {
          // Non-fatal: keep authoritative in-memory policy even if disk write fails.
        }
        this.evictComplianceBlockedSessions(userId, parsed.policy)
        return parsed
      } catch {
        return this.getCachedComplianceState(userId)
      } finally {
        if (run && this.compliancePolicyInFlight.get(key) === run) {
          this.compliancePolicyInFlight.delete(key)
        }
      }
    })()
    run = pending
    this.compliancePolicyInFlight.set(key, pending)
    return await waitWithSignal(pending)
  }

  async openCloud(input: {
    extensionId?: string
    systemSlug?: string
    version?: string
    shareRef?: string
    launchSource?: string
    launchParams?: Record<string, unknown>
    conversationContext?: DesktopMiniAppConversationContext
    bypassLocalCache?: boolean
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

    // Safe Local-First Open Fast-Path: when an already-installed, non-strict-isolated,
    // non-team-restricted MiniApp has verified bundle & confirmed grants on disk, open in 0ms
    // and revalidate/update silently in the background (matching iOS instant-open UX).
    // Conversation-bound apps remain fail-closed because conversationContext is live-verified
    // by host route and validated against the SHA-256-verified local manifest below.
    const canUseLocalFirstCache =
      !input.bypassLocalCache &&
      this.persistGrantsToDisk &&
      requestedExtensionId !== '' &&
      requestedSystemSlug === '' &&
      !input.version?.trim() &&
      !input.shareRef?.trim()

    const rawRequestTeamId = input.launchParams?.team_id
    const numericRequestTeamId = typeof rawRequestTeamId === 'number'
      ? rawRequestTeamId
      : (typeof rawRequestTeamId === 'string' && /^\d+$/.test(rawRequestTeamId.trim()) ? Number(rawRequestTeamId.trim()) : NaN)
    const parsedRequestTeamId = Number.isSafeInteger(numericRequestTeamId) && numericRequestTeamId > 0 ? numericRequestTeamId : undefined

    // Synchronous 0ms regulatory compliance gate BEFORE Local-First cache & offline fallback.
    // Team-scoped launches (parsedRequestTeamId !== undefined) ALWAYS run live resolve-install with team_id.
    let allowOfflineFallback = canUseLocalFirstCache && parsedRequestTeamId === undefined
    const activeUserId = (await this.options.currentUserId()) ?? 0
    if (activeUserId > 0 && requestedExtensionId !== '') {
      const complianceState = this.getCachedComplianceState(activeUserId)
      const cachedMeta = this.localStorageManager.readResolvedCloudMeta(
        this.options.environment ?? 'prod',
        activeUserId,
        requestedExtensionId,
      )
      const decision = evaluateDesktopMiniAppLaunchCompliance({
        policy: complianceState.policy,
        extensionId: requestedExtensionId,
        trustTier: cachedMeta?.trustTier,
        declaredMiniAppKind: cachedMeta?.miniAppKind,
        hasRoomCapability: cachedMeta?.hasRoomCapability,
        isTeamCapableApp: cachedMeta?.hasTeamScopes,
        visibility: cachedMeta?.visibility,
      })
      if (decision.kind === 'blocked') {
        throw new Error(decision.notice)
      }
      if (decision.kind === 'requires_online_check') {
        allowOfflineFallback = false
      }
    }

    if (canUseLocalFirstCache && allowOfflineFallback && parsedRequestTeamId === undefined) {
      const fast = await this.tryOpenCloudFromLocalCache({
        extensionId: requestedExtensionId,
        expectedAccountEpoch,
        ...(input.launchSource ? { launchSource: input.launchSource } : {}),
        ...(input.launchParams ? { launchParams: input.launchParams } : {}),
        ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      })
      if (fast) return fast
    }

    interface ResolveInstallPayload {
      extension_id?: string
      version?: string
      artifact_kind?: string
      execution_model?: string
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
    let resolved: ResolveInstallPayload
    try {
      resolved = await this.options.extensionPost<ResolveInstallPayload>(
        '/api/v1/extensions/resolve-install',
        {
          ...(requestedExtensionId !== '' ? { extension_id: requestedExtensionId } : { system_slug: requestedSystemSlug }),
          client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
          ...(parsedRequestTeamId !== undefined ? { team_id: parsedRequestTeamId } : {}),
          ...(input.version?.trim() ? { version: input.version.trim() } : {}),
          ...(input.shareRef?.trim() ? { share_ref: input.shareRef.trim() } : {}),
        },
        input.signal,
      )
    } catch (resolveErr) {
      // Bounded offline fallback: when live resolve-install fails strictly due to a transport/network
      // outage (never 4xx/revoked/AbortError/policy-blocked/grace-expired), allow reopening an already-verified,
      // already-granted, non-strict-isolated, non-team-scoped bundle within the bounded offline grace window.
      if (allowOfflineFallback && !input.signal?.aborted && isOfflineTransportError(resolveErr)) {
        const offlineFast = await this.tryOpenCloudFromLocalCache({
          extensionId: requestedExtensionId,
          expectedAccountEpoch,
          maxMetaAgeMs: LOCAL_FIRST_OFFLINE_MAX_AGE_MS,
          skipBackgroundRefresh: true,
          ...(input.launchSource ? { launchSource: input.launchSource } : {}),
          ...(input.launchParams ? { launchParams: input.launchParams } : {}),
          ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        })
        if (offlineFast) return offlineFast
      }
      throw normalizeClientBridgeUpgradeError(resolveErr, { path: '/api/v1/extensions/resolve-install' })
    }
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
    const resolvedTrustTier: MiniAppTrustTier | undefined =
      resolved.trust_tier === 'system' || resolved.trust_tier === 'official' || resolved.trust_tier === 'community'
        ? resolved.trust_tier
        : undefined
    const resolvedSystemSlug = typeof resolved.system_slug === 'string' && resolved.system_slug.trim() !== ''
      ? resolved.system_slug.trim()
      : undefined
    const isSystemCandidate = resolvedTrustTier === 'system' && resolvedSystemSlug !== undefined
    if (!(isSystemCandidate ? isValidSystemMiniAppId(extensionId, resolvedSystemSlug) : MINIAPP_ID_RE.test(extensionId))) {
      throw new Error(`服务端返回了无效的小程序 ID：${extensionId}`)
    }

    // Fail-closed Ed25519 signature verification (parity with iOS MiniAppSignatureVerifier)
    const resolvedExecutionModel = typeof resolved.execution_model === 'string' && resolved.execution_model.trim() !== ''
      ? resolved.execution_model.trim()
      : 'arkme-miniapp-webview'
    const verifiedIdentity = verifyMiniAppResolutionSignature(
      {
        extension_id: extensionId,
        version: resolved.version?.trim() || '',
        execution_model: resolvedExecutionModel,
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
    if (resolvedExecutionModel === ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB) {
      if (verifiedIdentity.trustTier !== 'system' || verifiedIdentity.systemSlug !== 'docs') {
        throw new Error('未受信任的在线系统小程序（仅允许官方系统即我文档）')
      }
      return {
        sessionId: `online-web:${extensionId}`,
        sourceKind: 'cloud',
        extensionId,
        name: resolved.manifest?.name?.trim() || '即我文档',
        description: resolved.manifest?.description?.trim() || '',
        version: resolved.version?.trim() || '1.0.0',
        entry: 'index.html',
        previewUrl: '',
        trustTier: 'system',
        systemSlug: 'docs',
        executionModel: ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB,
        firstPartyOfficial: true,
        storageSchemaVersion: 1,
        grantsConfirmed: true,
        grantedPermissions: [{ scope: 'system:docs', range: 'all' }],
        permissions: [{ scope: 'system:docs', default_range: 'all', reason: '访问官方在线版即我文档与电子表格工作区', required: true }],
        createdAt: Date.now(),
      }
    }

    const version = resolved.version!.trim()
    if (!CACHE_VERSION_RE.test(version)) {
      throw new Error(`无效的小程序版本号：${version}`)
    }
    const artifactSha256 = resolved.artifact_sha256!.toLowerCase()
    const shaPrefix = artifactSha256.slice(0, 12)
    const { extractDir, manifestPath, releaseExtractDir } = await this.ensureCachedBundleExtracted({
      dirName: `${extensionId}-${version}-${shaPrefix}`,
      artifactUrl: resolved.artifact_url,
      ...(resolved.artifact_headers ? { artifactHeaders: resolved.artifact_headers } : {}),
      artifactSha256,
      downloadErrorLabel: '下载小程序安装包失败',
      shaErrorLabel: '小程序安装包 SHA-256 校验失败',
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    try {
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
    const webSha256 = resolved.artifact_sha256!.toLowerCase()
    const installationId = `dsh-preview-${userId}-${extensionId}`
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
    if (
      verifiedIdentity.trustTier === 'system' &&
      verifiedIdentity.systemSlug === 'mail' &&
      !normalizedPermissions.some((p) => p.scope === 'system:mail')
    ) {
      throw new Error('系统组件 manifest 未声明必需权限 system:mail')
    }
    const eventSpecVersion = typeof manifest.activity_spec?.spec_version === 'number' && Number.isInteger(manifest.activity_spec.spec_version) && manifest.activity_spec.spec_version >= 0
      ? manifest.activity_spec.spec_version
      : undefined
    const manifestMetricAgg = manifest.activity_spec?.metric_agg && typeof manifest.activity_spec.metric_agg === 'object' && !Array.isArray(manifest.activity_spec.metric_agg)
      ? manifest.activity_spec.metric_agg
      : undefined
    const manifestActionMetricAgg = extractManifestActionMetricAgg(manifest.activity_spec)
    const manifestPrivacyTier = ArkmeDesktopMiniAppRuntime.resolveEffectivePrivacyTier(manifest.privacy_tier, resolved.privacy_tier)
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
    let autoCloudGrantRevision: number | undefined
    if (verifiedIdentity.trustTier === 'system') {
      const grantedScopes = new Set(restored.grantedPermissions.map((g) => g.scope))
      const missingRequired = normalizedPermissions
        .filter((p) => p.required && !grantedScopes.has(p.scope))
        .map((p): DesktopMiniAppGrantInput => ({ scope: p.scope, range: 'all' }))
      const requiresAuthoritativeCloudGrant =
        MINIAPP_ID_RE.test(extensionId) &&
        (verifiedIdentity.systemSlug === 'mail' || verifiedIdentity.systemSlug === 'contacts')
      if (requiresAuthoritativeCloudGrant && (!restored.grantsConfirmed || missingRequired.length > 0)) {
        const shareRef = input.shareRef?.trim() || undefined
        const synced = await this.syncVerifiedSystemCloudGrants({
          installationId,
          extensionId,
          version,
          webSha256,
          normalizedPermissions,
          ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
          ...(shareRef ? { shareRef } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        })
        restored = {
          grantedPermissions: synced.grantedPermissions,
          grantsConfirmed: true,
          previouslyDeclaredScopes: synced.cumulativeDeclaredScopes,
          ...(synced.stillIncomplete ? { priorDeclaredScopesUnknown: true } : {}),
        }
        finalGrantedPermissions = synced.grantedPermissions
        finalGrantsConfirmed = true
        autoCloudGrantRevision = synced.cloudGrantRevision
      } else {
        if (restored.grantsConfirmed) {
          finalGrantedPermissions = [...restored.grantedPermissions, ...missingRequired]
        } else {
          finalGrantedPermissions = normalizedPermissions.map((p): DesktopMiniAppGrantInput => ({
            scope: p.scope,
            range: p.default_range === 'all' || isDesktopAllOnlyGrantScope(p.scope) ? 'all' : (p.default_range as DesktopMiniAppGrantInput['range']),
          }))
        }
        finalGrantsConfirmed = true
      }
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
        const priorSaved = this.persistedGrants.get(installationId)
        const recoveredPriorDeclared = priorSaved && priorSaved.extensionId === extensionId && priorSaved.declaredScopesIncomplete !== true
          ? this.resolveLocalDeclaredScopes(priorSaved)
          : undefined
        const recoveredPriorRequiredDeclared = priorSaved && priorSaved.extensionId === extensionId
          ? this.resolveLocalDeclaredRequiredScopes(priorSaved)
          : undefined
        const evalPolicy = (
          prior: PersistedDesktopGrantRecord | undefined,
          priorDeclared: string[] | undefined,
          priorRequiredDeclared: string[] | undefined,
        ) => evaluateDesktopMiniAppOpenPolicy({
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
          ...(prior ? {
            priorSaved: (() => {
              const { declaredScopes: _ignoredDeclared, declaredRequiredScopes: _ignoredRequired, ...priorRest } = prior
              return {
                ...priorRest,
                ...(priorDeclared ? { declaredScopes: priorDeclared } : {}),
                ...(priorRequiredDeclared !== undefined ? { declaredRequiredScopes: priorRequiredDeclared } : {}),
              }
            })(),
          } : {}),
          extensionId,
        })
        const plan = evalPolicy(priorSaved, recoveredPriorDeclared, recoveredPriorRequiredDeclared)
        evaluatedOpenPlan = plan
        if (plan.planMode !== 'direct_open' || !plan.autoGrants) return
        const shareRef = input.shareRef?.trim() || undefined
        const casOutcome = await this.tryAutoGrantWithCloudCas({
          installationId,
          extensionId,
          version,
          webSha256,
          normalizedPermissions,
          ...(shareRef ? { shareRef } : {}),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          resolveAutoGrants: ({ authoritativePrior, recoveredPriorDeclared: cloudDeclared, recoveredPriorRequiredDeclared: cloudRequiredDeclared }) => {
            const reEvaluated = evalPolicy(authoritativePrior, cloudDeclared, cloudRequiredDeclared)
            if (reEvaluated.planMode !== 'direct_open' || !reEvaluated.autoGrants) {
              return { autoGrants: null, fallbackPlan: reEvaluated }
            }
            return {
              autoGrants: reEvaluated.autoGrants,
              ...(reEvaluated.grantMode ? { grantMode: reEvaluated.grantMode } : {}),
            }
          },
        })
        if (!casOutcome.ok) {
          // Cloud lookup failed, record revoked, scope widened/ungranted, or CAS conflicted -> explicit consent.
          evaluatedOpenPlan = casOutcome.fallbackPlan ?? { planMode: 'legacy' }
          return
        }
        restored = {
          grantedPermissions: casOutcome.autoGrants,
          grantsConfirmed: true,
          previouslyDeclaredScopes: casOutcome.cumulativeDeclaredScopes,
          ...(casOutcome.stillIncomplete ? { priorDeclaredScopesUnknown: true } : {}),
        }
        finalGrantsConfirmed = true
        finalGrantedPermissions = casOutcome.autoGrants
        autoCloudGrantRevision = casOutcome.cloudGrantRevision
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
        const priorSaved = this.persistedGrants.get(installationId)
        const recoveredPriorDeclared = priorSaved && priorSaved.extensionId === extensionId && priorSaved.declaredScopesIncomplete !== true
          ? this.resolveLocalDeclaredScopes(priorSaved)
          : undefined
        const priorUnknown = priorSaved && priorSaved.extensionId === extensionId
          ? (priorSaved.declaredScopesIncomplete === true || recoveredPriorDeclared === undefined)
          : false
        const computeLegacyAuto = (
          savedGrant: PersistedDesktopGrantRecord | undefined,
          prevDeclared: string[] | undefined,
          unknown: boolean,
        ) => {
          const autoGrantArgs = {
            extensionId,
            manifest,
            normalizedPermissions,
            ...(savedGrant === undefined ? {} : { savedGrant }),
            ...(prevDeclared === undefined ? {} : { recoveredPriorDeclared: prevDeclared }),
            priorUnknown: unknown,
          }
          return OFFICIAL_AUTO_GRANT_MINIAPP_IDS.has(extensionId)
            ? computeOfficialStatisticsAutoGrants(autoGrantArgs)
            : computeOfficialChatMiniAppAutoGrants(autoGrantArgs)
        }
        if (computeLegacyAuto(priorSaved, recoveredPriorDeclared, priorUnknown) === null) return
        const shareRef = input.shareRef?.trim() || undefined
        const casOutcome = await this.tryAutoGrantWithCloudCas({
          installationId,
          extensionId,
          version,
          webSha256,
          normalizedPermissions,
          ...(shareRef ? { shareRef } : {}),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          resolveAutoGrants: ({ authoritativePrior, recoveredPriorDeclared: cloudDeclared, priorUnknown: cloudUnknown }) => ({
            autoGrants: computeLegacyAuto(authoritativePrior, cloudDeclared, cloudUnknown),
          }),
        })
        if (!casOutcome.ok) return
        restored = {
          grantedPermissions: casOutcome.autoGrants,
          grantsConfirmed: true,
          previouslyDeclaredScopes: casOutcome.cumulativeDeclaredScopes,
          ...(casOutcome.stillIncomplete ? { priorDeclaredScopesUnknown: true } : {}),
        }
        finalGrantsConfirmed = true
        finalGrantedPermissions = casOutcome.autoGrants
        autoCloudGrantRevision = casOutcome.cloudGrantRevision
      })
    }
    const launchSource = input.launchSource?.trim()
      || (launchParams?.notification_uid ? 'notification' : input.shareRef?.trim() ? 'share' : 'desktop')
    const platformCapabilities = normalizePlatformCapabilities(resolved.platform_capabilities)
    const pendingCapabilityUpgrades = resolved.pending_capability_upgrades !== undefined
      ? (normalizePendingCapabilityUpgrades(resolved.pending_capability_upgrades) ?? [])
      : (platformCapabilities !== undefined ? [] : undefined)
    const validatedConversationContext = this.validateManifestConversationContext(manifest, input.conversationContext, extensionId)
    const rootDir = await fsp.realpath(extractDir)
    input.signal?.throwIfAborted()
    if (this.accountEpoch !== expectedAccountEpoch) {
      throw new Error('账号已切换，已取消打开小程序')
    }
    const resolvedMiniAppKind = typeof (manifest as Record<string, unknown>).miniapp_kind === 'string' &&
      String((manifest as Record<string, unknown>).miniapp_kind).trim() !== ''
      ? String((manifest as Record<string, unknown>).miniapp_kind).trim().toLowerCase()
      : undefined
    const resolvedHasRoomCapability = Boolean((manifest as Record<string, unknown>).room)
      || normalizedPermissions.some((p) => p.scope.startsWith('room:'))
    const resolvedHasTeamScopes = normalizedPermissions.some((p) => isDesktopTeamRangeGrantScope(p.scope) || p.scope.startsWith('hardware:'))
    // Post-resolve defense-in-depth compliance gate using verified signature trustTier + parsed manifest kind.
    if (userId > 0) {
      const postDecision = evaluateDesktopMiniAppLaunchCompliance({
        policy: this.getCachedComplianceState(userId).policy,
        extensionId,
        trustTier: verifiedIdentity.trustTier,
        declaredMiniAppKind: resolvedMiniAppKind,
        hasRoomCapability: resolvedHasRoomCapability,
        isTeamCapableApp: resolvedHasTeamScopes,
        visibility: resolved.visibility,
      })
      if (postDecision.kind === 'blocked') {
        throw new Error(postDecision.notice)
      }
    }
    const summary = this.registerSession(port, {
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
      ...(autoCloudGrantRevision !== undefined ? { cloudGrantRevision: autoCloudGrantRevision } : {}),
      trustTier: verifiedIdentity.trustTier,
      ...(verifiedIdentity.systemSlug ? { systemSlug: verifiedIdentity.systemSlug } : {}),
      ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
      ...(resolvedFirstPartyOfficial ? { firstPartyOfficial: true } : {}),
      ...(resolvedIsPublic ? { isPublic: true } : {}),
      ...(resolved.visibility ? { visibility: resolved.visibility } : {}),
      ...(resolvedMiniAppKind ? { miniAppKind: resolvedMiniAppKind } : {}),
      ...(resolvedHasRoomCapability ? { hasRoomCapability: true } : {}),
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

    // Persist verified metadata for future Local-First instant opens & storage breakdown UI.
    if (this.persistGrantsToDisk && userId > 0 && MINIAPP_ID_RE.test(extensionId)) {
      const hasTeamScopes = normalizedPermissions.some((p) => isDesktopTeamRangeGrantScope(p.scope) || p.scope.startsWith('hardware:'))
      const nowMs = Date.now()
      const meta: DesktopResolvedCloudMeta = {
        extensionId,
        version,
        artifactSha256,
        manifestSha256: resolved.manifest_sha256!.toLowerCase(),
        dirName: `${extensionId}-${version}-${shaPrefix}`,
        name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
        trustTier: verifiedIdentity.trustTier,
        ...(verifiedIdentity.systemSlug ? { systemSlug: verifiedIdentity.systemSlug } : {}),
        ...(resolved.visibility ? { visibility: resolved.visibility } : {}),
        ...(resolvedFirstPartyOfficial ? { firstPartyOfficial: true } : {}),
        ...(manifestPrivacyTier ? { privacyTier: manifestPrivacyTier } : {}),
        ...(resolvedOpenPolicy?.mode ? { openPolicyMode: resolvedOpenPolicy.mode } : {}),
        hasTeamScopes,
        ...(typeof (manifest as Record<string, unknown>).miniapp_kind === 'string' &&
          String((manifest as Record<string, unknown>).miniapp_kind).trim() !== ''
          ? { miniAppKind: String((manifest as Record<string, unknown>).miniapp_kind).trim().toLowerCase() }
          : {}),
        hasRoomCapability: Boolean((manifest as Record<string, unknown>).room) ||
          normalizedPermissions.some((p) => p.scope.startsWith('room:')),
        savedAt: nowMs,
        lastOpenedAt: nowMs,
      }
      const isPrivateShareOpen = resolved.visibility === 'private' && Boolean(input.shareRef?.trim())
      if (manifestPrivacyTier === 'strict_isolated' || isPrivateShareOpen) {
        this.localStorageManager.deleteResolvedCloudMeta(this.options.environment ?? 'prod', userId, extensionId)
      } else {
        try {
          this.localStorageManager.writeResolvedCloudMeta(this.options.environment ?? 'prod', userId, meta)
        } catch {
          // best-effort metadata persistence
        }
      }
    }
    return summary
    } finally {
      releaseExtractDir()
    }
  }

  private static resolveEffectivePrivacyTier(
    manifestTier: unknown,
    resolvedTier: unknown,
  ): MiniAppPrivacyTier | undefined {
    if (manifestTier === 'strict_isolated' || resolvedTier === 'strict_isolated') {
      return 'strict_isolated'
    }
    if (manifestTier === 'standard' || resolvedTier === 'standard') {
      return 'standard'
    }
    return undefined
  }

  private async tryOpenCloudFromLocalCache(input: {
    extensionId: string
    expectedAccountEpoch: number
    maxMetaAgeMs?: number
    skipBackgroundRefresh?: boolean
    launchSource?: string
    launchParams?: Record<string, unknown>
    conversationContext?: DesktopMiniAppConversationContext
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary | undefined> {
    const env = this.options.environment ?? 'prod'
    const userId = (await this.options.currentUserId()) ?? 0
    if (userId <= 0) return undefined
    const cached = this.localStorageManager.readResolvedCloudMeta(env, userId, input.extensionId)
    if (!cached || cached.revoked) return undefined
    const maxAgeMs = input.maxMetaAgeMs ?? LOCAL_FIRST_META_MAX_AGE_MS
    if (!Number.isFinite(cached.savedAt) || cached.savedAt <= 0 || Date.now() - cached.savedAt > maxAgeMs) return undefined
    // Strict security exemptions: strict_isolated, team-scoped, or non-direct open policies ALWAYS run live resolve-install first.
    if (cached.privacyTier === 'strict_isolated' || cached.hasTeamScopes) return undefined
    if (!isLocalFirstCacheableOpenPolicyMode(cached.openPolicyMode)) {
      return undefined
    }
    if (cached.visibility === 'public' && !cached.firstPartyOfficial && !this.hasAcknowledgedPublicSocial(userId)) {
      return undefined
    }
    let extractDir: string
    try {
      extractDir = resolveCacheExtractDir(this.bundleCacheDir, cached.dirName)
    } catch {
      return undefined
    }
    const releaseExtractDir = this.retainActiveExtractDir(extractDir)
    try {
    const manifestPath = path.join(extractDir, 'manifest.json')
    let manifestRawBytes: Buffer
    try {
      manifestRawBytes = await fsp.readFile(manifestPath)
    } catch {
      return undefined
    }
    if (sha256Hex(manifestRawBytes) !== cached.manifestSha256.toLowerCase()) {
      return undefined
    }
    let manifest: Partial<MiniAppManifestV0>
    try {
      manifest = JSON.parse(manifestRawBytes.toString('utf8')) as Partial<MiniAppManifestV0>
    } catch {
      return undefined
    }
    if (manifest.privacy_tier === 'strict_isolated') return undefined
    if (Array.isArray(manifest.team_data_mounts) && manifest.team_data_mounts.length > 0) return undefined
    // First-party online-web system MiniApps MUST NEVER run inside the 127.0.0.1 sandboxed iframe fast-path.
    if (manifest.online_web !== undefined) return undefined
    if (Array.isArray(manifest.permissions) && manifest.permissions.some((p) => String(p?.scope ?? '') === 'system:docs')) {
      return undefined
    }

    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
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
    if (normalizedPermissions.some((p) => isDesktopTeamRangeGrantScope(p.scope) || p.scope.startsWith('hardware:'))) {
      return undefined
    }

    const installationId = `dsh-preview-${userId}-${cached.extensionId}`
    const restored = this.restorePersistedGrants(
      installationId,
      cached.extensionId,
      cached.version,
      cached.artifactSha256,
      normalizedPermissions,
      cached.privacyTier,
    )
    if (!restored.grantsConfirmed) return undefined

    const validatedConversationContext = this.validateManifestConversationContext(
      manifest,
      input.conversationContext,
      cached.extensionId,
    )
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const port = await this.ensureIsolatedServer()
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)
    const launchParams = sanitizeLaunchParams(input.launchParams)
    const launchSource = input.launchSource?.trim() || (launchParams?.notification_uid ? 'notification' : 'desktop')
    const rootDir = await fsp.realpath(extractDir)
    input.signal?.throwIfAborted()
    if (this.accountEpoch !== input.expectedAccountEpoch) {
      throw new Error('账号已切换，已取消打开小程序')
    }
    const eventSpecVersion = typeof manifest.activity_spec?.spec_version === 'number' && Number.isInteger(manifest.activity_spec.spec_version) && manifest.activity_spec.spec_version >= 0
      ? manifest.activity_spec.spec_version
      : undefined
    const manifestMetricAgg = manifest.activity_spec?.metric_agg && typeof manifest.activity_spec.metric_agg === 'object' && !Array.isArray(manifest.activity_spec.metric_agg)
      ? manifest.activity_spec.metric_agg
      : undefined
    const manifestActionMetricAgg = extractManifestActionMetricAgg(manifest.activity_spec)
    void touchCacheDirectoryAsync(extractDir)
    try {
      this.localStorageManager.writeResolvedCloudMeta(env, userId, { ...cached, lastOpenedAt: Date.now() })
    } catch {
      // best-effort touch
    }

    const cachedMiniAppKind = typeof (manifest as Record<string, unknown>).miniapp_kind === 'string' &&
      String((manifest as Record<string, unknown>).miniapp_kind).trim() !== ''
      ? String((manifest as Record<string, unknown>).miniapp_kind).trim().toLowerCase()
      : cached.miniAppKind
    const cachedHasRoomCapability = Boolean((manifest as Record<string, unknown>).room)
      || normalizedPermissions.some((p) => p.scope.startsWith('room:'))
      || cached.hasRoomCapability === true
    const summary = this.registerSession(port, {
      sourceKind: 'cloud',
      extensionId: cached.extensionId,
      trustTier: cached.trustTier,
      ...(cached.systemSlug ? { systemSlug: cached.systemSlug } : {}),
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : cached.name,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version: cached.version,
      entry,
      rootDir,
      webSha256: cached.artifactSha256,
      installationId,
      ...(cached.privacyTier ? { privacyTier: cached.privacyTier } : {}),
      ...(cached.firstPartyOfficial ? { firstPartyOfficial: true } : {}),
      ...(cached.visibility === 'public' ? { isPublic: true } : {}),
      ...(cached.visibility ? { visibility: cached.visibility } : {}),
      ...(cachedMiniAppKind ? { miniAppKind: cachedMiniAppKind } : {}),
      ...(cachedHasRoomCapability ? { hasRoomCapability: true } : {}),
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion,
      grantsConfirmed: true,
      grantedPermissions: restored.grantedPermissions,
      ...(restored.previouslyDeclaredScopes !== undefined ? { previouslyDeclaredScopes: restored.previouslyDeclaredScopes } : {}),
      ...(restored.priorDeclaredScopesUnknown ? { priorDeclaredScopesUnknown: true } : {}),
      launchSource,
      ...(eventSpecVersion === undefined ? {} : { eventSpecVersion }),
      ...(manifestMetricAgg === undefined ? {} : { manifestMetricAgg }),
      ...(manifestActionMetricAgg === undefined ? {} : { manifestActionMetricAgg }),
      userId,
      ...(launchParams ? { launchParams } : {}),
      ...(validatedConversationContext ? { conversationContext: { ...validatedConversationContext } } : {}),
      permissions: normalizedPermissions,
    }, validatedConversationContext ? { excludeFromLatest: true } : undefined)
    this.scheduleCachePruneAfterOpen(true)

    if (!input.skipBackgroundRefresh) {
      const rawBgTeamId = input.launchParams?.team_id
      const numBgTeamId = typeof rawBgTeamId === 'number'
        ? rawBgTeamId
        : (typeof rawBgTeamId === 'string' && /^\d+$/.test(rawBgTeamId.trim()) ? Number(rawBgTeamId.trim()) : NaN)
      const bgTeamId = Number.isSafeInteger(numBgTeamId) && numBgTeamId > 0 ? numBgTeamId : undefined
      this.refreshCloudInstallInBackground(env, userId, cached, input.expectedAccountEpoch, bgTeamId)
    }
    return summary
    } finally {
      releaseExtractDir()
    }
  }

  private refreshCloudInstallInBackground(
    env: string,
    userId: number,
    cached: DesktopResolvedCloudMeta,
    expectedAccountEpoch: number,
    teamId?: number,
  ): void {
    const key = `${env}:${userId}:${cached.extensionId}:${teamId ?? 0}`
    if (this.backgroundRefreshInFlight.has(key) || this.closed) return
    this.backgroundRefreshInFlight.add(key)
    void (async () => {
      try {
        interface BgResolvePayload {
          extension_id?: string
          version?: string
          execution_model?: string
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
          privacy_tier?: MiniAppPrivacyTier
          open_policy?: { mode?: string }
          revoked?: boolean
        }
        const resolved = await this.options.extensionPost<BgResolvePayload>(
          '/api/v1/extensions/resolve-install',
          {
            extension_id: cached.extensionId,
            client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
            ...(typeof teamId === 'number' && Number.isSafeInteger(teamId) && teamId > 0 ? { team_id: teamId } : {}),
          },
          this.cacheGcAbortController.signal,
        )
        if (this.closed || this.accountEpoch !== expectedAccountEpoch) return
        if (resolved.extension_id && resolved.extension_id.trim() !== '' && resolved.extension_id.trim() !== cached.extensionId) {
          this.localStorageManager.deleteResolvedCloudMeta(env, userId, cached.extensionId)
          return
        }
        if (resolved.revoked === true) {
          this.localStorageManager.bumpCacheEpoch(env, userId, cached.extensionId)
          // Destroy active sessions for this user BEFORE deleting bundle directories so running iframes never hit partial disk state.
          for (const [sid, s] of [...this.sessions.entries()]) {
            if (s.extensionId === cached.extensionId && s.userId === userId) this.destroySession(sid)
          }
          this.localStorageManager.deleteResolvedCloudMeta(env, userId, cached.extensionId)
          const protectedDirs = new Set<string>()
          for (const s of this.sessions.values()) {
            if (s.sourceKind === 'cloud') protectedDirs.add(s.rootDir)
          }
          for (const dir of this.activeExtractDirs.keys()) protectedDirs.add(dir)
          await this.localStorageManager.clearRebuildableCache({
            environment: env,
            userId,
            bundleCacheDir: this.bundleCacheDir,
            extensionId: cached.extensionId,
            protectedBundleDirs: protectedDirs,
          })
          return
        }
        const serverTier = ArkmeDesktopMiniAppRuntime.resolveEffectivePrivacyTier(undefined, resolved.privacy_tier)
        if (serverTier === 'strict_isolated') {
          this.localStorageManager.bumpCacheEpoch(env, userId, cached.extensionId)
          for (const [sid, s] of [...this.sessions.entries()]) {
            if (s.extensionId === cached.extensionId && s.userId === userId) this.destroySession(sid)
          }
          this.localStorageManager.deleteResolvedCloudMeta(env, userId, cached.extensionId)
          await this.localStorageManager.clearRebuildableCache({
            environment: env,
            userId,
            bundleCacheDir: this.bundleCacheDir,
            extensionId: cached.extensionId,
            protectedBundleDirs: new Set(this.activeExtractDirs.keys()),
          })
          return
        }
        const nextVisibility = typeof resolved.visibility === 'string' && resolved.visibility.trim() !== '' ? resolved.visibility.trim() : undefined
        const nextPolicyMode = typeof resolved.open_policy?.mode === 'string' && resolved.open_policy.mode.trim() !== '' ? resolved.open_policy.mode.trim() : undefined
        const visibilityChanged = nextVisibility !== undefined && nextVisibility !== cached.visibility
        const policyChanged = nextPolicyMode !== undefined && nextPolicyMode !== cached.openPolicyMode
        const isRestrictivePolicy = !isLocalFirstCacheableOpenPolicyMode(nextPolicyMode)
        if (visibilityChanged || policyChanged || isRestrictivePolicy) {
          this.localStorageManager.deleteResolvedCloudMeta(env, userId, cached.extensionId)
          if (visibilityChanged || isRestrictivePolicy) {
            for (const [sid, s] of [...this.sessions.entries()]) {
              if (s.extensionId === cached.extensionId && s.userId === userId) this.destroySession(sid)
            }
          }
          return
        }
        const nextVersion = resolved.version?.trim() || ''
        const nextArtifactSha = (resolved.artifact_sha256 ?? '').toLowerCase()
        const nextManifestSha = (resolved.manifest_sha256 ?? '').toLowerCase()
        if (!nextVersion || !CACHE_VERSION_RE.test(nextVersion) || !resolved.artifact_url || !nextArtifactSha || !nextManifestSha) {
          return
        }
        if (nextVersion === cached.version && nextArtifactSha === cached.artifactSha256 && nextManifestSha === cached.manifestSha256) {
          const mergedTier = ArkmeDesktopMiniAppRuntime.resolveEffectivePrivacyTier(cached.privacyTier, resolved.privacy_tier)
          this.localStorageManager.writeResolvedCloudMeta(env, userId, {
            ...cached,
            ...(nextVisibility ? { visibility: nextVisibility } : {}),
            ...(resolved.first_party_official === true ? { firstPartyOfficial: true } : {}),
            ...(mergedTier ? { privacyTier: mergedTier } : {}),
            ...(nextPolicyMode ? { openPolicyMode: nextPolicyMode } : {}),
            savedAt: Date.now(),
          })
          return
        }
        const resolvedTrustTier: MiniAppTrustTier | undefined =
          resolved.trust_tier === 'system' || resolved.trust_tier === 'official' || resolved.trust_tier === 'community'
            ? resolved.trust_tier
            : undefined
        const resolvedSystemSlug = typeof resolved.system_slug === 'string' && resolved.system_slug.trim() !== ''
          ? resolved.system_slug.trim()
          : undefined
        const verifiedIdentity = verifyMiniAppResolutionSignature(
          {
            extension_id: cached.extensionId,
            version: nextVersion,
            ...(typeof resolved.execution_model === 'string' && resolved.execution_model.trim() !== ''
              ? { execution_model: resolved.execution_model.trim() }
              : {}),
            artifact_sha256: nextArtifactSha,
            manifest_sha256: nextManifestSha,
            published_at: Number(resolved.published_at ?? 0),
            signing_key_id: resolved.signing_key_id?.trim() || '',
            signature: resolved.signature?.trim() || '',
            ...(resolvedTrustTier ? { trust_tier: resolvedTrustTier } : {}),
            ...(resolvedSystemSlug ? { system_slug: resolvedSystemSlug } : {}),
          },
          this.trustedKeys,
          { systemKeys: this.systemTrustedKeys, officialKeys: this.officialTrustedKeys },
        )
        const dirName = `${cached.extensionId}-${nextVersion}-${nextArtifactSha.slice(0, 12)}`
        const { manifestPath, releaseExtractDir } = await this.ensureCachedBundleExtracted({
          dirName,
          artifactUrl: resolved.artifact_url,
          ...(resolved.artifact_headers ? { artifactHeaders: resolved.artifact_headers } : {}),
          artifactSha256: nextArtifactSha,
          downloadErrorLabel: '后台预下载小程序更新失败',
          shaErrorLabel: '后台小程序更新包校验失败',
          signal: this.cacheGcAbortController.signal,
        })
        try {
          const manifestRawBytes = await fsp.readFile(manifestPath)
          if (this.closed || this.accountEpoch !== expectedAccountEpoch) return
          if (sha256Hex(manifestRawBytes) !== nextManifestSha) return
          const manifest = JSON.parse(manifestRawBytes.toString('utf8')) as Partial<MiniAppManifestV0>
          const effectivePrivacyTier = ArkmeDesktopMiniAppRuntime.resolveEffectivePrivacyTier(manifest.privacy_tier, resolved.privacy_tier)
          if (effectivePrivacyTier === 'strict_isolated') {
            this.localStorageManager.bumpCacheEpoch(env, userId, cached.extensionId)
            for (const [sid, s] of [...this.sessions.entries()]) {
              if (s.extensionId === cached.extensionId && s.userId === userId) this.destroySession(sid)
            }
            this.localStorageManager.deleteResolvedCloudMeta(env, userId, cached.extensionId)
            await this.localStorageManager.clearRebuildableCache({
              environment: env,
              userId,
              bundleCacheDir: this.bundleCacheDir,
              extensionId: cached.extensionId,
              protectedBundleDirs: new Set(this.activeExtractDirs.keys()),
            })
            return
          }
          const perms = Array.isArray(manifest.permissions) ? manifest.permissions : []
          const hasTeamScopes = perms.some((p) => isDesktopTeamRangeGrantScope(String(p.scope ?? '')) || String(p.scope ?? '').startsWith('hardware:'))
          const nextMiniAppKind = typeof (manifest as Record<string, unknown>).miniapp_kind === 'string' &&
            String((manifest as Record<string, unknown>).miniapp_kind).trim() !== ''
            ? String((manifest as Record<string, unknown>).miniapp_kind).trim().toLowerCase()
            : cached.miniAppKind
          const nextHasRoomCapability = Boolean((manifest as Record<string, unknown>).room)
            || perms.some((p) => String(p.scope ?? '').startsWith('room:'))
          this.localStorageManager.writeResolvedCloudMeta(env, userId, {
            extensionId: cached.extensionId,
            version: nextVersion,
            artifactSha256: nextArtifactSha,
            manifestSha256: nextManifestSha,
            dirName,
            name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : cached.name,
            trustTier: verifiedIdentity.trustTier,
            ...(verifiedIdentity.systemSlug ? { systemSlug: verifiedIdentity.systemSlug } : {}),
            ...(resolved.visibility ? { visibility: resolved.visibility } : {}),
            ...(resolved.first_party_official === true || verifiedIdentity.trustTier !== 'community' ? { firstPartyOfficial: true } : {}),
            ...(effectivePrivacyTier ? { privacyTier: effectivePrivacyTier } : {}),
            ...(nextPolicyMode ? { openPolicyMode: nextPolicyMode } : {}),
            hasTeamScopes,
            ...(nextMiniAppKind ? { miniAppKind: nextMiniAppKind } : {}),
            hasRoomCapability: nextHasRoomCapability,
            savedAt: Date.now(),
            lastOpenedAt: cached.lastOpenedAt,
          })
        } finally {
          releaseExtractDir()
        }
      } catch {
        // Background update check is strictly best-effort; offline or transient errors keep local bundle usable.
      } finally {
        this.backgroundRefreshInFlight.delete(key)
      }
    })()
  }

  async getStorageSummary(input?: { extensionId?: string }): Promise<DesktopMiniAppStorageSummary> {
    const userId = (await this.options.currentUserId()) ?? 0
    const knownNames = new Map<string, string>()
    for (const s of this.sessions.values()) {
      if (MINIAPP_ID_RE.test(s.extensionId) && s.name) knownNames.set(s.extensionId, s.name)
    }
    return await this.localStorageManager.inspectStorageSummary({
      environment: this.options.environment ?? 'prod',
      userId,
      bundleCacheDir: this.bundleCacheDir,
      ...(input?.extensionId ? { extensionId: input.extensionId } : {}),
      knownNames,
    })
  }

  async clearMiniAppCache(input?: { extensionId?: string }): Promise<{ clearedBytes: number; preservedSaveBytes: number; clearedApps: number }> {
    const env = this.options.environment ?? 'prod'
    const userId = (await this.options.currentUserId()) ?? 0
    const protectedDirs = new Set<string>()
    for (const s of this.sessions.values()) {
      if (s.sourceKind === 'cloud') protectedDirs.add(s.rootDir)
    }
    for (const dir of this.activeExtractDirs.keys()) protectedDirs.add(dir)
    const result = await this.localStorageManager.clearRebuildableCache({
      environment: env,
      userId,
      bundleCacheDir: this.bundleCacheDir,
      ...(input?.extensionId ? { extensionId: input.extensionId } : {}),
      protectedBundleDirs: protectedDirs,
    })
    if (this.options.onClearMiniAppCache && userId > 0) {
      try {
        await this.options.onClearMiniAppCache({
          environment: env,
          userId,
          ...(input?.extensionId ? { extensionId: input.extensionId } : {}),
        })
      } catch {
        // best-effort host-side rebuildable cache cleanup
      }
    }
    return result
  }

  async clearMiniAppBundle(input: { extensionId: string }): Promise<{ clearedBytes: number; skippedActive: boolean }> {
    const userId = (await this.options.currentUserId()) ?? 0
    const extId = input.extensionId.trim()
    for (const [sid, s] of [...this.sessions.entries()]) {
      if (s.extensionId === extId && s.sourceKind === 'cloud') {
        this.destroySession(sid)
      }
    }
    const protectedDirs = new Set<string>()
    for (const dir of this.activeExtractDirs.keys()) protectedDirs.add(dir)
    return await this.localStorageManager.clearBundleForExtension({
      environment: this.options.environment ?? 'prod',
      userId,
      bundleCacheDir: this.bundleCacheDir,
      extensionId: extId,
      protectedBundleDirs: protectedDirs,
    })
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
    if (slug !== 'contacts' && slug !== 'mail' && slug !== 'hardware-devices') {
      throw new Error(`不支持的系统小程序标识：${slug}`)
    }
    interface ResolveSystemInstallPayload {
      extension_id?: string
      version?: string
      artifact_kind?: string
      execution_model?: string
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
    let resolved: ResolveSystemInstallPayload
    try {
      resolved = await this.options.extensionPost<ResolveSystemInstallPayload>(
        '/api/v1/extensions/resolve-install',
        {
          system_slug: slug,
          client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
          ...(input.version?.trim() ? { version: input.version.trim() } : {}),
        },
        input.signal,
      )
    } catch (resolveErr) {
      throw normalizeClientBridgeUpgradeError(resolveErr, { path: '/api/v1/extensions/resolve-install' })
    }
    if (resolved.revoked === true) {
      throw new Error('该官方系统组件暂不可用，请稍后重试')
    }
    if (resolved.trust_tier !== 'system' || resolved.system_slug !== slug) {
      throw new Error('云端系统组件身份校验失败（trust_tier/system_slug 不匹配）')
    }
    const extensionId = (resolved.extension_id ?? '').trim()
    if (!isValidSystemMiniAppId(extensionId, slug)) {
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
        ...(typeof resolved.execution_model === 'string' && resolved.execution_model.trim() !== ''
          ? { execution_model: resolved.execution_model.trim() }
          : {}),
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
    if (!CACHE_VERSION_RE.test(version)) {
      throw new Error(`无效的系统组件版本号：${version}`)
    }
    const shaPrefix = artifactSha256.slice(0, 12)
    const { extractDir, manifestPath, releaseExtractDir } = await this.ensureCachedBundleExtracted({
      dirName: extensionId === `sys-${slug}`
        ? `${extensionId}-${version}-${shaPrefix}`
        : `sys-${slug}-${extensionId}-${version}-${shaPrefix}`,
      artifactUrl: resolved.artifact_url,
      ...(resolved.artifact_headers ? { artifactHeaders: resolved.artifact_headers } : {}),
      artifactSha256,
      downloadErrorLabel: '下载系统组件安装包失败',
      shaErrorLabel: '系统组件安装包 SHA-256 校验失败',
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    try {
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
    const expectedScope =
      slug === 'contacts'
        ? 'system:contacts'
        : slug === 'mail'
          ? 'system:mail'
          : slug === 'hardware-devices'
            ? 'system:hardware.devices'
            : ''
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
        : slug === 'mail'
          ? '即我邮箱'
          : slug === 'hardware-devices'
            ? '我的设备'
            : '联系人',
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
    } finally {
      releaseExtractDir()
    }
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
    cloudGrantRevision?: number,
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
      const exactPackageMatch =
        sibling.version === version && sibling.webSha256.toLowerCase() === targetHash
      const siblingCanWriteOver = ArkmeDesktopMiniAppRuntime.canSessionWriteOverCloudArtifact(
        { version, webSha256: targetHash },
        sibling,
        !exactPackageMatch,
      )
      if (cloudGrantRevision !== undefined && siblingCanWriteOver) {
        sibling.cloudGrantRevision = cloudGrantRevision
      } else {
        delete sibling.cloudGrantRevision
      }
      ArkmeDesktopMiniAppRuntime.clearSingleCardPlan(sibling)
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
      const siblingContractKey = sibling.permissions
        .map((p) => `${p.scope}:${p.required ? '1' : '0'}:${p.default_range}`)
        .sort()
        .join('|')
      const filteredScopes = new Set(filtered.map((g) => g.scope))
      const allRequiredSatisfied = !hasDesktopCrossBoundaryCoexistenceConflict(filteredScopes) && sibling.permissions.every(
        (p) => !p.required || filteredScopes.has(p.scope) || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope),
      )
      // Auto-confirm only matching contract siblings; superseded older artifacts or unsatisfied scopes must fail closed.
      if (exactPackageMatch && siblingContractKey === confirmedContractKey && allRequiredSatisfied) {
        sibling.grantsConfirmed = true
      } else if (!allRequiredSatisfied || !siblingCanWriteOver) {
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

      if (
        typeof input.expectedGrantRevision === 'number' &&
        Number.isFinite(input.expectedGrantRevision) &&
        input.expectedGrantRevision !== currentRevision
      ) {
        throw Object.assign(
          new Error('权限已在其他窗口更新，请刷新后重试'),
          { code: 'grant_conflict', status: 409 },
        )
      }

      const isPublishedCloudApp = MINIAPP_ID_RE.test(session.extensionId)
      if (isPublishedCloudApp) {
        this.ensurePersistedGrantsLoaded()
      }
      const localPriorForCloud = isPublishedCloudApp
        ? this.persistedGrants.get(session.installationId)
        : undefined
      let expectedCloudRev = session.cloudGrantRevision
      let prefetchedCloud: Awaited<ReturnType<ArkmeDesktopMiniAppRuntime['fetchCloudGrantState']>> | undefined
      if (isPublishedCloudApp && expectedCloudRev === undefined) {
        prefetchedCloud = await this.fetchCloudGrantState(
          session.installationId,
          session.extensionId,
          localPriorForCloud,
          input.signal,
        )
        if (!prefetchedCloud.ok) {
          throw new Error('无法读取云端权限状态，请稍后重试')
        }
      }

      let sanitized: DesktopMiniAppGrantInput[] = []
      if (input.toggle) {
        if (isPublishedCloudApp && localPriorForCloud) {
          if (
            localPriorForCloud.extensionId === session.extensionId &&
            (localPriorForCloud.version !== session.version || localPriorForCloud.webSha256 !== session.webSha256.toLowerCase())
          ) {
            throw new Error('小程序已在其他窗口更新到新版本，请重新打开后再修改权限')
          }
        }
        if (!session.grantsConfirmed) {
          throw new Error('请先完成小程序权限确认后再调整单个权限')
        }
        let baseGrants = this.authoritativeGrantsForSession(session)
        if (prefetchedCloud?.ok) {
          if (prefetchedCloud.revoked) {
            this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
          }
          if (
            prefetchedCloud.exists
            && !ArkmeDesktopMiniAppRuntime.doesCloudGrantMatchSessionArtifact(prefetchedCloud.authoritativePrior, session)
          ) {
            this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
          }
          expectedCloudRev = prefetchedCloud.grantRevision
          if (prefetchedCloud.exists) {
            baseGrants = this.projectCloudGrantsForDesktop(
              prefetchedCloud.authoritativePrior.grants,
              localPriorForCloud,
              session.permissions,
              session.installationId,
              session.extensionId,
            ).forSession
          }
        }
        sanitized = ArkmeDesktopMiniAppRuntime.buildToggledGrants(session, declaredByScope, input.toggle, baseGrants)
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
        // Full-form cold save: NEVER stamp a newly fetched cloud revision onto a stale or mismatched local snapshot.
        if (prefetchedCloud?.ok) {
          if (prefetchedCloud.revoked) {
            this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
          }
          if (prefetchedCloud.exists && !prefetchedCloud.revoked) {
            const isFirstInstallFastPlan = session.openPlanMode === 'single_card'
              || (session.openPlanMode === 'one_time_social' && session.permissions.length > 0)
            if (isFirstInstallFastPlan) {
              this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
            }
            if (
              !ArkmeDesktopMiniAppRuntime.canSessionWriteOverCloudArtifact(
                prefetchedCloud.authoritativePrior,
                session,
                !session.grantsConfirmed,
              )
            ) {
              this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
            }
            const projectedCloud = this.projectCloudGrantsForDesktop(
              prefetchedCloud.authoritativePrior.grants,
              localPriorForCloud,
              session.permissions,
              session.installationId,
              session.extensionId,
            ).forSession
            if (
              ArkmeDesktopMiniAppRuntime.canonicalGrantsKey(projectedCloud)
              !== ArkmeDesktopMiniAppRuntime.canonicalGrantsKey(session.grantedPermissions)
            ) {
              this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, prefetchedCloud)
            }
          }
          expectedCloudRev = prefetchedCloud.grantRevision
        }
      }

      const isStrictScopeReductionToggle = Boolean(input.toggle && input.toggle.enabled === false)
      ArkmeDesktopMiniAppRuntime.validateSanitizedGrantInvariants(session, sanitized, isStrictScopeReductionToggle)

      let nextCloudRev: number | undefined
      if (isPublishedCloudApp) {
        const writeRev = expectedCloudRev ?? -1
        const submitConditional = async (grantsToWrite: DesktopMiniAppGrantInput[], expectedRev: number) => {
          const mode = computeDesktopEffectiveGrantMode(grantsToWrite, session.permissions, session.privacyTier)
          return await this.options.extensionPost(
            '/api/v1/miniapps/grants/upsert-conditional',
            {
              installation_id: session.installationId,
              extension_id: session.extensionId,
              version: session.version,
              web_sha256: session.webSha256,
              grants: grantsToWrite,
              expected_grant_revision: expectedRev,
              ...(mode ? { grant_mode: mode } : {}),
              ...(session.shareRef ? { share_ref: session.shareRef } : {}),
            },
            input.signal,
          )
        }
        let writeRes: unknown
        let finalExpectedRev = writeRev
        try {
          writeRes = await submitConditional(sanitized, writeRev)
        } catch (error) {
          if (!ArkmeDesktopMiniAppRuntime.isGrantConflictError(error)) {
            throw error
          }
          const latest = await this.fetchCloudGrantState(
            session.installationId,
            session.extensionId,
            localPriorForCloud,
            input.signal,
          )
          // Single-scope toggle retries ONCE only if the fresh cloud record still matches this artifact.
          if (
            input.toggle
            && latest.ok
            && latest.exists
            && !latest.revoked
            && ArkmeDesktopMiniAppRuntime.doesCloudGrantMatchSessionArtifact(latest.authoritativePrior, session)
          ) {
            const retryBase = this.projectCloudGrantsForDesktop(
              latest.authoritativePrior.grants,
              localPriorForCloud,
              session.permissions,
              session.installationId,
              session.extensionId,
            ).forSession
            const retrySanitized = ArkmeDesktopMiniAppRuntime.buildToggledGrants(session, declaredByScope, input.toggle, retryBase)
            ArkmeDesktopMiniAppRuntime.validateSanitizedGrantInvariants(session, retrySanitized, isStrictScopeReductionToggle)
            try {
              writeRes = await submitConditional(retrySanitized, latest.grantRevision)
              sanitized = retrySanitized
              finalExpectedRev = latest.grantRevision
            } catch (retryError) {
              if (!ArkmeDesktopMiniAppRuntime.isGrantConflictError(retryError)) {
                throw retryError
              }
              const newest = await this.fetchCloudGrantState(
                session.installationId,
                session.extensionId,
                localPriorForCloud,
                input.signal,
              )
              this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, newest)
            }
          } else {
            this.refreshSessionFromCloudConflict(session, localPriorForCloud, currentRevision, latest)
          }
        }
        nextCloudRev = ArkmeDesktopMiniAppRuntime.extractNextCloudGrantRevision(writeRes, finalExpectedRev)
        session.cloudGrantRevision = nextCloudRev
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
          declaredRequiredScopes: session.permissions.filter((p) => p.required).map((p) => p.scope),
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
        nextCloudRev,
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
    this.touchSession(input.sessionId, session)
    const lifecycleSignal = session.lifecycleController?.signal
    const mergedSignal = input.signal && lifecycleSignal
      ? AbortSignal.any([input.signal, lifecycleSignal])
      : (input.signal ?? lifecycleSignal)
    const result = await executeHandleBridgeCallWithSession(this.createBridgeHost(), session, { ...input, signal: mergedSignal })
    if (!isSessionAlive()) return accountChangedReply()
    return result
  }

  private finalizeOpenActivities(session: DesktopMiniAppSessionInternal, targetVisitId?: string): void {
    finalizeSessionOpenActivities(this.createBridgeHost(), session, targetVisitId)
  }

  private validateManifestConversationContext(
    manifest: Record<string, unknown>,
    ctx?: DesktopMiniAppConversationContext,
    extensionId?: string,
  ): DesktopMiniAppConversationContext | undefined {
    return validateManifestConversationContext(manifest, ctx, extensionId)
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
    // Single write-gate: conversation-bound and shareRef-authorized sessions never leak into
    // the generic marketplace `latest` preload slot.
    if (!options?.excludeFromLatest && !input.shareRef?.trim() && !input.conversationContext) {
      this.latestSessionId = sessionId
    }
    while (this.sessions.size > 24) {
      const oldestKey = this.sessions.keys().next().value
      if (!oldestKey) break
      this.destroySession(oldestKey)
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
      ...(s.visibility ? { visibility: s.visibility } : {}),
      ...(s.miniAppKind ? { miniAppKind: s.miniAppKind } : {}),
      ...(s.hasRoomCapability ? { hasRoomCapability: true } : {}),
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

  /** Immediately aborts in-flight archive media/imports and clears ALL active sessions on account switch/logout. */
  purgeSessionsForAccountSwitch(): void {
    this.accountEpoch += 1
    this.options.chatArchiveBridge?.abortAllImportJobsForAccountSwitch?.()
    this.pendingConfirmations.clear()
    this.lastSurfaceRefreshAtBySession.clear()
    this.localTeamCollections.clear()
    this.latestSessionId = undefined
    const env = this.options.environment ?? 'prod'
    for (const s of this.sessions.values()) {
      if (typeof s.userId === 'number' && s.userId > 0) this.localStorageManager.bumpAllEpochsForUser(env, s.userId)
    }
    for (const sid of [...this.sessions.keys()]) {
      this.destroySession(sid)
    }
  }

  async waitCollectionChanges(input: {
    sessionId: string
    lastKnownSeq: number
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<{ changed: boolean; latest_seq: number; collections?: string[]; full_resync_required?: boolean; active?: boolean }> {
    return await waitSessionCollectionChanges(this.createBridgeHost(), input)
  }
}
