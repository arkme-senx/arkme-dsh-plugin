import { join } from 'node:path'
import { AntigravityRemoteDispatchController } from './antigravity-remote-dispatch.js'
import type { ArkmeService } from './arkme-service.js'
import {
  ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
  resolveExtensionTrustedSigningKeys,
  resolveOfficialTrustedSigningKeys,
  resolveSystemTrustedSigningKeys,
} from './extensions/trusted-signing-keys.js'
import type { ArkmeSessionStore } from './keychain-store.js'
import { LocalCaseOwner } from './local-case/owner.js'
import { LocalUsbPortLease } from './local-device/port-lease.js'
import { LocalRecorderOwner } from './local-recorder/owner.js'
import { createDesktopChatArchiveBridge } from './miniapps/chat-import-host-bridge.js'
import {
  ArkmeDesktopMiniAppRuntime,
  openTrustedTaskFormExternalUrl,
} from './miniapps/desktop-runtime.js'
import { createDesktopSystemAccountBridge } from './miniapps/system-account-host-bridge.js'
import { createDesktopSystemHardwareBridge } from './miniapps/system-hardware-host-bridge.js'
import { scavengeRecordingImportTemporaryFiles } from './recording-import-routes.js'
import {
  createArkmePooledFetch,
  tryConfigureIpv4FirstDns,
  type ArkmePooledFetch,
} from './services/http-transport.js'
import { ArkmePluginError } from './services/service-error.js'
import type { FetchLike } from './services/service.js'
import type { ArkmeStateStore } from './state-store.js'
import type { ArkmeEnvironment, ArkmeProviderCapabilities } from './types.js'

export interface ArkmeRuntimeCapabilityPresence {
  readonly externalAiGrants?: boolean
  readonly accountSessions?: boolean
  readonly localRecorders?: boolean
  readonly teamService?: boolean
}

export function projectProviderFeatureFlags(
  presence: ArkmeRuntimeCapabilityPresence,
): Partial<ArkmeProviderCapabilities['features']> {
  const features: Partial<ArkmeProviderCapabilities['features']> = {}
  if (presence.externalAiGrants) features.externalAiGrantsV1 = true
  if (presence.accountSessions) features.dshAccountSessions = true
  if (presence.localRecorders) features.localRecorders = true
  if (presence.teamService) {
    features.teamDirectory = true
    features.teamMembers = true
    features.teamGovernance = true
  }
  return features
}

export function projectProviderCapabilities(
  base: ArkmeProviderCapabilities,
  presence: ArkmeRuntimeCapabilityPresence,
): ArkmeProviderCapabilities {
  const features: ArkmeProviderCapabilities['features'] = { ...base.features }
  if (presence.externalAiGrants !== undefined) {
    if (presence.externalAiGrants) features.externalAiGrantsV1 = true
    else delete features.externalAiGrantsV1
  }
  if (presence.accountSessions !== undefined) {
    if (presence.accountSessions) features.dshAccountSessions = true
    else delete features.dshAccountSessions
  }
  if (presence.localRecorders !== undefined) {
    if (presence.localRecorders) features.localRecorders = true
    else delete features.localRecorders
  }
  if (presence.teamService !== undefined) {
    if (presence.teamService) {
      features.teamDirectory = true
      features.teamMembers = true
      features.teamGovernance = true
    } else {
      delete features.teamDirectory
      delete features.teamMembers
      delete features.teamGovernance
    }
  }
  return { ...base, features }
}

export interface ArkmeTransportFetchHandle {
  readonly fetchImpl: FetchLike
  readonly ownedPooledFetch: ArkmePooledFetch | undefined
  readonly transportMode: 'pooled' | 'injected' | 'global'
}

