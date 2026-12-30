import type {
  ArkmeGroupAvatarPresentation,
  ArkmeGroupAvatarSlot,
  ArkmeSourceDirectory,
  ArkmeSourceItem,
  ArkmeSourceKind,
  ArkmeEnvironment,
} from '../types.js'
import { arkmeSourceIdentityKey } from './source-identity.js'
import { homeTourDiagnostic } from './home-tour-diagnostics.js'
import { arkmeTopicDisplayName, isArkmeDSHInputTopic } from '../topic-policy.js'
import { stripPrivacyLockedChatPreview } from '../chat-policy-projection.js'
import { stripUnverifiedClearedChatPreview } from '../chat-activity-preview.js'
import { resetTeamWorkspaceCache } from './team-workspace-cache.js'
import { resetTeamTimelineCache } from './team-timeline-cache.js'

const POINTER_KEY = 'dsh-arkme:navigation:v1:last-user'
const CACHE_KEY_PREFIX = 'dsh-arkme:navigation:v1:user:'
const PROVIDER_INSTANCE_KEY = 'dsh-arkme:navigation:v1:provider-instance'
const MAX_CACHED_SOURCES = 2_000

export interface ArkmeNavigationCache {
  version: 1
  userId: number
  directory: ArkmeSourceDirectory
  selectedSourceRef?: string
  sources: Partial<Record<ArkmeSourceDirectory, ArkmeSourceItem[]>>
  updatedAtMillis: number
  selfTopics?: { environment: ArkmeEnvironment; complete: boolean; refreshedAtMillis: number; privacyEpoch?: string }
}

function stripPersonalNavigationPreview(item: ArkmeSourceItem): ArkmeSourceItem {
  if ((item.kind !== 'send_to_self' && item.kind !== 'default_category' && item.kind !== 'topic')
    || item.latestPreview === undefined) return item
  const copy: ArkmeSourceItem = { ...item }
  delete copy.latestPreview
  return copy
}

function storageOrUndefined(storage?: Storage): Storage | undefined {
  if (storage !== undefined) return storage
  try { return typeof window === 'undefined' ? undefined : window.localStorage }
  catch { return undefined }
}

function isDirectory(value: unknown): value is ArkmeSourceDirectory {
  return value === 'root' || value === 'send_to_self'
}

function isKind(value: unknown): value is ArkmeSourceKind {
  return value === 'send_to_self' || value === 'default_category' || value === 'topic'
    || value === 'private_chat' || value === 'group_chat'
}

function groupAvatarSlot(value: unknown): ArkmeGroupAvatarSlot | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const slot = value as Record<string, unknown>
  if (typeof slot.avatarRef === 'string' && slot.avatarRef !== '') return { avatarRef: slot.avatarRef }
  const fallback = slot.fallback
  if (fallback === null || typeof fallback !== 'object' || Array.isArray(fallback)) return undefined
  const item = fallback as Record<string, unknown>
  if (item.kind === 'default') return { fallback: { kind: 'default' } }
  if (item.kind !== 'phone_default' || typeof item.colorIndex !== 'number' || !Number.isFinite(item.colorIndex)
    || typeof item.label !== 'string') return undefined
  return {
    fallback: {
      kind: 'phone_default',
      colorIndex: Math.abs(Math.trunc(item.colorIndex)) % 12,
      label: [...item.label].slice(0, 4).join('') || '--',
    },
  }
}

function groupAvatarPresentation(value: unknown): ArkmeGroupAvatarPresentation | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (typeof item.memberCount !== 'number' || !Number.isFinite(item.memberCount)
    || typeof item.strategy !== 'string'
    || typeof item.computedAtMillis !== 'number' || !Number.isFinite(item.computedAtMillis)
    || !Array.isArray(item.slots)) return undefined
  const slots = item.slots.slice(0, 5).map(value => groupAvatarSlot(value) ?? { fallback: { kind: 'default' as const } })
  return {
    memberCount: Math.max(0, Math.trunc(item.memberCount)),
    strategy: item.strategy,
    computedAtMillis: Math.max(0, Math.trunc(item.computedAtMillis)),
    slots,
  }
}

