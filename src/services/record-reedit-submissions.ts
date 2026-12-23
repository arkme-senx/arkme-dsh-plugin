// PARITY_SPEC: docs/feature-parity/non-blocking-record-reedit.md
import { randomUUID } from 'node:crypto'
import { ArkmeRecordReeditDraftConflict, type ArkmeRecordReeditCommitResult, type ArkmeRecordReeditSubmission, type ArkmeRecordReeditSubmissionCandidate, type ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
import { ArkmePluginError } from './service.js'

export type RecordReeditExecutionOutcome =
  | { kind: 'committed'; result: ArkmeRecordReeditCommitResult }
  | { kind: 'failed' | 'conflict' | 'uncertain'; message: string }

interface SubmissionPorts {
  list(userId: number): Promise<ArkmeRecordReeditSubmission[]>
  put(userId: number, job: ArkmeRecordReeditSubmission, expectedId?: string): Promise<void>
  commit(job: ArkmeRecordReeditSubmission, beforeWrite: (fingerprint: string) => Promise<void>): Promise<RecordReeditExecutionOutcome>
  reconcile(job: ArkmeRecordReeditSubmission): Promise<RecordReeditExecutionOutcome>
  committed?(userId: number, itemUid: string): Promise<void>
  exclusiveWaitTimeoutMs?: number
}

export function recordReeditSubmissionView(job: ArkmeRecordReeditSubmission): ArkmeRecordReeditSubmissionView {
  const { submissionId, state, attachments, voiceFileAssetUid, voiceBlock, result, error } = job
  const { itemUid, baseVersion } = job.context
  const { title, textContent, mentions } = job.draft
  return structuredClone({ submissionId, baseVersion, itemUid, state, title, textContent, attachments,
    ...(mentions === undefined ? {} : { mentions }),
    ...(voiceFileAssetUid ? { voiceFileAssetUid } : {}), ...(voiceBlock ? { voiceBlock } : {}),
    ...(result ? { result } : {}), ...(error ? { error } : {}) })
}

/** Owns only delivery of an existing Record edit, not new-message outbox semantics. */
export class RecordReeditSubmissions {
  private readonly running = new Map<string, Promise<void>>()
  private readonly writingByItem = new Map<string, Promise<void>>()
  private readonly exclusiveWritesByItem = new Map<string, Promise<void>>()
  private readonly knownCompletions = new Map<string, ArkmeRecordReeditSubmission & { state: 'committed' }>()
  private closed = false
  constructor(private readonly ports: SubmissionPorts) {}
  dispose(): void { this.closed = true }

  private itemKey(userId: number, sourceIdentityKey: string, itemUid: string): string {
    return JSON.stringify([userId, sourceIdentityKey, itemUid])
  }

  private async isLatestSubmission(userId: number, sourceIdentityKey: string, itemUid: string, submissionId: string): Promise<boolean> {
    const current = (await this.ports.list(userId)).find(job =>
      job.context.sourceIdentityKey === sourceIdentityKey && job.context.itemUid === itemUid)
    return current?.submissionId === submissionId
  }

  private static editAtMillis(job: Pick<ArkmeRecordReeditSubmissionCandidate, 'draft'>): number {
    return job.draft.capture?.completedAtMillis ?? job.draft.updatedAtMillis
  }

  private static withMonotonicEditAt(
    candidate: ArkmeRecordReeditSubmissionCandidate,
    previous?: ArkmeRecordReeditSubmission,
  ): ArkmeRecordReeditSubmissionCandidate {
    const next = structuredClone(candidate)
    if (!previous) return next
    const floor = RecordReeditSubmissions.editAtMillis(previous)
    const current = RecordReeditSubmissions.editAtMillis(next)
    if (current > floor) return next
    const monotonic = floor + 1
    next.draft.updatedAtMillis = Math.max(next.draft.updatedAtMillis, monotonic)
    if (next.draft.capture) {
      next.draft.capture = {
        ...next.draft.capture,
        completedAtMillis: Math.max(next.draft.capture.completedAtMillis, monotonic),
      }
    }
    return next
  }

  async accept(candidate: ArkmeRecordReeditSubmissionCandidate): Promise<ArkmeRecordReeditSubmissionView> {
    if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件正在重启，请稍后重试', false, 409)
    const userId = candidate.context.expectedUserId
    const itemKey = this.itemKey(userId, candidate.context.sourceIdentityKey, candidate.context.itemUid)
    // Wait with a bounded timeout for any active MCP Tool exclusive write on this item
    // so UI edits never overwrite an in-flight Tool commit and never hang forever.
    const waitTimeoutMs = this.ports.exclusiveWaitTimeoutMs ?? 15_000
    const deadline = Date.now() + waitTimeoutMs
    while (true) {
      const exclusive = this.exclusiveWritesByItem.get(itemKey)
      if (!exclusive) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new ArkmePluginError('record-reedit-in-progress', '其他写入操作响应超时，请稍后重试', true, 409)
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const outcome = await Promise.race([
        exclusive.then(() => 'done' as const, () => 'done' as const),
        new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), remaining) }),
      ]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
      if (outcome === 'timeout') {
        throw new ArkmePluginError('record-reedit-in-progress', '其他写入操作响应超时，请稍后重试', true, 409)
      }
      if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件正在重启，请稍后重试', false, 409)
    }
    const previous = (await this.ports.list(userId)).find(job => job.context.sourceIdentityKey === candidate.context.sourceIdentityKey && job.context.itemUid === candidate.context.itemUid)
    if (previous && ['pending', 'committing', 'uncertain'].includes(previous.state)
      && previous.draft.draftRevision === candidate.draft.draftRevision) {
      return recordReeditSubmissionView(previous)
    }
    const normalized = RecordReeditSubmissions.withMonotonicEditAt(candidate, previous)
    const revisionUid = normalized.revisionUid ?? randomUUID()
    const job: ArkmeRecordReeditSubmission = { ...normalized, revisionUid, submissionId: revisionUid, state: 'pending' }
    await this.ports.put(userId, job, previous?.submissionId)
    if (previous) this.knownCompletions.delete(previous.submissionId)
    const receipt = recordReeditSubmissionView(job)
    this.start(job, false)
    return receipt
  }

  async list(userId: number, sourceIdentityKey: string): Promise<ArkmeRecordReeditSubmissionView[]> {
    return (await this.ports.list(userId)).filter(job => job.context.sourceIdentityKey === sourceIdentityKey)
      .map(job => recordReeditSubmissionView(this.knownCompletions.get(job.submissionId) ?? job))
  }

  async settleKnownCompletions(userId: number, sourceIdentityKey: string, itemUid?: string): Promise<void> {
    for (const job of this.knownCompletions.values()) {
      if (job.context.expectedUserId !== userId || job.context.sourceIdentityKey !== sourceIdentityKey
        || (itemUid !== undefined && job.context.itemUid !== itemUid)) continue
      try { await this.persistKnownCompletion(job) }
      catch (error) { if (itemUid !== undefined) throw error }
    }
  }

  /** Tool waits for the remote result, but shares UI delivery's write-ahead evidence. */
  async writeConfirmed(candidate: ArkmeRecordReeditSubmissionCandidate, fingerprint: string,
    write: () => Promise<RecordReeditExecutionOutcome>): Promise<RecordReeditExecutionOutcome> {
    if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件正在重启，请稍后重试', false, 409)
    const userId = candidate.context.expectedUserId
    const itemKey = this.itemKey(userId, candidate.context.sourceIdentityKey, candidate.context.itemUid)
    if (this.exclusiveWritesByItem.has(itemKey) || this.writingByItem.has(itemKey)) {
      throw new ArkmePluginError('record-reedit-in-progress', '这条快记仍在保存或核对，请稍后再编辑', false, 409)
    }
    // Claim the exclusive write lock synchronously before the first await so a concurrent
    // UI accept() cannot interleave between list() and put().
    let releaseLock!: () => void
    const lockPromise = new Promise<void>(resolve => { releaseLock = resolve })
    this.exclusiveWritesByItem.set(itemKey, lockPromise)
    this.writingByItem.set(itemKey, lockPromise)
    let jobId: string | undefined
    try {
      const previous = (await this.ports.list(userId)).find(job => job.context.sourceIdentityKey === candidate.context.sourceIdentityKey && job.context.itemUid === candidate.context.itemUid)
      if (previous && ['pending', 'committing', 'uncertain'].includes(previous.state)) {
        throw new ArkmePluginError('record-reedit-in-progress', '这条快记仍在保存或核对，请稍后再编辑', false, 409)
      }
      const revisionUid = candidate.revisionUid ?? randomUUID()
      const job: ArkmeRecordReeditSubmission = { ...structuredClone(candidate), revisionUid, submissionId: revisionUid, state: 'committing', expectedCommittedFingerprint: fingerprint }
      jobId = job.submissionId
      const work = (async () => {
        try {
          await this.ports.put(userId, job, previous?.submissionId)
        } catch (error) {
          if (error instanceof ArkmeRecordReeditDraftConflict) {
            throw new ArkmePluginError('record-reedit-in-progress', '这条快记仍在保存或核对，请稍后再编辑', false, 409)
          }
          throw error
        }
        if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件已停止，提交等待核对', false, 409)
        const outcome = await write()
        await this.finish(job, outcome)
        return outcome
      })()
      this.running.set(job.submissionId, work.then(() => undefined, () => undefined))
      return await work
    } finally {
      if (jobId !== undefined) this.running.delete(jobId)
      if (this.exclusiveWritesByItem.get(itemKey) === lockPromise) this.exclusiveWritesByItem.delete(itemKey)
      if (this.writingByItem.get(itemKey) === lockPromise) this.writingByItem.delete(itemKey)
      releaseLock()
    }
  }

  async resume(userId: number, sourceIdentityKey: string, reconcile = false, sourceRef?: string): Promise<void> {
    await this.settleKnownCompletions(userId, sourceIdentityKey)
    const jobs = (await this.ports.list(userId)).filter(job => job.context.sourceIdentityKey === sourceIdentityKey)
    for (const job of jobs) {
      if (this.running.has(job.submissionId) || this.knownCompletions.has(job.submissionId)) continue
      if (sourceRef) job.context.sourceRef = sourceRef
      if (job.state === 'pending') this.start(job, false)
      else if (job.state === 'committing' || (job.state === 'uncertain' && reconcile)) this.start(job, true)
    }
  }

  private start(job: ArkmeRecordReeditSubmission, reconcile: boolean): void {
    if (this.closed || this.running.has(job.submissionId)) return
    const itemKey = this.itemKey(job.context.expectedUserId, job.context.sourceIdentityKey, job.context.itemUid)
    // Serialize HTTP writes per item without letting a stalled upload block a
    // superseding edit; skip intermediate edits superseded before writing.
    const work = Promise.resolve().then(async () => {
      while (true) {
        if (this.closed) return
        // On transient storage read failure, fall through to run() where save()'s atomic
        // expectedId CAS still guards against writing a superseded submission.
        if (!(await this.isLatestSubmission(job.context.expectedUserId, job.context.sourceIdentityKey, job.context.itemUid, job.submissionId).catch(() => true))) {
          return
        }
        const activeWrite = this.writingByItem.get(itemKey)
        if (!activeWrite) break
        await activeWrite.catch(() => undefined)
      }
      await this.run(structuredClone(job), reconcile)
    }).catch(() => undefined).finally(() => {
      this.running.delete(job.submissionId)
    })
    this.running.set(job.submissionId, work)
  }

  private async run(initial: ArkmeRecordReeditSubmission, reconcile: boolean): Promise<void> {
    let job = initial
    const itemKey = this.itemKey(initial.context.expectedUserId, initial.context.sourceIdentityKey, initial.context.itemUid)
    const { context, draft, attachments, voiceFileAssetUid, voiceBlock, submissionId, revisionUid, editorSnapshot } = initial
    const candidate = { context, draft, attachments, submissionId, ...(revisionUid ? { revisionUid } : {}), ...(editorSnapshot ? { editorSnapshot } : {}), ...(voiceFileAssetUid ? { voiceFileAssetUid } : {}), ...(voiceBlock ? { voiceBlock } : {}) }
    const save = () => this.ports.put(job.context.expectedUserId, job, job.submissionId)
    let supersededBeforeWrite = false
    let releaseWrite: (() => void) | undefined
    let writePromise: Promise<void> | undefined
    try {
      const outcome = reconcile
          ? await this.ports.reconcile(job)
          : await this.ports.commit(job, async fingerprint => {
            if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件已停止，提交等待恢复', false, 409)
            while (true) {
              const activeWrite = this.writingByItem.get(itemKey)
              if (!activeWrite || activeWrite === writePromise) break
              await activeWrite.catch(() => undefined)
              if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件已停止，提交等待恢复', false, 409)
            }
            job = { ...candidate, state: 'committing', expectedCommittedFingerprint: fingerprint }
            try {
              await save()
            } catch (error) {
              if (error instanceof ArkmeRecordReeditDraftConflict) {
                supersededBeforeWrite = true
              }
              throw error
            }
            if (!writePromise) {
              writePromise = new Promise<void>(resolve => { releaseWrite = resolve })
              this.writingByItem.set(itemKey, writePromise)
            }
            if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件已停止，提交等待核对', false, 409)
          })
      if (supersededBeforeWrite) return
      await this.finish(job, outcome)
    } finally {
      if (writePromise && this.writingByItem.get(itemKey) === writePromise) {
        this.writingByItem.delete(itemKey)
      }
      releaseWrite?.()
    }
  }

  private async finish(initial: ArkmeRecordReeditSubmission, outcome: RecordReeditExecutionOutcome): Promise<void> {
    const { context, draft, attachments, voiceFileAssetUid, voiceBlock, submissionId, revisionUid, editorSnapshot } = initial
    const candidate = { context, draft, attachments, submissionId, ...(revisionUid ? { revisionUid } : {}), ...(editorSnapshot ? { editorSnapshot } : {}), ...(voiceFileAssetUid ? { voiceFileAssetUid } : {}), ...(voiceBlock ? { voiceBlock } : {}) }
    const checkpoint = initial.expectedCommittedFingerprint
    let job: ArkmeRecordReeditSubmission
    if (outcome.kind === 'committed') {
      job = { ...candidate, state: 'committed', result: outcome.result, ...(checkpoint ? { expectedCommittedFingerprint: checkpoint } : {}) }
    } else if (outcome.kind === 'uncertain') {
      if (!checkpoint) throw new Error('Unknown Record edit outcome requires a persisted write checkpoint')
      job = { ...candidate, state: 'uncertain', expectedCommittedFingerprint: checkpoint, error: outcome.message }
    } else {
      job = { ...candidate, state: 'failed', error: outcome.message, ...(checkpoint ? { expectedCommittedFingerprint: checkpoint } : {}) }
    }
    if (this.closed) return
    if (!(await this.isLatestSubmission(job.context.expectedUserId, job.context.sourceIdentityKey, job.context.itemUid, job.submissionId).catch(() => true))) {
      // A newer superseding edit already owns this record's submission slot; never overwrite it.
      return
    }
    if (job.state === 'committed') {
      this.knownCompletions.set(job.submissionId, job)
      await this.persistKnownCompletion(job).catch(() => undefined)
      return
    }
    try {
      await this.ports.put(job.context.expectedUserId, job, job.submissionId)
    } catch (error) {
      if (error instanceof ArkmeRecordReeditDraftConflict) return
      throw error
    }
  }

  private async persistKnownCompletion(job: ArkmeRecordReeditSubmission & { state: 'committed' }): Promise<void> {
    try {
      await this.ports.put(job.context.expectedUserId, job, job.submissionId)
    } catch (error) {
      if (error instanceof ArkmeRecordReeditDraftConflict) {
        if (this.knownCompletions.get(job.submissionId) === job) this.knownCompletions.delete(job.submissionId)
        return
      }
      throw error
    }
    if (this.closed || this.knownCompletions.get(job.submissionId) !== job) return
    this.knownCompletions.delete(job.submissionId)
    await this.ports.committed?.(job.context.expectedUserId, job.context.itemUid).catch(() => undefined)
  }
}
