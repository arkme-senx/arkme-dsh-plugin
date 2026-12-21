import { arkmeAvatarImages } from './avatar-image-runtime.js'
import type { ArkmeAvatarImageSnapshot } from './avatar-image-store.js'
import type { ArkmeSourceItem, ArkmeAuthSnapshot, ArkmeClientConfig, ArkmeInterwovenMention, ArkmeInterwovenState } from '../types.js'
import type { ArkmeConversationMemoryCache, ArkmeConversationTimelineSnapshot, ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import { arkmeAuthStore } from './auth-store.js'

export interface ConversationWindowContentSnapshot {
  timeline: ArkmeConversationTimelineSnapshot
  avatars?: ArkmeAvatarImageSnapshot[]
  selfAvatarRef?: string
  viewport?: ArkmeConversationViewportSnapshot
  moments?: ArkmeInterwovenMention[]
  interwovenState?: ArkmeInterwovenState
  unreadFallbackGuard?: { readonly through?: number | undefined }
}
export interface ConversationWindowBootstrap {
  version: 1
  accountKey: string
  sourceKey: string
  auth: { status: 'authenticated'; environment: ArkmeAuthSnapshot['environment']; userId: number }
  config?: ArkmeClientConfig
  unreadFallbackGuard?: { readonly through?: number | undefined }
  content?: ConversationWindowContentSnapshot
}
let provider: {
  accountKey: string
  read(sourceKey: string): ConversationWindowContentSnapshot | undefined
  readGuard?: ((sourceKey: string) => { readonly through?: number | undefined } | undefined) | undefined
} | undefined

/** The surface remains the cache owner; opening a window only copies its current projection. */
export function registerConversationWindowContent(
  accountKey: string,
  read: NonNullable<typeof provider>['read'],
  readGuard?: NonNullable<typeof provider>['readGuard'],
): () => void {
  const entry = { accountKey, read, readGuard }
  provider = entry
  return () => { if (provider === entry) provider = undefined }
}
function isPersonalWindowBootstrap(sourceKey: string, source?: ArkmeSourceItem): boolean {
  if (source?.kind !== undefined) return source.kind !== 'private_chat' && source.kind !== 'group_chat'
  return !sourceKey.startsWith('private_chat:') && !sourceKey.startsWith('group_chat:') && !sourceKey.startsWith('chat:')
}

export function readConversationWindowBootstrap(accountKey: string, sourceKey: string, source?: ArkmeSourceItem): ConversationWindowBootstrap | undefined {
  const { auth, config } = arkmeAuthStore.getSnapshot()
  if (auth?.status !== 'authenticated' || auth.userId === undefined || `${auth.environment}:${auth.userId}` !== accountKey) return
  let content: ConversationWindowContentSnapshot | undefined
  try { content = provider?.accountKey === accountKey ? provider.read(sourceKey) : undefined } catch { /* Optional warm cache; keep the local-session fallback. */ }
  const personalWindow = isPersonalWindowBootstrap(sourceKey, source)
  if (content && personalWindow) {
    // Personal windows never persist record plaintext across the desktop IPC bootstrap;
    // preserve only scroll position and self avatar, while record bodies come from Host authorization.
    content = {
      timeline: { mode: 'latest', items: [], aiPolishNotices: [], hasMore: false },
      ...(content.viewport ? { viewport: content.viewport } : {}),
      ...(content.selfAvatarRef ? { selfAvatarRef: content.selfAvatarRef } : {}),
    }
  }
  let unreadFallbackGuard = content?.unreadFallbackGuard
  if (unreadFallbackGuard === undefined && !personalWindow) {
    try { unreadFallbackGuard = provider?.accountKey === accountKey ? provider.readGuard?.(sourceKey) : undefined } catch { /* Optional guard metadata. */ }
  }
  if (content) {
    const refs = [source?.avatarRef, ...(source?.avatarRefs ?? []), ...(source?.groupAvatar?.slots.map(slot => slot.avatarRef) ?? []),
      content.selfAvatarRef, ...content.timeline.items.flatMap(item => [item.avatarRef, item.selfRole?.avatarRef])]
      .filter((ref): ref is string => typeof ref === 'string' && ref.trim() !== '').map(ref => ref.trim())
    const avatars = arkmeAvatarImages.snapshot?.(accountKey, refs) ?? []
    if (avatars.length) content = {...content, avatars}
  }
  const value: ConversationWindowBootstrap = {
    version: 1, accountKey, sourceKey,
    // Do not copy QR attempts or any future credential fields from the auth object.
    auth: { status: 'authenticated', environment: auth.environment, userId: auth.userId },
    ...(config?.environment === auth.environment ? { config } : {}),
    ...(unreadFallbackGuard ? { unreadFallbackGuard } : {}),
    ...(content ? { content } : {}),
  }
  // Match the desktop broker limit. Oversized projections fall back to the existing local Host cache.
  try {
    const encoded = JSON.stringify(value)
    if (new TextEncoder().encode(encoded).byteLength <= 2_000_000) return JSON.parse(encoded) as ConversationWindowBootstrap
    // Prefer preserving all messages over transferring large optional image bytes.
    if (value.content?.avatars) {
      const {avatars: _avatars, ...withoutAvatars} = value.content
      const messagesOnly = {...value, content: withoutAvatars}
      const smaller = JSON.stringify(messagesOnly)
      if (new TextEncoder().encode(smaller).byteLength <= 2_000_000) return JSON.parse(smaller) as ConversationWindowBootstrap
    }
    const { content: _content, ...sessionOnly } = value
    return JSON.parse(JSON.stringify(sessionOnly)) as ConversationWindowBootstrap
  } catch { return undefined }
}
export function readConversationWindowContent(
  cache: ArkmeConversationMemoryCache,
  sourceKey: string,
): ConversationWindowContentSnapshot | undefined {
  const timeline = cache.getTimeline(sourceKey)
  if (!timeline) return
  const viewport = cache.getViewport(sourceKey)
  const moments = cache.getInterwovenMoments(sourceKey)
  const interwovenState = cache.getInterwovenState(sourceKey)
  const unreadFallbackGuard = cache.getUnreadFallbackGuard(sourceKey)
  return {
    timeline,
    ...(viewport ? { viewport } : {}),
    ...(moments ? { moments } : {}),
    ...(interwovenState ? { interwovenState } : {}),
    ...(unreadFallbackGuard ? { unreadFallbackGuard } : {}),
  }
}
export function restoreConversationWindowUnreadFallbackGuard(
  cache: ArkmeConversationMemoryCache,
  sourceKey: string,
  guard: { readonly through?: number | undefined } | undefined,
): void {
  if (guard === undefined || typeof guard !== 'object' || guard === null) return
  const through = guard.through
  cache.setUnreadFallbackGuard(sourceKey,
    typeof through === 'number' && Number.isSafeInteger(through) && through >= 0 ? { through } : {})
}
export function restoreConversationWindowContent(
  cache: ArkmeConversationMemoryCache,
  sourceKey: string,
  content: ConversationWindowContentSnapshot,
  options?: { allowTimeline?: boolean },
): void {
  if (content.viewport) cache.storeViewport(sourceKey, content.viewport)
  restoreConversationWindowUnreadFallbackGuard(cache, sourceKey, content.unreadFallbackGuard)
  if (options?.allowTimeline === false) return
  // Transferring a projection does not make it a new authoritative read.
  cache.storeTimeline(sourceKey, { ...content.timeline, fetchedAtMillis: 0 })
  if (content.moments) cache.storeInterwovenMoments(sourceKey, content.moments)
  if (content.interwovenState) cache.storeInterwovenState(sourceKey, content.interwovenState)
}
export function validConversationWindowBootstrap(value: ConversationWindowBootstrap | undefined, accountKey: string, sourceKey: string): value is ConversationWindowBootstrap {
  return value?.version === 1 && value.accountKey === accountKey && value.sourceKey === sourceKey
    && value.auth?.status === 'authenticated' && Number.isSafeInteger(value.auth.userId) && value.auth.userId > 0
    && `${value.auth.environment}:${value.auth.userId}` === accountKey
    && (value.config === undefined || value.config.environment === value.auth.environment)
}
