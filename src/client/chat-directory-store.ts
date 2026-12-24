import type { ChatSyncProjection } from '../chat-message-sync.js'
import { retainNewerArkmeChatActivity, stripUnverifiedClearedChatPreview } from '../chat-activity-preview.js'
import { mergeBotDirectorySnapshots } from '../bot-chat-directory-projection.js'
import { projectArkmeConversationAttention } from '../conversation-attention.js'
import type { ArkmeChatPinProjection, ArkmeSourceItem, ArkmeSourceList, ArkmeSourceReadResult } from '../types.js'
import { homeTourDiagnostic } from './home-tour-diagnostics.js'
import { reconcileArkmeProviderInstance } from './provider-instance-runtime.js'
import { retainNewerArkmeChatPolicy, stripPrivacyLockedChatPreview } from '../chat-policy-projection.js'
import {
  isArkmePresenceDotVisible,
  isArkmePresenceEntryFresh,
  mergeArkmeSourcePresence,
  sameArkmeCounterpartPresence,
} from '../presence.js'
import { arkmeBadgeUnreadCount, projectArkmeChatAttentionFromMuted } from '../chat-attention.js'
import { ArkmeClientError, callArkme } from './api.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { arkmeChatSourceIdentityKey, arkmeSourceIdentityKey } from './source-identity.js'
import { arkmeUi } from './ui-controller.js'

const DEFAULT_ROOT_CACHE_MAX_AGE_MS = 30_000
const ROOT_DIRECTORY_PAGE_LIMIT = 20
const MAX_ROOT_PAGES = 10
// Current rows have stable keys; retain a bounded recent alias window for in-flight/legacy ACK handles.
const MAX_SOURCE_REF_ALIASES = 40_000
// The first retry follows the Host directory read's two-second failure cooldown.
const ROOT_READ_RETRY_DELAYS_MS = [2_000, 4_000] as const

export type ArkmeClientAccountScope = number | string | undefined

function clientAccountScopeKey(scope: ArkmeClientAccountScope): string | undefined {
  if (typeof scope === 'number') return Number.isSafeInteger(scope) && scope > 0 ? String(scope) : undefined
  const normalized = scope?.trim()
  return normalized === undefined || normalized === '' || normalized.length > 256 ? undefined : normalized
}

interface ArkmeChatDirectoryStoreOptions {
  prepareLoad?: () => Promise<void>
  loadPage?: (cursor?: string, force?: boolean) => Promise<ArkmeSourceList>
  maxAgeMs?: number
  now?: () => number
}

export interface ArkmeChatDirectorySnapshot {
  projection?: ArkmeSourceList["projection"]
  rootReadError?: string
  revision: number
  sources: ArkmeSourceItem[]
  baselineReady: boolean
  isRefreshing: boolean
}

export type ArkmeConversationSnapshot = Readonly<ReturnType<typeof projectArkmeConversationAttention>> & {
  visibility: NonNullable<ArkmeSourceList['projection']>['visibility']
  accountScope: string | undefined
  baselineReady: boolean
}

export interface ArkmeChatDirectorySourceUpdate {
  source: ArkmeSourceItem
  sourceKey?: string
}

type DirectoryReadAck = ArkmeSourceReadResult & { sourceKey?: string; delegated?: boolean }

type ArkmeChatDirectoryMutation =
  | { type: 'upsert'; source: ArkmeSourceItem; sourceKey?: string; restoreRemoved?: boolean }
  | ({ type: 'read-ack' } & DirectoryReadAck)

interface ArkmeChatReadTarget {
  sourceRef: string
  sourceKey?: string
  effectiveReadSequence: number
}

interface ArkmeChatReadWatermark {
  effectiveReadSequence: number
  unreadCount: number
  latestSequence?: number
  mention?: NonNullable<ArkmeSourceReadResult['mention']>
  optimistic?: true
}

interface ArkmeChatDirectoryIndexes {
  sourceKeysByRef: Map<string, string>
}

function normalizedCount(value: number): number {
  return Math.max(0, Math.trunc(value))
}

function normalizedSequence(value: number | undefined): number {
  return Number.isSafeInteger(value) && (value ?? 0) > 0 ? value ?? 0 : 0
}

function projectSourceAttention(source: ArkmeSourceItem, unreadCount = source.unreadCount): ArkmeSourceItem {
  if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return source
  const projected = { ...source, ...projectArkmeChatAttentionFromMuted(unreadCount, source.isMuted === true) }
  if (unreadCount === 0 && projected.hasUnreadMention) {
    projected.hasUnreadMention = false
    delete projected.unreadMentionKind
  }
  return projected
}

function normalizedSourceKey(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized === undefined || normalized === '' ? undefined : normalized
}

function rememberSourceKey(indexes: ArkmeChatDirectoryIndexes, sourceRef: string, sourceKey: string | undefined): void {
  const normalized = normalizedSourceKey(sourceKey)
  if (normalized !== undefined) {
    indexes.sourceKeysByRef.delete(sourceRef)
    indexes.sourceKeysByRef.set(sourceRef, normalized)
    if (indexes.sourceKeysByRef.size > MAX_SOURCE_REF_ALIASES) indexes.sourceKeysByRef.delete(indexes.sourceKeysByRef.keys().next().value!)
  }
}

function identityForSource(indexes: ArkmeChatDirectoryIndexes, sourceRef: string, sourceKey?: string): string {
  return normalizedSourceKey(sourceKey) ?? indexes.sourceKeysByRef.get(sourceRef) ?? sourceRef
}

function findSourceIndex(
  sources: readonly ArkmeSourceItem[],
  indexes: ArkmeChatDirectoryIndexes,
  sourceRef: string,
  sourceKey?: string,
): number {
  const identity = identityForSource(indexes, sourceRef, sourceKey)
  return sources.findIndex(item => identityForSource(indexes, item.sourceRef, item.sourceKey) === identity)
}

function recordReadWatermark(
  watermarks: Map<string, ArkmeChatReadWatermark>,
  indexes: ArkmeChatDirectoryIndexes,
  mutation: DirectoryReadAck,
): void {
  if (mutation.delegated !== true) {
    rememberSourceKey(indexes, mutation.sourceRef, mutation.sourceKey)
  } else if (normalizedSourceKey(mutation.sourceKey) === undefined) {
    return
  }
  const effectiveReadSequence = normalizedSequence(mutation.effectiveReadSequence)
  if (effectiveReadSequence <= 0) return
  const key = identityForSource(indexes, mutation.sourceRef, mutation.sourceKey)
  const unreadCount = normalizedCount(mutation.unreadCount)
  mergeReadWatermark(watermarks, key, {
    effectiveReadSequence, unreadCount, ...(mutation.mention ? { mention: mutation.mention } : {}), latestSequence: normalizedSequence(mutation.latestSequence) || effectiveReadSequence,
  })
}

function applyReadWatermark(
  source: ArkmeSourceItem,
  watermarks: ReadonlyMap<string, ArkmeChatReadWatermark>,
  indexes: ArkmeChatDirectoryIndexes,
  sourceKey?: string,
): ArkmeSourceItem {
  const effectiveSourceKey = sourceKey ?? source.sourceKey
  rememberSourceKey(indexes, source.sourceRef, effectiveSourceKey)
  const watermark = watermarks.get(identityForSource(indexes, source.sourceRef, effectiveSourceKey))
  if (watermark === undefined) return source
  const latestSequence = normalizedSequence(source.latestSequence)
  const frontier = watermark.latestSequence ?? watermark.effectiveReadSequence
  if (latestSequence > frontier || (source.readSequence ?? -1) >= watermark.effectiveReadSequence) return source
  if (!watermark.optimistic) {
    return applyReadAckProjection(source, { ...watermark, sourceRef: source.sourceRef })
  }
  if (latestSequence !== frontier && latestSequence > watermark.effectiveReadSequence) return source
  const unreadCount = Math.min(normalizedCount(source.unreadCount), watermark.unreadCount)
  return unreadCount === source.unreadCount ? source : projectSourceAttention(source, unreadCount)
}

function mergeUnreadMention(existing: ArkmeSourceItem | undefined, source: ArkmeSourceItem): boolean | undefined {
  const unreadCount = normalizedCount(source.unreadCount)
  if (unreadCount <= 0) {
    return existing?.hasUnreadMention !== undefined || source.hasUnreadMention !== undefined ? false : undefined
  }
  if (source.kind === 'group_chat') return source.hasUnreadMention ?? existing?.hasUnreadMention
  return source.hasUnreadMention
}

function retainRealtimeSourceMetadata(
  existing: ArkmeSourceItem | undefined,
  source: ArkmeSourceItem,
): ArkmeSourceItem {
  if (existing === undefined) return source
  const avatarRef = source.avatarRef?.trim()
  const mergedPresence = mergeArkmeSourcePresence(existing, source)
  const next: ArkmeSourceItem = {
    ...source,
    ...(source.kind === 'group_chat' && source.accessKind !== 'team_delegation' && source.viewerIsGroupOwner === undefined
      && existing.viewerIsGroupOwner !== undefined ? { viewerIsGroupOwner: existing.viewerIsGroupOwner } : {}),
    ...(source.kind === 'private_chat' && existing.kind === 'private_chat'
      && source.peerMemberType === undefined
      && (source.peerUserId === undefined || source.peerUserId === existing.peerUserId)
      && existing.peerMemberType !== undefined ? { peerMemberType: existing.peerMemberType } : {}),
    ...(source.kind === 'private_chat' && existing.kind === 'private_chat'
      && source.peerUserId === undefined && existing.peerUserId !== undefined
      ? { peerUserId: existing.peerUserId }
      : {}),
    ...(avatarRef === undefined || avatarRef === ''
      ? existing.avatarRef === undefined ? {} : { avatarRef: existing.avatarRef }
      : { avatarRef }),
    ...(source.avatarRefs === undefined || source.avatarRefs.length === 0
      ? existing.avatarRefs === undefined ? {} : { avatarRefs: existing.avatarRefs }
      : {}),
    ...((source.groupAvatar === undefined || source.groupAvatar.slots.length === 0)
      && existing.groupAvatar !== undefined
      ? { groupAvatar: existing.groupAvatar }
      : {}),
  }
  if (mergedPresence.counterpartPresence === undefined) {
    delete next.counterpartPresence
    delete next.presenceObservedAtMillis
  } else {
    next.counterpartPresence = mergedPresence.counterpartPresence
    if (mergedPresence.presenceObservedAtMillis === undefined) delete next.presenceObservedAtMillis
    else next.presenceObservedAtMillis = mergedPresence.presenceObservedAtMillis
  }
  return next
}

