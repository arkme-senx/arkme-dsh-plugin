import { createGameAssetHandler } from './game-assets.js'
import { resolveExtensionTrustedSigningKeys } from './extensions/trusted-signing-keys.js'
import { configurePersistentArkmeTrustedSigningKeys } from './extensions/persistent-runtime.js'
import { LocalRecorderOwner } from './local-recorder/owner.js'
import { LocalCaseOwner } from './local-case/owner.js'
import { createLocalRecorderMediaHandler } from './local-recorder/routes.js'
import { AccountModelConnector } from './account-model-connector.js'
import { registerAccountModelAdapter,registerAccountModelDefault } from './account-model-adapter.js'
import { registerModelHubChatAdapter } from './model-hub-adapter.js'
import { registerModelHubCapabilitiesContext, registerModelHubTools } from './model-hub-tools.js'
import type {} from '@deepseek-ai/dsh-host-directory-picker'
import {createScreenshotEditorRoutes} from './screenshot-editor-route.js'
import { RealtimeDictationSocket } from './realtime-dictation-socket.js'
import { resolveHostPolicy } from './host-policy.js'
import { readLocalContentProof } from './dsh-remote/history-content-proof.js'
import { arkmeDesktopBridgeConfigFromEnv } from './services/desktop-attention-bridge.js'
import { AppMigrationManager, migrationStateRoot } from './app-migration.js'
import { DshNativeSocket } from './dsh-remote/native-socket.js'
import { registerManagedTurnFunding } from './managed-ai/operation.js'
import { DshNativeHistoryCache } from './dsh-remote/native-history-cache.js'
import { DshNativeTransport } from './dsh-remote/native-transport.js'
import { DshAccountSessions } from './dsh-remote/account-sessions.js'
import { accountSessionTools } from './dsh-remote/account-session-tools.js'
import { adaptSessionPersistence } from './dsh-remote/session-persistence.js'
import { DshCloudImageSync } from './dsh-remote/cloud-images.js'
import { currentDesktopSessionTool } from './dsh-remote/current-session-tool.js'
import { HARNESS_SESSION_CLIENT_PATH } from './harness-embed-contract.js'
import { HARNESS_LAYOUT_MODULES, type HarnessLayoutPart } from './harness-conversation-layout-contract.js'
import { harnessConversationLayoutAsset, readHarnessConversationLayout } from './harness-conversation-layout-assets.js'
import { readInstalledPluginVersion } from './plugin-update.js'
import { DshConnectionDiagnostics } from './dsh-remote/connection-diagnostics.js'
import { createArkmePooledFetch, tryConfigureIpv4FirstDns } from './services/http-transport.js'
import { createDesktopLifecycleReader } from './services/desktop-attention-bridge.js'
import { homedir } from 'node:os'
import { readFileSync, realpathSync } from 'node:fs'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'

export { createOpenClawCliAdapter } from './openclaw/index.js'
import { AntigravityRemoteDispatchController } from './antigravity-remote-dispatch.js'
import { createOpenClawCliAdapter, createOpenClawCommandRunner, createOpenClawFileSecretStore, createOpenClawProvisioner } from './openclaw/index.js'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { registerDSHAgentInputRecordSync } from './dsh-agent-input-sync.js'
import { createArkmeHostApi } from './host-api.js'
import { readDirectoryPage } from './directory-reader.js'
import { openDshHostPath, pickDshHostDirectory } from './dsh-host-capabilities.js'
import { ARKME_HARNESS_EMBED_PATH, ARKME_HARNESS_MODEL_CLIENT_PATH, ARKME_HARNESS_ONBOARDING_CLIENT_PATH, ARKME_HARNESS_TRAJECTORY_CLIENT_PATH, ARKME_HARNESS_SIDEBAR_CLIENT_PATH, ARKME_NATIVE_SELECTION_CLIENT_PATH } from './harness-embed-contract.js'
import {
  createHarnessEmbedRouteHandler,
  dshRootDocumentHeaders,
  type DshWebBootGraph,
} from './harness-embed-route.js'
import { createOutgoingCallAssetHandler } from './outgoing-call-assets.js'
import { createArkmeTeamHistoryExportHandler, createArkmeTeamMediaHandler, createArkmeMediaHandler, createArkmeUploadHandler, createArkmeLocalFileHandler, createArkmeSelfRoleAvatarHandler } from './rich-media-routes.js'
import { createArkmeRecordingImportHandler, scavengeRecordingImportTemporaryFiles } from './recording-import-routes.js'
import { createArkmeVoiceprintEnrollmentHandler } from './voiceprint-routes.js'
import { createArkmeSecureValueStore, createArkmeSessionStore } from './keychain-store.js'
import { createDesktopChatArchiveBridge } from './miniapps/chat-import-host-bridge.js'
import { createDesktopSystemAccountBridge } from './miniapps/system-account-host-bridge.js'
import { HttpManagedOpenApiControlPlane } from './openapi-mcp/control-plane.js'
import { ManagedOpenApiMcpController } from './openapi-mcp/controller.js'
import { SecureManagedOpenApiCredentialStore } from './openapi-mcp/credential-store.js'
import { registerManagedOpenApiMcpExecutionFence } from './openapi-mcp/execution-fence.js'
import { HttpOpenApiMcpManifestSource } from './openapi-mcp/manifest-source.js'
import { CordisOpenApiMcpRuntime } from './openapi-mcp/mcp-runtime.js'
import { HttpOpenApiCapabilityGateway } from './openapi-capability-gateway.js'
import { TeamService } from './services/team-service.js'
import { FileOpenApiMcpReconcileLock, managedOpenApiMcpReconcileLockPath } from './openapi-mcp/reconcile-lock.js'
import { ObservedArkmeSessionStore } from './openapi-mcp/session-observer.js'
import { registerOpenApiMcpLifecycleTools, registerExternalAiGrantTool } from './openapi-mcp/status-tool.js'
import { ArkmeLocalDatabase } from './local-database.js'
import * as dshSessionSurface from '@deepseek-ai/dsh-session/surface'
import { createManagedAiLlmAdapter, registerManagedAiProvider } from './managed-ai/adapter.js'
import { DayRecapService } from './services/day-recap-service.js'
import {
  ArkmePluginUpdateManager,
  validatePluginUpdateArtifactOrigin,
  validatePluginUpdateServiceOrigin,
} from './plugin-update.js'
import { ArkmeRealtimeEvents } from './realtime-events.js'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import {
  runLegacyTeamCodexCleanup,
  shouldRunLegacyTeamCodexCleanupOnStartup,
} from './legacy-team-codex-cleanup.js'
import { ArkmeExtensionInstallStore } from './extensions/install-store.js'
import { ArkmeDesktopExtensionQuarantine } from './extensions/desktop-quarantine.js'
import { ArkmeExtensionInstallTasks, type ArkmeAgentRegistryLike } from './extensions/install-tasks.js'
import { createArkmeExtensionIconReadHandler, createArkmeExtensionIconUploadHandler } from './extensions/icon-routes.js'
import { createArkmeExtensionPreviewReadHandler, createArkmeExtensionPreviewUploadHandler } from './extensions/preview-routes.js'
import { ArkmeExtensionManager } from './extensions/manager.js'
import { invokePersistentArkmeExtension } from './extensions/persistent-runtime.js'
import { invokeArkmeBundle } from './extensions/bundle-runtime.js'
import { ExtensionPublishClient } from './extensions/publish-client.js'
import {
  ArkmeExtensionShareDiscoveryRelay,
  DEFAULT_EXTENSION_SHARE_DISCOVERY_PORT,
} from './extensions/share-discovery-relay.js'
import {
  ARKME_DESKTOP_MANAGED_RESTART_EXIT_CODE,
  ArkmeExtensionProfileInstaller,
} from './extensions/profile-installer.js'
import { ArkmeOwnedExtensionInventory } from './extensions/owned-inventory.js'
import { ArkmeOwnedExtensionRefs } from './extensions/owned-refs.js'
import { ArkmeOwnedExtensionStore } from './extensions/owned-store.js'
import type { DynamicCordisRunnerLike } from './extensions/types.js'
import { ArkmeStateStore } from './state-store.js'
import { registerArkmeExtensionTools } from './tools/extensions/index.js'
import { registerArkmeMiniAppTools } from './tools/miniapps/index.js'
import {
  ArkmeDesktopMiniAppRuntime,
  launchSystemBrowserUrl,
  openTrustedTaskFormExternalUrl,
} from './miniapps/desktop-runtime.js'
import { createArkmeDocsSsoCompleteHandler } from './docs-sso-routes.js'
import { ensureDshProcessPathHydrated } from './login-shell-path.js'
import { ArkmeToolSurface, registerArkmeTools } from './tools/index.js'
import type { ArkmeToolProfile, ArkmeToolSurfaceMode } from './tools/index.js'
import type { ArkmeEnvironment } from './types.js'
import { createDshGatewayApi, type DshGatewayLike } from './dsh-remote/gateway-api.js'
import { DshApiProxyAdapter, type DshPublicApiProxyLike } from './dsh-remote/api-proxy-adapter.js'
import { DshRemoteCommandLedger } from './dsh-remote/command-ledger.js'
import { DshRemoteHttpControlPlane } from './dsh-remote/control-plane.js'
import { createDefaultDshRemoteSocket } from './dsh-remote/default-socket-factory.js'
import { ArkmeRemoteRealtimeHost } from './dsh-remote/host.js'
import { ArkmeRemoteRealtimeTransport, type DshRemoteSocketLike } from './dsh-remote/realtime-transport.js'
import { DshRemoteRuntimeStore } from './dsh-remote/runtime-store.js'
import { DshRemoteRuntimeSecretBroker } from './dsh-remote/runtime-secret-broker.js'
import { DshRemoteSessionOwnershipStore } from './dsh-remote/session-ownership-store.js'
import { DshRemoteTurnUploadOutbox } from './dsh-remote/turn-upload-outbox.js'
import type { DshRemoteHostFacade } from './dsh-remote/types.js'
import { registerArkoIdentity } from './arko-identity.js'
import { registerArkoMemoryContext } from './arko-memory-context.js'

