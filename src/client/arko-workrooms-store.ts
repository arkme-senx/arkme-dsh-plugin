import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  ArkmeArkoConversation,
  ArkmeArkoConversationPage,
  ArkmeArkoConversationSummary,
  ArkmeArkoWorkroomStatus,
} from '../types.js'
import type {
  DshAccountDesktop,
  DshAccountDesktopList,
  DshAccountDesktopWorkspace,
  DshAccountSession,
  DshAccountSessionPage,
} from '../dsh-remote/account-session-types.js'
import { callArkme } from './api.js'
import type { HarnessActivity } from './harness-activity.js'

export interface ArkmeArkoDesktopWorkroom {
  key: string
  runtimeRef: string
  sessionRef: string
  title: string
  desktopName: string
  local: boolean
  sameDesktop: boolean
  online: boolean
  status: ArkmeArkoWorkroomStatus
  unread: boolean
  updatedAtMillis: number
}

/**
 * Resolves a Main-Conversation desktop workroom report target against the live
 * desktop workroom snapshot. Because `mapDshAccountSessionsToDesktopWorkrooms`
 * normalizes local sessions' `runtimeRef` to `""`, this helper compares the
 * report's `runtimeRef` against `localRuntimeRef` so local sessions open via
 * their bare `sessionRef` instead of a non-existent `arkme:<rt>:<sess>` key.
 */
export function resolveDesktopWorkroomReportTarget(input: {
  runtimeRef: string
  sessionRef: string
  title: string
  desktopName?: string
  desktopItems: readonly ArkmeArkoDesktopWorkroom[]
  localRuntimeRef?: string
}): ArkmeArkoDesktopWorkroom {
  const runtimeRef = input.runtimeRef.trim()
  const sessionRef = input.sessionRef.trim()
  const isLocalRuntime = Boolean(input.localRuntimeRef && runtimeRef === input.localRuntimeRef)
  const matched = input.desktopItems.find(
    d => d.sessionRef === sessionRef && ((isLocalRuntime && d.local) || d.runtimeRef === runtimeRef),
  )
  if (matched) return matched
  return {
    key: isLocalRuntime ? `local:${sessionRef}` : `dsh:${runtimeRef}:${sessionRef}`,
    runtimeRef: isLocalRuntime ? '' : runtimeRef,
    sessionRef,
    title: input.title,
    desktopName: input.desktopName ?? '',
    status: 'completed',
    unread: false,
    updatedAtMillis: Date.now(),
    local: isLocalRuntime,
    sameDesktop: isLocalRuntime,
    online: true,
  }
}

export interface ArkoDesktopTarget {
  runtimeRef: string
  desktopRef?: string
  desktopName: string
  platform?: string
  local: boolean
  online: boolean
  presence?: 'online' | 'offline' | 'unknown'
  workspaceRef?: string
  workspaces?: readonly DshAccountDesktopWorkspace[]
  sessionCount?: number
}

export type ArkoWorkroomStripGroup = 'waiting_user' | 'running' | 'desktop_offline' | 'unread'

export interface ArkoWorkroomStripItem {
  id: string
  source: 'cloud' | 'desktop'
  group: ArkoWorkroomStripGroup
  priority: number
  title: string
  subtitle: string
  status: ArkmeArkoWorkroomStatus
  updatedAtMillis: number
  /** Cloud fields */
  sessionId?: number
  runUid?: string
  assistantMessageId?: number
  origin?: string
  unreadInMain?: boolean
  /** Desktop fields */
  runtimeRef?: string
  sessionRef?: string
  local?: boolean
  desktopName?: string
  online?: boolean
}

export type ArkoUnifiedSwitcherEntry =
  | { kind: 'cloud'; id: string; updatedAtMillis: number; item: ArkmeArkoConversation }
  | { kind: 'desktop'; id: string; updatedAtMillis: number; item: ArkmeArkoDesktopWorkroom }

export interface ArkoWorkroomsSnapshot {
  accountKey: string
  cloudItems: readonly ArkmeArkoConversation[]
  cloudHasMore: boolean
  cloudNextOffset: number
  cloudSummary: ArkmeArkoConversationSummary
  cloudUnsupported: boolean
  cloudLoading: boolean
  cloudError: string | undefined
  desktopItems: readonly ArkmeArkoDesktopWorkroom[]
  desktopTargets: readonly ArkoDesktopTarget[]
  localRuntimeRef: string | undefined
  localDesktopName: string | undefined
  desktopLoaded: boolean
  actionError: string | undefined
}

const EMPTY_SUMMARY: ArkmeArkoConversationSummary = {
  runningCount: 0,
  waitingUserCount: 0,
  unreadCompletedCount: 0,
  unreadFailedCount: 0,
}

function emptySnapshot(accountKey = ''): ArkoWorkroomsSnapshot {
  return {
    accountKey,
    cloudItems: [],
    cloudHasMore: false,
    cloudNextOffset: 0,
    cloudSummary: EMPTY_SUMMARY,
    cloudUnsupported: false,
    cloudLoading: false,
    cloudError: undefined,
    desktopItems: [],
    desktopTargets: [],
    localRuntimeRef: undefined,
    localDesktopName: undefined,
    desktopLoaded: false,
    actionError: undefined,
  }
}