function mergeSourceProjection(
  existing: ArkmeSourceItem | undefined,
  source: ArkmeSourceItem,
  watermarks: ReadonlyMap<string, ArkmeChatReadWatermark>,
  indexes: ArkmeChatDirectoryIndexes,
  sourceKey?: string,
): ArkmeSourceItem {
  const existingSequence = normalizedSequence(existing?.latestSequence)
  const sourceSequence = normalizedSequence(source.latestSequence)
  // sessions-delta is additive: omitted peer identity and avatar metadata are
  // removed only by a complete directory baseline, which bypasses this merge.
  const sourceWithMetadata = retainRealtimeSourceMetadata(existing, source)
  const stale = existing !== undefined && sourceSequence < existingSequence
  const authoritativePreviewReplacement = !stale
    && source.privacyLocked !== true
    && source.previewClearedUnverified !== true
    && source.authoritativePreviewRevision !== undefined
    && source.authoritativePreviewRevision > (existing?.authoritativePreviewRevision ?? 0)
  const maxAuthoritativePreviewRevision = Math.max(
    existing?.authoritativePreviewRevision ?? 0,
    source.authoritativePreviewRevision ?? 0,
  )
  let merged: ArkmeSourceItem = stale
    ? (() => {
        if (existing.previewClearedUnverified === true || source.previewClearedUnverified === true) {
          return stripUnverifiedClearedChatPreview({
            ...sourceWithMetadata,
            activeAtMillis: existing.activeAtMillis,
            unreadCount: existing.unreadCount,
            ...(existing.hasUnreadMention === undefined ? {} : { hasUnreadMention: existing.hasUnreadMention }),
            ...(existing.latestSequence === undefined ? {} : { latestSequence: existing.latestSequence }),
          })
        }
        const latestPreview = existing.latestPreview ?? (existing.latestPreviewState === 'confirmed_empty' ? undefined : sourceWithMetadata.latestPreview)
        const next: ArkmeSourceItem = {
          ...sourceWithMetadata,
          ...(latestPreview === undefined ? {} : { latestPreview }),
          activeAtMillis: existing.activeAtMillis,
          unreadCount: existing.unreadCount,
          ...(existing.hasUnreadMention === undefined ? {} : { hasUnreadMention: existing.hasUnreadMention }),
          ...(existing.latestSequence === undefined ? {} : { latestSequence: existing.latestSequence }),
        }
        delete next.previewClearedUnverified
        if (latestPreview === undefined) delete next.latestPreview
        for (const field of [
          'latestPreviewState',
          'latestPreviewUnavailable',
          'latestActivityAtMillis',
          'latestActivityKind',
          'latestPreviewUpdatedAtMillis',
          'worldSubscriptionAlertAtMillis',
          'worldSubscriptionAlertUnreadCount',
        ] as const) {
          if (existing[field] !== undefined) Object.assign(next, { [field]: existing[field] })
          else delete next[field]
        }
        return next
      })()
    : {
        ...(() => {
          const hasUnreadMention = mergeUnreadMention(existing, source)
          const worldAlertRevoked = existing?.worldSubscriptionAlertAtMillis !== undefined
            && source.worldSubscriptionAlertAtMillis === undefined
            && (source.latestPreviewState !== undefined || source.latestPreviewUpdatedAtMillis !== undefined || source.previewClearedUnverified === true)
          const confirmedEmpty = source.latestPreviewState === 'confirmed_empty'
          const activeAtMillis = confirmedEmpty || worldAlertRevoked || authoritativePreviewReplacement
            ? source.activeAtMillis
            : Math.max(existing?.activeAtMillis ?? 0, source.activeAtMillis)
          return {
            ...sourceWithMetadata,
            activeAtMillis,
            ...(hasUnreadMention === undefined ? {} : { hasUnreadMention }),
          }
        })(),
      }
  merged.unreadMentionKind = stale || source.hasUnreadMention === undefined ? existing?.unreadMentionKind : source.unreadMentionKind
  if (!stale) {
    const incomingCarriesVerifiedPreview = source.previewClearedUnverified !== true && (
      source.privacyLocked === true
      || source.latestPreviewState !== undefined
      || authoritativePreviewReplacement
      || source.latestPreviewUpdatedAtMillis !== undefined
      || (
        existing !== undefined
        && sourceSequence > existingSequence
        && (
          (source.latestPreview !== undefined && source.latestPreview !== '')
          || source.latestActivityAtMillis !== undefined
          || source.worldSubscriptionAlertAtMillis !== undefined
        )
      )
    )
    const confirmedEmptyCarriedOverByNewMessage = existing !== undefined
      && source.previewClearedUnverified !== true
      && source.latestPreviewState === 'confirmed_empty'
      && sourceSequence > existingSequence
      && source.latestPreview !== undefined
      && source.latestPreview !== ''
      && source.latestActivityKind === undefined
      && source.worldSubscriptionAlertAtMillis === undefined
    if (source.previewClearedUnverified === true) {
      merged = stripUnverifiedClearedChatPreview(merged)
    } else if (existing?.previewClearedUnverified === true && !incomingCarriesVerifiedPreview) {
      merged = stripUnverifiedClearedChatPreview({ ...merged, activeAtMillis: existing.activeAtMillis })
    } else if (authoritativePreviewReplacement) {
      delete merged.previewClearedUnverified
      if (source.latestPreview === undefined || source.latestPreview === '') delete merged.latestPreview
      else merged.latestPreview = source.latestPreview
      if (source.latestPreviewState === 'confirmed_empty') {
        merged.latestPreviewUnavailable = false
      }
    } else if (source.latestPreviewState === 'confirmed_empty' && !confirmedEmptyCarriedOverByNewMessage) {
      delete merged.previewClearedUnverified
      if (source.latestPreview === undefined || source.latestPreview === '') delete merged.latestPreview
      else merged.latestPreview = source.latestPreview
      if (source.latestActivityAtMillis === undefined) {
        delete merged.latestActivityAtMillis
        delete merged.latestActivityKind
      } else {
        merged.latestActivityAtMillis = source.latestActivityAtMillis
        if (source.latestActivityKind === undefined) delete merged.latestActivityKind
        else merged.latestActivityKind = source.latestActivityKind
      }
      if (source.worldSubscriptionAlertAtMillis === undefined) {
        delete merged.worldSubscriptionAlertAtMillis
        delete merged.worldSubscriptionAlertUnreadCount
      } else {
        merged.worldSubscriptionAlertAtMillis = source.worldSubscriptionAlertAtMillis
        if (source.worldSubscriptionAlertUnreadCount === undefined) delete merged.worldSubscriptionAlertUnreadCount
        else merged.worldSubscriptionAlertUnreadCount = source.worldSubscriptionAlertUnreadCount
      }
      merged.latestPreviewUnavailable = false
      merged.latestPreviewState = 'confirmed_empty'
    } else if (source.privacyLocked !== true && source.latestPreview !== undefined && source.latestPreview !== '') {
      delete merged.previewClearedUnverified
      const hasMessagePreview = source.latestActivityKind === 'record'
        || (existing !== undefined && sourceSequence > existingSequence)
        || (source.latestActivityKind === undefined && source.worldSubscriptionAlertAtMillis === undefined)
      if (confirmedEmptyCarriedOverByNewMessage
        || source.latestPreviewState === 'has_preview'
        || (hasMessagePreview && (
          source.latestPreviewState === 'scan_exhausted'
          || (source.latestPreviewState === undefined && (existing?.latestPreviewState === 'confirmed_empty' || existing?.latestPreviewState === 'scan_exhausted'))
        ))) {
        merged.latestPreviewState = 'has_preview'
        merged.latestPreviewUnavailable = false
      }
    } else if (incomingCarriesVerifiedPreview) {
      delete merged.previewClearedUnverified
    }
  }
  if (maxAuthoritativePreviewRevision > 0) merged.authoritativePreviewRevision = maxAuthoritativePreviewRevision
  if (existing && sourceSequence <= existingSequence && (source.readSequence ?? -1) < (existing.readSequence ?? -1)) {
    if (existing.readSequence !== undefined) merged.readSequence = existing.readSequence
    merged.unreadCount = existing.unreadCount
    if (existing.hasUnreadMention === undefined) delete merged.hasUnreadMention
    else merged.hasUnreadMention = existing.hasUnreadMention
    merged.unreadMentionKind = existing.unreadMentionKind
  }
  if (!merged.hasUnreadMention) delete merged.unreadMentionKind
  const policyProjected = retainNewerArkmeChatPolicy(existing, merged)
  const activityProjected = authoritativePreviewReplacement
    ? (policyProjected.privacyLocked === true ? stripPrivacyLockedChatPreview(policyProjected) : policyProjected)
    : retainNewerArkmeChatActivity(existing, policyProjected)
  return applyReadWatermark(projectSourceAttention(activityProjected), watermarks, indexes, sourceKey)
}

function sourceUpdate(update: ArkmeSourceItem | ArkmeChatDirectorySourceUpdate): ArkmeChatDirectorySourceUpdate {
  if ('source' in update) return update
  return { source: update, ...(update.sourceKey === undefined ? {} : { sourceKey: update.sourceKey }) }
}

function directorySourceIdentity(source: ArkmeSourceItem): string {
  return normalizedSourceKey(source.sourceKey) ?? source.sourceRef
}

type DirectorySourceScalarField = Exclude<
  keyof ArkmeSourceItem,
  'avatarRefs' | 'groupAvatar' | 'privateInteraction' | 'counterpartPresence' | 'presenceObservedAtMillis'
>

const DIRECTORY_SOURCE_SCALAR_FIELDS: Record<DirectorySourceScalarField, true> = {
  canonicalChatSourceKey:true,
  accessKind:true,
  teamWorkspace:true,
  privateNickname: true,
  directMessageAdmissionApplicable: true,
  externalMailFolded: true,
  counterpartEmail: true,
  directPairKey: true,
  topicKind: true,
  sourceRef: true,
  conversationRef: true,
  sourceKey: true,
  peerUserId: true,
  peerMemberType: true,
  viewerIsGroupOwner: true,
  parentSourceRef: true,
  topicHierarchyKey: true,
  parentTopicHierarchyKey: true,
  hasPendingChildren: true,
  siblingOrder: true,
  kind: true,
  displayName: true,
  avatarRef: true,
  latestPreview: true,
  latestPreviewUnavailable: true,
  latestPreviewState: true,
  previewClearedUnverified: true,
  authoritativePreviewRevision: true,
  latestActivityAtMillis: true,
  latestActivityKind: true,
  latestPreviewUpdatedAtMillis: true,
  worldSubscriptionAlertAtMillis: true,
  worldSubscriptionAlertUnreadCount: true,
  activeAtMillis: true,
  unreadCount: true,
  badgeUnreadCount: true,
  notificationAllowed: true,
  hasUnreadMention: true,
  unreadMentionKind: true,
  isMuted: true,
  isPinned: true,
  privacyLocked: true,
  chatPolicyUpdatedAtMillis: true,
  chatNotificationPolicyUpdatedAtMillis: true,
  latestSequence: true,
  readSequence: true,
  recordCount: true,
}

function sameOrderedAvatarRefs(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === right) return true
  return left !== undefined && right !== undefined
    && left.length === right.length
    && left.every((value, index) => value === right[index])
}

function sameGroupAvatarPresentation(
  left: ArkmeSourceItem['groupAvatar'],
  right: ArkmeSourceItem['groupAvatar'],
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  // computedAtMillis is freshness provenance; the remaining structured fields define projection identity.
  if (left.memberCount !== right.memberCount || left.strategy !== right.strategy
    || left.slots.length !== right.slots.length) return false
  return left.slots.every((slot, index) => {
    const other = right.slots[index]
    if (other === undefined || slot.avatarRef !== other.avatarRef || slot.fallback?.kind !== other.fallback?.kind) return false
    if (slot.fallback?.kind !== 'phone_default' || other.fallback?.kind !== 'phone_default') return true
    return slot.fallback.colorIndex === other.fallback.colorIndex && slot.fallback.label === other.fallback.label
  })
}

function sameDirectorySourcePresentation(left: ArkmeSourceItem, right: ArkmeSourceItem): boolean {
  for (const field of Object.keys(DIRECTORY_SOURCE_SCALAR_FIELDS) as DirectorySourceScalarField[]) {
    if (left[field] !== right[field]) return false
  }
  return sameOrderedAvatarRefs(left.avatarRefs, right.avatarRefs)
    && sameGroupAvatarPresentation(left.groupAvatar, right.groupAvatar)
    && sameArkmeCounterpartPresence(left.counterpartPresence, right.counterpartPresence)
}

function reconcileDirectorySources(
  current: readonly ArkmeSourceItem[],
  incoming: readonly ArkmeSourceItem[],
): ArkmeSourceItem[] | readonly ArkmeSourceItem[] {
  const currentByIdentity = new Map(current.map(source => [directorySourceIdentity(source), source]))
  const reconciled = incoming.map(source => {
    const previous = currentByIdentity.get(directorySourceIdentity(source))
    const withPresence = previous === undefined ? source : (() => {
      const mergedPresence = mergeArkmeSourcePresence(previous, source)
      if (mergedPresence.counterpartPresence === undefined) return source
      return {
        ...source,
        counterpartPresence: mergedPresence.counterpartPresence,
        ...(mergedPresence.presenceObservedAtMillis === undefined ? {} : { presenceObservedAtMillis: mergedPresence.presenceObservedAtMillis }),
      }
    })()
    const projected = retainNewerArkmeChatPolicy(previous, withPresence)
    if (previous !== undefined && sameDirectorySourcePresentation(previous, projected)) {
      if (
        projected.presenceObservedAtMillis !== undefined
        && projected.presenceObservedAtMillis > (previous.presenceObservedAtMillis ?? 0)
      ) {
        return { ...previous, presenceObservedAtMillis: projected.presenceObservedAtMillis }
      }
      return previous
    }
    return projected
  })
  return reconciled.length === current.length && reconciled.every((source, index) => source === current[index])
    ? current
    : reconciled
}

function mergeReadWatermark(
  target: Map<string, ArkmeChatReadWatermark>,
  key: string,
  watermark: ArkmeChatReadWatermark,
): void {
  const existing = target.get(key)
  if (existing === undefined || watermark.effectiveReadSequence > existing.effectiveReadSequence
    || watermark.effectiveReadSequence === existing.effectiveReadSequence && (
      !watermark.optimistic && existing.optimistic
      || (watermark.latestSequence ?? 0) >= (existing.latestSequence ?? 0) && watermark.optimistic === existing.optimistic
    )) target.set(key, watermark)
}