export function createArkmeTransportFetch(
  providedFetchImpl?: FetchLike,
  createPooledFetch: () => ArkmePooledFetch = createArkmePooledFetch,
): ArkmeTransportFetchHandle {
  tryConfigureIpv4FirstDns()
  const fetchMocked = typeof fetch === 'function' && 'mock' in fetch
  const ownedPooledFetch = providedFetchImpl === undefined && !fetchMocked
    ? createPooledFetch()
    : undefined
  const fetchImpl: FetchLike = providedFetchImpl ?? ownedPooledFetch ?? fetch
  const transportMode: 'pooled' | 'injected' | 'global' = providedFetchImpl !== undefined
    ? 'injected'
    : ownedPooledFetch !== undefined
      ? 'pooled'
      : 'global'
  return { fetchImpl, ownedPooledFetch, transportMode }
}

export interface CreateArkmeDesktopMiniAppRuntimeParams {
  readonly service: ArkmeService
  readonly sessionStore: Pick<ArkmeSessionStore, 'read'>
  readonly webPort: number
  readonly environment: ArkmeEnvironment
  readonly stateDirectory: string
  readonly cacheOwner?: string
  readonly trustedSigningKeysInput?: string
  readonly openExternalUrl?: (url: string) => void | Promise<void>
  readonly fetchImpl?: typeof fetch
  readonly getLocalHardwareOwners?: () => {
    localCase?: LocalCaseOwner
    localRecorder?: LocalRecorderOwner
  }
}

export interface ArkmeDesktopMiniAppRuntimeHandle {
  readonly runtime: ArkmeDesktopMiniAppRuntime
  readonly unsubscribe: () => void
}

