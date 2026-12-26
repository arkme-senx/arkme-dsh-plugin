import type { RecordingDevice, RecordingUploadLocation } from '../../recording-snapshot.js'
import { captureArkmeRecordLocation, ArkmeLocationCaptureError } from '../record-capture-location.js'

interface Entry { key: string; accountKey: string; importRef?: string; device?: RecordingDevice; location?: RecordingUploadLocation; pending: boolean; sent?: boolean; owner: string; recoverAfter: number }
interface Storage { readonly length: number; key(index: number): string | null; getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface SnapshotLocks { request<T>(name: string, options: { ifAvailable: boolean }, operation: (lock: unknown | null) => Promise<T>): Promise<T | undefined> }
export interface SnapshotOutboxDependencies {
  storage: Storage
  account(): string | undefined
  capture(checkpoint: (location: RecordingUploadLocation) => Promise<void>): Promise<RecordingUploadLocation>
  send(entry: { accountKey: string; importRef: string; recording_device?: RecordingDevice; upload_location?: RecordingUploadLocation }): Promise<unknown>
  locks?: SnapshotLocks | null
  now?: () => number
  onWorkChange?: () => void
}
const storagePrefix = 'arkme.recording-snapshot.v2:'
const attemptPrefix = 'arkme.recording-snapshot-attempt.v2:'
const claimGraceMillis = 15_000

/** Each fact has its own durable key. Web Locks serialize capture, receipt binding and writes
 * across windows; opening a second window never interprets a live capture as a crash. */
export class RecordingSnapshotOutbox {
  private readonly owner = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${Math.random()}`
  private readonly locks: SnapshotLocks | undefined
  private readonly memory = new Map<string, Entry>()
  private readonly now: () => number
  constructor(private readonly deps: SnapshotOutboxDependencies) {
    this.locks = deps.locks === null ? undefined : deps.locks ?? (typeof navigator === 'undefined' ? undefined : navigator.locks as SnapshotLocks | undefined)
    this.now = deps.now ?? Date.now
    for (const entry of this.entries()) if (entry.pending) this.scheduleRecovery(entry)
  }
  private id(key: string, accountKey: string): string { return storagePrefix + JSON.stringify([accountKey, key]) }
  private read(id: string): Entry | undefined {
    try { const value = JSON.parse(this.deps.storage.getItem(id) ?? 'null'); return value && typeof value.key === 'string' && typeof value.accountKey === 'string' ? value as Entry : this.memory.get(id) }
    catch { return this.memory.get(id) }
  }
  private entries(): Entry[] {
    const ids = new Set(this.memory.keys())
    try { for (let i = 0; i < this.deps.storage.length; i++) { const key = this.deps.storage.key(i); if (key?.startsWith(storagePrefix) || key?.startsWith(attemptPrefix)) ids.add(key) } } catch { /* Storage may be disabled. */ }
    const rows = [...ids].flatMap(id => { const entry = this.read(id); return entry ? [{ id, entry }] : [] })
      .sort((a, b) => Number(b.id.startsWith(storagePrefix)) - Number(a.id.startsWith(storagePrefix)) || a.entry.recoverAfter - b.entry.recoverAfter || a.entry.owner.localeCompare(b.entry.owner))
    const unique = new Map<string, Entry>()
    for (const { entry } of rows) { const id = this.id(entry.key, entry.accountKey); if (!unique.has(id)) unique.set(id, entry) }
    return [...unique.values()]
  }
  private current(key: string, accountKey: string): Entry | undefined {
    return this.read(this.id(key, accountKey)) ?? this.entries().find(entry => entry.key === key && entry.accountKey === accountKey)
  }
  private persist(id: string, entry: Entry): void {
    this.memory.set(id, entry)
    try { this.deps.storage.setItem(id, JSON.stringify(entry)) } catch { /* Audio remains independent. */ }
  }
  private save(entry: Entry, notify = true): void {
    this.persist(this.id(entry.key, entry.accountKey), entry)
    if (notify) this.deps.onWorkChange?.()
  }
  private isFlushable(entry: Entry): boolean {
    return !entry.sent && (entry.pending || Boolean(entry.importRef))
  }
  hasPendingWork(accountKey?: string): boolean {
    const authPrefix = accountKey === undefined ? storagePrefix : `${storagePrefix}[${JSON.stringify(accountKey)},`
    const attPrefix = accountKey === undefined ? attemptPrefix : `${attemptPrefix}[${JSON.stringify(accountKey)},`
    const checked = new Set<string>()
    const checkKey = (id: string): boolean => {
      if (checked.has(id)) return false
      checked.add(id)
      if (id.startsWith(authPrefix)) {
        const entry = this.read(id)
        return Boolean(entry && (accountKey === undefined || entry.accountKey === accountKey) && this.isFlushable(entry))
      }
      if (id.startsWith(attPrefix)) {
        const attempt = this.read(id)
        if (!attempt || (accountKey !== undefined && attempt.accountKey !== accountKey)) return false
        const authId = this.id(attempt.key, attempt.accountKey)
        if (this.memory.has(authId)) return false
        try {
          if (this.deps.storage.getItem(authId) !== null) return false
        } catch { /* Storage may be disabled. */ }
        return this.isFlushable(attempt)
      }
      return false
    }
    for (const id of this.memory.keys()) {
      if (checkKey(id)) return true
    }
    try {
      for (let i = 0; i < this.deps.storage.length; i++) {
        const key = this.deps.storage.key(i)
        if (key && checkKey(key)) return true
      }
    } catch { /* Storage may be disabled. */ }
    return false
  }
  private async locked(entry: Entry, ifAvailable: boolean, operation: () => Promise<void>): Promise<void> {
    if (this.locks) { await this.locks.request(this.id(entry.key, entry.accountKey), { ifAvailable }, async lock => { if (lock) await operation() }); return }
    // Without a cross-window owner, never recover or mutate another window's entry.
    if (entry.owner === this.owner) await operation()
  }
  private async captureLease(entry: Entry, ifAvailable: boolean, operation: () => Promise<void>): Promise<void> {
    await this.locks?.request(this.id(entry.key, entry.accountKey) + ':capture', { ifAvailable }, async lock => { if (lock) await operation() })
  }
  private scheduleRecovery(entry: Entry): void {
    const timer = setTimeout(() => {
      void this.flush().finally(() => { this.deps.onWorkChange?.() })
    }, Math.max(1, entry.recoverAfter - this.now() + 1))
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }
  begin(key: string, accountKey: string, device?: RecordingDevice): void {
    const id = this.id(key, accountKey)
    if (this.current(key, accountKey)) return
    const entry: Entry = { key, accountKey, pending: !!this.locks, owner: this.owner, recoverAfter: this.now() + claimGraceMillis,
      ...(device ? { device } : {}), ...(!this.locks ? { location: { status: 'unsupported' as const, coordinate_system: 'wgs84' as const } } : {}) }
    // Synchronous attempt marker precedes request.send; capture itself is never awaited.
    // Unique candidate keys avoid a get/set race between two first uploads. The authoritative
    // entry is elected under the mutation lock; no second document can overwrite its owner.
    this.persist(attemptPrefix + JSON.stringify([accountKey, key, this.owner]), entry)
    if (!this.locks) { this.save(entry); return }
    this.scheduleRecovery(entry)
    void this.captureLease(entry, false, async () => {
      let ownsCapture = false
      await this.locked(entry, false, async () => {
        const initial = this.current(key, accountKey)
        if (!initial?.pending || initial.owner !== this.owner) return
        this.save(initial); ownsCapture = true
      })
      if (!ownsCapture) return
      let location: RecordingUploadLocation
      try { location = await this.deps.capture(async observed => {
        await this.locked(entry, false, async () => {
          const current = this.read(id)
          if (!current?.pending || current.owner !== this.owner) return
          current.location = observed; this.save(current)
        })
      }) }
      catch { location = { status: 'failed', coordinate_system: 'wgs84' } }
      await this.locked(entry, false, async () => {
        const current = this.read(id)
        if (!current?.pending || current.owner !== this.owner) return
        current.location = location; current.pending = false; this.save(current)
      })
    }).then(() => this.flush()).catch(() => undefined)
  }
  accepted(key: string, accountKey: string, importRef: string): void {
    const id = this.id(key, accountKey), entry = this.current(key, accountKey)
    if (!entry) return
    // Receipt and late capture results use the same short mutation lock, preserving both facts.
    void this.locked(entry, false, async () => {
      const current = this.current(key, accountKey)
      if (!current || current.importRef && current.importRef !== importRef) return
      current.importRef = importRef; this.save(current)
    }).then(() => this.flush()).catch(() => undefined)
  }
  snapshot(importRef: string, accountKey: string): import('../../recording-snapshot.js').RecordingSnapshot | undefined {
    if (this.deps.account() !== accountKey) return undefined
    const entry = this.entries().find(item => item.accountKey === accountKey && item.importRef === importRef)
    return entry ? { ...(entry.device ? { recording_device: { ...entry.device } } : {}), ...(entry.location ? { upload_location: { ...entry.location } } : {}) } : undefined
  }
  async flush(): Promise<void> {
    const activeAccount = this.deps.account()
    const candidates = this.entries().filter(entry => entry.accountKey === activeAccount && this.isFlushable(entry))
    if (candidates.length === 0) return
    await Promise.all(candidates.map(async entry => {
      await this.locked(entry, true, async () => {
        const current = this.current(entry.key, entry.accountKey)
        if (!current || current.accountKey !== this.deps.account()) return
        if (current.pending) {
          if (!this.locks || current.recoverAfter > this.now()) return
          let recovered = false
          await this.captureLease(current, true, async () => {
            current.pending = false; current.location ??= { status: 'interrupted', coordinate_system: 'wgs84' }; this.save(current, false); recovered = true
          })
          if (!recovered) return
        }
        if (!current.importRef || current.sent) return
        try {
          await this.deps.send({ accountKey: current.accountKey, importRef: current.importRef, ...(current.device ? { recording_device: current.device } : {}), ...(current.location ? { upload_location: current.location } : {}) })
          current.sent = true; this.save(current, false)
        } catch (error) {
          // Terminal server rejection (e.g., deleted/trashed session, invalid payload, or immutable conflict)
          // will never succeed on replay; settle the entry instead of retrying every 30 s forever.
          if (isPermanentSnapshotRejection(error)) {
            current.sent = true; this.save(current, false)
          }
          /* Otherwise retry exact facts, never request a new location. */
        }
      }).catch(() => undefined)
    }))
  }
}

function isPermanentSnapshotRejection(error: unknown): boolean {
  const body = (error as { body?: { code?: unknown } } | null | undefined)?.body
  const code = typeof body?.code === 'string'
    ? body.code
    : typeof (error as { code?: unknown } | null | undefined)?.code === 'string'
      ? (error as { code: string }).code
      : ''
  return code === 'recording-snapshot-rejected' || code === 'arkme-code-1001'
}

export function recordingDeviceSnapshot(): RecordingDevice {
  // The browser has no authoritative hardware model; do not label CPU/OS as a device.
  return { platform: 'desktop' }
}

export async function captureRecordingUploadLocation(): Promise<RecordingUploadLocation> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const location = await Promise.race([
      captureArkmeRecordLocation('automatic-send', undefined, controller.signal, { maximumAgeMillis: 0, timeoutMillis: 8_000 }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ArkmeLocationCaptureError('timeout', 'timeout')) }, 10_000) }),
    ])
    return { status: 'available', coordinate_system: 'wgs84', latitude: location.latitude, longitude: location.longitude, captured_at: location.capturedAtMillis, ...(location.accuracyMeters === undefined ? {} : { accuracy_meters: location.accuracyMeters }) }
  } catch (error) {
    const failure = error instanceof ArkmeLocationCaptureError ? error.failure : undefined
    return { status: failure === 'denied' || failure === 'restricted' || failure === 'prompt' ? 'denied' : failure === 'services-disabled' ? 'disabled' : failure === 'unavailable' ? 'unsupported' : failure === 'timeout' || controller.signal.aborted ? 'timeout' : 'failed', coordinate_system: 'wgs84' }
  } finally { clearTimeout(timer); controller.abort() }
}