/** Unread belongs to the ACK's server frontier, which may precede or lead the directory. */
function applyReadAckProjection(source: ArkmeSourceItem, target: DirectoryReadAck): ArkmeSourceItem {
  const effectiveReadSequence = normalizedSequence(target.effectiveReadSequence)
  const frontier = normalizedSequence(target.latestSequence)
  const latestSequence = frontier >= effectiveReadSequence ? frontier : effectiveReadSequence
  if (normalizedSequence(source.latestSequence) > latestSequence || (source.readSequence ?? -1) > effectiveReadSequence) return source
  const unreadCount = normalizedCount(target.unreadCount)
  const mention = target.mention?.hasUnreadMention ?? source.hasUnreadMention
  const hasUnreadMention = unreadCount <= 0 && mention !== undefined ? false : mention
  const unreadMentionKind = hasUnreadMention ? (target.mention ? target.mention.unreadMentionKind : source.unreadMentionKind) : undefined
  const advanceFrontier = frontier >= effectiveReadSequence && frontier > normalizedSequence(source.latestSequence)
  return !advanceFrontier && source.readSequence === effectiveReadSequence && source.unreadCount === unreadCount && source.hasUnreadMention === hasUnreadMention && source.unreadMentionKind === unreadMentionKind ? source
    : projectSourceAttention({ ...source, readSequence: effectiveReadSequence, unreadCount, unreadMentionKind, ...(advanceFrontier ? { latestSequence: frontier } : {}),
      ...(hasUnreadMention === undefined ? {} : { hasUnreadMention }) })
}

function applyDirectoryMutations(
  initialSources: readonly ArkmeSourceItem[],
  mutations: readonly ArkmeChatDirectoryMutation[],
  readWatermarks: Map<string, ArkmeChatReadWatermark>,
  indexes: ArkmeChatDirectoryIndexes,
): ArkmeSourceItem[] {
  let sources = initialSources.map(source => applyReadWatermark(source, readWatermarks, indexes))
  if (mutations.length === 0) return sources
  // Stable-key, activity-ordered directories can apply an entire cached page in one map pass.
  // Preserve the existing legacy ordering path for old entries without a stable key.
  if (sources.every((source, index) => normalizedSourceKey(source.sourceKey) !== undefined
      && (index === 0 || sources[index - 1]!.activeAtMillis >= source.activeAtMillis))
    && mutations.every(mutation => mutation.type === 'read-ack' || normalizedSourceKey(mutation.sourceKey ?? mutation.source.sourceKey) !== undefined)) {
    const byKey = new Map(sources.map(source => [identityForSource(indexes, source.sourceRef, source.sourceKey), source]))
    for (const mutation of mutations) {
      if (mutation.type === 'read-ack') {
        recordReadWatermark(readWatermarks, indexes, mutation)
        const key = identityForSource(indexes, mutation.sourceRef, mutation.sourceKey)
        const current = byKey.get(key)
        if (current !== undefined) byKey.set(key, applyReadWatermark(applyReadAckProjection(current, mutation), readWatermarks, indexes, mutation.sourceKey))
        continue
      }
      const { source } = mutation
      const sourceKey = mutation.sourceKey ?? source.sourceKey
      rememberSourceKey(indexes, source.sourceRef, sourceKey)
      const key = identityForSource(indexes, source.sourceRef, sourceKey)
      const current = byKey.get(key)
      const normalized = mergeSourceProjection(current, source, readWatermarks, indexes, sourceKey)
      if (current === undefined || normalized.activeAtMillis > current.activeAtMillis) byKey.delete(key)
      byKey.set(key, normalized)
    }
    return [...byKey.values()].sort((left, right) => right.activeAtMillis - left.activeAtMillis)
  }
  for (const mutation of mutations) {
    if (mutation.type === 'read-ack') {
      recordReadWatermark(readWatermarks, indexes, mutation)
      const index = findSourceIndex(sources, indexes, mutation.sourceRef, mutation.sourceKey)
      if (index >= 0) sources[index] = applyReadWatermark(applyReadAckProjection(sources[index]!, mutation), readWatermarks, indexes, mutation.sourceKey)
      continue
    }
    const source = mutation.source
    const sourceKey = mutation.sourceKey ?? source.sourceKey
    rememberSourceKey(indexes, source.sourceRef, sourceKey)
    const existingIndex = findSourceIndex(sources, indexes, source.sourceRef, sourceKey)
    const existing = existingIndex < 0 ? undefined : sources[existingIndex]
    const normalized = mergeSourceProjection(existing, source, readWatermarks, indexes, sourceKey)
    if (existing !== undefined && normalized.activeAtMillis <= existing.activeAtMillis) {
      sources[existingIndex] = normalized
      continue
    }
    const identity = identityForSource(indexes, source.sourceRef, sourceKey)
    sources = sources.filter(item => identityForSource(indexes, item.sourceRef, item.sourceKey) !== identity)
    const insertionIndex = sources.findIndex(item => item.activeAtMillis < normalized.activeAtMillis)
    sources.splice(insertionIndex < 0 ? sources.length : insertionIndex, 0, normalized)
  }
  return sources
}

export class ArkmeChatDirectoryStore {
  private snapshot: ArkmeChatDirectorySnapshot = { revision: 0, sources: [], baselineReady: false, isRefreshing: false }
  private conversationInputs: {
    sources: ArkmeSourceItem[]
    bots: NonNullable<ArkmeSourceList['projection']>['bots'] | undefined
    visibility: NonNullable<ArkmeSourceList['projection']>['visibility'] | undefined
    accountScope: string | undefined
    baselineReady: boolean
  } | undefined
  private conversationSnapshot: ArkmeConversationSnapshot | undefined
  private readonly listeners = new Set<() => void>()
  private readonly loadPage: (cursor?: string, force?: boolean) => Promise<ArkmeSourceList>
  private readonly maxAgeMs: number
  private readonly now: () => number
  private readonly prepareLoad: (() => Promise<void>) | undefined
  private preparation: Promise<void> | undefined
  private refreshInFlight: Promise<ArkmeSourceItem[]> | undefined
  private refreshedAtMillis = 0
  private accountScopeKey: string | undefined
  private generation = 0
  private sendToSelfRevokedThroughRevision = -1
  private projection: ArkmeSourceList["projection"]
  private localBots: NonNullable<ArkmeSourceList['projection']>['bots'] = []
  private localVisibility: NonNullable<ArkmeSourceList['projection']>['visibility'] = []
  private baselineReady = false
  private isRefreshing = false
  private rootReadError: string | undefined
  private pendingMutations: ArkmeChatDirectoryMutation[] = []
  private readonly readWatermarks = new Map<string, ArkmeChatReadWatermark>()
  private readonly optimisticReadWatermarks = new Map<string, ArkmeChatReadWatermark>()
  private readonly optimisticUnreadBackups = new Map<string, {
    unreadMentionKind: ArkmeSourceItem['unreadMentionKind']
    unreadCount: number; hasUnreadMention: boolean | undefined; latestSequence: number | undefined; readSequence: number | undefined
  }>()
  private readonly sourceKeysByRef = new Map<string, string>()
  private readonly restoredSourceRevisions = new Map<string, number>()
  private readonly blockedPreviewAccess = new Map<string, 'recheck' | 'restricted'>()

  constructor(options: ArkmeChatDirectoryStoreOptions = {}) {
    this.prepareLoad = options.prepareLoad
    this.loadPage = options.loadPage ?? (async (cursor, force) => await callArkme<ArkmeSourceList>('sources.list', {
      directory: 'root', limit: ROOT_DIRECTORY_PAGE_LIMIT, localFirst: true,
      ...(cursor === undefined ? {} : { cursor }), ...(force === true ? { refresh: true } : {}),
    }))
    this.maxAgeMs = Math.max(0, Math.trunc(options.maxAgeMs ?? DEFAULT_ROOT_CACHE_MAX_AGE_MS))
    this.now = options.now ?? Date.now
  }

  readonly getSnapshot = (): ArkmeChatDirectorySnapshot => this.snapshot