export interface Config {
  environment: ArkmeEnvironment
  authBaseUrl: string
  subjectBaseUrl: string
  recordBaseUrl: string
  dataBaseUrl: string
  teamBaseUrl: string
  chatBaseUrl: string
  botBaseUrl: string
  imBaseUrl: string
  webrtcBaseUrl: string
  worldBaseUrl: string
  relationBaseUrl: string
  intelligentBaseUrl: string
  memoryCoreBaseUrl?: string
  audioBaseUrl: string
  deviceBaseUrl?: string
  pushBaseUrl?: string
  openApiBaseUrl: string
  openApiMcpEnabled: boolean
  extensionPublishBaseUrl: string
  docsBaseUrl?: string
  docsApiBaseUrl?: string
  extensionArtifactDirectory: string
  extensionTrustedSigningKeys: string
  extensionShareDiscoveryEnabled: boolean
  extensionShareDiscoveryPort: number
  routePath: string
  requestTimeoutMs: number
  maxTextLength: number
  toolProfile: ArkmeToolProfile
  toolSurfaceMode: ArkmeToolSurfaceMode
  relatedRecordingsEnabled: boolean
  geetestCaptchaId: string
  /** Public browser AK; enable JavaScript API and restrict allowed web origins in Baidu. */
  baiduMapBrowserAk?: string
  interwovenMomentsEnabled: boolean
  selfCalendarViewsEnabled: boolean
  recordingWorkbenchEnabled: boolean
  chatMemberJoinEventsEnabled: boolean
  richMediaRenderEnabled: boolean
  markdownQuickNotesEnabled: boolean
  markdownLongArticlesEnabled?: boolean
  richMediaSendEnabled: boolean
  maxUploadBytes: number
  stateDirectory: string
  keychainServicePrefix: string
  allowNonLoopback: boolean
  allowProduction: boolean
  updateCheckEnabled: boolean
  updateChannel: 'stable' | 'next'
  updateServiceBaseUrl: string
  updateArtifactBaseUrl: string
  appVersion: string
  updateCheckIntervalHours: number
  updateAllowLocalInstall: boolean
  openclawProfile: string
  shareWebsite: string
  dshRemoteFeatureEnabled: boolean
  dshRemoteSentryDsn?: string
  dshRemoteRealtimeBaseUrl: string
}

export {
  ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
  ARKME_TEST_TRUSTED_SIGNING_KEYS,
  resolveExtensionTrustedSigningKeys,
} from './extensions/trusted-signing-keys.js'
import {
  ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
  resolveOfficialTrustedSigningKeys,
  resolveSystemTrustedSigningKeys,
} from './extensions/trusted-signing-keys.js'
export const Config: Schema<Config> = Schema.object({
  environment: Schema.union(['test', 'prod']).default('test'),
  authBaseUrl: Schema.string().default('https://jotmo.senguo.me'),
  subjectBaseUrl: Schema.string().default('https://jotmo-subject.senguo.me'),
  recordBaseUrl: Schema.string().default('https://jotmo-record.senguo.me'),
  dataBaseUrl: Schema.string().default(''),
  teamBaseUrl: Schema.string().default(''),
  chatBaseUrl: Schema.string().default('https://jotmo-chat.senguo.me'),
  botBaseUrl: Schema.string().default('https://jotmo-bot.senguo.me'),
  imBaseUrl: Schema.string().default('https://jotmo-im.senguo.me'),
  webrtcBaseUrl: Schema.string().default('https://jotmo-webrtc.senguo.me'),
  worldBaseUrl: Schema.string().default('https://jotmo-world.senguo.me'),
  relationBaseUrl: Schema.string().default('https://jotmo-relation.senguo.me'),
  intelligentBaseUrl: Schema.string().default('https://jotmo-intelligent.senguo.me'),
  memoryCoreBaseUrl: Schema.string().default(''),
  audioBaseUrl: Schema.string().default('https://jotmo-audio.senguo.me'),
  deviceBaseUrl: Schema.string().default(''),
  pushBaseUrl: Schema.string().default(''),
  openApiBaseUrl: Schema.string().default(''),
  openApiMcpEnabled: Schema.boolean().default(true),
  docsBaseUrl: Schema.string().default(''),
  docsApiBaseUrl: Schema.string().default(''),
  extensionPublishBaseUrl: Schema.string().default(''),
  extensionArtifactDirectory: Schema.string().default(''),
  extensionTrustedSigningKeys: Schema.string().default(ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS),
  extensionShareDiscoveryEnabled: Schema.boolean().default(true),
  extensionShareDiscoveryPort: Schema.number().min(1).max(65535).default(DEFAULT_EXTENSION_SHARE_DISCOVERY_PORT),
  routePath: Schema.string().default('/arkme-self/api'),
  requestTimeoutMs: Schema.number().min(1000).max(120000).default(30000),
  maxTextLength: Schema.number().min(1).max(100000).default(20000),
  toolProfile: Schema.union(['business', 'atomic', 'hybrid', 'disabled']).default('business'),
  toolSurfaceMode: Schema.union(['compact', 'legacy']).default('compact'),
  relatedRecordingsEnabled: Schema.boolean().default(true),
  baiduMapBrowserAk: Schema.string().default(''),
  geetestCaptchaId: Schema.string().default('ec81315ab8b0f18a7bfa13602d01e307'),
  interwovenMomentsEnabled: Schema.boolean().default(true),
  selfCalendarViewsEnabled: Schema.boolean().default(true),
  recordingWorkbenchEnabled: Schema.boolean().default(true),
  chatMemberJoinEventsEnabled: Schema.boolean().default(true),
  stateDirectory: Schema.string().default(''),
  keychainServicePrefix: Schema.string().default('com.senqisi.dsh-arkme'),
  allowNonLoopback: Schema.boolean().default(false),
  allowProduction: Schema.boolean().default(false),
  updateCheckEnabled: Schema.boolean().default(true),
  updateChannel: Schema.union(['stable', 'next']).default('stable'),
  updateServiceBaseUrl: Schema.string().default('https://api.jotmo.cc'),
  updateArtifactBaseUrl: Schema.string().default(''),
  appVersion: Schema.string().default(''),
  updateCheckIntervalHours: Schema.number().min(1).max(168).default(12),
  updateAllowLocalInstall: Schema.boolean().default(true),
  richMediaRenderEnabled: Schema.boolean().default(true),
  markdownQuickNotesEnabled: Schema.boolean().default(false),
  markdownLongArticlesEnabled: Schema.boolean().default(true),
  richMediaSendEnabled: Schema.boolean().default(true),
  maxUploadBytes: Schema.number().min(1024).max(1024 * 1024 * 1024).default(500 * 1024 * 1024),
  openclawProfile: Schema.string().default('dev'),
  shareWebsite: Schema.string().default(''),
  dshRemoteFeatureEnabled: Schema.boolean().default(false),
  dshRemoteRealtimeBaseUrl: Schema.string().default(''),
  dshRemoteSentryDsn: Schema.string().default(''),
})

export const name = 'dsh-arkme'
export const inject = ['webServer', 'tools', 'systemPrompt', 'pluginInventory', 'clientModules']

interface DshClientModulesLike {
  graph(): DshWebBootGraph
}

export function readDshRuntimeVersion(dshBinPath: string): string | undefined {
  if (dshBinPath.trim() === '') return undefined
  // A source checkout can carry an unreleased/stale package version while its
  // workspace code already implements the current DSH contract. Only a built
  // CLI entry is authoritative release metadata; source runs keep the existing
  // extension compatibility baseline owned by ArkmeExtensionManager.
  if (dshBinPath.endsWith('/src/bin.ts') || dshBinPath.endsWith('\\src\\bin.ts')) return undefined
  try {
    let resolvedBinPath = dshBinPath
    try { resolvedBinPath = realpathSync(dshBinPath) } catch { /* Preserve metadata-only probes. */ }
    const manifest = JSON.parse(readFileSync(join(dirname(resolvedBinPath), '..', 'package.json'), 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)
      ? manifest.version
      : undefined
  } catch {
    return undefined
  }
}

export function resolveArkmeAppVersion(
  configuredAppVersion: string,
  environment: { ARKME_APP_VERSION?: string } = process.env,
): string | undefined {
  const configured = configuredAppVersion.trim()
  if (configured !== '') return configured
  const injected = environment.ARKME_APP_VERSION?.trim()
  return injected === undefined || injected === '' ? undefined : injected
}

export function resolvePluginUpdateEnabled(
  configured: boolean,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return configured && resolveHostPolicy(environment).capabilities.runtimeSelfUpdate && environment.ARKME_RUNTIME_MANAGED !== '1'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Headless Arkme data provider for trusted Host-side consumer plugins. */
    arkmeData: ArkmeService
    /** Public DSH gateway detected at runtime; only the remote allowlist is consumed. */
    apiProxy: DshPublicApiProxyLike
    /** Optional Host-owned authenticated Realtime socket carrier. */
    arkmeRemoteSocketFactory: ArkmeRemoteAuthenticatedSocketFactory
  }
}

export type ArkmeRemoteAuthenticatedSocketFactory = (input: {
  profileRef: string
  clientRef: string
  accessToken: string
  signal: AbortSignal
}) => DshRemoteSocketLike | Promise<DshRemoteSocketLike>

function dshRemoteClientId(accessToken: string): number | undefined {
  const parts = accessToken.split('.')
  if (parts.length !== 3) return undefined
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
    const clientId = claims.client_id ?? claims.clientId
    return typeof clientId === 'number' && Number.isSafeInteger(clientId) && clientId > 0 ? clientId : undefined
  } catch { return undefined }
}

export function resolveDshRemoteProfileRef(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const value = env.ARKME_DSH_RUNTIME_SCOPE_REF?.trim() || env.DSH_PROFILE?.trim() || 'web'
  return /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : 'web'
}

