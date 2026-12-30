import type { ChatSyncProjection } from '../chat-message-sync.js'
import type { ArkmeContentBlock, ArkmeTimelineItem } from '../types.js'
import { readMessageQuote, type ArkmeMessageQuote } from '../message-quote.js'
import { projectCommittedChatMessage } from './unified-timeline-live-tail.js'

export interface ArkmeComposerExtensionTarget { item: ArkmeTimelineItem; quote?: ArkmeMessageQuote; privacyEpoch?: string }

// Host action refs encode the original text (maxTextLength allows 100,000
// code units), so the signed reference can be much larger than its UI preview.
const MAX_MESSAGE_ACTION_REF_LENGTH = 1_048_576
const SAFE_DRAFT_MEDIA_ROUTE_RE = /^\/(?:[A-Za-z0-9_-]+\/)*api\/media\?ref=[A-Za-z0-9._~%-]+$/

function safeDraftPosterUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 16_384) return undefined
  return SAFE_DRAFT_MEDIA_ROUTE_RE.test(trimmed) ? trimmed : undefined
}

function projectDraftContentBlock(block: ArkmeContentBlock): ArkmeContentBlock {
  const posterUrl = safeDraftPosterUrl(block.videoVariants?.posterUrl)
  return {
    kind: block.kind,
    mediaRef: block.mediaRef,
    fileName: block.fileName.slice(0, 256),
    mimeType: block.mimeType,
    size: block.size,
    sortOrder: block.sortOrder,
    ...(typeof block.localFileRef === 'string' && block.localFileRef.trim() !== '' && block.localFileRef.length <= 16_384
      ? { localFileRef: block.localFileRef }
      : {}),
    ...(typeof block.thumbnailRef === 'string' && block.thumbnailRef.trim() !== '' && block.thumbnailRef.length <= 16_384
      ? { thumbnailRef: block.thumbnailRef }
      : {}),
    ...(posterUrl === undefined ? {} : { videoVariants: { posterUrl } }),
  }
}

/** Keep only the bounded preview and opaque action reference owned by a draft. */
export function composerExtensionTarget(item: ArkmeTimelineItem, quote?: ArkmeMessageQuote, privacyEpoch?: string): ArkmeComposerExtensionTarget {
  const normalizedEpoch = typeof privacyEpoch === 'string' && privacyEpoch.trim() !== '' ? privacyEpoch.trim().slice(0, 128) : undefined
  return { ...(quote === undefined ? {} : { quote }), ...(normalizedEpoch === undefined ? {} : { privacyEpoch: normalizedEpoch }), item: {
    itemUid: item.itemUid, messageActionRef: item.messageActionRef!,
    senderName: item.senderName.slice(0, 256), isMe: item.isMe, sendAtMillis: item.sendAtMillis,
    title: item.title.slice(0, 500), textContent: item.textContent.slice(0, 2_000), status: item.status,
    ...(typeof item.timelineItemKey === 'string' && item.timelineItemKey.trim() !== '' && item.timelineItemKey.length <= 512
      ? { timelineItemKey: item.timelineItemKey }
      : {}),
    ...(item.textFormat === undefined ? {} : { textFormat: item.textFormat }),
    ...(item.memberRef === undefined ? {} : { memberRef: item.memberRef }),
    ...(item.recordVersion === undefined ? {} : { recordVersion: item.recordVersion }),
    ...(item.recordOwnerUserId === undefined ? {} : { recordOwnerUserId: item.recordOwnerUserId }),
    ...(item.sequence === undefined ? {} : { sequence: item.sequence }),
    ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks.slice(0, 3).map(projectDraftContentBlock) }),
  } }
}

