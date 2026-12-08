import { describe, expect, it, vi } from 'vitest'
import { ArchiveService } from '../../src/services/archive-service.js'
import { ChatService } from '../../src/services/chat-service.js'
import { RecordService } from '../../src/services/record-service.js'
import { SourceService } from '../../src/services/source-service.js'
import type { ProfileService } from '../../src/services/profile-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../../src/services/service.js'

const normal = { entity_type: 1, entity_uid: 'child', owner_available: true, self_status: 1, effective_status: 1, revision: 0, display_archive_at: 0 }
const inherited = { ...normal, effective_status: 2, display_archive_at: 100, inherited_from: { entity_type: 1, entity_uid: 'parent' }, inherited_from_summary: { title: '父主题', privacy_locked: false } }

async function fixture() {
  let session = { userId: 42, accessToken: 'fixture-access', refreshToken: 'fixture-refresh' }
  const post = vi.fn()
  const invalidate = vi.fn()
  const runtime = {
    config: { maxTextLength: 40000 },
    requireSession: async () => session, accountScopedSession: async () => session,
    stateStore: { uniqueCode: async () => 'archive-fixture-signing-key' },
    runCompositeOwnerRead: async (_route: string, _params: unknown, read: (signal: AbortSignal) => Promise<unknown>, signal?: AbortSignal) => read(signal ?? new AbortController().signal),
    withOwnerReadInvalidation: async (_route: string, write: () => Promise<unknown>) => { try { return await write() } finally { invalidate() } },
    authenticatedPost: post,
  } as unknown as ServiceRuntime
  const sources = new SourceService(runtime, {} as ProfileService, {} as never)
  const directory = vi.spyOn(sources, 'invalidateSourceListCache').mockImplementation(() => {})
  const service = new ArchiveService(runtime, sources)
  const ref = await sources.sealSourceRef(42, 'topic', 'child', 'Child')
  return { runtime, service, sources, post, invalidate, directory, ref, switchAccount: () => { session = { ...session, userId: 99 } } }
}