export function apply(ctx: Context, config: Config): void {
  const webPort = ctx.webServer.port
  if (webPort === undefined) throw new Error('Arkme requires a listening DSH web server')
  const hostPolicy = resolveHostPolicy()
  config = resolveArkmeConfig(ctx, config)
  if (hostPolicy.credentialServicePrefix !== undefined) config = {...config, keychainServicePrefix:hostPolicy.credentialServicePrefix}
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const dshBinPath = process.argv[1] ?? ''
  const dshRuntimeVersion = readDshRuntimeVersion(dshBinPath)
  const appVersion = resolveArkmeAppVersion(config.appVersion)
  const stateDirectory = config.stateDirectory.trim() || join(dshHome, 'arkme-self', config.environment)
  const stateStore = new ArkmeStateStore(stateDirectory)
  const localDatabase = new ArkmeLocalDatabase(stateDirectory, stateStore)
  const rawSessionStore = createArkmeSessionStore(`${config.keychainServicePrefix}.${config.environment}`)
  const sessionStore = new ObservedArkmeSessionStore(rawSessionStore)
  const pendingSessionStore = createArkmeSessionStore(`${config.keychainServicePrefix}.${config.environment}.pending-binding`)
  tryConfigureIpv4FirstDns()
  const fetchMocked = typeof fetch === 'function' && 'mock' in fetch
  const ownedPooledFetch = !fetchMocked ? createArkmePooledFetch() : undefined
  const service: ArkmeService = new ArkmeService(
    {
      ...config,
      ...(appVersion === undefined ? {} : { appVersion }),
      fileStateDirectory: join(stateDirectory, 'files'),
      recordingImportDirectory: join(stateDirectory, 'recording-imports'),
      recordManifestImportEnabled: true,
    },
    sessionStore,
    localDatabase,
    ownedPooledFetch ?? fetch,
    pendingSessionStore,
    undefined,
    undefined,
    undefined,
    () => ctx.get('sessionQuery'),
    assertAccount => new DayRecapService({
      assertAccount,
      adapter: scope => createManagedAiLlmAdapter({
        intelligentBaseUrl: config.intelligentBaseUrl,
        credentialOwner: {
          resolveManagedAccessCredential: async () => {
            const resolved = await service.resolveManagedAccessSessionCredential()
            if (!resolved.sessionKey.startsWith(`${scope}:`)) {
              throw new ArkmePluginError('day-recap-account-changed', '账号已变化，请重新打开日历', false, 409)
            }
            return resolved.credential
          },
          resolveManagedAccessSessionCredential: async () => {
            const resolved = await service.resolveManagedAccessSessionCredential()
            if (!resolved.sessionKey.startsWith(`${scope}:`)) {
              throw new ArkmePluginError('day-recap-account-changed', '账号已变化，请重新打开日历', false, 409)
            }
            return resolved
          },
          refreshManagedAccessSessionCredential: async (sessionKey, staleBearer, signal) => {
            if (!sessionKey.startsWith(`${scope}:`)) return undefined
            return await service.refreshManagedAccessSessionCredential(sessionKey, staleBearer, signal)
          },
        },
      }),
    }),
  )
  service.attachExportDirectoryPicker(signal => pickDshHostDirectory(ctx, signal))
  const toolSurface = new ArkmeToolSurface({
    ctx,
    mode: config.toolSurfaceMode ?? 'compact',
    profile: config.toolProfile,
    openApiMcpEnabled: config.openApiMcpEnabled,
  })
  const openApiMcpCredentialNamespace = `${config.keychainServicePrefix}.${config.environment}.openapi-mcp`
  const openApiMcpController = new ManagedOpenApiMcpController({
    mountMcp: config.openApiMcpEnabled,
    sessionStore,
    accessCredentialProvider: service,
    controlPlane: new HttpManagedOpenApiControlPlane(config.openApiBaseUrl, fetch, config.requestTimeoutMs),
    manifestSource: new HttpOpenApiMcpManifestSource(config.openApiBaseUrl, fetch, config.requestTimeoutMs),
    credentialStore: new SecureManagedOpenApiCredentialStore(createArkmeSecureValueStore(openApiMcpCredentialNamespace)),
    runtime: new CordisOpenApiMcpRuntime(ctx, config.openApiBaseUrl, config.requestTimeoutMs),
    reconcileLock: new FileOpenApiMcpReconcileLock(managedOpenApiMcpReconcileLockPath(openApiMcpCredentialNamespace)),
    logger: ctx.logger,
  })
  toolSurface.attachOpenApiMcpController(openApiMcpController)
  const teamService = new TeamService(
    new HttpOpenApiCapabilityGateway(config.openApiBaseUrl, openApiMcpController, fetch),
    service,
    service.ownerReads,
  )
  if (process.env.ARKME_DSH_ENGINE_ONLY !== '1' && shouldRunLegacyTeamCodexCleanupOnStartup(process.env)) {
    try {
      runLegacyTeamCodexCleanup({ stateDirectory })
    } catch {
      // Best-effort startup cleanup must never block plugin initialization.
    }
  }
  ctx.provide('arkmeDirectory', { list: (section, options) => readDirectoryPage(service, teamService, section, options) })
  sessionStore.attach(openApiMcpController)
  ctx.effect(
    () => ctx.tools.guard(execution => openApiMcpController.guardToolExecution(execution.name)),
    'dsh-arkme: managed OpenAPI MCP account guard',
  )
  ctx.effect(
    () => registerManagedOpenApiMcpExecutionFence(ctx, openApiMcpController),
    'dsh-arkme: managed OpenAPI MCP execution fence',
  )
  service.attachLocalFileOpener(async (path, signal) => {
    await openDshHostPath(ctx, path, signal)
  })
  let accountSessions: DshAccountSessions | undefined
  let remoteHost: DshRemoteHostFacade | undefined
  service.setNativeAnnotationSource(async (target, signal) => {
    if (!remoteHost?.annotationSource) throw new ArkmePluginError('native-annotation-source-not-ready', '来源电脑尚未准备好标记同步', true, 503)
    return await remoteHost.annotationSource(target.sessionRef, target.eventSeq, signal)
  }, () => remoteHost?.getStatus().runtimeRef)
  const openClawStateDirectory = join(stateDirectory, 'openclaw')
  const openClawCli = createOpenClawCliAdapter({
    profile: config.openclawProfile,
    run: createOpenClawCommandRunner({ timeoutMs: config.requestTimeoutMs }),
  })
  service.attachOpenClawProvisioner(createOpenClawProvisioner({
    cli: openClawCli,
    secretStore: createOpenClawFileSecretStore({ rootDir: join(openClawStateDirectory, 'secrets') }),
    workspaceRoot: join(openClawStateDirectory, 'workspaces'),
    isRuntimeOnline: async botRef => (await service.listBots()).items.some(bot => bot.botRef === botRef && bot.status === 'online'),
  }))
  const extensionDirectory = config.extensionArtifactDirectory.trim() || join(dshHome, 'arkme-self', 'extensions')
  const extensionStore = new ArkmeExtensionInstallStore(extensionDirectory)
  const clientModules = (ctx as Context & { clientModules: DshClientModulesLike }).clientModules
  const migrationManager = new AppMigrationManager({
    enabled: process.env.ARKME_DESKTOP_MANAGED_RESTART === '1' && arkmeDesktopBridgeConfigFromEnv(process.env) !== undefined,
    currentVersion: process.env.ARKME_APP_VERSION ?? '',
    platform: process.platform, architecture: process.arch,
    stateDirectory: migrationStateRoot(dshHome, config.environment),
    serviceOrigin: config.updateServiceBaseUrl,
    artifactOrigin: config.updateArtifactBaseUrl.trim() || 'https://d.jiwo.cc',
  })
  const updateManager = new ArkmePluginUpdateManager({
    enabled: resolvePluginUpdateEnabled(config.updateCheckEnabled),
    channel: config.updateChannel,
    updateServiceBaseUrl: config.updateServiceBaseUrl,
    ...(config.updateArtifactBaseUrl.trim() === '' ? {} : { updateArtifactBaseUrl: config.updateArtifactBaseUrl }),
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(dshRuntimeVersion === undefined ? {} : { dshVersion: dshRuntimeVersion }),
    intervalMs: config.updateCheckIntervalHours * 60 * 60_000,
    stateDirectory,
    logger: ctx.logger,
    installRuntime: {
      dshHome,
      profileName: 'web',
      healthUrl: `http://127.0.0.1:${String(webPort)}${config.routePath}`,
      allowLocalInstall: config.updateAllowLocalInstall,
      disabledProfilePackages: () => extensionStore.list().flatMap(item =>
        !item.enabled && item.profilePackageName !== undefined ? [item.profilePackageName] : []),
      ...(process.env.ARKME_DESKTOP_MANAGED_RESTART === '1'
        && process.env.ARKME_DESKTOP_MANAGED_RESTART_PLAN_PATH !== undefined
        ? {
            supervisedExitCode: ARKME_DESKTOP_MANAGED_RESTART_EXIT_CODE,
            supervisedPlanPath: process.env.ARKME_DESKTOP_MANAGED_RESTART_PLAN_PATH,
            ...(process.env.ARKME_HARNESS_LOG_PATH === undefined
              ? {}
              : { harnessLogPath: process.env.ARKME_HARNESS_LOG_PATH }),
          }
        : {}),
    },
  })
  const extensionShareDiscovery = new ArkmeExtensionShareDiscoveryRelay({
    actualPort: webPort,
    discoveryPort: config.extensionShareDiscoveryPort ?? DEFAULT_EXTENSION_SHARE_DISCOVERY_PORT,
    enabled: config.extensionShareDiscoveryEnabled !== false,
    logger: ctx.logger,
  })
  const extensionProfileDirectory = join(dshHome, 'profiles', 'web')
  const extensionProfileInstaller = new ArkmeExtensionProfileInstaller({
    dshHome,
    profileName: 'web',
    execPath: process.execPath,
    dshBinPath,
    execArgv: process.execArgv,
    stateDirectory,
    healthUrl: `http://127.0.0.1:${String(webPort)}${config.routePath}`,
    restartArgv: [...process.execArgv, ...process.argv.slice(1)],
    helperPath: fileURLToPath(new URL('../lib/extension-profile-restart-helper.js', import.meta.url)),
    installStoreDirectory: extensionDirectory,
    ...(process.env.ARKME_DESKTOP_MANAGED_RESTART === '1'
      && process.env.ARKME_DESKTOP_MANAGED_RESTART_PLAN_PATH !== undefined
      ? {
          supervisedExitCode: ARKME_DESKTOP_MANAGED_RESTART_EXIT_CODE,
          supervisedPlanPath: process.env.ARKME_DESKTOP_MANAGED_RESTART_PLAN_PATH,
          ...(process.env.ARKME_RUNTIME_RELEASE_ID === undefined
            ? {}
            : { runtimeReleaseId: process.env.ARKME_RUNTIME_RELEASE_ID }),
        }
      : {}),
  })
  const pluginInventory = ctx.get('pluginInventory') as import('./extensions/manager.js').ArkmePluginInventoryLike
  const desktopQuarantine = new ArkmeDesktopExtensionQuarantine({
    dshHome,
    environment: config.environment,
    installStore: extensionStore,
    setProfileEnabled: async (packageName, enabled) => {
      await extensionProfileInstaller.setEnabled(packageName, enabled)
    },
    requestRestart: async ({ packageName }) => {
      await extensionProfileInstaller.restartDesktopQuarantine({ packageName })
    },
    isPackageActive: async packageName => (await pluginInventory.list()).entries.some(entry =>
      entry.moduleName === packageName && entry.enabled && entry.fiberPhase === 'active'),
  })
  void desktopQuarantine.reconcile().catch(error => {
    ctx.logger.warn('Arkme desktop extension quarantine reconciliation failed: %s', error instanceof Error ? error.message : String(error))
  })
  const ownedExtensionStore = new ArkmeOwnedExtensionStore(extensionDirectory)
  const ownedExtensionRefs = new ArkmeOwnedExtensionRefs()
  const ownedExtensionHostInstanceId = randomUUID()
  const extensionClient = new ExtensionPublishClient(
    async <T>(
      path: string,
      body: Record<string, unknown>,
      signal?: AbortSignal,
      options?: { expectedUserId?: number },
    ) => await service.extensionPost<T>(path, body, signal, options),
    fetch,
    config.requestTimeoutMs,
  )
  let extensionManager: ArkmeExtensionManager | undefined
  let extensionInstallTasks: ArkmeExtensionInstallTasks | undefined
  let ownedExtensionInventory: ArkmeOwnedExtensionInventory | undefined
  ctx.provide('arkmeData', service)
  ctx.effect(async () => {
    await service.accountScope.start()
    return () => undefined
  }, 'dsh-arkme: desktop account scope attestation')
  ctx.effect(() => service.accountScope.subscribe(() => { void service.deviceLockStatus().catch(() => undefined) }), 'dsh-arkme: desktop device lock lifecycle')
  ctx.inject(['llm'], modelCtx => {
    const scope=async()=>{const userId=service.accountScope.readyAccountUserId();if(userId===undefined)throw new Error('请先登录即我');return `${config.environment}:${userId}`}
    const connector=new AccountModelConnector(modelCtx,service,config.intelligentBaseUrl,createArkmeSecureValueStore(`${config.keychainServicePrefix}.model-connector.${config.environment}`),join(stateDirectory, 'account-model-usage'),scope)
    registerAccountModelDefault(modelCtx,service,createArkmeSecureValueStore(`${config.keychainServicePrefix}.model-default.${config.environment}`),scope)
    modelCtx.effect(()=>connector.start(),'dsh-arkme: local account model connector')
    modelCtx.on('llm/stream',(options,next)=>connector.observe(options,next))
    const funding = registerManagedTurnFunding(modelCtx, config.intelligentBaseUrl)
 registerAccountModelAdapter(modelCtx,service,config.intelligentBaseUrl,scope)
    registerModelHubChatAdapter(modelCtx, service, config.intelligentBaseUrl, scope)
    registerManagedAiProvider(modelCtx, {
      intelligentBaseUrl: config.intelligentBaseUrl,
      credentialOwner: service,
      resolveAttachmentReader: () => modelCtx.get('attachments'),
      prepareOperation: (request, bearer) => funding.prepare(request, bearer),
      updateOperationBearer: (operationUid, staleBearer, nextBearer) => {
        funding.updateOperationBearer(operationUid, staleBearer, nextBearer)
      },
    })
  })
  registerDSHAgentInputRecordSync(ctx, service, {
    onAccountChange: listener => service.accountScope.subscribe(listener),
  })
  const currentAccountUserId = async () => {
    await service.accountScope.start()
    return (await service.accountScope.scopedSession())?.userId
  }
  registerArkoIdentity(ctx as never, {
    currentUserId: currentAccountUserId,
    readPersona: signal => service.arkoPersona(signal),
    onProfile: listener => service.onArkoProfile(listener),
    onAccountChange: listener => service.accountScope.subscribe(listener),
  })
  registerArkoMemoryContext(ctx as never, {
    currentUserId: currentAccountUserId,
    readSummary: signal => service.memorySummarySnapshot(signal),
    readTurnContext: input => service.memoryContext({
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      purpose: 'coding',
      currentMessage: input.currentMessage,
      recentTurns: input.recentTurns,
      signal: input.signal,
    }),
    onAccountChange: listener => service.accountScope.subscribe(listener),
    onMemoryChanged: listener => service.onMemoryChanged(listener),
  })
  registerArkmeTools(ctx, service, config.toolProfile, {
    currentAccount: async () => (await sessionStore.read())?.userId,
    withGroupMemberInvalidation: (groups, execute) => service.withGroupMemberInvalidation(groups, execute),
  }, toolSurface)
  registerModelHubTools(ctx, service, config.toolProfile)
  registerModelHubCapabilitiesContext(ctx as never, {
    currentUserId: currentAccountUserId,
    readCapabilities: signal => service.modelHubArkoCapabilities(undefined, signal),
    onAccountChange: listener => service.accountScope.subscribe(listener),
    onModelHubChanged: listener => service.onModelHubChanged(listener),
  })
  // Hydrate DSH process PATH asynchronously from the user's login shell (DSH-only; never runs
  // in standalone-core or Electron cold start) so local bash tool calls see npm/node/brew/etc.
  void ensureDshProcessPathHydrated(ctx.logger)
  configurePersistentArkmeTrustedSigningKeys(
    resolveExtensionTrustedSigningKeys(config.environment, config.extensionTrustedSigningKeys),
  )
  const miniAppDesktopRuntime = new ArkmeDesktopMiniAppRuntime({
    extensionPost: async <T>(
      path: string,
      body: Record<string, unknown>,
      signal?: AbortSignal,
      reqOpts?: { headers?: Record<string, string> },
    ) => await service.extensionPost<T>(
      path,
      body,
      signal,
      {
        ...(path === '/api/v1/miniapps/collection/events/wait'
          ? { lane: 'background-read', requestTimeoutMs: 35_000 }
          : {}),
        ...(reqOpts?.headers ? { extraHeaders: reqOpts.headers } : {}),
      },
    ),
    runtimeInvoke: async (body, signal) => await service.extensionRuntimeInvoke(body, signal),
    currentUserId: async () => (await sessionStore.read())?.userId,
    webPort,
    environment: config.environment,
    openExternalUrl: (url) => openTrustedTaskFormExternalUrl(url),
    trustedSigningKeys: resolveExtensionTrustedSigningKeys(config.environment, config.extensionTrustedSigningKeys),
    systemTrustedSigningKeys: resolveSystemTrustedSigningKeys(config.environment),
    officialTrustedSigningKeys: resolveOfficialTrustedSigningKeys(config.environment),
    cacheDirectory: join(stateDirectory, 'miniapp-desktop-preview'),
    activityLedger: service.activityLedger,
    chatArchiveBridge: createDesktopChatArchiveBridge(service),
    systemAccountBridge: createDesktopSystemAccountBridge(service),
    resolveCommonGroupTarget: (target, signal) => service.resolveCommonGroupMiniAppTarget(target, signal),
    loadBoundConversationStats: async ({ conversationContext, timezone, timezoneOffsetMillis, startDate, endDate }, signal) => {
      const sourceRef = conversationContext.sourceRef?.trim() ?? ''
      if (!sourceRef) {
        throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
      }
      const page = await service.calendarChatStatistics({
        sourceRef,
        timezone,
        timezoneOffsetMillis,
        ...(signal ? { signal } : {}),
      })
      const filteredDays = page.days
        .filter((day) => day.count > 0 && (!startDate || day.bucketDate >= startDate) && (!endDate || day.bucketDate <= endDate))
        .map((day) => ({ date: day.bucketDate, count: day.count }))
      const messageCount = filteredDays.reduce((acc, day) => acc + day.count, 0)
      return {
        session_kind: conversationContext.kind === 'group' ? 'group' : 'direct',
        message_count: messageCount,
        active_days: filteredDays.length,
        // Preserve server all-time mutual_active_days when unfiltered (parity with iOS localChatStatsProvider).
        mutual_active_days: !startDate && !endDate ? (page.mutualActiveDays ?? 0) : 0,
        daily_data: filteredDays,
      }
    },
  })
  service.accountScope.subscribe(() => {
    miniAppDesktopRuntime.purgeSessionsForAccountSwitch()
  })
  registerArkmeMiniAppTools(
    ctx,
    async <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => await service.extensionPost<T>(path, body, signal),
    config.toolProfile,
    fetch,
    miniAppDesktopRuntime,
    (req, signal) => service.extractCreationContext(req, signal),
    service,
  )
  if (config.openApiMcpEnabled) registerOpenApiMcpLifecycleTools(ctx, openApiMcpController)
  registerExternalAiGrantTool(ctx, service)
  toolSurface.mount()
  ctx.inject(['dynamicCordisRunner', 'agents'], dynamicCtx => {
    const runner = (dynamicCtx as Context & { dynamicCordisRunner: DynamicCordisRunnerLike }).dynamicCordisRunner
    const agents = (dynamicCtx as Context & { agents: ArkmeAgentRegistryLike }).agents
    const manager = new ArkmeExtensionManager(
      extensionClient,
      extensionStore,
      runner,
      {
        artifactDirectory: extensionDirectory,
        trustedSigningKeys: resolveExtensionTrustedSigningKeys(config.environment, config.extensionTrustedSigningKeys),
        profileDirectory: extensionProfileDirectory,
        profileInstaller: extensionProfileInstaller,
        clientApiPath: config.routePath,
        pluginInventory,
        ...(dshRuntimeVersion === undefined ? {} : { dshRuntimeVersion }),
      },
    )
    extensionManager = manager
    void manager.reconcileInstallationMetrics().catch(error => {
      ctx.logger.warn('Arkme extension startup reconciliation failed: %s', error instanceof Error ? error.message : String(error))
    })
    const inventory = new ArkmeOwnedExtensionInventory({
      hostInstanceId: ownedExtensionHostInstanceId,
      profileDirectory: extensionProfileDirectory,
      profileName: 'web',
      store: ownedExtensionStore,
      refs: ownedExtensionRefs,
      providerState: async () => await service.providerState(),
      cloudList: async (input, signal) => await extensionClient.myList(input, signal),
      runner,
      agents,
      publish: async input => await manager.publish(input),
      publishBundle: async input => await manager.publishNativeBundleSource(input),
      lifecycle: {
        deleteCloud: async (extensionId, signal) => await manager.delete(extensionId, signal),
        uninstall: async input => await manager.uninstall(input),
        canUninstallWithoutAgent: extensionId => manager.canUninstallWithoutAgent(extensionId),
        installedProfilePackageName: extensionId => manager.installedProfilePackageName(extensionId),
        removeProfilePackage: async packageName => await manager.removeOwnedProfilePackage(packageName),
      },
    })
    ownedExtensionInventory = inventory
    const tasks = new ArkmeExtensionInstallTasks(
      manager,
      agents,
    )
    extensionInstallTasks = tasks
    registerArkmeExtensionTools(
      dynamicCtx,
      manager,
      inventory,
      service,
      config.toolProfile,
    )
    dynamicCtx.on('tools/result', (exec, result) => {
      if (exec.name !== 'cordis_define' || result.isError || exec.agent === undefined
        || result.value === null || typeof result.value !== 'object' || Array.isArray(result.value)) return
      const value = result.value as Record<string, unknown>
      if (typeof value.pluginId !== 'string' || value.pluginId.trim() === '') return
      void service.providerState().then(state => {
        if (state.authStatus === 'authenticated' && state.userId !== undefined) {
          inventory.captureCordisDefinition({ agentId: exec.agent!.id, pluginId: value.pluginId as string, creatorUserId: state.userId })
        }
      }).catch(() => { ctx.logger.warn('dsh-arkme: failed to bind Cordis extension ownership') })
    })
    dynamicCtx.effect(() => () => {
      if (extensionManager === manager) extensionManager = undefined
      if (extensionInstallTasks === tasks) extensionInstallTasks = undefined
      if (ownedExtensionInventory === inventory) ownedExtensionInventory = undefined
      tasks.dispose()
    }, 'dsh-arkme: marketplace dynamic runner bridge')
  })
  const attachRemoteApi = (apiCtx: Context, publicApi: DshPublicApiProxyLike, nativeTransport?: DshNativeTransport) => {
    if (remoteHost !== undefined) return
    const agentDefaultModel = apiCtx.get('agentDefaultModel') as {
      currentSelection?: () => unknown
    } | undefined
    const sessionPersistence = adaptSessionPersistence(apiCtx.get('sessionPersistence'))
    const llm = apiCtx.get('llm') as {
      resolveModelInfo?: (provider: string, model: string, signal?: AbortSignal) => Promise<{ inputModalities?: readonly string[] }>
    } | undefined
    const apiProxy = new DshApiProxyAdapter(
      publicApi,
      {
        ...(typeof llm?.resolveModelInfo !== 'function' ? {} : {
          modelInputModalities: async (provider: string, model: string) =>
            (await llm.resolveModelInfo!(provider, model, AbortSignal.timeout(2_000))).inputModalities,
        }),
        ...(typeof agentDefaultModel?.currentSelection !== 'function'
          ? {}
          : { defaultModelSelection: () => agentDefaultModel.currentSelection!() }),
      },
    )
    apiCtx.effect(() => service.attachModelDirectoryReader(() => apiProxy.models()))
    service.accountScope.attachGuestConversationProbe(async () => {
      try {
        let cursor: string | undefined
        for (let page = 0; page < 200; page += 1) {
          const sessions = await apiProxy.sessions({ includeUngrouped: true, limit: 50, ...(cursor === undefined ? {} : { cursor }) })
          if (sessions.items.some(session => !session.blank)) return true
          if (sessions.nextCursor === undefined) return false
          cursor = sessions.nextCursor
        }
      } catch { /* An unreadable guest profile is claimed whole rather than silently discarded. */ }
      return true
    })
    const localSessions = apiCtx.get('arkmeLocalSessions')
    if (localSessions) service.setNativeAnnotationHistorySync((runtime, session, signal) => localSessions.annotationHistorySync(runtime, session, signal))
    if (localSessions) service.setNativeAnnotationAccess(
      (target, signal) => localSessions.resolveAnnotationTarget(target, signal),
      (target, signal) => localSessions.annotationSource(target, signal),
      (body, signal) => localSessions.cloud.post('/api/v1/dsh-remote/annotations/source-context', body, signal),
    )
    // The default-off feature must not construct platform credential stores,
    // open DSH muxes or otherwise affect the existing Arkme plugin lifecycle.
    if (!config.dshRemoteFeatureEnabled) return
    const injectedSocketFactory = apiCtx.get('arkmeRemoteSocketFactory') as ArkmeRemoteAuthenticatedSocketFactory | undefined
    const authenticatedSocketFactory: ArkmeRemoteAuthenticatedSocketFactory = injectedSocketFactory
      ?? (input => createDefaultDshRemoteSocket({
        realtimeBaseUrl: config.dshRemoteRealtimeBaseUrl,
        accessToken: input.accessToken,
        signal: input.signal,
      }))
    const profileRef = resolveDshRemoteProfileRef()
    const hostClientRef = `host_${createHash('sha256').update(`dsh-remote-host-client-v1\n${stateDirectory}\n${profileRef}`).digest('base64url')}`
    const diagnostics = new DshConnectionDiagnostics({
      dsn: config.dshRemoteSentryDsn ?? '', environment: config.environment,
      release: `arkme-plugin/${readInstalledPluginVersion()}`,
      path: join(stateDirectory, 'dsh-remote', 'connection-diagnostics.json'),
      log: fields => { ctx.logger.info('dsh-remote lifecycle %s', JSON.stringify({ ...fields, app_version: appVersion, harness_version: dshRuntimeVersion })) },
    })
    let lastRealtimeSession: import('./keychain-store.js').ArkmeSessionCredentials | undefined
    const realtime = new ArkmeRemoteRealtimeTransport(async input => {
      const session = await service.accountScope.scopedSession()
      if (session === undefined) throw new Error('Arkme session is unavailable')
      lastRealtimeSession = session
      return await authenticatedSocketFactory({ ...input, accessToken: session.accessToken })
    }, 10_000, {
      onDiagnostic: (event, fields) => diagnostics.record(event, fields),
      refreshAccessToken: async ({ signal }) => {
        const previous = lastRealtimeSession
        if (previous === undefined) return false
        const refreshed = await service.refreshRealtimeAccessSession(previous, signal)
        const current = await service.accountScope.scopedSession()
        return current !== undefined
          && current.userId === previous.userId
          && current.refreshToken === previous.refreshToken
          && refreshed.accessToken !== previous.accessToken
      },
    })
    const secretBroker = new DshRemoteRuntimeSecretBroker(createArkmeSecureValueStore(
      `${config.keychainServicePrefix}.${config.environment}.dsh-remote-desktop`,
    ))
    const controlPlane = new DshRemoteHttpControlPlane({
      post: async (path, body, signal) => localSessions
        ? await localSessions.cloud.post(path, body, signal)
        : await service.dshRemotePost<Record<string, unknown>>(path, body, signal),
    })
    const sessionOwnership = localSessions ? {
      claimUnownedAndListOwned: (input: Parameters<typeof localSessions.cloud.claimUnownedAndListOwned>[0]) => localSessions.cloud.claimUnownedAndListOwned(input),
      listOwned: (account: string, ids: string[]) => localSessions.cloud.listOwned(account, ids),
      ownerAccountId: (id: string) => localSessions.cloud.ownerAccountId(id),
    } : new DshRemoteSessionOwnershipStore(stateDirectory, profileRef)
    const desktopComputerName = process.env.ARKME_DESKTOP_COMPUTER_NAME?.trim()
    let imageSync: DshCloudImageSync | undefined
    const host = new ArkmeRemoteRealtimeHost({
      featureEnabled: config.dshRemoteFeatureEnabled,
      transportAvailable: true,
      ...(desktopComputerName ? { displayName: desktopComputerName } : {}),
      profileRef, hostClientRef, secretBroker,
      runtimeStore: new DshRemoteRuntimeStore(stateDirectory),
      sessionOwnership,
      captureImages: (account, runtime, session, entries) => imageSync?.capture(account, runtime, session, entries),
      controlPlane,
      realtime, apiProxy, ...(nativeTransport ? { nativeTransport } : {}),
      ...(localSessions ? { captureHistory: (sessionRef, signal) => localSessions.captureHistory(sessionRef, signal), sessionChannel: {
        readable: (runtime: string, session: string) => localSessions.hasSession(runtime, session),
        recover: (runtime: string, session: string, body: Record<string, unknown>, signal: AbortSignal) => localSessions.recoverChannel(runtime, session, body, signal),
        canonicalRuntime: (session: string) => localSessions.canonicalRuntime(session),
        ledgerForAccount: (_account: string, key: Buffer) => new DshRemoteCommandLedger(localSessions.commandLedgerDirectory, key),
        epoch: (runtime: string, session: string) => localSessions.channelEpoch(runtime, session),
        native: (runtime: string, session: string, body: Record<string, unknown>, signal: AbortSignal) => localSessions.channelRequest(runtime, session, body, signal),
      } } : {}),
      ...(sessionPersistence === undefined ? {} : { sessionPersistence }),
      readRecoveryProof: async (sessionId, through, signal) => {
          signal.throwIfAborted()
          const account = await service.accountScope.scopedSession()
          if (!account || !(await sessionOwnership.listOwned(String(account.userId), [sessionId])).has(sessionId)) throw new Error('当前账号没有本地会话')
          const proof = await readLocalContentProof(apiCtx.get('sessionPersistence'), sessionId, through, signal)
          signal.throwIfAborted()
          return proof
        },
      onDiagnostic: (event, fields) => diagnostics.record(event, fields),
      readLifecycle: createDesktopLifecycleReader(fetch),
      readSession: async () => {
        const session = await service.accountScope.scopedSession()
        diagnostics.resetAccount(session === undefined ? undefined : String(session.userId))
        diagnostics.tick()
        if (session === undefined) return undefined
        const clientId = dshRemoteClientId(session.accessToken)
        return clientId === undefined ? undefined : { userId: session.userId, clientId }
      },
      ledgerForAccount: (accountId, key) => new DshRemoteCommandLedger(join(
        stateDirectory, 'dsh-remote', 'ledger',
        createHash('sha256').update(`dsh-remote-ledger-account-v1\n${accountId}`).digest('base64url'),
      ), key),
      turnUploadForAccount: (accountId, key, maxObjectBytes, callbacks) => new DshRemoteTurnUploadOutbox({
        directory: join(
          stateDirectory, 'dsh-remote', 'history',
          createHmac('sha256', key)
            .update(`dsh-remote-history-account-v1\n${accountId}\n${profileRef}`)
            .digest('base64url'),
        ),
        profileRef,
        key,
        maxObjectBytes,
        controlPlane,
        onError: (error, sessionRef) => {
          callbacks.onError(error, sessionRef)
          ctx.logger.warn('dsh-arkme: Turn OSS upload deferred: %s', error instanceof Error ? error.message : String(error))
        },
        onFinalized: callbacks.onFinalized,
        ...(localSessions ? { canUploadSession: (sessionRef: string) => localSessions.cloud.ownsSession(sessionRef) } : {}),
      }),
    })
    let historyCache: DshNativeHistoryCache | undefined
    try { historyCache = new DshNativeHistoryCache(join(stateDirectory, 'dsh-remote', 'native-cache', config.environment)) }
    catch { ctx.logger.warn('dsh-arkme: local remote-history cache unavailable') }
    const directory = new DshAccountSessions({
      cloudHistoryValidators: dshSessionSurface as unknown as import('./dsh-remote/cloud-native-transport.js').CloudSurfaceValidators,
      ...(localSessions ? { observeLocalHistorySync: (notify, signal) => localSessions.observeHistorySync(notify, signal), observeLocalIdentity: row => { localSessions.identities.observe(row) }, localNative: (params: Record<string, unknown>, signal: AbortSignal) => localSessions.carrier(params, signal), localSession: (runtime: string, session: string) => localSessions.hasSession(runtime, session), localAccess: (runtime: string, session: string) => localSessions.sessionAccess(runtime, session) } : {}),
      ...(historyCache ? { historyCache } : {}),
      onCacheError: () => ctx.logger.warn('dsh-arkme: local remote-history cache read/write failed'),
      request: { post: async (path, body, signal) => await service.dshRemotePost<Record<string, unknown>>(path, body, signal) },
      requireAccount: async () => {
        const session = await service.accountScope.scopedSession()
        if (!service.accountScope.ready() || session === undefined) throw new ArkmePluginError('login-required', '请先登录当前 Arkme 账号', false, 401)
        return String(session.userId)
      },
      localAliasReader: {
        summaries: async (refs, signal) => {
          const account = await service.accountScope.scopedSession()
          if (!account || !service.accountScope.ready()) return new Map()
          const owned = await sessionOwnership.listOwned(String(account.userId), refs)
          signal.throwIfAborted()
          // Native transport already owns live list metadata. Directory folding
          // needs only account ownership, never a second all-session scan.
          return new Map(refs.filter(ref => owned.has(ref)).map(ref => [ref, { updatedAt: 0, projectionAsOfSeq: -1, running: false }]))
        },

      },
      localStatus: () => host.getStatus(),
      transport: realtime,
      connected: signal => realtime.whenConnected(AbortSignal.any([signal, AbortSignal.timeout(30_000)])),
    })
    accountSessions = directory
    remoteHost = host
    apiCtx.effect(() => {
      let active: Promise<void> | undefined
      let owner: string | undefined
      let controller = new AbortController()
      try {
        imageSync = new DshCloudImageSync(join(stateDirectory, 'dsh-remote', 'cloud-images'), {
          home: dshHome, environment: config.environment, ownership: sessionOwnership, directory,
          ...(localSessions ? {
            discoverRetired: (runtime, session, signal) => localSessions.discover(runtime, session, signal, { syncHistory: false }),
          } : {}),
          readCurrentImage: (image, signal) => apiCtx.get('attachments')?.readImage(image, signal),
          request: { post: (path, body, signal) => service.dshRemotePost(path, body, signal) },
          onError: () => ctx.logger.warn('dsh-arkme: cloud image upload deferred'),
        })
      } catch {
        ctx.logger.warn('dsh-arkme: cloud image queue unavailable')
        return () => {}
      }
      const queue = imageSync
      const timer = setInterval(() => {
        const status = host.getStatus()
        if (owner !== status.accountId) {
          owner = status.accountId
          controller.abort()
          controller = new AbortController()
        }
        if (active) return
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)])
        active = queue.tick(status, signal).catch(() => {
          if (!signal.aborted) ctx.logger.warn('dsh-arkme: cloud image scan deferred')
        }).finally(() => { active = undefined })
      }, 3000)
      timer.unref()
      return async () => {
        clearInterval(timer)
        controller.abort()
        imageSync = undefined
        await active
        queue.close()
      }
    }, 'arkme: DSH cloud images')

    if (config.toolProfile !== 'disabled') {
      apiCtx.effect(() => apiCtx.tools.register(currentDesktopSessionTool(host)), 'arkme: current DSH session read tool')
      for (const tool of accountSessionTools(directory)) apiCtx.effect(() => apiCtx.tools.register(tool), `arkme: ${tool.name}`)
    }
    apiCtx.effect(async () => {
      let lifecycleTail: Promise<void> = Promise.resolve()
      const reconcile = () => {
        directory.close()
        if (!service.accountScope.ready()) { host.cancelPendingConnection(); localSessions?.cancelHistoryRepair() }
        lifecycleTail = lifecycleTail.then(
          async () => { if (service.accountScope.ready()) { await localSessions?.start(); await localSessions?.enableHistoryRepair(); await host.start() } else { await localSessions?.suspendHistoryRepair(); await host.suspend() } },
          async () => { if (service.accountScope.ready()) { await localSessions?.start(); await localSessions?.enableHistoryRepair(); await host.start() } else { await localSessions?.suspendHistoryRepair(); await host.suspend() } },
        )
      }
      const unsubscribe = service.accountScope.subscribe(reconcile)
      service.accountScope.attachScopeCloseBarrier(async () => { await lifecycleTail })
      await lifecycleTail
      return async () => {
        unsubscribe()
        await lifecycleTail
        directory.close()
        historyCache?.close()
        if (accountSessions === directory) accountSessions = undefined
        if (remoteHost === host) remoteHost = undefined
        await localSessions?.suspendHistoryRepair()
        await host.stop()
        await diagnostics.close()
      }
    }, 'dsh-arkme: DSH remote Host lifecycle')
  }
  ctx.inject(['apiProxy'], apiCtx => {
    attachRemoteApi(apiCtx, apiCtx.apiProxy)
  })
  ctx.inject(['typertGateway', 'sessionController', 'workspaceController', 'sessions', 'connection', ...(process.env.ARKME_LOCAL_SESSION_ROOT ? ['arkmeLocalSessions'] : [])], apiCtx => {
    if (apiCtx.get('apiProxy') !== undefined) return
    const lifetime = new AbortController()
    const connection = apiCtx.connection
    // This trusted in-process bridge retains Arkme's account/session guards;
    // the caller cannot supply or change its DSH principal over the wire.
    const peer = connection.createPeer({ principal: { kind: 'owner' } })
    apiCtx.effect(() => async () => { lifetime.abort(); await peer.dispose() }, 'arkme: DSH Gateway API lifetime')
    attachRemoteApi(apiCtx, createDshGatewayApi(
      apiCtx,
      apiCtx.get('typertGateway') as DshGatewayLike,
      connection,
      lifetime.signal,
      peer,
    ), new DshNativeTransport(apiCtx.get('typertGateway') as DshGatewayLike, connection, peer))
  })
  const localRecorder = new LocalRecorderOwner(join(stateDirectory, 'local-recorders'), service, undefined, undefined, `${config.environment}:${config.audioBaseUrl}`)
  const localCase = new LocalCaseOwner(join(stateDirectory, 'local-cases'), service, undefined, undefined, `${config.environment}:${config.deviceBaseUrl ?? ''}`)
  ctx.effect(() => service.accountScope.subscribe(() => { localRecorder.cancelActive(); localCase.cancelActive() }), 'dsh-arkme: recorder account lifetime')
  const antigravityRemoteController = new AntigravityRemoteDispatchController({
    environment: config.environment,
    stateDirectory,
    teamBaseUrl: config.teamBaseUrl,
    allowNonLoopback: config.allowNonLoopback,
    logger: ctx.logger,
    service: {
      currentAccountScope: async () => {
        const session = await sessionStore.read()
        if (!session || !Number.isSafeInteger(session.userId) || session.userId <= 0) return undefined
        return { scope: `${config.environment}:${String(session.userId)}`, userId: session.userId }
      },
      resolveAccessToken: async () => (await service.resolveManagedAccessCredential()).reveal(),
      listBots: opts => service.listBots(opts),
      createBot: (input, opts) => service.createBot(input, opts),
      manageBotProfile: (botRef, opts) => service.manageBotProfile(botRef, opts),
      revealManagedBotToken: (botRef, opts) => service.revealManagedBotToken(botRef, opts),
      openBotPrivateChat: async (botRef, signal) => {
        await service.openBotPrivateChat(botRef, { ...(signal === undefined ? {} : { signal }) })
      },
      sendUserMessageToBot: async (botRef, content, signal) => {
        await service.openBotPrivateChat(botRef, { ...(signal === undefined ? {} : { signal }) })
        await service.sendBotPrivateChatMessage(botRef, content, { ...(signal === undefined ? {} : { signal }) })
      },
    },
  })
  ctx.effect(() => {
    void antigravityRemoteController.reconcileActiveAccount().catch(() => undefined)
    const unsubscribe = service.accountScope.subscribe(() => {
      void antigravityRemoteController.reconcileActiveAccount().catch(() => undefined)
    })
    return () => {
      unsubscribe()
      antigravityRemoteController.dispose()
    }
  }, 'dsh-arkme: Antigravity remote dispatch bridge')
  const handler = createArkmeHostApi(service, {
    localRecorder,
    localCase,
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
    updateManager,
    migrationManager,
    extensionManager: () => extensionManager,
    extensionInstallTasks: () => extensionInstallTasks,
    ownedExtensionInventory: () => ownedExtensionInventory,
    extensionRuntime: {
      invokePersistent: invokePersistentArkmeExtension,
      invokeBundle: invokeArkmeBundle,
    },
    miniAppDesktopRuntime,
    remoteHost: () => remoteHost,
    accountSessions: () => accountSessions,
    remoteUnavailableReason: () => {
      if (!config.dshRemoteFeatureEnabled) return 'DSH 远控功能未启用'
      const missing = ['typertGateway', 'sessionController', 'workspaceController', 'connection']
        .filter(name => ctx.get(name) === undefined)
      return ctx.get('apiProxy') === undefined && missing.length > 0
        ? `DSH 远控缺少服务：${missing.join(', ')}（旧版 apiProxy 也不可用）`
        : 'DSH 远控 Host 正在初始化或初始化失败，请检查 Host 日志'
    },
    desktopQuarantine,
    openApiMcpController,
    antigravityRemoteController,
    teamService,
    openDocsExternalUrl: launchSystemBrowserUrl,
  })
  const gameAssetHandler = createGameAssetHandler(`${config.routePath}/game`)
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: `${config.routePath}/game`, handler: gameAssetHandler }), 'dsh-arkme: independent game assets')
  const callAssetHandler = createOutgoingCallAssetHandler({ routePrefix: `${config.routePath}/call` })
  const richMediaOptions = {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
    temporaryDirectory: join(stateDirectory, 'uploads'),
    maxUploadBytes: config.maxUploadBytes,
    requestTimeoutMs: config.requestTimeoutMs,
  }
  const uploadHandler = createArkmeUploadHandler(service, richMediaOptions)
  const selfRoleAvatarHandler = createArkmeSelfRoleAvatarHandler(service, richMediaOptions)
  const stageHandler = createArkmeUploadHandler(service, richMediaOptions, 'stage')
  const longArticleStageHandler = createArkmeUploadHandler(service, richMediaOptions, 'long-article-stage')
  const localFileHandler = createArkmeLocalFileHandler(service, richMediaOptions)
  const localRecorderMediaHandler = createLocalRecorderMediaHandler(localRecorder, webPort)
  const recordingImportHandler = createArkmeRecordingImportHandler(service, {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
    temporaryDirectory: join(stateDirectory, 'recording-imports'),
  })
  const teamHistoryExportHandler = createArkmeTeamHistoryExportHandler(service, richMediaOptions)
  const teamMediaHandler = createArkmeTeamMediaHandler(service, richMediaOptions)
  const mediaHandler = createArkmeMediaHandler(service, richMediaOptions)
  const voiceprintEnrollmentHandler = createArkmeVoiceprintEnrollmentHandler(service, {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
  })
  const extensionIconOptions = {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
    manager: () => extensionManager,
  }
  const extensionIconUploadHandler = createArkmeExtensionIconUploadHandler(extensionIconOptions)
  const extensionIconReadHandler = createArkmeExtensionIconReadHandler(extensionIconOptions)
  const extensionPreviewUploadHandler = createArkmeExtensionPreviewUploadHandler(extensionIconOptions)
  const extensionPreviewReadHandler = createArkmeExtensionPreviewReadHandler(extensionIconOptions)
  const docsSsoCompleteHandler = createArkmeDocsSsoCompleteHandler(service, {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
  })
  const realtimeEvents = new ArkmeRealtimeEvents(service, {
    expectedPort: webPort,
    allowNonLoopback: config.allowNonLoopback,
  })
  const screenshotEditor=readFileSync(new URL('../lib/screenshot-editor.js',import.meta.url))
  for(const route of createScreenshotEditorRoutes(screenshotEditor)) {
    ctx.effect(()=>ctx.webServer.register(route),`arkme: standalone screenshot ${route.path}`)
  }
  const sessionClient = {
    source: readFileSync(new URL('../lib/harness-session-client.js', import.meta.url)),
    ...(config.dshRemoteFeatureEnabled ? { apiPath: config.routePath } : {}),
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: HARNESS_SESSION_CLIENT_PATH,
    handler: (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' })
      response.end(sessionClient.source)
    },
  }), 'arkme: Harness session observer asset')
  const harnessModelClient = readFileSync(new URL('../lib/harness-model-client.js', import.meta.url))
  const harnessOnboardingClient = readFileSync(new URL('../lib/harness-onboarding-client.js', import.meta.url))
  const harnessTrajectoryClient = readFileSync(new URL('../lib/harness-trajectory-client.js', import.meta.url))
  const harnessSidebarClient = readFileSync(new URL('../lib/harness-sidebar-client.js', import.meta.url))
  for (const part of Object.keys(HARNESS_LAYOUT_MODULES) as HarnessLayoutPart[]) {
    let source: string | undefined
    try { source = readHarnessConversationLayout(dshBinPath, part) }
    catch { ctx.logger.warn(`dsh-arkme: optional native ${part} layout export unavailable`) }
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: HARNESS_LAYOUT_MODULES[part].path,
      handler: harnessConversationLayoutAsset(source),
    }), `arkme: optional native ${part} layout asset`)
  }
  let selectionClientRevision: string | undefined
  try {
    const selectionClient = readFileSync(new URL('../lib/harness-native-selection-client.js', import.meta.url))
    selectionClientRevision = createHash('sha256').update(selectionClient).digest('hex')
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: ARKME_NATIVE_SELECTION_CLIENT_PATH,
      handler: (_request, response) => {
        response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' })
        response.end(selectionClient)
      },
    }), 'arkme: optional native selection asset')
  } catch {
    ctx.logger.warn('dsh-arkme: optional native selection asset unavailable')
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: ARKME_HARNESS_SIDEBAR_CLIENT_PATH,
    handler: (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' })
      response.end(harnessSidebarClient)
    },
  }), 'arkme: Harness sidebar settings asset')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: ARKME_HARNESS_TRAJECTORY_CLIENT_PATH,
    handler: (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' })
      response.end(harnessTrajectoryClient)
    },
  }), 'arkme: Harness trajectory navigation asset')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: ARKME_HARNESS_ONBOARDING_CLIENT_PATH,
    handler: (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' })
      response.end(harnessOnboardingClient)
    },
  }), 'arkme: Harness onboarding bridge asset')
  const harnessEmbedHandler = createHarnessEmbedRouteHandler({
    ...(selectionClientRevision === undefined ? {} : { selectionClientRevision }),
    sidebarClient: {
      id: '@senguoyun/dsh-arkme/harness-sidebar', url: ARKME_HARNESS_SIDEBAR_CLIENT_PATH,
      rev: createHash('sha256').update(harnessSidebarClient).digest('hex'),
    },
    trajectoryClient: {
      id: '@senguoyun/dsh-arkme/harness-trajectory', url: ARKME_HARNESS_TRAJECTORY_CLIENT_PATH,
      rev: createHash('sha256').update(harnessTrajectoryClient).digest('hex'),
    },
    onboardingClient: {
      id: '@senguoyun/dsh-arkme/harness-onboarding', url: ARKME_HARNESS_ONBOARDING_CLIENT_PATH,
      rev: createHash('sha256').update(harnessOnboardingClient).digest('hex'),
      external: ['react'],
    },
    sessionClient: {
      // The desktop supervisor launches DSH in its configured default workspace.
      defaultWorkspacePath: process.cwd(),
      revision: createHash('sha256').update(sessionClient.source).digest('hex').slice(0, 12),
      ...('apiPath' in sessionClient ? { apiPath: sessionClient.apiPath } : {}),
    },
    modelClient: {
      id: '@senguoyun/dsh-arkme/harness-model',
      url: ARKME_HARNESS_MODEL_CLIENT_PATH,
      rev: createHash('sha256').update(harnessModelClient).digest('hex'),
      inject: ['@deepseek-ai/dsh-client-ui-model-selection'],
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    },
    getGraph: () => clientModules.graph(),
    installedPackageNames: () => extensionStore.list().flatMap(item =>
      item.profilePackageName === undefined ? [] : [item.profilePackageName]),
    readRootHtml: async request => {
      const response = await fetch(`http://127.0.0.1:${String(webPort)}/`, {
        headers: dshRootDocumentHeaders(request),
        signal: AbortSignal.timeout(Math.min(config.requestTimeoutMs, 5_000)),
      })
      if (!response.ok) throw new Error(`DSH root document returned HTTP ${String(response.status)}`)
      return await response.text()
    },
    onError: error => {
      ctx.logger.warn('dsh-arkme: core-only Harness document failed: %s', error instanceof Error ? error.message : String(error))
    },
  })
  ctx.effect(() => async () => {
    await miniAppDesktopRuntime.close().catch(() => undefined)
    await service.activityLedger.persistPending()
    await localRecorder.dispose()
    await localCase.close()
    service.dispose()
    ownedPooledFetch?.dispose()
    localDatabase.close()
    extensionStore.close()
    ownedExtensionStore.close()
  }, 'dsh-arkme: local cache database and desktop MiniApp lifecycle')
  ctx.effect(() => {
    openApiMcpController.start()
    return async () => { await openApiMcpController.dispose() }
  }, 'dsh-arkme: managed OpenAPI credential and MCP lifecycle')
  const engineOnly = process.env.ARKME_DSH_ENGINE_ONLY === '1'
  if (!engineOnly) {
    ctx.effect(async () => {
      await service.resumeRecordingPresence().catch(() => undefined)
      return () => undefined
    }, 'dsh-arkme: recording presence recovery')
    ctx.effect(() => service.startChatRealtime(), 'dsh-arkme: Chat SSE receive runtime')
    ctx.effect(async () => {
      const protectedRecordingPaths = new Set((await stateStore.listAllRecordingImportJobs())
        .filter(job => !['accepted', 'cancelled'].includes(job.phase) && job.sourceHandle !== '')
        .map(job => job.sourceHandle))
      await scavengeRecordingImportTemporaryFiles(
        join(stateDirectory, 'recording-imports'),
        Date.now(),
        undefined,
        protectedRecordingPaths,
      ).catch(() => undefined)
      await service.resumeRecordingImports().catch(() => undefined)
      return () => undefined
    }, 'dsh-arkme: recording import recovery')
  }
  ctx.effect(() => () => migrationManager.dispose(), 'dsh-arkme: installer download lifecycle')
  ctx.effect(() => updateManager.start(), 'dsh-arkme: plugin update notification runtime')
  ctx.effect(async () => {
    await extensionShareDiscovery.start()
    return async () => { await extensionShareDiscovery.dispose() }
  }, 'dsh-arkme: extension share discovery relay')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: config.routePath,
    handler,
  }), 'dsh-arkme: local BFF route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/docs-sso/complete`,
    handler: docsSsoCompleteHandler,
  }), 'dsh-arkme: desktop docs SSO loopback relay')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ARKME_HARNESS_EMBED_PATH,
    handler: harnessEmbedHandler,
  }), 'dsh-arkme: core-only DeepSeek Harness iframe route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: ARKME_HARNESS_MODEL_CLIENT_PATH,
    handler: (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end()
        return
      }
      response.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': harnessModelClient.byteLength,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      }).end(request.method === 'HEAD' ? undefined : harnessModelClient)
    },
  }), 'dsh-arkme: Harness model selector browser asset')
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: `${config.routePath}/call`,
    handler: callAssetHandler,
  }), 'dsh-arkme: outgoing call assets')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/upload`,
    handler: uploadHandler,
  }), 'dsh-arkme: rich content upload route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/self-role-avatar`,
    handler: selfRoleAvatarHandler,
  }), 'dsh-arkme: local self-role avatar route')
  ctx.effect(() => ctx.webServer.register({kind:'exact',path:`${config.routePath}/team/history/export`,handler:teamHistoryExportHandler}),'dsh-arkme: authorized Team history export')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${config.routePath}/team/media`, handler: teamMediaHandler }), 'dsh-arkme: authorized team media')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${config.routePath}/files/stage`, handler: stageHandler }), 'dsh-arkme: local file preparation')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${config.routePath}/files/long-article-stage`, handler: longArticleStageHandler }), 'dsh-arkme: long article image preparation')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${config.routePath}/files/local`, handler: localFileHandler }), 'dsh-arkme: authorized local file bytes')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${config.routePath}/recording/local-audio`, handler: localRecorderMediaHandler }), 'dsh-arkme: account-owned local recorder audio')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/recording/import`,
    handler: recordingImportHandler,
  }), 'dsh-arkme: recording import route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/media`,
    handler: mediaHandler,
  }), 'dsh-arkme: rich content media route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/voiceprint/enroll`,
    handler: voiceprintEnrollmentHandler,
  }), 'dsh-arkme: voiceprint enrollment route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/extension-icon/upload`,
    handler: extensionIconUploadHandler,
  }), 'dsh-arkme: extension icon upload route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/extension-icon`,
    handler: extensionIconReadHandler,
  }), 'dsh-arkme: extension icon read route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/extension-preview/upload`,
    handler: extensionPreviewUploadHandler,
  }), 'dsh-arkme: extension preview upload route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePath}/extension-preview`,
    handler: extensionPreviewReadHandler,
  }), 'dsh-arkme: extension preview read route')
  ctx.effect(() => {
    const disposeRoute = ctx.webServer.registerUpgrade({
      path: `${config.routePath}/events`,
      handler: realtimeEvents.handler,
    })
    return () => {
      disposeRoute()
      realtimeEvents.close()
    }
  }, 'dsh-arkme: local realtime events route')
  ctx.effect(() => {
    const carrier = new DshNativeSocket(() => accountSessions, webPort, config.allowNonLoopback)
    const remove = ctx.webServer.registerUpgrade({ path: `${config.routePath}/native-streams`, handler: carrier.handler })
    return () => { remove(); carrier.close() }
  }, 'dsh-arkme: native subscription carrier')
  ctx.effect(() => {
    const carrier = new RealtimeDictationSocket(service.realtimeDictationOwner, webPort)
    const remove = ctx.webServer.registerUpgrade({ path: `${config.routePath}/dictation`, handler: carrier.handler })
    return () => { remove(); carrier.close() }
  }, 'dsh-arkme: realtime dictation carrier')
  ctx.logger.info('dsh-arkme: mounted %s for %s environment', config.routePath, config.environment)
}

