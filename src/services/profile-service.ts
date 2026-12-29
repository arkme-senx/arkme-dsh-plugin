// PARITY_SPEC: docs/feature-parity/historical-sender-avatar.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { PUBLIC_PERSON_FRESH_MS, publicPersonSnapshot, type ArkmePublicProfile, type PublicPersonSnapshot } from '../public-person-cache.js'
import { measureReaction } from '../reaction-host-diagnostics.js'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { imagePresentationIdentity } from './profile-image.js'
import { trustedAvatarImageUrl } from './avatar-url-policy.js'
import { logArkmeAvatarDiagnostic } from '../avatar-diagnostics.js'
import { currentProfileRecordSnapshot, normalizeHistoricalAvatarSnapshotRef } from '../record-sender-snapshot.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeEnvironment,
  ArkmeGroupAvatarFallback,
  ArkmeIdAvailabilityReason,
  ArkmeIdAvailabilitySnapshot,
  ArkmeIdMutationResult,
  ArkmeUserCardSnapshot,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
  ArkmeProfileUpdate,
  ArkmeInvitationRewards,
} from '../types.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

export type { ArkmePublicProfile } from '../public-person-cache.js'

export interface ArkmePublicAvatarPresentation {
  avatarRef?: string
  avatarFallback?: ArkmeGroupAvatarFallback
}

export interface ArkmeProfileImageRefPayload {
  version: 1
  viewerUserId: number
  targetUserId: number
  imageVersion?: string
}

export interface ArkmeHistoricalAvatarRefPayload {
  version: 1
  viewerUserId: number
  ownerUserId: number
  avatarRef: string
}

const HISTORICAL_AVATAR_URL_CACHE_TTL_MS = 240_000
const HISTORICAL_AVATAR_URL_CACHE_MAX_ENTRIES = 512

interface CacheEntry<T> {
  fetchedAtMillis?: number
  value: T
  expiresAtMillis: number
}

const PROFILE_CACHE_TTL_MS = 60_000
const SELF_AVATAR_DRIFT_REFRESH_COOLDOWN_MS = 10_000
const PUBLIC_PROFILE_CACHE_TTL_MS = PUBLIC_PERSON_FRESH_MS
const PUBLIC_PROFILE_NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000
const PUBLIC_PROFILE_CACHE_MAX_ENTRIES = 4_096
export const PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS = 10 * 60 * 1000
const ARKME_ID_MIN_LENGTH_DEFAULT = 6
const ARKME_ID_MIN_LENGTH_STAFF = 5
const ARKME_ID_MAX_LENGTH = 20
const ARKME_STAFF_ACCOUNT_TYPE = 2

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function booleanValue(value: unknown): boolean {
  return value === true
}

function optionalBooleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

function encodeOpaqueJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function decodeOpaqueJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
}

function arkmeIdAvailabilityReason(value: unknown): ArkmeIdAvailabilityReason {
  switch (stringValue(value).trim()) {
    case 'invalid': return 'invalid'
    case 'taken': return 'taken'
    case 'modify_limited': return 'modify_limited'
    default: return 'server_busy'
  }
}

function normalizedArkmeId(value: string, accountType: number): string {
  const normalized = value.trim()
  const minLength = accountType === ARKME_STAFF_ACCOUNT_TYPE
    ? ARKME_ID_MIN_LENGTH_STAFF
    : ARKME_ID_MIN_LENGTH_DEFAULT
  if (normalized === '') throw new ArkmePluginError('arkme-id-empty', '请输入要设置的 Arkme ID', false)
  if (!/^[A-Za-z]/.test(normalized)) {
    throw new ArkmePluginError('arkme-id-leading-character-invalid', 'Arkme ID 必须以英文字母开头', false)
  }
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) {
    throw new ArkmePluginError('arkme-id-characters-invalid', 'Arkme ID 仅支持字母、数字、下划线或减号', false)
  }
  const length = [...normalized].length
  if (length < minLength || length > ARKME_ID_MAX_LENGTH) {
    throw new ArkmePluginError(
      'arkme-id-length-invalid',
      `Arkme ID 需要 ${String(minLength)}-${String(ARKME_ID_MAX_LENGTH)} 个字符`,
      false,
    )
  }
  return normalized
}

function unavailableArkmeIdError(availability: ArkmeIdAvailabilitySnapshot): ArkmePluginError {
  switch (availability.reason) {
    case 'taken': return new ArkmePluginError('arkme-id-taken', '这个 Arkme ID 已被占用，请换一个再试', false, 409)
    case 'modify_limited': return new ArkmePluginError('arkme-id-modify-limited', '每个账号通常只能修改一次 Arkme ID，你当前已无法再次修改', false, 409)
    case 'invalid': return new ArkmePluginError('arkme-id-invalid', '这个 Arkme ID 不符合设置规则，请检查后重试', false)
    default: return new ArkmePluginError('arkme-id-availability-unavailable', '暂时无法确认这个 Arkme ID 是否可用，请稍后重试', true, 503)
  }
}