describe('Archive Host owner', () => {
  it('preserves independent and inherited states, opaque identity and page cursor', async () => {
    const f = await fixture()
    f.post.mockResolvedValue({ items: [{ ...inherited, title: 'secret title', privacy_locked: true }], has_more: true, next_cursor: 'next' })
    const page = await f.service.list()
    expect(page).toMatchObject({ hasMore: true, nextCursor: 'next', items: [{ selfArchived: false, effectiveArchived: true, privacyLocked: true, source: { displayName: '隐私主题' } }] })
    expect(JSON.stringify(page)).not.toContain('secret title')
    expect(JSON.stringify(page)).not.toContain('entity_uid')
    const item = page.items[0]!
    expect(item.inheritedFromSummary).toEqual({ title: '父主题', privacyLocked: false })
    expect(await f.sources.openSourceRef(item.inheritedFrom!.sourceRef, 42)).toMatchObject({ ownerRef: 'parent' })
    await expect(f.sources.openSourceRef(item.sourceRef, 99)).rejects.toThrow()
    f.post.mockResolvedValue({ items: [inherited] })
    expect(await f.service.states([f.ref])).toMatchObject([{ sourceRef: f.ref, selfArchived: false, effectiveArchived: true, revision: 0 }])
  })

  it('masks source titles independently of the child and uses only the list response', async () => {
    const f = await fixture()
    f.post.mockResolvedValue({ items: [{ ...inherited, title: '公开子主题', privacy_locked: false,
      inherited_from_summary: { title: 'private source title', privacy_locked: true } }], has_more: false })
    const page = await f.service.list()
    expect(page.items[0]!.inheritedFromSummary).toEqual({title: '隐私主题', privacyLocked: true})
    expect(JSON.stringify(page)).not.toContain('private source title')
    expect(f.post).toHaveBeenCalledOnce()
  })

  it.each([undefined, null, {}, {title: 'source'}, {title: 4, privacy_locked: false}])('rejects an absent or malformed inherited summary %o', async summary => {
    const f = await fixture()
    f.post.mockResolvedValue({items: [{...inherited, title: 'child', privacy_locked: false, inherited_from_summary: summary}], has_more: false})
    await expect(f.service.list()).rejects.toThrow('归档数据无效')
  })

  it('forwards CAS once and keeps effective archive when an ancestor still applies', async () => {
    const f = await fixture()
    f.post.mockResolvedValue({ ...inherited, revision: 4, state_changed: true, effective_changed_count: 0 })
    const result = await f.service.set({ sourceRef: f.ref, selfArchived: false, expectedRevision: 3 })
    expect(result).toMatchObject({ selfArchived: false, effectiveArchived: true, revision: 4, stateChanged: true, effectiveChangedCount: 0 })
    expect(f.post).toHaveBeenCalledExactlyOnceWith('/api/v1/archives/set', { entity_type: 1, entity_uid: 'child', self_status: 1, expected_revision: 3 }, expect.anything(), undefined, { trackWriteOutcome: true })
    expect(f.directory).toHaveBeenCalledWith(42, 'send_to_self')
    expect(f.invalidate).toHaveBeenCalledOnce()
  })

  it.each(['ARCHIVE_REVISION_CONFLICT', 'write-outcome-unknown'])('does not retry %s and invalidates stale directory flights', async code => {
    const f = await fixture()
    f.post.mockRejectedValue(new Error(code))
    await expect(f.service.set({ sourceRef: f.ref, selfArchived: true, expectedRevision: 0 })).rejects.toThrow(code)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.directory).toHaveBeenCalledOnce()
  })

  it('rejects foreign references, duplicate identities, cancellation and late account results', async () => {
    const f = await fixture()
    const foreign = await f.sources.sealSourceRef(99, 'topic', 'child', 'foreign')
    await expect(f.service.states([foreign])).rejects.toThrow()
    await expect(f.service.states([f.ref, f.ref])).rejects.toThrow()
    const abort = new AbortController(); abort.abort()
    await expect(f.service.set({ sourceRef: f.ref, selfArchived: true, expectedRevision: 0 }, abort.signal)).rejects.toThrow()
    expect(f.post).not.toHaveBeenCalled()
    f.post.mockImplementation(async () => { f.switchAccount(); return { items: [normal] } })
    await expect(f.service.states([f.ref])).rejects.toThrow('账号已变化')
  })

  it.each([{ self_status: '2' }, { effective_status: 3 }, { revision: -1 }, { entity_type: 5 }, { entity_uid: 'other' }])('fails closed on malformed owner state %o', async patch => {
    const f = await fixture()
    f.post.mockResolvedValue({ items: [{ ...normal, ...patch }] })
    await expect(f.service.states([f.ref])).rejects.toThrow()
  })
})