  /** Like computed: one bounded cache shared by every consumer, invalidated only by its input references. */
  readonly getConversationSnapshot = (): ArkmeConversationSnapshot => {
    const { sources, projection, baselineReady } = this.snapshot
    const bots = projection?.bots ?? this.localBots
    const visibility = projection?.visibility ?? this.localVisibility
    const previous = this.conversationInputs
    if (previous?.sources === sources && previous.bots === bots
      && previous.visibility === visibility && previous.accountScope === this.accountScopeKey
      && previous.baselineReady === baselineReady) return this.conversationSnapshot!
    this.conversationInputs = { sources, bots, visibility, accountScope: this.accountScopeKey, baselineReady }
    const visible = projectArkmeConversationAttention(sources, bots, visibility)
    this.conversationSnapshot = { ...visible, visibility, accountScope: this.accountScopeKey, baselineReady }
    return this.conversationSnapshot
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  activateAccount(scope: ArkmeClientAccountScope): void {
    const normalized = clientAccountScopeKey(scope)
    if (normalized === this.accountScopeKey) return
    homeTourDiagnostic('directory-account-reset', {
      previousAccount: this.accountScopeKey, nextAccount: normalized,
      generation: this.generation, baselineReady: this.baselineReady, sourceCount: this.snapshot.sources.length,
    })
    const hadLocalMetadata = this.localBots.length > 0 || this.localVisibility.length > 0
    this.projection = undefined
    this.localBots = []
    this.localVisibility = []
    this.conversationInputs = undefined
    this.conversationSnapshot = undefined
    this.accountScopeKey = normalized
    this.generation += 1
    this.sendToSelfRevokedThroughRevision = -1
    this.preparation = undefined
    this.refreshInFlight = undefined
    this.refreshedAtMillis = 0
    this.baselineReady = false
    this.isRefreshing = false
    this.rootReadError = undefined
    this.pendingMutations = []
    this.readWatermarks.clear()
    this.optimisticReadWatermarks.clear()
    this.optimisticUnreadBackups.clear()
    this.sourceKeysByRef.clear()
    this.restoredSourceRevisions.clear()
    this.blockedPreviewAccess.clear()
    if (this.snapshot.sources.length > 0 || this.snapshot.baselineReady || this.snapshot.isRefreshing || this.snapshot.rootReadError !== undefined || hadLocalMetadata) this.commit([])
  }

  /** Hydrate pre-fetched desktop startup directory snapshot without blocking background incremental sync. */
  hydrateBootstrapPage(accountScope: string, page: ArkmeSourceList): boolean {
    const normalizedScope = clientAccountScopeKey(accountScope)
    if (normalizedScope === undefined || page.projection === undefined) return false
    if (this.accountScopeKey !== undefined && this.accountScopeKey !== normalizedScope) return false
    if (this.snapshot.sources.length > 0 || this.baselineReady) return false
    if (this.accountScopeKey !== normalizedScope) this.activateAccount(normalizedScope)
    const readPrivacyInstance = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
    this.applyHostPage(page, readPrivacyInstance)
    // Keep refreshedAtMillis at 0 so the first background refreshRoot() still triggers Host incremental scan.
    return this.snapshot.sources.length > 0 || this.baselineReady
  }

  /** Every first read/push in an account generation waits for the same instance check. */
  async prepareRoot(): Promise<void> {
    if (this.prepareLoad === undefined) return
    const pending = this.preparation ??= this.prepareLoad()
    try { await pending }
    catch (error) {
      if (this.preparation === pending) this.preparation = undefined
      throw error
    }
  }

  async receiveHostPage(page: ArkmeSourceList): Promise<void> {
    const generation = this.generation
    await this.prepareRoot()
    if (generation === this.generation) this.applyHostPage(page)
  }

  async refreshRoot(options: { force?: boolean; silent?: boolean } = {}): Promise<ArkmeSourceItem[]> {
    if (options.force !== true && this.refreshedAtMillis > 0
      && this.now() - this.refreshedAtMillis < this.maxAgeMs) {
      return [...this.snapshot.sources]
    }
    if (this.refreshInFlight !== undefined) {
      if (options.silent !== true) this.setRefreshing(true)
      return await this.refreshInFlight
    }
    if (options.silent !== true) this.setRefreshing(true)
    const generation = this.generation
    const projectionRevision = this.projection?.revision ?? -1
    const pending = (async () => {
      if (this.prepareLoad !== undefined) await this.prepareRoot()
      if (generation !== this.generation) return [...this.snapshot.sources]
      const readPrivacyInstance = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
      const loaded: ArkmeSourceItem[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      for (let pageIndex = 0; pageIndex < MAX_ROOT_PAGES; pageIndex += 1) {
        const page = await this.loadRootPage(cursor, options.force === true, generation)
        if (generation !== this.generation) return [...this.snapshot.sources]
        if (page === undefined) return [...this.snapshot.sources]
        if (page.projection !== undefined) {
          this.applyHostPage(page, readPrivacyInstance)
          this.refreshedAtMillis = this.now()
          return [...this.snapshot.sources]
        }
        for (const source of page.items) {
          const identity = arkmeSourceIdentityKey(source)
          if (seen.has(identity)) continue
          seen.add(identity)
          loaded.push(source)
        }
        if (!page.hasMore || page.nextCursor === undefined) break
        cursor = page.nextCursor
      }
      this.refreshedAtMillis = this.now()
      this.rootReadError = undefined
      this.publish(loaded)
      return [...this.snapshot.sources]
    })()
    this.refreshInFlight = pending
    try {
      return await pending
    } catch (error) {
      const recovered = this.projection?.phase === 'complete' && this.projection.revision > projectionRevision
      if (generation === this.generation && this.isRefreshing && !recovered) {
        this.rootReadError = (error instanceof Error ? error.message.trim() : '') || '会话目录读取失败'
      }
      throw error
    } finally {
      if (this.refreshInFlight === pending) {
        this.refreshInFlight = undefined
        this.setRefreshing(false)
      }
    }
  }

  /** Host pages are upserts; neither cached snapshots nor later pages replace local live rows. */
  applyHostPage(page: ArkmeSourceList, expectedPrivacyInstanceGeneration?: number): void {
    const projection = page.projection
    if (projection === undefined) return
    if (this.projection !== undefined && projection.revision < this.projection.revision) {
      const known = new Set(this.snapshot.sources.map(arkmeSourceIdentityKey))
      const removed = new Set(this.projection.removedSourceKeys ?? [])
      const missing = page.items.filter(item => !known.has(arkmeSourceIdentityKey(item)) && !removed.has(arkmeSourceIdentityKey(item)))
      const visibility = new Map(this.projection.visibility.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
      const count = visibility.size
      for (const item of projection.visibility) {
        const key = `${item.entryKind}:${item.entryRef}`
        if (!visibility.has(key)) visibility.set(key, item)
      }
      this.projection = { ...this.projection, visibility: visibility.size === count ? this.projection.visibility : [...visibility.values()] }
      if (missing.length > 0) this.upsertMany(missing)
      else if (visibility.size !== count) this.commit(this.snapshot.sources)
      return
    }
    if (projection.phase === 'complete') this.rootReadError = undefined
    const visibility = new Map((this.projection?.visibility ?? this.localVisibility).map(item => [`${item.entryKind}:${item.entryRef}`, item]))
    let visibilityChanged = false
    const previousByKey = new Map<string, ArkmeSourceItem>()
    if (page.items.length > 0) for (const source of this.snapshot.sources) {
      const key = arkmeSourceIdentityKey(source)
      if (!previousByKey.has(key)) previousByKey.set(key, source)
    }
    for (const incoming of page.items) {
      const previous = previousByKey.get(arkmeSourceIdentityKey(incoming))
      if (previous !== undefined && previous.sourceRef !== incoming.sourceRef) {
        visibilityChanged = visibility.delete(`source:${previous.sourceRef}`) || visibilityChanged
      }
    }
    const protectedIds = new Set<string>()
    const restoredPendingRefs = new Set<string>()
    for (const [id, minRev] of this.restoredSourceRevisions) {
      if (projection.revision > minRev) this.restoredSourceRevisions.delete(id)
      else protectedIds.add(id)
    }
    const identityByRef = new Map<string, string>(this.sourceKeysByRef)
    for (const source of this.snapshot.sources) identityByRef.set(source.sourceRef, arkmeSourceIdentityKey(source))
    for (const incoming of page.items) identityByRef.set(incoming.sourceRef, arkmeSourceIdentityKey(incoming))
    for (const mutation of this.pendingMutations) {
      if (mutation.type === 'upsert') {
        const id = arkmeSourceIdentityKey(mutation.source)
        identityByRef.set(mutation.source.sourceRef, id)
        if (mutation.restoreRemoved === true) {
          protectedIds.add(id)
          restoredPendingRefs.add(mutation.source.sourceRef)
        }
      }
    }
    for (const item of projection.visibility) {
      const key = `${item.entryKind}:${item.entryRef}`
      if (item.entryKind === 'source') {
        const id = identityByRef.get(item.entryRef) ?? item.entryRef
        if (protectedIds.has(id) && item.hidden) {
          if (visibility.get(key)?.hidden !== false) visibilityChanged = true
          visibility.set(key, { entryKind: 'source', entryRef: item.entryRef, hidden: false })
          continue
        }
      }
      if (visibility.get(key)?.hidden !== item.hidden) visibilityChanged = true
      visibility.set(key, item)
    }
    for (const ref of restoredPendingRefs) {
      const key = `source:${ref}`
      if (visibility.get(key)?.hidden !== false) visibilityChanged = true
      visibility.set(key, { entryKind: 'source', entryRef: ref, hidden: false })
    }
    const previousProjection = this.projection
    const inheritedBots = previousProjection?.bots ?? this.localBots
    const mergedBots = mergeBotDirectorySnapshots(inheritedBots, projection.bots, projection.removedBotRefs)
    const filteredRemovedSourceKeys = projection.removedSourceKeys && protectedIds.size > 0
      ? projection.removedSourceKeys.filter(key => !protectedIds.has(key))
      : projection.removedSourceKeys
    const revoked = this.sendToSelfRevokedThroughRevision >= 0
    const samePrivacyInstance = expectedPrivacyInstanceGeneration === undefined
      || expectedPrivacyInstanceGeneration === arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
    const incomingSendToSelf = projection.sendToSelf
    const canAcceptSendToSelfPreview = incomingSendToSelf?.latestPreview === undefined
      || (
        samePrivacyInstance
        && (!revoked || projection.revision > this.sendToSelfRevokedThroughRevision)
        && arkmeSelfPrivacyAuthority.canAcceptProjectionPreview(
          this.accountScopeKey,
          projection.sendToSelfPrivacyEpoch,
          revoked,
        )
      )
    let effectiveSendToSelf = incomingSendToSelf
    if (incomingSendToSelf !== undefined && !canAcceptSendToSelfPreview) {
      const stripped: ArkmeSourceItem = { ...incomingSendToSelf }
      delete stripped.latestPreview
      effectiveSendToSelf = stripped
    } else {
      if (incomingSendToSelf?.latestPreview !== undefined && projection.sendToSelfPrivacyEpoch !== undefined) {
        arkmeSelfPrivacyAuthority.seedBaselineEpoch(this.accountScopeKey, projection.sendToSelfPrivacyEpoch)
      }
      if (revoked && projection.revision > this.sendToSelfRevokedThroughRevision && incomingSendToSelf?.latestPreview !== undefined) {
        this.sendToSelfRevokedThroughRevision = -1
      }
    }
    this.projection = {
      ...projection,
      ...(effectiveSendToSelf === undefined ? {} : { sendToSelf: effectiveSendToSelf }),
      ...(filteredRemovedSourceKeys === undefined ? {} : { removedSourceKeys: filteredRemovedSourceKeys }),
      bots: mergedBots,
      visibility: !visibilityChanged && previousProjection !== undefined
        ? previousProjection.visibility : [...visibility.values()],
    }
    if (!canAcceptSendToSelfPreview) delete this.projection.sendToSelfPrivacyEpoch
    for (const field of ['botPinnedKeys', 'arkoProfile', 'arkoPreview', 'sendToSelf'] as const) {
      const incomingField = field === 'sendToSelf' ? effectiveSendToSelf : projection[field]
      if (previousProjection?.[field] !== undefined && JSON.stringify(previousProjection[field]) === JSON.stringify(incomingField)) {
        Object.assign(this.projection, { [field]: previousProjection[field] })
      }
    }
    this.retainBotVisibility(inheritedBots, mergedBots)
    if (JSON.stringify(mergedBots) === JSON.stringify(inheritedBots)) this.projection!.bots = inheritedBots
    this.localBots = []
    this.localVisibility = []
    const mutations = page.items.map(source => ({ type: 'upsert' as const, source, ...(source.sourceKey === undefined ? {} : { sourceKey: source.sourceKey }) }))
    const removed = new Set(filteredRemovedSourceKeys ?? [])
    const sources = applyDirectoryMutations(this.snapshot.sources.filter(source => !removed.has(arkmeSourceIdentityKey(source))), [...mutations, ...this.pendingMutations.filter(mutation => mutation.type !== 'upsert' || mutation.restoreRemoved === true || !removed.has(arkmeSourceIdentityKey(mutation.source)))], this.combinedReadWatermarks(), { sourceKeysByRef: this.sourceKeysByRef })
    const sourceIndexes = new Map<string, number>()
    if (page.items.length > 0) sources.forEach((source, index) => {
      const key = arkmeSourceIdentityKey(source)
      if (!sourceIndexes.has(key)) sourceIndexes.set(key, index)
    })
    for (const incoming of page.items) {
      const index = sourceIndexes.get(arkmeSourceIdentityKey(incoming))
      if (index === undefined) continue
      if (incoming.avatarRef === '') sources[index] = { ...sources[index]!, avatarRef: '' }
      if (incoming.avatarRefs?.length === 0) {
        sources[index] = { ...sources[index]!, avatarRefs: [] }
        if (incoming.groupAvatar === undefined) delete sources[index]!.groupAvatar
      }
    }
    this.pendingMutations = []
    this.baselineReady = true
    this.commit([...reconcileDirectorySources(this.snapshot.sources, sources)])
  }

  private async loadRootPage(cursor: string | undefined, force: boolean, generation: number): Promise<ArkmeSourceList | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      if (generation !== this.generation) return undefined
      try {
        const page = await this.loadPage(cursor, force)
        if (!page || !Array.isArray(page.items) || typeof page.hasMore !== 'boolean') throw new Error('目录返回异常，请重试')
        return page
      } catch (error) {
        if (generation !== this.generation) return undefined
        const delay = ROOT_READ_RETRY_DELAYS_MS[attempt]
        if (!(error instanceof ArkmeClientError) || !error.body.retryable || error.body.recovery?.owner === 'host' || delay === undefined) throw error
        await new Promise<void>(resolve => { setTimeout(resolve, delay) })
      }
    }
  }

  clearSendToSelfPreview(): void {
    this.sendToSelfRevokedThroughRevision = Math.max(
      this.sendToSelfRevokedThroughRevision,
      this.projection?.revision ?? 0,
    )
    const projection = this.projection
    const current = projection?.sendToSelf
    if (projection === undefined || current === undefined || !current.latestPreview) return
    const cleared: ArkmeSourceItem = { ...current }
    delete cleared.latestPreview
    const nextProjection = { ...projection, sendToSelf: cleared }
    delete nextProjection.sendToSelfPrivacyEpoch
    this.projection = nextProjection
    this.commit(this.snapshot.sources)
  }

  /** Prune transient counterpartPresence entries whose authoritative observation has exceeded TTL. */
  pruneExpiredPresence(): void {
    const nowMillis = this.now()
    let changed = false
    const next = this.snapshot.sources.map(source => {
      if (
        source.presenceObservedAtMillis === undefined
        || !isArkmePresenceDotVisible(source.counterpartPresence)
        || isArkmePresenceEntryFresh(source.presenceObservedAtMillis, nowMillis)
      ) {
        return source
      }
      changed = true
      return { ...source, counterpartPresence: null }
    })
    if (changed) this.commit(next)
  }

  /** Retain visible rows while preventing older reads from satisfying a new owner invalidation. */
  invalidateRoot(): void {
    this.generation += 1
    this.refreshInFlight = undefined
    this.refreshedAtMillis = 0
    this.setRefreshing(false)
  }

  /** A reconnect pin projection is not a directory membership or message snapshot. */
  reconcilePins(pins: readonly ArkmeChatPinProjection[]): void {
    const byKey = new Map<string, ArkmeChatPinProjection>()
    for (const pin of pins) {
      const previous = byKey.get(pin.sourceKey)
      if (previous === undefined || previous.policyUpdatedAtMillis < pin.policyUpdatedAtMillis) byKey.set(pin.sourceKey, pin)
    }
    let changed = false
    const sources = this.snapshot.sources.map(source => {
      if ((source.kind !== 'private_chat' && source.kind !== 'group_chat') || source.sourceKey === undefined) return source
      const pin = byKey.get(source.sourceKey)
      if (pin === undefined) return source
      const projected = retainNewerArkmeChatPolicy(source, {
        ...source,
        isPinned: pin.pinned,
        ...(pin.privacyLocked === undefined ? {} : { privacyLocked: pin.privacyLocked }),
        chatPolicyUpdatedAtMillis: pin.policyUpdatedAtMillis,
      })
      if (source.isPinned === projected.isPinned
        && source.privacyLocked === projected.privacyLocked
        && source.latestPreview === projected.latestPreview
        && source.chatPolicyUpdatedAtMillis === projected.chatPolicyUpdatedAtMillis) return source
      changed = true
      return projected
    })
    if (changed) this.commit(sources)
  }

  confirmPin(source: ArkmeSourceItem, pinned: boolean, policyUpdatedAtMillis: number): void {
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return
    const targetKey = arkmeSourceIdentityKey(source)
    const current = this.snapshot.sources.find(item => arkmeSourceIdentityKey(item) === targetKey)
    if (current === undefined) return
    const updated = retainNewerArkmeChatPolicy(current, {
      ...current, isPinned: pinned, chatPolicyUpdatedAtMillis: policyUpdatedAtMillis,
    })
    if (updated.chatPolicyUpdatedAtMillis !== policyUpdatedAtMillis) return
    this.refreshedAtMillis = 0
    this.commit(this.snapshot.sources.map(item =>
      arkmeSourceIdentityKey(item) === targetKey ? updated : item))
  }

  publish(sources: ArkmeSourceItem[]): void {
    const merged = applyDirectoryMutations(
      sources,
      this.pendingMutations,
      this.combinedReadWatermarks(),
      { sourceKeysByRef: this.sourceKeysByRef },
    )
    const reconciled = reconcileDirectorySources(this.snapshot.sources, merged)
    const baselineChanged = !this.baselineReady
    this.pendingMutations = []
    this.baselineReady = true
    if (baselineChanged || reconciled !== this.snapshot.sources) this.commit([...reconciled])
  }

  applySyncAccessProjections(projections: readonly ChatSyncProjection[]): void {
    let changed = false
    for (const { sourceKey, reset } of projections) {
      if (!reset) continue
      if (reset === 'recheck' || reset === 'restricted') {
        if (this.blockedPreviewAccess.get(sourceKey) !== reset) {
          this.blockedPreviewAccess.set(sourceKey, reset)
          changed = true
        }
      } else if (this.blockedPreviewAccess.delete(sourceKey)) {
        changed = true
      }
    }
    if (changed && this.snapshot.sources.length > 0) this.commit([...this.snapshot.sources])
  }

  private commit(sources: ArkmeSourceItem[]): void {
    if (this.blockedPreviewAccess.size > 0) {
      sources = sources.map(source => (
        this.blockedPreviewAccess.has(directorySourceIdentity(source))
          ? stripUnverifiedClearedChatPreview(source)
          : source
      ))
    }
    if (this.snapshot.baselineReady !== this.baselineReady || this.snapshot.isRefreshing !== this.isRefreshing
      || (this.snapshot.sources.length === 0) !== (sources.length === 0)) {
      homeTourDiagnostic('directory-state-change', {
        accountKey: this.accountScopeKey, generation: this.generation,
        previousReady: this.snapshot.baselineReady, baselineReady: this.baselineReady,
        previousRefreshing: this.snapshot.isRefreshing, isRefreshing: this.isRefreshing,
        previousCount: this.snapshot.sources.length, sourceCount: sources.length,
      })
    }
    const sameSources = sources.length === this.snapshot.sources.length
      && sources.every((source, index) => source === this.snapshot.sources[index])
    if (!sameSources) {
      const currentVisibility = this.projection?.visibility ?? this.localVisibility
      const oldVisibility = this.snapshot.projection?.visibility ?? currentVisibility
      const previousByKey = new Map(this.snapshot.sources.map(source => [directorySourceIdentity(source), source]))
      let visibility: Map<string, NonNullable<ArkmeSourceList['projection']>['visibility'][number]> | undefined
      let previousVisibility: typeof visibility
      for (const source of sources) {
        const previous = previousByKey.get(directorySourceIdentity(source))
        if (previous === undefined || previous.kind !== source.kind || previous.sourceRef === source.sourceRef) continue
        visibility ??= new Map(currentVisibility.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
        previousVisibility ??= new Map(oldVisibility.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
        const oldKey = `source:${previous.sourceRef}`
        const newKey = `source:${source.sourceRef}`
        const confirmed = previousVisibility.get(oldKey)
        // sourceRef includes message activity, so a new message rotates it without changing conversation identity.
        // Retain its confirmed visibility until an explicit current-ref receipt overrides it; never infer "visible".
        if (!visibility.has(newKey) && confirmed !== undefined) visibility.set(newKey, { ...confirmed, entryRef: source.sourceRef })
        visibility.delete(oldKey)
      }
      if (visibility !== undefined) {
        if (this.projection === undefined) this.localVisibility = [...visibility.values()]
        else this.projection = { ...this.projection, visibility: [...visibility.values()] }
      }
    }
    this.snapshot = {
      ...(this.projection === undefined ? {} : { projection: this.projection }),
      ...(this.rootReadError === undefined ? {} : { rootReadError: this.rootReadError }),
      revision: this.snapshot.revision + 1,
      sources: sameSources ? this.snapshot.sources : [...sources],
      baselineReady: this.baselineReady,
      isRefreshing: this.isRefreshing,
    }
    for (const listener of this.listeners) listener()
  }

  upsert(source: ArkmeSourceItem, sourceKey?: string, options?: { restoreRemoved?: boolean }): void {
    this.upsertMany([{ source, ...(sourceKey === undefined ? {} : { sourceKey }) }], options)
  }

  upsertMany(
    updates: Array<ArkmeSourceItem | ArkmeChatDirectorySourceUpdate>,
    options?: { restoreRemoved?: boolean },
  ): void {
    // Team-delegated group sources live exclusively in the team workspace directory, never in the personal root store.
    const personalUpdates = updates.filter(update => sourceUpdate(update).source.accessKind !== 'team_delegation')
    if (personalUpdates.length === 0) return
    const restoreRemoved = options?.restoreRemoved === true
    if (restoreRemoved && personalUpdates.length > 0) {
      const baselineRevision = this.projection?.revision ?? 0
      const restoredIds = new Set<string>()
      for (const update of personalUpdates) {
        const normalized = sourceUpdate(update)
        const id = arkmeSourceIdentityKey(normalized.source)
        restoredIds.add(id)
        this.restoredSourceRevisions.set(id, baselineRevision)
      }
      if (this.projection?.removedSourceKeys?.length) {
        const nextRemoved = this.projection.removedSourceKeys.filter(key => !restoredIds.has(key))
        if (nextRemoved.length !== this.projection.removedSourceKeys.length) {
          this.projection = { ...this.projection, removedSourceKeys: nextRemoved }
        }
      }
      const currentVisibility = this.projection?.visibility ?? this.localVisibility
      const visibility = new Map(currentVisibility.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
      let visibilityChanged = false
      for (const update of personalUpdates) {
        const entryRef = sourceUpdate(update).source.sourceRef
        const key = `source:${entryRef}`
        if (visibility.get(key)?.hidden === true) {
          visibility.set(key, { entryKind: 'source', entryRef, hidden: false })
          visibilityChanged = true
        }
      }
      if (visibilityChanged) {
        if (this.projection === undefined) this.localVisibility = [...visibility.values()]
        else this.projection = { ...this.projection, visibility: [...visibility.values()] }
      }
    }
    const removed = restoreRemoved ? new Set<string>() : new Set(this.projection?.removedSourceKeys ?? [])
    const mutations = personalUpdates.filter(update => !removed.has(arkmeSourceIdentityKey(sourceUpdate(update).source))).map(update => {
      const normalized = sourceUpdate(update)
      return {
        type: 'upsert' as const,
        source: normalized.source,
        ...(normalized.sourceKey === undefined ? {} : { sourceKey: normalized.sourceKey }),
        ...(restoreRemoved ? { restoreRemoved: true } : {}),
      }
    })
    if (mutations.length === 0) return
    if (!this.baselineReady) {
      this.pendingMutations.push(...mutations)
      return
    }
    this.commit(applyDirectoryMutations(
      this.snapshot.sources,
      mutations,
      this.combinedReadWatermarks(),
      { sourceKeysByRef: this.sourceKeysByRef },
    ))
  }

  unreadCount(sourceRef: string): number {
    const indexes = { sourceKeysByRef: new Map(this.sourceKeysByRef) }
    const sources = applyDirectoryMutations(this.snapshot.sources, this.pendingMutations, this.combinedReadWatermarks(), indexes)
    const identity = identityForSource(indexes, sourceRef)
    return sources.find(item => identityForSource(indexes, item.sourceRef) === identity)?.unreadCount ?? 0
  }

  totalUnreadCount(options: { excludeMuted?: boolean } = {}): number {
    const sources = applyDirectoryMutations(
      this.snapshot.sources,
      this.pendingMutations,
      this.combinedReadWatermarks(),
      { sourceKeysByRef: new Map(this.sourceKeysByRef) },
    )
    return sources.reduce((sum, source) => options.excludeMuted === true && source.isMuted === true
      ? sum
      : sum + normalizedCount(source.unreadCount), 0)
  }

  private retainBotVisibility(previousBots: import('../types.js').ArkmeBotSummary[], bots: import('../types.js').ArkmeBotSummary[]): void {
    const nextByKey = new Map(bots.map(bot => [bot.directoryKey || bot.botRef, bot]))
    let visibility: Map<string, NonNullable<ArkmeSourceList['projection']>['visibility'][number]> | undefined
    for (const previous of previousBots) {
      const next = nextByKey.get(previous.directoryKey || previous.botRef)
      if (next === undefined || next.botRef === previous.botRef) continue
      visibility ??= new Map((this.projection?.visibility ?? this.localVisibility).map(item => [`${item.entryKind}:${item.entryRef}`, item]))
      const oldKey = `bot:${previous.botRef}`, newKey = `bot:${next.botRef}`
      const confirmed = visibility.get(oldKey)
      if (confirmed !== undefined && !visibility.has(newKey)) visibility.set(newKey, { ...confirmed, entryRef: next.botRef })
      visibility.delete(oldKey)
    }
    if (visibility === undefined) return
    if (this.projection === undefined) this.localVisibility = [...visibility.values()]
    else this.projection = { ...this.projection, visibility: [...visibility.values()] }
  }

  updateBots(update: import('../types.js').ArkmeBotSummary[] | ((current: import('../types.js').ArkmeBotSummary[]) => import('../types.js').ArkmeBotSummary[])): void {
    const current = this.projection?.bots ?? this.localBots
    const next = mergeBotDirectorySnapshots([], typeof update === 'function' ? update(current) : update, this.projection?.removedBotRefs)
    if (JSON.stringify(next) === JSON.stringify(current)) return
    this.retainBotVisibility(current, next)
    if (this.projection === undefined) this.localBots = next
    else this.projection = { ...this.projection, bots: next }
    this.commit(this.snapshot.sources)
  }

  hydrateVisibility(items: import('../types.js').ArkmeConversationDirectoryVisibilityItem[]): void {
    const current = this.projection?.visibility ?? this.localVisibility
    const visibility = new Map(current.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
    for (const item of items) if (!visibility.has(`${item.entryKind}:${item.entryRef}`)) visibility.set(`${item.entryKind}:${item.entryRef}`, item)
    if (visibility.size === current.length) return
    if (this.projection === undefined) this.localVisibility = [...visibility.values()]
    else this.projection = { ...this.projection, visibility: [...visibility.values()] }
    this.commit(this.snapshot.sources)
  }

  confirmVisibility(entryKind: 'source' | 'bot', entryRef: string, hidden: boolean): void {
    if (entryKind === 'source' && hidden) {
      const matched = this.snapshot.sources.find(source => source.sourceRef === entryRef)
      const id = matched ? arkmeSourceIdentityKey(matched) : this.sourceKeysByRef.get(entryRef) ?? entryRef
      this.restoredSourceRevisions.delete(id)
    }
    const current = this.projection?.visibility ?? this.localVisibility
    const key = `${entryKind}:${entryRef}`
    const visibility = new Map(current.map(item => [`${item.entryKind}:${item.entryRef}`, item]))
    if (visibility.get(key)?.hidden === hidden) return
    visibility.set(key, { entryKind, entryRef, hidden })
    if (this.projection === undefined) this.localVisibility = [...visibility.values()]
    else this.projection = { ...this.projection, visibility: [...visibility.values()] }
    this.commit(this.snapshot.sources)
  }

  totalBadgeUnreadCount(accountScope?: string): number {
    const snapshot = this.getConversationSnapshot()
    return accountScope !== undefined && accountScope !== snapshot.accountScope ? 0 : snapshot.badgeCount
  }

  markReadOptimistic(
    source: ArkmeSourceItem,
    sourceKey: string | undefined,
    effectiveReadSequence: number,
    seedSources: readonly ArkmeSourceItem[] = [],
    newlyRead?: number,
  ): boolean {
    if (source.accessKind === 'team_delegation') {
      // Never inject a delegated team-group row into the personal directory; only mirror optimistic
      // read onto an already-present personal dual-membership row when the read cursor covers the
      // personal row's full known frontier (partial delegated newlyRead counts belong to the team scope).
      const canonicalKey = normalizedSourceKey(source.canonicalChatSourceKey)
      if (canonicalKey === undefined) return false
      const existingPersonal = this.snapshot.sources.find(item =>
        item.accessKind !== 'team_delegation' && arkmeSourceIdentityKey(item) === canonicalKey,
      )
      if (existingPersonal === undefined) return false
      const personalFrontier = normalizedSequence(existingPersonal.latestSequence)
      if (personalFrontier <= 0 || effectiveReadSequence < personalFrontier) return false
      return this.markReadOptimistic(existingPersonal, existingPersonal.sourceKey ?? canonicalKey, effectiveReadSequence, [])
    }
    const target = this.normalizedReadTarget(source.sourceRef, sourceKey ?? source.sourceKey, effectiveReadSequence)
    if (target === undefined) return false
    const indexes = { sourceKeysByRef: this.sourceKeysByRef }
    const identity = identityForSource(indexes, target.sourceRef, target.sourceKey)
    const sourceIndex = findSourceIndex(this.snapshot.sources, indexes, target.sourceRef, target.sourceKey)
    const seedSourceIndex = sourceIndex < 0 ? findSourceIndex(seedSources, indexes, target.sourceRef, target.sourceKey) : -1
    const currentSource = sourceIndex >= 0
      ? this.snapshot.sources[sourceIndex]
      : seedSourceIndex >= 0 ? seedSources[seedSourceIndex] : source
    if (!currentSource) return false
    const frontier = normalizedSequence(currentSource.latestSequence)
    const existing = this.optimisticReadWatermarks.get(identity)
    const previous = this.optimisticUnreadBackups.get(identity)
    const backup = previous && previous.latestSequence === currentSource.latestSequence && previous.readSequence === currentSource.readSequence
      ? previous : { unreadCount: normalizedCount(currentSource.unreadCount), hasUnreadMention: currentSource.hasUnreadMention,
          unreadMentionKind: currentSource.unreadMentionKind,
          latestSequence: currentSource.latestSequence, readSequence: currentSource.readSequence }
    if (existing && existing.effectiveReadSequence >= effectiveReadSequence) return false
    const unreadCount = frontier <= effectiveReadSequence ? 0
      : newlyRead !== undefined && newlyRead > 0 && newlyRead < backup.unreadCount ? backup.unreadCount - newlyRead : undefined
    if (unreadCount === undefined || unreadCount >= currentSource.unreadCount && currentSource.hasUnreadMention !== true) return false
    this.optimisticUnreadBackups.set(identity, backup)
    this.optimisticReadWatermarks.set(identity, { effectiveReadSequence, unreadCount, latestSequence: frontier, optimistic: true })
    const sources = sourceIndex >= 0
      ? this.snapshot.sources
      : seedSources.length > 0 ? [...seedSources] : [source, ...this.snapshot.sources]
    this.commit(applyDirectoryMutations(
      sources,
      [],
      this.combinedReadWatermarks(),
      { sourceKeysByRef: this.sourceKeysByRef },
    ))
    return true
  }

  hasOptimisticRead(sourceRef: string, sourceKey: string | undefined, effectiveReadSequence: number): boolean {
    const target = this.normalizedReadTarget(sourceRef, sourceKey, effectiveReadSequence)
    if (target === undefined) return false
    const identity = identityForSource({ sourceKeysByRef: this.sourceKeysByRef }, target.sourceRef, target.sourceKey)
    const watermark = this.optimisticReadWatermarks.get(identity)
    return watermark !== undefined && watermark.effectiveReadSequence >= target.effectiveReadSequence
  }

  rejectOptimisticRead(
    sourceRef: string,
    sourceKey: string | undefined,
    effectiveReadSequence: number,
    options?: { delegated?: boolean | undefined },
  ): boolean {
    const indexes = { sourceKeysByRef: this.sourceKeysByRef }
    let identity: string
    let normalizedSequenceValue: number
    if (options?.delegated === true) {
      const canonicalKey = normalizedSourceKey(sourceKey)
      normalizedSequenceValue = normalizedSequence(effectiveReadSequence)
      if (canonicalKey === undefined || normalizedSequenceValue <= 0) return false
      identity = canonicalKey
    } else {
      const target = this.normalizedReadTarget(sourceRef, sourceKey, effectiveReadSequence)
      if (target === undefined) return false
      identity = identityForSource(indexes, target.sourceRef, target.sourceKey)
      normalizedSequenceValue = target.effectiveReadSequence
    }
    const optimistic = this.optimisticReadWatermarks.get(identity)
    if (optimistic === undefined || optimistic.effectiveReadSequence > normalizedSequenceValue) return false
    this.optimisticReadWatermarks.delete(identity)
    const backup = this.optimisticUnreadBackups.get(identity)
    this.optimisticUnreadBackups.delete(identity)
    const sources = this.snapshot.sources.map(source => {
      if (backup === undefined) return source
      if (identityForSource(indexes, source.sourceRef, source.sourceKey) !== identity) return source
      if (source.latestSequence !== backup.latestSequence || source.readSequence !== backup.readSequence) return source
      const restored = { ...source, unreadCount: backup.unreadCount, unreadMentionKind: backup.unreadMentionKind }
      if (backup.hasUnreadMention === undefined) delete restored.hasUnreadMention
      else restored.hasUnreadMention = backup.hasUnreadMention
      return projectSourceAttention(restored)
    })
    this.commit(applyDirectoryMutations(
      sources,
      [],
      this.combinedReadWatermarks(),
      { sourceKeysByRef: this.sourceKeysByRef },
    ))
    return true
  }

  updateReadAck(
    sourceRef: string,
    sourceKey: string | undefined,
    effectiveReadSequence: number,
    unreadCount: number,
    latestSequence?: number,
    mention?: ArkmeSourceReadResult['mention'],
    options?: { delegated?: boolean | undefined },
  ): void {
    const delegated = options?.delegated === true
    if (delegated) {
      const canonicalKey = normalizedSourceKey(sourceKey)
      if (canonicalKey === undefined) return
      const coversFullFrontier = normalizedCount(unreadCount) === 0
        && (latestSequence === undefined || normalizedSequence(effectiveReadSequence) >= normalizedSequence(latestSequence))
      if (!coversFullFrontier) {
        // Delegated partial-read ACK carries the team scope's unreadCount/mention, which can differ from
        // personal visibility/mention scope. Advance only the shared readSequence on an existing personal row
        // (and zero it only if its own known frontier is covered); never write delegated partial counts here.
        const readSeq = normalizedSequence(effectiveReadSequence)
        if (readSeq <= 0) return
        const indexes = { sourceKeysByRef: this.sourceKeysByRef }
        let changed = false
        const sources = this.snapshot.sources.map(item => {
          if (item.accessKind === 'team_delegation') return item
          if (identityForSource(indexes, item.sourceRef, item.sourceKey) !== canonicalKey) return item
          const currentRead = normalizedSequence(item.readSequence)
          const itemLatest = normalizedSequence(item.latestSequence)
          if (readSeq <= currentRead) return item
          changed = true
          if (itemLatest > 0 && readSeq >= itemLatest) {
            return projectSourceAttention({
              ...item,
              readSequence: readSeq,
              unreadCount: 0,
              hasUnreadMention: false,
              unreadMentionKind: undefined,
            }, 0)
          }
          return { ...item, readSequence: readSeq }
        })
        const optimistic = this.optimisticReadWatermarks.get(canonicalKey)
        if (optimistic !== undefined && readSeq >= optimistic.effectiveReadSequence) {
          this.optimisticReadWatermarks.delete(canonicalKey)
          this.optimisticUnreadBackups.delete(canonicalKey)
        }
        if (changed) this.commit(sources)
        return
      }
    }
    const mutation = {
      type: 'read-ack' as const,
      ...(mention ? { mention } : {}),
      ...(delegated ? { delegated: true } : {}),
      sourceRef,
      ...(sourceKey === undefined ? {} : { sourceKey }),
      effectiveReadSequence,
      unreadCount,
      ...(latestSequence === undefined ? {} : { latestSequence }),
    }
    if (!this.baselineReady) {
      this.pendingMutations.push(mutation)
      recordReadWatermark(this.readWatermarks, { sourceKeysByRef: this.sourceKeysByRef }, mutation)
      this.clearOptimisticRead(mutation)
      if (this.snapshot.sources.length > 0) {
        this.commit(applyDirectoryMutations(
          this.sourcesWithReadAckUnread(mutation),
          [],
          this.combinedReadWatermarks(),
          { sourceKeysByRef: this.sourceKeysByRef },
        ))
      }
      return
    }
    recordReadWatermark(this.readWatermarks, { sourceKeysByRef: this.sourceKeysByRef }, mutation)
    this.clearOptimisticRead(mutation)
    const sources = applyDirectoryMutations(
      this.sourcesWithReadAckUnread(mutation),
      [],
      this.combinedReadWatermarks(),
      { sourceKeysByRef: this.sourceKeysByRef },
    )
    const identity = identityForSource({ sourceKeysByRef: this.sourceKeysByRef }, sourceRef, sourceKey)
    if (sources.find(item => identityForSource({ sourceKeysByRef: this.sourceKeysByRef }, item.sourceRef) === identity) === undefined) return
    this.commit(sources)
  }

  clear(): void {
    homeTourDiagnostic('directory-clear', { accountKey: this.accountScopeKey, generation: this.generation, baselineReady: this.baselineReady })
    this.projection = undefined
    this.generation += 1
    this.preparation = undefined
    this.refreshInFlight = undefined
    this.refreshedAtMillis = 0
    this.baselineReady = false
    this.isRefreshing = false
    this.rootReadError = undefined
    this.pendingMutations = []
    this.readWatermarks.clear()
    this.optimisticReadWatermarks.clear()
    this.optimisticUnreadBackups.clear()
    this.sourceKeysByRef.clear()
    this.restoredSourceRevisions.clear()
    this.blockedPreviewAccess.clear()
    if (this.snapshot.sources.length > 0 || this.snapshot.baselineReady || this.snapshot.isRefreshing || this.snapshot.rootReadError !== undefined) this.commit([])
  }

  private setRefreshing(isRefreshing: boolean): void {
    if (this.isRefreshing === isRefreshing && this.snapshot.rootReadError === this.rootReadError) return
    this.isRefreshing = isRefreshing
    this.commit(this.snapshot.sources)
  }

  private combinedReadWatermarks(): Map<string, ArkmeChatReadWatermark> {
    const combined = new Map<string, ArkmeChatReadWatermark>()
    for (const [key, watermark] of this.readWatermarks) mergeReadWatermark(combined, key, watermark)
    for (const [key, watermark] of this.optimisticReadWatermarks) mergeReadWatermark(combined, key, watermark)
    return combined
  }

  private normalizedReadTarget(
    sourceRef: string,
    sourceKey: string | undefined,
    effectiveReadSequence: number,
  ): ArkmeChatReadTarget | undefined {
    const normalizedSourceRef = sourceRef.trim()
    const normalizedSequenceValue = normalizedSequence(effectiveReadSequence)
    if (normalizedSourceRef === '' || normalizedSequenceValue <= 0) return undefined
    const normalizedSourceKeyValue = normalizedSourceKey(sourceKey)
    rememberSourceKey({ sourceKeysByRef: this.sourceKeysByRef }, normalizedSourceRef, normalizedSourceKeyValue)
    return {
      sourceRef: normalizedSourceRef,
      ...(normalizedSourceKeyValue === undefined ? {} : { sourceKey: normalizedSourceKeyValue }),
      effectiveReadSequence: normalizedSequenceValue,
    }
  }

  private clearOptimisticRead(target: DirectoryReadAck): void {
    const identity = identityForSource({ sourceKeysByRef: this.sourceKeysByRef }, target.sourceRef, target.sourceKey)
    const optimistic = this.optimisticReadWatermarks.get(identity)
    if (optimistic === undefined) return
    if (optimistic.effectiveReadSequence > target.effectiveReadSequence) {
      // The remaining unseen count can shrink while the optimistic frontier stays unchanged.
      if (target.latestSequence === optimistic.latestSequence
        && target.effectiveReadSequence >= (this.readWatermarks.get(identity)?.effectiveReadSequence ?? 0)) {
        const unreadCount = normalizedCount(target.unreadCount)
        const mention = target.mention ?? this.optimisticUnreadBackups.get(identity)
        this.optimisticUnreadBackups.set(identity, { unreadCount, latestSequence: target.latestSequence,
          readSequence: target.effectiveReadSequence, hasUnreadMention: unreadCount > 0 && mention?.hasUnreadMention === true,
          unreadMentionKind: unreadCount > 0 ? mention?.unreadMentionKind : undefined })
      }
      return
    }
    this.optimisticReadWatermarks.delete(identity)
    this.optimisticUnreadBackups.delete(identity)
  }

  private sourcesWithReadAckUnread(target: DirectoryReadAck): ArkmeSourceItem[] {
    const indexes = { sourceKeysByRef: this.sourceKeysByRef }
    const identity = identityForSource(indexes, target.sourceRef, target.sourceKey)
    return this.snapshot.sources.map(source => {
      if (identityForSource(indexes, source.sourceRef, source.sourceKey) !== identity) return source
      const watermark = this.readWatermarks.get(identity)
      if (watermark && (watermark.effectiveReadSequence > target.effectiveReadSequence
        || watermark.effectiveReadSequence === target.effectiveReadSequence && (watermark.latestSequence ?? 0) > (target.latestSequence ?? target.effectiveReadSequence))) return source
      return applyReadAckProjection(source, target)
    })
  }
}

export const arkmeChatDirectory = new ArkmeChatDirectoryStore({
  prepareLoad: async () => { await reconcileArkmeProviderInstance({ allowSeeded: true }) },
})

let lastDirectorySelfPrivacyRevision = typeof arkmeUi.getSelfPrivacyRevision === 'function' ? arkmeUi.getSelfPrivacyRevision() : 0
if (typeof arkmeUi.subscribe === 'function') {
  arkmeUi.subscribe(() => {
    if (typeof arkmeUi.getSelfPrivacyRevision !== 'function') return
    const nextRevision = arkmeUi.getSelfPrivacyRevision()
    if (nextRevision === lastDirectorySelfPrivacyRevision) return
    lastDirectorySelfPrivacyRevision = nextRevision
    arkmeChatDirectory.invalidateRoot()
    arkmeChatDirectory.clearSendToSelfPreview()
  })
}

export interface ArkmeChatTimelineDeltaSnapshot {
  revision: number
  itemsBySourceKey: Record<string, import('../types.js').ArkmeTimelineItem[]>
}

export interface ArkmeChatTimelineSourceDeltaSnapshot {
  revision: number
  localCacheRevision?: number
  syncReset?: { access: NonNullable<ChatSyncProjection['reset']> }
  syncChanges?: ReadonlyMap<string, ChatSyncProjection['changes'][number]>
  syncChangeBytes?: number
  items: import('../types.js').ArkmeTimelineItem[]
  removedItemKeys: string[]
  invalidationRevision: number
  /** Incremented only on whole-conversation invalidation/reset/overflow (not per-item timeline changes). */
  fullInvalidationRevision?: number
  windowMutationRevision: number
  latestSequence?: number
}

const EMPTY_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
}
const MAX_SCOPED_REALTIME_SOURCES = 256
const MAX_TIMELINE_REMOVED_ITEM_KEYS = 512
const MAX_TIMELINE_CHANGE_CURSORS = MAX_TIMELINE_REMOVED_ITEM_KEYS * 2
// The server can send 1,000 terminal identities in one manifest page.
const MAX_COMMITTED_SYNC_CHANGES = 2048
const MAX_COMMITTED_SYNC_BYTES = 8 * 1024 * 1024

type ArkmeChatTimelineChangeKind = 'deleted' | 'recovered' | 'reedited' | 'extended'

interface ArkmeChatTimelineChangeCursor {
  changeVersion: number
  changeKind: ArkmeChatTimelineChangeKind
  relationTerminal: boolean
}

function retainNewestMapEntries<Value>(map: Map<string, Value>): void {
  while (map.size > MAX_SCOPED_REALTIME_SOURCES) {
    const oldest = map.keys().next().value as string | undefined
    if (oldest === undefined) return
    map.delete(oldest)
  }
}

const RESTRICTED_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
  syncReset: { access: 'restricted' },
}
const RECHECK_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
  syncReset: { access: 'recheck' },
}

export class ArkmeChatTimelineDeltaStore {
  private snapshot: ArkmeChatTimelineDeltaSnapshot = { revision: 0, itemsBySourceKey: {} }
  private readonly sourceSnapshots = new Map<string, ArkmeChatTimelineSourceDeltaSnapshot>()
  private readonly persistedAccessBySource = new Map<string, 'restricted' | 'recheck'>()
  private readonly syncBodySizes = new WeakMap<object, number>()
  private readonly changeCursorsBySource = new Map<string, Map<string, ArkmeChatTimelineChangeCursor>>()
  private accountScopeKey: string | undefined
  private readonly listeners = new Set<() => void>()
  readonly getSnapshot = (): ArkmeChatTimelineDeltaSnapshot => this.snapshot
  readonly getSnapshotForSource = (sourceKey: string): ArkmeChatTimelineSourceDeltaSnapshot => {
    const persisted = this.persistedAccessBySource.get(sourceKey)
    const existing = this.sourceSnapshots.get(sourceKey)
    if (persisted !== undefined) {
      if (existing !== undefined && existing.syncReset?.access === persisted && existing.items.length === 0) {
        return existing
      }
      return persisted === 'restricted' ? RESTRICTED_CHAT_TIMELINE_SOURCE_DELTA : RECHECK_CHAT_TIMELINE_SOURCE_DELTA
    }
    return existing ?? EMPTY_CHAT_TIMELINE_SOURCE_DELTA
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getItemChangeVersion(sourceKey: string, timelineItemKey: string): number {
    const normalizedSource = sourceKey.trim()
    const normalizedItem = timelineItemKey.trim()
    if (normalizedSource === '' || normalizedItem === '') return 0
    const cursor = this.changeCursorsBySource.get(normalizedSource)?.get(normalizedItem)
    if (cursor === undefined || cursor.changeKind === 'deleted') return 0
    return cursor.changeVersion
  }
  activateAccount(scope: ArkmeClientAccountScope): void {
    const normalized = clientAccountScopeKey(scope)
    if (normalized === this.accountScopeKey) return
    this.accountScopeKey = normalized
    const hadScopedSnapshots = this.sourceSnapshots.size > 0 || this.persistedAccessBySource.size > 0
    this.sourceSnapshots.clear()
    this.persistedAccessBySource.clear()
    this.changeCursorsBySource.clear()
    if (!hadScopedSnapshots && Object.keys(this.snapshot.itemsBySourceKey).length === 0) return
    this.snapshot = { revision: this.snapshot.revision + 1, itemsBySourceKey: {} }
    for (const listener of this.listeners) listener()
  }
  invalidateWindows(sourceKeys: readonly string[]): void {
    for (const sourceKey of new Set([...this.sourceSnapshots.keys(), ...sourceKeys])) {
      if (!sourceKey) continue
      const previous = this.getSnapshotForSource(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...previous,
        revision: previous.revision + 1,
        invalidationRevision: previous.invalidationRevision + 1,
        fullInvalidationRevision: (previous.fullInvalidationRevision ?? 0) + 1,
        windowMutationRevision: previous.windowMutationRevision + 1,
      })
    }
    retainNewestMapEntries(this.sourceSnapshots)
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  applySyncProjections(projections: readonly ChatSyncProjection[]): void {
    for (const { sourceKey, reset, changes } of projections) {
      const previous = this.getSnapshotForSource(sourceKey)
      if (reset === 'restricted' || reset === 'recheck') {
        this.persistedAccessBySource.set(sourceKey, reset)
      } else if (reset === 'accessible') {
        this.persistedAccessBySource.delete(sourceKey)
      }
      const persisted = this.persistedAccessBySource.get(sourceKey)
      const next = new Map(reset ? undefined : previous.syncChanges)
      const removed = new Set(reset ? [] : previous.removedItemKeys)
      let removedChanged = false
      let visibilityChanged = false
      for (const change of changes) {
        const old = next.get(change.itemKey)
        // Personal-deletion tombstones (`!change.item`) must unconditionally supersede older body projections;
        // restored hydrated bodies (`change.item`) supersede a zero-revision personal-deletion tombstone.
        if (old && change.item && !(old.revision === 0 && !old.item) && old.revision > change.revision) continue
        if (change.item) {
          if (removed.delete(change.itemKey)) {
            removedChanged = true
            visibilityChanged = true
          }
          if (old && !old.item) visibilityChanged = true
        }
        next.delete(change.itemKey)
        next.set(change.itemKey, change)
      }
      let overflow = false
      while (next.size > MAX_COMMITTED_SYNC_CHANGES) {
        const oldestBody = [...next].find(([, change]) => change.item)?.[0]
        next.delete(oldestBody ?? next.keys().next().value!)
        overflow = true
      }
      let bytes = 0
      for (const { item } of next.values()) {
        if (!item) continue
        let size = this.syncBodySizes.get(item)
        if (size === undefined) {
          size = JSON.stringify(item).length * 2
          this.syncBodySizes.set(item, size)
        }
        bytes += size
      }
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...previous,
        syncChanges: next,
        syncChangeBytes: bytes,
        ...(removedChanged ? { removedItemKeys: [...removed] } : {}),
        ...(overflow || reset === 'recheck' || reset === 'restricted' || visibilityChanged
          ? {
            revision: previous.revision + 1,
            invalidationRevision: previous.invalidationRevision + 1,
            ...(reset === 'recheck' || reset === 'restricted'
              ? { fullInvalidationRevision: (previous.fullInvalidationRevision ?? 0) + 1 }
              : {}),
            windowMutationRevision: previous.windowMutationRevision + 1,
          }
          : {}),
        ...(reset
          ? { syncReset: { access: reset }, items: [], removedItemKeys: [] }
          : persisted !== undefined
            ? { syncReset: { access: persisted }, items: [] }
            : {}),
      })
      if (reset) this.changeCursorsBySource.delete(sourceKey)
    }
    retainNewestMapEntries(this.sourceSnapshots)
    let bytes = [...this.sourceSnapshots.values()].reduce((sum, source) => sum + (source.syncChangeBytes ?? 0), 0)
    for (const [key, source] of this.sourceSnapshots) {
      if (bytes <= MAX_COMMITTED_SYNC_BYTES) break
      if (!source.syncChangeBytes || !source.syncChanges) continue
      const tombstones = new Map([...source.syncChanges].filter(([, change]) => !change.item))
      this.sourceSnapshots.set(key, {
        ...source,
        syncChanges: tombstones,
        syncChangeBytes: 0,
        revision: source.revision + 1,
        invalidationRevision: source.invalidationRevision + 1,
        windowMutationRevision: source.windowMutationRevision + 1,
      })
      bytes -= source.syncChangeBytes
    }
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  localCacheUpdated(sourceKeys: readonly string[]): void {
    for (const sourceKey of new Set(sourceKeys.slice(0, 50))) {
      if (!sourceKey) continue
      const previous = this.getSnapshotForSource(sourceKey)
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, { ...previous, localCacheRevision: (previous.localCacheRevision ?? 0) + 1 })
    }
    retainNewestMapEntries(this.sourceSnapshots)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  publish(updates: Array<{
    source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'latestSequence'>
    items: import('../types.js').ArkmeTimelineItem[]
  }>): void {
    if (updates.length === 0) {
      this.sourceSnapshots.clear()
      this.changeCursorsBySource.clear()
    }
    for (const update of updates) {
      const sourceKey = arkmeChatSourceIdentityKey(update.source)
      if (this.persistedAccessBySource.has(sourceKey)) continue
      const previous = this.sourceSnapshots.get(sourceKey)
      if (previous?.syncReset?.access === 'restricted' || previous?.syncReset?.access === 'recheck') continue
      const removedItemKeys = previous?.removedItemKeys ?? []
      const removedItemKeySet = new Set(removedItemKeys)
      const visibleItems = update.items.filter(item => !removedItemKeySet.has(item.timelineItemKey ?? ''))
      if (previous !== undefined && previous.latestSequence === update.source.latestSequence
        && JSON.stringify(previous.items) === JSON.stringify(visibleItems)
        && JSON.stringify(previous.removedItemKeys) === JSON.stringify(removedItemKeys)) continue
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...(previous?.syncReset ? { syncReset: previous.syncReset } : {}),
        ...(previous?.syncChanges ? { syncChanges: previous.syncChanges, syncChangeBytes: previous.syncChangeBytes ?? 0 } : {}),
        revision: (previous?.revision ?? 0) + 1,
        ...(previous?.localCacheRevision ? { localCacheRevision: previous.localCacheRevision } : {}),
        items: [...visibleItems],
        removedItemKeys,
        invalidationRevision: previous?.invalidationRevision ?? 0,
        ...(previous?.fullInvalidationRevision ? { fullInvalidationRevision: previous.fullInvalidationRevision } : {}),
        windowMutationRevision: previous?.windowMutationRevision ?? 0,
        ...(update.source.latestSequence === undefined ? {} : { latestSequence: update.source.latestSequence }),
      })
    }
    retainNewestMapEntries(this.sourceSnapshots)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = {
      revision: this.snapshot.revision + 1,
      itemsBySourceKey: Object.fromEntries(updates.map(update => {
        const sourceKey = arkmeChatSourceIdentityKey(update.source)
        return [sourceKey, [...(this.sourceSnapshots.get(sourceKey)?.items ?? [])]]
      })),
    }
    for (const listener of this.listeners) listener()
  }