export function resolveArkmeConfig(ctx: Context, config: Config): Config {
  const resolved = {
    ...config,
    teamBaseUrl: config.teamBaseUrl.trim() === ''
      ? config.environment === 'prod' ? 'https://team.jotmo.cc' : 'https://jotmo-team.senguo.me'
      : config.teamBaseUrl,
    memoryCoreBaseUrl: config.memoryCoreBaseUrl?.trim() || (config.environment === 'prod' ? 'https://memory-core.jotmo.cc' : 'https://jotmo-memory-core.senguo.me'),
    dataBaseUrl: config.dataBaseUrl.trim() === ''
      ? config.environment === 'prod' ? 'https://data.jotmo.cc' : 'https://jotmo-data.senguo.me'
      : config.dataBaseUrl,
    deviceBaseUrl: ((config.deviceBaseUrl ?? '').trim() === ''
      ? config.environment === 'prod' ? 'https://device.jotmo.cc' : 'https://jotmo-device.senguo.me'
      : config.deviceBaseUrl!.trim()).replace(/\/+$/, ''),
    pushBaseUrl: ((config.pushBaseUrl ?? '').trim() === ''
      ? config.environment === 'prod' ? 'https://push.jotmo.cc' : 'https://jotmo-push.senguo.me'
      : config.pushBaseUrl!.trim()).replace(/\/+$/, ''),
    openApiBaseUrl: (config.openApiBaseUrl.trim() === ''
      ? config.environment === 'prod' ? 'https://openapi.jotmo.cc' : 'https://jotmo-openapi.senguo.me'
      : config.openApiBaseUrl).replace(/\/+$/, ''),
    docsBaseUrl: ((config.docsBaseUrl ?? '').trim() === ''
      ? config.environment === 'prod' ? 'https://docs.jotmo.cc' : 'https://jotmo-docs.senguo.me'
      : config.docsBaseUrl!.trim()).replace(/\/+$/, ''),
    docsApiBaseUrl: ((config.docsApiBaseUrl ?? '').trim() === ''
      ? config.environment === 'prod' ? 'https://docs-api.jotmo.cc' : 'https://jotmo-docs-api.senguo.me'
      : config.docsApiBaseUrl!.trim()).replace(/\/+$/, ''),
    shareWebsite: config.shareWebsite.trim() === ''
      ? config.environment === 'prod' ? 'https://jiwo.cc' : 'https://jotmo-app.senguo.me'
      : config.shareWebsite,
  }
  validateConfig(ctx, resolved)
  return resolved
}

