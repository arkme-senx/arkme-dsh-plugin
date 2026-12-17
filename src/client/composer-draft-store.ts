import { arkmeEmojiTextRuns } from '../arkme-emoji-text.js'
import { arkmeEscapeMarkdownText, arkmeMarkdownPlainText, arkmeMarkdownTextRanges, type ArkmeTextFormat } from '../markdown.js'
import type { ArkmeMarkdownDraft } from './markdown-editor.js'
import { composerExtensionTarget, readComposerExtensionTarget, type ArkmeComposerExtensionTarget } from './composer-extension-target.js'
import type { ArkmeTimelineItem, ArkmeSourceItem, ArkmeUploadedAsset } from '../types.js'
import type { ArkmeLocalFile } from '../file-transfer-contract.js'
import { arkmeEmojiById, type ArkmeEmoji } from './arkme-emoji.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { arkmeSourceIdentityKey } from './source-identity.js'

export interface ArkmeAttachmentPreparation extends Omit<ArkmeLocalFile, 'fileRef'> {
  id: string
  state: 'queued' | 'preparing' | 'failed'
  error?: string
  retry(): void
  cancel(): void
}
export type ArkmeComposerAttachment = (
  | { asset: ArkmeUploadedAsset; localFile?: never; preparation?: never }
  | { localFile: ArkmeLocalFile; asset?: never; preparation?: never }
  | { preparation: ArkmeAttachmentPreparation; asset?: never; localFile?: never }
) & { previewUrl?: string; resourceMediaRef?: string; clientId?: string }

function durableComposerAttachment(item: ArkmeComposerAttachment): ArkmeComposerAttachment | undefined {
  const file = item?.localFile
  const media = typeof item?.resourceMediaRef === 'string' && item.resourceMediaRef.length < 10000 ? { resourceMediaRef: item.resourceMediaRef } : {}
  if (file && /^arkme-file-v1\.[0-9a-f-]{36}$/.test(file.fileRef) && typeof file.fileName === 'string' && typeof file.mimeType === 'string' && Number.isSafeInteger(file.size) && file.size >= 0) return { localFile: file, ...media }
  const asset = item?.asset
  if (asset && typeof asset.fileAssetUid === 'string' && asset.fileAssetUid.length > 0 && typeof asset.fileName === 'string'
    && typeof asset.mimeType === 'string' && Number.isSafeInteger(asset.size) && asset.size >= 0 && [1, 2, 3, 4].includes(asset.fileKind)) return { asset, ...media }
  return undefined
}

export function arkmeAttachmentId(item: ArkmeComposerAttachment): string { return item.clientId ?? item.preparation?.id ?? item.localFile?.fileRef ?? item.asset!.fileAssetUid }
export function arkmeAttachmentMetadata(item: ArkmeComposerAttachment): Omit<ArkmeLocalFile, 'fileRef'> { return item.preparation ?? item.localFile ?? item.asset! }
export function arkmeAttachmentsPending(attachments: readonly ArkmeComposerAttachment[]): boolean { return attachments.some(item => item.preparation !== undefined) }

export interface ArkmeComposerMention {
  originalIndex?: number
  mentionRef?: string
  teamMentionRef?:string
  botRef?: string
  all?: boolean
  displayName: string
  startIndex: number
  length: number
}

export interface ArkmeComposerEmoji {
  emojiId: string
  startIndex: number
}

export interface ArkmeComposerDraftSnapshot {
  /** Last content edit, preserved when hydrating, replicating or restoring a failed send. */
  editedAtMillis?: number
  /** Last departure after editing. Zero means this draft has not left its conversation yet. */
  leftAtMillis?: number
  extensionTarget?: ArkmeComposerExtensionTarget
  markdown?: ArkmeMarkdownDraft
  text: string
  attachments: readonly ArkmeComposerAttachment[]
  mentions: readonly ArkmeComposerMention[]
  emojis: readonly ArkmeComposerEmoji[]
  fileSendIdentity?: { recordUid: string; relationUid: string; fingerprint: string; sendAtMillis?: number }
}

export type ArkmeComposerDeleteDirection = 'backward' | 'forward'

export interface ArkmeComposerAtomicDeletion {
  text: string
  caretIndex: number
}

export interface ArkmeComposerMentionInsertion {
  text: string
  mentions: ArkmeComposerMention[]
  emojis: ArkmeComposerEmoji[]
  caretIndex: number
}

const EMPTY_DRAFT: ArkmeComposerDraftSnapshot = Object.freeze({
  text: '',
  attachments: Object.freeze([]),
  mentions: Object.freeze([]),
  emojis: Object.freeze([]),
})

export function arkmeDraftEditedAtMillis(draft: ArkmeComposerDraftSnapshot): number {
  const value = draft.editedAtMillis
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000 ? value : 0
}

export function arkmeDraftActivityAtMillis(draft: ArkmeComposerDraftSnapshot): number {
  // Older saved drafts have no departure field. Retain their old time, never hydration time.
  const value = draft.leftAtMillis ?? draft.editedAtMillis
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000 ? value : 0
}

function sameDraftContent(left: ArkmeComposerDraftSnapshot, right: ArkmeComposerDraftSnapshot): boolean {
  return left.text === right.text && left.markdown?.source === right.markdown?.source
    && JSON.stringify(left.markdown?.document) === JSON.stringify(right.markdown?.document)
    && JSON.stringify(left.mentions) === JSON.stringify(right.mentions)
    && JSON.stringify(left.emojis) === JSON.stringify(right.emojis)
    && JSON.stringify(left.extensionTarget) === JSON.stringify(right.extensionTarget)
    && left.attachments.length === right.attachments.length
    && left.attachments.every((attachment, index) => arkmeAttachmentId(attachment) === arkmeAttachmentId(right.attachments[index]!))
}

export const ARKME_COMPOSER_EMOJI_PLACEHOLDER = '\uFFFC'

