import { expect, it, vi } from 'vitest'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import type { ArkmeService } from '../src/arkme-service.js'
import type { ArkmeHostOperation } from '../src/types.js'

it('routes UI/SDK archive requests to one owner and rejects incomplete CAS writes', async () => {
  const service = {
    listArchives: vi.fn(),
    getArchiveStates: vi.fn(),
    setArchiveState: vi.fn(),
    archiveRecord: vi.fn(),
    unarchiveRecord: vi.fn(),
    listArchivedRecordTopics: vi.fn(),
    listArchivedTopicRecords: vi.fn(),
    listArchivedRecordUids: vi.fn(),
  }
  const dispatch = (operation: ArkmeHostOperation, params: Record<string, unknown>) =>
    dispatchArkmeHostOperation(service as unknown as ArkmeService, operation, params)

  await dispatch('archives.list', { cursor: 'opaque-page' })
  expect(service.listArchives).toHaveBeenCalledWith('opaque-page', undefined)
  await dispatch('archives.state', { sourceRefs: ['opaque'] })
  expect(service.getArchiveStates).toHaveBeenCalledWith(['opaque'], undefined)
  for (const params of [{ sourceRef: 'opaque', selfArchived: true }, { sourceRef: 'opaque', selfArchived: 'true', expectedRevision: 0 }, { sourceRef: 'opaque', selfArchived: true, expectedRevision: -1 }]) {
    await expect(dispatch('archives.set', params)).rejects.toThrow()
  }
  expect(service.setArchiveState).not.toHaveBeenCalled()
  await dispatch('archives.set', { sourceRef: 'opaque', selfArchived: true, expectedRevision: 0 })
  expect(service.setArchiveState).toHaveBeenCalledExactlyOnceWith({ sourceRef: 'opaque', selfArchived: true, expectedRevision: 0 }, undefined)

  // Single-record archive routing & input validation
  await expect(dispatch('archives.records.archive', { sourceRef: 'topic-ref' })).rejects.toThrow()
  await dispatch('archives.records.archive', { sourceRef: 'topic-ref', messageActionRef: 'msg-ref' })
  expect(service.archiveRecord).toHaveBeenCalledExactlyOnceWith('topic-ref', 'msg-ref', undefined)

  for (const bad of [
    { sourceRef: 'topic-ref', messageActionRef: 'msg-ref' },
    { sourceRef: 'topic-ref', messageActionRef: 'msg-ref', expectedRevision: -1 },
    { sourceRef: 'topic-ref', messageActionRef: 'msg-ref', expectedRevision: '2' },
  ]) {
    await expect(dispatch('archives.records.unarchive', bad)).rejects.toThrow()
  }
  await dispatch('archives.records.unarchive', { sourceRef: 'topic-ref', messageActionRef: 'msg-ref', expectedRevision: 4 })
  expect(service.unarchiveRecord).toHaveBeenCalledExactlyOnceWith('topic-ref', 'msg-ref', 4, undefined)

  await dispatch('archives.records.topics', {})
  expect(service.listArchivedRecordTopics).toHaveBeenCalledExactlyOnceWith(undefined)

  await expect(dispatch('archives.records.page', {})).rejects.toThrow()
  await dispatch('archives.records.page', { sourceRef: 'topic-ref', limit: 20, cursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' } })
  expect(service.listArchivedTopicRecords).toHaveBeenCalledExactlyOnceWith('topic-ref', {
    limit: 20,
    cursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' },
  })

  await dispatch('archives.records.uids', {})
  expect(service.listArchivedRecordUids).toHaveBeenCalledExactlyOnceWith(undefined)
})