function validateConfig(ctx: Context, config: Config): void {
  if (config.environment === 'prod' && !config.allowProduction) {
    throw new Error('dsh-arkme: production environment requires allowProduction: true')
  }
  if (config.environment === 'prod') {
    const testDefaults = [
      config.authBaseUrl,
      config.subjectBaseUrl,
      config.recordBaseUrl,
      config.dataBaseUrl,
      config.chatBaseUrl,
      config.teamBaseUrl,
      config.botBaseUrl,
      config.imBaseUrl,
      config.webrtcBaseUrl,
      config.worldBaseUrl,
      config.relationBaseUrl,
      config.intelligentBaseUrl,
      ...(config.memoryCoreBaseUrl ? [config.memoryCoreBaseUrl] : []),
      config.audioBaseUrl,
      ...(config.deviceBaseUrl ? [config.deviceBaseUrl] : []),
      ...(config.pushBaseUrl ? [config.pushBaseUrl] : []),
      config.openApiBaseUrl,
      ...(config.docsBaseUrl ? [config.docsBaseUrl] : []),
      ...(config.docsApiBaseUrl ? [config.docsApiBaseUrl] : []),
      config.shareWebsite,
      ...(config.dshRemoteRealtimeBaseUrl.trim() !== '' ? [config.dshRemoteRealtimeBaseUrl] : []),
    ].filter(origin => new URL(origin).hostname.endsWith('.senguo.me'))
    if (testDefaults.length > 0) {
      throw new Error('dsh-arkme: production environment must explicitly configure every service origin')
    }
  }
  if (!config.allowNonLoopback && ctx.webServer.host !== '127.0.0.1') {
    throw new Error('dsh-arkme: Web UI must bind 127.0.0.1 unless allowNonLoopback is true')
  }
  if (!/^\/[A-Za-z0-9/_-]+$/.test(config.routePath) || config.routePath.endsWith('/')) {
    throw new Error('dsh-arkme: routePath must be an absolute path without a trailing slash')
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(config.geetestCaptchaId)) {
    throw new Error('dsh-arkme: geetestCaptchaId is invalid')
  }
  validatePluginUpdateServiceOrigin(config.updateServiceBaseUrl)
  if (config.updateArtifactBaseUrl.trim() !== '') validatePluginUpdateArtifactOrigin(config.updateArtifactBaseUrl)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(config.openclawProfile)) {
    throw new Error('dsh-arkme: openclawProfile must be a fixed profile name')
  }
  if (config.dshRemoteFeatureEnabled && config.dshRemoteRealtimeBaseUrl.trim() === '') {
    throw new Error('dsh-arkme: enabled DSH remote requires dshRemoteRealtimeBaseUrl')
  }
  for (const [label, raw] of [
    ['authBaseUrl', config.authBaseUrl],
    ['subjectBaseUrl', config.subjectBaseUrl],
    ['recordBaseUrl', config.recordBaseUrl],
    ['dataBaseUrl', config.dataBaseUrl],
    ['chatBaseUrl', config.chatBaseUrl],
    ['teamBaseUrl', config.teamBaseUrl],
    ['botBaseUrl', config.botBaseUrl],
    ['imBaseUrl', config.imBaseUrl],
    ['webrtcBaseUrl', config.webrtcBaseUrl],
    ['worldBaseUrl', config.worldBaseUrl],
    ['relationBaseUrl', config.relationBaseUrl],
    ['intelligentBaseUrl', config.intelligentBaseUrl],
    ...(config.memoryCoreBaseUrl ? [['memoryCoreBaseUrl', config.memoryCoreBaseUrl] as const] : []),
    ['audioBaseUrl', config.audioBaseUrl],
    ...(config.deviceBaseUrl ? [['deviceBaseUrl', config.deviceBaseUrl] as const] : []),
    ...(config.pushBaseUrl ? [['pushBaseUrl', config.pushBaseUrl] as const] : []),
    ['openApiBaseUrl', config.openApiBaseUrl],
    ...(config.docsBaseUrl ? [['docsBaseUrl', config.docsBaseUrl] as const] : []),
    ...(config.docsApiBaseUrl ? [['docsApiBaseUrl', config.docsApiBaseUrl] as const] : []),
    ['shareWebsite', config.shareWebsite],
    ...(config.dshRemoteRealtimeBaseUrl.trim() !== ''
      ? [['dshRemoteRealtimeBaseUrl', config.dshRemoteRealtimeBaseUrl] as const]
      : []),
  ] as const) {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.pathname !== '/'
      || (label === 'openApiBaseUrl' || label === 'deviceBaseUrl') && (url.search !== '' || url.hash !== '')) {
      throw new Error(`dsh-arkme: ${label} must be an HTTPS origin without credentials or path`)
    }
  }
  if (config.extensionPublishBaseUrl.trim() !== '') {
    const url = new URL(config.extensionPublishBaseUrl)
    const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname)
    if ((!localHttp && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || url.pathname !== '/') {
      throw new Error('dsh-arkme: extensionPublishBaseUrl must be an HTTPS origin or loopback HTTP origin without credentials or path')
    }
  }
}