/** Browser storage and desktop replication are JSON boundaries. */
export function readComposerExtensionTarget(value: unknown): ArkmeComposerExtensionTarget | undefined {
  const rawQuote = (value as Partial<ArkmeComposerExtensionTarget> | null)?.quote
  const quote = readMessageQuote(rawQuote)
  if (rawQuote !== undefined && quote === undefined) return undefined
  const item = (value as Partial<ArkmeComposerExtensionTarget> | null)?.item
  const bounded = (text: unknown, limit: number): text is string => typeof text === 'string' && text.length <= limit
  if (!item || !bounded(item.itemUid, 512) || item.itemUid === ''
    || !bounded(item.messageActionRef, MAX_MESSAGE_ACTION_REF_LENGTH) || item.messageActionRef.trim() === ''
    || !bounded(item.senderName, 256) || !bounded(item.title, 500) || !bounded(item.textContent, 2_000)
    || typeof item.isMe !== 'boolean' || !Number.isFinite(item.sendAtMillis) || !Number.isFinite(item.status)
    || (item.timelineItemKey !== undefined && !bounded(item.timelineItemKey, 512))
    || (item.textFormat !== undefined && item.textFormat !== 'plain' && item.textFormat !== 'markdown')
    || (item.memberRef !== undefined && !bounded(item.memberRef, 16_384))) return undefined
  if (item.contentBlocks !== undefined && (!Array.isArray(item.contentBlocks) || item.contentBlocks.length > 3
    || !item.contentBlocks.every((block: ArkmeContentBlock | null) => block !== null
      && ['image', 'video', 'audio', 'file'].includes(block.kind)
      && bounded(block.mediaRef, 16_384) && bounded(block.fileName, 256) && bounded(block.mimeType, 256)
      && (block.localFileRef === undefined || bounded(block.localFileRef, 16_384))
      && (block.thumbnailRef === undefined || bounded(block.thumbnailRef, 16_384))
      && Number.isFinite(block.size) && Number.isFinite(block.sortOrder)))) return undefined
  const rawEpoch = (value as Partial<ArkmeComposerExtensionTarget> | null)?.privacyEpoch
  const privacyEpoch = typeof rawEpoch === 'string' && rawEpoch.trim() !== '' && rawEpoch.trim().length <= 128
    ? rawEpoch.trim()
    : undefined
  if (rawEpoch !== undefined && privacyEpoch === undefined) return undefined
  return composerExtensionTarget(item, quote, privacyEpoch)
}

/** Resolve live authorized attachment blocks for a composer extension target, clearing media on recall/revocation/reset. */
export function resolveComposerExtensionTargetBlocks(
  targetItem: ArkmeTimelineItem,
  liveItems: readonly ArkmeTimelineItem[],
  delta?: {
    readonly syncReset?: { readonly access: string } | undefined
    readonly syncChanges?: ReadonlyMap<string, ChatSyncProjection['changes'][number]> | undefined
    readonly items: readonly ArkmeTimelineItem[]
    readonly removedItemKeys: readonly string[]
  },
  hideSyncWindow = false,
): readonly ArkmeContentBlock[] {
  if (hideSyncWindow || delta?.syncReset?.access === 'restricted' || delta?.syncReset?.access === 'recheck') return []
  const targetKey = targetItem.timelineItemKey
  const findUniqueByUid = (): ArkmeTimelineItem | undefined => {
    const keyed = new Map<string, ArkmeTimelineItem>()
    const unkeyed: ArkmeTimelineItem[] = []
    for (const item of [...(delta?.items ?? []), ...liveItems]) {
      if (item.itemUid !== targetItem.itemUid) continue
      const key = item.timelineItemKey
      if (key !== undefined && key !== '') {
        if (!keyed.has(key)) keyed.set(key, item)
      } else if (!unkeyed.includes(item)) {
        unkeyed.push(item)
      }
    }
    if (keyed.size + unkeyed.length !== 1) return undefined
    return keyed.size === 1 ? keyed.values().next().value : unkeyed[0]
  }
  const liveMatch = targetKey !== undefined && targetKey !== ''
    ? (delta?.items.find(item => item.timelineItemKey === targetKey)
      ?? liveItems.find(item => item.timelineItemKey === targetKey))
    : findUniqueByUid()
  const itemKey = targetKey !== undefined && targetKey !== '' ? targetKey : liveMatch?.timelineItemKey
  if (itemKey !== undefined && delta?.removedItemKeys.includes(itemKey)) return []
  const syncChange = itemKey !== undefined ? delta?.syncChanges?.get(itemKey) : undefined
  if (liveMatch !== undefined) {
    const projected = delta?.syncChanges?.size ? projectCommittedChatMessage(liveMatch, delta.syncChanges) : liveMatch
    if (projected === undefined || projected.status !== 1) return []
    return projected.contentBlocks ?? []
  }
  if (syncChange !== undefined) {
    return syncChange.item !== undefined && syncChange.item.status === 1
      ? (syncChange.item.contentBlocks ?? [])
      : []
  }
  if (delta?.syncReset?.access === 'accessible') return []
  return targetItem.contentBlocks ?? []
}
