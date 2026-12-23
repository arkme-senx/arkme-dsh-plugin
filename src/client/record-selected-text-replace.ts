// PARITY_SPEC: docs/feature-parity/non-blocking-record-reedit.md
import type { ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
import type { ArkmeMessageQuote } from '../message-quote.js'
import { quoteSourceContent } from '../message-quote.js'
import type { MessageSelectionTarget } from './ArkmeMessageTextSelection.js'
import { applyMessageTextReplacement, resolveMessageTextReplacement } from './message-text-replacement.js'
import type { RecordReeditPresentationView } from './record-reedit-background.js'
import { callArkme } from './api.js'

/** Reuse Record's versioned, durable submission; never overwrite another editor's draft. */
export async function prepareRecordSelectedTextReplace(target: MessageSelectionTarget, quote: ArkmeMessageQuote, signal: AbortSignal,
  guard: () => void, accepted: (job: RecordReeditPresentationView) => void, activeSubmission?: RecordReeditPresentationView) {
  guard(); signal.throwIfAborted()
  const range = resolveMessageTextReplacement(target.item, quote)
  const snapshot = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
    sourceRef: target.sourceRef, itemUid: target.item.itemUid,
  }, signal)
  signal.throwIfAborted(); guard()
  const matchesActiveSubmission = activeSubmission !== undefined
    && activeSubmission.itemUid === target.item.itemUid
    && activeSubmission.textContent === target.item.textContent
    && (activeSubmission.title ?? '') === (target.item.title ?? '')
  const sameAttachments = (left: readonly { selection: unknown }[], right: readonly { selection: unknown }[]) =>
    JSON.stringify(left.map(item => item.selection)) === JSON.stringify(right.map(item => item.selection))
  const sameMentions = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    JSON.stringify(left ?? []) === JSON.stringify(right ?? [])
  const draftMatchesActiveSubmission = matchesActiveSubmission && snapshot.draft !== undefined
    && snapshot.draft.textContent === activeSubmission.textContent
    && (snapshot.draft.title ?? '') === (activeSubmission.title ?? '')
    && sameAttachments(snapshot.draft.attachments ?? [], activeSubmission.attachments ?? [])
    && sameMentions(snapshot.draft.mentions, activeSubmission.mentions)
  if (snapshot.draft && !draftMatchesActiveSubmission) {
    throw new Error('这条消息有未提交的编辑草稿，请先在“重新编辑”中处理，草稿不会被覆盖')
  }
  const baseText = matchesActiveSubmission ? activeSubmission.textContent : snapshot.textContent
  const baseTitle = matchesActiveSubmission ? activeSubmission.title : snapshot.title
  const baseMentions = matchesActiveSubmission ? activeSubmission.mentions : snapshot.mentions
  const baseAttachments = matchesActiveSubmission ? activeSubmission.attachments : snapshot.attachments
  const expectedDraftRevision = snapshot.draft?.draftRevision ?? 0
  if (snapshot.itemUid !== target.item.itemUid || baseText !== target.item.textContent
    || (!matchesActiveSubmission && target.item.recordVersion !== undefined && snapshot.version !== target.item.recordVersion)
    || quoteSourceContent({ ...snapshot, title: baseTitle, textContent: baseText }) !== quoteSourceContent(target.item)) {
    throw new Error('消息已更新，请重新选择要替换的文字')
  }
  return { async save(value: string) {
    signal.throwIfAborted(); guard()
    const next = applyMessageTextReplacement(baseText, range, value, baseMentions)
    if (!next.text.trim() && !snapshot.hasVoice && !baseAttachments.length) throw new Error('消息内容不能为空')
    if (next.text.length > snapshot.maxTextLength) throw new Error(`消息最多 ${snapshot.maxTextLength} 个字符`)
    if (next.text === baseText) return
    const submitPayload = (draftRevision: number) => callArkme<ArkmeRecordReeditSubmissionView>('source.record-reedit.submit', {
      sourceRef: target.sourceRef, itemUid: target.item.itemUid, newText: next.text, mentions: next.mentions,
      expectedVersion: snapshot.version, expectedDraftRevision: draftRevision,
      attachments: baseAttachments.map(attachment => attachment.selection),
    }, signal)
    let result: ArkmeRecordReeditSubmissionView
    try {
      result = await submitPayload(expectedDraftRevision)
    } catch (caught) {
      if (!matchesActiveSubmission || expectedDraftRevision === 0 || !(caught instanceof Error) || !('body' in caught)
        || (caught as { body?: { code?: string } }).body?.code !== 'record-reedit-draft-changed') throw caught
      const refreshed = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
        sourceRef: target.sourceRef, itemUid: target.item.itemUid,
      }, signal)
      signal.throwIfAborted(); guard()
      if (refreshed.draft !== undefined) throw caught
      result = await submitPayload(0)
    }
    signal.throwIfAborted()
    const visibleBaseVersion = Math.max(snapshot.version, target.item.recordVersion ?? target.item.version ?? 1)
    const projectionBaseVersion = matchesActiveSubmission && ['pending', 'committing', 'uncertain'].includes(activeSubmission.state)
      ? Math.max(visibleBaseVersion + 1, activeSubmission.projectionBaseVersion ?? activeSubmission.baseVersion)
      : undefined
    accepted(projectionBaseVersion === undefined ? result : { ...result, projectionBaseVersion })
  } }
}
