// PARITY_SPEC: docs/feature-parity/runtime-inplace-refresh.md
import { getArkmeEffectiveTimeZone } from '../display-time-zone.js'
import type { RecordingDevice } from '../../recording-snapshot.js'
import { recordingDeviceSnapshot } from './recording-snapshot-outbox.js'
import { lockMicrophone as lockDirectRecording } from '../microphone-lock.js'
import { tr } from '../locale.js'
import type { ArkmeMembership } from '../../types.js'
import { recordingCoverageContains } from '../../recording-coverage.js'
import { callArkme, uploadArkmeRecording } from '../api.js'
import { captureMicrophone, type MicrophoneCapture, type MicrophoneCaptureOptions } from './direct-recording-capture.js'
import { IndexedMicrophoneJournal, type LocalMicrophoneRecording, type MicrophoneJournal } from './direct-recording-journal.js'
import { isDesktopRuntimeRefreshFrozen } from '../app-update-store.js'

export interface DirectRecordingAccount { key: string; userId: number; importPath: string }
export interface DirectRecordingSnapshot {
  accountKey?: string
  recordingId?: string | undefined
  /** Terminal capture IDs for this account lifetime; late list snapshots must not revive them. */
  stoppedRecordingIds?: readonly string[]
  phase: 'idle' | 'starting' | 'recording' | 'saving' | 'uploading'
  elapsedMillis: number
  maxMillis: number
  levels: readonly number[]
  pending: readonly LocalMicrophoneRecording[]
  /** Account-local handoff metadata until the cloud day index catches up; contains no audio. */
  submitted?: readonly LocalMicrophoneRecording[]
  message: string
  error: string
  progress: number
  acceptedRevision: number
  startedAt: number
  volatile: boolean
  journalLoading?: boolean
  journalError?: boolean
  originHasPending?: boolean
}
export interface DirectRecordingDependencies {
  journal: MicrophoneJournal
  device?(): Promise<RecordingDevice>
  capture(options: MicrophoneCaptureOptions): Promise<MicrophoneCapture>
  membership(userId: number, signal: AbortSignal): Promise<ArkmeMembership>
  upload: typeof uploadArkmeRecording
  lock(): Promise<() => void>
  now(): number
  id(): string
  isRefreshFrozen?(): boolean
  presence?(accountKey: string, fact: { operation: 'start' | 'update' | 'stop'; recordingId: string; startedAt: number; elapsedMillis: number; reason?: string }): Promise<unknown>
}

/** Same limits as Flutter AudioLongRecordingManager: free / VIP / SVIP. */
export function directRecordingLimit(member: ArkmeMembership, now: number): number {
  const active = member.expireAtMillis === null || member.expireAtMillis > now
  return (active ? [5, 60, 120][member.memberType] ?? 5 : 5) * 60_000
}

export { lockMicrophone as lockDirectRecording } from '../microphone-lock.js'

const initial = (): DirectRecordingSnapshot => ({ phase: 'idle', stoppedRecordingIds: [], elapsedMillis: 0, maxMillis: 0, levels: [], pending: [], submitted: [], message: '', error: '', progress: 0, acceptedRevision: 0, startedAt: 0, volatile: false })
const errorText = (error: unknown) => error instanceof Error ? error.message : '录音操作失败，请重试'

interface CaptureSession {
  generation: number
  account: DirectRecordingAccount
  record?: LocalMicrophoneRecording
  capture?: MicrophoneCapture
  release: () => void
  queue: Promise<void>
  tail: ArrayBuffer[]
  writeError: string
  queued: number
  bytes: number
  stopping?: Promise<void>
  presenceStarted?: Promise<unknown> | undefined
  presenceConfirmed?: boolean
  presenceLastAt?: number
}