function sourceItem(value: unknown): ArkmeSourceItem | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (typeof item.sourceRef !== 'string' || item.sourceRef === '' || !isKind(item.kind)
    || typeof item.displayName !== 'string' || item.displayName === ''
    || typeof item.activeAtMillis !== 'number' || !Number.isFinite(item.activeAtMillis)
    || typeof item.unreadCount !== 'number' || !Number.isFinite(item.unreadCount)) return undefined
  const groupAvatar = groupAvatarPresentation(item.groupAvatar)
  const topicKind = item.kind === 'topic' && typeof item.topicKind === 'number'
    && Number.isSafeInteger(item.topicKind) ? item.topicKind : undefined
  const projected: ArkmeSourceItem = {
    sourceRef: item.sourceRef,
    ...(typeof item.sourceKey === 'string' && item.sourceKey.trim() !== ''
      ? { sourceKey: item.sourceKey.trim() }
      : {}),
    ...(typeof item.parentSourceRef === 'string' && item.parentSourceRef !== ''
      ? { parentSourceRef: item.parentSourceRef }
      : {}),
    ...(typeof item.topicHierarchyKey === 'string' && item.topicHierarchyKey !== ''
      ? { topicHierarchyKey: item.topicHierarchyKey }
      : {}),
    ...(typeof item.parentTopicHierarchyKey === 'string' && item.parentTopicHierarchyKey !== ''
      ? { parentTopicHierarchyKey: item.parentTopicHierarchyKey }
      : {}),
    ...(typeof item.siblingOrder === 'number' && Number.isSafeInteger(item.siblingOrder) && item.siblingOrder > 0
      ? { siblingOrder: item.siblingOrder }
      : {}),
    kind: item.kind,
    ...(topicKind === undefined ? {} : { topicKind }),
    displayName: arkmeTopicDisplayName(item.displayName, topicKind),
    ...(typeof item.avatarRef === 'string' && item.avatarRef !== '' ? { avatarRef: item.avatarRef } : {}),
    ...(Array.isArray(item.avatarRefs)
      ? { avatarRefs: item.avatarRefs.filter(value => typeof value === 'string' && value !== '').slice(0, 5) as string[] }
      : {}),
    ...(groupAvatar === undefined ? {} : { groupAvatar }),
    ...(typeof item.latestPreview === 'string' ? { latestPreview: item.latestPreview } : {}),
    ...(item.latestPreviewState === 'has_preview' || item.latestPreviewState === 'confirmed_empty' || item.latestPreviewState === 'scan_exhausted'
      ? { latestPreviewState: item.latestPreviewState } : {}),
    ...(item.previewClearedUnverified === true ? { previewClearedUnverified: true as const } : {}),
    ...(typeof item.authoritativePreviewRevision === 'number' && Number.isSafeInteger(item.authoritativePreviewRevision) && item.authoritativePreviewRevision > 0
      ? { authoritativePreviewRevision: item.authoritativePreviewRevision } : {}),
    ...(typeof item.latestActivityAtMillis === 'number' && Number.isSafeInteger(item.latestActivityAtMillis) && item.latestActivityAtMillis > 0
      && (item.latestActivityKind === 'member_joined' || item.latestActivityKind === 'record'
        || item.latestActivityKind === 'message_recalled' || item.latestActivityKind === 'recall_policy')
      ? { latestActivityAtMillis: item.latestActivityAtMillis, latestActivityKind: item.latestActivityKind } : {}),
    ...(typeof item.latestPreviewUpdatedAtMillis === 'number' && Number.isSafeInteger(item.latestPreviewUpdatedAtMillis) && item.latestPreviewUpdatedAtMillis > 0
      ? { latestPreviewUpdatedAtMillis: item.latestPreviewUpdatedAtMillis } : {}),
    ...(typeof item.worldSubscriptionAlertAtMillis === 'number' && Number.isSafeInteger(item.worldSubscriptionAlertAtMillis) && item.worldSubscriptionAlertAtMillis > 0
      ? {
          worldSubscriptionAlertAtMillis: item.worldSubscriptionAlertAtMillis,
          ...(typeof item.worldSubscriptionAlertUnreadCount === 'number' && Number.isFinite(item.worldSubscriptionAlertUnreadCount)
            ? { worldSubscriptionAlertUnreadCount: Math.max(0, Math.trunc(item.worldSubscriptionAlertUnreadCount)) }
            : {}),
        }
      : {}),
    activeAtMillis: item.activeAtMillis,
    unreadCount: Math.max(0, Math.trunc(item.unreadCount)),
    ...(typeof item.badgeUnreadCount === 'number' && Number.isFinite(item.badgeUnreadCount)
      ? { badgeUnreadCount: Math.max(0, Math.trunc(item.badgeUnreadCount)) }
      : {}),
    ...(typeof item.notificationAllowed === 'boolean' ? { notificationAllowed: item.notificationAllowed } : {}),
    ...(item.hasUnreadMention === true && (item.unreadMentionKind === 'all' || item.unreadMentionKind === 'direct')
      ? { unreadMentionKind: item.unreadMentionKind } : {}),
    ...(typeof item.hasUnreadMention === 'boolean' ? { hasUnreadMention: item.hasUnreadMention } : {}),
    ...(typeof item.isMuted === 'boolean' ? { isMuted: item.isMuted } : {}),
    ...(typeof item.isPinned === 'boolean' ? { isPinned: item.isPinned } : {}),
    ...(typeof item.privacyLocked === 'boolean' ? { privacyLocked: item.privacyLocked } : {}),
    ...(typeof item.chatPolicyUpdatedAtMillis === 'number' && Number.isSafeInteger(item.chatPolicyUpdatedAtMillis) && item.chatPolicyUpdatedAtMillis > 0
      ? { chatPolicyUpdatedAtMillis: item.chatPolicyUpdatedAtMillis }
      : {}),
    ...(typeof item.chatNotificationPolicyUpdatedAtMillis === 'number' && Number.isSafeInteger(item.chatNotificationPolicyUpdatedAtMillis) && item.chatNotificationPolicyUpdatedAtMillis > 0
      ? { chatNotificationPolicyUpdatedAtMillis: item.chatNotificationPolicyUpdatedAtMillis }
      : {}),
    ...(typeof item.latestSequence === 'number' && Number.isSafeInteger(item.latestSequence) && item.latestSequence > 0
      ? { latestSequence: item.latestSequence }
      : {}),
    ...(typeof item.recordCount === 'number' && Number.isFinite(item.recordCount)
      ? { recordCount: Math.max(0, Math.trunc(item.recordCount)) }
      : {}),
    ...(item.hasPendingChildren === true ? { hasPendingChildren: true } : {}),
  }
  if (projected.privacyLocked === true) return stripPrivacyLockedChatPreview(projected)
  return projected.previewClearedUnverified === true ? stripUnverifiedClearedChatPreview(projected) : projected
}