export function mergeDesktopTargets(
  desktopsList: DshAccountDesktopList | undefined,
  sessionTargets: readonly ArkoDesktopTarget[],
  sessionItems: readonly ArkmeArkoDesktopWorkroom[],
  fallbackLocalName?: string,
): { targets: ArkoDesktopTarget[]; localRuntimeRef?: string; localDesktopName?: string } {
  const counts = new Map<string, number>()
  for (const item of sessionItems) {
    const key = item.local ? '__local__' : item.runtimeRef
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const byRuntime = new Map<string, ArkoDesktopTarget>()
  const localRuntimeRef = desktopsList?.localRuntimeRef
    ?? sessionTargets.find(target => target.local)?.runtimeRef

  if (desktopsList && Array.isArray(desktopsList.items)) {
    for (const row of desktopsList.items as readonly DshAccountDesktop[]) {
      if (!row || !row.runtimeRef) continue
      const isLocal = row.local === true || (localRuntimeRef !== undefined && row.runtimeRef === localRuntimeRef)
      byRuntime.set(row.runtimeRef, {
        runtimeRef: row.runtimeRef,
        desktopRef: row.desktopRef,
        desktopName: row.desktopName.trim() || (isLocal ? (fallbackLocalName || '本机电脑') : '未命名电脑'),
        ...(row.platform === undefined ? {} : { platform: row.platform }),
        local: isLocal,
        online: isLocal || row.online === true || row.presence === 'online',
        presence: row.presence,
        ...(row.defaultWorkspaceRef === undefined ? {} : { workspaceRef: row.defaultWorkspaceRef }),
        workspaces: row.workspaces,
        sessionCount: counts.get(isLocal ? '__local__' : row.runtimeRef) ?? 0,
      })
    }
  }

  for (const target of sessionTargets) {
    if (!target.runtimeRef) continue
    const existing = byRuntime.get(target.runtimeRef)
    if (!existing) {
      byRuntime.set(target.runtimeRef, {
        ...target,
        presence: target.online ? 'online' : 'offline',
        sessionCount: counts.get(target.local ? '__local__' : target.runtimeRef) ?? 0,
      })
    } else if (!existing.workspaceRef && target.workspaceRef) {
      byRuntime.set(target.runtimeRef, { ...existing, workspaceRef: target.workspaceRef })
    }
  }

  const sortedRaw = [...byRuntime.values()].sort((left, right) => {
    if (left.local !== right.local) return left.local ? -1 : 1
    if (left.online !== right.online) return left.online ? -1 : 1
    if ((left.sessionCount ?? 0) !== (right.sessionCount ?? 0)) return (right.sessionCount ?? 0) - (left.sessionCount ?? 0)
    return left.desktopName.localeCompare(right.desktopName)
  })

  // Keep every local and live online runtime. For offline runtimes:
  // 1) Always deduplicate by reliable `desktopRef`.
  // 2) Only collapse by non-placeholder `desktopName` when the offline entry
  //    lacks a `desktopRef` (session-derived fallback) or is an empty 0-session
  //    stale registration; distinct computers with real synced sessions or
  //    placeholder names are always preserved.
  const PLACEHOLDER_NAMES = new Set(['未命名电脑', '远程电脑', '本机电脑', ''])
  const seenDesktopRefs = new Set<string>()
  const seenNamedComputers = new Set<string>()
  const targets: ArkoDesktopTarget[] = []
  for (const item of sortedRaw) {
    const normName = item.desktopName.trim().toLowerCase()
    const isSpecificName = !PLACEHOLDER_NAMES.has(normName)
    if (item.local || item.online) {
      if (item.desktopRef) seenDesktopRefs.add(item.desktopRef)
      if (isSpecificName) seenNamedComputers.add(normName)
      targets.push(item)
      continue
    }
    if (item.desktopRef && seenDesktopRefs.has(item.desktopRef)) continue
    // Never collapse an offline target that owns real synced sessions by name.
    const collapsibleByName = (item.sessionCount ?? 0) === 0
    if (isSpecificName && collapsibleByName && seenNamedComputers.has(normName)) continue
    if (item.desktopRef) seenDesktopRefs.add(item.desktopRef)
    if (isSpecificName) seenNamedComputers.add(normName)
    targets.push(item)
  }

  const localDesktopName = desktopsList?.localDesktopName?.trim()
    || targets.find(item => item.local)?.desktopName?.trim()
    || fallbackLocalName?.trim()
    || undefined

  return {
    targets,
    ...(localRuntimeRef === undefined ? {} : { localRuntimeRef }),
    ...(localDesktopName === undefined ? {} : { localDesktopName }),
  }
}

export function workroomStripPriority(status: ArkmeArkoWorkroomStatus, unread: boolean): { group: ArkoWorkroomStripGroup; priority: number } | undefined {
  if (status === 'waiting_user') return { group: 'waiting_user', priority: 0 }
  if (status === 'running') return { group: 'running', priority: 1 }
  if (status === 'desktop_offline') return { group: 'desktop_offline', priority: 2 }
  if (unread && status === 'failed') return { group: 'unread', priority: 3 }
  if (unread && status === 'completed') return { group: 'unread', priority: 4 }
  return undefined
}

function normalizeMillis(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value < 100_000_000_000 ? Math.trunc(value * 1000) : Math.trunc(value)
}

export function mapDshAccountSessionsToDesktopWorkrooms(
  page: DshAccountSessionPage | undefined,
): { items: ArkmeArkoDesktopWorkroom[]; targets: ArkoDesktopTarget[]; localRuntimeRef?: string } {
  if (!page || !Array.isArray(page.items)) return { items: [], targets: [] }
  const localRuntimeRef = page.localRuntimeRef
  const byKey = new Map<string, ArkmeArkoDesktopWorkroom>()
  const targetsByRuntime = new Map<string, ArkoDesktopTarget>()

  for (const row of page.items) {
    if (!row || row.deleted || row.archived || row.origin === 'subagent') continue
    const runtimeRef = row.runtimeRef || ''
    const isLocal = row.local === true || (localRuntimeRef !== undefined && runtimeRef === localRuntimeRef)
    const online = isLocal || row.presence === 'online'
    const desktopName = (row.desktopName || (isLocal ? '本机电脑' : '远程电脑')).trim()

    if (runtimeRef !== '' && !targetsByRuntime.has(runtimeRef)) {
      targetsByRuntime.set(runtimeRef, {
        runtimeRef,
        desktopName,
        local: isLocal,
        online,
        ...(row.workspaceRef ? { workspaceRef: row.workspaceRef } : {}),
      })
    } else if (runtimeRef !== '' && online) {
      const existingTarget = targetsByRuntime.get(runtimeRef)!
      if (!existingTarget.online) {
        targetsByRuntime.set(runtimeRef, { ...existingTarget, online: true })
      }
    }

    if (row.blank && !row.running) continue
    const key = `${isLocal ? 'local' : runtimeRef}:${row.sessionRef}`
    const updatedAtMillis = normalizeMillis(row.updatedAt)
    const status: ArkmeArkoWorkroomStatus = row.running
      ? (online ? 'running' : 'desktop_offline')
      : 'completed'
    const candidate: ArkmeArkoDesktopWorkroom = {
      key,
      runtimeRef: isLocal ? '' : runtimeRef,
      sessionRef: row.sessionRef,
      title: (row.title || '').trim() || '本机会话',
      desktopName,
      local: isLocal,
      sameDesktop: row.sameDesktop === true || isLocal,
      online,
      status,
      unread: false,
      updatedAtMillis,
    }
    const existing = byKey.get(key)
    if (!existing || candidate.updatedAtMillis >= existing.updatedAtMillis) {
      byKey.set(key, candidate)
    }
  }

  const items = [...byKey.values()].sort((left, right) => right.updatedAtMillis - left.updatedAtMillis)
  const targets = [...targetsByRuntime.values()].sort((left, right) => {
    if (left.local !== right.local) return left.local ? -1 : 1
    if (left.online !== right.online) return left.online ? -1 : 1
    return left.desktopName.localeCompare(right.desktopName)
  })
  return { items, targets, ...(localRuntimeRef === undefined ? {} : { localRuntimeRef }) }
}

/**
 * Merges real-time local `HarnessActivitySnapshot` (pending/running/unread signals)
 * with remote+local account DSH sessions so live local state is always authoritative.
 */
export function mergeDesktopWorkroomsWithActivity(
  desktopItems: readonly ArkmeArkoDesktopWorkroom[],
  activity: HarnessActivity | undefined,
  localDesktopName?: string,
): ArkmeArkoDesktopWorkroom[] {
  const resolvedLocalName = localDesktopName?.trim() || '本机电脑'
  const bySession = new Map<string, ArkmeArkoDesktopWorkroom>()
  for (const item of desktopItems) {
    bySession.set(item.local ? `local:${item.sessionRef}` : item.key, {
      ...item,
      ...(item.local && (!item.desktopName || item.desktopName === '本机电脑') ? { desktopName: resolvedLocalName } : {}),
    })
  }

  const applyLocalSignal = (
    sessionId: string,
    title: string | undefined,
    patch: Partial<ArkmeArkoDesktopWorkroom>,
    updatedAtMillis: number,
  ): void => {
    const key = `local:${sessionId}`
    const existing = bySession.get(key)
    if (existing) {
      bySession.set(key, {
        ...existing,
        ...(title && title.trim() !== '' ? { title: title.trim() } : {}),
        ...patch,
        online: true,
        local: true,
        updatedAtMillis: Math.max(existing.updatedAtMillis, updatedAtMillis),
      })
    } else {
      bySession.set(key, {
        key,
        runtimeRef: '',
        sessionRef: sessionId,
        title: title?.trim() || '本机会话',
        desktopName: resolvedLocalName,
        local: true,
        sameDesktop: true,
        online: true,
        status: patch.status ?? 'completed',
        unread: patch.unread ?? false,
        updatedAtMillis,
      })
    }
  }

  if (activity) {
    const now = activity.latestAtMillis && activity.latestAtMillis > 0 ? activity.latestAtMillis : Date.now()
    for (const item of activity.pending) {
      applyLocalSignal(item.id, item.title, { status: 'waiting_user' }, now)
    }
    for (const item of activity.running) {
      const existing = bySession.get(`local:${item.id}`)
      const nextStatus: ArkmeArkoWorkroomStatus = existing?.status === 'waiting_user' ? 'waiting_user' : 'running'
      applyLocalSignal(item.id, item.title, { status: nextStatus }, now)
    }
    for (const item of activity.unread) {
      const existing = bySession.get(`local:${item.id}`)
      const nextStatus: ArkmeArkoWorkroomStatus = existing?.status === 'waiting_user' || existing?.status === 'running'
        ? existing.status
        : 'completed'
      applyLocalSignal(item.id, item.title, { status: nextStatus, unread: true }, now)
    }
    if (activity.recent && !bySession.has(`local:${activity.recent.id}`)) {
      applyLocalSignal(activity.recent.id, activity.recent.title, { status: 'completed', unread: false }, now)
    }
  }

  return [...bySession.values()].sort((left, right) => right.updatedAtMillis - left.updatedAtMillis)
}

/**
 * Builds the unified top `WorkroomStrip` entries combining cloud threads and
 * local/remote DSH sessions with iOS-aligned priority:
 * `waiting_user > running > desktop_offline > failed unread > completed unread`.
 */
export function buildUnifiedWorkroomStripItems(
  cloudItems: readonly ArkmeArkoConversation[],
  desktopItems: readonly ArkmeArkoDesktopWorkroom[],
): ArkoWorkroomStripItem[] {
  const items: ArkoWorkroomStripItem[] = []

  for (const conv of cloudItems) {
    const rank = workroomStripPriority(conv.status, conv.unreadInMain)
    if (!rank) continue
    const subtitle = conv.progressHint
      || (conv.status === 'waiting_user' ? '等你确认后继续'
        : conv.status === 'running' ? '云端分支执行中'
        : conv.status === 'failed' ? '执行未完成'
        : conv.summaryPreview || '已完成')
    items.push({
      id: `cloud:${conv.sessionId}`,
      source: 'cloud',
      group: rank.group,
      priority: rank.priority,
      title: conv.title || '新对话',
      subtitle,
      status: conv.status,
      updatedAtMillis: conv.updatedAtMillis,
      sessionId: conv.sessionId,
      ...(conv.runUid === undefined ? {} : { runUid: conv.runUid }),
      ...(conv.assistantMessageId === undefined ? {} : { assistantMessageId: conv.assistantMessageId }),
      origin: conv.origin,
      unreadInMain: conv.unreadInMain,
    })
  }

  for (const desk of desktopItems) {
    const rank = workroomStripPriority(desk.status, desk.unread)
    if (!rank) continue
    const subtitle = desk.status === 'waiting_user'
      ? `${desk.desktopName} · 等你确认`
      : desk.status === 'running'
      ? `${desk.desktopName} · 执行中`
      : desk.status === 'desktop_offline'
      ? `${desk.desktopName} · 电脑已离线`
      : `${desk.desktopName} · 新回复`
    items.push({
      id: `desktop:${desk.key}`,
      source: 'desktop',
      group: rank.group,
      priority: rank.priority,
      title: desk.title || '本机会话',
      subtitle,
      status: desk.status,
      updatedAtMillis: desk.updatedAtMillis,
      runtimeRef: desk.runtimeRef,
      sessionRef: desk.sessionRef,
      local: desk.local,
      desktopName: desk.desktopName,
      online: desk.online,
    })
  }

  return items.sort((left, right) => left.priority - right.priority || right.updatedAtMillis - left.updatedAtMillis)
}

/**
 * Merges cloud threads and computer DSH conversations into one chronological list
 * matching iOS `NativeAgentConversationSwitcher.entries`.
 */
export function buildUnifiedSwitcherEntries(
  cloudItems: readonly ArkmeArkoConversation[],
  desktopItems: readonly ArkmeArkoDesktopWorkroom[],
  cloudHasMore: boolean,
): ArkoUnifiedSwitcherEntry[] {
  const floor = cloudHasMore && cloudItems.length > 0
    ? Math.min(...cloudItems.map(item => item.updatedAtMillis))
    : -Infinity
  const entries: ArkoUnifiedSwitcherEntry[] = []
  for (const item of cloudItems) {
    entries.push({
      kind: 'cloud',
      id: `cloud-${item.sessionId}`,
      updatedAtMillis: item.updatedAtMillis,
      item,
    })
  }
  for (const item of desktopItems) {
    if (item.updatedAtMillis < floor) continue
    entries.push({
      kind: 'desktop',
      id: `desktop-${item.key}`,
      updatedAtMillis: item.updatedAtMillis,
      item,
    })
  }
  return entries.sort((left, right) => right.updatedAtMillis - left.updatedAtMillis)
}

function recomputeSummary(items: readonly ArkmeArkoConversation[]): ArkmeArkoConversationSummary {
  let runningCount = 0
  let waitingUserCount = 0
  let unreadCompletedCount = 0
  let unreadFailedCount = 0
  for (const item of items) {
    if (item.status === 'running') runningCount += 1
    else if (item.status === 'waiting_user') waitingUserCount += 1
    else if (item.unreadInMain && item.status === 'completed') unreadCompletedCount += 1
    else if (item.unreadInMain && item.status === 'failed') unreadFailedCount += 1
  }
  return { runningCount, waitingUserCount, unreadCompletedCount, unreadFailedCount }
}

const WORKROOM_ACTIVE_POLL_MS = 12_000
const WORKROOM_PRESENCE_HEARTBEAT_MS = 40_000

export class ArkoWorkroomsStore {
  private snapshot: ArkoWorkroomsSnapshot = emptySnapshot()
  private readonly listeners = new Set<() => void>()
  private activeRefresh: Promise<void> | undefined
  private activeRefreshAccountKey: string | undefined
  private activePollTimer: ReturnType<typeof setInterval> | undefined
  private refreshSeq = 0

  readonly getSnapshot = (): ArkoWorkroomsSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.syncPolling()
    return () => {
      this.listeners.delete(listener)
      this.syncPolling()
    }
  }

  private emit(next: ArkoWorkroomsSnapshot): void {
    this.snapshot = next
    this.syncPolling()
    for (const listener of this.listeners) listener()
  }

  private syncPolling(): void {
    const summary = this.snapshot.cloudSummary
    const cloudItems = Array.isArray(this.snapshot.cloudItems) ? this.snapshot.cloudItems : []
    const hasActiveCloud = ((summary?.runningCount ?? 0) + (summary?.waitingUserCount ?? 0)) > 0
      || cloudItems.some(item => item.status === 'running' || item.status === 'waiting_user')
    const shouldPoll = this.listeners.size > 0 && this.snapshot.accountKey !== '' && !this.snapshot.cloudUnsupported && hasActiveCloud
    if (shouldPoll && this.activePollTimer === undefined) {
      this.activePollTimer = setInterval(() => {
        if (this.snapshot.accountKey !== '') void this.refresh(this.snapshot.accountKey, { silent: true })
      }, WORKROOM_ACTIVE_POLL_MS)
    } else if (!shouldPoll && this.activePollTimer !== undefined) {
      clearInterval(this.activePollTimer)
      this.activePollTimer = undefined
    }
  }

  reset(accountKey = ''): void {
    this.refreshSeq += 1
    if (this.snapshot.accountKey === accountKey && this.snapshot.cloudItems.length === 0 && this.snapshot.desktopItems.length === 0) return
    this.emit(emptySnapshot(accountKey))
  }

  async refresh(accountKey: string, options?: { silent?: boolean }): Promise<void> {
    if (!accountKey) {
      this.reset('')
      return
    }
    const seq = ++this.refreshSeq
    if (this.snapshot.accountKey !== accountKey) {
      this.emit({ ...emptySnapshot(accountKey), cloudLoading: !options?.silent })
    } else if (!options?.silent) {
      this.emit({ ...this.snapshot, cloudLoading: true, cloudError: undefined, actionError: undefined })
    }

    const run = (async () => {
      const readDeviceComputerName = async (): Promise<string | undefined> => {
        try {
          const bridge = (typeof window === 'undefined' ? undefined : (window as Window & {
            arkmeDesktop?: { device?: { snapshot?: () => Promise<{ computerName?: string } | null> } }
          }).arkmeDesktop?.device)
          const snap = await bridge?.snapshot?.()
          return typeof snap?.computerName === 'string' && snap.computerName.trim() !== ''
            ? snap.computerName.trim()
            : undefined
        } catch {
          return undefined
        }
      }

      const [cloudOutcome, desktopOutcome, desktopsListOutcome, deviceNameOutcome] = await Promise.allSettled([
        callArkme<ArkmeArkoConversationPage>('arko.conversations.list', { offset: 0, limit: 30 }),
        callArkme<DshAccountSessionPage>('remote.sessions.list', { limit: 60 }),
        callArkme<DshAccountDesktopList>('remote.desktops.list', {}),
        readDeviceComputerName(),
      ])
      if (this.snapshot.accountKey !== accountKey || seq !== this.refreshSeq) return

      const deviceComputerName = deviceNameOutcome.status === 'fulfilled' ? deviceNameOutcome.value : undefined
      let next = { ...this.snapshot, cloudLoading: false }
      if (cloudOutcome.status === 'fulfilled') {
        const page = cloudOutcome.value && typeof cloudOutcome.value === 'object' ? cloudOutcome.value : undefined
        const summary = page?.summary && typeof page.summary === 'object' ? page.summary : undefined
        next = {
          ...next,
          cloudItems: Array.isArray(page?.items) ? page.items : [],
          cloudHasMore: page?.hasMore === true,
          cloudNextOffset: typeof page?.nextOffset === 'number' ? page.nextOffset : 0,
          cloudSummary: summary
            ? {
              runningCount: typeof summary.runningCount === 'number' ? summary.runningCount : 0,
              waitingUserCount: typeof summary.waitingUserCount === 'number' ? summary.waitingUserCount : 0,
              unreadCompletedCount: typeof summary.unreadCompletedCount === 'number' ? summary.unreadCompletedCount : 0,
              unreadFailedCount: typeof summary.unreadFailedCount === 'number' ? summary.unreadFailedCount : 0,
            }
            : EMPTY_SUMMARY,
          cloudUnsupported: page?.unsupported === true,
          cloudError: undefined,
        }
      } else if (!options?.silent) {
        next = {
          ...next,
          cloudError: cloudOutcome.reason instanceof Error ? cloudOutcome.reason.message : '无法加载分支对话',
        }
      }

      const desktopPage = desktopOutcome.status === 'fulfilled' && desktopOutcome.value && typeof desktopOutcome.value === 'object'
        ? desktopOutcome.value
        : undefined
      const mappedSessions = desktopPage
        ? mapDshAccountSessionsToDesktopWorkrooms(desktopPage)
        : { items: this.snapshot.desktopItems as ArkmeArkoDesktopWorkroom[], targets: [] as ArkoDesktopTarget[] }
      const sessionLocalName = desktopPage?.localRuntime?.desktopName?.trim()
      const desktopsList = desktopsListOutcome.status === 'fulfilled' && desktopsListOutcome.value && typeof desktopsListOutcome.value === 'object'
        ? desktopsListOutcome.value
        : undefined
      const mergedTargets = mergeDesktopTargets(
        desktopsList,
        mappedSessions.targets,
        mappedSessions.items,
        sessionLocalName || deviceComputerName || this.snapshot.localDesktopName,
      )

      next = {
        ...next,
        ...(desktopOutcome.status === 'fulfilled' ? { desktopItems: mappedSessions.items } : {}),
        desktopTargets: mergedTargets.targets,
        localRuntimeRef: mergedTargets.localRuntimeRef ?? mappedSessions.localRuntimeRef ?? next.localRuntimeRef,
        localDesktopName: mergedTargets.localDesktopName ?? sessionLocalName ?? deviceComputerName ?? next.localDesktopName,
        desktopLoaded: next.desktopLoaded || desktopOutcome.status === 'fulfilled' || desktopsListOutcome.status === 'fulfilled',
      }
      this.emit(next)
    })()

    this.activeRefresh = run
    this.activeRefreshAccountKey = accountKey
    try {
      await run
    } finally {
      if (this.activeRefresh === run) {
        this.activeRefresh = undefined
        this.activeRefreshAccountKey = undefined
      }
    }
  }

  /**
   * Ensures `localRuntimeRef` and the initial desktop directory snapshot have
   * resolved at least once for `accountKey`, coalescing with any in-flight
   * refresh so cold-start clicks on cached local desktop report cards resolve
   * to `{ local: true, runtimeRef: '' }` instead of a remote key.
   */
  async ensureDesktopIdentity(accountKey: string): Promise<ArkoWorkroomsSnapshot> {
    if (!accountKey) return this.snapshot
    if (this.snapshot.accountKey === accountKey && (this.snapshot.desktopLoaded || this.snapshot.localRuntimeRef !== undefined)) {
      return this.snapshot
    }
    if (this.activeRefresh !== undefined && this.activeRefreshAccountKey === accountKey) {
      await this.activeRefresh
      if (this.snapshot.accountKey === accountKey && (this.snapshot.desktopLoaded || this.snapshot.localRuntimeRef !== undefined)) {
        return this.snapshot
      }
    }
    await this.refresh(accountKey, { silent: true })
    return this.snapshot
  }

  async loadMore(accountKey: string): Promise<void> {
    if (!accountKey || this.snapshot.accountKey !== accountKey || !this.snapshot.cloudHasMore || this.snapshot.cloudLoading) return
    const seq = this.refreshSeq
    this.emit({ ...this.snapshot, cloudLoading: true })
    try {
      const page = await callArkme<ArkmeArkoConversationPage>('arko.conversations.list', {
        offset: this.snapshot.cloudNextOffset,
        limit: 30,
      })
      if (this.snapshot.accountKey !== accountKey || seq !== this.refreshSeq) return
      const pageItems = Array.isArray(page?.items) ? page.items : []
      const seen = new Set(this.snapshot.cloudItems.map(item => item.sessionId))
      const merged = [...this.snapshot.cloudItems, ...pageItems.filter(item => !seen.has(item.sessionId))]
      this.emit({
        ...this.snapshot,
        cloudItems: merged,
        cloudHasMore: page?.hasMore === true,
        cloudNextOffset: typeof page?.nextOffset === 'number' ? page.nextOffset : this.snapshot.cloudNextOffset,
        cloudSummary: page?.summary && typeof page.summary === 'object' ? page.summary : this.snapshot.cloudSummary,
        cloudLoading: false,
        cloudError: undefined,
      })
    } catch (error) {
      if (this.snapshot.accountKey !== accountKey || seq !== this.refreshSeq) return
      this.emit({
        ...this.snapshot,
        cloudLoading: false,
        cloudError: error instanceof Error ? error.message : '加载更多对话失败',
      })
    }
  }

  async createThread(accountKey: string): Promise<number> {
    const created = await callArkme<{ sessionId: number }>('arko.new-session', { thread: true })
    if (this.snapshot.accountKey === accountKey) {
      const now = Date.now()
      const optimistic: ArkmeArkoConversation = {
        sessionId: created.sessionId,
        title: '',
        createdAtMillis: now,
        updatedAtMillis: now,
        status: 'completed',
        waitingReason: '',
        progressHint: '',
        summaryPreview: '',
        unreadInMain: false,
        origin: 'user_manual',
        executorKind: 'cloud_camellia',
      }
      const nextItems = [optimistic, ...this.snapshot.cloudItems.filter(item => item.sessionId !== created.sessionId)]
      this.emit({ ...this.snapshot, cloudItems: nextItems, actionError: undefined })
    }
    return created.sessionId
  }

  async renameThread(sessionId: number, title: string): Promise<string | undefined> {
    const trimmed = title.trim()
    if (!trimmed) return undefined
    try {
      const result = await callArkme<{ sessionId: number; title: string }>('arko.conversations.rename', {
        sessionId,
        title: trimmed,
      })
      const saved = result.title || trimmed
      const nextItems = this.snapshot.cloudItems.map(item =>
        item.sessionId === sessionId ? { ...item, title: saved } : item,
      )
      this.emit({ ...this.snapshot, cloudItems: nextItems, actionError: undefined })
      return saved
    } catch (error) {
      this.emit({ ...this.snapshot, actionError: error instanceof Error ? error.message : '重命名失败' })
      return undefined
    }
  }

  async deleteThread(sessionId: number): Promise<boolean> {
    try {
      await callArkme<{ sessionId: number; deleted: true }>('arko.conversations.delete', { sessionId })
      const nextItems = this.snapshot.cloudItems.filter(item => item.sessionId !== sessionId)
      this.emit({
        ...this.snapshot,
        cloudItems: nextItems,
        cloudSummary: recomputeSummary(nextItems),
        actionError: undefined,
      })
      return true
    } catch (error) {
      this.emit({ ...this.snapshot, actionError: error instanceof Error ? error.message : '删除失败' })
      return false
    }
  }

  async markRead(sessionIds: readonly number[]): Promise<void> {
    const valid = [...new Set(sessionIds.filter(id => Number.isSafeInteger(id) && id > 0))]
    if (valid.length === 0) return
    const idSet = new Set(valid)
    const nextItems = this.snapshot.cloudItems.map(item =>
      idSet.has(item.sessionId) ? { ...item, unreadInMain: false } : item,
    )
    this.emit({
      ...this.snapshot,
      cloudItems: nextItems,
      cloudSummary: recomputeSummary(nextItems),
    })
    try {
      await callArkme('arko.conversations.mark-read', { sessionIds: valid })
    } catch {
      // Best effort: next directory refresh reconciles server watermarks.
    }
  }

  async cancelCloudRun(sessionId: number, assistantMessageId: number, runUid: string): Promise<boolean> {
    try {
      await callArkme('arko.cancel', { sessionId, assistantMsgId: assistantMessageId, runUid })
      const nextItems = this.snapshot.cloudItems.map(item =>
        item.sessionId === sessionId ? { ...item, status: 'canceled' as const } : item,
      )
      this.emit({
        ...this.snapshot,
        cloudItems: nextItems,
        cloudSummary: recomputeSummary(nextItems),
        actionError: undefined,
      })
      if (this.snapshot.accountKey) void this.refresh(this.snapshot.accountKey, { silent: true })
      return true
    } catch (error) {
      this.emit({ ...this.snapshot, actionError: error instanceof Error ? error.message : '停止任务失败' })
      return false
    }
  }

  async reportPresence(sessionId: number, viewing: boolean): Promise<void> {
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return
    try {
      await callArkme('arko.conversations.presence', { sessionId, viewing })
    } catch {
      // Presence is advisory; ignore transient errors.
    }
  }

  async renameLocalDesktop(displayName: string): Promise<string | undefined> {
    const trimmed = displayName.trim()
    if (!trimmed) return undefined
    const status = await callArkme<{ displayName?: string }>('remote.renameDesktop', { displayName: trimmed })
    const saved = status.displayName?.trim() || trimmed
    const nextTargets = this.snapshot.desktopTargets.map(target =>
      target.local ? { ...target, desktopName: saved } : target,
    )
    this.emit({
      ...this.snapshot,
      localDesktopName: saved,
      desktopTargets: nextTargets,
      actionError: undefined,
    })
    return saved
  }

  async createAndPromptRemoteSession(input: {
    runtimeRef: string
    desktopName: string
    workspaceRef?: string
    text: string
  }): Promise<{ runtimeRef: string; sessionRef: string }> {
    let workspaceRef = input.workspaceRef?.trim()
    if (!workspaceRef) {
      const target = this.snapshot.desktopTargets.find(item => item.runtimeRef === input.runtimeRef)
      workspaceRef = target?.workspaceRef ?? target?.workspaces?.[0]?.workspaceRef
    }
    if (!workspaceRef) {
      throw new Error(`「${input.desktopName}」尚未配置可用工作区，请先在该电脑上打开一次即我桌面端`)
    }
    const created = await callArkme<Record<string, unknown>>('remote.session.command', {
      runtimeRef: input.runtimeRef,
      requestRef: crypto.randomUUID(),
      operation: 'session.create',
      body: { workspace_ref: workspaceRef },
    })
    const nestedSession = created?.session as { session_ref?: unknown; sessionRef?: unknown; sessionId?: unknown } | undefined
    const sessionRef = typeof created?.session_ref === 'string' && created.session_ref.trim() !== ''
      ? created.session_ref.trim()
      : typeof created?.sessionRef === 'string' && created.sessionRef.trim() !== ''
      ? created.sessionRef.trim()
      : typeof created?.sessionId === 'string' && created.sessionId.trim() !== ''
      ? created.sessionId.trim()
      : typeof nestedSession?.session_ref === 'string' && nestedSession.session_ref.trim() !== ''
      ? nestedSession.session_ref.trim()
      : typeof nestedSession?.sessionRef === 'string' && nestedSession.sessionRef.trim() !== ''
      ? nestedSession.sessionRef.trim()
      : typeof nestedSession?.sessionId === 'string' && nestedSession.sessionId.trim() !== ''
      ? nestedSession.sessionId.trim()
      : ''
    if (!sessionRef) {
      throw new Error(`已在「${input.desktopName}」发起创建，但未返回会话标识`)
    }
    if (input.text.trim() !== '') {
      try {
        await callArkme('remote.session.command', {
          runtimeRef: input.runtimeRef,
          sessionRef,
          requestRef: crypto.randomUUID(),
          operation: 'session.prompt',
          body: {
            mode: 'queue',
            content: { type: 'text', text: input.text.trim() },
          },
        })
      } catch (caught) {
        if (this.snapshot.accountKey) void this.refresh(this.snapshot.accountKey, { silent: true })
        const detail = caught instanceof Error ? caught.message : '消息发送失败'
        throw new Error(`已在「${input.desktopName}」创建会话，但发送首条消息失败：${detail}`)
      }
    }
    if (this.snapshot.accountKey) {
      void this.refresh(this.snapshot.accountKey, { silent: true })
    }
    return { runtimeRef: input.runtimeRef, sessionRef }
  }
}