describe('Single-record archive Host owner', () => {
  const topicMarker = (uid: string, archived = false, available = true) => ({
    entity_type: 1,
    entity_uid: uid,
    owner_available: available,
    self_status: archived ? 2 : 1,
    effective_status: archived ? 2 : 1,
    revision: 0,
    display_archive_at: archived ? 1700000000000 : 0,
  })

  const recordMarker = (archived: boolean, revision: number, available = true, stateChanged = true) => ({
    entity_type: 2,
    entity_uid: 'rec-1',
    owner_available: available,
    self_status: archived ? 2 : 1,
    effective_status: archived ? 2 : 1,
    revision,
    display_archive_at: archived ? 1700000000100 : 0,
    state_changed: stateChanged,
  })

  async function recordFixture(archiveRevision?: number) {
    const f = await fixture()
    f.service.recordDeps = {
      resolveTopicRecordTarget: vi.fn(async () => ({
        viewerUserId: 42,
        topicUid: 'child',
        recordUid: 'rec-1',
        ...(archiveRevision === undefined ? {} : { archiveRevision }),
      })),
      hydrateArchivedTopicRecords: vi.fn(async ({ rawRecords, sourceRef, topicTitle }) => rawRecords.map(raw => ({
        itemUid: String(raw.record_uid),
        title: '',
        textContent: String(raw.text ?? ''),
        sendAtMillis: Number(raw.send_at ?? 0),
        isMe: true,
        senderName: '我',
        messageActionRef: `signed:${sourceRef}:${String(raw.record_uid)}`,
        selfTopic: { topicHierarchyKey: 'child-key', sourceRef, title: topicTitle },
      }))),
    }
    return f
  }

  it('archives record entity_type=2 in 1 RTT with server-side policy guards and hydrated revision', async () => {
    const f = await recordFixture(3)
    f.post.mockResolvedValueOnce(recordMarker(true, 4, true, true))
    const result = await f.service.archiveRecord(f.ref, 'msg-ref')
    expect(result).toEqual({
      alreadyArchived: false,
      state: {
        entityType: 'record',
        recordUid: 'rec-1',
        ownerAvailable: true,
        archived: true,
        revision: 4,
        displayArchiveAt: 1700000000100,
      },
    })
    expect(f.post).toHaveBeenCalledExactlyOnceWith('/api/v1/archives/set', {
      entity_type: 2,
      entity_uid: 'rec-1',
      self_status: 2,
      expected_revision: 3,
      topic_uid: 'child',
      reject_privacy_locked: true,
      reject_archived_topic: true,
      reject_dsh_agent_input: true,
    }, expect.anything(), undefined, { trackWriteOutcome: true })
    expect(f.directory).toHaveBeenCalledWith(42, 'send_to_self')
  })

  it('maps server-side archived-topic guard 40922 to record-archive-unavailable in 1 RTT', async () => {
    const f = await recordFixture(0)
    f.post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-40922', 'ARCHIVE_TOPIC_ARCHIVED', false, 200))
    await expect(f.service.archiveRecord(f.ref, 'msg-ref')).rejects.toMatchObject({
      code: 'record-archive-unavailable',
      message: '已归档主题内的快记暂不能单独归档',
    })
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('returns alreadyArchived=true in 1 RTT when server reports idempotent state_changed=false', async () => {
    const f = await recordFixture(0)
    f.post.mockResolvedValueOnce(recordMarker(true, 5, true, false))
    const result = await f.service.archiveRecord(f.ref, 'msg-ref')
    expect(result.alreadyArchived).toBe(true)
    expect(result.state.archived).toBe(true)
    expect(result.state.revision).toBe(5)
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('maps unavailable server error 40001 to record-archive-unavailable in 1 RTT', async () => {
    const f = await recordFixture(0)
    f.post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-40001', 'archive target unavailable', false, 200))
    await expect(f.service.archiveRecord(f.ref, 'msg-ref')).rejects.toMatchObject({
      code: 'record-archive-unavailable',
      message: '这条快记暂不能归档',
    })
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('self-heals once when timeline archiveRevision is stale (40921) and fails cleanly on repeated conflict', async () => {
    const f = await recordFixture(0)
    f.post
      .mockRejectedValueOnce(new ArkmePluginError('arkme-code-40921', 'ARCHIVE_REVISION_CONFLICT', false, 200))
      .mockResolvedValueOnce({ items: [recordMarker(false, 2)] })
      .mockResolvedValueOnce(recordMarker(true, 3, true, true))
    const healed = await f.service.archiveRecord(f.ref, 'msg-ref')
    expect(healed.alreadyArchived).toBe(false)
    expect(healed.state.revision).toBe(3)
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.post).toHaveBeenNthCalledWith(2, '/api/v1/archives/states/query', {
      entities: [{ entity_type: 2, entity_uid: 'rec-1' }],
    }, expect.anything(), undefined, { bypassCache: true, cacheMs: 0, lane: 'interactive-read' })
    expect(f.post).toHaveBeenNthCalledWith(3, '/api/v1/archives/set', expect.objectContaining({
      expected_revision: 2,
      topic_uid: 'child',
      reject_archived_topic: true,
    }), expect.anything(), undefined, { trackWriteOutcome: true })

    const repeatedConflict = await recordFixture(0)
    repeatedConflict.post
      .mockRejectedValueOnce(new ArkmePluginError('arkme-code-40921', 'ARCHIVE_REVISION_CONFLICT', false, 200))
      .mockResolvedValueOnce({ items: [recordMarker(false, 2)] })
      .mockRejectedValueOnce(new Error('ARCHIVE_REVISION_CONFLICT (40921)'))
    await expect(repeatedConflict.service.archiveRecord(repeatedConflict.ref, 'msg-ref')).rejects.toMatchObject({
      code: 'record-archive-conflict',
      message: '操作未确认，请刷新当前状态后重试',
    })
    expect(repeatedConflict.post).toHaveBeenCalledTimes(3)
  })

  it('unarchives record in 1 RTT with captured revision without blocking on topic archive status', async () => {
    const f = await recordFixture()
    f.post.mockResolvedValueOnce(recordMarker(false, 5, true, true))
    const state = await f.service.unarchiveRecord(f.ref, 'msg-ref', 4)
    expect(state).toMatchObject({ entityType: 'record', recordUid: 'rec-1', archived: false, revision: 5 })
    expect(f.post).toHaveBeenCalledExactlyOnceWith('/api/v1/archives/set', {
      entity_type: 2,
      entity_uid: 'rec-1',
      self_status: 1,
      expected_revision: 4,
      topic_uid: 'child',
      reject_privacy_locked: true,
      reject_archived_topic: false,
      reject_dsh_agent_input: true,
    }, expect.anything(), undefined, { trackWriteOutcome: true })
    expect(f.directory).toHaveBeenCalledWith(42, 'send_to_self')
  })

  it('lists archived record topics, masks private titles, and rejects duplicates', async () => {
    const f = await recordFixture()
    f.post.mockResolvedValueOnce({
      items: [
        { topic_uid: 'topic-a', topic_title: '读书', privacy_locked: false, archived_count: 2, latest_archived_at: 1700000000100 },
        { topic_uid: 'topic-b', topic_title: '不可泄露标题', privacy_locked: true, archived_count: 1, latest_archived_at: 1700000000050 },
      ],
    })
    const topics = await f.service.listArchivedRecordTopics()
    expect(topics).toHaveLength(2)
    expect(topics[0]).toMatchObject({ title: '读书', privacyLocked: false, count: 2, latestArchivedAt: 1700000000100 })
    expect(topics[1]).toMatchObject({ title: '隐私主题', privacyLocked: true, count: 1 })
    expect(JSON.stringify(topics)).not.toContain('不可泄露标题')
  })

  it('hydrates archived topic records, advances past filtered-empty pages, rejects stuck cursors, and blocks privacy_state=2', async () => {
    const f = await recordFixture()
    ;(f.service.recordDeps!.hydrateArchivedTopicRecords as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async ({ rawRecords, sourceRef, topicTitle }) => rawRecords.map((raw: Record<string, unknown>) => ({
        itemUid: String(raw.record_uid),
        title: '',
        textContent: String(raw.text ?? ''),
        sendAtMillis: Number(raw.send_at ?? 0),
        isMe: true,
        senderName: '我',
        messageActionRef: `signed:${sourceRef}:${String(raw.record_uid)}`,
        selfTopic: { topicHierarchyKey: 'child-key', sourceRef, title: topicTitle },
      })))
    f.post
      .mockResolvedValueOnce({
        topic_uid: 'child',
        topic_title: '读书',
        privacy_state: 1,
        has_more: true,
        next_cursor_send_at: 1700000000100,
        next_cursor_record_uid: 'rec-locked',
        records: [
          { record_uid: 'rec-locked', text: '被过滤', send_at: 1700000000100, archive: { ...recordMarker(true, 2), entity_uid: 'rec-locked' } },
        ],
      })
      .mockResolvedValueOnce({
        topic_uid: 'child',
        topic_title: '读书',
        privacy_state: 1,
        has_more: true,
        next_cursor_send_at: 1700000000000,
        next_cursor_record_uid: 'rec-1',
        records: [
          { record_uid: 'rec-1', text: '归档的快记', send_at: 1700000000000, archive: recordMarker(true, 4) },
        ],
      })
    const page = await f.service.listArchivedTopicRecords(f.ref)
    expect(page.topicTitle).toBe('读书')
    expect(page.hasMore).toBe(true)
    expect(page.nextCursor).toEqual({ sendAtMillis: 1700000000000, itemUid: 'rec-1' })
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]!.state.revision).toBe(4)
    expect(page.entries[0]!.item.textContent).toBe('归档的快记')
    const passedRaw = (f.service.recordDeps!.hydrateArchivedTopicRecords as ReturnType<typeof vi.fn>).mock.calls[1]![0].rawRecords[0]
    expect(passedRaw.archive).toBeUndefined()

    // Non-advancing cursor must fail closed
    f.post.mockResolvedValueOnce({
      topic_uid: 'child',
      topic_title: '读书',
      privacy_state: 1,
      has_more: true,
      next_cursor_send_at: 1700000000000,
      next_cursor_record_uid: 'rec-1',
      records: [],
    })
    await expect(f.service.listArchivedTopicRecords(f.ref, { cursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' } })).rejects.toThrow('归档数据无效')

    f.post.mockResolvedValueOnce({ topic_uid: 'child', topic_title: '私密', privacy_state: 2, has_more: false, records: [] })
    await expect(f.service.listArchivedTopicRecords(f.ref)).rejects.toMatchObject({ code: 'topic-privacy-locked' })
  })

  it('paginates archived record UIDs across cursors until last page', async () => {
    const f = await recordFixture()
    f.post
      .mockResolvedValueOnce({ items: [recordMarker(true, 1)], has_more: true, next_cursor: 'page-2' })
      .mockResolvedValueOnce({ items: [{ ...recordMarker(true, 2), entity_uid: 'rec-2' }], has_more: false })
    const uids = await f.service.listArchivedRecordUids()
    expect(uids).toEqual(['rec-1', 'rec-2'])
    expect(f.post).toHaveBeenNthCalledWith(1, '/api/v1/archives/list', { entity_type: 2, limit: 100 }, expect.anything(), expect.anything(), { lane: 'interactive-read' })
    expect(f.post).toHaveBeenNthCalledWith(2, '/api/v1/archives/list', { entity_type: 2, limit: 100, cursor: 'page-2' }, expect.anything(), expect.anything(), { lane: 'interactive-read' })
  })
})

describe('Single-record archive real Host auth, live policy, and privacy hydration', () => {
  async function realHostFixture(lockedRecordUids: ReadonlySet<string> = new Set()) {
    const f = await fixture()
    const media = {
      hydrateRecordMediaPage: vi.fn(async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set<string>() })),
      richContentBlocks: vi.fn(() => []),
      recordMediaUnavailable: vi.fn(() => false),
    }
    const privacy = { lockedRecordUids: vi.fn(async () => lockedRecordUids) }
    const record = new RecordService(f.runtime, media as never, f.sources, privacy as never)
    const chat = new ChatService(
      f.runtime,
      f.sources,
      {} as never,
      media as never,
      record,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      privacy as never,
    )
    f.service.recordDeps = {
      resolveTopicRecordTarget: (sourceRef, messageActionRef) => chat.resolveTopicRecordArchiveTarget(sourceRef, messageActionRef),
      verifyTopicRecordPolicy: input => chat.verifyTopicRecordArchivePolicy(input),
      hydrateArchivedTopicRecords: input => chat.hydrateArchivedTopicRecords(input),
    }
    const otherTopicRef = await f.sources.sealSourceRef(42, 'topic', 'other-topic', 'Other')
    const selfRef = await f.sources.sealSourceRef(42, 'send_to_self', 'send_to_self', '全部')
    return { ...f, chat, record, otherTopicRef, selfRef }
  }

  it('rejects tampered action refs, cross-topic refs, non-topic sources, and foreign accounts', async () => {
    const f = await realHostFixture()
    const session = await f.runtime.requireSession()
    const hydrated = await f.chat.hydrateArchivedTopicRecords({
      session,
      sourceRef: f.ref,
      topicUid: 'child',
      topicTitle: 'Child',
      rawRecords: [{ record_uid: 'rec-real', owner_user_id: 42, text_content: '正文', send_at: 1700000000000, status: 1, content_access_state: 1 }],
    })
    expect(hydrated).toHaveLength(1)
    const validActionRef = hydrated[0]!.messageActionRef!
    expect(validActionRef).toContain('arkme-message-action-v1.')

    // Tampered signature
    await expect(f.service.archiveRecord(f.ref, `${validActionRef}tampered`)).rejects.toMatchObject({ code: 'message-action-ref-invalid' })
    // Cross-topic ref mismatch
    await expect(f.service.archiveRecord(f.otherTopicRef, validActionRef)).rejects.toMatchObject({ code: 'message-action-ref-invalid' })
    // Non-topic source
    await expect(f.service.archiveRecord(f.selfRef, validActionRef)).rejects.toMatchObject({ code: 'archive-target-invalid' })
    // Foreign account
    f.switchAccount()
    await expect(f.service.archiveRecord(f.ref, validActionRef)).rejects.toThrow()
    expect(f.post).not.toHaveBeenCalled()
  })

  it('maps server-side privacy, DSH, and topic-archived policy rejections in 1 RTT and seals archive_revision into action refs', async () => {
    const f = await realHostFixture()
    const session = await f.runtime.requireSession()
    const hydrated = await f.chat.hydrateArchivedTopicRecords({
      session,
      sourceRef: f.ref,
      topicUid: 'child',
      topicTitle: 'Child',
      rawRecords: [{ record_uid: 'rec-real', owner_user_id: 42, text_content: '正文', send_at: 1700000000000, status: 1, content_access_state: 1, archive_revision: 6 }],
    })
    const actionRef = hydrated[0]!.messageActionRef!
    const target = await f.chat.resolveTopicRecordArchiveTarget(f.ref, actionRef)
    expect(target).toEqual({ viewerUserId: 42, topicUid: 'child', recordUid: 'rec-real', archiveRevision: 6 })

    // 1) Viewing or primary topic became privacy-locked (40321)
    f.post.mockRejectedValue(new ArkmePluginError('arkme-code-40321', 'ARCHIVE_TOPIC_PRIVACY_LOCKED', false, 200))
    await expect(f.service.archiveRecord(f.ref, actionRef)).rejects.toMatchObject({ code: 'topic-privacy-locked' })
    await expect(f.service.unarchiveRecord(f.ref, actionRef, 1)).rejects.toMatchObject({ code: 'topic-privacy-locked' })
    expect(f.post).toHaveBeenCalledWith('/api/v1/archives/set', expect.objectContaining({
      entity_uid: 'rec-real',
      expected_revision: 6,
      topic_uid: 'child',
      reject_privacy_locked: true,
      reject_archived_topic: true,
      reject_dsh_agent_input: true,
    }), expect.anything(), undefined, { trackWriteOutcome: true })

    // 2) Record became privacy-locked (40322)
    f.post.mockRejectedValue(new ArkmePluginError('arkme-code-40322', 'ARCHIVE_RECORD_PRIVACY_LOCKED', false, 200))
    await expect(f.service.archiveRecord(f.ref, actionRef)).rejects.toMatchObject({ code: 'record-privacy-locked' })
    await expect(f.service.unarchiveRecord(f.ref, actionRef, 1)).rejects.toMatchObject({ code: 'record-privacy-locked' })

    // 3) Viewing or primary topic is non-personal / DSH system topic (40021)
    f.post.mockRejectedValue(new ArkmePluginError('arkme-code-40021', 'ARCHIVE_TARGET_INVALID', false, 200))
    await expect(f.service.archiveRecord(f.ref, actionRef)).rejects.toMatchObject({ code: 'archive-target-invalid' })

    // 4) Topic is archived (40922)
    f.post.mockRejectedValue(new ArkmePluginError('arkme-code-40922', 'ARCHIVE_TOPIC_ARCHIVED', false, 200))
    await expect(f.service.archiveRecord(f.ref, actionRef)).rejects.toMatchObject({
      code: 'record-archive-unavailable',
      message: '已归档主题内的快记暂不能单独归档',
    })
  })

  it('filters privacy-locked and DSH records during real archived record hydration', async () => {
    const f = await realHostFixture(new Set(['rec-locked-snapshot']))
    const session = await f.runtime.requireSession()
    const items = await f.chat.hydrateArchivedTopicRecords({
      session,
      sourceRef: f.ref,
      topicUid: 'child',
      topicTitle: 'Child',
      rawRecords: [
        { record_uid: 'rec-ok', owner_user_id: 42, text_content: '正常归档快记', send_at: 1700000000003, status: 1, content_access_state: 1 },
        { record_uid: 'rec-locked-inline', owner_user_id: 42, text_content: '行内隐私锁', send_at: 1700000000002, status: 1, content_access_state: 2 },
        { record_uid: 'rec-locked-snapshot', owner_user_id: 42, text_content: '快照隐私锁', send_at: 1700000000001, status: 1, content_access_state: 1 },
        { record_uid: 'rec-dsh', owner_user_id: 42, text_content: 'DSH输入', send_at: 1700000000000, status: 1, content_access_state: 1, creation_source: 3 },
      ],
    })
    expect(items.map(item => item.itemUid)).toEqual(['rec-ok'])
  })
})
