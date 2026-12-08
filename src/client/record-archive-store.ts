// PARITY_SPEC: docs/feature-parity/quicknote-single-record-archive.md
import { callArkme } from './api.js'

const LOCAL_MARKS_LIMIT = 2000
const REFRESH_THROTTLE_MS = 60_000
const STORAGE_PREFIX = 'arkme.record-archive.local.v1.'

export interface RecordArchiveChangeEvent {
  scope: string
  sourceRef?: string
  topicHierarchyKey?: string
  recordUid: string
  archived: boolean
}

type ChangeListener = (event: RecordArchiveChangeEvent) => void

function readStoredUids(scope: string): Set<string> {
  if (typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + scope)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== ''))
  } catch {
    return new Set()
  }
}

function writeStoredUids(scope: string, uids: ReadonlySet<string>): void {
  if (typeof localStorage === 'undefined') return
  try {
    const bounded = [...uids].sort().slice(-LOCAL_MARKS_LIMIT)
    if (bounded.length === 0) localStorage.removeItem(STORAGE_PREFIX + scope)
    else localStorage.setItem(STORAGE_PREFIX + scope, JSON.stringify(bounded))
  } catch {
    /* ignore storage quota / unavailable errors */
  }
}

function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const item of left) if (!right.has(item)) return false
  return true
}

interface InflightRecordUidSync {
  controller: AbortController
  mutations: Map<string, boolean>
  replaced: boolean
}

/**
 * Local single-record archive marks and cross-view sync bus.
 *
 * Mirrors iOS NativeRecordArchiveLocalMarks + NativeRecordArchiveMarksObserver:
 * - Immediate hide across topic / 全部 / parent-topic cached windows on archive.
 * - Authoritative reconciliation from server topic pages & 60s-throttled list reads.
 * - Cross-view change events so archived-records lists and open topics stay in sync.
 */
interface PendingOptimisticEntry {
  archived: boolean
  token: symbol
}