function parseCacheWithSanitizeFlag(
  raw: string | null,
  expectedUserId?: number,
): { cache: ArkmeNavigationCache; scrubbedLegacy: boolean } | undefined {
  if (raw === null || raw.length > 2_000_000) return undefined
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const userId = value.userId
    if (value.version !== 1 || typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0
      || (expectedUserId !== undefined && userId !== expectedUserId) || !isDirectory(value.directory)) return undefined
    const rawSources = value.sources !== null && typeof value.sources === 'object' && !Array.isArray(value.sources)
      ? value.sources as Record<string, unknown>
      : {}
    const sources: ArkmeNavigationCache['sources'] = {}
    const removedRefs = new Set<string>()
    let scrubbedLegacy = false
    for (const directory of ['root', 'send_to_self'] as const) {
      const rawList = rawSources[directory]
      if (!Array.isArray(rawList)) continue
      for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue
        const rawItem = entry as { kind?: unknown; latestPreview?: unknown; privacyLocked?: unknown }
        const isPersonal = rawItem.kind === 'send_to_self' || rawItem.kind === 'default_category' || rawItem.kind === 'topic'
        if ((isPersonal || rawItem.privacyLocked === true) && typeof rawItem.latestPreview === 'string') {
          scrubbedLegacy = true
          break
        }
      }
      sources[directory] = rawList
        .map(sourceItem).filter((item): item is ArkmeSourceItem => {
          if (!item) return false
          if (directory === 'send_to_self' && isArkmeDSHInputTopic(item)) { removedRefs.add(item.sourceRef); return false }
          return true
        })
        .map(stripPersonalNavigationPreview)
        .slice(0, MAX_CACHED_SOURCES)
    }
    const metadata = value.selfTopics as Record<string, unknown> | undefined
    const privacyEpoch = typeof metadata?.privacyEpoch === 'string' && metadata.privacyEpoch.trim() !== ''
      ? metadata.privacyEpoch.trim()
      : undefined
    const selfTopics: ArkmeNavigationCache['selfTopics'] = metadata && (metadata.environment === 'prod' || metadata.environment === 'test')
      && typeof metadata.complete === 'boolean' && typeof metadata.refreshedAtMillis === 'number' && Number.isFinite(metadata.refreshedAtMillis)
      ? { environment: metadata.environment, complete: metadata.complete && (rawSources.send_to_self as unknown[] | undefined)?.length === sources.send_to_self?.length,
        refreshedAtMillis: metadata.refreshedAtMillis, ...(privacyEpoch === undefined ? {} : { privacyEpoch }) } : undefined
    return {
      scrubbedLegacy,
      cache: {
        version: 1,
        userId,
        directory: value.directory,
        ...(typeof value.selectedSourceRef === 'string' && value.selectedSourceRef !== '' && !removedRefs.has(value.selectedSourceRef)
          ? { selectedSourceRef: value.selectedSourceRef }
          : {}),
        sources,
        ...(selfTopics === undefined ? {} : { selfTopics }),
        updatedAtMillis: typeof value.updatedAtMillis === 'number' && Number.isFinite(value.updatedAtMillis)
          ? value.updatedAtMillis
          : 0,
      },
    }
  } catch { return undefined }
}