export type {
  ArkmeConversationArrangement, ArkmeConversationArrangementPage, ArkmeArrangementSourceConversation,
  ArkmeAiVideoJob,
  ArkmeAiVideoListItem,
  ArkmeAiVideoListResult,
  ArkmeAiVideoJobStatus,
  ArkmeAiVideoPreflightResult,
  ArkmeAiVideoSegmentSelector,
  ArkmeAiVideoTranscriptSource,
  ArkmeAuthSnapshot,
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeChatRealtimeState,
  ArkmeConversationWriteResult,
  ArkmeCreateTextResult,
  ArkmeDirectTextSendResult,
  ArkmeGroupAvatarFallback,
  ArkmeGroupAvatarPresentation,
  ArkmeGroupAvatarSlot,
  ArkmeIdAvailabilityReason,
  ArkmeIdAvailabilitySnapshot,
  ArkmeIdMutationResult,
  ArkmePendingWrite,
  ArkmeRecordTagItem,
  ArkmeRecordTagList,
  ArkmeRelatedRecordingEligibility,
  ArkmeRelatedRecordingItem,
  ArkmeRelatedRecordingMonthBucket,
  ArkmeRelatedRecordingPage,
  ArkmeRelatedRecordingPageOptions,
  ArkmeRelatedRecordingPageState,
  ArkmeRelatedRecordingParticipant,
  ArkmeRelatedRecordingSpeaker,
  ArkmeContentBlock,
  ArkmeContentKind,
  ArkmeFavoriteSticker,
  ArkmeFavoriteStickerList,
  ArkmeFavoriteStickerAddInput,
  ArkmeFavoriteStickerManageAction,
  ArkmeRichSendInput,
  ArkmeImageMediaType,
  ArkmeImagePayload,
  ArkmeFileAssetDisplayItem,
  ArkmeRecordSearchResult,
  ArkmeRecordingSearchIdentity,
  ArkmeRecordingSearchSegment,
  ArkmeRecordingTarget,
  ArkmeRecordingSearchItem,
  ArkmeRecordingSearchResult,
  ArkmeSearchQueryGuard,
  ArkmeSearchRecordItem,
  ArkmeSearchSceneKind,
  ArkmeSearchSourceAggregate,
  ArkmeSourceDirectory,
  ArkmeSourceItem,
  ArkmeSourceKind,
  ArkmeSourceList,
  ArkmeSourceReadResult,
  ArkmeSourceSendResult,
  ArkmeTimelineCursor,
  ArkmeTimelineItem,
  ArkmeMessageReportResult,
  ArkmeMessageReportType,
  ArkmeForwardRecordsPreview,
  ArkmeForwardRecordPreviewItem,
  ArkmeForwardTranscriptSegment,
  ArkmeTimelinePage,
  ArkmeUploadedAsset,
  ArkmeRecordCursor,
  ArkmeSelfRecordItem,
  ArkmeSelfRecordList,
  ArkmeSelfSummary,
  ArkmeCallDetail,
  ArkmeCallHistoryItem,
  ArkmeCallHistoryOptions,
  ArkmeCallHistoryPage,
  ArkmeCallMediaType,
  ArkmeCallParticipant,
  ArkmeCallRecentContact,
  ArkmeCallSummaryRetryResult,
  ArkmeCallSummaryStatus,
  ArkmeCallTranscriptSegment,
  ArkmeProviderCapabilities,
  ArkmeProviderState,
  ArkmePluginUpdateAvailability,
  ArkmePluginUpdateLevel,
  ArkmePluginUpdateNotice,
  ArkmePluginUpdateStatus,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
  ArkmeWorldPublishFileAsset,
  ArkmeWorldPublishFileAssetsInput,
  ArkmeWorldPublishResult,
  ArkmeWorldPublishTextInput,
  ArkmeWorldFeedItem,
  ArkmeWorldFeedPage,
  ArkmeWorldVoiceprintAvailability,
  ArkmeWorldVoiceprintAvailabilityItem,
  ArkmeWorldVoiceprintPlaybackChunk,
  ArkmeWorldRecordItem,
  ArkmeWorldRecordList,
  ArkmeWorldVisibility,
  ArkmeWechatCallFilter,
  ArkmeWechatCommonGroupFriend,
  ArkmeWechatCommonGroupPage,
  ArkmeWechatConversation,
  ArkmeWechatConversationDetail,
  ArkmeWechatConversationPage,
  ArkmeWechatGroupMember,
  ArkmeWechatGroupMemberPage,
  ArkmeWechatLocation,
  ArkmeWechatLocationPage,
  ArkmeWechatMessage,
  ArkmeWechatMessageFilter,
  ArkmeWechatMessagePage,
  ArkmeWechatMoneyFlow,
  ArkmeWechatMoneyFlowPage,
  ArkmeWechatPhone,
  ArkmeWechatPhoneEvidence,
  ArkmeWechatPhonePage,
} from './types.js'
export type { OpenApiMcpState, OpenApiMcpStatus } from './openapi-mcp/types.js'
export {
  ARKME_PROVIDER_CONTRACT_VERSION,
  ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES,
  ARKME_WORLD_PUBLISH_MAX_IMAGES,
} from './types.js'
export type {
  ArkmeExtensionRatingSummary,
  ArkmeExtensionReviewAvatarFallback,
  ArkmeExtensionReviewCreateInput,
  ArkmeExtensionReviewCreateResult,
  ArkmeExtensionReviewItem,
  ArkmeExtensionReviewPage,
	ArkmeSharedExtensionDetail,
	ArkmeSharedExtensionPreview,
} from './extensions/types.js'
export type {
  ArkmeOutgoingCallFailureCode,
  ArkmeOutgoingCallIntentClaim,
  ArkmeOutgoingCallIntentResolutionInput,
  ArkmeOutgoingCallMediaType,
  ArkmeOutgoingCallPrepareResult,
  ArkmeOutgoingCallToolResult,
} from './outgoing-call-contract.js'
export { ArkmeOutgoingCallError } from './outgoing-call-contract.js'
export { ArkmeService } from './arkme-service.js'

export type { ArkmeCommonGroupPage } from './common-groups.js'