  applyTimelineChange(change: {
    sourceKey: string
    timelineItemKey: string
    changeKind: ArkmeChatTimelineChangeKind
    changeVersion: number
    relationTerminal: boolean
    throughSequence: number
  }): boolean {
    const sourceKey = change.sourceKey.trim()
    const timelineItemKey = change.timelineItemKey.trim()
    if (sourceKey === '' || timelineItemKey === ''
      || !Number.isSafeInteger(change.changeVersion) || change.changeVersion <= 0) return false
    if (this.persistedAccessBySource.has(sourceKey)) return false
    const previous = this.sourceSnapshots.get(sourceKey) ?? EMPTY_CHAT_TIMELINE_SOURCE_DELTA
    const cursors = this.changeCursorsBySource.get(sourceKey) ?? new Map<string, ArkmeChatTimelineChangeCursor>()
    const previousCursor = cursors.get(timelineItemKey)
    if (!this.shouldApplyTimelineChange(
      previousCursor, change.changeVersion, change.changeKind, change.relationTerminal,
    )) return false
    const removed = new Set(previous.removedItemKeys)
    if (change.changeKind === 'deleted') removed.add(timelineItemKey)
    else if (change.changeKind === 'recovered') removed.delete(timelineItemKey)
    const boundedRemovedItemKeys = [...removed].slice(-MAX_TIMELINE_REMOVED_ITEM_KEYS)
    const boundedRemovedItemKeySet = new Set(boundedRemovedItemKeys)
    let nextSyncChanges = previous.syncChanges
    let nextSyncChangeBytes = previous.syncChangeBytes
    if ((change.changeKind === 'deleted' || change.relationTerminal) && previous.syncChanges?.has(timelineItemKey)) {
      const pruned = new Map(previous.syncChanges)
      const deletedEntry = pruned.get(timelineItemKey)
      pruned.delete(timelineItemKey)
      nextSyncChanges = pruned
      if (deletedEntry?.item && nextSyncChangeBytes !== undefined) {
        const itemSize = this.syncBodySizes.get(deletedEntry.item) ?? 0
        nextSyncChangeBytes = Math.max(0, nextSyncChangeBytes - itemSize)
      }
    }
    cursors.delete(timelineItemKey)
    cursors.set(timelineItemKey, {
      changeVersion: change.changeVersion,
      changeKind: change.changeKind,
      relationTerminal: change.relationTerminal,
    })
    this.retainNewestChangeCursors(cursors, boundedRemovedItemKeySet)
    this.changeCursorsBySource.delete(sourceKey)
    this.changeCursorsBySource.set(sourceKey, cursors)
    this.sourceSnapshots.delete(sourceKey)
    this.sourceSnapshots.set(sourceKey, {
      ...previous,
      ...(nextSyncChanges !== undefined ? { syncChanges: nextSyncChanges } : {}),
      ...(nextSyncChangeBytes !== undefined ? { syncChangeBytes: nextSyncChangeBytes } : {}),
      revision: previous.revision + 1,
      ...(previous.localCacheRevision ? { localCacheRevision: previous.localCacheRevision } : {}),
      items: previous.items.filter(item => !boundedRemovedItemKeySet.has(item.timelineItemKey ?? '')),
      removedItemKeys: boundedRemovedItemKeys,
      invalidationRevision: previous.invalidationRevision
        + (change.changeKind === 'deleted' ? 0 : 1),
      windowMutationRevision: previous.windowMutationRevision + 1,
      latestSequence: Math.max(previous.latestSequence ?? 0, change.throughSequence),
    })
    retainNewestMapEntries(this.sourceSnapshots)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { revision: this.snapshot.revision + 1, itemsBySourceKey: {} }
    for (const listener of this.listeners) listener()
    return true
  }