function maskedPhone(value: string): string | undefined {
  const phone = value.trim()
  if (phone === '') return undefined
  if (phone.length <= 7) return `${phone.slice(0, 1)}***${phone.slice(-1)}`
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`
}

function maskedEmail(value: string): string | undefined {
  const email = value.trim()
  if (email === '') return undefined
  const at = email.indexOf('@')
  if (at <= 0) return `${email.slice(0, 1)}***`
  return `${email.slice(0, 1)}***${email.slice(at)}`
}

function phoneDefaultAvatarFallback(raw: string): ArkmeGroupAvatarFallback | undefined {
  const prefix = 'phone_avatar://v1/'
  const normalized = raw.trim()
  if (!normalized.startsWith(prefix)) return undefined
  const parts = normalized.slice(prefix.length).split('/')
  const parsedColorIndex = Number(parts[0] ?? '')
  const label = [...(parts[1]?.trim() || '--')].slice(0, 4).join('')
  return {
    kind: 'phone_default',
    colorIndex: Number.isFinite(parsedColorIndex) ? Math.abs(Math.trunc(parsedColorIndex)) % 12 : 0,
    label,
  }
}

function fileAssetAvatarRef(raw: string): string | undefined {
  const normalized = raw.trim()
  return /^file_asset:\/\/[A-Za-z0-9_-]{8,128}$/.test(normalized) ? normalized : undefined
}

function trustedSignedImageUrl(environment: ArkmeEnvironment, raw: string): URL {
  return trustedAvatarImageUrl(environment, raw, { requireStorageSignature: true })
}

export class ProfileService {
  private readonly profileCache = new Map<number, CacheEntry<ArkmeUserProfileSnapshot>>()
  private readonly profileInFlight = new Map<number, Promise<ArkmeUserProfileSnapshot>>()
  private publicProfileGeneration = 0
  private publicReadStamp = 0
  private readonly activePublicReads = new Set<{ viewer: number; targets: ReadonlySet<number>; obsolete: boolean }>()
  private readonly publicInvalidations = new Map<string, Promise<void>>()
  private readonly publicProfileCache = new Map<string, CacheEntry<ArkmePublicProfile | null>>()
  private readonly publicProfileAvatarCache = new Map<string, { avatarUrl: string; expiresAtMillis: number }>()
  private readonly timelineAvatarBatches = new Map<string, Promise<void>>()
  private readonly historicalAvatarUrlCache = new Map<string, { url: string; expiresAtMillis: number }>()
  private readonly historicalAvatarBatches = new Map<string, Promise<void>>()
  private readonly avatarRevisions = new Map<number, number>()
  private readonly pendingAvatarRefresh = new Map<number, {
    avatarAssetRef: string
    updatedAtMillis: number
  }>()
  private readonly selfDriftRefreshAt = new Map<number, number>()
  private readonly selfDriftInFlight = new Set<number>()
  private readonly mutations = new Set<number>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly hooks: {
      onSelfProfileUpdated?: (accountScope: string, snapshot: ArkmeUserProfileSnapshot) => void
    } = {},
  ) {}

  invalidate(userId?: number): void {
    for (const viewer of userId === undefined ? new Set([...this.activePublicReads].map(read => read.viewer)) : [userId]) this.detachPublicRequests(viewer)
    this.publicProfileGeneration += 1
    if (userId === undefined) {
      this.profileCache.clear()
      this.profileInFlight.clear()
      this.selfDriftRefreshAt.clear()
      this.selfDriftInFlight.clear()
      this.publicProfileCache.clear()
      this.publicProfileAvatarCache.clear()
      this.timelineAvatarBatches.clear()
      this.historicalAvatarUrlCache.clear()
      this.historicalAvatarBatches.clear()
      this.avatarRevisions.clear()
      this.pendingAvatarRefresh.clear()
      return
    }
    void this.runtime.stateStore?.clearPublicPeople?.(this.runtime.config.environment, userId).catch(() => undefined)
    this.profileCache.delete(userId)
    this.profileInFlight.delete(userId)
    // Preserve active pendingAvatarRefresh across per-user invalidations (e.g. nickname edits)
    // so a known stale publicAvatarUrl cannot resurrect before the new avatar propagates.
    this.selfDriftRefreshAt.delete(userId)
    this.selfDriftInFlight.delete(userId)
    const prefix = `${String(userId)}:`
    for (const key of this.publicProfileCache.keys()) if (key.startsWith(prefix)) this.publicProfileCache.delete(key)
    for (const key of this.publicProfileAvatarCache.keys()) if (key.startsWith(prefix)) this.publicProfileAvatarCache.delete(key)
    for (const key of this.timelineAvatarBatches.keys()) if (key.startsWith(prefix)) this.timelineAvatarBatches.delete(key)
    for (const key of this.historicalAvatarUrlCache.keys()) if (key.startsWith(prefix)) this.historicalAvatarUrlCache.delete(key)
    for (const key of this.historicalAvatarBatches.keys()) if (key.startsWith(prefix)) this.historicalAvatarBatches.delete(key)
  }

  prefetchTimelineAvatars(userIds: Iterable<number>, session: ArkmeSessionCredentials): void {
    const viewer = session.userId
    const ids = [...new Set(userIds)].filter(id => !this.timelineAvatarBatches.has(`${viewer}:${id}`)
      && this.cachedPublicProfileAvatar(viewer, id) === undefined)
      .slice(0, Math.max(0, 256 - this.timelineAvatarBatches.size))
    if (ids.length === 0) return
    const budget = AbortSignal.timeout(2_500)
    const pending = new Promise<void>(resolve => {
      const done = () => { budget.removeEventListener('abort', done); resolve() }
      budget.addEventListener('abort', done, { once: true })
      void this.publicProfilesByUserIds(ids, session, budget).then(done, done)
    })
    for (const id of ids) this.timelineAvatarBatches.set(`${viewer}:${id}`, pending)
    void pending.then(() => {
      for (const id of ids) {
        const key = `${viewer}:${id}`
        if (this.timelineAvatarBatches.get(key) === pending) this.timelineAvatarBatches.delete(key)
      }
    })
  }

  pendingTimelineAvatar(viewer: number, userId: number): Promise<void> | undefined {
    return this.timelineAvatarBatches.get(`${viewer}:${userId}`)
  }

  async waitForTimelineAvatar(viewer: number, userId: number, signal?: AbortSignal): Promise<void> {
    const pending = this.pendingTimelineAvatar(viewer, userId)
    if (!pending || !signal) return await pending
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(() => { signal.removeEventListener('abort', abort); resolve() })
    })
  }

  cachedPublicProfileAvatar(viewerUserId: number, targetUserId: number): string | undefined {
    const key = `${String(viewerUserId)}:${String(targetUserId)}`
    const cached = this.publicProfileAvatarCache.get(key)
    if (cached === undefined) return undefined
    if (cached.expiresAtMillis > Date.now()) return cached.avatarUrl
    this.publicProfileAvatarCache.delete(key)
    return undefined
  }

  async invalidatePublicProfile(viewerUserId: number, targetUserId: number): Promise<void> {
    const key = `${viewerUserId}:${targetUserId}`
    this.detachPublicRequests(viewerUserId)
    for (const read of this.activePublicReads) {
      if (read.viewer === viewerUserId && read.targets.has(targetUserId)) read.obsolete = true
    }
    this.publicProfileAvatarCache.delete(key)
    this.publicProfileCache.delete(key)
    const previous = this.publicInvalidations.get(key)
    const clearing = (async () => {
      await previous
      await this.runtime.stateStore?.clearPublicPeople?.(this.runtime.config.environment, viewerUserId, targetUserId)
    })().catch(() => undefined)
    this.publicInvalidations.set(key, clearing)
    try { await clearing }
    finally { if (this.publicInvalidations.get(key) === clearing) this.publicInvalidations.delete(key) }
  }

  private detachPublicRequests(viewer: number): void {
    if (!this.runtime.invalidateOwnerRead) return
    // The runtime owns canonical keys and both transport pools. Existing
    // unrelated consumers finish normally; new reads use a fresh flight.
    this.runtime.invalidateOwnerRead(this.runtime.requestScope(viewer),
      `${this.runtime.config.authBaseUrl.replace(/\/+$/, '')}/api/v1/auth/get-public-users-by-ids`)
  }

  private async withPublicRead<T>(viewer: number, targets: readonly number[], signal: AbortSignal | undefined, operation: (assertCurrent: () => void) => Promise<T>): Promise<T> {
    const generation = this.publicProfileGeneration
    const read = { viewer, targets: new Set(targets), obsolete: false }
    const assertCurrent = () => {
      signal?.throwIfAborted()
      if (read.obsolete || generation !== this.publicProfileGeneration) throw new ArkmePluginError('public-profile-obsolete', '资料已变化，请重试', true, 409)
    }
    this.activePublicReads.add(read)
    try {
      await Promise.all(targets.map(target => this.publicInvalidations.get(`${viewer}:${target}`)))
      assertCurrent()
      const result = await operation(assertCurrent)
      assertCurrent()
      return result
    } finally { this.activePublicReads.delete(read) }
  }

  private cachePublicProfile(key: string, entry: CacheEntry<ArkmePublicProfile | null>): void {
    this.publicProfileCache.set(key, entry)
    while (this.publicProfileCache.size > PUBLIC_PROFILE_CACHE_MAX_ENTRIES) {
      this.publicProfileCache.delete(this.publicProfileCache.keys().next().value!)
    }
  }

  private cachePublicProfileAvatar(key: string, avatarUrl?: string): void {
    this.publicProfileAvatarCache.delete(key)
    if (avatarUrl === undefined) return
    this.publicProfileAvatarCache.set(key, { avatarUrl, expiresAtMillis: Date.now() + PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS })
    while (this.publicProfileAvatarCache.size > PUBLIC_PROFILE_CACHE_MAX_ENTRIES) {
      this.publicProfileAvatarCache.delete(this.publicProfileAvatarCache.keys().next().value!)
    }
  }

  async cachedProfile(): Promise<ArkmeUserProfileSnapshot> {
    const session = await this.runtime.requireAuthFlowSession()
    const cached = await this.runtime.stateStore.cachedProfile(session.userId)
    // Upgrade pre-fix cached profiles: their raw URL or file_asset reference cannot be rendered by image.read.
    if (this.profileNeedsAvatarRefresh(cached, session.userId)) return await this.refreshProfileForSession(session)
    return cached
  }

  async refreshProfile(): Promise<ArkmeUserProfileSnapshot> {
    const session = await this.runtime.requireAuthFlowSession()
    return await this.refreshProfileForSession(session)
  }

  async checkArkmeIdAvailability(name: string): Promise<ArkmeIdAvailabilitySnapshot> {
    const snapshot = await this.refreshProfile()
    if (snapshot.profile === null) {
      throw new ArkmePluginError('profile-contract-invalid', 'Arkme 个人资料当前不可用', true, 502)
    }
    const target = normalizedArkmeId(name, snapshot.profile.accountType)
    return await this.remoteArkmeIdAvailability(target)
  }

  async setArkmeIdOnce(name: string): Promise<ArkmeIdMutationResult> {
    const before = await this.refreshProfile()
    const profile = before.profile
    if (profile === null) {
      throw new ArkmePluginError('profile-contract-invalid', 'Arkme 个人资料当前不可用', true, 502)
    }
    const session = await this.runtime.requireSession()
    if (session.userId !== profile.userId) {
      throw new ArkmePluginError('account-changed', 'Arkme 账号已发生切换，请重新查询资料后再确认修改', false, 409)
    }
    const target = normalizedArkmeId(name, profile.accountType)
    if (profile.arkmeId === target) {
      return {
        arkmeId: target,
        changed: false,
        canUpdate: profile.canUpdateArkmeId ?? false,
        revision: before.revision,
      }
    }
    if (profile.canUpdateArkmeId === false) {
      throw unavailableArkmeIdError({
        available: false,
        reason: 'modify_limited',
        arkmeId: target,
      })
    }

    const availability = await this.remoteArkmeIdAvailability(target, session)
    if (!availability.available) throw unavailableArkmeIdError(availability)

    try {
      const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
        '/api/v1/auth/update-jotmo-id',
        { name: target },
        session,
      )
      const returnedName = stringValue(data.name).trim() || target
      if (returnedName !== target) {
        throw new ArkmePluginError('arkme-id-update-contract-invalid', 'Arkme ID 设置结果与请求不一致，请刷新后确认', true, 502)
      }
    } catch (error) {
      const reconciled = await this.tryRefreshProfile()
      if (reconciled?.profile?.arkmeId === target) {
        return this.arkmeIdMutationResult(reconciled, profile.arkmeId)
      }
      if (error instanceof ArkmePluginError && error.code === 'arkme-code-1001') {
        try {
          const latestAvailability = await this.remoteArkmeIdAvailability(target)
          if (!latestAvailability.available) throw unavailableArkmeIdError(latestAvailability)
        } catch (availabilityError) {
          if (availabilityError instanceof ArkmePluginError
            && ['arkme-id-taken', 'arkme-id-modify-limited', 'arkme-id-invalid'].includes(availabilityError.code)) {
            throw availabilityError
          }
        }
        throw new ArkmePluginError(
          'arkme-id-update-rejected',
          'Arkme ID 设置未完成，请刷新资料确认修改资格，或换一个 ID 后重试',
          false,
          409,
          { cause: error },
        )
      }
      throw error
    }

    let after: ArkmeUserProfileSnapshot
    try {
      after = await this.refreshProfile()
    } catch {
      after = await this.runtime.stateStore.cacheProfile(session.userId, {
        ...profile,
        arkmeId: target,
        canUpdateArkmeId: false,
      })
    }
    if (after.profile?.arkmeId !== target) {
      throw new ArkmePluginError('arkme-id-update-contract-invalid', 'Arkme ID 设置已受理，但刷新结果不一致，请重新查询确认', true, 502)
    }
    return this.arkmeIdMutationResult(after, profile.arkmeId)
  }

  async userCard(userId: number, signal?: AbortSignal): Promise<ArkmeUserCardSnapshot> {
    const session = await this.runtime.requireSession()
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw new ArkmePluginError('user-card-target-invalid', '用户信息参数无效', false)
    }
    const profile = (await this.publicProfileSummariesByUserIds([userId], session, signal, 0)).get(userId)
    const displayName = profile?.displayName ?? '群成员'
    return {
      displayName,
      ...(profile?.avatarUrl === undefined ? {} : { avatarRef: await this.sealProfileImageRef(session.userId, userId) }),
    }
  }

  /** Resolve the public handle on the receiving account; sender-local refs never travel in links. */
  async shareIdentityByArkmeId(arkmeId: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.accountScopedPublicAuthReadPost<Record<string, unknown>>(
      '/api/public/v1/auth/get-public-user-by-jotmo-ids', { jotmo_ids: [arkmeId] }, session.userId, signal,
      { lane: 'interactive-read', bypassCache: true },
    )
    return await this.shareIdentityFromPublicResponse(arkmeId, data, session.userId)
  }

  /** Project identity and avatar from the same response; no second profile request. */
  private async shareIdentityFromPublicResponse(arkmeId: string, data: Record<string, unknown>, viewerUserId: number) {
    if (!Array.isArray(data.items)) throw new ArkmePluginError('identity-share-profile-invalid', '联系人资料响应不完整，请重试', false, 502)
    const matches = data.items.map(objectValue).filter(item => item.jotmo_id === arkmeId)
    if (matches.length !== 1 || !Number.isSafeInteger(matches[0]?.user_id) || Number(matches[0]?.user_id) <= 0) {
      throw new ArkmePluginError('identity-share-person-unavailable', '该联系人链接暂不可用，可能已更改即我号', false, 404)
    }
    const item = matches[0]!, userId = Number(item.user_id)
    const avatar = await this.publicAvatarPresentation(item, viewerUserId, userId)
    return { userId, accountName: arkmeId, displayName: stringValue(item.nick_name).trim() || arkmeId, ...avatar }
  }

  private async publicAvatarPresentation(item: Record<string, unknown>, viewerUserId: number, userId: number): Promise<ArkmePublicAvatarPresentation> {
    const avatarUrl = stringValue(item.head_img).trim()
    const avatarFallback = phoneDefaultAvatarFallback(avatarUrl)
    if (avatarFallback !== undefined) return { avatarFallback }
    if (avatarUrl === '') {
      this.publicProfileAvatarCache.delete(`${viewerUserId}:${userId}`)
      return {}
    }
    try {
      const trustedAvatarUrl = trustedSignedImageUrl(this.runtime.config.environment, avatarUrl).toString()
      const avatarRef = await this.sealProfileImageRef(viewerUserId, userId, trustedAvatarUrl)
      this.cachePublicProfileAvatar(`${viewerUserId}:${userId}`, trustedAvatarUrl)
      return { avatarRef }
    } catch { return {} }
  }

  async sealMemberAvatarFromUrl(
    viewerUserId: number,
    targetUserId: number,
    rawAvatarUrl: string,
  ): Promise<ArkmePublicAvatarPresentation | undefined> {
    const avatarUrl = rawAvatarUrl.trim()
    if (avatarUrl === '' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) return undefined
    const avatarFallback = phoneDefaultAvatarFallback(avatarUrl)
    if (avatarFallback !== undefined) return { avatarFallback }
    try {
      const trustedAvatarUrl = trustedSignedImageUrl(this.runtime.config.environment, avatarUrl).toString()
      const avatarRef = await this.sealProfileImageRef(viewerUserId, targetUserId, trustedAvatarUrl)
      this.cachePublicProfileAvatar(`${viewerUserId}:${targetUserId}`, trustedAvatarUrl)
      return { avatarRef }
    } catch { return undefined }
  }

  async profileForSession(session: ArkmeSessionCredentials): Promise<ArkmeUserProfileSnapshot> {
    const memory = this.profileCache.get(session.userId)
    if (memory !== undefined && memory.expiresAtMillis > Date.now()) return memory.value
    const persisted = await this.runtime.stateStore.cachedProfile(session.userId).catch(() => undefined)
    if (persisted?.profile?.userId === session.userId
      && persisted.cachedAtMillis > 0 && Date.now() - persisted.cachedAtMillis < PROFILE_CACHE_TTL_MS) {
      if (this.profileNeedsAvatarRefresh(persisted, session.userId)) return await this.refreshProfileForSession(session)
      this.profileCache.set(session.userId, {
        value: persisted,
        expiresAtMillis: persisted.cachedAtMillis + PROFILE_CACHE_TTL_MS,
      })
      return persisted
    }
    return await this.refreshProfileForSession(session)
  }

  /** Capture the author's presentation at creation time; never persist a mutable signed profile ref. */
  async recordSenderSnapshot(session: ArkmeSessionCredentials): Promise<{ avatar?: string; nickname?: string } | undefined> {
    const profile = (await this.profileForSession(session).catch(() => undefined))?.profile
    return currentProfileRecordSnapshot(profile)
  }

  /** Fast local-only lookup of a stable sender avatar hint for chat sends (zero network latency on hot path). */
  async cachedStableAvatarRef(userId: number): Promise<string | undefined> {
    const cachedProfile = this.profileCache.get(userId)?.value.profile
      ?? (await this.runtime.stateStore?.cachedProfile?.(userId).catch(() => undefined))?.profile
    const stable = currentProfileRecordSnapshot(cachedProfile)?.avatar
    return stable && stable !== '' ? stable : undefined
  }

  /** Fast local-only lookup of the signed-in user's cached profile for send/extension hot paths (zero network I/O). */
  async cachedProfileForSend(userId: number): Promise<ArkmeUserProfile | null> {
    const memory = this.profileCache.get(userId)?.value.profile
    if (memory !== undefined && memory !== null && memory.userId === userId) return memory
    const stored = (await this.runtime.stateStore?.cachedProfile?.(userId).catch(() => undefined))?.profile ?? null
    return stored !== null && stored.userId === userId ? stored : null
  }

  /** Trigger a single-flight debounced self-profile refresh when a newly sent own message carries
   * a fresher avatar snapshot than the local cached profile (e.g. avatar changed on iOS).
   */
  observeSelfMessageAvatarSnapshot(
    session: ArkmeSessionCredentials,
    rawSnapshotAvatar: string,
    sendAtMillis?: number,
  ): void {
    const normalized = normalizeHistoricalAvatarSnapshotRef(rawSnapshotAvatar)
    if (normalized === '' || normalized.startsWith('phone_avatar://')) return
    if (typeof sendAtMillis !== 'number' || !Number.isFinite(sendAtMillis) || sendAtMillis <= 0) return
    if (this.profileInFlight.has(session.userId) || this.selfDriftInFlight.has(session.userId)) return
    const now = Date.now()
    if (now - (this.selfDriftRefreshAt.get(session.userId) ?? 0) < SELF_AVATAR_DRIFT_REFRESH_COOLDOWN_MS) return
    this.selfDriftInFlight.add(session.userId)
    void (async () => {
      try {
        if (typeof this.runtime.accountScopedSession === 'function') {
          const activeSession = await this.runtime.accountScopedSession().catch(() => undefined)
          if (activeSession !== undefined && activeSession.userId !== session.userId) return
        }
        const cached = this.profileCache.get(session.userId)?.value
          ?? await this.runtime.stateStore?.cachedProfile?.(session.userId).catch(() => undefined)
        if (!cached || cached.profile?.userId !== session.userId) return
        if (cached.cachedAtMillis <= 0 || sendAtMillis <= cached.cachedAtMillis) return
        const cachedStable = currentProfileRecordSnapshot(cached.profile)?.avatar ?? ''
        if (cachedStable !== '' && cachedStable === normalized) return
        if (this.profileInFlight.has(session.userId)) return
        const currentNow = Date.now()
        if (currentNow - (this.selfDriftRefreshAt.get(session.userId) ?? 0) < SELF_AVATAR_DRIFT_REFRESH_COOLDOWN_MS) return
        this.selfDriftRefreshAt.set(session.userId, currentNow)
        this.runtime.requestCoordinator?.invalidateKey?.(this.runtime.requestScope(session.userId), 'profile:self')
        await this.refreshProfileForSession(session)
      } finally {
        this.selfDriftInFlight.delete(session.userId)
      }
    })().catch(() => undefined)
  }

  async refreshProfileForSession(session: ArkmeSessionCredentials): Promise<ArkmeUserProfileSnapshot> {
    const existing = this.profileInFlight.get(session.userId)
    if (existing !== undefined) return await existing
    const pending = (async () => {
      const previousProfile = this.profileCache.get(session.userId)?.value.profile
        ?? (await this.runtime.stateStore?.cachedProfile?.(session.userId).catch(() => undefined))?.profile
        ?? null
      const data = await this.runtime.authenticatedAuthGet<Record<string, unknown>>(
        '/api/v1/auth/get-user-info',
        session,
        undefined,
        { lane: 'auth', key: 'profile:self', failureCooldownMs: 2_000 },
      )
      const userId = numberValue(data.user_id)
      if (userId <= 0 || userId !== session.userId) {
        throw new ArkmePluginError('profile-contract-invalid', 'Arkme 个人资料响应缺少有效用户标识', false, 502)
      }
      const nickname = stringValue(data.nick_name).trim()
      const displayName = nickname
        || stringValue(data.apple_nick_name).trim()
        || stringValue(data.wechat_nick_name).trim()
        || stringValue(data.google_given_name).trim()
        || stringValue(data.name_slug).trim()
        || 'Arkme用户'
      const rawAvatarRef = stringValue(data.head_img).trim()
      const avatarAssetRef = fileAssetAvatarRef(rawAvatarRef)
      const previousAssetRef = previousProfile?.avatarAssetRef?.trim() || undefined
      const previousUrlIdentity = previousProfile?.avatarUrl ? imagePresentationIdentity(previousProfile.avatarUrl) : undefined
      const rawHttpIdentity = /^https?:\/\//i.test(rawAvatarRef) ? imagePresentationIdentity(rawAvatarRef) : undefined
      const pendingAvatar = this.pendingAvatarRefresh.get(session.userId)
      const pendingGuardActive = pendingAvatar !== undefined
        && Date.now() - pendingAvatar.updatedAtMillis < PROFILE_CACHE_TTL_MS
      if (pendingAvatar !== undefined && !pendingGuardActive) {
        this.pendingAvatarRefresh.delete(session.userId)
      }
      const avatarSourceChanged = pendingGuardActive
        || (avatarAssetRef !== undefined && previousAssetRef !== undefined && avatarAssetRef !== previousAssetRef)
        || (avatarAssetRef === undefined && previousAssetRef !== undefined)
        || (previousProfile !== null && previousAssetRef === undefined && avatarAssetRef !== undefined)
        || (rawHttpIdentity !== undefined && previousUrlIdentity !== undefined && rawHttpIdentity !== previousUrlIdentity)
      if (avatarSourceChanged) {
        await this.invalidatePublicProfile(session.userId, session.userId)
      }
      // The public-profile endpoint is the production-proven avatar path used for every other member.
      // Prefer it for the signed-in user too; get-user-info may instead expose an internal file_asset reference.
      const publicAvatarUrl = await (avatarSourceChanged
        ? this.publicProfileSummariesByUserIds([session.userId], session, undefined, 0)
        : this.publicProfilesByUserIds([session.userId], session))
        .then(profiles => profiles.get(session.userId)?.avatarUrl)
        .catch(() => undefined)
      const pendingAssetId = pendingAvatar?.avatarAssetRef.replace(/^file_asset:\/\//i, '')
      const publicMatchesPendingAsset = pendingGuardActive
        && publicAvatarUrl !== undefined
        && pendingAssetId !== undefined
        && pendingAssetId.length > 0
        && publicAvatarUrl.includes(pendingAssetId)
      if (publicMatchesPendingAsset) {
        this.pendingAvatarRefresh.delete(session.userId)
      }
      // During the post-avatar-mutation guard window, never accept a publicAvatarUrl unless
      // it can be confirmed to match the latest written avatarAssetRef; this prevents stale
      // intermediate URLs (A -> B -> C returning A then B) from overwriting the newer edit.
      const avatarUrl = pendingGuardActive && !publicMatchesPendingAsset
        ? (/^https?:\/\//i.test(rawAvatarRef) ? rawAvatarRef : undefined)
        : publicAvatarUrl ?? (/^https?:\/\//i.test(rawAvatarRef) ? rawAvatarRef : undefined)
      const selfAvatarVersionSource = avatarUrl ?? avatarAssetRef
      const avatarRef = selfAvatarVersionSource !== undefined
        ? await this.sealProfileImageRef(session.userId, session.userId, selfAvatarVersionSource)
        : rawAvatarRef
      const phone = maskedPhone(stringValue(data.phone))
      const email = maskedEmail(stringValue(data.email))
      const wechatName = stringValue(data.wechat_nick_name).trim()
      const appleName = stringValue(data.apple_nick_name).trim()
      const googleName = stringValue(data.google_given_name).trim()
      const huaweiBound = optionalBooleanValue(data.has_bind_huawei)
      const bindingNames = {
        ...(wechatName === '' ? {} : { wechat: wechatName }),
        ...(appleName === '' ? {} : { apple: appleName }),
        ...(googleName === '' ? {} : { google: googleName }),
      }
      const canUpdateArkmeId = optionalBooleanValue(data.can_update_jotmo_id)
      const phoneBindingRequired = typeof data.phone === 'string'
        ? phoneBindingRequirement(data.phone_binding_policy) : undefined
      const profile: ArkmeUserProfile = {
        userId,
        displayName,
        nickname,
        avatarRef,
        ...(avatarAssetRef === undefined ? {} : { avatarAssetRef }),
        ...(avatarUrl === undefined ? {} : { avatarUrl }),
        arkmeId: stringValue(data.jotmo_id).trim() || stringValue(data.name_slug).trim(),
        ...(canUpdateArkmeId === undefined ? {} : { canUpdateArkmeId }),
        ...(phoneBindingRequired === undefined ? {} : { phoneBindingRequired }),
        accountType: numberValue(data.type),
        createdAt: numberValue(data.create_at),
        bindings: {
          apple: booleanValue(data.has_bind_apple),
          wechat: booleanValue(data.has_bind_wechat),
          google: booleanValue(data.has_bind_google),
          ...(huaweiBound === undefined ? {} : { huawei: huaweiBound }),
        },
        ...(Object.keys(bindingNames).length === 0 ? {} : { bindingNames }),
        contact: {
          ...(phone === undefined ? {} : { phoneMasked: phone }),
          ...(email === undefined ? {} : { emailMasked: email }),
        },
      }
      const persisted = await this.runtime.stateStore.cacheProfile(userId, profile)
      // Login policy is a fresh owner decision, not a local database column.
      // Keep it with the existing short-lived profile cache after persistence.
      const snapshot: ArkmeUserProfileSnapshot = phoneBindingRequired === undefined || persisted.profile === null
        ? persisted
        : { ...persisted, profile: { ...persisted.profile, phoneBindingRequired } }
      this.profileCache.set(userId, { value: snapshot, expiresAtMillis: Date.now() + PROFILE_CACHE_TTL_MS })
      const profileChanged = previousProfile !== null && snapshot.profile !== null && (
        previousProfile.avatarRef !== snapshot.profile.avatarRef
        || previousProfile.avatarAssetRef !== snapshot.profile.avatarAssetRef
        || previousProfile.nickname !== snapshot.profile.nickname
        || previousProfile.displayName !== snapshot.profile.displayName
      )
      if (profileChanged) {
        this.hooks.onSelfProfileUpdated?.(`${this.runtime.config.environment}:${String(userId)}`, snapshot)
      }
      return snapshot
    })()
    this.profileInFlight.set(session.userId, pending)
    try {
      return await pending
    } finally {
      if (this.profileInFlight.get(session.userId) === pending) this.profileInFlight.delete(session.userId)
    }
  }

  async updateProfile(input: ArkmeProfileUpdate, signal?: AbortSignal): Promise<ArkmeUserProfileSnapshot> {
    const session = await this.runtime.requireSession()
    const assertOwner = async () => {
      const current = await this.runtime.requireSession()
      if (current.userId !== session.userId || input.expectedAccountScope !== `${this.runtime.config.environment}:${session.userId}`) {
        throw new ArkmePluginError('profile-account-changed', '账号已切换，请重新打开我的账户', false, 409)
      }
      if (signal?.aborted) throw new ArkmePluginError('profile-update-cancelled', '修改已取消', false, 409)
    }
    await assertOwner()
    const value = input.value.trim()
    if (input.field === 'nickname') {
      if (!value || [...value].length > 64 || /[\u0000-\u001f\u007f]/.test(value)) throw new ArkmePluginError('profile-nickname-invalid', '昵称需为 1–64 个字符', false)
    } else if (input.field !== 'avatar' || fileAssetAvatarRef(value) === undefined) {
      throw new ArkmePluginError('profile-avatar-invalid', '请选择并上传有效头像', false)
    }
    if (this.mutations.has(session.userId)) throw new ArkmePluginError('profile-update-busy', '资料正在保存，请稍后重试', true, 409)
    this.mutations.add(session.userId)
    try {
      // Mobile uses this same read/merge/write contract. The endpoint replaces
      // all fields: never reconstruct a full payload from the masked UI profile.
      const raw = await this.runtime.authenticatedAuthGet<Record<string, unknown>>('/api/v1/auth/get-user-info', session, signal)
      const fields = ['nick_name', 'real_name', 'head_img', 'phone', 'email'] as const
      if (raw.user_id !== session.userId || fields.some(key => typeof raw[key] !== 'string')) {
        throw new ArkmePluginError('profile-contract-invalid', '资料响应不完整，已取消修改以保护原资料', false, 502)
      }
      const body = Object.fromEntries(fields.map(key => [key, raw[key]]))
      body[input.field === 'nickname' ? 'nick_name' : 'head_img'] = value
      await assertOwner()
      await this.runtime.authenticatedAuthPost('/api/v1/auth/update-user-info', body, session, signal)
      await assertOwner()
      // A pre-mutation read must finish before the final authoritative refresh.
      await this.profileInFlight.get(session.userId)?.catch(() => undefined)
      this.invalidate(session.userId)
      this.runtime.requestCoordinator.invalidateKey(this.runtime.requestScope(session.userId), 'profile:self')
      if (input.field === 'avatar') {
        this.avatarRevisions.set(session.userId, Math.max(Date.now(), (this.avatarRevisions.get(session.userId) ?? 0) + 1))
        this.pendingAvatarRefresh.set(session.userId, {
          avatarAssetRef: value,
          updatedAtMillis: Date.now(),
        })
      }
      const snapshot = await this.refreshProfileForSession(session)
      await assertOwner()
      return snapshot
    } finally { this.mutations.delete(session.userId) }
  }

  async invitationRewards(scope: string, signal?: AbortSignal): Promise<ArkmeInvitationRewards> {
    const owner = async () => {
      const session = await this.runtime.requireSession()
      if (scope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('profile-account-changed', '账号已切换，请重新打开我的账户', false, 409)
      return session
    }
    const session = await owner()
    const data = await this.runtime.authenticatedAuthReadPost<Record<string, unknown>>('/api/v1/premium/get/invite-code-data', {}, session, signal)
    await owner()
    if (typeof data.self_code !== 'string' || !data.self_code.trim() || typeof data.self_invited_count !== 'number'
      || !Number.isSafeInteger(data.self_invited_count) || data.self_invited_count < 0 || typeof data.had_fill !== 'boolean' || typeof data.over_7_days !== 'boolean') {
      throw new ArkmePluginError('invitation-contract-invalid', '邀请信息暂时无法读取', true, 502)
    }
    return { accountScope: scope, code: data.self_code, invitedCount: data.self_invited_count, alreadyClaimed: data.had_fill, registrationExpired: data.over_7_days }
  }

  private profileNeedsAvatarRefresh(snapshot: ArkmeUserProfileSnapshot, userId: number): boolean {
    const profile = snapshot.profile
    if (profile?.userId !== userId) return false
    const avatarRef = profile.avatarRef.trim()
    return /^https?:\/\//i.test(avatarRef) || fileAssetAvatarRef(avatarRef) !== undefined
  }

  async cachedPublicPerson(viewer: number, target: number): Promise<PublicPersonSnapshot | undefined> {
    return this.withPublicRead(viewer, [target], undefined, async assertCurrent => {
      const cached = this.publicProfileCache.get(`${viewer}:${target}`)
      if (cached?.value === null) return undefined
      if (cached?.value) {
        const value = publicPersonSnapshot({ profile: cached.value, updatedAtMillis: cached.fetchedAtMillis ?? cached.expiresAtMillis - PUBLIC_PROFILE_CACHE_TTL_MS }, target)
        if (value) return value
      }
      const stored = await this.runtime.stateStore?.cachedPublicPerson?.(this.runtime.config.environment, viewer, target).catch(() => undefined)
      assertCurrent()
      if (stored) this.publicReadStamp = Math.max(this.publicReadStamp, stored.updatedAtMillis)
      const newer = this.publicProfileCache.get(`${viewer}:${target}`)
      if (newer && (!stored || (newer.fetchedAtMillis ?? 0) >= stored.updatedAtMillis)) {
        return newer.value === null ? undefined : publicPersonSnapshot({ profile: newer.value, updatedAtMillis: newer.fetchedAtMillis ?? 0 }, target)
      }
      return stored
    })
  }

  async cachedPublicProfileSummariesByUserIds(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
  ): Promise<Map<number, ArkmePublicProfile>> {
    const normalized = [...new Set(userIds.filter(userId => Number.isSafeInteger(userId) && userId > 0))]
    const profiles = new Map<number, ArkmePublicProfile>()
    for (const userId of normalized) {
      const cached = this.publicProfileCache.get(`${String(session.userId)}:${String(userId)}`)
      if (cached?.value !== undefined && cached.value !== null) {
        profiles.set(userId, cached.value)
        continue
      }
      const stored = await this.runtime.stateStore?.cachedPublicPerson?.(
        this.runtime.config.environment,
        session.userId,
        userId,
      ).catch(() => undefined)
      if (stored?.profile !== undefined && stored.profile !== null) {
        profiles.set(userId, stored.profile)
      }
    }
    return profiles
  }

  async publicProfileSummariesByUserIds(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    maxAgeMillis = PUBLIC_PROFILE_CACHE_TTL_MS,
    lane: 'interactive-read' | 'background-read' = 'background-read',
  ): Promise<Map<number, ArkmePublicProfile>> {
    const normalized = [...new Set(userIds.filter(userId => Number.isSafeInteger(userId) && userId > 0))]
      .sort((left, right) => left - right)
    return this.withPublicRead(session.userId, normalized, signal, async assertCurrent => {
      const profiles = new Map<number, ArkmePublicProfile>()
      const missing: number[] = []
      const now = Date.now()
      for (const [key, cached] of this.publicProfileCache) {
        if (cached.expiresAtMillis <= now) this.publicProfileCache.delete(key)
      }
      for (const userId of normalized) {
        let cached = this.publicProfileCache.get(`${String(session.userId)}:${String(userId)}`)
        if (!cached) {
          const stored = await this.runtime.stateStore?.cachedPublicPerson?.(this.runtime.config.environment, session.userId, userId).catch(() => undefined)
          signal?.throwIfAborted()
          assertCurrent()
          if (stored) this.publicReadStamp = Math.max(this.publicReadStamp, stored.updatedAtMillis)
          cached = this.publicProfileCache.get(`${session.userId}:${userId}`)
          if (maxAgeMillis > 0 && !cached && stored && now - stored.updatedAtMillis < Math.min(maxAgeMillis, PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS)) {
            cached = { value: stored.profile, expiresAtMillis: stored.updatedAtMillis + PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS, fetchedAtMillis: stored.updatedAtMillis }
            this.cachePublicProfile(`${session.userId}:${userId}`, cached)
          }
        }
        const staleNegative = cached !== undefined && cached.value === null && cached.expiresAtMillis <= now
        const stalePositive = cached !== undefined && cached.value !== null
          && (cached.expiresAtMillis <= now
            || (cached.fetchedAtMillis ?? cached.expiresAtMillis - PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS) + maxAgeMillis <= now)
        if (maxAgeMillis <= 0 || cached === undefined || staleNegative || stalePositive) {
          missing.push(userId)
          continue
        }
        if (cached.value !== null) profiles.set(userId, cached.value)
      }
      await measureReaction('profile-cache', { requested: normalized.length, hits: normalized.length - missing.length, misses: missing.length }, async () => undefined)
      for (const batch of chunksOf(missing, 50)) {
        if (batch.length === 0) continue
        const startedAtMillis = Math.max(Date.now(), this.publicReadStamp + 1)
        this.publicReadStamp = startedAtMillis
        // A forced read must not reuse a request dispatched before the refresh.
        // Detach transport flights without discarding the retained display or
        // cancelling existing consumers; timestamp checks still fence old results.
        if (maxAgeMillis <= 0) this.detachPublicRequests(session.userId)
        const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
          '/api/v1/auth/get-public-users-by-ids',
          { user_ids: batch },
          session,
          signal,
          {
            lane,
            key: `public-profiles:${batch.join('|')}`,
            failureCooldownMs: 5_000,
          },
        ).catch((error: unknown) => {
          logArkmeAvatarDiagnostic('profile_fetch_failed', {
            environment: this.runtime.config.environment, viewerUserId: session.userId,
            targetUserIds: batch, durationMillis: Math.max(0, Date.now() - startedAtMillis),
          }, error)
          throw error
        })
        signal?.throwIfAborted()
        assertCurrent()
        if (!Array.isArray(data.items) || data.items.length > batch.length) throw new ArkmePluginError('public-profile-contract-invalid', '联系人资料响应不完整', false, 502)
        const seen = new Set<number>()
        for (const raw of data.items) {
          const item = objectValue(raw)
          const userId = numberValue(item.user_id)
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Number.isSafeInteger(userId) || !batch.includes(userId) || seen.has(userId)
            || ['nick_name', 'nickname', 'display_name', 'name_slug', 'jotmo_id', 'arkme_id', 'head_img'].some(field => item[field] != null
              && (typeof item[field] !== 'string' || (item[field] as string).length > (field === 'head_img' ? 4096 : 512)))) {
            throw new ArkmePluginError('public-profile-contract-invalid', '联系人资料响应不完整', false, 502)
          }
          seen.add(userId)
          const displayName = stringValue(item.nick_name ?? item.display_name ?? item.name_slug).trim()
          const nickname = stringValue(item.nick_name ?? item.nickname).trim()
          const accountName = stringValue(item.jotmo_id).trim()
            || stringValue(item.display_name).trim()
            || stringValue(item.name_slug).trim()
            || stringValue(item.arkme_id).trim()
          const arkmeId = stringValue(item.name_slug ?? item.arkme_id).trim()
          const avatarUrl = stringValue(item.head_img).trim()
          let trustedAvatarUrl: string | undefined
          const avatarFallback = phoneDefaultAvatarFallback(avatarUrl)
          if (avatarUrl !== '') {
            try {
              trustedSignedImageUrl(this.runtime.config.environment, avatarUrl)
              trustedAvatarUrl = avatarUrl
            } catch (error) {
              trustedAvatarUrl = undefined
              // phone_avatar is a supported fallback, not an invalid remote image.
              if (avatarFallback === undefined) logArkmeAvatarDiagnostic('profile_avatar_rejected', {
                environment: this.runtime.config.environment, viewerUserId: session.userId, targetUserId: userId,
              }, error)
            }
          }
          profiles.set(userId, {
            userId,
            displayName,
            nickname,
            ...(accountName === '' ? {} : { accountName }),
            ...(trustedAvatarUrl === undefined ? {} : { avatarUrl: trustedAvatarUrl }),
            ...(avatarFallback === undefined ? {} : { avatarFallback }),
            ...(arkmeId === '' ? {} : { arkmeId }),
          })
        }
        for (const id of batch) {
          const newer = this.publicProfileCache.get(`${session.userId}:${id}`)
          if ((newer?.fetchedAtMillis ?? 0) > startedAtMillis) {
            if (newer?.value) profiles.set(id, newer.value)
            else profiles.delete(id)
          }
        }
        const missingUserIds = batch.filter(userId => !profiles.has(userId))
        if (missingUserIds.length > 0) logArkmeAvatarDiagnostic('profile_missing', {
          environment: this.runtime.config.environment, viewerUserId: session.userId, targetUserIds: missingUserIds,
        })
        for (const userId of batch) {
          const value = profiles.get(userId) ?? null
          this.cachePublicProfileAvatar(`${session.userId}:${userId}`, value?.avatarUrl)
          this.cachePublicProfile(`${String(session.userId)}:${String(userId)}`, {
            value, fetchedAtMillis: Math.max(startedAtMillis, this.publicProfileCache.get(`${session.userId}:${userId}`)?.fetchedAtMillis ?? 0),
            expiresAtMillis: Date.now() + (value === null
              ? PUBLIC_PROFILE_NEGATIVE_CACHE_TTL_MS
              : Math.max(PUBLIC_PROFILE_CACHE_TTL_MS, PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS)),
          })
        }
        await this.runtime.stateStore?.cachePublicPeople?.(this.runtime.config.environment, session.userId,
          batch.flatMap(id => profiles.has(id) ? [{ profile: profiles.get(id)!, updatedAtMillis: this.publicProfileCache.get(`${session.userId}:${id}`)?.fetchedAtMillis ?? startedAtMillis }] : []), missingUserIds, startedAtMillis).catch(() => undefined)
      }
      signal?.throwIfAborted()
      assertCurrent()
      return profiles
    })
  }

  async publicProfilesByUserIds(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<number, ArkmePublicProfile>> {
    const profiles = new Map<number, ArkmePublicProfile>()
    const summaries = await this.publicProfileSummariesByUserIds(userIds, session, signal)
    for (const [userId, profile] of summaries) {
      if (profile.avatarUrl === undefined) continue
      profiles.set(userId, profile)
    }
    return profiles
  }

  async publicAvatarPresentationsByUserIds(
    userIds: readonly number[],
    signal?: AbortSignal,
  ): Promise<Map<number, ArkmePublicAvatarPresentation>> {
    const session = await this.runtime.requireSession()
    const profiles = await this.publicProfileSummariesByUserIds(userIds, session, signal)
    const result = new Map<number, ArkmePublicAvatarPresentation>()
    for (const [userId, profile] of profiles) {
      result.set(userId, profile.avatarFallback ? { avatarFallback: profile.avatarFallback }
        : profile.avatarUrl ? { avatarRef: await this.sealProfileImageRef(session.userId, userId) } : {})
    }
    return result
  }

  async publicAvatarPresentationsByArkmeIds(
    arkmeIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, ArkmePublicAvatarPresentation>> {
    const normalized = [...new Set(arkmeIds.map(value => value.trim()).filter(value => value !== ''))]
    const presentations = new Map<string, ArkmePublicAvatarPresentation>()
    if (normalized.length === 0) return presentations
    const session = await this.runtime.requireSession()
    for (const batch of chunksOf(normalized, 50)) {
      const requested = new Set(batch)
      const data = await this.runtime.accountScopedPublicAuthReadPost<Record<string, unknown>>(
        '/api/public/v1/auth/get-public-user-by-jotmo-ids',
        { jotmo_ids: batch },
        session.userId,
        signal,
        {
          key: `public-avatar-presentations:${batch.join('|')}`,
          failureCooldownMs: 5_000,
        },
      )
      for (const raw of listValue(data.items)) {
        const item = objectValue(raw)
        const arkmeId = stringValue(item.jotmo_id).trim()
        const userId = Math.trunc(numberValue(item.user_id))
        if (!requested.has(arkmeId) || userId <= 0 || presentations.has(arkmeId)) {
          throw new ArkmePluginError('profile-contract-invalid', 'Arkme公开头像响应无效', true, 502)
        }
        presentations.set(arkmeId, await this.publicAvatarPresentation(item, session.userId, userId))
      }
    }
    return presentations
  }

  async interwovenProfilesByUserIds(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<number, { displayName: string; hasAvatar: boolean }>> {
    const normalized = [...new Set(userIds.filter(userId => Number.isSafeInteger(userId) && userId > 0))]
    const profiles = new Map<number, { displayName: string; hasAvatar: boolean }>()
    for (const batch of chunksOf(normalized, 100)) {
      if (batch.length === 0) continue
      const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
        '/api/v1/auth/get-public-users-by-ids', { user_ids: batch }, session, signal,
      )
      for (const raw of listValue(data.items)) {
        const item = objectValue(raw)
        const userId = Math.trunc(numberValue(item.user_id))
        if (!batch.includes(userId)) continue
        let hasAvatar = false
        const avatarUrl = stringValue(item.head_img).trim()
        if (avatarUrl !== '') {
          try {
            trustedSignedImageUrl(this.runtime.config.environment, avatarUrl)
            hasAvatar = true
          } catch {
            // An invalid optional avatar must not hide the sender name or the moment itself.
          }
        }
        profiles.set(userId, {
          displayName: stringValue(item.nick_name).trim(),
          hasAvatar,
        })
      }
    }
    return profiles
  }

  async sealProfileImageRef(viewerUserId: number, targetUserId: number, avatarUrl?: string): Promise<string> {
    const reference: ArkmeProfileImageRefPayload = { version: 1, viewerUserId, targetUserId }
    const revision = this.avatarRevisions.get(targetUserId)
    const secret = await this.runtime.stateStore.uniqueCode()
    const imageVersion = avatarUrl === undefined ? undefined : this.profileImageVersion(avatarUrl, secret)
    const payload = encodeOpaqueJson({ ...reference, ...(revision === undefined ? {} : { revision }), ...(imageVersion === undefined ? {} : { imageVersion }) })
    const signature = createHmac('sha256', secret).update(payload).digest('base64url')
    return `arkme-profile-image-v1.${payload}.${signature}`
  }

  private profileImageVersion(url: string, secret: string): string {
    return createHmac('sha256', secret).update(imagePresentationIdentity(url)).digest('base64url')
  }

  async matchesProfileImageVersion(reference: ArkmeProfileImageRefPayload, urlOrRef: string): Promise<boolean> {
    if (!reference.imageVersion) return true
    try {
      return reference.imageVersion === this.profileImageVersion(urlOrRef, await this.runtime.stateStore.uniqueCode())
    } catch {
      return false
    }
  }

  async assertProfileImageVersion(reference: ArkmeProfileImageRefPayload, url: string): Promise<void> {
    if (reference.imageVersion && reference.imageVersion !== this.profileImageVersion(url, await this.runtime.stateStore.uniqueCode())) {
      throw new ArkmePluginError('image-ref-unavailable', '头像已变更，请刷新会话', false, 404)
    }
  }

  async openProfileImageRef(
    imageRef: string,
    expectedViewerUserId: number,
  ): Promise<ArkmeProfileImageRefPayload> {
    const parts = imageRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-profile-image-v1') {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(payload)) }
    catch (error) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false, 400, { cause: error })
    }
    const result: ArkmeProfileImageRefPayload = {
      version: 1,
      viewerUserId: numberValue(parsed.viewerUserId),
      targetUserId: numberValue(parsed.targetUserId),
      ...(typeof parsed.imageVersion === 'string' ? { imageVersion: parsed.imageVersion } : {}),
    }
    if (parsed.version !== 1 || result.viewerUserId !== expectedViewerUserId
      || !Number.isSafeInteger(result.targetUserId) || result.targetUserId <= 0) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用与当前账号不匹配', false, 403)
    }
    return result
  }

  /** Seal an immutable creation-time avatar snapshot reference scoped to the signed-in viewer.
   * Identical (viewerUserId, ownerUserId, canonicalAvatarRef) tuples always produce the exact
   * same deterministic token so disk/memory caches remain valid permanently across profile updates.
   */
  async sealHistoricalAvatarRef(
    viewerUserId: number,
    ownerUserId: number,
    rawAvatarRef: string | undefined,
  ): Promise<string | undefined> {
    if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) return undefined
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) return undefined
    const normalized = normalizeHistoricalAvatarSnapshotRef(rawAvatarRef)
    if (normalized === '' || normalized.startsWith('phone_avatar://')) return undefined
    if (normalized.startsWith('arkme-avatar-snapshot-v1.')) return normalized
    if (normalized.startsWith('http://') || normalized.startsWith('https://') || normalized.startsWith('//')) {
      try {
        trustedSignedImageUrl(this.runtime.config.environment, normalized)
      } catch {
        return undefined
      }
    }
    const secret = await this.runtime.stateStore.uniqueCode()
    const payload = encodeOpaqueJson({
      version: 1,
      viewerUserId,
      ownerUserId,
      avatarRef: normalized,
    })
    const signature = createHmac('sha256', secret).update(payload).digest('base64url')
    return `arkme-avatar-snapshot-v1.${payload}.${signature}`
  }

  async openHistoricalAvatarRef(
    imageRef: string,
    expectedViewerUserId: number,
  ): Promise<ArkmeHistoricalAvatarRefPayload> {
    const parts = imageRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-avatar-snapshot-v1') {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme历史头像引用无效', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme历史头像引用无效', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(payload)) }
    catch (error) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme历史头像引用无效', false, 400, { cause: error })
    }
    const result: ArkmeHistoricalAvatarRefPayload = {
      version: 1,
      viewerUserId: numberValue(parsed.viewerUserId),
      ownerUserId: numberValue(parsed.ownerUserId),
      avatarRef: stringValue(parsed.avatarRef).trim(),
    }
    if (
      parsed.version !== 1
      || result.viewerUserId !== expectedViewerUserId
      || !Number.isSafeInteger(result.ownerUserId)
      || result.ownerUserId <= 0
      || result.avatarRef === ''
    ) {
      throw new ArkmePluginError('image-ref-invalid', 'Arkme历史头像引用与当前账号不匹配', false, 403)
    }
    return result
  }

  private historicalAvatarCacheKey(viewerUserId: number, ownerUserId: number, avatarRef: string): string {
    return `${String(viewerUserId)}:${String(ownerUserId)}:${avatarRef.trim()}`
  }

  cachedHistoricalAvatarUrl(viewerUserId: number, ownerUserId: number, avatarRef: string): string | undefined {
    const key = this.historicalAvatarCacheKey(viewerUserId, ownerUserId, avatarRef)
    const entry = this.historicalAvatarUrlCache.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAtMillis > Date.now()) return entry.url
    this.historicalAvatarUrlCache.delete(key)
    return undefined
  }

  prefetchHistoricalAvatars(
    items: Iterable<{ ownerUserId: number; avatarRef: string }>,
    session: ArkmeSessionCredentials,
  ): void {
    const viewer = session.userId
    const pendingItems: Array<{ ownerUserId: number; avatarRef: string; key: string }> = []
    const seen = new Set<string>()
    for (const entry of items) {
      const normalized = normalizeHistoricalAvatarSnapshotRef(entry.avatarRef)
      if (!Number.isSafeInteger(entry.ownerUserId) || entry.ownerUserId <= 0 || normalized === '') continue
      if (normalized.startsWith('http://') || normalized.startsWith('https://') || normalized.startsWith('phone_avatar://')) continue
      const key = this.historicalAvatarCacheKey(viewer, entry.ownerUserId, normalized)
      if (seen.has(key) || this.historicalAvatarBatches.has(key) || this.cachedHistoricalAvatarUrl(viewer, entry.ownerUserId, normalized) !== undefined) continue
      seen.add(key)
      pendingItems.push({ ownerUserId: entry.ownerUserId, avatarRef: normalized, key })
      if (pendingItems.length >= 100) break
    }
    if (pendingItems.length === 0) return
    const budget = AbortSignal.timeout(3_000)
    const pending = new Promise<void>(resolve => {
      const done = () => { budget.removeEventListener('abort', done); resolve() }
      budget.addEventListener('abort', done, { once: true })
      void this.resolveHistoricalAvatarUrls(pendingItems, session, budget).then(done, done)
    })
    for (const item of pendingItems) this.historicalAvatarBatches.set(item.key, pending)
    void pending.then(() => {
      for (const item of pendingItems) {
        if (this.historicalAvatarBatches.get(item.key) === pending) this.historicalAvatarBatches.delete(item.key)
      }
    })
  }

  async waitForHistoricalAvatar(viewerUserId: number, ownerUserId: number, avatarRef: string, signal?: AbortSignal): Promise<void> {
    const key = this.historicalAvatarCacheKey(viewerUserId, ownerUserId, avatarRef)
    const pending = this.historicalAvatarBatches.get(key)
    if (!pending || !signal) return await pending
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const abort = () => {
        if (settled) return
        settled = true
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(() => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        resolve()
      })
    })
  }

  async resolveHistoricalAvatarUrls(
    items: readonly { ownerUserId: number; avatarRef: string }[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    forceRefresh = false,
  ): Promise<Map<string, string>> {
    const resolved = new Map<string, string>()
    const toFetch = new Map<string, { owner_user_id: number; avatar_ref: string }>()
    for (const entry of items) {
      const normalized = normalizeHistoricalAvatarSnapshotRef(entry.avatarRef)
      if (!Number.isSafeInteger(entry.ownerUserId) || entry.ownerUserId <= 0 || normalized === '') continue
      const key = this.historicalAvatarCacheKey(session.userId, entry.ownerUserId, normalized)
      if (normalized.startsWith('https://') || normalized.startsWith('http://')) {
        try {
          trustedSignedImageUrl(this.runtime.config.environment, normalized)
          resolved.set(key, normalized)
        } catch {
          // Reject untrusted external hosts to prevent SSRF / tracking pixels.
        }
        continue
      }
      if (!forceRefresh) {
        const cached = this.cachedHistoricalAvatarUrl(session.userId, entry.ownerUserId, normalized)
        if (cached !== undefined) {
          resolved.set(key, cached)
          continue
        }
      }
      if (!toFetch.has(key)) {
        toFetch.set(key, { owner_user_id: entry.ownerUserId, avatar_ref: normalized })
      }
    }
    const fetchList = [...toFetch.values()]
    for (const batch of chunksOf(fetchList, 50)) {
      signal?.throwIfAborted()
      const requestedKeys = new Set(
        batch.map(entry => this.historicalAvatarCacheKey(session.userId, entry.owner_user_id, entry.avatar_ref)),
      )
      const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
        '/api/v1/auth/resolve-avatar-refs',
        { items: batch },
        session,
        signal,
        { lane: 'interactive-read' },
      )
      for (const raw of listValue(data.items)) {
        const row = objectValue(raw)
        const ownerUserId = Math.trunc(numberValue(row.owner_user_id))
        const avatarRef = stringValue(row.avatar_ref).trim()
        const url = stringValue(row.url ?? row.avatar_url).trim()
        if (ownerUserId <= 0 || avatarRef === '' || url === '') continue
        const key = this.historicalAvatarCacheKey(session.userId, ownerUserId, avatarRef)
        if (!requestedKeys.has(key)) continue
        try {
          trustedSignedImageUrl(this.runtime.config.environment, url)
        } catch {
          continue
        }
        resolved.set(key, url)
        this.historicalAvatarUrlCache.delete(key)
        this.historicalAvatarUrlCache.set(key, {
          url,
          expiresAtMillis: Date.now() + HISTORICAL_AVATAR_URL_CACHE_TTL_MS,
        })
        while (this.historicalAvatarUrlCache.size > HISTORICAL_AVATAR_URL_CACHE_MAX_ENTRIES) {
          this.historicalAvatarUrlCache.delete(this.historicalAvatarUrlCache.keys().next().value!)
        }
      }
    }
    return resolved
  }

  async resolveHistoricalAvatarUrl(
    ownerUserId: number,
    avatarRef: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    forceRefresh = false,
  ): Promise<string | undefined> {
    const normalized = normalizeHistoricalAvatarSnapshotRef(avatarRef)
    if (normalized === '') return undefined
    if (normalized.startsWith('https://') || normalized.startsWith('http://')) {
      try {
        trustedSignedImageUrl(this.runtime.config.environment, normalized)
        return normalized
      } catch {
        return undefined
      }
    }
    if (!forceRefresh) {
      const cached = this.cachedHistoricalAvatarUrl(session.userId, ownerUserId, normalized)
      if (cached !== undefined) return cached
      await this.waitForHistoricalAvatar(session.userId, ownerUserId, normalized, signal)
      signal?.throwIfAborted()
      const afterWait = this.cachedHistoricalAvatarUrl(session.userId, ownerUserId, normalized)
      if (afterWait !== undefined) return afterWait
    }
    const key = this.historicalAvatarCacheKey(session.userId, ownerUserId, normalized)
    const map = await this.resolveHistoricalAvatarUrls([{ ownerUserId, avatarRef: normalized }], session, signal, forceRefresh)
    return map.get(key)
  }

  async remoteArkmeIdAvailability(
    name: string,
    initialSession?: ArkmeSessionCredentials,
  ): Promise<ArkmeIdAvailabilitySnapshot> {
    const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
      '/api/v1/auth/check-jotmo-id-available',
      { name, scene: 'user_update' },
      initialSession,
    )
    const available = data.available === true
    return {
      available,
      reason: available ? '' : arkmeIdAvailabilityReason(data.reason),
      arkmeId: stringValue(data.name).trim() || name,
    }
  }

  async tryRefreshProfile(): Promise<ArkmeUserProfileSnapshot | undefined> {
    try {
      return await this.refreshProfile()
    } catch {
      return undefined
    }
  }

  arkmeIdMutationResult(
    snapshot: ArkmeUserProfileSnapshot,
    previousArkmeId: string,
  ): ArkmeIdMutationResult {
    if (snapshot.profile === null) {
      throw new ArkmePluginError('profile-contract-invalid', 'Arkme 个人资料当前不可用', true, 502)
    }
    return {
      arkmeId: snapshot.profile.arkmeId,
      changed: snapshot.profile.arkmeId !== previousArkmeId,
      canUpdate: snapshot.profile.canUpdateArkmeId ?? false,
      revision: snapshot.revision,
    }
  }
}

// Dates and account age are evaluated by the account service, never by the plugin.
export function phoneBindingRequirement(value: unknown): boolean | undefined {
  const mode = value !== null && typeof value === 'object' && 'mode' in value ? value.mode : undefined
  if (mode === 'none' || mode === 'remind') return false
  if (mode === 'required') return true
  return undefined
}
