// PARITY_SPEC: docs/feature-parity/desktop-restart-instant-restore.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeAuthSnapshot, ArkmeClientConfig, ArkmeImagePayload, ArkmeSourceList } from '../types.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { seedObservedArkmeProviderInstance } from './provider-instance-runtime.js'
import { teamAvatarImages } from './team-avatar-image-runtime.js'

export interface DesktopStandaloneBootstrapPayload {
  readonly schemaVersion: 1
  readonly providerInstanceId: string
  readonly auth: ArkmeAuthSnapshot
  readonly config?: ArkmeClientConfig
  readonly directory?: ArkmeSourceList
  readonly avatars?: Record<string, ArkmeImagePayload>
  readonly teamAvatars?: Record<string, ArkmeImagePayload>
  readonly timings?: {
    readonly coreStartedAtMillis?: number
    readonly prewarmed?: boolean
    readonly buildMs?: number
  }
}

export interface DesktopStandaloneBootMetrics {
  readonly htmlT0?: number
  readonly bootstrapResolvedMs?: number
  readonly hostBuildMs?: number
  readonly hostPrewarmed?: boolean
  readonly directoryRowCount: number
  readonly hydratedAvatarCount: number
  readonly hydratedTeamAvatarCount?: number
  readonly hydratedAuth: boolean
}

interface StandaloneBootstrapEnvelope {
  readonly ok?: unknown
  readonly result?: unknown
}

declare global {
  interface Window {
    __ARKME_STANDALONE_BOOTSTRAP__?: Promise<unknown> | null
    __ARKME_BOOT_TIMING__?: { htmlT0?: number }
    __ARKME_BOOT_METRICS__?: DesktopStandaloneBootMetrics
  }
}

function parseBootstrapPayload(raw: unknown): DesktopStandaloneBootstrapPayload | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const envelope = raw as StandaloneBootstrapEnvelope
  const candidate = envelope.ok === true && envelope.result !== undefined && typeof envelope.result === 'object'
    ? envelope.result
    : raw
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
  const value = candidate as Partial<DesktopStandaloneBootstrapPayload>
  if (value.schemaVersion !== 1 || typeof value.providerInstanceId !== 'string' || value.providerInstanceId.trim() === '') {
    return undefined
  }
  if (value.auth === null || typeof value.auth !== 'object' || typeof value.auth.status !== 'string') {
    return undefined
  }
  return value as DesktopStandaloneBootstrapPayload
}

/** Synchronously install a Host-validated desktop startup snapshot before React mounts. */
export function applyDesktopStandaloneBootstrap(raw: unknown): DesktopStandaloneBootMetrics | undefined {
  const payload = parseBootstrapPayload(raw)
  if (payload === undefined) return undefined

  seedObservedArkmeProviderInstance(payload.providerInstanceId)
  const hydratedAuth = arkmeAuthStore.hydrateBootstrap(
    { ...payload.auth, providerInstanceId: payload.providerInstanceId },
    payload.config,
  )

  let directoryRowCount = 0
  let hydratedAvatarCount = 0
  let hydratedTeamAvatarCount = 0
  if (hydratedAuth && payload.auth.status === 'authenticated' && payload.auth.userId !== undefined) {
    const accountScope = `${payload.auth.environment}:${String(payload.auth.userId)}`
    arkmeAvatarImages.activateScope(accountScope)
    teamAvatarImages.activateScope(accountScope)
    if (payload.avatars !== undefined && typeof payload.avatars === 'object' && !Array.isArray(payload.avatars)) {
      const entries = Object.entries(payload.avatars).map(([imageRef, imagePayload]) => ({
        imageRef,
        payload: imagePayload,
      }))
      hydratedAvatarCount = arkmeAvatarImages.hydrateFromCache?.(accountScope, entries) ?? 0
    }
    if (payload.teamAvatars !== undefined && typeof payload.teamAvatars === 'object' && !Array.isArray(payload.teamAvatars)) {
      const teamEntries = Object.entries(payload.teamAvatars).map(([imageRef, imagePayload]) => ({
        imageRef,
        payload: imagePayload,
      }))
      hydratedTeamAvatarCount = teamAvatarImages.hydrateFromCache?.(accountScope, teamEntries) ?? 0
    }
    if (payload.directory !== undefined && payload.directory.projection !== undefined) {
      const hydratedDirectory = arkmeChatDirectory.hydrateBootstrapPage(accountScope, payload.directory)
      if (hydratedDirectory) {
        directoryRowCount = arkmeChatDirectory.getSnapshot().sources.length
      }
    }
  }

  const htmlT0 = typeof window !== 'undefined' ? window.__ARKME_BOOT_TIMING__?.htmlT0 : undefined
  const metrics: DesktopStandaloneBootMetrics = {
    ...(typeof htmlT0 === 'number' && Number.isFinite(htmlT0)
      ? { htmlT0, bootstrapResolvedMs: Math.max(0, Math.round(performance.now() - htmlT0)) }
      : {}),
    ...(typeof payload.timings?.buildMs === 'number' ? { hostBuildMs: payload.timings.buildMs } : {}),
    ...(typeof payload.timings?.prewarmed === 'boolean' ? { hostPrewarmed: payload.timings.prewarmed } : {}),
    directoryRowCount,
    hydratedAvatarCount,
    ...(hydratedTeamAvatarCount > 0 ? { hydratedTeamAvatarCount } : {}),
    hydratedAuth,
  }
  if (typeof window !== 'undefined') {
    window.__ARKME_BOOT_METRICS__ = metrics
  }
  return metrics
}

/** Claim the one-shot pre-fetched startup promise from index.html; returns undefined when absent. */
export function claimDesktopStandaloneBootstrapPromise(): Promise<DesktopStandaloneBootMetrics | undefined> | undefined {
  if (typeof window === 'undefined') return undefined
  const pending = window.__ARKME_STANDALONE_BOOTSTRAP__
  if (pending === undefined || pending === null) return undefined
  window.__ARKME_STANDALONE_BOOTSTRAP__ = null
  return Promise.resolve(pending)
    .then(raw => applyDesktopStandaloneBootstrap(raw))
    .catch(() => undefined)
}