export const arkoWorkroomsStore = new ArkoWorkroomsStore()

export async function resolveDesktopWorkroomReportTargetAsync(
  accountKey: string | undefined,
  input: {
    runtimeRef: string
    sessionRef: string
    title: string
    desktopName?: string
  },
  store: ArkoWorkroomsStore = arkoWorkroomsStore,
): Promise<ArkmeArkoDesktopWorkroom> {
  const snap = accountKey ? await store.ensureDesktopIdentity(accountKey) : store.getSnapshot()
  return resolveDesktopWorkroomReportTarget({
    runtimeRef: input.runtimeRef,
    sessionRef: input.sessionRef,
    title: input.title,
    ...(input.desktopName === undefined ? {} : { desktopName: input.desktopName }),
    desktopItems: snap.desktopItems,
    ...(snap.localRuntimeRef === undefined ? {} : { localRuntimeRef: snap.localRuntimeRef }),
  })
}

export function useArkoWorkrooms(accountKey: string | undefined): ArkoWorkroomsSnapshot {
  const snapshot = useSyncExternalStore(
    arkoWorkroomsStore.subscribe,
    arkoWorkroomsStore.getSnapshot,
    arkoWorkroomsStore.getSnapshot,
  )
  useEffect(() => {
    if (!accountKey) {
      arkoWorkroomsStore.reset('')
      return
    }
    if (arkoWorkroomsStore.getSnapshot().accountKey !== accountKey) {
      void arkoWorkroomsStore.refresh(accountKey)
    }
  }, [accountKey])
  return snapshot
}