export function readNavigationCache(userId: number, storage?: Storage): ArkmeNavigationCache | undefined {
  const target = storageOrUndefined(storage)
  if (target === undefined || !Number.isSafeInteger(userId) || userId <= 0) return undefined
  const key = `${CACHE_KEY_PREFIX}${String(userId)}`
  try {
    const raw = target.getItem(key)
    if (raw === null) return undefined
    const parsed = parseCacheWithSanitizeFlag(raw, userId)
    if (parsed === undefined) {
      // Scrub oversized (>2MB) or unrecoverable legacy cache under this known account so old plaintext cannot linger on disk.
      try { target.removeItem(key) } catch { /* Optional storage cleanup. */ }
      return undefined
    }
    // Scrub legacy plaintext personal/locked previews in-place on disk as soon as they are read.
    if (parsed.scrubbedLegacy) {
      try { target.setItem(key, JSON.stringify(parsed.cache)) } catch { /* Optional storage migration. */ }
    }
    return parsed.cache
  }
  catch { return undefined }
}

export function readLastNavigationCache(storage?: Storage): ArkmeNavigationCache | undefined {
  const target = storageOrUndefined(storage)
  if (target === undefined) return undefined
  try {
    const userId = Number(target.getItem(POINTER_KEY))
    return readNavigationCache(userId, target)
  } catch { return undefined }
}

export function writeNavigationCache(cache: ArkmeNavigationCache, storage?: Storage): void {
  const target = storageOrUndefined(storage)
  if (target === undefined) return
  const needsRootSanitize = cache.sources.root?.some(item => item.privacyLocked === true
    || ((item.kind === 'send_to_self' || item.kind === 'default_category' || item.kind === 'topic') && item.latestPreview !== undefined)) === true
  const needsSelfSanitize = cache.sources.send_to_self?.some(item => item.latestPreview !== undefined) === true
  const sanitized = needsRootSanitize || needsSelfSanitize
    ? {
        ...cache,
        sources: {
          ...cache.sources,
          ...(needsRootSanitize && cache.sources.root !== undefined
            ? { root: cache.sources.root.map(item => stripPersonalNavigationPreview(item.privacyLocked === true ? stripPrivacyLockedChatPreview(item) : item)) }
            : {}),
          ...(needsSelfSanitize && cache.sources.send_to_self !== undefined
            ? { send_to_self: cache.sources.send_to_self.map(stripPersonalNavigationPreview) }
            : {}),
        },
      }
    : cache
  try {
    target.setItem(`${CACHE_KEY_PREFIX}${String(sanitized.userId)}`, JSON.stringify(sanitized))
    target.setItem(POINTER_KEY, String(sanitized.userId))
  } catch { /* Browser storage is an optional acceleration layer. */ }
}

/** Wipe persisted personal topic caches across all accounts when privacy resets without a specific userId. */
export function clearAllNavigationSelfTopicCaches(storage?: Storage): void {
  const target = storageOrUndefined(storage)
  if (target === undefined) return
  try {
    const keys: string[] = []
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index)
      if (key?.startsWith(CACHE_KEY_PREFIX) === true) keys.push(key)
    }
    for (const key of keys) {
      const raw = target.getItem(key)
      if (raw === null) continue
      const result = parseCacheWithSanitizeFlag(raw)
      if (result === undefined) {
        target.removeItem(key)
        continue
      }
      const parsed = result.cache
      if (parsed.sources.send_to_self === undefined && parsed.selfTopics === undefined) {
        if (result.scrubbedLegacy) target.setItem(key, JSON.stringify(parsed))
        continue
      }
      const nextSources = { ...parsed.sources }
      delete nextSources.send_to_self
      const nextCache: ArkmeNavigationCache = { ...parsed, sources: nextSources, updatedAtMillis: Date.now() }
      delete nextCache.selfTopics
      target.setItem(key, JSON.stringify(nextCache))
    }
  } catch { /* Ignore unavailable browser storage. */ }
}

