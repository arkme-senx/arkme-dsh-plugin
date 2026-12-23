import { describe, expect, it, vi } from 'vitest'
import { RecordReeditSubmissions, recordReeditSubmissionView, type RecordReeditExecutionOutcome } from '../../src/services/record-reedit-submissions.js'
import type { ArkmeRecordReeditSubmission, ArkmeRecordReeditSubmissionCandidate } from '../../src/record-reedit-contract.js'

const candidate = (): ArkmeRecordReeditSubmissionCandidate => ({
  context: { expectedUserId: 42, sourceIdentityKey: 'identity', sourceRef: 'old-ref', itemUid: 'r1', baseVersion: 7, draftRevision: 1,
    sourceKind: 'send_to_self', sourceDisplayName: '自己', baseContentFingerprint: 'b'.repeat(64),
    oldTitle: '', oldTextPreview: '原文', newTitle: '标题', newTextPreview: '候选', sendAtMillis: 1, preservesAttachments: true },
  draft: { schemaVersion: 1, sourceIdentityKey: 'identity', lastSourceRef: 'old-ref', itemUid: 'r1', title: '标题', textContent: '候选', draftRevision: 1, baseVersion: 7,
    baseContentFingerprint: 'b'.repeat(64), editDurationMillis: 0, updatedAtMillis: 1 },
  attachments: [],
})

function fixture() {
  const jobs: ArkmeRecordReeditSubmission[] = [{ ...candidate(), submissionId: 's1', state: 'pending' }]
  const commit = vi.fn(async (_job: ArkmeRecordReeditSubmission, checkpoint: (fingerprint: string) => Promise<void>): Promise<RecordReeditExecutionOutcome> => {
    await checkpoint('a'.repeat(64))
    return { kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 8, revisionUid: 'revision', projectionState: 'pending' } }
  })
  const reconcile = vi.fn(async (): Promise<RecordReeditExecutionOutcome> => ({ kind: 'uncertain', message: '尚未确定' }))
  const put = vi.fn(async (_user: number, job: ArkmeRecordReeditSubmission) => { jobs[0] = structuredClone(job) })
  const committed = vi.fn(async () => {})
  const owner = new RecordReeditSubmissions({
    list: async () => structuredClone(jobs),
    put, commit, reconcile, committed,
  })
  return { jobs, commit, reconcile, owner, put, committed }
}

