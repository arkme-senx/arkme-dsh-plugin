// PARITY_SPEC: docs/feature-parity/chat-read-receipt-sync-and-local-cache.md
import type { TeamNotificationPolicy } from '../team-notification-contract.js'
import type { TeamLocalReceiptCache, TeamMessage, TeamReceipts, TeamReceiptMember, TeamReceiptSummaryBatch } from '../team-app-contract.js'
import { callArkme } from './api.js'

const MAX_POOLED_TEAM_RECEIPT_STORES_PER_ACCOUNT = 40

export interface TeamReceiptState { value?: TeamReceipts; error?: string | undefined; loading: boolean; at: number }
export const emptyTeamReceipt: TeamReceiptState = { loading: false, at: 0 }
export function mergeTeamReceiptMembers(previous: TeamReceiptMember[], next: TeamReceiptMember[]) {
  const items = [...previous], positions = new Map(items.flatMap((m, i) => m.key ? [[m.key, i] as const] : []))
  for (const member of next) {
    const index = member.key ? positions.get(member.key) : undefined
    if (index !== undefined) items[index] = member
    else { if (member.key) positions.set(member.key, items.length); items.push(member) }
  }
  return items
}
export function teamReceiptCounts(value?: TeamReceipts) {
  const v = value?.summary
  return v && [v.total, v.read, v.unread].every(n => Number.isSafeInteger(n) && n >= 0) && v.read + v.unread === v.total ? v : undefined
}

