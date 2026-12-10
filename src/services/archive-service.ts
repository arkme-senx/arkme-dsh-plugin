// PARITY_SPEC: docs/feature-parity/quicknote-single-record-archive.md
import type {
  ArkmeArchiveEntry,
  ArkmeArchivePage,
  ArkmeArchiveSetInput,
  ArkmeArchiveSetResult,
  ArkmeArchiveState,
  ArkmeArchivedRecordEntry,
  ArkmeArchivedRecordPage,
  ArkmeArchivedRecordTopic,
  ArkmeRecordArchiveResult,
  ArkmeRecordArchiveState,
} from '../archive-contract.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type { ArkmeTimelineCursor, ArkmeTimelineItem } from '../types.js'
import { ArkmePluginError, objectValue, ServiceRuntime, stringValue } from './service.js'
import type { SourceService } from './source-service.js'

const RECORD_ENTITY_TYPE = 2
const MAX_RECORD_ARCHIVE_LIST_PAGES = 50
const invalid = () => new ArkmePluginError('archive-contract-invalid', '归档数据无效，请刷新后重试', false, 502)

export interface ArchiveRecordDependencies {
  resolveTopicRecordTarget(sourceRef: string, messageActionRef: string): Promise<{
    viewerUserId: number
    topicUid: string
    recordUid: string
    archiveRevision?: number
  }>
  verifyTopicRecordPolicy?: (input: {
    session: ArkmeSessionCredentials
    topicUid: string
    recordUid: string
    action: 'archive' | 'unarchive'
    signal?: AbortSignal
  }) => Promise<{ policyTopicUids: string[] }>
  hydrateArchivedTopicRecords(input: {
    session: ArkmeSessionCredentials
    sourceRef: string
    topicUid: string
    topicTitle: string
    rawRecords: readonly Record<string, unknown>[]
    signal?: AbortSignal
  }): Promise<ArkmeTimelineItem[]>
}

function isArchiveRevisionConflict(error: unknown): boolean {
  if (error instanceof ArkmePluginError) {
    if (error.code === 'arkme-code-40921' || error.code === 'ARCHIVE_REVISION_CONFLICT' || error.code === 'record-archive-conflict') return true
    if (error.httpStatus === 409 && /ARCHIVE_REVISION_CONFLICT|40921/u.test(error.message)) return true
  }
  if (error instanceof Error && /ARCHIVE_REVISION_CONFLICT|40921/u.test(error.message)) return true
  return false
}

function mapRecordArchiveServerError(error: unknown, action: 'archive' | 'unarchive'): unknown {
  const code = error instanceof ArkmePluginError ? error.code : ''
  const message = error instanceof Error ? error.message : ''
  if (isArchiveRevisionConflict(error)) {
    return new ArkmePluginError('record-archive-conflict', '操作未确认，请刷新当前状态后重试', false, 409, { cause: error })
  }
  if (code === 'arkme-code-40922' || code === 'ARCHIVE_TOPIC_ARCHIVED' || /ARCHIVE_TOPIC_ARCHIVED|40922/u.test(message)) {
    return new ArkmePluginError('record-archive-unavailable', '已归档主题内的快记暂不能单独归档', false, 409, { cause: error })
  }
  if (code === 'arkme-code-40321' || code === 'ARCHIVE_TOPIC_PRIVACY_LOCKED' || /ARCHIVE_TOPIC_PRIVACY_LOCKED|40321/u.test(message)) {
    return new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中操作', false, 403, { cause: error })
  }
  if (code === 'arkme-code-40322' || code === 'ARCHIVE_RECORD_PRIVACY_LOCKED' || /ARCHIVE_RECORD_PRIVACY_LOCKED|40322/u.test(message)) {
    return new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中操作', false, 403, { cause: error })
  }
  if (code === 'arkme-code-40021' || code === 'ARCHIVE_TARGET_INVALID' || /ARCHIVE_TARGET_INVALID|40021/u.test(message)) {
    return new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400, { cause: error })
  }
  if (code === 'arkme-code-40001' && /archive target unavailable/iu.test(message)) {
    return new ArkmePluginError(
      'record-archive-unavailable',
      action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档',
      false,
      409,
      { cause: error },
    )
  }
  return error
}