export function createArkmeDesktopMiniAppRuntime(
  params: CreateArkmeDesktopMiniAppRuntimeParams,
): ArkmeDesktopMiniAppRuntimeHandle {
  const {
    service,
    sessionStore,
    webPort,
    environment,
    stateDirectory,
    cacheOwner,
    trustedSigningKeysInput = ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
    openExternalUrl,
    fetchImpl,
    getLocalHardwareOwners,
  } = params
  const runtime = new ArkmeDesktopMiniAppRuntime({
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
        ...(path.startsWith('/api/v1/miniapps/team-collection/')
          ? { preserveHttpError: true }
          : {}),
        ...(reqOpts?.headers ? { extraHeaders: reqOpts.headers } : {}),
      },
    ),
    runtimeInvoke: async (body, signal) => await service.extensionRuntimeInvoke(body, signal),
    currentUserId: async () => (await sessionStore.read())?.userId,
    webPort,
    environment,
    openExternalUrl: openExternalUrl ?? ((url) => openTrustedTaskFormExternalUrl(url)),
    trustedSigningKeys: resolveExtensionTrustedSigningKeys(environment, trustedSigningKeysInput),
    systemTrustedSigningKeys: resolveSystemTrustedSigningKeys(environment),
    officialTrustedSigningKeys: resolveOfficialTrustedSigningKeys(environment),
    cacheDirectory: join(stateDirectory, 'miniapp-desktop-preview'),
    ...(cacheOwner === undefined ? {} : { cacheOwner }),
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
    activityLedger: service.activityLedger,
    chatArchiveBridge: createDesktopChatArchiveBridge(service),
    systemAccountBridge: createDesktopSystemAccountBridge(service),
    systemHardwareBridge: createDesktopSystemHardwareBridge({
      service,
      environment,
      getActiveUserId: async () => (await sessionStore.read())?.userId ?? null,
      ...(getLocalHardwareOwners ? { getLocalHardwareOwners } : {}),
    }),
    resolveCommonGroupTarget: (target, signal) => service.resolveCommonGroupMiniAppTarget(target, signal),
    loadBoundConversationStats: async ({ conversationContext, timezone, timezoneOffsetMillis, startDate, endDate }, signal) => {
      const sourceRef = conversationContext.sourceRef?.trim() ?? ''
      if (!sourceRef) {
        throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
      }
      if (conversationContext.kind === 'quick_note') {
        const page = await service.calendarBuckets({
          selfStatistics: true,
          sourceRef,
          timezone,
          ...(signal ? { signal } : {}),
        })
        const filteredDays = page.days
          .filter((day) => day.count > 0 && (!startDate || day.bucketDate >= startDate) && (!endDate || day.bucketDate <= endDate))
          .map((day) => ({ date: day.bucketDate, count: day.count }))
        const messageCount = filteredDays.reduce((acc, day) => acc + day.count, 0)
        return {
          session_kind: 'quick_note' as const,
          message_count: messageCount,
          active_days: filteredDays.length,
          mutual_active_days: 0,
          daily_data: filteredDays,
        }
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
    readCachedBoundConversationStats: async ({ conversationContext, timezone, timezoneOffsetMillis }) => {
      const sourceRef = conversationContext.sourceRef?.trim() ?? ''
      if (!sourceRef) return undefined
      try {
        if (conversationContext.kind === 'quick_note') {
          const page = await service.calendarBuckets({
            selfStatistics: true,
            sourceRef,
            timezone,
            cacheOnly: true,
          })
          const dailyData = page.days
            .filter((day) => day.count > 0)
            .map((day) => ({ date: day.bucketDate, count: day.count }))
          const messageCount = dailyData.reduce((acc, day) => acc + day.count, 0)
          return {
            session_kind: 'quick_note' as const,
            message_count: messageCount,
            active_days: dailyData.length,
            mutual_active_days: 0,
            daily_data: dailyData,
          }
        }
        if (conversationContext.kind === 'direct' || conversationContext.kind === 'group') {
          const page = await service.calendarChatStatistics({
            sourceRef,
            timezone,
            timezoneOffsetMillis,
            cacheOnly: true,
          })
          const dailyData = page.days
            .filter((day) => day.count > 0)
            .map((day) => ({ date: day.bucketDate, count: day.count }))
          const messageCount = dailyData.reduce((acc, day) => acc + day.count, 0)
          return {
            session_kind: conversationContext.kind === 'group' ? 'group' : 'direct',
            message_count: messageCount,
            active_days: dailyData.length,
            mutual_active_days: page.mutualActiveDays ?? 0,
            daily_data: dailyData,
          }
        }
      } catch {
        return undefined
      }
      return undefined
    },
    onClearMiniAppCache: async ({ extensionId }) => {
      const normalized = extensionId?.trim().toLowerCase() ?? ''
      if (
        normalized === '' ||
        normalized === 'mp-ed1a7c71e6d94147aa2b65e903ce38ae' ||
        normalized === 'mp-80db86f1f9af4a31b0e0b5effd508996' ||
        normalized === 'mp-004a442a66c741398f633de45a622e3a' ||
        normalized === 'mp-789e3f45f7a147d2bde12386dafde325'
      ) {
        await service.calendarBuckets({ clearCache: true })
      }
    },
  })
  const unsubscribe = service.accountScope.subscribe(() => {
    runtime.purgeSessionsForAccountSwitch()
  })
  return { runtime, unsubscribe }
}

type AntigravityRemoteLogger = ConstructorParameters<typeof AntigravityRemoteDispatchController>[0]['logger']

export interface CreateArkmeAntigravityRemoteControllerParams {
  readonly environment: ArkmeEnvironment
  readonly stateDirectory: string
  readonly teamBaseUrl: string
  readonly allowNonLoopback: boolean
  readonly sessionStore: Pick<ArkmeSessionStore, 'read'>
  readonly service: ArkmeService
  readonly logger?: AntigravityRemoteLogger
  readonly initiallyYieldedToPeer?: boolean
  readonly fetchImpl?: typeof fetch
}