/** Account/conversation-scoped projection. Visible rows load summaries, never rosters. */
export class TeamReceiptStore {
  private controller = new AbortController()
  private states = new Map<string, TeamReceiptState>()
  private listeners = new Set<() => void>()
  private accessListeners = new Set<() => void>()
  private readListeners = new Set<(state: {lastSeq: number; myReadSeq: number; unread: number; notificationPolicy?: TeamNotificationPolicy}) => void>()
  private visible = new Map<string, { message: TeamMessage; count: number }>()
  private details = new Map<string, {message: TeamMessage; count: number}>()
  private queue: Array<() => Promise<void>> = []
  private pending = new Map<string, Promise<void>>()
  private detailDirty = new Set<string>()
  private active = 0
  private owners = 0
  private pooled = false
  private knownRevision = 0
  private staleRevisionRetries = 0
  private staleRetryTimer: ReturnType<typeof setTimeout> | undefined
  private summaryTimer: ReturnType<typeof setTimeout> | undefined
  private summaryRunning = false
  private summaryAgain = false
  private detailTimes = new Map<string, number>()
  retain() {
    this.owners++
    return () => {
      this.owners--
      if (!this.pooled) {
        queueMicrotask(() => { if (!this.owners) this.dispose() })
      }
    }
  }
  /** @internal */
  setPooled(pooled: boolean) { this.pooled = pooled }
  /** @internal */
  get activeOwners() { return this.owners }
  constructor(private accountKey: string) {}
  get inactive() { return this.controller.signal.aborted }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  subscribeAccessLost = (listener: () => void) => { this.accessListeners.add(listener); return () => { this.accessListeners.delete(listener) } }
  subscribeReadState = (listener: (state: {lastSeq:number; myReadSeq:number; unread:number; notificationPolicy?:TeamNotificationPolicy}) => void) => { this.readListeners.add(listener); return () => { this.readListeners.delete(listener) } }
  get = (key: string) => this.states.get(key) ?? emptyTeamReceipt
  private emit() { for (const listener of this.listeners) listener() }
  noteConversationRevision(revision?: number) {
    if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision > this.knownRevision) {
      this.knownRevision = revision
      this.staleRevisionRetries = 0
    }
  }
  hydrateLocal(cache: TeamLocalReceiptCache | undefined, messages?: readonly TeamMessage[]) {
    if (this.controller.signal.aborted || !cache) return
    this.noteConversationRevision(cache.revision)
    let changed = false
    for (const item of cache.items) {
      if (item.unavailableReason === 'message_recalled') continue
      const current = this.states.get(item.key)
      // Do not overwrite fresher network state already held in L1 memory.
      if (current && current.at > 0 && current.value) continue
      const mergedValue: TeamReceipts = {
        ...current?.value,
        members: current?.value?.members ?? [],
        ...(typeof item.teamRead === 'boolean' ? { teamRead: item.teamRead } : {}),
        ...(typeof item.visitorRead === 'boolean' ? { visitorRead: item.visitorRead } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
      }
      // Keep at: 0 so non-terminal summaries still revalidate silently in background on mount.
      this.states.set(item.key, {
        ...current,
        value: mergedValue,
        loading: current?.loading ?? false,
        error: undefined,
        at: current?.at ?? 0,
      })
      changed = true
    }
    if (messages && cache.teamSeenSeq > 0) {
      for (const message of messages) {
        if (message.side !== 'external' || !message.own || message.seq <= 0 || message.seq > cache.teamSeenSeq) continue
        const current = this.states.get(message.key)
        if (current?.value?.teamRead === true) continue
        this.states.set(message.key, {
          ...current,
          value: { ...current?.value, members: current?.value?.members ?? [], teamRead: true },
          loading: current?.loading ?? false,
          error: undefined,
          at: Date.now(),
        })
        changed = true
      }
    }
    if (changed) this.emit()
  }
  watch(message: TeamMessage) {
    const old = this.visible.get(message.key)
    this.visible.set(message.key, { message, count: (old?.count ?? 0) + 1 })
    this.scheduleSummaries()
    return () => { const current = this.visible.get(message.key); if (current && --current.count <= 0) this.visible.delete(message.key) }
  }
  watchDetail(message: TeamMessage) {
    const old = this.details.get(message.key)
    this.details.set(message.key, {message, count: (old?.count ?? 0) + 1})
    void this.load(message)
    return () => { const current = this.details.get(message.key); if (current && --current.count <= 0) this.details.delete(message.key) }
  }
  refreshVisible(force = false) {
    this.staleRevisionRetries = 0
    if (force) {
      for (const {message} of this.visible.values()) {
        const old = this.get(message.key)
        // External visitor's message once read by the team is terminal (team_seen_seq is monotonic).
        if (message.side === 'external' && old.value?.teamRead === true) continue
        this.states.set(message.key, {...old, at: 0})
      }
    }
    this.scheduleSummaries()
    for (const {message} of this.details.values()) void this.load(message, false, force)
  }
  dispose() {
    this.controller.abort()
    if (this.summaryTimer) clearTimeout(this.summaryTimer)
    if (this.staleRetryTimer) clearTimeout(this.staleRetryTimer)
    this.staleRetryTimer = undefined
    this.visible.clear(); this.details.clear(); this.states.clear(); this.emit(); this.listeners.clear(); this.readListeners.clear(); this.accessListeners.clear()
  }
  private pump() {
    while (this.active < 2 && this.queue.length) {
      const job = this.queue.shift()!; this.active++
      void job().finally(() => { this.active--; this.pump() })
    }
  }
  private enqueue(job: () => Promise<void>) {
    const result = new Promise<void>(resolve => this.queue.push(async () => { try { await job() } finally { resolve() } }))
    this.pump(); return result
  }
  private fail(keys: string[], error: unknown) {
    const body = (error as { body?: {code?:string; httpStatus?:number} })?.body
    const recalled = /message_recalled/u.test(body?.code ?? '')
    const lost = !recalled && (/not_accessible|account-changed|auth/u.test(body?.code ?? '') || [401,403].includes(body?.httpStatus ?? 0))
    if (lost) { this.controller.abort(); this.visible.clear(); this.details.clear(); this.states.clear(); for (const listener of this.accessListeners) listener() }
    for (const key of keys) this.states.set(key, {...(!lost ? this.get(key) : emptyTeamReceipt), loading:false, at:Date.now(), error:'阅读状态暂未更新，请重试'})
  }
  private scheduleSummaries() {
    if (this.controller.signal.aborted) return
    if (this.summaryRunning) { this.summaryAgain = true; return }
    if (!this.summaryTimer) this.summaryTimer = setTimeout(() => { this.summaryTimer = undefined; void this.summaries() }, 0)
  }
  private async summaries() {
    if (this.controller.signal.aborted) return
    const messages = [...this.visible.values()].map(v => v.message).filter(m => {
      const state = this.get(m.key)
      // External side: once team_read is true, skip redundant cloud polling.
      if (m.side === 'external' && state.value?.teamRead === true) return false
      return !state.at || Date.now() - state.at >= 15_000
    })
    if (!messages.length) return
    this.summaryRunning = true; this.summaryAgain = false
    try {
      for (let i = 0; i < messages.length; i += 50) {
        const batch = messages.slice(i,i+50)
        await this.enqueue(async () => {
          if (this.controller.signal.aborted) return
          try {
            const result = await callArkme<TeamReceiptSummaryBatch>('team.app.receipt-summaries', {messageRefs:batch.map(m => m.ref), expectedAccountKey:this.accountKey},this.controller.signal,{priority:'background'})
            if (this.controller.signal.aborted) return
            const byKey = new Map(result.items.map(item => [item.key,item]))
            if (byKey.size !== batch.length || batch.some(m => !byKey.has(m.key))) throw new Error('阅读状态返回不完整')
            const staleRevision = typeof result.revision === 'number' && Number.isSafeInteger(result.revision)
              && result.revision > 0 && this.knownRevision > 0 && result.revision < this.knownRevision
            if (typeof result.revision === 'number' && Number.isSafeInteger(result.revision) && result.revision > this.knownRevision) {
              this.knownRevision = result.revision
            }
            if (!staleRevision) {
              this.staleRevisionRetries = 0
              for (const m of batch) {
                const old = this.get(m.key), item = byKey.get(m.key)!
                if (item.unavailableReason === 'message_recalled') { this.states.set(m.key,{loading:false,at:Date.now(),error:'消息已撤回'}); continue }
                this.states.set(m.key,{...old, value:{...old.value, members:old.value?.members ?? [], ...item}, error:undefined, at:Date.now()})
              }
              for (const listener of this.readListeners) listener(result)
            } else if (this.staleRevisionRetries < 4 && !this.staleRetryTimer) {
              // Bounded progressive backoff (150ms -> 300ms -> 1500ms -> 3000ms) when fenced by a newer conversation revision.
              const delays = [150, 300, 1_500, 3_000]
              const backoffMs = delays[this.staleRevisionRetries] ?? 3_000
              this.staleRevisionRetries++
              this.staleRetryTimer = setTimeout(() => {
                this.staleRetryTimer = undefined
                if (!this.controller.signal.aborted) this.scheduleSummaries()
              }, backoffMs)
            }
          } catch (error) { if (!this.controller.signal.aborted) this.fail(batch.map(m => m.key),error) }
          this.emit()
        })
      }
    } finally {
      this.summaryRunning = false
      if (this.summaryAgain) {
        for (const {message} of this.visible.values()) {
          const old = this.get(message.key)
          if (message.side === 'external' && old.value?.teamRead === true) continue
          this.states.set(message.key,{...old,at:0})
        }
        this.scheduleSummaries()
      }
    }
  }
  load(message: TeamMessage, more = false, force = false): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve()
    const pending = this.pending.get(message.key)
    // An invalidation during a detail request must survive request coalescing.
    if (pending) {
      if (!force || this.detailDirty.has(message.key)) return pending
      this.detailDirty.add(message.key)
      return pending.then(() => { this.detailDirty.delete(message.key); return this.load(message,false,true) })
    }
    const before = this.get(message.key)
    if (!force && !more && Date.now() - (this.detailTimes.get(message.key) ?? 0) < 15_000) return Promise.resolve()
    if (more && (!before.value?.hasMore || !before.value.nextCursor)) return Promise.resolve()
    this.states.set(message.key, { ...before, loading: true }); this.emit()
    const promise = this.enqueue(async () => {
      try {
        if (this.controller.signal.aborted) return
        const fetchPage = (cursor?: string) => callArkme<TeamReceipts>('team.app.receipts', { messageRef: message.ref, expectedAccountKey: this.accountKey,
          ...(cursor ? { cursor } : {}) }, this.controller.signal)
        let value = await fetchPage(more ? before.value?.nextCursor : undefined)
        let members = mergeTeamReceiptMembers(more ? before.value?.members ?? [] : [], value.members)
        const cursors = new Set<string>()
        while (!more && members.length < (before.value?.members.length ?? 0) && value.hasMore) {
          if (!value.nextCursor || cursors.has(value.nextCursor)) throw new Error('阅读状态分页异常，请重试')
          cursors.add(value.nextCursor); value = await fetchPage(value.nextCursor)
          const next = mergeTeamReceiptMembers(members, value.members)
          if (value.hasMore && next.length === members.length) throw new Error('阅读状态分页异常，请重试')
          members = next
        }
        if (!this.controller.signal.aborted) { this.states.set(message.key, { value: { ...value, members }, loading: false, at: Date.now() }); this.detailTimes.set(message.key,Date.now()) }
      } catch (error) { if (!this.controller.signal.aborted) this.fail([message.key],error) }
      finally { this.pending.delete(message.key); this.emit() }
    })
    this.pending.set(message.key,promise)
    return promise
  }
}

