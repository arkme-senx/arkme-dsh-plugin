// PARITY_SPEC: docs/feature-parity/desktop-common-groups-perf.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { SharedReadGroup } from '../shared-read-group.js'
import { COMMON_GROUP_PAGE_SIZE, type ArkmeCommonGroupPage, type CommonGroupRow } from '../common-groups.js'
import type { ArkmeGroupAvatarPresentation } from '../types.js'
import { ArkmePluginError, objectValue, type ServiceRuntime } from './service.js'
import type { SourceService } from './source-service.js'

const PEER_USER_CACHE_MAX = 500
const HYDRATED_AVATAR_CACHE_MAX = 2_000
const HYDRATED_AVATAR_NEGATIVE_TTL_MS = 60_000
const MAX_ACTIVE_AVATAR_PEERS = 2
const MAX_PENDING_AVATARS_PER_PEER = COMMON_GROUP_PAGE_SIZE * 3

export interface CommonGroupDirectoryLookup {
  privatePeerUserId?(userId: number, chatSessionUid: string): Promise<number | undefined> | number | undefined
  groupAvatars?(userId: number, chatSessionUids: readonly string[]): Promise<ReadonlyMap<string, ArkmeGroupAvatarPresentation>> | ReadonlyMap<string, ArkmeGroupAvatarPresentation>
}

export interface CommonGroupServiceOptions {
  directory?: CommonGroupDirectoryLookup
  onAvatarsUpdated?: (userId: number, peerChatSessionUid: string) => void
}

const invalid = () => new ArkmePluginError('common-groups-response-invalid', '共同群聊响应不完整，请重试', true, 502)
export function commonGroupChanges(value: unknown, known: string[], after: string) {
  const raw = objectValue(value)
  if (!Array.isArray(raw.items) || !Array.isArray(raw.removed) || typeof raw.has_more !== 'boolean'
    || raw.items.length > COMMON_GROUP_PAGE_SIZE || raw.removed.length > COMMON_GROUP_PAGE_SIZE) throw invalid()
  const items: CommonGroupRow[] = raw.items.map(value => {
    const row = objectValue(value)
    if (typeof row.chat_session_uid !== 'string' || !row.chat_session_uid || row.chat_session_uid.length > 128
      || typeof row.title !== 'string' || row.title.length > 4096
      || !Number.isSafeInteger(row.member_count) || Number(row.member_count) < 0) throw invalid()
    return { uid: row.chat_session_uid, title: row.title, memberCount: Number(row.member_count) }
  })
  const removed = raw.removed as unknown[]
  if (removed.some(uid => typeof uid !== 'string' || !known.includes(uid))) throw invalid()
  const identities = [...items.map(row => row.uid), ...removed]
  if (new Set(identities).size !== identities.length) throw invalid()
  if (known.length) {
    if (raw.has_more || identities.length !== known.length || identities.some(uid => !known.includes(String(uid)))) throw invalid()
  } else if (removed.length || items.some((row, i) => row.uid <= (items[i-1]?.uid ?? after))) throw invalid()
  const next = raw.has_more ? raw.next_after : ''
  if (typeof next !== 'string' || (raw.has_more && (!items.length || next !== items.at(-1)?.uid || next <= after))) throw invalid()
  return { items, removed: removed as string[], next, hasMore: raw.has_more }
}

interface AvatarHydrationJob {
  controller: AbortController
  pending: Map<string, CommonGroupRow>
}

interface HydratedAvatarCacheEntry {
  avatar: ArkmeGroupAvatarPresentation | null
  expiresAtMillis?: number
}