describe('record re-edit delivery boundary', () => {
  it('does not notify from a disposed instance after completion persistence returns', async () => {
    const f = fixture()
    const put = f.put.getMockImplementation()!
    f.put.mockImplementation(async (...args) => {
      await put(...args)
      if (args[1].state === 'committed') f.owner.dispose()
    })
    await f.owner.resume(42, 'identity')
    await vi.waitFor(() => expect(f.jobs[0]?.state).toBe('committed'))
    expect(f.committed).not.toHaveBeenCalled()
  })
  it('keeps known results readable without replaying or reconciling during a local completion outage', async () => {
    const f = fixture()
    const put = f.put.getMockImplementation()!
    f.put.mockImplementation(async (...args) => {
      if (args[1].state === 'committed') throw new Error('disk unavailable')
      await put(...args)
    })
    await f.owner.resume(42, 'identity')
    await vi.waitFor(async () => expect((await f.owner.list(42, 'identity'))[0]?.state).toBe('committed'))
    const calls = f.put.mock.calls.length
    await f.owner.list(42, 'identity')
    expect(f.put).toHaveBeenCalledTimes(calls)
    await f.owner.resume(42, 'identity', true)
    expect(f.reconcile).not.toHaveBeenCalled()
    expect(f.commit).toHaveBeenCalledOnce()
    f.put.mockImplementation(put)
    await Promise.all([f.owner.resume(42, 'identity', true), f.owner.resume(42, 'identity', true)])
    expect(f.jobs[0]?.state).toBe('committed')
    expect(f.committed).toHaveBeenCalledOnce()
  })
  it('reads receipts without starting a write or reconciliation', async () => {
    const f = fixture()
    expect(await f.owner.list(42, 'identity')).toHaveLength(1)
    expect(f.commit).not.toHaveBeenCalled()
    f.jobs[0] = { ...f.jobs[0], state: 'committing', expectedCommittedFingerprint: 'a'.repeat(64) }
    await f.owner.list(42, 'identity')
    expect(f.reconcile).not.toHaveBeenCalled()
  })

  it('explicitly resumes a pending receipt once with its current source capability', async () => {
    const f = fixture()
    await Promise.all([f.owner.resume(42, 'identity', false, 'new-ref'), f.owner.resume(42, 'identity', false, 'new-ref')])
    await vi.waitFor(() => expect(f.jobs[0].state).toBe('committed'))
    expect(f.commit).toHaveBeenCalledOnce()
    expect(f.commit.mock.calls[0]![0]).toMatchObject({ context: { sourceRef: 'new-ref' } })
  })

  it('takes explicit unknown outcomes from the port without recognizing transport errors', async () => {
    const f = fixture()
    f.jobs[0] = { ...f.jobs[0], state: 'committing', expectedCommittedFingerprint: 'a'.repeat(64) }
    await f.owner.resume(42, 'identity', true, 'new-ref')
    await vi.waitFor(() => expect(f.jobs[0]).toMatchObject({ state: 'uncertain', error: '尚未确定' }))
    expect(f.commit).not.toHaveBeenCalled()
  })

  it('derives display text and version from the immutable command, not legacy view copies', () => {
    const job = { ...candidate(), submissionId: 's1', state: 'pending', title: '旧展示', textContent: '旧展示', baseVersion: 1 }
    expect(recordReeditSubmissionView(job as never)).toMatchObject({ title: '标题', textContent: '候选', baseVersion: 7, itemUid: 'r1' })
  })

  it('supersedes an active committing submission with monotonic edit_at and skips superseded intermediate edits', async () => {
    const jobs: ArkmeRecordReeditSubmission[] = []
    let releaseFirstWrite!: () => void
    const committedTexts: string[] = []
    const editAtTimes: number[] = []
    const commit = vi.fn(async (job: ArkmeRecordReeditSubmission, checkpoint: (fingerprint: string) => Promise<void>): Promise<RecordReeditExecutionOutcome> => {
      await checkpoint(`fp-${job.draft.draftRevision}`)
      if (job.draft.textContent === '第一版') {
        await new Promise<void>(resolve => { releaseFirstWrite = resolve })
      }
      committedTexts.push(job.draft.textContent)
      editAtTimes.push(job.draft.updatedAtMillis)
      return { kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 7 + committedTexts.length, revisionUid: job.revisionUid ?? job.submissionId, projectionState: 'pending' } }
    })
    const owner = new RecordReeditSubmissions({
      list: async () => structuredClone(jobs),
      put: async (_user, job, expectedId) => {
        const current = jobs[0]
        if (current && expectedId !== undefined && current.submissionId !== expectedId) {
          throw new Error('unexpected conflict')
        }
        jobs[0] = structuredClone(job)
      },
      commit,
      reconcile: async () => ({ kind: 'uncertain', message: '尚未确定' }),
    })
    const makeCandidate = (rev: number, text: string): ArkmeRecordReeditSubmissionCandidate => {
      const base = candidate()
      base.context.draftRevision = rev
      base.draft.draftRevision = rev
      base.draft.textContent = text
      base.draft.updatedAtMillis = 1000
      return base
    }
    const r1 = await owner.accept(makeCandidate(1, '第一版'))
    await vi.waitFor(() => expect(releaseFirstWrite).toBeTypeOf('function'))
    const r2 = await owner.accept(makeCandidate(2, '第二版'))
    const r3 = await owner.accept(makeCandidate(3, '第三版'))
    expect(r2.submissionId).not.toBe(r1.submissionId)
    expect(r3.submissionId).not.toBe(r2.submissionId)
    releaseFirstWrite()
    await vi.waitFor(async () => expect((await owner.list(42, 'identity'))[0]).toMatchObject({ submissionId: r3.submissionId, state: 'committed', textContent: '第三版' }))
    expect(committedTexts).toEqual(['第一版', '第三版'])
    expect(editAtTimes[1]!).toBeGreaterThan(editAtTimes[0]!)
  })

  it('allows superseding an uncertain submission without blocking the user', async () => {
    const f = fixture()
    f.jobs[0] = { ...f.jobs[0], state: 'uncertain', expectedCommittedFingerprint: 'a'.repeat(64), error: '网络超时' }
    const next = candidate()
    next.context.draftRevision = 2
    next.draft.draftRevision = 2
    next.draft.textContent = '超时后继续修改'
    const receipt = await f.owner.accept(next)
    expect(receipt.submissionId).not.toBe('s1')
    expect(receipt.textContent).toBe('超时后继续修改')
    await vi.waitFor(() => expect(f.jobs[0]).toMatchObject({ submissionId: receipt.submissionId, state: 'committed' }))
    expect(f.commit).toHaveBeenCalledOnce()
  })

  it('serializes UI accept behind an active MCP writeConfirmed and blocks MCP while UI is writing', async () => {
    const jobs: ArkmeRecordReeditSubmission[] = []
    const events: string[] = []
    let releaseTool!: () => void
    const owner = new RecordReeditSubmissions({
      list: async () => structuredClone(jobs),
      put: async (_user, job) => { jobs[0] = structuredClone(job) },
      commit: async (job, checkpoint) => {
        events.push(`ui-start:${job.draft.textContent}`)
        await checkpoint('fp-ui')
        events.push(`ui-done:${job.draft.textContent}`)
        return { kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 9, revisionUid: job.submissionId, projectionState: 'pending' } }
      },
      reconcile: async () => ({ kind: 'uncertain', message: '尚未确定' }),
    })
    const toolCandidate = candidate()
    toolCandidate.draft.textContent = 'MCP写入'
    const toolPromise = owner.writeConfirmed(toolCandidate, 'fp-tool', async () => {
      events.push('tool-start')
      await new Promise<void>(resolve => { releaseTool = resolve })
      events.push('tool-done')
      return { kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 8, revisionUid: 'rev-tool', projectionState: 'pending' } }
    })
    await vi.waitFor(() => expect(releaseTool).toBeTypeOf('function'))
    const uiCandidate = candidate()
    uiCandidate.context.draftRevision = 2
    uiCandidate.draft.draftRevision = 2
    uiCandidate.draft.textContent = 'UI后继'
    const uiAcceptPromise = owner.accept(uiCandidate)
    await Promise.resolve(); await Promise.resolve()
    // UI must NOT overwrite or start while MCP writeConfirmed is still active.
    expect(events).toEqual(['tool-start'])
    releaseTool()
    await toolPromise
    const uiReceipt = await uiAcceptPromise
    await vi.waitFor(async () => expect((await owner.list(42, 'identity'))[0]).toMatchObject({ submissionId: uiReceipt.submissionId, state: 'committed' }))
    expect(events).toEqual(['tool-start', 'tool-done', 'ui-start:UI后继', 'ui-done:UI后继'])
  })

  it('bounds waiting on a hung MCP exclusive write and delivers pending jobs even if list transiently fails in start()', async () => {
    const jobs: ArkmeRecordReeditSubmission[] = []
    let failNextList = false
    const owner = new RecordReeditSubmissions({
      exclusiveWaitTimeoutMs: 30,
      list: async () => {
        if (failNextList) { failNextList = false; throw new Error('transient list read error') }
        return structuredClone(jobs)
      },
      put: async (_user, job) => { jobs[0] = structuredClone(job) },
      commit: async (job, checkpoint) => {
        await checkpoint('fp-transient')
        return { kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 8, revisionUid: job.submissionId, projectionState: 'pending' } }
      },
      reconcile: async () => ({ kind: 'uncertain', message: '尚未确定' }),
    })
    const first = candidate()
    const receipt = await owner.accept(first)
    failNextList = true
    await vi.waitFor(() => expect(jobs[0]).toMatchObject({ submissionId: receipt.submissionId, state: 'committed' }))

    // Hung MCP writeConfirmed must not hang UI accept() indefinitely.
    let releaseHung!: () => void
    const hung = owner.writeConfirmed(candidate(), 'fp-hung', () => new Promise<RecordReeditExecutionOutcome>(resolve => {
      releaseHung = () => resolve({ kind: 'committed', result: { status: 'committed', itemUid: 'r1', version: 9, revisionUid: 'rev-hung', projectionState: 'pending' } })
    }))
    await vi.waitFor(() => expect(releaseHung).toBeTypeOf('function'))
    const nextUi = candidate()
    nextUi.context.draftRevision = 2
    nextUi.draft.draftRevision = 2
    nextUi.draft.textContent = '超时不死等'
    await expect(owner.accept(nextUi)).rejects.toMatchObject({ code: 'record-reedit-in-progress', retryable: true })
    releaseHung()
    await hung
  })
})