/** One Host owner for UI, Tools and SDK. Raw topic identities stay here. */
export class ArchiveService {
  recordDeps?: ArchiveRecordDependencies

  constructor(private readonly runtime: ServiceRuntime, private readonly sources: SourceService) {}

  private async assertSession(session: ArkmeSessionCredentials): Promise<void> {
    const current = await this.runtime.accountScopedSession()
    if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('archive-account-changed', '账号已变化，请刷新后重试', false, 409)
    }
  }

  private requireRecordDeps(): ArchiveRecordDependencies {
    if (!this.recordDeps) {
      throw new ArkmePluginError('record-archive-unavailable', '当前宿主暂不支持单条快记归档', false, 501)
    }
    return this.recordDeps
  }

  async list(cursor?: string, signal?: AbortSignal): Promise<ArkmeArchivePage> {
    return this.runtime.runCompositeOwnerRead('archives', { operation: 'list', cursor }, async readSignal => {
      const session = await this.runtime.requireSession()
      const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/list', {
        entity_type: 1, limit: 50, ...(cursor === undefined ? {} : { cursor }),
      }, session, readSignal, { lane: 'interactive-read' })
      if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') throw invalid()
      const items: ArkmeArchiveEntry[] = []
      for (const value of data.items) {
        const raw = objectValue(value)
        if (typeof raw.title !== 'string' || typeof raw.privacy_locked !== 'boolean') throw invalid()
        const title = raw.privacy_locked ? '隐私主题' : raw.title
        const state = await this.state(session, raw, title)
        if (!state.ownerAvailable || !state.effectiveArchived) throw invalid()
        const inherited = raw.inherited_from_summary === undefined ? undefined : objectValue(raw.inherited_from_summary)
        if ((state.inheritedFrom !== undefined) !== (inherited !== undefined)) throw invalid()
        if (inherited !== undefined && (typeof inherited.title !== 'string' || typeof inherited.privacy_locked !== 'boolean')) throw invalid()
        items.push({ ...state, privacyLocked: raw.privacy_locked,
          ...(inherited === undefined ? {} : { inheritedFromSummary: { title: inherited.privacy_locked ? '隐私主题' : inherited.title as string, privacyLocked: inherited.privacy_locked as boolean } }), source: {
          kind: 'topic', topicKind: 1, sourceRef: state.sourceRef, displayName: title,
          activeAtMillis: state.displayArchiveAt, unreadCount: 0,
          topicHierarchyKey: await this.sources.topicHierarchyKey(session.userId, raw.entity_uid as string),
        } })
      }
      if (data.has_more && (typeof data.next_cursor !== 'string' || data.next_cursor === '' || data.next_cursor === cursor)) throw invalid()
      await this.assertSession(session)
      return { items, hasMore: data.has_more, ...(data.has_more ? { nextCursor: data.next_cursor as string } : {}) }
    }, signal)
  }

  async states(sourceRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeArchiveState[]> {
    if (sourceRefs.length === 0 || sourceRefs.length > 200 || new Set(sourceRefs).size !== sourceRefs.length) throw invalid()
    return this.runtime.runCompositeOwnerRead('archives', { operation: 'states', sourceRefs }, async readSignal => {
      const session = await this.runtime.requireSession()
      const refs = await Promise.all(sourceRefs.map(ref => this.sources.openSourceRef(ref, session.userId)))
      if (refs.some(ref => ref.kind !== 'topic')) throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题归档', false, 400)
      await this.assertSession(session)
      const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/states/query', {
        entities: refs.map(ref => ({ entity_type: 1, entity_uid: ref.ownerRef })),
      }, session, readSignal, { lane: 'interactive-read' })
      if (!Array.isArray(data.items) || data.items.length !== refs.length) throw invalid()
      const byUID = new Map(data.items.map(value => { const raw = objectValue(value); return [raw.entity_uid, raw] }))
      if (byUID.size !== refs.length) throw invalid()
      const states = await Promise.all(refs.map(async (ref, i) => ({
        ...await this.state(session, byUID.get(ref.ownerRef), ''), sourceRef: sourceRefs[i]!,
      })))
      await this.assertSession(session)
      return states
    }, signal)
  }

  async set(input: ArkmeArchiveSetInput, signal?: AbortSignal): Promise<ArkmeArchiveSetResult> {
    if (typeof input.selfArchived !== 'boolean' || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw invalid()
    const session = await this.runtime.requireSession()
    const ref = await this.sources.openSourceRef(input.sourceRef, session.userId)
    if (ref.kind !== 'topic') throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题归档', false, 400)
    await this.assertSession(session)
    signal?.throwIfAborted()
    return this.runtime.withOwnerReadInvalidation('archives', async () => {
      try {
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/set', {
          entity_type: 1, entity_uid: ref.ownerRef, self_status: input.selfArchived ? 2 : 1, expected_revision: input.expectedRevision,
        }, session, signal, { trackWriteOutcome: true })
        if (data.entity_uid !== ref.ownerRef || data.self_status !== (input.selfArchived ? 2 : 1)
          || typeof data.state_changed !== 'boolean' || !Number.isSafeInteger(data.effective_changed_count) || Number(data.effective_changed_count) < 0) throw invalid()
        const state = await this.state(session, data, '')
        await this.assertSession(session)
        return { ...state, sourceRef: input.sourceRef, stateChanged: data.state_changed, effectiveChangedCount: Number(data.effective_changed_count) }
      } finally {
        // An unknown write outcome must also invalidate pre-write directory flights.
        this.sources.invalidateSourceListCache(session.userId, 'send_to_self')
      }
    })
  }

  /** Archives one personal-topic record in 1 RTT using server-side policy guards and hydrated CAS revision. */
  async archiveRecord(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveResult> {
    if (!sourceRef.trim() || !messageActionRef.trim()) throw invalid()
    const deps = this.requireRecordDeps()
    const session = await this.runtime.requireSession()
    const target = await deps.resolveTopicRecordTarget(sourceRef, messageActionRef)
    if (target.viewerUserId !== session.userId || !target.topicUid || !target.recordUid) {
      throw new ArkmePluginError('archive-account-changed', '账号已变化，请刷新后重试', false, 409)
    }
    await this.assertSession(session)
    signal?.throwIfAborted()
    const initialExpectedRevision = target.archiveRevision !== undefined
      && Number.isSafeInteger(target.archiveRevision)
      && target.archiveRevision >= 0
      ? target.archiveRevision
      : 0
    try {
      const updated = await this.setRecordArchive(session, target.topicUid, target.recordUid, true, initialExpectedRevision, signal)
      return { state: updated.state, alreadyArchived: !updated.stateChanged }
    } catch (error) {
      if (!isArchiveRevisionConflict(error)) throw error
      // Timeline page may hold an older revision when another device archived and unarchived this record.
      // Read the latest record marker once and retry once if it is still eligible and unarchived.
      await this.assertSession(session)
      const current = await this.queryRecordState(session, target.recordUid, signal)
      if (!current.ownerAvailable) {
        throw new ArkmePluginError('record-archive-unavailable', '这条快记暂不能归档', false, 409)
      }
      if (current.archived) {
        return { state: current, alreadyArchived: true }
      }
      if (current.revision === initialExpectedRevision) {
        throw error
      }
      await this.assertSession(session)
      const retried = await this.setRecordArchive(session, target.topicUid, target.recordUid, true, current.revision, signal)
      return { state: retried.state, alreadyArchived: !retried.stateChanged }
    }
  }

  /** Unarchives one archived record in 1 RTT using the CAS revision captured from its page. */
  async unarchiveRecord(sourceRef: string, messageActionRef: string, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeRecordArchiveState> {
    if (!sourceRef.trim() || !messageActionRef.trim() || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid()
    const deps = this.requireRecordDeps()
    const session = await this.runtime.requireSession()
    const target = await deps.resolveTopicRecordTarget(sourceRef, messageActionRef)
    if (target.viewerUserId !== session.userId || !target.topicUid || !target.recordUid) {
      throw new ArkmePluginError('archive-account-changed', '账号已变化，请刷新后重试', false, 409)
    }
    await this.assertSession(session)
    signal?.throwIfAborted()
    const updated = await this.setRecordArchive(session, target.topicUid, target.recordUid, false, expectedRevision, signal)
    return updated.state
  }

  /** Lists personal topics holding archived single records, newest archive first. */
  async listArchivedRecordTopics(signal?: AbortSignal): Promise<ArkmeArchivedRecordTopic[]> {
    return this.runtime.runCompositeOwnerRead('archives', { operation: 'record-topics' }, async readSignal => {
      const session = await this.runtime.requireSession()
      const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/topics/display/records/archived/topics',
        {},
        session,
        readSignal,
        { lane: 'interactive-read' },
      )
      if (!Array.isArray(data.items)) throw invalid()
      const topics: ArkmeArchivedRecordTopic[] = []
      const seenTopicUids = new Set<string>()
      for (const value of data.items) {
        const raw = objectValue(value)
        const topicUid = stringValue(raw.topic_uid).trim()
        const rawTitle = raw.topic_title
        const privacyLocked = raw.privacy_locked
        const count = raw.archived_count
        const latest = raw.latest_archived_at
        if (topicUid === '' || seenTopicUids.has(topicUid) || typeof rawTitle !== 'string' || typeof privacyLocked !== 'boolean'
          || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0
          || typeof latest !== 'number' || !Number.isSafeInteger(latest) || latest < 0) {
          throw invalid()
        }
        seenTopicUids.add(topicUid)
        const title = privacyLocked ? '隐私主题' : rawTitle
        topics.push({
          sourceRef: await this.sources.sealSourceRef(session.userId, 'topic', topicUid, title),
          topicHierarchyKey: await this.sources.topicHierarchyKey(session.userId, topicUid),
          title,
          privacyLocked,
          count,
          latestArchivedAt: latest,
        })
      }
      await this.assertSession(session)
      return topics
    }, signal)
  }

  /** Reads one personal topic's archived single records, hydrated with media and signed refs. */
  async listArchivedTopicRecords(
    sourceRef: string,
    options: { cursor?: ArkmeTimelineCursor; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArchivedRecordPage> {
    if (!sourceRef.trim()) throw invalid()
    const deps = this.requireRecordDeps()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 50)))
    const cursor = options.cursor
    return this.runtime.runCompositeOwnerRead('archives', { operation: 'record-page', sourceRef, cursor, limit }, async readSignal => {
      const session = await this.runtime.requireSession()
      const ref = await this.sources.openSourceRef(sourceRef, session.userId)
      if (ref.kind !== 'topic') throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题已归档快记', false, 400)
      await this.assertSession(session)
      const visitedCursors = new Set<string>()
      let pageCursor = cursor
      let topicTitle = ''
      for (let pageIndex = 0; pageIndex < MAX_RECORD_ARCHIVE_LIST_PAGES; pageIndex += 1) {
        await this.assertSession(session)
        readSignal.throwIfAborted()
        const cursorKey = pageCursor === undefined ? '' : `${pageCursor.sendAtMillis}:${pageCursor.itemUid}`
        if (visitedCursors.has(cursorKey)) throw invalid()
        visitedCursors.add(cursorKey)
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/topics/display/records/archived/page',
          {
            topic_uid: ref.ownerRef,
            limit,
            ...(pageCursor === undefined ? {} : {
              cursor_send_at: pageCursor.sendAtMillis,
              cursor_record_uid: pageCursor.itemUid,
            }),
          },
          session,
          readSignal,
          { lane: 'interactive-read' },
        )
        if (data.privacy_state === 2) {
          throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中查看', false, 403)
        }
        if (data.topic_uid !== ref.ownerRef || !Array.isArray(data.records) || typeof data.has_more !== 'boolean') {
          throw invalid()
        }
        if (typeof data.topic_title === 'string' && data.topic_title.trim() !== '') {
          topicTitle = data.topic_title
        }
        const statesByUid = new Map<string, ArkmeRecordArchiveState>()
        const rawRecords: Record<string, unknown>[] = []
        for (const value of data.records) {
          const raw = { ...objectValue(value) }
          const recordUid = stringValue(raw.record_uid).trim()
          const archiveRaw = raw.archive
          delete raw.archive
          if (recordUid === '' || statesByUid.has(recordUid) || archiveRaw === undefined) throw invalid()
          const state = this.recordState(archiveRaw)
          if (state.recordUid !== recordUid || !state.archived) throw invalid()
          statesByUid.set(recordUid, state)
          rawRecords.push(raw)
        }
        const sendAt = data.next_cursor_send_at
        const nextUid = stringValue(data.next_cursor_record_uid).trim()
        const nextCursor: ArkmeTimelineCursor | undefined = typeof sendAt === 'number' && Number.isSafeInteger(sendAt) && sendAt > 0 && nextUid !== ''
          ? { sendAtMillis: sendAt, itemUid: nextUid }
          : undefined
        if (data.has_more && (nextCursor === undefined || (pageCursor !== undefined && nextCursor.sendAtMillis === pageCursor.sendAtMillis && nextCursor.itemUid === pageCursor.itemUid))) {
          throw invalid()
        }
        const items = await deps.hydrateArchivedTopicRecords({
          session,
          sourceRef,
          topicUid: ref.ownerRef,
          topicTitle,
          rawRecords,
          signal: readSignal,
        })
        const entries: ArkmeArchivedRecordEntry[] = []
        for (const item of items) {
          const state = statesByUid.get(item.itemUid)
          if (!state) continue
          entries.push({ item, state })
        }
        if (entries.length > 0 || !data.has_more) {
          await this.assertSession(session)
          return {
            sourceRef,
            topicTitle,
            entries,
            hasMore: data.has_more,
            ...(nextCursor === undefined ? {} : { nextCursor }),
          }
        }
        pageCursor = nextCursor
      }
      throw invalid()
    }, options.signal)
  }

  /** Lists all record UIDs archived by the current account (bounded to 50 x 100). */
  async listArchivedRecordUids(signal?: AbortSignal): Promise<string[]> {
    return this.runtime.runCompositeOwnerRead('archives', { operation: 'record-uids' }, async readSignal => {
      const session = await this.runtime.requireSession()
      const result = new Set<string>()
      let cursor: string | undefined
      for (let pageIndex = 0; pageIndex < MAX_RECORD_ARCHIVE_LIST_PAGES; pageIndex += 1) {
        await this.assertSession(session)
        readSignal.throwIfAborted()
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/list', {
          entity_type: RECORD_ENTITY_TYPE,
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }, session, readSignal, { lane: 'interactive-read' })
        if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') throw invalid()
        for (const value of data.items) {
          const state = this.recordState(value)
          if (!state.archived) throw invalid()
          result.add(state.recordUid)
        }
        const nextCursor = typeof data.next_cursor === 'string' && data.next_cursor !== '' ? data.next_cursor : undefined
        if (data.has_more && (nextCursor === undefined || nextCursor === cursor)) throw invalid()
        if (!data.has_more) {
          await this.assertSession(session)
          return [...result]
        }
        cursor = nextCursor
      }
      throw invalid()
    }, signal)
  }

  private async queryRecordState(session: ArkmeSessionCredentials, recordUid: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveState> {
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/states/query', {
      entities: [{ entity_type: RECORD_ENTITY_TYPE, entity_uid: recordUid }],
    }, session, signal, { bypassCache: true, cacheMs: 0, lane: 'interactive-read' })
    if (!Array.isArray(data.items) || data.items.length !== 1) throw invalid()
    const state = this.recordState(data.items[0])
    if (state.recordUid !== recordUid) throw invalid()
    await this.assertSession(session)
    return state
  }

  private async setRecordArchive(
    session: ArkmeSessionCredentials,
    topicUid: string,
    recordUid: string,
    archived: boolean,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<{ state: ArkmeRecordArchiveState; stateChanged: boolean }> {
    return this.runtime.withOwnerReadInvalidation('archives', async () => {
      try {
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/archives/set', {
          entity_type: RECORD_ENTITY_TYPE,
          entity_uid: recordUid,
          self_status: archived ? 2 : 1,
          expected_revision: expectedRevision,
          topic_uid: topicUid,
          reject_privacy_locked: true,
          reject_archived_topic: archived,
          reject_dsh_agent_input: true,
        }, session, signal, { trackWriteOutcome: true })
        const state = this.recordState(data)
        if (state.recordUid !== recordUid || state.archived !== archived) throw invalid()
        await this.assertSession(session)
        return { state, stateChanged: data.state_changed !== false }
      } catch (error) {
        throw mapRecordArchiveServerError(error, archived ? 'archive' : 'unarchive')
      } finally {
        this.sources.invalidateSourceListCache(session.userId, 'send_to_self')
      }
    })
  }

  private recordState(value: unknown): ArkmeRecordArchiveState {
    const raw = objectValue(value)
    const recordUid = typeof raw.entity_uid === 'string' ? raw.entity_uid.trim() : ''
    if (raw.entity_type !== RECORD_ENTITY_TYPE || recordUid === ''
      || (raw.self_status !== 1 && raw.self_status !== 2) || (raw.effective_status !== 1 && raw.effective_status !== 2)
      || typeof raw.owner_available !== 'boolean'
      || typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
      throw invalid()
    }
    let displayArchiveAt = 0
    if (raw.display_archive_at !== undefined && raw.display_archive_at !== null) {
      if (typeof raw.display_archive_at !== 'number' || !Number.isFinite(raw.display_archive_at)) throw invalid()
      const truncated = Math.trunc(raw.display_archive_at)
      if (!Number.isSafeInteger(truncated) || truncated < 0) throw invalid()
      displayArchiveAt = truncated
    }
    return {
      entityType: 'record',
      recordUid,
      ownerAvailable: raw.owner_available,
      archived: raw.self_status === 2,
      revision: Number(raw.revision),
      displayArchiveAt,
    }
  }

  private async state(session: ArkmeSessionCredentials, value: unknown, title: string): Promise<ArkmeArchiveState> {
    const raw = objectValue(value)
    if (raw.entity_type !== 1 || typeof raw.entity_uid !== 'string' || raw.entity_uid.trim() === ''
      || (raw.self_status !== 1 && raw.self_status !== 2) || (raw.effective_status !== 1 && raw.effective_status !== 2)
      || typeof raw.owner_available !== 'boolean' || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 0
      || !Number.isSafeInteger(raw.display_archive_at)) throw invalid()
    const parent = raw.inherited_from === undefined ? undefined : objectValue(raw.inherited_from)
    if (parent !== undefined && (parent.entity_type !== 1 || typeof parent.entity_uid !== 'string' || parent.entity_uid === '')) throw invalid()
    return {
      entityType: 'topic', sourceRef: await this.sources.sealSourceRef(session.userId, 'topic', raw.entity_uid, title),
      ownerAvailable: raw.owner_available, selfArchived: raw.self_status === 2, effectiveArchived: raw.effective_status === 2,
      revision: Number(raw.revision), displayArchiveAt: Number(raw.display_archive_at),
      ...(parent === undefined ? {} : { inheritedFrom: { sourceRef: await this.sources.sealSourceRef(session.userId, 'topic', parent.entity_uid as string, '归档来源'), topicHierarchyKey: await this.sources.topicHierarchyKey(session.userId, parent.entity_uid as string) } }),
    }
  }
}