/** Decode the persisted wire text without sharing any conversation's draft owner. */
export function arkmeComposerDraftFromText(value: string): ArkmeComposerDraftSnapshot {
  let text = ''
  const emojis: ArkmeComposerEmoji[] = []
  for (const run of arkmeEmojiTextRuns(value)) {
    if (run.kind === 'emoji') { emojis.push({ emojiId: run.emoji.id, startIndex: text.length }); text += ARKME_COMPOSER_EMOJI_PLACEHOLDER }
    else text += run.text
  }
  return { text, emojis, mentions: [], attachments: [] }
}

/** Pure edit used by both the Chat draft store and independently owned composers. */
export function insertArkmeComposerEmoji(current: ArkmeComposerDraftSnapshot, emoji: Pick<ArkmeEmoji, 'id' | 'token'>,
  selectionStart: number, selectionEnd = selectionStart, maxSerializedLength = 20_000,
): { snapshot: ArkmeComposerDraftSnapshot; caretIndex: number } | undefined {
  if (arkmeEmojiById[emoji.id] === undefined) return undefined
  const start = Math.max(0, Math.min(current.text.length, Math.trunc(selectionStart)))
  const end = Math.max(start, Math.min(current.text.length, Math.trunc(selectionEnd)))
  const textWithoutSelection = current.text.slice(0, start) + current.text.slice(end)
  const delta = 1 - (end - start)
  const mentions = current.mentions.flatMap(item => {
    if (item.startIndex + item.length <= start) return [item]
    if (item.startIndex >= end) return [{ ...item, startIndex: item.startIndex + delta }]
    return []
  })
  // The caller supplies the exact replacement range; repeated placeholders cannot identify it.
  const emojis = replaceArkmeComposerEmojiSelection(current.emojis, start, end, 1)
  emojis.push({ emojiId: emoji.id, startIndex: start })
  emojis.sort((left, right) => left.startIndex - right.startIndex)
  const next: ArkmeComposerDraftSnapshot = {
    ...(current.extensionTarget === undefined ? {} : { extensionTarget: current.extensionTarget }),
    text: textWithoutSelection.slice(0, start) + ARKME_COMPOSER_EMOJI_PLACEHOLDER + textWithoutSelection.slice(start),
    attachments: current.attachments,
    mentions,
    emojis,
  }
  if (serializeArkmeComposerDraft(next).text.length > maxSerializedLength) return undefined
  return { snapshot: next, caretIndex: start + 1 }
}

export function reconcileArkmeComposerMentions(
  previousText: string,
  nextText: string,
  mentions: readonly ArkmeComposerMention[],
  textFormat: ArkmeTextFormat = 'plain',
): ArkmeComposerMention[] {
  if (previousText === nextText || mentions.length === 0) return [...mentions]
  let prefix = 0
  const prefixLimit = Math.min(previousText.length, nextText.length)
  while (prefix < prefixLimit && previousText[prefix] === nextText[prefix]) prefix += 1
  let suffix = 0
  const suffixLimit = Math.min(previousText.length - prefix, nextText.length - prefix)
  while (suffix < suffixLimit
    && previousText[previousText.length - suffix - 1] === nextText[nextText.length - suffix - 1]) suffix += 1
  const oldEnd = previousText.length - suffix
  const newEnd = nextText.length - suffix
  const delta = newEnd - oldEnd
  const textRanges = textFormat === 'markdown' ? arkmeMarkdownTextRanges(nextText) : undefined
  return mentions.flatMap(mention => {
    const mentionEnd = mention.startIndex + mention.length
    let nextStart = mention.startIndex
    if (oldEnd <= mention.startIndex) nextStart += delta
    else if (prefix >= mentionEnd) nextStart = mention.startIndex
    else return []
    const token = `@${mention.displayName}`
    const span = nextText.slice(nextStart, nextStart + mention.length)
    if (nextStart < 0 || (textFormat === 'markdown' ? arkmeMarkdownPlainText(span) : span) !== token
      || (textRanges && !textRanges.some(range => nextStart >= range.start && nextStart + mention.length <= range.end))) return []
    return [{ ...mention, startIndex: nextStart }]
  })
}

/** Preserve atom identity when the editor provides an exact replacement range. */
export function replaceArkmeComposerEmojiSelection(
  emojis: readonly ArkmeComposerEmoji[], start: number, end: number, insertedLength: number,
): ArkmeComposerEmoji[] {
  return emojis.flatMap(emoji => {
    if (emoji.startIndex < start) return [emoji]
    if (emoji.startIndex >= end) return [{ ...emoji, startIndex: emoji.startIndex + insertedLength - (end - start) }]
    return []
  })
}

export function reconcileArkmeComposerEmojis(
  previousText: string,
  nextText: string,
  emojis: readonly ArkmeComposerEmoji[],
): ArkmeComposerEmoji[] {
  if (previousText === nextText || emojis.length === 0) return [...emojis]
  let prefix = 0
  const prefixLimit = Math.min(previousText.length, nextText.length)
  while (prefix < prefixLimit && previousText[prefix] === nextText[prefix]) prefix += 1
  let suffix = 0
  const suffixLimit = Math.min(previousText.length - prefix, nextText.length - prefix)
  while (suffix < suffixLimit
    && previousText[previousText.length - suffix - 1] === nextText[nextText.length - suffix - 1]) suffix += 1
  const oldEnd = previousText.length - suffix
  const newEnd = nextText.length - suffix
  const delta = newEnd - oldEnd
  return emojis.flatMap(emoji => {
    let nextStart = emoji.startIndex
    if (oldEnd <= emoji.startIndex) nextStart += delta
    else if (prefix > emoji.startIndex) nextStart = emoji.startIndex
    else return []
    if (nextStart < 0 || nextText[nextStart] !== ARKME_COMPOSER_EMOJI_PLACEHOLDER) return []
    return [{ ...emoji, startIndex: nextStart }]
  })
}

export interface ArkmeSerializedComposerDraft {
  textFormat?: 'plain' | 'markdown'
  text: string
  mentions: readonly ArkmeComposerMention[]
}

