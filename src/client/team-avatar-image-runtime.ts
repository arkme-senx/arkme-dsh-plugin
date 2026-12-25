// PARITY_SPEC: docs/feature-parity/team-channel-avatar-cache.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { BrowserAvatarPersistentCache } from './avatar-persistent-cache.js'
import { InMemoryArkmeAvatarImageStore, isImmutableAvatarRef } from './avatar-image-store.js'
import { callArkme } from './api.js'
import { ArkmeClientError } from '../sdk/index.js'
import { avatarReferenceDiagnostic, avatarScopeDiagnostic, logArkmeAvatarDiagnostic } from '../avatar-diagnostics.js'
import { TEAM_AVATAR_CACHE_BATCH_SIZE, type TeamAvatarCacheHit } from '../team-app-contract.js'
import type { TeamWorkspaceEntry } from '../team-group-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import type { ArkmeAvatarImagePayload } from './avatar-image-store.js'

const TEAM_URL_AVATAR_KEY_PATTERN = /^[a-f0-9]{64}$/

export function isPersistableTeamAvatarKey(key: string): boolean {
  return isImmutableAvatarRef(key) || TEAM_URL_AVATAR_KEY_PATTERN.test(key)
}

const teamPersistentCache = new BrowserAvatarPersistentCache({
  cacheName: 'arkme-team-avatars-v1',
  maxEntries: 192,
  maxBytes: 24 * 1024 * 1024,
  canPersistKey: isPersistableTeamAvatarKey,
})

type PendingProbe = {
  ref: string
  key: string
  resolve(image: ArkmeAvatarImagePayload | undefined): void
}
const pendingProbes = new Map<string, PendingProbe[]>()

async function flushTeamAvatarProbes(scope: string, probes: PendingProbe[]): Promise<void> {
  pendingProbes.delete(scope)
  if (probes.length === 0) return
  for (let offset = 0; offset < probes.length; offset += TEAM_AVATAR_CACHE_BATCH_SIZE) {
    const slice = probes.slice(offset, offset + TEAM_AVATAR_CACHE_BATCH_SIZE)
    const hits = await callArkme<Array<TeamAvatarCacheHit | null>>('team.app.image-cache.batch', {
      imageRefs: slice.map(probe => probe.ref), expectedAccountKey: scope,
    }).catch(() => [])
    for (const [index, probe] of slice.entries()) {
      const hit = Array.isArray(hits) ? hits[index] : undefined
      probe.resolve(hit?.imageKey === probe.key ? { dataBase64: hit.base64, mediaType: hit.mimeType } : undefined)
    }
  }
}

function readTeamAvatarFromDisk(ref: string, key: string): Promise<ArkmeAvatarImagePayload | undefined> {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status !== 'authenticated') return Promise.resolve(undefined)
  const scope = `${auth.environment}:${auth.userId}`
  return new Promise(resolve => {
    const queued = pendingProbes.get(scope)
    if (queued) queued.push({ ref, key, resolve })
    else {
      const probes = [{ ref, key, resolve }]
      pendingProbes.set(scope, probes)
      setTimeout(() => { void flushTeamAvatarProbes(scope, probes) }, 0)
    }
  })
}

/** Team authorization adapts to the existing account-scoped avatar cache. */
export const teamAvatarImages = new InMemoryArkmeAvatarImageStore({
  persistentCache: teamPersistentCache,
  canPersistCacheKey: cacheKey => isPersistableTeamAvatarKey(cacheKey),
  cacheProbeConcurrency: TEAM_AVATAR_CACHE_BATCH_SIZE,
  canProbeCache: imageRef => imageRef.startsWith('team-app-image.'),
  cachedReader: readTeamAvatarFromDisk,
  warmReader: readTeamAvatarFromDisk,
  failureBackoffMs: [5_000, 15_000, 30_000, 60_000],
  invalidateOnError: error => error instanceof ArkmeClientError && [
    'team-reference-invalid', 'team-not_accessible', 'team-account-changed',
  ].includes(error.body.code),
  reader: async imageRef => {
    const image = await callArkme<{base64: string; mimeType: string}>('team.app.image', {imageRef}, undefined, { priority: 'background' })
    return {dataBase64: image.base64, mediaType: image.mimeType}
  },
  onLoadFailure: ({ imageRef, scopeKey, error, ...context }) => {
    logArkmeAvatarDiagnostic('image_load_failed', {
      ...avatarScopeDiagnostic(scopeKey), ...avatarReferenceDiagnostic(imageRef), ...context,
    }, error)
  },
})

export async function clearTeamAvatarPersistentCache(scope: string): Promise<void> {
  await teamPersistentCache.clearScope(scope)
}

/** The live directory still owns which avatars may render. */
export async function warmTeamDirectoryAvatars(scope: string, signal: AbortSignal): Promise<void> {
  const images = await callArkme<readonly { ref: string; key: string }[]>('team.app.image-manifest', { expectedAccountKey: scope }, signal)
  if (signal.aborted) return
  for (const {ref, key} of images) void teamAvatarImages.warmFromDisk(scope, ref, key)
}

/** Pre-warms first-screen team workspace customer/peer/channel avatars from local Host cache without network calls. */
export function warmTeamWorkspaceAvatars(scope: string, rows: readonly TeamWorkspaceEntry[], limit = 32): void {
  if (!scope || rows.length === 0) return
  const seen = new Set<string>()
  const warm = (ref: string | undefined, key: string | undefined) => {
    if (!ref || !key || seen.has(key) || seen.size >= limit) return
    seen.add(key)
    void teamAvatarImages.warmFromDisk(scope, ref, key)
  }
  for (const row of rows) {
    if (seen.size >= limit) break
    if (row.kind !== 'customer') continue
    const conv = row.conversation
    if (conv.channelKind === 'team_subscription' && conv.peerTeam) {
      warm(conv.peerTeam.imageRef, conv.peerTeam.imageKey)
    } else if (conv.visitor) {
      warm(conv.visitor.imageRef, conv.visitor.imageKey)
    }
    warm(conv.channel.imageRef, conv.channel.imageKey)
  }
}