export function clearLastNavigationCache(storage?: Storage): void {
  const target = storageOrUndefined(storage)
  resetTeamWorkspaceCache({ clearPersisted: true, storage: target })
  resetTeamTimelineCache()
  if (target === undefined) return
  try { target.removeItem(POINTER_KEY) }
  catch { /* Ignore unavailable browser storage. */ }
}

/** Clear only the target account's persisted selectedSourceRef and last-user pointer, keeping directory and team caches intact. */
export function clearNavigationSelectedSource(options?: { userId?: number; storage?: Storage }): void {
  const target = storageOrUndefined(options?.storage)
  if (target === undefined) return
  try {
    const pointerRaw = target.getItem(POINTER_KEY)
    const pointerUserId = pointerRaw === null ? undefined : Number(pointerRaw)
    const requestedUserId = options?.userId
    const targetUserId = typeof requestedUserId === 'number' && Number.isSafeInteger(requestedUserId) && requestedUserId > 0
      ? requestedUserId
      : (typeof pointerUserId === 'number' && Number.isSafeInteger(pointerUserId) && pointerUserId > 0
          ? pointerUserId
          : undefined)
    if (targetUserId === undefined) return
    if (pointerRaw === String(targetUserId)) {
      target.removeItem(POINTER_KEY)
    }
    const key = `${CACHE_KEY_PREFIX}${String(targetUserId)}`
    const raw = target.getItem(key)
    if (raw === null) return
    const parsed = parseCacheWithSanitizeFlag(raw, targetUserId)
    if (parsed === undefined) {
      target.removeItem(key)
      return
    }
    if (parsed.cache.selectedSourceRef === undefined) return
    const nextCache: ArkmeNavigationCache = { ...parsed.cache }
    delete nextCache.selectedSourceRef
    target.setItem(key, JSON.stringify(nextCache))
  } catch { /* Ignore unavailable browser storage. */ }
}

/** Signed source/image references are valid only inside the Provider instance that issued them. */
export function reconcileNavigationProviderInstance(instanceId: string, storage?: Storage): boolean {
  const normalized = instanceId.trim()
  const target = storageOrUndefined(storage)
  if (normalized === '' || target === undefined) return false
  try {
    const previousInstance = target.getItem(PROVIDER_INSTANCE_KEY)
    homeTourDiagnostic('provider-cache-check', {
      hadStoredInstance: previousInstance !== null,
      matches: previousInstance === normalized,
    })
    if (previousInstance === normalized) return false
    const staleKeys: string[] = []
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index)
      if (key === POINTER_KEY || key?.startsWith(CACHE_KEY_PREFIX) === true) staleKeys.push(key)
    }
    for (const key of staleKeys) target.removeItem(key)
    resetTeamWorkspaceCache({ clearPersisted: true, storage: target })
    resetTeamTimelineCache()
    target.setItem(PROVIDER_INSTANCE_KEY, normalized)
    return true
  } catch {
    return false
  }
}

/** Remove the success marker after current-instance projections failed to load so reconnect can retry. */
export function forgetNavigationProviderInstance(storage?: Storage): void {
  const target = storageOrUndefined(storage)
  if (target === undefined) return
  try { target.removeItem(PROVIDER_INSTANCE_KEY) }
  catch { /* Browser storage is an optional acceleration layer. */ }
}

export function cachedSelectedSource(cache: ArkmeNavigationCache): ArkmeSourceItem | undefined {
  if (cache.selectedSourceRef === undefined) return undefined
  for (const directory of ['root', 'send_to_self'] as const) {
    const source = cache.sources[directory]?.find(item => item.sourceRef === cache.selectedSourceRef)
    if (source !== undefined) return source
  }
  return undefined
}

/** Rebind a cached selection to a source reference issued by the current Provider instance. */
export function reconcileSelectedSource(
  selected: ArkmeSourceItem | undefined,
  loaded: ArkmeSourceItem[],
): ArkmeSourceItem | undefined {
  if (selected === undefined) return undefined
  const selectedIdentity = arkmeSourceIdentityKey(selected)
  const exact = loaded.find(item => arkmeSourceIdentityKey(item) === selectedIdentity)
  if (exact !== undefined) return exact
  if (selected.kind !== 'send_to_self' && selected.kind !== 'default_category') return undefined
  const equivalent = loaded.filter(item => item.kind === selected.kind && item.displayName === selected.displayName)
  return equivalent.length === 1 ? equivalent[0] : undefined
}