export function serializeArkmeComposerDraft(snapshot: ArkmeComposerDraftSnapshot): ArkmeSerializedComposerDraft {
  if (snapshot.markdown !== undefined) return { text: snapshot.markdown.source, mentions: snapshot.markdown.mentions, textFormat: 'markdown' }
  if (snapshot.emojis.length === 0) return { text: snapshot.text, mentions: snapshot.mentions }
  const emojis = [...snapshot.emojis].sort((left, right) => left.startIndex - right.startIndex)
  const buffer: string[] = []
  let cursor = 0
  let offsetDelta = 0
  const mentionDeltas = new Map<number, number>()
  for (const emoji of emojis) {
    if (emoji.startIndex < cursor || snapshot.text[emoji.startIndex] !== ARKME_COMPOSER_EMOJI_PLACEHOLDER) continue
    const token = arkmeEmojiById[emoji.emojiId]?.token
    if (token === undefined) continue
    buffer.push(snapshot.text.slice(cursor, emoji.startIndex), token)
    cursor = emoji.startIndex + 1
    offsetDelta += token.length - 1
    mentionDeltas.set(emoji.startIndex, offsetDelta)
  }
  buffer.push(snapshot.text.slice(cursor))
  const mentions = snapshot.mentions.map(mention => {
    let delta = 0
    for (const [emojiStart, nextDelta] of mentionDeltas) {
      if (emojiStart >= mention.startIndex) break
      delta = nextDelta
    }
    return { ...mention, startIndex: mention.startIndex + delta }
  })
  return { text: buffer.join(''), mentions }
}

function normalizedSelection(text: string, selectionStart: number, selectionEnd: number): [number, number] {
  const start = Math.max(0, Math.min(text.length, Math.trunc(selectionStart)))
  const end = Math.max(0, Math.min(text.length, Math.trunc(selectionEnd)))
  return start <= end ? [start, end] : [end, start]
}

/** Expands a native text deletion to complete mention ranges so mentions behave as atomic inline objects. */
export function arkmeComposerAtomicDeletion(
  text: string,
  mentions: readonly ArkmeComposerMention[],
  selectionStart: number,
  selectionEnd: number,
  direction: ArkmeComposerDeleteDirection,
): ArkmeComposerAtomicDeletion | undefined {
  const [start, end] = normalizedSelection(text, selectionStart, selectionEnd)
  const collapsed = start === end
  const affected = mentions.filter(mention => {
    const mentionStart = mention.startIndex
    const mentionEnd = mention.startIndex + mention.length
    if (!collapsed) return start < mentionEnd && end > mentionStart
    if (direction === 'backward') {
      return (start > mentionStart && start <= mentionEnd)
        || (start === mentionEnd + 1 && text[mentionEnd] === ' ')
    }
    return start >= mentionStart && start < mentionEnd
  })
  if (affected.length === 0) return undefined

  let deleteStart = collapsed ? Math.min(...affected.map(mention => mention.startIndex)) : start
  let deleteEnd = collapsed
    ? Math.max(...affected.map(mention => mention.startIndex + mention.length))
    : end
  for (const mention of affected) {
    deleteStart = Math.min(deleteStart, mention.startIndex)
    deleteEnd = Math.max(deleteEnd, mention.startIndex + mention.length)
  }
  if (text[deleteEnd] === ' ') deleteEnd += 1
  return {
    text: text.slice(0, deleteStart) + text.slice(deleteEnd),
    caretIndex: deleteStart,
  }
}

export function insertArkmeComposerMentionToken(
  snapshot: Pick<ArkmeComposerDraftSnapshot, 'text' | 'mentions' | 'emojis'>,
  mention: Pick<ArkmeComposerMention, 'mentionRef' | 'botRef' | 'teamMentionRef' | 'all'>,
  displayName: string,
  selectionStart: number,
  selectionEnd = selectionStart,
  textFormat: ArkmeTextFormat = 'plain',
): ArkmeComposerMentionInsertion | undefined {
  const normalizedDisplayName = displayName.trim()
  const normalizedMentionRef = mention.mentionRef?.trim()
  const normalizedBotRef = mention.botRef?.trim()
  const normalizedTeamRef=mention.teamMentionRef?.trim()
  if (normalizedDisplayName === '') return undefined
  if (mention.all !== true
    && (normalizedMentionRef === undefined || normalizedMentionRef === '')
    && (normalizedBotRef === undefined || normalizedBotRef === '')
    && (normalizedTeamRef===undefined||normalizedTeamRef==='')) return undefined
  const start = Math.max(0, Math.min(snapshot.text.length, Math.trunc(selectionStart)))
  const end = Math.max(start, Math.min(snapshot.text.length, Math.trunc(selectionEnd)))
  const token = textFormat === 'markdown' ? arkmeEscapeMarkdownText(`@${normalizedDisplayName}`) : `@${normalizedDisplayName}`
  const inserted = `${token} `
  const withoutSelection = snapshot.text.slice(0, start) + snapshot.text.slice(end)
  const text = snapshot.text.slice(0, start) + inserted + snapshot.text.slice(end)
  const mentions = reconcileArkmeComposerMentions(snapshot.text, withoutSelection, snapshot.mentions, textFormat)
    .map(item => item.startIndex >= start
      ? { ...item, startIndex: item.startIndex + inserted.length }
      : item)
  if (mention.all === true) {
    mentions.push({ all: true, displayName: normalizedDisplayName, startIndex: start, length: token.length })
  } else if(normalizedTeamRef) {
    mentions.push({teamMentionRef:normalizedTeamRef,displayName:normalizedDisplayName,startIndex:start,length:token.length})
  } else if (normalizedBotRef !== undefined && normalizedBotRef !== '') {
    mentions.push({ botRef: normalizedBotRef, displayName: normalizedDisplayName, startIndex: start, length: token.length })
  } else {
    mentions.push({ mentionRef: normalizedMentionRef!, displayName: normalizedDisplayName, startIndex: start, length: token.length })
  }
  mentions.sort((left, right) => left.startIndex - right.startIndex)
  const emojis = replaceArkmeComposerEmojiSelection(snapshot.emojis, start, end, inserted.length)
  return { text, mentions, emojis, caretIndex: start + inserted.length }
}

export function arkmeComposerCanSend(text: string, attachmentCount: number, busy: boolean): boolean {
  return !busy && (text.trim() !== '' || attachmentCount > 0)
}

function validUserId(userId: number | undefined): userId is number {
  return userId !== undefined && Number.isSafeInteger(userId) && userId > 0
}

