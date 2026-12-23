import { beforeEach, expect, it, vi } from 'vitest'
import { prepareRecordSelectedTextReplace } from '../src/client/record-selected-text-replace.js'
import { callArkme } from '../src/client/api.js'
import type { ArkmeTimelineItem } from '../src/types.js'
vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))
const target = { sourceRef: 'source', item: { itemUid: 'one', textContent: '词 词', textFormat: 'plain', recordVersion: 3 } as ArkmeTimelineItem }
const quote = { version: 1 as const, projection: 'arkme-text-v1' as const, sourceDigest: 'a'.repeat(64), start: 2, end: 3, text: '词', prefix: '词 ', suffix: '' }
const snapshot = { itemUid: 'one', textContent: '词 词', textFormat: 'plain', version: 3, maxTextLength: 100, hasVoice: false,
  attachments: [{ selection: { fileAssetUid: 'asset1' } }] }
beforeEach(() => vi.mocked(callArkme).mockReset())
it('keeps attachments, CAS version, mentions and existing submission recovery', async () => {
  const receipt = { submissionId: 'job', state: 'pending' }, accepted = vi.fn()
  vi.mocked(callArkme).mockResolvedValueOnce(snapshot).mockResolvedValueOnce(receipt)
  const session = await prepareRecordSelectedTextReplace(target, quote, new AbortController().signal, () => {}, accepted)
  await session.save('新词')
  expect(callArkme).toHaveBeenLastCalledWith('source.record-reedit.submit', expect.objectContaining({ newText: '词 新词', expectedVersion: 3, expectedDraftRevision: 0,
    attachments: [{ fileAssetUid: 'asset1' }], mentions: [] }), expect.any(AbortSignal))
  expect(accepted).toHaveBeenCalledWith(receipt)
})
it.each([
  [{ ...snapshot, draft: { draftRevision: 1 } }, '草稿'],
  [{ ...snapshot, version: 4 }, '消息已更新'],
  [{ ...snapshot, textContent: '词 另一个词' }, '消息已更新'],
])('does not overwrite a draft or a newer remote version', async (detail, error) => {
  vi.mocked(callArkme).mockResolvedValueOnce(detail)
  await expect(prepareRecordSelectedTextReplace(target, quote, new AbortController().signal, () => {}, vi.fn())).rejects.toThrow(error)
  expect(callArkme).toHaveBeenCalledTimes(1)
})
it('checks account and editor ownership again immediately before submitting', async () => {
  vi.mocked(callArkme).mockResolvedValueOnce(snapshot)
  let switched = false
  const session = await prepareRecordSelectedTextReplace(target, quote, new AbortController().signal, () => { if (switched) throw new Error('账号已变化') }, vi.fn())
  switched = true
  await expect(session.save('新词')).rejects.toThrow('账号已变化')
  expect(callArkme).toHaveBeenCalledTimes(1)
})
it('allows selected-text replacement on top of an active in-flight submission and retries once if prior draft retired', async () => {
  const active = { submissionId: 'job-1', itemUid: 'one', baseVersion: 3, state: 'pending' as const, title: '', textContent: '新 词', attachments: [{ selection: { fileAssetUid: 'asset1' }, asset: { fileAssetUid: 'asset1', fileName: 'a.png', mimeType: 'image/png', size: 1 } }] }
  const projectedTarget = { sourceRef: 'source', item: { itemUid: 'one', textContent: '新 词', textFormat: 'plain', recordVersion: 3 } as ArkmeTimelineItem }
  const projectedQuote = { version: 1 as const, projection: 'arkme-text-v1' as const, sourceDigest: 'a'.repeat(64), start: 2, end: 3, text: '词', prefix: '新 ', suffix: '' }
  const receipt = { submissionId: 'job-2', state: 'pending' }, accepted = vi.fn()
  const draftChanged = Object.assign(new Error('草稿变化'), { body: { code: 'record-reedit-draft-changed' } })
  vi.mocked(callArkme)
    .mockResolvedValueOnce({ ...snapshot, title: '', draft: { draftRevision: 1, title: '', textContent: '新 词', attachments: [{ selection: { fileAssetUid: 'asset1' } }] } })
    .mockRejectedValueOnce(draftChanged)
    .mockResolvedValueOnce({ ...snapshot, title: '', version: 4, textContent: '新 词' })
    .mockResolvedValueOnce(receipt)
  const session = await prepareRecordSelectedTextReplace(projectedTarget, projectedQuote, new AbortController().signal, () => {}, accepted, active)
  await session.save('字')
  expect(callArkme).toHaveBeenLastCalledWith('source.record-reedit.submit', expect.objectContaining({
    newText: '新 字', expectedDraftRevision: 0,
  }), expect.any(AbortSignal))
  expect(accepted).toHaveBeenCalledWith({ ...receipt, projectionBaseVersion: 4 })
})
it('refuses selected-text replacement when another window changed draft attachments or mentions on identical text', async () => {
  const active = { submissionId: 'job-1', itemUid: 'one', baseVersion: 3, state: 'pending' as const, title: '', textContent: '新 词',
    attachments: [{ selection: { fileAssetUid: 'asset1' }, asset: { fileAssetUid: 'asset1', fileName: 'a.png', mimeType: 'image/png', size: 1 } }] }
  const projectedTarget = { sourceRef: 'source', item: { itemUid: 'one', textContent: '新 词', textFormat: 'plain', recordVersion: 3 } as ArkmeTimelineItem }
  const projectedQuote = { version: 1 as const, projection: 'arkme-text-v1' as const, sourceDigest: 'a'.repeat(64), start: 2, end: 3, text: '词', prefix: '新 ', suffix: '' }
  vi.mocked(callArkme).mockResolvedValueOnce({
    ...snapshot, title: '',
    draft: { draftRevision: 2, title: '', textContent: '新 词', attachments: [{ selection: { fileAssetUid: 'asset-other' } }] },
  })
  await expect(prepareRecordSelectedTextReplace(projectedTarget, projectedQuote, new AbortController().signal, () => {}, vi.fn(), active))
    .rejects.toThrow('草稿')
  vi.mocked(callArkme).mockResolvedValueOnce({
    ...snapshot, title: '',
    draft: { draftRevision: 2, title: '', textContent: '新 词', attachments: [{ selection: { fileAssetUid: 'asset1' } }], mentions: [{ userId: 9, name: 'bob' }] },
  })
  await expect(prepareRecordSelectedTextReplace(projectedTarget, projectedQuote, new AbortController().signal, () => {}, vi.fn(), active))
    .rejects.toThrow('草稿')
})
