// PARITY_SPEC: docs/feature-parity/non-blocking-record-reedit.md
import type { ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'

export type RecordReeditPresentationView = ArkmeRecordReeditSubmissionView & {
  /** Version visible at the click, independent of the editor's older metadata. */
  projectionBaseVersion?: number
}

interface BackgroundEdit {
  accountKey: string
  sourceKey: string
  view: RecordReeditPresentationView
  phase: 'preparing' | 'accepted' | 'failed' | 'uncertain'
  fenced?: boolean
  acceptedEpoch?: number
  missingHostReads?: number
}

export class RecordReeditAcceptanceUnknown extends Error {}

/** Preparation survives conversation switches; durable Host receipts take over after acceptance. */
export class RecordReeditBackgroundQueue {
  private entries = new Map<string, BackgroundEdit>()
  private listeners = new Set<() => void>()
  private revision = 0
  private epoch = 0
  private readonly storageKey = 'arkme.record-reedit.pending.v1'
  constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(this.storageKey) ?? '[]')
      if (Array.isArray(saved)) for (const value of saved.slice(0, 100)) {
        const entry = value as BackgroundEdit
        if (typeof entry?.accountKey !== 'string' || typeof entry.sourceKey !== 'string'
          || typeof entry.view?.itemUid !== 'string' || typeof entry.view.title !== 'string'
          || typeof entry.view.textContent !== 'string' || !Array.isArray(entry.view.attachments)) continue
        if (!Number.isSafeInteger(entry.view.projectionBaseVersion) || (entry.view.projectionBaseVersion ?? 0) <= 0) delete entry.view.projectionBaseVersion
        const uncertain = entry.phase !== 'failed'
        this.entries.set(this.key(entry.accountKey, entry.view.itemUid), { ...entry, phase: uncertain ? 'uncertain' : 'failed',
          view: { ...entry.view, state: uncertain ? 'uncertain' : 'failed', error: '保存被中断，修改内容已保留，请先核对结果' } })
      }
    } catch { /* An unavailable journal never supplies candidate content. */ }
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getRevision = () => this.revision
  currentEpoch = () => this.epoch
  private key(accountKey: string, itemUid: string) { return JSON.stringify([accountKey, itemUid]) }
  private publish() { this.revision++; for (const listener of this.listeners) listener() }
  private persist() {
    const remaining = [...this.entries.values()].filter(entry => entry.phase !== 'accepted')
    if (remaining.length === 0 && typeof this.storage?.removeItem === 'function') {
      this.storage.removeItem(this.storageKey)
    } else {
      this.storage?.setItem(this.storageKey, JSON.stringify(remaining))
    }
  }
  recovery(accountKey: string, itemUid: string) {
    const entry = this.entries.get(this.key(accountKey, itemUid))
    return entry?.phase === 'failed' ? entry.view : undefined
  }
  latest(accountKey: string, itemUid: string) {
    return this.entries.get(this.key(accountKey, itemUid))?.view
  }
  views(accountKey: string | undefined, sourceKey: string) {
    return [...this.entries.values()].filter(entry => entry.accountKey === accountKey && entry.sourceKey === sourceKey).map(entry => entry.view)
  }
  pending(accountKey: string, itemUid: string) {
    const view = this.entries.get(this.key(accountKey, itemUid))?.view
    return view && ['pending', 'committing', 'uncertain'].includes(view.state)
  }
  start(input: { accountKey: string; sourceKey: string; view: RecordReeditPresentationView;
    run(isCurrent: () => boolean): Promise<ArkmeRecordReeditSubmissionView>; accepted?(view: RecordReeditPresentationView): void; failed(error: unknown): void }) {
    const key = this.key(input.accountKey, input.view.itemUid)
    const entry: BackgroundEdit = { accountKey: input.accountKey, sourceKey: input.sourceKey, view: input.view, phase: 'preparing' }
    const isCurrent = () => this.entries.get(key) === entry && entry.fenced !== true
    this.entries.set(key, entry)
    this.publish()
    void Promise.resolve().then(() => {
      if (!isCurrent()) return undefined
      this.persist()
      return input.run(isCurrent)
    }).then(view => {
      if (view === undefined || !isCurrent()) return
      entry.view = { ...view, ...(entry.view.projectionBaseVersion === undefined ? {} : { projectionBaseVersion: entry.view.projectionBaseVersion }) }
      entry.phase = 'accepted'
      entry.acceptedEpoch = ++this.epoch
      entry.missingHostReads = 0
      this.publish()
      try { this.persist() } catch { /* Host already owns a durable receipt. */ }
      try { input.accepted?.(entry.view) } catch { /* Host already owns a durable receipt; never downgrade accepted to failed. */ }
    }).catch(error => {
      if (!isCurrent()) return
      const unknown = error instanceof RecordReeditAcceptanceUnknown
      entry.view = { ...entry.view, state: unknown ? 'uncertain' : 'failed', error: error instanceof Error ? error.message : '保存失败，请恢复编辑后重试' }
      entry.phase = unknown ? 'uncertain' : 'failed'; this.publish()
      try { this.persist() } catch { /* Keep the recovery candidate in memory. */ }
      input.failed(error)
    })
    return true
  }
  observe(accountKey: string | undefined, sourceKey: string, receipts: readonly ArkmeRecordReeditSubmissionView[], reconciled = false, hostReadEpoch?: number, settledItemUids?: ReadonlySet<string>) {
    let changed = false
    for (const [key, entry] of this.entries) {
      if (entry.accountKey !== accountKey || entry.sourceKey !== sourceKey) continue
      const matching = receipts.some(receipt => entry.phase === 'accepted' ? receipt.submissionId === entry.view.submissionId
        : entry.phase === 'uncertain' && receipt.itemUid === entry.view.itemUid && receipt.baseVersion === entry.view.baseVersion
          && receipt.textContent === entry.view.textContent && receipt.title === entry.view.title)
      let settledOnHost = false
      if (entry.phase === 'accepted' && !matching) {
        if (settledItemUids?.has(entry.view.itemUid)) {
          settledOnHost = true
        } else if (hostReadEpoch !== undefined && entry.acceptedEpoch !== undefined && hostReadEpoch >= entry.acceptedEpoch) {
          entry.missingHostReads = (entry.missingHostReads ?? 0) + 1
          settledOnHost = entry.missingHostReads >= 2
        }
      }
      if (matching || settledOnHost) {
        this.entries.delete(key); changed = true
      } else if (reconciled && entry.phase === 'uncertain' && !receipts.some(receipt => receipt.itemUid === entry.view.itemUid)) {
        entry.phase = 'failed'
        entry.view = { ...entry.view, state: 'failed', error: '未发现已接收的保存任务，修改已保留，请恢复编辑后重试' }
        changed = true
      }
    }
    if (changed) { this.publish(); try { this.persist() } catch { /* Retain in memory. */ } }
  }
  forgetFailed(accountKey: string, itemUid: string) {
    const key = this.key(accountKey, itemUid)
    if (this.entries.get(key)?.phase === 'failed') {
      this.entries.delete(key); this.publish()
      try { this.persist() } catch { /* The editor now owns recovery. */ }
    }
  }
  /** Fence in-flight callbacks for the departing account while retaining recovery candidates in memory and storage. */
  clearAccount(accountKey: string) {
    let changed = false
    for (const entry of this.entries.values()) {
      if (entry.accountKey !== accountKey || entry.phase !== 'preparing') continue
      entry.fenced = true
      const handedOff = entry.view.state === 'committing' || entry.view.state === 'uncertain'
      entry.phase = handedOff ? 'uncertain' : 'failed'
      entry.view = {
        ...entry.view,
        state: entry.phase,
        error: handedOff
          ? '保存被中断，修改内容已保留，请先核对结果'
          : '登录账号已变化，修改内容已保留，请恢复编辑后重试',
      }
      changed = true
    }
    if (!changed) return
    this.publish()
    try { this.persist() } catch { /* Keep the recovery candidate in memory. */ }
  }
  clear() {
    this.entries.clear(); this.publish()
    try { this.persist() } catch { /* No retained candidates remain in memory. */ }
  }
}

function localJournal() { try { return typeof window === 'undefined' ? undefined : window.localStorage } catch { return undefined } }
export const recordReeditBackground = new RecordReeditBackgroundQueue(localJournal())