/**
 * Maintains the 40-second presence heartbeat while viewing a cloud Arko thread
 * and marks it read on entry, mirroring iOS `AgentDirectService.updateConversationPresence`.
 */
export function useArkoThreadPresence(sessionId: number | undefined, active = true): void {
  useEffect(() => {
    if (!active || sessionId === undefined || sessionId <= 0) return
    void arkoWorkroomsStore.markRead([sessionId])
    void arkoWorkroomsStore.reportPresence(sessionId, true)
    const timer = setInterval(() => {
      void arkoWorkroomsStore.reportPresence(sessionId, true)
    }, WORKROOM_PRESENCE_HEARTBEAT_MS)
    return () => {
      clearInterval(timer)
      void arkoWorkroomsStore.reportPresence(sessionId, false)
    }
  }, [active, sessionId])
}

export function useUnifiedArkoWorkrooms(
  accountKey: string | undefined,
  activity: HarnessActivity | undefined,
): {
  snapshot: ArkoWorkroomsSnapshot
  desktopWorkrooms: ArkmeArkoDesktopWorkroom[]
  stripItems: ArkoWorkroomStripItem[]
  switcherEntries: ArkoUnifiedSwitcherEntry[]
  hasWaitingUser: boolean
  hasRunning: boolean
  unreadCount: number
} {
  const snapshot = useArkoWorkrooms(accountKey)
  return useMemo(() => {
    const desktopWorkrooms = mergeDesktopWorkroomsWithActivity(snapshot.desktopItems, activity, snapshot.localDesktopName)
    const stripItems = buildUnifiedWorkroomStripItems(snapshot.cloudItems, desktopWorkrooms)
    const switcherEntries = buildUnifiedSwitcherEntries(snapshot.cloudItems, desktopWorkrooms, snapshot.cloudHasMore)
    const hasWaitingUser = stripItems.some(item => item.group === 'waiting_user')
    const hasRunning = stripItems.some(item => item.group === 'running')
    const unreadCount = stripItems.filter(item => item.group === 'unread').length
    return {
      snapshot,
      desktopWorkrooms,
      stripItems,
      switcherEntries,
      hasWaitingUser,
      hasRunning,
      unreadCount,
    }
  }, [snapshot, activity])
}