  private shouldApplyTimelineChange(
    previous: ArkmeChatTimelineChangeCursor | undefined,
    changeVersion: number,
    changeKind: ArkmeChatTimelineChangeKind,
    relationTerminal: boolean,
  ): boolean {
    if (previous?.relationTerminal === true) return false
    if (relationTerminal) return true
    if (previous === undefined) return true
    if (changeKind === previous.changeKind) return changeVersion > previous.changeVersion
    const isRecordLifecyclePair = (changeKind === 'deleted' || changeKind === 'recovered')
      && (previous.changeKind === 'deleted' || previous.changeKind === 'recovered')
    if (!isRecordLifecyclePair) return true
    if (changeVersion !== previous.changeVersion) return changeVersion > previous.changeVersion
    return changeKind === 'deleted'
  }

  private retainNewestChangeCursors(
    cursors: Map<string, ArkmeChatTimelineChangeCursor>,
    removedItemKeys: Set<string>,
  ): void {
    while (cursors.size > MAX_TIMELINE_CHANGE_CURSORS) {
      const oldestNonRemoved = [...cursors.keys()].find(key => !removedItemKeys.has(key))
      if (oldestNonRemoved === undefined) return
      cursors.delete(oldestNonRemoved)
    }
  }

  private retainChangeCursorsForKnownSources(): void {
    for (const sourceKey of this.changeCursorsBySource.keys()) {
      if (!this.sourceSnapshots.has(sourceKey)) this.changeCursorsBySource.delete(sourceKey)
    }
  }
}