export function createArkmeAntigravityRemoteController(
  params: CreateArkmeAntigravityRemoteControllerParams,
): AntigravityRemoteDispatchController {
  const {
    environment,
    stateDirectory,
    teamBaseUrl,
    allowNonLoopback,
    sessionStore,
    service,
    logger,
    initiallyYieldedToPeer,
    fetchImpl,
  } = params
  return new AntigravityRemoteDispatchController({
    environment,
    stateDirectory,
    teamBaseUrl,
    allowNonLoopback,
    ...(logger === undefined ? {} : { logger }),
    ...(initiallyYieldedToPeer === undefined ? {} : { initiallyYieldedToPeer }),
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
    service: {
      currentAccountScope: async () => {
        const session = await sessionStore.read()
        if (!session || !Number.isSafeInteger(session.userId) || session.userId <= 0) return undefined
        return { scope: `${environment}:${String(session.userId)}`, userId: session.userId }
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
}

export interface CreateArkmeLocalHardwareOwnersParams {
  readonly service: ArkmeService
  readonly stateDirectory: string
  readonly environment: ArkmeEnvironment
  readonly audioBaseUrl: string
  readonly deviceBaseUrl?: string
}

export interface ArkmeLocalHardwareOwnersHandle {
  readonly localRecorder: LocalRecorderOwner
  readonly localCase: LocalCaseOwner
  readonly unsubscribe: () => void
}

export function createArkmeLocalHardwareOwners(
  params: CreateArkmeLocalHardwareOwnersParams,
): ArkmeLocalHardwareOwnersHandle {
  const sharedPortLease = new LocalUsbPortLease()
  const localRecorder = new LocalRecorderOwner(
    join(params.stateDirectory, 'local-recorders'),
    params.service,
    undefined,
    undefined,
    `${params.environment}:${params.audioBaseUrl}`,
    sharedPortLease,
    {
      environment: () => params.service.cloudDevices.usbDeviceEnvironment(),
      postDevice: <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) =>
        params.service.cloudDevices.postUsbDevice<T>(path, body, signal),
      postDeviceBinary: <T>(path: string, body: Buffer, headers: Record<string, string>, signal?: AbortSignal) =>
        params.service.cloudDevices.postUsbDeviceBinary<T>(path, body, headers, signal),
    },
  )
  const localCase = new LocalCaseOwner(
    join(params.stateDirectory, 'local-cases'),
    params.service,
    undefined,
    undefined,
    `${params.environment}:${params.deviceBaseUrl ?? ''}`,
    undefined,
    sharedPortLease,
  )
  const unsubscribe = params.service.accountScope.subscribe(() => {
    localRecorder.cancelActive()
    localCase.cancelActive()
  })
  return { localRecorder, localCase, unsubscribe }
}

export interface RunArkmeRecordingImportRecoveryParams {
  readonly stateStore: Pick<ArkmeStateStore, 'listAllRecordingImportJobs'>
  readonly stateDirectory: string
  readonly service: Pick<ArkmeService, 'resumeRecordingImports'>
  readonly signal?: AbortSignal
  readonly isAborted?: () => boolean
  readonly onScavengePromise?: (promise: Promise<void>) => void
}

export async function runArkmeRecordingImportRecovery(
  params: RunArkmeRecordingImportRecoveryParams,
): Promise<void> {
  const aborted = () => params.isAborted?.() === true || params.signal?.aborted === true
  if (aborted()) return
  const protectedRecordingPaths = new Set(
    (await params.stateStore.listAllRecordingImportJobs())
      .filter(job => !['accepted', 'cancelled'].includes(job.phase) && job.sourceHandle !== '')
      .map(job => job.sourceHandle),
  )
  if (aborted()) return
  const scavenge = scavengeRecordingImportTemporaryFiles(
    join(params.stateDirectory, 'recording-imports'),
    Date.now(),
    undefined,
    protectedRecordingPaths,
  ).then(() => undefined, () => undefined)
  params.onScavengePromise?.(scavenge)
  await scavenge
  if (aborted()) return
  await params.service.resumeRecordingImports(params.signal).catch(() => undefined)
}