class RecordArchiveStore {
  private readonly marksByScope = new Map<string, Set<string>>()
  private readonly pendingByScope = new Map<string, Map<string, PendingOptimisticEntry>>()
  private readonly effectiveByScope = new Map<string, ReadonlySet<string>>()
  private readonly refreshedAt = new Map<string, number>()
  private readonly inflight = new Map<string, InflightRecordUidSync>()
  private readonly listeners = new Set<() => void>()
  private readonly changeListeners = new Set<ChangeListener>()
  private revision = 0

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): number => this.revision

  subscribeChanges(listener: ChangeListener): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  private emit(scope?: string): void {
    if (scope !== undefined) this.effectiveByScope.delete(scope)
    else this.effectiveByScope.clear()
    this.revision += 1
    for (const listener of this.listeners) listener()
  }

  private ensureScope(scope: string): Set<string> {
    let existing = this.marksByScope.get(scope)
    if (!existing) {
      existing = readStoredUids(scope)
      this.marksByScope.set(scope, existing)
    }
    return existing
  }

  private applySnapshot(scope: string, uids: Iterable<string>): void {
    const current = this.ensureScope(scope)
    const normalized: string[] = []
    for (const raw of uids) {
      const uid = raw.trim()
      if (uid) normalized.push(uid)
    }
    const next = new Set(normalized.sort().slice(-LOCAL_MARKS_LIMIT))
    if (sameSet(current, next)) return
    this.marksByScope.set(scope, next)
    writeStoredUids(scope, next)
    this.emit(scope)
  }

  archivedUids(scope: string | undefined): ReadonlySet<string> {
    if (!scope) return EMPTY_SET
    const cached = this.effectiveByScope.get(scope)
    if (cached) return cached
    const durable = this.ensureScope(scope)
    const pending = this.pendingByScope.get(scope)
    if (!pending || pending.size === 0) {
      this.effectiveByScope.set(scope, durable)
      return durable
    }
    const merged = new Set(durable)
    for (const [uid, entry] of pending) {
      if (entry.archived) merged.add(uid)
      else merged.delete(uid)
    }
    this.effectiveByScope.set(scope, merged)
    return merged
  }

  /**
   * Account-scoped optimistic overlay for immediate archive/unarchive UI feedback.
   * Stale server reads cannot revert an in-flight optimistic write; calling settle(false)
   * restores the exact durable state cleanly.
   */
  beginOptimistic(scope: string | undefined, recordUid: string, archived: boolean): (confirmed: boolean) => void {
    const uid = recordUid.trim()
    if (!scope || !uid) return () => {}
    let pending = this.pendingByScope.get(scope)
    if (!pending) {
      pending = new Map()
      this.pendingByScope.set(scope, pending)
    }
    const token = Symbol(uid)
    pending.set(uid, { archived, token })
    this.inflight.get(scope)?.mutations.set(uid, archived)
    this.emit(scope)
    let settled = false
    return confirmed => {
      if (settled) return
      settled = true
      const currentPending = this.pendingByScope.get(scope)
      if (!currentPending || currentPending.get(uid)?.token !== token) return
      currentPending.delete(uid)
      if (currentPending.size === 0) this.pendingByScope.delete(scope)
      if (confirmed) {
        const durable = this.ensureScope(scope)
        const next = new Set(durable)
        if (archived) next.add(uid)
        else next.delete(uid)
        const bounded = next.size > LOCAL_MARKS_LIMIT ? new Set([...next].sort().slice(-LOCAL_MARKS_LIMIT)) : next
        this.marksByScope.set(scope, bounded)
        writeStoredUids(scope, bounded)
        this.inflight.get(scope)?.mutations.set(uid, archived)
      }
      this.emit(scope)
    }
  }

  /** Reconciles server-visible timeline UIDs as unarchived while preserving active optimistic writes. */
  reconcileVisible(scope: string | undefined, uids: readonly string[]): void {
    if (!scope || uids.length === 0) return
    const pending = this.pendingByScope.get(scope)
    if (!pending || pending.size === 0) {
      this.mark(scope, uids, false)
      return
    }
    const nonPending = uids.filter(raw => !pending.has(raw.trim()))
    if (nonPending.length > 0) this.mark(scope, nonPending, false)
  }

  mark(scope: string | undefined, uids: readonly string[], archived: boolean): void {
    if (!scope || uids.length === 0) return
    const flight = this.inflight.get(scope)
    const current = this.ensureScope(scope)
    const next = new Set(current)
    let changed = false
    for (const raw of uids) {
      const uid = raw.trim()
      if (!uid) continue
      // Record every mutation made while a UID snapshot is in flight so stale responses
      // cannot revert newer archive/unarchive outcomes in either direction.
      flight?.mutations.set(uid, archived)
      if (archived) {
        if (!next.has(uid)) { next.add(uid); changed = true }
      } else {
        if (next.delete(uid)) changed = true
      }
    }
    if (!changed) return
    const bounded = next.size > LOCAL_MARKS_LIMIT ? new Set([...next].sort().slice(-LOCAL_MARKS_LIMIT)) : next
    this.marksByScope.set(scope, bounded)
    writeStoredUids(scope, bounded)
    this.emit(scope)
  }

  replace(scope: string | undefined, uids: readonly string[]): void {
    if (!scope) return
    const flight = this.inflight.get(scope)
    if (flight) flight.replaced = true
    this.applySnapshot(scope, uids)
  }

  notifyChanged(event: RecordArchiveChangeEvent): void {
    for (const listener of this.changeListeners) listener(event)
  }

  /** Reads the account's archived record UIDs at most once a minute per scope. */
  refresh(scope: string | undefined, isCurrent: () => boolean, options: { force?: boolean } = {}): void {
    if (!scope || !isCurrent()) return
    if (this.inflight.has(scope)) return
    const last = this.refreshedAt.get(scope)
    if (!options.force && last !== undefined && Date.now() - last < REFRESH_THROTTLE_MS) return
    const flight: InflightRecordUidSync = {
      controller: new AbortController(),
      mutations: new Map(),
      replaced: false,
    }
    this.inflight.set(scope, flight)
    void callArkme<string[]>('archives.records.uids', {}, flight.controller.signal)
      .then(uids => {
        if (flight.controller.signal.aborted || !isCurrent() || !Array.isArray(uids)) return
        if (this.inflight.get(scope) !== flight || flight.replaced) return
        const merged = new Set(uids.map(uid => uid.trim()).filter(Boolean))
        for (const [uid, archived] of flight.mutations) {
          if (archived) merged.add(uid)
          else merged.delete(uid)
        }
        const pending = this.pendingByScope.get(scope)
        if (pending) {
          for (const [uid, entry] of pending) {
            if (entry.archived) merged.add(uid)
            else merged.delete(uid)
          }
        }
        // Only start the 60s throttle window when the snapshot had no concurrent mutations.
        if (flight.mutations.size === 0 && (pending === undefined || pending.size === 0)) {
          this.refreshedAt.set(scope, Date.now())
        }
        this.applySnapshot(scope, merged)
      })
      .catch(() => {
        /* Keep last known marks; next appearance retries. */
      })
      .finally(() => {
        if (this.inflight.get(scope) === flight) this.inflight.delete(scope)
      })
  }

  resetForTest(): void {
    for (const flight of this.inflight.values()) flight.controller.abort()
    this.inflight.clear()
    this.refreshedAt.clear()
    this.marksByScope.clear()
    this.pendingByScope.clear()
    this.effectiveByScope.clear()
    this.changeListeners.clear()
    this.revision = 0
  }
}

const EMPTY_SET: ReadonlySet<string> = new Set()

export const recordArchiveStore = new RecordArchiveStore()

export function recordArchiveErrorMessage(error: unknown, action: 'archive' | 'unarchive'): {
  message: string
  conflict: boolean
} {
  const rawCode = (error as { body?: { code?: string }; code?: string })?.body?.code
    ?? (error as { code?: string })?.code ?? ''
  const text = error instanceof Error ? error.message : ''
  if (rawCode === 'record-archive-conflict' || rawCode === 'arkme-code-40921' || rawCode === 'ARCHIVE_REVISION_CONFLICT'
    || /ARCHIVE_REVISION_CONFLICT|40921/u.test(text)) {
    return { message: '操作未确认，请刷新当前状态后重试', conflict: true }
  }
  if (rawCode === 'topic-privacy-locked' || rawCode === 'record-privacy-locked') {
    return { message: '隐私锁保护的内容暂不支持此操作', conflict: false }
  }
  if (rawCode === 'archive-target-invalid') {
    return { message: '仅支持个人主题内的快记归档', conflict: false }
  }
  if (rawCode === 'record-archive-unavailable') {
    return { message: action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档', conflict: false }
  }
  if (rawCode === 'arkme-network-error' || rawCode === 'arkme-timeout'
    || (typeof navigator !== 'undefined' && navigator.onLine === false)
    || /network|offline|Failed to fetch|Load failed|网络/iu.test(text)) {
    return { message: '网络不可用，请稍后重试', conflict: false }
  }
  return { message: action === 'archive' ? '归档失败，请重试' : '取消归档失败，请重试', conflict: false }
}