function accountPrefix(userId: number): string {
  return `arkme-composer:${String(userId)}:`
}

export function isPersonalComposerDraftKey(key: string): boolean {
  return /^arkme-composer:\d+:source:(send_to_self|default_category|topic):/.test(key)
}

export function isExtensionFileSendIdentity(identity: ArkmeComposerDraftSnapshot['fileSendIdentity']): boolean {
  return typeof identity?.fingerprint === 'string' && identity.fingerprint.includes('source-message-extension')
}

function composerDraftUserId(key: string): number | undefined {
  const match = /^arkme-composer:(\d+):/.exec(key)
  if (!match) return undefined
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function arkmeSourceComposerDraftKey(
  userId: number | undefined,
  source: Pick<ArkmeSourceItem, 'kind' | 'sourceRef' | 'sourceKey' | 'topicHierarchyKey'> | undefined,
): string | undefined {
  if (!validUserId(userId) || source === undefined || source.sourceRef === '') return undefined
  return `${accountPrefix(userId)}source:${encodeURIComponent(source.kind)}:${encodeURIComponent(arkmeSourceIdentityKey(source))}`
}

export function arkmeArkoComposerDraftKey(userId: number | undefined): string | undefined {
  return validUserId(userId) ? `${accountPrefix(userId)}arko` : undefined
}

export function releaseArkmeComposerAttachment(attachment: ArkmeComposerAttachment): void {
  attachment.preparation?.cancel()
  if (attachment.previewUrl === undefined || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
  URL.revokeObjectURL(attachment.previewUrl)
}

export function releaseArkmeComposerDraft(snapshot: ArkmeComposerDraftSnapshot): void {
  for (const attachment of snapshot.attachments) releaseArkmeComposerAttachment(attachment)
}

export class ArkmeComposerDraftStore {
  private readonly drafts = new Map<string, ArkmeComposerDraftSnapshot>()
  private readonly listeners = new Set<(key?: string, reason?: 'evict') => void>()
  private readonly persisted = new Map<string, string>()
  private nativePersistence = false
  private lastPersisted = ''
  private pendingPersisted: string | undefined
  private revision = 0
  private readonly changeRevisions = new Map<string, number>()
  private readonly contentEditRevisions = new Map<string, number>()
  private readonly departures = new Map<string, number>()
  private contentEditRevision = 0
  private readonly restoredKeys = new Set<string>()
  private globalPersonalPrivacyGeneration = 0
  private readonly accountPersonalPrivacyGenerations = new Map<number, number>()
  private readonly extensionPrivacyStamps = new WeakMap<ArkmeComposerExtensionTarget, {
    generation: number
    instanceGeneration: number
    providerInstanceId: string | undefined
    privacyEpoch: string | undefined
  }>()
  private personalPrivacyGeneration(userId: number | undefined): number {
    return this.globalPersonalPrivacyGeneration
      + (userId === undefined ? 0 : this.accountPersonalPrivacyGenerations.get(userId) ?? 0)
  }
  /**
   * Validates whether a personal extension target is still bound to the live account,
   * current Host instance, and unrevoked privacy generation/epoch.
   * Deserialized or cross-instance personal targets without an in-memory stamp are always rejected.
   */
  isPersonalExtensionTargetValid(
    key: string | undefined,
    target: ArkmeComposerExtensionTarget | undefined,
  ): boolean {
    if (key === undefined || target === undefined || !isPersonalComposerDraftKey(key)) return true
    const userId = composerDraftUserId(key)
    const stamped = this.extensionPrivacyStamps.get(target)
    if (stamped === undefined) return false
    if (stamped.generation !== this.personalPrivacyGeneration(userId)) return false
    const token = arkmeSelfPrivacyAuthority.currentToken()
    if (stamped.instanceGeneration !== token.instanceGeneration) return false
    const currentProvider = arkmeSelfPrivacyAuthority.currentProviderInstanceId()
    if (stamped.providerInstanceId !== undefined) {
      if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(stamped.providerInstanceId)) return false
      if (currentProvider !== undefined && stamped.providerInstanceId !== currentProvider) return false
    }
    if (arkmeSelfPrivacyAuthority.isAnyScopeUnverifiedForUser(userId)) return false
    const activeEpoch = arkmeSelfPrivacyAuthority.currentEpochForUser(userId)
    if (activeEpoch !== undefined && stamped.privacyEpoch !== activeEpoch) return false
    return true
  }
  isRestored(key: string | undefined): boolean { return key !== undefined && this.restoredKeys.has(key) }
  beginFileSend(key: string, submissionScope = 'file-send'): { recordUid: string; relationUid: string; sendAtMillis?: number } {
    const draft = this.get(key)
    // The tile ID is transient; send idempotency must survive draft restoration.
    const fingerprint = JSON.stringify([submissionScope, serializeArkmeComposerDraft(draft), draft.attachments.map(item => item.localFile?.fileRef ?? item.asset?.fileAssetUid ?? arkmeAttachmentId(item))])
    const current = draft.fileSendIdentity
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (current?.fingerprint === fingerprint && uuid.test(current.recordUid) && uuid.test(current.relationUid)) return current
    const identity = { recordUid: crypto.randomUUID(), relationUid: crypto.randomUUID(), fingerprint, sendAtMillis:Date.now() }
    this.store(key, { ...draft, fileSendIdentity: identity }, 'preserve')
    return identity
  }
  private static readonly storageKey = 'arkme-local-file-drafts-v1'

  constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    try {
      const saved = JSON.parse(storage?.getItem(ArkmeComposerDraftStore.storageKey) ?? '[]') as unknown
      if (!Array.isArray(saved)) return
      let scrubbedLegacyPersonalExtension = false
      for (const entry of saved.slice(0, 100)) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[0].startsWith('arkme-composer:')) continue
        const draft = entry[1] as ArkmeComposerDraftSnapshot
        const maxTextLength = /^arkme-composer:\d+:arko$/.test(entry[0]) ? 60 * 1024 : 20_000
        if (typeof draft?.text !== 'string' || draft.text.length > maxTextLength || !Array.isArray(draft.attachments) || !Array.isArray(draft.mentions) || !Array.isArray(draft.emojis)) continue
        const attachments = draft.attachments.flatMap(item => { const value = durableComposerAttachment(item); return value ? [value] : [] }).slice(0, 9)
        const personal = isPersonalComposerDraftKey(entry[0])
        const parsedExtensionTarget = readComposerExtensionTarget(draft.extensionTarget)
        if (!personal && draft.extensionTarget !== undefined && parsedExtensionTarget === undefined) continue
        if (personal && (draft.extensionTarget !== undefined || isExtensionFileSendIdentity(draft.fileSendIdentity))) {
          scrubbedLegacyPersonalExtension = true
        }
        // Never restore unverified personal quick-note quote snapshots from browser storage on cold start.
        const extensionTarget = personal ? undefined : parsedExtensionTarget
        const fileSendIdentity = personal && isExtensionFileSendIdentity(draft.fileSendIdentity)
          ? undefined
          : draft.fileSendIdentity
        if (attachments.length > 0 || draft.markdown?.document?.type === 'doc' || extensionTarget !== undefined) {
          const {
            editedAtMillis: _savedTime,
            leftAtMillis: _savedDeparture,
            extensionTarget: _savedExtension,
            fileSendIdentity: _savedIdentity,
            ...content
          } = draft
          const editedAtMillis = arkmeDraftEditedAtMillis(draft)
          this.drafts.set(entry[0], { ...content, attachments, ...(editedAtMillis ? { editedAtMillis } : {}),
            ...(draft.leftAtMillis === undefined ? {} : { leftAtMillis: arkmeDraftActivityAtMillis(draft) }),
            ...(extensionTarget === undefined ? {} : { extensionTarget }),
            ...(fileSendIdentity === undefined ? {} : { fileSendIdentity }) })
          this.restoredKeys.add(entry[0])
        }
      }
      this.refreshPersisted()
      this.lastPersisted = this.persistedPayload()
      if (scrubbedLegacyPersonalExtension) {
        storage?.setItem(ArkmeComposerDraftStore.storageKey, this.lastPersisted)
      }
    } catch { /* An unavailable browser store must not prevent editing a local draft. */ }
  }

  /** Native files become the authority; browser data is read only for migration. */
  useNativePersistence(): void { this.nativePersistence = true }
  confirmNativeSave(key: string): void {
    if (!this.nativePersistence || !this.persisted.delete(key)) return
    try { this.storage?.setItem(ArkmeComposerDraftStore.storageKey, this.persistedPayload()) } catch { /* Native tombstones prevent stale browser data from returning. */ }
  }

  /** A per-key snapshot for desktop replication; includes ordinary text drafts. */
  entries(): ReadonlyMap<string, ArkmeComposerDraftSnapshot> { return new Map(this.drafts) }

  applyRemote(key: string, value: unknown): void {
    if (value === null) { if (this.drafts.delete(key)) this.publish(key); return }
    const draft = value as ArkmeComposerDraftSnapshot | undefined
    if (!draft || typeof draft.text !== 'string' || !Array.isArray(draft.attachments)
      || !Array.isArray(draft.mentions) || !Array.isArray(draft.emojis)) return
    const personal = isPersonalComposerDraftKey(key)
    const parsedExtensionTarget = personal ? undefined : readComposerExtensionTarget(draft.extensionTarget)
    if (!personal && draft.extensionTarget !== undefined && parsedExtensionTarget === undefined) return
    const localCurrent = personal ? this.drafts.get(key) : undefined
    // Personal extension targets are strictly single-window in-memory: never hydrate from remote/native disk,
    // while preserving an already-valid local target across text updates and withConversationSend broker snapshots.
    const preservedLocalExtension = personal
      && localCurrent?.extensionTarget !== undefined
      && this.isPersonalExtensionTargetValid(key, localCurrent.extensionTarget)
      ? localCurrent.extensionTarget
      : undefined
    const extensionTarget = personal ? preservedLocalExtension : parsedExtensionTarget
    const incomingIdentity = personal && isExtensionFileSendIdentity(draft.fileSendIdentity)
      ? undefined
      : draft.fileSendIdentity
    const fileSendIdentity = personal && preservedLocalExtension !== undefined && localCurrent?.fileSendIdentity !== undefined
      ? localCurrent.fileSendIdentity
      : incomingIdentity
    const { extensionTarget: _ignored, fileSendIdentity: _ignoredIdentity, ...rest } = draft
    this.storeOrDelete(key, {
      ...rest,
      ...(extensionTarget === undefined ? {} : { extensionTarget }),
      ...(fileSendIdentity === undefined ? {} : { fileSendIdentity }),
    }, 'preserve')
  }

  readonly getRevision = (): number => this.revision

  /** Session-local edit order for aggregate previews; restored drafts do not become new activity. */
  getChangeRevision(key: string | undefined): number { return key === undefined ? 0 : this.changeRevisions.get(key) ?? 0 }

  getContentEditRevision(key: string): number { return this.contentEditRevisions.get(key) ?? 0 }

  markConversationLeft(key: string, atMillis: number): void {
    this.departures.set(key, atMillis)
    const draft = this.drafts.get(key)
    if (draft !== undefined) this.store(key, { ...draft, leftAtMillis: atMillis }, 'preserve')
  }

  readonly subscribe = (listener: (key?: string, reason?: 'evict') => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  get(key: string | undefined): ArkmeComposerDraftSnapshot {
    return key === undefined ? EMPTY_DRAFT : this.drafts.get(key) ?? EMPTY_DRAFT
  }

  setExtensionTarget(key: string | undefined, item: ArkmeTimelineItem | undefined, quote?: import('../message-quote.js').ArkmeMessageQuote): void {
    if (key === undefined) return
    const { extensionTarget: _previous, fileSendIdentity: _identity, ...draft } = this.get(key)
    let nextTarget: ArkmeComposerExtensionTarget | undefined
    if (item !== undefined) {
      const personal = isPersonalComposerDraftKey(key)
      const userId = personal ? composerDraftUserId(key) : undefined
      const privacyEpoch = personal ? arkmeSelfPrivacyAuthority.currentEpochForUser(userId) : undefined
      nextTarget = composerExtensionTarget(item, quote, privacyEpoch)
      if (personal) {
        this.extensionPrivacyStamps.set(nextTarget, {
          generation: this.personalPrivacyGeneration(userId),
          instanceGeneration: arkmeSelfPrivacyAuthority.currentToken().instanceGeneration,
          providerInstanceId: arkmeSelfPrivacyAuthority.currentProviderInstanceId(),
          privacyEpoch,
        })
      }
    }
    this.storeOrDelete(key, { ...draft, ...(nextTarget === undefined ? {} : { extensionTarget: nextTarget }) })
  }

  /** Revoke personal extension quote snapshots across all personal drafts while preserving user text and attachments. */
  revokePersonalExtensionTargets(userId?: number): void {
    if (userId === undefined) {
      this.globalPersonalPrivacyGeneration += 1
    } else if (validUserId(userId)) {
      this.accountPersonalPrivacyGenerations.set(userId, (this.accountPersonalPrivacyGenerations.get(userId) ?? 0) + 1)
    }
    for (const [key, draft] of [...this.drafts.entries()]) {
      if (!isPersonalComposerDraftKey(key) || draft.extensionTarget === undefined) continue
      if (userId !== undefined && composerDraftUserId(key) !== userId) continue
      const { extensionTarget: _revoked, fileSendIdentity: _identity, ...preserved } = draft
      this.storeOrDelete(key, preserved, 'preserve')
    }
  }

  setMarkdown(key: string | undefined, markdown: ArkmeMarkdownDraft, text: string, mentions: readonly ArkmeComposerMention[], emojis: readonly ArkmeComposerEmoji[]): void {
    if (key === undefined) return
    this.storeOrDelete(key, { ...this.get(key), text, mentions, emojis, markdown })
  }

  setText(key: string | undefined, text: string, emojis?: readonly ArkmeComposerEmoji[]): void {
    if (key === undefined) return
    const current = this.get(key)
    if (current.text === text && emojis === undefined) return
    this.storeOrDelete(key, {
      ...(current.extensionTarget === undefined ? {} : { extensionTarget: current.extensionTarget }),
      text,
      attachments: current.attachments,
      mentions: reconcileArkmeComposerMentions(current.text, text, current.mentions),
      emojis: emojis ?? reconcileArkmeComposerEmojis(current.text, text, current.emojis),
    })
  }

  /** Atomic text-editor projection, including emoji restored by undo/redo. */
  setRichText(key: string | undefined, text: string, emojis: readonly ArkmeComposerEmoji[]): void {
    if (key === undefined) return
    const current = this.get(key)
    this.storeOrDelete(key, { text, emojis, mentions: [], attachments: current.attachments,
      ...(current.extensionTarget === undefined ? {} : { extensionTarget: current.extensionTarget }),
    })
  }

  insertEmoji(
    key: string | undefined,
    emoji: Pick<ArkmeEmoji, 'id' | 'token'>,
    selectionStart: number,
    selectionEnd = selectionStart,
    maxSerializedLength = 20_000,
  ): number | undefined {
    if (key === undefined || arkmeEmojiById[emoji.id] === undefined) return undefined
    const inserted = insertArkmeComposerEmoji(this.get(key), emoji, selectionStart, selectionEnd, maxSerializedLength)
    if (inserted === undefined) return undefined
    this.store(key, inserted.snapshot)
    return inserted.caretIndex
  }

  private insertMentionToken(
    key: string | undefined,
    mention: Pick<ArkmeComposerMention, 'mentionRef' | 'botRef' | 'teamMentionRef' | 'all'>,
    displayName: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ): number | undefined {
    if (key === undefined) return undefined
    const current = this.get(key)
    const inserted = insertArkmeComposerMentionToken(current, mention, displayName, selectionStart, selectionEnd)
    if (inserted === undefined) return undefined
    this.store(key, { text: inserted.text, attachments: current.attachments, mentions: inserted.mentions, emojis: inserted.emojis,
      ...(current.extensionTarget === undefined ? {} : { extensionTarget: current.extensionTarget }),
    })
    return inserted.caretIndex
  }

  insertTeamMention(key:string|undefined,teamMentionRef:string,displayName:string,start:number,end=start) {
    return this.insertMentionToken(key,{teamMentionRef},displayName,start,end)
  }
  insertMention(
    key: string | undefined,
    mentionRef: string,
    displayName: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ): number | undefined {
    return this.insertMentionToken(key, { mentionRef }, displayName, selectionStart, selectionEnd)
  }

  insertHashTag(
    key: string | undefined,
    tagName: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ): number | undefined {
    const normalizedTag = tagName.trim().replace(/^[#＃]+/u, '')
    if (key === undefined || normalizedTag === '') return undefined
    const current = this.get(key)
    const start = Math.max(0, Math.min(current.text.length, Math.trunc(selectionStart)))
    const end = Math.max(start, Math.min(current.text.length, Math.trunc(selectionEnd)))
    const inserted = `#${normalizedTag} `
    const withoutSelection = current.text.slice(0, start) + current.text.slice(end)
    const text = current.text.slice(0, start) + inserted + current.text.slice(end)
    const mentions = reconcileArkmeComposerMentions(current.text, withoutSelection, current.mentions)
      .map(mention => mention.startIndex >= start
        ? { ...mention, startIndex: mention.startIndex + inserted.length }
        : mention)
    const emojis = replaceArkmeComposerEmojiSelection(current.emojis, start, end, inserted.length)
    this.store(key, { text, attachments: current.attachments, mentions, emojis,
      ...(current.extensionTarget === undefined ? {} : { extensionTarget: current.extensionTarget }),
    })
    return start + inserted.length
  }

  insertAllMention(
    key: string | undefined,
    selectionStart: number,
    selectionEnd = selectionStart,
  ): number | undefined {
    return this.insertMentionToken(key, { all: true }, '所有人', selectionStart, selectionEnd)
  }

  insertBotMention(
    key: string | undefined,
    botRef: string,
    displayName: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ): number | undefined {
    return this.insertMentionToken(key, { botRef }, displayName, selectionStart, selectionEnd)
  }

  deleteMentionAtSelection(
    key: string | undefined,
    selectionStart: number,
    selectionEnd: number,
    direction: ArkmeComposerDeleteDirection,
  ): number | undefined {
    if (key === undefined) return undefined
    const current = this.get(key)
    const deletion = arkmeComposerAtomicDeletion(
      current.text,
      current.mentions,
      selectionStart,
      selectionEnd,
      direction,
    )
    if (deletion === undefined) return undefined
    this.setText(key, deletion.text)
    return deletion.caretIndex
  }

  appendAttachments(
    key: string | undefined,
    incoming: readonly ArkmeComposerAttachment[],
    maxAttachments = 20,
  ): void {
    if (key === undefined) {
      for (const attachment of incoming) releaseArkmeComposerAttachment(attachment)
      return
    }
    const current = this.get(key)
    const retained = [...current.attachments]
    const retainedIds = new Set(retained.map(arkmeAttachmentId))
    for (const attachment of incoming) {
      const uid = arkmeAttachmentId(attachment)
      if (retained.length >= Math.max(0, maxAttachments) || retainedIds.has(uid)) {
        releaseArkmeComposerAttachment(attachment)
        continue
      }
      retainedIds.add(uid)
      retained.push(attachment)
    }
    if (retained.length === current.attachments.length) return
    this.store(key, { ...current, attachments: retained })
  }

  /** Preparation updates the existing tile without changing its selection order. */
  updateAttachments(key: string, update: (items: readonly ArkmeComposerAttachment[]) => readonly ArkmeComposerAttachment[]): void {
    const current = this.get(key)
    const attachments = update(current.attachments)
    if (attachments !== current.attachments) this.storeOrDelete(key, { ...current, attachments })
  }

  removeAttachment(key: string | undefined, fileAssetUid: string): void {
    if (key === undefined) return
    const current = this.drafts.get(key)
    if (current === undefined) return
    const removed = current.attachments.filter(item => arkmeAttachmentId(item) === fileAssetUid)
    if (removed.length === 0) return
    for (const attachment of removed) releaseArkmeComposerAttachment(attachment)
    this.storeOrDelete(key, {
      ...current,
      text: current.text,
      attachments: current.attachments.filter(item => arkmeAttachmentId(item) !== fileAssetUid),
      mentions: current.mentions,
      emojis: current.emojis,
    })
  }

  moveAttachment(key: string | undefined, index: number, destination: number): void {
    if (key === undefined) return
    const current = this.get(key)
    if (index < 0 || destination < 0 || index >= current.attachments.length || destination >= current.attachments.length || index === destination) return
    const attachments = [...current.attachments]
    const [item] = attachments.splice(index, 1); attachments.splice(destination, 0, item!)
    this.store(key, { ...current, attachments })
  }

  /** Removes a draft without releasing its attachments so an in-flight send can own the snapshot. */
  take(key: string | undefined): ArkmeComposerDraftSnapshot {
    if (key === undefined) return EMPTY_DRAFT
    const current = this.drafts.get(key)
    if (current === undefined) return EMPTY_DRAFT
    this.drafts.delete(key)
    this.publish(key)
    return current
  }

  restore(key: string | undefined, snapshot: ArkmeComposerDraftSnapshot): void {
    if (key === undefined) {
      releaseArkmeComposerDraft(snapshot)
      return
    }
    const current = this.get(key)
    const text = current.text === '' ? snapshot.text : current.text
    const mentions = current.text === '' ? snapshot.mentions : current.mentions
    const emojis = current.text === '' ? snapshot.emojis : current.emojis
    const merged = [...snapshot.attachments]
    const mergedIds = new Set(merged.map(arkmeAttachmentId))
    for (const attachment of current.attachments) {
      if (mergedIds.has(arkmeAttachmentId(attachment))) {
        releaseArkmeComposerAttachment(attachment)
      } else if (merged.length < 20) {
        mergedIds.add(arkmeAttachmentId(attachment))
        merged.push(attachment)
      } else {
        releaseArkmeComposerAttachment(attachment)
      }
    }
    const restoreOriginal = current === EMPTY_DRAFT
    const validSnapshotExtension = this.isPersonalExtensionTargetValid(key, snapshot.extensionTarget)
    const extensionTarget = restoreOriginal
      ? (validSnapshotExtension ? snapshot.extensionTarget : undefined)
      : current.extensionTarget
    const allowSnapshotIdentity = restoreOriginal
      && (snapshot.extensionTarget === undefined || validSnapshotExtension)
      && (!isPersonalComposerDraftKey(key) || !isExtensionFileSendIdentity(snapshot.fileSendIdentity) || validSnapshotExtension)
    const restoreIdentity = allowSnapshotIdentity ? snapshot.fileSendIdentity : undefined
    const editedAtMillis = Math.max(arkmeDraftEditedAtMillis(current), arkmeDraftEditedAtMillis(snapshot))
    const leftAtMillis = Math.max(arkmeDraftActivityAtMillis(current), arkmeDraftActivityAtMillis(snapshot), this.departures.get(key) ?? 0)
    this.storeOrDelete(key, {
      text, attachments: merged, mentions, emojis,
      leftAtMillis,
      ...(editedAtMillis ? { editedAtMillis } : {}),
      ...(extensionTarget === undefined ? {} : { extensionTarget }),
      ...((current.text === '' ? snapshot.markdown : current.markdown) === undefined ? {} : { markdown: (current.text === '' ? snapshot.markdown : current.markdown)! }),
      ...(restoreIdentity === undefined ? {} : { fileSendIdentity: restoreIdentity }),
    }, 'preserve')
  }

  clear(key: string | undefined): void {
    if (key === undefined) return
    const current = this.drafts.get(key)
    if (current === undefined) return
    this.drafts.delete(key)
    releaseArkmeComposerDraft(current)
    this.publish(key)
  }

  clearAccount(userId: number): void {
    if (!validUserId(userId)) return
    const prefix = accountPrefix(userId)
    for (const key of this.contentEditRevisions.keys()) if (key.startsWith(prefix)) this.contentEditRevisions.delete(key)
    for (const key of this.departures.keys()) if (key.startsWith(prefix)) this.departures.delete(key)
    let changed = false
    for (const [key, snapshot] of this.drafts) {
      if (!key.startsWith(prefix)) continue
      this.drafts.delete(key)
      releaseArkmeComposerDraft(snapshot)
      changed = true
    }
    if (changed) this.publish(undefined, this.nativePersistence ? 'evict' : undefined)
  }

  private storeOrDelete(key: string, snapshot: ArkmeComposerDraftSnapshot, timing: 'edit' | 'preserve' = 'edit'): void {
    // A newly typed heading/list/fence has no visible text yet, but is still an editable draft.
    // Inspect the document: serializers may omit an empty heading or task item's Markdown source.
    const hasMarkdownStructure = snapshot.markdown?.document.content?.some(node => node.type !== 'paragraph' || (node.content?.length ?? 0) > 0)
    if (snapshot.extensionTarget === undefined && snapshot.text === '' && !hasMarkdownStructure && snapshot.attachments.length === 0 && snapshot.mentions.length === 0 && snapshot.emojis.length === 0) {
      if (!this.drafts.delete(key)) return
      this.publish(key)
      return
    }
    this.store(key, snapshot, timing)
  }

  private store(key: string, snapshot: ArkmeComposerDraftSnapshot, timing: 'edit' | 'preserve' = 'edit'): void {
    const current = this.get(key)
    const contentChanged = !sameDraftContent(current, snapshot)
    if (timing === 'edit' && contentChanged) this.contentEditRevisions.set(key, ++this.contentEditRevision)
    if (timing === 'edit' && current === EMPTY_DRAFT) this.departures.delete(key)
    const editedAtMillis = timing === 'preserve' ? arkmeDraftEditedAtMillis(snapshot)
      : contentChanged ? Date.now() : arkmeDraftEditedAtMillis(current)
    const leftAtMillis = timing === 'preserve' ? snapshot.leftAtMillis
      : current === EMPTY_DRAFT ? 0 : current.leftAtMillis ?? (arkmeDraftActivityAtMillis(current) || (contentChanged ? 0 : undefined))
    this.restoredKeys.delete(key)
    this.drafts.set(key, Object.freeze({
      text: snapshot.text,
      ...(editedAtMillis ? { editedAtMillis } : {}),
      ...(leftAtMillis === undefined ? {} : { leftAtMillis: arkmeDraftActivityAtMillis({ ...snapshot, leftAtMillis }) }),
      ...(snapshot.extensionTarget === undefined ? {} : { extensionTarget: snapshot.extensionTarget }),
      ...(snapshot.markdown === undefined ? {} : { markdown: snapshot.markdown }),
      attachments: Object.freeze([...snapshot.attachments]),
      mentions: Object.freeze(snapshot.mentions.map(mention => Object.freeze({ ...mention }))),
      emojis: Object.freeze(snapshot.emojis.map(emoji => Object.freeze({ ...emoji }))),
      ...(snapshot.fileSendIdentity === undefined ? {} : { fileSendIdentity: Object.freeze({ ...snapshot.fileSendIdentity }) }),
    }))
    this.publish(key)
  }

  private refreshPersisted(key?: string): void {
    const keys = key === undefined ? new Set([...this.persisted.keys(), ...this.drafts.keys()]) : [key]
    for (const changedKey of keys) {
      const draft = this.drafts.get(changedKey)
      const personal = isPersonalComposerDraftKey(changedKey)
      const persistedExtensionTarget = draft === undefined || personal ? undefined : draft.extensionTarget
      if (draft === undefined || (persistedExtensionTarget === undefined && draft.markdown === undefined && !draft.attachments.some(item => item.localFile !== undefined || item.asset !== undefined))) {
        this.persisted.delete(changedKey)
      } else {
        const persistedIdentity = personal && isExtensionFileSendIdentity(draft.fileSendIdentity)
          ? undefined
          : draft.fileSendIdentity
        const { extensionTarget: _omitPersonal, fileSendIdentity: _omitIdentity, ...rest } = draft
        this.persisted.set(changedKey, JSON.stringify([changedKey, { ...rest,
          ...(persistedExtensionTarget === undefined ? {} : { extensionTarget: persistedExtensionTarget }),
          ...(persistedIdentity === undefined ? {} : { fileSendIdentity: persistedIdentity }),
          attachments: draft.attachments.flatMap(item => { const value = durableComposerAttachment(item); return value ? [value] : [] }),
        }]))
      }
    }
  }

  private persistedPayload(): string { return `[${[...this.persisted.values()].join(',')}]` }

  private publish(key?: string, reason?: 'evict'): void {
    try {
      if (!this.nativePersistence) {
        // Persist only durable drafts. Plain typing must not serialize every other conversation.
        const before = key === undefined ? undefined : this.persisted.get(key)
        this.refreshPersisted(key)
        if (key === undefined || before !== this.persisted.get(key)) {
          this.pendingPersisted = this.persistedPayload()
        }
        // A failed write remains pending, including deletions. Plain edits retry
        // the cached payload without serializing unrelated durable drafts again.
        if (this.pendingPersisted !== undefined) {
          if (this.pendingPersisted !== this.lastPersisted) {
            this.storage?.setItem(ArkmeComposerDraftStore.storageKey, this.pendingPersisted)
            this.lastPersisted = this.pendingPersisted
          }
          this.pendingPersisted = undefined
        }
      }
    } catch { /* The Host still owns staged bytes and accepted send tasks. */ }
    this.revision += 1
    if (key !== undefined && this.drafts.has(key)) this.changeRevisions.set(key, this.revision)
    else if (key !== undefined) this.changeRevisions.delete(key)
    else for (const changedKey of this.changeRevisions.keys()) if (!this.drafts.has(changedKey)) this.changeRevisions.delete(changedKey)
    for (const listener of this.listeners) { if (reason) listener(key, reason); else listener(key) }
  }

}

function browserDraftStorage(): Storage | undefined { try { return typeof window === 'undefined' ? undefined : window.localStorage } catch { return undefined } }
export const arkmeComposerDraftStore = new ArkmeComposerDraftStore(browserDraftStorage())
arkmeSelfPrivacyAuthority.registerWithdrawalListener(userId => {
  arkmeComposerDraftStore.revokePersonalExtensionTargets(userId)
})