const pooledTeamReceiptStores = new Map<string, Map<string, TeamReceiptStore>>()

/** Acquire an account-scoped LRU TeamReceiptStore so switching Team channels keeps instant L1 receipts. */
export function acquireTeamReceiptStore(accountKey: string, conversationKey: string): TeamReceiptStore {
  let accountPool = pooledTeamReceiptStores.get(accountKey)
  if (!accountPool) {
    // Switching accounts clears all other accounts' pooled stores fail-closed.
    for (const [otherAccount, otherPool] of pooledTeamReceiptStores) {
      if (otherAccount !== accountKey) {
        for (const store of otherPool.values()) store.dispose()
        pooledTeamReceiptStores.delete(otherAccount)
      }
    }
    accountPool = new Map<string, TeamReceiptStore>()
    pooledTeamReceiptStores.set(accountKey, accountPool)
  }
  const existing = accountPool.get(conversationKey)
  if (existing && !existing.inactive) {
    // Refresh LRU order.
    accountPool.delete(conversationKey)
    accountPool.set(conversationKey, existing)
    return existing
  }
  if (existing) accountPool.delete(conversationKey)
  const store = new TeamReceiptStore(accountKey)
  store.setPooled(true)
  accountPool.set(conversationKey, store)
  if (accountPool.size > MAX_POOLED_TEAM_RECEIPT_STORES_PER_ACCOUNT) {
    for (const [candidateKey, candidateStore] of accountPool) {
      if (candidateKey === conversationKey || candidateStore.activeOwners > 0) continue
      candidateStore.dispose()
      accountPool.delete(candidateKey)
      if (accountPool.size <= MAX_POOLED_TEAM_RECEIPT_STORES_PER_ACCOUNT) break
    }
  }
  return store
}

export function clearAllTeamReceiptStores(exceptAccountKey?: string): void {
  for (const [account, pool] of pooledTeamReceiptStores) {
    if (exceptAccountKey !== undefined && account === exceptAccountKey) continue
    for (const store of pool.values()) store.dispose()
    pooledTeamReceiptStores.delete(account)
  }
}

export function evictTeamReceiptStore(accountKey: string, conversationKey?: string): void {
  const accountPool = pooledTeamReceiptStores.get(accountKey)
  if (!accountPool) return
  if (conversationKey === undefined) {
    for (const store of accountPool.values()) store.dispose()
    pooledTeamReceiptStores.delete(accountKey)
    return
  }
  const store = accountPool.get(conversationKey)
  if (store) {
    store.dispose()
    accountPool.delete(conversationKey)
  }
}