export const arkmeChatTimelineDelta = new ArkmeChatTimelineDeltaStore()

export interface ArkmeInterwovenInvalidationSnapshot {
  revision: number
}

export interface ArkmeInterwovenSourceInvalidationSnapshot extends ArkmeInterwovenInvalidationSnapshot {
  windowMutationRevision: number
}

/** Realtime frames are invalidation hints only; interwoven content always comes from its owner read endpoint. */
export class ArkmeInterwovenInvalidationStore {
  private snapshot: ArkmeInterwovenInvalidationSnapshot = { revision: 0 }
  private accountScopeKey: string | undefined
  private nextScopedRevision = 0
  private globalRevision = 0
  private globalWindowMutationRevision = 0
  private readonly sourceRevisions = new Map<string, number>()
  private readonly sourceWindowMutationRevisions = new Map<string, number>()
  private readonly sourceSnapshots = new Map<string, {
    globalRevision: number
    sourceRevision: number
    globalWindowMutationRevision: number
    sourceWindowMutationRevision: number
    snapshot: ArkmeInterwovenSourceInvalidationSnapshot
  }>()
  private readonly groupAccessListeners = new Set<(restricted: ReadonlySet<string>) => void>()
  private readonly restrictedGroups = new Set<string>()
  private readonly directoryListeners = new Set<(peers?: readonly string[], revalidate?: boolean, reason?: string, sourceKey?: string) => void>()
  private readonly listeners = new Set<() => void>()
  readonly getSnapshot = (): ArkmeInterwovenInvalidationSnapshot => this.snapshot
  readonly getSnapshotForSource = (sourceKey: string, canonicalChatSourceKey?:string): ArkmeInterwovenSourceInvalidationSnapshot => {
    const sourceRevision = Math.max(this.sourceRevisions.get(sourceKey) ?? 0, canonicalChatSourceKey ? this.sourceRevisions.get(canonicalChatSourceKey) ?? 0 : 0)
    const sourceWindowMutationRevision = Math.max(
      this.sourceWindowMutationRevisions.get(sourceKey) ?? 0,
      canonicalChatSourceKey ? this.sourceWindowMutationRevisions.get(canonicalChatSourceKey) ?? 0 : 0,
    )
    const cached = this.sourceSnapshots.get(sourceKey)
    if (cached?.globalRevision === this.globalRevision
      && cached.sourceRevision === sourceRevision
      && cached.globalWindowMutationRevision === this.globalWindowMutationRevision
      && cached.sourceWindowMutationRevision === sourceWindowMutationRevision) return cached.snapshot
    const snapshot: ArkmeInterwovenSourceInvalidationSnapshot = {
      revision: Math.max(this.globalRevision, sourceRevision),
      windowMutationRevision: Math.max(this.globalWindowMutationRevision, sourceWindowMutationRevision),
    }
    this.sourceSnapshots.delete(sourceKey)
    this.sourceSnapshots.set(sourceKey, {
      globalRevision: this.globalRevision,
      sourceRevision,
      globalWindowMutationRevision: this.globalWindowMutationRevision,
      sourceWindowMutationRevision,
      snapshot,
    })
    retainNewestMapEntries(this.sourceSnapshots)
    return snapshot
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  activateAccount(scope: ArkmeClientAccountScope): void {
    const normalized = clientAccountScopeKey(scope)
    if (normalized === this.accountScopeKey) return
    this.accountScopeKey = normalized
    this.nextScopedRevision = 0
    this.globalRevision = 0
    this.globalWindowMutationRevision = 0
    this.sourceRevisions.clear()
    this.sourceWindowMutationRevisions.clear()
    this.restrictedGroups.clear()
    this.sourceSnapshots.clear()
    this.snapshot = { revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
    for (const listener of this.directoryListeners) listener(undefined, true, 'account-change')
  }
  subscribeDirectory(listener: (peers?: readonly string[], revalidate?: boolean, reason?: string, sourceKey?: string) => void): () => void {
    this.directoryListeners.add(listener)
    return () => { this.directoryListeners.delete(listener) }
  }
  readonly subscribeGroupAccess = (listener: (restricted: ReadonlySet<string>) => void): (() => void) => {
    this.groupAccessListeners.add(listener)
    listener(this.restrictedGroups)
    return () => { this.groupAccessListeners.delete(listener) }
  }
  applyGroupAccess(projections: readonly ChatSyncProjection[]): void {
    let changed = false
    for (const projection of projections) {
      if (projection.reset === 'restricted' && !this.restrictedGroups.has(projection.sourceKey)) {
        this.restrictedGroups.add(projection.sourceKey)
        if (this.restrictedGroups.size > 20_000) this.restrictedGroups.delete(this.restrictedGroups.values().next().value!)
        changed = true
      } else if (projection.reset === 'accessible' && this.restrictedGroups.delete(projection.sourceKey)) changed = true
    }
    if (changed) for (const listener of this.groupAccessListeners) listener(this.restrictedGroups)
  }
  refreshDirectory(reason: string): void {
    for (const listener of this.directoryListeners) listener(undefined, false, reason)
  }
  invalidate(sourceKey?: string, interactionPeers?: readonly string[], revalidate = false, reason = 'unscoped'): void {
    const isTailSessionDelta = reason === 'session-delta-unscoped' || reason === 'group-session-delta-unscoped'
    if (sourceKey === undefined || sourceKey.trim() === '') {
      const revision = ++this.nextScopedRevision
      this.globalRevision = revision
      if (!isTailSessionDelta) this.globalWindowMutationRevision = revision
      this.sourceSnapshots.clear()
    } else {
      const normalized = sourceKey.trim()
      const revision = ++this.nextScopedRevision
      this.sourceRevisions.delete(normalized)
      this.sourceRevisions.set(normalized, revision)
      if (!isTailSessionDelta) {
        this.sourceWindowMutationRevisions.delete(normalized)
        this.sourceWindowMutationRevisions.set(normalized, revision)
        retainNewestMapEntries(this.sourceWindowMutationRevisions)
      }
      this.sourceSnapshots.delete(normalized)
      retainNewestMapEntries(this.sourceRevisions)
    }
    this.snapshot = { revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
    if (interactionPeers?.length !== 0) {
      for (const listener of this.directoryListeners) {
        if (reason === 'timeline-deleted' || reason === 'timeline-private-deleted') listener(interactionPeers, revalidate, reason, sourceKey)
        else listener(interactionPeers, revalidate, reason)
      }
    }
  }
}

export const arkmeInterwovenInvalidation = new ArkmeInterwovenInvalidationStore()
