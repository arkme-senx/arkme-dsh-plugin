// PARITY_SPEC: docs/feature-parity/quicknote-single-record-archive.md
import type { ArkmeSourceItem, ArkmeTimelineCursor, ArkmeTimelineItem } from './types.js'

/** Independent intent and inherited effect are deliberately separate. */
export interface ArkmeArchiveState {
  entityType: 'topic'
  sourceRef: string
  ownerAvailable: boolean
  selfArchived: boolean
  effectiveArchived: boolean
  revision: number
  displayArchiveAt: number
  inheritedFrom?: { sourceRef: string; topicHierarchyKey: string }
}

export interface ArkmeArchiveEntry extends ArkmeArchiveState {
  source: ArkmeSourceItem & { kind: 'topic'; topicHierarchyKey: string }
  privacyLocked: boolean
  /** Authorized display summary from the same owner snapshot as the list. */
  inheritedFromSummary?: { title: string; privacyLocked: boolean }
}

export interface ArkmeArchivePage {
  items: ArkmeArchiveEntry[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeArchiveSetInput {
  sourceRef: string
  selfArchived: boolean
  expectedRevision: number
}

export interface ArkmeArchiveSetResult extends ArkmeArchiveState {
  stateChanged: boolean
  effectiveChangedCount: number
}

/** Single-record archive state inside personal topics (archive entity_type 2). */
export interface ArkmeRecordArchiveState {
  entityType: 'record'
  recordUid: string
  ownerAvailable: boolean
  archived: boolean
  revision: number
  displayArchiveAt: number
}

/** One personal topic grouping archived records, newest archive first. */
export interface ArkmeArchivedRecordTopic {
  sourceRef: string
  topicHierarchyKey: string
  title: string
  privacyLocked: boolean
  count: number
  latestArchivedAt: number
}

/** Archived record rendered in the same timeline shape, plus CAS revision. */
export interface ArkmeArchivedRecordEntry {
  item: ArkmeTimelineItem
  state: ArkmeRecordArchiveState
}

export interface ArkmeArchivedRecordPage {
  sourceRef: string
  topicTitle: string
  entries: ArkmeArchivedRecordEntry[]
  hasMore: boolean
  nextCursor?: ArkmeTimelineCursor
}

export interface ArkmeRecordArchiveResult {
  state: ArkmeRecordArchiveState
  alreadyArchived?: boolean
}

export interface ArkmeRecordArchivePort {
  archiveRecord(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveResult>
  unarchiveRecord(sourceRef: string, messageActionRef: string, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeRecordArchiveState>
  listArchivedRecordTopics(signal?: AbortSignal): Promise<ArkmeArchivedRecordTopic[]>
  listArchivedTopicRecords(sourceRef: string, options?: { cursor?: ArkmeTimelineCursor; limit?: number; signal?: AbortSignal }): Promise<ArkmeArchivedRecordPage>
  listArchivedRecordUids(signal?: AbortSignal): Promise<string[]>
}

export interface ArkmeArchivePort {
  listArchives(cursor?: string, signal?: AbortSignal): Promise<ArkmeArchivePage>
  getArchiveStates(sourceRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeArchiveState[]>
  setArchiveState(input: ArkmeArchiveSetInput, signal?: AbortSignal): Promise<ArkmeArchiveSetResult>
}