/** One business owner; SQLite details live behind CommonGroupStore. */
export class CommonGroupService {
  private readonly reads = new SharedReadGroup<void>()
  private readonly peerUserIds = new Map<string, number>()
  private readonly hydratedAvatars = new Map<string, HydratedAvatarCacheEntry>()
  private readonly avatarHydrations = new Map<string, AvatarHydrationJob>()
  private epoch = 0

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly options: CommonGroupServiceOptions = {},
  ) {}

  cancelAvatarHydrations(): void {
    for (const job of this.avatarHydrations.values()) {
      job.pending.clear()
      job.controller.abort()
    }
    this.avatarHydrations.clear()
  }

  dispose(): void {
    this.epoch += 1
    this.reads.clear()
    this.peerUserIds.clear()
    this.hydratedAvatars.clear()
    this.cancelAvatarHydrations()
  }

  private scopeFor(userId: number): string {
    return JSON.stringify([this.runtime.config.environment, this.runtime.config.chatBaseUrl, userId])
  }

  private rememberPeerUserId(key: string, targetUserId: number): void {
    this.peerUserIds.delete(key)
    if (this.peerUserIds.size >= PEER_USER_CACHE_MAX) {
      const oldest = this.peerUserIds.keys().next().value as string | undefined
      if (oldest !== undefined) this.peerUserIds.delete(oldest)
    }
    this.peerUserIds.set(key, targetUserId)
  }

  private rememberHydratedAvatar(key: string, avatar: ArkmeGroupAvatarPresentation | null): void {
    this.hydratedAvatars.delete(key)
    if (this.hydratedAvatars.size >= HYDRATED_AVATAR_CACHE_MAX) {
      const oldest = this.hydratedAvatars.keys().next().value as string | undefined
      if (oldest !== undefined) this.hydratedAvatars.delete(oldest)
    }
    this.hydratedAvatars.set(key, avatar === null
      ? { avatar: null, expiresAtMillis: Date.now() + HYDRATED_AVATAR_NEGATIVE_TTL_MS }
      : { avatar })
  }

  private getHydratedAvatarEntry(key: string): HydratedAvatarCacheEntry | undefined {
    const entry = this.hydratedAvatars.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAtMillis !== undefined && entry.expiresAtMillis <= Date.now()) {
      this.hydratedAvatars.delete(key)
      return undefined
    }
    return entry
  }

  private async resolveTargetUserId(
    scope: string,
    userId: number,
    peer: string,
    session: Awaited<ReturnType<ServiceRuntime['requireSession']>>,
    signal: AbortSignal,
  ): Promise<number> {
    const peerKey = JSON.stringify([scope, peer])
    const cached = this.peerUserIds.get(peerKey)
    if (cached !== undefined && cached !== userId) return cached
    const fromDirectory = await this.options.directory?.privatePeerUserId?.(userId, peer)
    if (fromDirectory !== undefined && Number.isSafeInteger(fromDirectory) && fromDirectory > 0 && fromDirectory !== userId) {
      this.rememberPeerUserId(peerKey, fromDirectory)
      return fromDirectory
    }
    const bundle = await this.runtime.authenticatedChatPost<Record<string, unknown>>('/api/v1/chats/detail',
      { chat_session_uid: peer }, session, signal, { lane: 'interactive-read' })
    const target = objectValue(bundle.private_counterpart).user_id
    if (!Number.isSafeInteger(target) || Number(target) <= 0 || target === userId) {
      throw new ArkmePluginError('common-groups-peer-invalid', '仅支持有效的真人私聊', false, 403)
    }
    this.rememberPeerUserId(peerKey, Number(target))
    return Number(target)
  }

  private scheduleAvatarHydration(
    scope: string,
    userId: number,
    peer: string,
    rows: readonly CommonGroupRow[],
  ): void {
    if (!rows.length || typeof this.source.hydrateDirectoryPage !== 'function') return
    const store = this.runtime.stateStore.commonGroups
    if (!store?.updateAvatars) return
    const peerKey = JSON.stringify([scope, peer])
    const existing = this.avatarHydrations.get(peerKey)
    if (existing !== undefined) {
      for (const row of rows) {
        if (existing.pending.size >= MAX_PENDING_AVATARS_PER_PEER && !existing.pending.has(row.uid)) break
        existing.pending.set(row.uid, row)
      }
      return
    }
    while (this.avatarHydrations.size >= MAX_ACTIVE_AVATAR_PEERS) {
      const oldestKey = this.avatarHydrations.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const evicted = this.avatarHydrations.get(oldestKey)
      this.avatarHydrations.delete(oldestKey)
      evicted?.pending.clear()
      evicted?.controller.abort()
    }
    const controller = new AbortController()
    const pending = new Map<string, CommonGroupRow>()
    for (const row of rows.slice(0, MAX_PENDING_AVATARS_PER_PEER)) pending.set(row.uid, row)
    const job: AvatarHydrationJob = { controller, pending }
    this.avatarHydrations.set(peerKey, job)
    const generation = this.epoch

    void (async () => {
      try {
        while (job.pending.size > 0) {
          if (this.epoch !== generation || controller.signal.aborted) return
          const batch = [...job.pending.values()].slice(0, COMMON_GROUP_PAGE_SIZE)
          for (const row of batch) job.pending.delete(row.uid)
          const sourceItems = await Promise.all(batch.map(async row => ({
            ...await this.source.sourceItem({ version: 1, userId, kind: 'group_chat', ownerRef: row.uid, displayName: row.title || '群聊' }),
            ...(row.groupAvatar ? { groupAvatar: row.groupAvatar } : {}),
          })))
          if (this.epoch !== generation || controller.signal.aborted) return
          const presentations = await this.source.hydrateDirectoryPage(sourceItems, controller.signal)
          if (this.epoch !== generation || controller.signal.aborted) return
          const active = await this.runtime.requireSession().catch(() => undefined)
          if (this.epoch !== generation || controller.signal.aborted || active?.userId !== userId) return
          const updates: Array<{ uid: string; groupAvatar: ArkmeGroupAvatarPresentation }> = []
          const resolvedAvatars: Array<{ key: string; avatar: ArkmeGroupAvatarPresentation | null }> = []
          for (let index = 0; index < batch.length; index++) {
            const row = batch[index]!
            const avatar = presentations[index]?.groupAvatar
            const validAvatar = avatar !== undefined && Array.isArray(avatar.slots) ? avatar : undefined
            resolvedAvatars.push({ key: `${scope}\0${row.uid}`, avatar: validAvatar ?? null })
            if (validAvatar !== undefined) updates.push({ uid: row.uid, groupAvatar: validAvatar })
          }
          const changed = updates.length > 0 ? (store.updateAvatars?.(scope, peer, updates) ?? 0) : 0
          // Mark hydrated only after persistence succeeds so storage errors remain retryable.
          for (const entry of resolvedAvatars) this.rememberHydratedAvatar(entry.key, entry.avatar)
          if (changed > 0 && this.epoch === generation && !controller.signal.aborted) {
            this.options.onAvatarsUpdated?.(userId, peer)
          }
        }
      } catch (error) {
        if (this.epoch === generation && !controller.signal.aborted) {
          console.warn('dsh-arkme: Background common-group avatar hydration failed:', error instanceof Error ? error.message : String(error))
        }
      } finally {
        if (this.avatarHydrations.get(peerKey) === job) this.avatarHydrations.delete(peerKey)
      }
    })()
  }

  removeGroup(userId: number, groupUid: string): number {
    const store = this.runtime.stateStore.commonGroups
    if (!store?.removeGroup || !Number.isSafeInteger(userId) || userId <= 0 || !groupUid.trim()) return 0
    try {
      return store.removeGroup(this.scopeFor(userId), groupUid.trim())
    } catch {
      return 0
    }
  }

  private async context(sourceRef: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat') throw new ArkmePluginError('common-groups-source-invalid', '仅支持真人私聊', false, 400)
    const store = this.runtime.stateStore.commonGroups
    if (!store) throw new ArkmePluginError('common-groups-unavailable', '当前运行环境不支持共同群聊本地存储', false, 503)
    const scope = this.scopeFor(session.userId)
    signal?.throwIfAborted()
    return { session, source, store, scope, peer: source.ownerRef }
  }

  async list(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeCommonGroupPage> {
    const { session, store, scope, peer } = await this.context(sourceRef, options.signal)
    let after = ''
    if (options.cursor) {
      const cursor = await this.source.openSourceRef(options.cursor, session.userId)
      if (cursor.kind !== 'group_chat') throw new ArkmePluginError('common-groups-cursor-invalid', '分页引用无效', false, 400)
      after = cursor.ownerRef
    }
    const page = store.read(scope, peer, after)
    const missingAvatarUids = page.items.filter(row => !row.groupAvatar).map(row => row.uid)
    const dirAvatars = missingAvatarUids.length > 0
      ? await this.options.directory?.groupAvatars?.(session.userId, missingAvatarUids)
      : undefined
    const items = await Promise.all(page.items.map(async row => {
      const groupAvatar = row.groupAvatar ?? dirAvatars?.get(row.uid) ?? this.getHydratedAvatarEntry(`${scope}\0${row.uid}`)?.avatar ?? undefined
      return {
        source: { ...await this.source.sourceItem({ version: 1, userId: session.userId, kind: 'group_chat', ownerRef: row.uid, displayName: row.title || '群聊' }),
          ...(groupAvatar ? { groupAvatar } : {}) },
        memberCount: row.memberCount,
      }
    }))
    options.signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('common-groups-account-changed', '账号已切换', false, 409)
    return { items, totalCached: page.total, hasMore: page.hasMore,
      ...(page.hasMore ? { nextCursor: items.at(-1)!.source.sourceRef } : {}),
      syncedAtMillis: page.checkpoint.syncedAtMillis, revision: page.checkpoint.revision, syncHasMore: page.checkpoint.phase !== 'complete' }
  }

  /** One bounded reconciliation batch. Completion starts a fresh round on the next
   * explicit sync. Group avatars reuse live directory/SQLite caches immediately and
   * hydrate missing/unverified avatars off the critical path. */
  async sync(sourceRef: string, signal?: AbortSignal): Promise<ArkmeCommonGroupPage> {
    const { session, source, store, scope, peer } = await this.context(sourceRef, signal)
    await this.reads.run(JSON.stringify([scope, peer]), async (workSignal, isCurrent) => {
      const checkpoint = store.read(scope, peer).checkpoint
      const phase = checkpoint.phase === 'complete' ? 'check' : checkpoint.phase
      const after = checkpoint.phase === 'complete' ? '' : checkpoint.after
      const local = phase === 'check' ? store.read(scope, peer, after) : undefined
      const known = local?.items.map(row => row.uid) ?? []
      const target = await this.resolveTargetUserId(scope, session.userId, source.ownerRef, session, workSignal)
      const discoveryAfter = phase === 'discover' ? after : ''
      const value = await this.runtime.authenticatedChatPost('/api/v1/chats/common-group/query', {
        target_user_id: target, ...(known.length ? { known_group_uids: known } : { after: discoveryAfter }),
      }, session, workSignal, { lane: 'interactive-read', bypassCache: true })
      const changes = commonGroupChanges(value, known, discoveryAfter)
      const uids = changes.items.map(row => row.uid)
      const cached = new Map(store.get(scope, peer, uids).map(row => [row.uid, row]))
      const dirAvatars = uids.length > 0
        ? await this.options.directory?.groupAvatars?.(session.userId, uids)
        : undefined
      const items = changes.items.map(row => {
        const groupAvatar = dirAvatars?.get(row.uid)
          ?? this.getHydratedAvatarEntry(`${scope}\0${row.uid}`)?.avatar
          ?? cached.get(row.uid)?.groupAvatar
        return { ...row, ...(groupAvatar ? { groupAvatar } : {}) }
      })
      workSignal.throwIfAborted()
      if (!isCurrent()) return
      const active = await this.runtime.requireSession()
      if (active.userId !== session.userId) throw new ArkmePluginError('common-groups-account-changed', '账号已切换', false, 409)
      workSignal.throwIfAborted()
      if (!isCurrent()) return
      const applied = store.apply(scope, peer, checkpoint, { items, removed: changes.removed,
        phase: known.length ? (local!.hasMore ? 'check' : 'discover') : (changes.hasMore ? 'discover' : 'complete'),
        after: known.length ? (local!.hasMore ? known.at(-1)! : '') : changes.next })
      if (applied && !workSignal.aborted) {
        const avatarsToHydrate = items.filter(row => !dirAvatars?.has(row.uid) && this.getHydratedAvatarEntry(`${scope}\0${row.uid}`) === undefined)
        if (avatarsToHydrate.length > 0) this.scheduleAvatarHydration(scope, session.userId, peer, avatarsToHydrate)
      }
    }, signal)
    return await this.list(sourceRef, { ...(signal ? { signal } : {}) })
  }
}
