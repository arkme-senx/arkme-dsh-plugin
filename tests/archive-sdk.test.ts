import { expect, it, vi } from 'vitest'
import { createArkmeSdk } from '../src/sdk/index.js'

const success = (value: unknown) => new Response(JSON.stringify({ ok: true, value }), { headers: { 'Content-Type': 'application/json' } })

it('discovers archive support and uses the same three Host operations without exposing owner IDs', async () => {
  const calls: unknown[] = []
  const priorities = new Map<string, unknown>()
  const sdk = createArkmeSdk({ fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body)); calls.push(body)
    priorities.set(body.operation, (init as RequestInit & { priority?: string })?.priority)
    if (body.operation === 'provider.capabilities') return success({ contractVersion: 1, features: { entityArchive: true } })
    return success({ effectiveArchived: true, selfArchived: false })
  } })
  await sdk.listArchives('cursor')
  await sdk.getArchiveStates(['opaque'])
  await expect(sdk.setArchiveState({ sourceRef: 'opaque', selfArchived: false, expectedRevision: 4 })).resolves.toMatchObject({ selfArchived: false, effectiveArchived: true })
  expect(calls).toContainEqual({ operation: 'archives.list', params: { cursor: 'cursor' } })
  expect(calls).toContainEqual({ operation: 'archives.state', params: { sourceRefs: ['opaque'] } })
  expect(calls).toContainEqual({ operation: 'archives.set', params: { sourceRef: 'opaque', selfArchived: false, expectedRevision: 4 } })
  await expect(sdk.setArchiveState({ sourceRef: 'opaque', selfArchived: true, expectedRevision: -1 })).rejects.toThrow()

  await sdk.archiveRecord('topic-ref', 'msg-ref')
  await sdk.unarchiveRecord('topic-ref', 'msg-ref', 4)
  await sdk.listArchivedRecordTopics()
  await sdk.listArchivedTopicRecords('topic-ref', { limit: 30, cursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' } })
  await sdk.listArchivedRecordUids()
  expect(calls).toContainEqual({ operation: 'archives.records.archive', params: { sourceRef: 'topic-ref', messageActionRef: 'msg-ref' } })
  expect(calls).toContainEqual({ operation: 'archives.records.unarchive', params: { sourceRef: 'topic-ref', messageActionRef: 'msg-ref', expectedRevision: 4 } })
  expect(calls).toContainEqual({ operation: 'archives.records.topics', params: {} })
  expect(calls).toContainEqual({ operation: 'archives.records.page', params: { sourceRef: 'topic-ref', limit: 30, cursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' } } })
  expect(calls).toContainEqual({ operation: 'archives.records.uids', params: {} })
  expect(priorities.get('archives.set')).toBe('high')
  expect(priorities.get('archives.records.archive')).toBe('high')
  expect(priorities.get('archives.records.unarchive')).toBe('high')
  await expect(sdk.unarchiveRecord('topic-ref', 'msg-ref', -1)).rejects.toThrow()
})

it('fails explicitly on unsupported Hosts and propagates cancellation', async () => {
  const fetchImpl = vi.fn(async () => success({ contractVersion: 1, features: {} }))
  const sdk = createArkmeSdk({ fetchImpl })
  await expect(sdk.listArchives()).rejects.toThrow()
  expect(fetchImpl).toHaveBeenCalledOnce()
  const controller = new AbortController(); controller.abort()
  await expect(sdk.getArchiveStates(['opaque'], controller.signal)).rejects.toThrow()
})