/** Lives above recording/conversation routes; changing pages never owns microphone lifetime. */
export class DirectRecordingStore {
  private state = initial()
  private listeners = new Set<() => void>()
  private account: DirectRecordingAccount | undefined
  private generation = 0
  private scope = new AbortController()
  private session: CaptureSession | undefined
  private emergency = new Map<string, ArrayBuffer[]>()
  private storageReady = false
  private refreshLocked = false
  readonly getSnapshot = () => this.state
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  acquireRefreshGuard(): { ok: true } | { ok: false; reason: 'recording-busy' | 'pending-recordings' | 'journal-loading' | 'journal-error' } {
    if (this.state.phase !== 'idle' || this.state.volatile) return { ok: false, reason: 'recording-busy' }
    if (this.state.journalLoading === true) return { ok: false, reason: 'journal-loading' }
    if (this.state.journalError === true) return { ok: false, reason: 'journal-error' }
    if (this.state.pending.length > 0 || this.state.originHasPending === true) return { ok: false, reason: 'pending-recordings' }
    this.refreshLocked = true
    return { ok: true }
  }
  releaseRefreshGuard(): void {
    this.refreshLocked = false
  }
  isRefreshLocked(): boolean {
    return this.refreshLocked || this.deps.isRefreshFrozen?.() === true
  }
  confirmSubmittedCoverage(accountKey: string, intervals: readonly { startAtMillis: number; endAtMillis: number }[]): void {
    if (this.state.accountKey !== accountKey) return
    const previous = this.state.submitted ?? []
    const submitted = previous.filter(record => !recordingCoverageContains(intervals, record.startedAt, record.startedAt + record.bytes / (record.sampleRate * 2) * 1000))
    if (submitted.length !== previous.length) this.publish({ submitted })
  }
  constructor(private readonly deps: DirectRecordingDependencies) {}
  private publish(update: Partial<DirectRecordingSnapshot>) {
    this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener())
  }
  configure(account: DirectRecordingAccount | undefined): void {
    if (account?.key === this.account?.key && account?.importPath === this.account?.importPath) return
    const previous = this.session
    this.generation++; this.scope.abort(); this.scope = new AbortController(); this.account = account
    this.session = undefined; this.storageReady = false
    this.state = { ...initial(), volatile: this.emergency.size > 0, journalLoading: account !== undefined, journalError: false, originHasPending: false, ...(account ? { accountKey: account.key } : {}) }; this.publish({})
    if (previous) void this.finishSession(previous, false)
    if (account) void this.refresh(this.generation)
  }
  private valid(generation: number) { return generation === this.generation && this.account !== undefined }
  private async refresh(generation: number) {
    const account = this.account
    if (!account) return
    try {
      const pending = await this.deps.journal.list(account.key)
      const totalCount = typeof this.deps.journal.countAll === 'function'
        ? await this.deps.journal.countAll()
        : pending.length
      if (this.valid(generation)) {
        this.storageReady = true
        this.publish({ pending, journalLoading: false, journalError: false, originHasPending: totalCount > 0 })
      }
    } catch { if (this.valid(generation)) this.publish({ journalLoading: false, journalError: true, error: '无法使用本地录音存储，请允许浏览器保存网站数据后重试' }) }
  }
  async start(): Promise<void> {
    const account = this.account
    if (!account || this.state.phase !== 'idle' || this.isRefreshLocked()) return
    const generation = this.generation; const signal = this.scope.signal
    this.publish({ phase: 'starting', recordingId: undefined, error: '', message: '正在准备麦克风…', elapsedMillis: 0, levels: [] })
    let session: CaptureSession | undefined
    try {
      if (!this.storageReady) {
        await this.refresh(generation)
        if (!this.storageReady) throw new Error('本地保存不可用，未开始录音')
      }
      if (this.isRefreshLocked()) {
        if (this.valid(generation)) this.publish({ phase: 'idle', recordingId: undefined, message: '', error: '' })
        return
      }
      const release = await this.deps.lock()
      if (!this.valid(generation) || this.isRefreshLocked()) {
        release()
        if (this.valid(generation)) this.publish({ phase: 'idle', recordingId: undefined, message: '', error: '' })
        return
      }
      session = { generation, account, release, queue: Promise.resolve(), tail: [], writeError: '', queued: 0, bytes: 0 }
      this.session = session
      if (!this.valid(generation) || signal.aborted) return
      const member = await this.deps.membership(account.userId, signal)
      if (!this.valid(generation) || signal.aborted || this.isRefreshLocked()) {
        if (this.valid(generation) && this.isRefreshLocked()) {
          this.publish({ phase: 'idle', recordingId: undefined, message: '', error: '' })
        }
        return
      }
      if (member.userId !== account.userId) throw new Error('账号已变化，请重新开始录音')
      const maxMillis = directRecordingLimit(member, this.deps.now())
      this.publish({ maxMillis })
      const device = await this.deps.device?.().catch(() => recordingDeviceSnapshot()) ?? recordingDeviceSnapshot()
      if (!this.valid(generation) || signal.aborted || this.isRefreshLocked()) {
        if (this.valid(generation) && this.isRefreshLocked()) {
          this.publish({ phase: 'idle', recordingId: undefined, message: '', error: '' })
        }
        return
      }
      const current = session
      current.capture = await this.deps.capture({
        signal, maxMillis,
        onReady: async sampleRate => {
          if (!this.valid(generation)) throw new Error('账号已切换，未开始录音')
          if (this.isRefreshLocked()) throw new Error('正在刷新运行环境，未开始录音')
          const startedAt = this.deps.now(); const id = this.deps.id()
          const stamp = new Date(startedAt).toLocaleString('sv-SE').replace(/[^0-9]/g, '')
          const record: LocalMicrophoneRecording = { timeZone: getArkmeEffectiveTimeZone(), recordingDevice: { ...device }, id, accountKey: account.key, userId: account.userId, startedAt, sampleRate, bytes: 0, chunks: 0, finished: false, fileName: `即我录音-${stamp}-${id.slice(0, 8)}.wav` }
          await this.deps.journal.create(record); current.record = record
          if (!this.valid(generation)) throw new Error('账号已切换，未开始录音')
          if (this.isRefreshLocked()) throw new Error('正在刷新运行环境，未开始录音')
          this.publish({ startedAt, recordingId: id })
        },
        onChunk: (pcm, level) => this.chunk(current, pcm, level),
        onInterrupted: reason => { void this.finishSession(current, false, reason) },
      })
      if (!this.valid(generation) || current.stopping) { await current.capture.stop(); return }
      if (this.isRefreshLocked()) {
        const startedCapture = current.capture
        delete current.capture
        await startedCapture.stop().catch(() => undefined)
        throw new Error('正在刷新运行环境，未开始录音')
      }
      this.publish({ phase: 'recording', message: '正在录音' })
    } catch (error) {
      if (session?.record && !session.bytes) await this.deps.journal.remove(session.record.id).catch(() => undefined)
      if (this.valid(generation)) this.publish({ phase: 'idle', recordingId: undefined, message: '', error: errorText(error) })
    } finally {
      if (session && (!session.capture || !this.valid(generation))) {
        session.release(); if (this.session === session) this.session = undefined
        if (this.valid(generation)) await this.refresh(generation)
      }
    }
  }
  private chunk(session: CaptureSession, pcm: ArrayBuffer, level: number) {
    const record = session.record
    if (!record || !pcm.byteLength) return
    session.bytes += pcm.byteLength; session.queued++
    const elapsedMillis = session.bytes / (record.sampleRate * 2) * 1000
    if (this.deps.presence) {
      if (!session.presenceStarted) {
        const task = this.deps.presence(session.account.key, { operation: 'start', recordingId: record.id, startedAt: record.startedAt, elapsedMillis })
          .then(() => { session.presenceConfirmed = true }, () => { if (session.presenceStarted === task) session.presenceStarted = undefined })
        session.presenceStarted = task
      }
      else if (this.deps.now() - (session.presenceLastAt ?? 0) >= 900) {
        session.presenceLastAt = this.deps.now()
        void session.presenceStarted.then(() => session.presenceConfirmed
          ? this.deps.presence?.(session.account.key, { operation: 'update', recordingId: record.id, startedAt: record.startedAt, elapsedMillis })
          : undefined).catch(() => undefined)
      }
    }
    if (this.valid(session.generation)) this.publish({ elapsedMillis: session.bytes / (record.sampleRate * 2) * 1000, levels: [...this.state.levels.slice(-23), level] })
    session.queue = session.queue.then(async () => {
      if (session.writeError) { session.tail.push(pcm); return }
      try { await this.deps.journal.append(record.id, pcm) }
      catch {
        session.tail.push(pcm); session.writeError = '本地保存失败，录音已停止。请先下载备份，勿关闭页面'
        void this.finishSession(session, false, session.writeError)
      }
    }).finally(() => { session.queued-- })
    if (session.queued > 8) void this.finishSession(session, false, '本地保存速度不足，已停止录音以保护已录内容')
  }
  async stop(): Promise<void> {
    if (this.session) await this.finishSession(this.session, true)
  }
  private async finishSession(session: CaptureSession, upload: boolean, reason = ''): Promise<void> {
    if (session.stopping) return await session.stopping
    session.stopping = (async () => {
      const current = () => this.valid(session.generation)
      if (current()) this.publish({ phase: 'saving', message: '正在保存录音…', error: reason })
      try {
        let captureStopError: unknown
        try { await session.capture?.stop() } catch (error) { captureStopError = error }
        if (current() && session.record) {
          this.publish({ stoppedRecordingIds: [...(this.state.stoppedRecordingIds ?? []), session.record.id] })
        }
        if (session.record && session.bytes > 0 && this.deps.presence) {
          const record = session.record
          const elapsedMillis = session.bytes / (record.sampleRate * 2) * 1000
          const presence = this.deps.presence
          void (async () => {
            await session.presenceStarted
            if (!session.presenceConfirmed) {
              await presence(session.account.key, { operation: 'start', recordingId: record.id, startedAt: record.startedAt, elapsedMillis }).catch(() => undefined)
            }
            await presence(session.account.key, { operation: 'stop', recordingId: record.id, startedAt: record.startedAt, elapsedMillis,
              reason: captureStopError ? 'capture_error' : reason ? 'capture_interrupted' : 'capture_stopped' })
          })().catch(() => undefined)
        }
        if (captureStopError) throw captureStopError
        await session.queue
        if (session.record && session.bytes === 0) {
          await this.deps.journal.remove(session.record.id)
          reason = reason || '录音过短，尚未录到音频，请重新开始'
        } else if (session.record) {
          if (session.tail.length) { this.emergency.set(session.record.id, session.tail); this.publish({ volatile: true }) }
          // Keep an unfinished journal retryable after a disk-write failure.
          if (!session.tail.length) await this.deps.journal.finish(session.record.id)
        }
      } catch (error) { reason = tr("录音已停止，保存未完成：{v0}", { v0: errorText(error) }) }
      finally {
        session.release(); if (this.session === session) this.session = undefined
      }
      if (!current()) return
      this.publish({ phase: 'idle', recordingId: undefined, message: '录音已保存在本机', error: session.writeError || reason })
      await this.refresh(session.generation)
      if (upload && session.record && !session.writeError && !reason) await this.upload(session.record.id)
    })()
    return await session.stopping
  }
  async upload(id: string): Promise<void> {
    const account = this.account; const generation = this.generation
    const record = this.state.pending.find(item => item.id === id)
    if (!account || !record || this.state.phase !== 'idle') return
    const signal = this.scope.signal
    this.publish({ phase: 'uploading', progress: 0, message: '正在提交录音…', error: '' })
    let release: (() => void) | undefined
    try {
      release = await this.deps.lock()
      if (!this.valid(generation)) return
      const file = await this.deps.journal.file(id, this.emergency.get(id))
      if (!this.valid(generation)) return
      // Sending the captured user id (never 0) lets the host reject account changes.
      await this.deps.upload(account.importPath, file, record.startedAt, account.userId, {
        timeZone: record.timeZone ?? 'UTC',
        signal, recordingKind: 1, ...(record.recordingDevice ? { recordingDevice: record.recordingDevice } : {}), ...(record.strategy === undefined ? {} : { strategy: record.strategy }),
        onProgress: progress => { if (this.valid(generation)) this.publish({ progress: progress.totalBytes ? progress.uploadedBytes / progress.totalBytes : 0 }) },
      })
      // Host accepted and durably owns the file/upload job; safe to clear this browser's copy.
      await this.deps.journal.remove(id); this.emergency.delete(id)
      if (this.valid(generation)) this.publish({ submitted: [...(this.state.submitted ?? []).filter(item => item.id !== id), record], volatile: this.emergency.size > 0, message: '录音已提交，可在录音导入任务中查看转写进度', acceptedRevision: this.state.acceptedRevision + 1 })
    } catch (error) {
      if (this.valid(generation)) this.publish({ error: tr("{v0}；录音仍保留在本机，可重试或下载", { v0: errorText(error) }), message: '' })
    } finally {
      release?.()
      if (this.valid(generation)) { this.publish({ phase: 'idle' }); await this.refresh(generation) }
    }
  }
  async download(id: string): Promise<File | undefined> {
    if (this.state.phase !== 'idle' || !this.state.pending.some(item => item.id === id)) return
    const generation = this.generation
    let release: (() => void) | undefined
    try {
      release = await this.deps.lock()
      const file = await this.deps.journal.file(id, this.emergency.get(id))
      return this.valid(generation) ? file : undefined
    } catch (error) { if (this.valid(generation)) this.publish({ error: errorText(error) }); return }
    finally { release?.() }
  }
}

export const directRecordingStore = new DirectRecordingStore({
  device: async () => {
    // A remote browser must never label its recording with the upload server's name.
    if (typeof location === 'undefined' || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return recordingDeviceSnapshot()
    return callArkme<RecordingDevice>('recordings.device.get', {}, AbortSignal.timeout(1_500))
  },
  journal: new IndexedMicrophoneJournal(), capture: captureMicrophone,
  membership: (userId, signal) => callArkme<ArkmeMembership>('membership.current', { expectedUserId: userId }, signal),
  upload: (...args) => uploadArkmeRecording(...args), lock: lockDirectRecording, now: () => Date.now(), id: () => crypto.randomUUID(),
  isRefreshFrozen: isDesktopRuntimeRefreshFrozen,
  presence: (accountKey, fact) => callArkme('recordings.presence.capture', { accountKey, ...fact }),
})
