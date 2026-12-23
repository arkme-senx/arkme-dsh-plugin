import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordReeditSubmissionView } from '../src/record-reedit-contract.js'
import type { ArkmeTimelineItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))

import { projectRecordReedit, useRecordReeditSubmissions } from '../src/client/record-reedit-submissions.js'
import { recordReeditBackground, RecordReeditAcceptanceUnknown } from '../src/client/record-reedit-background.js'

const original: ArkmeTimelineItem = {
  itemUid: 'record-a', title: '', textContent: '原正文', status: 1, version: 3, sendAtMillis: 1,
}
const committed: ArkmeRecordReeditSubmissionView = {
  submissionId: 'submission-a', itemUid: original.itemUid, state: 'committed', baseVersion: 3,
  title: '', textContent: '保存后的正文', attachments: [],
  result: { status: 'committed', itemUid: original.itemUid, version: 4, revisionUid: 'revision-a', projectionState: 'pending' },
}

describe('record re-edit submission hook owns canonical handoff', () => {
  let renderer: ReactTestRenderer | undefined
  let state: ReturnType<typeof useRecordReeditSubmissions>
  let receipts: ArkmeRecordReeditSubmissionView[]
  const refreshCurrentWindow = vi.fn<() => Promise<void>>()
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
  type Props = {
    sourceKey?: string
    sourceRef?: string
    accountKey?: string
    active?: boolean
    items: readonly ArkmeTimelineItem[]
    refresh?: () => Promise<void>
  }
  function Probe({ sourceRef = 'source-a', sourceKey = sourceRef, accountKey = 'account-a', active = true, items, refresh = refreshCurrentWindow }: Props) {
    state = useRecordReeditSubmissions(sourceRef, accountKey, active, items, refresh, sourceKey)
    return null
  }
  const mount = async (props: Props) => {
    await act(async () => { renderer = create(<Probe {...props} />); await flush() })
  }
  const update = async (props: Props) => {
    await act(async () => { renderer!.update(<Probe {...props} />); await flush() })
  }
  const acknowledgeCalls = () => mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.acknowledge')
  const readCalls = () => mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.submissions')

  beforeEach(() => {
    vi.useFakeTimers()
    receipts = [committed]
    refreshCurrentWindow.mockReset().mockResolvedValue(undefined)
    mocks.callArkme.mockReset().mockImplementation(async operation =>
      operation === 'source.record-reedit.submissions' ? [...receipts] : {})
  })
  afterEach(() => {
    act(() => renderer?.unmount())
    recordReeditBackground.clear()
    vi.useRealTimers()
  })

  it.each(['accepted', 'uncertain'] as const)('preserves the clicked preview boundary across %s receipt handoff and polling', async phase => {
    receipts = []
    const visible = { ...original, recordVersion: 4 }
    const pending = { ...committed, state: 'pending', result: undefined } as ArkmeRecordReeditSubmissionView
    await mount({ items: [visible] })
    await act(async () => {
      if (phase === 'accepted') state.accepted({ ...pending, projectionBaseVersion: 4 })
      else recordReeditBackground.start({ accountKey: 'account-a', sourceKey: 'source-a',
        view: { ...pending, submissionId: 'local', projectionBaseVersion: 4 },
        run: async () => { throw new RecordReeditAcceptanceUnknown('连接中断') }, failed: vi.fn() })
      await flush()
    })
    expect(projectRecordReedit(visible, state.jobs).textContent).toBe(pending.textContent)
    receipts = [pending]
    await act(async () => { if (phase === 'uncertain') await state.refresh(true); else await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs[0]).toMatchObject({ baseVersion: 3, projectionBaseVersion: 4 })
    expect(projectRecordReedit(visible, state.jobs).textContent).toBe(pending.textContent)
    expect(refreshCurrentWindow).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs[0]?.projectionBaseVersion).toBe(4)
    const newer = { ...visible, recordVersion: 5 }
    expect(projectRecordReedit(newer, state.jobs)).toBe(newer)
  })

  it('retains one poll and no window reads with a large restored receipt set', async () => {
    const history = Array.from({ length: 5000 }, (_, index) => ({ ...committed,
      submissionId: `past-${index}`, itemUid: `other-${index}`, result: { ...committed.result!, itemUid: `other-${index}` } }))
    receipts = history
    const visible = { ...original, recordVersion: 4 }
    await mount({ items: [visible] })
    const pending = { ...committed, state: 'pending', result: undefined } as ArkmeRecordReeditSubmissionView
    await act(async () => { state.accepted({ ...pending, projectionBaseVersion: 4 }); await flush() })
    receipts = [...history, pending]
    const started = process.hrtime.bigint()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    const millis = Number(process.hrtime.bigint() - started) / 1e6
    expect(readCalls()).toHaveLength(2)
    expect(refreshCurrentWindow).not.toHaveBeenCalled()
    expect(projectRecordReedit(visible, state.jobs).textContent).toBe(pending.textContent)
    console.log('reedit-receipt-profile', JSON.stringify({ receipts: receipts.length, millis, reads: readCalls().length, timelineReads: refreshCurrentWindow.mock.calls.length }))
  })

  it.each(['empty', 'failed', 'outside-window'] as const)('stops polling after discovering %s receipts', async kind => {
    receipts = kind === 'empty' ? [] : kind === 'outside-window' ? [committed]
      : [{ ...committed, state: kind, result: undefined } as ArkmeRecordReeditSubmissionView]
    await mount({ items: kind === 'outside-window' ? [] : [original] })
    expect(readCalls()).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(readCalls()).toHaveLength(1)
    expect(state.jobs).toEqual(receipts)
  })

  it('restarts polling for a newly accepted edit and stops after canonical acknowledgement', async () => {
    receipts = []
    await mount({ items: [original] })
    const pending = { ...committed, state: 'pending', result: undefined } as ArkmeRecordReeditSubmissionView
    receipts = [pending]
    await act(async () => { state.accepted(pending); await flush() })
    const readsAfterAccept = readCalls().length
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(readCalls().length).toBeGreaterThan(readsAfterAccept)
    expect(state.jobs).toEqual([pending])
    receipts = [committed]
    await update({ items: [{ ...original, recordVersion: 4, mediaUnavailable: false }] })
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'source.record-reedit.acknowledge') receipts = []
      return operation === 'source.record-reedit.submissions' ? [...receipts] : {}
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(acknowledgeCalls()).toHaveLength(1)
    expect(state.jobs).toEqual([])
    const settledReads = readCalls().length
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(readCalls()).toHaveLength(settledReads)
  })
  it('retains local preparation across empty receipt reads and conversation switches', async () => {
    receipts = []
    const accountKey = 'background-account', sourceKey = 'background-source'
    await mount({ accountKey, sourceKey, items: [original] })
    let resolve!: (view: ArkmeRecordReeditSubmissionView) => void
    const pending = { ...committed, submissionId: 'local-preparation', state: 'pending', result: undefined } as ArkmeRecordReeditSubmissionView
    await act(async () => {
      recordReeditBackground.start({ accountKey, sourceKey, view: pending,
        run: () => new Promise(finish => { resolve = finish }), failed: vi.fn() })
      await flush()
    })
    expect(state.jobs).toEqual([pending])
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs).toEqual([pending])
    await update({ accountKey, sourceKey: 'another-source', items: [original] })
    expect(state.jobs).toEqual([])
    const accepted = { ...pending, submissionId: 'host-preparation' }
    await act(async () => { resolve(accepted); await flush() })
    await update({ accountKey, sourceKey, items: [original] })
    expect(state.jobs).toEqual([accepted])
    receipts = [accepted]
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs).toEqual([accepted])
    expect(recordReeditBackground.views(accountKey, sourceKey)).toEqual([])
  })

  it('retries failed discovery without treating it as an empty queue', async () => {
    receipts = []
    let failRead = true
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'source.record-reedit.submissions') {
        if (failRead) throw new Error('read unavailable')
        return [...receipts]
      }
      return {}
    })
    await mount({ items: [original] })
    failRead = false
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(readCalls()).toHaveLength(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(readCalls()).toHaveLength(2)
  })

  it('discovers restored work with renewed credentials after idle polling stopped', async () => {
    receipts = []
    await mount({ sourceKey: 'stable-source', items: [original] })
    receipts = [committed]
    await update({ sourceKey: 'stable-source', sourceRef: 'renewed-ref', items: [original] })
    expect(state.jobs).toEqual([committed])
    expect(refreshCurrentWindow).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps following an unknown outcome until an explicit asynchronous reconciliation completes', async () => {
    receipts = [{ ...committed, state: 'uncertain', result: undefined } as ArkmeRecordReeditSubmissionView]
    await mount({ items: [original] })
    await act(async () => { await state.refresh(true) })
    expect(state.jobs[0]?.state).toBe('uncertain')
    receipts = [committed]
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs).toEqual([committed])
    expect(refreshCurrentWindow).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    { name: 'complete committed version', patch: { recordVersion: 4, mediaUnavailable: false } },
    { name: 'newer partial version', patch: { recordVersion: 5, mediaUnavailable: true } },
    { name: 'deleted committed version', patch: { recordVersion: 4, mediaUnavailable: true, status: 0 } },
  ])('acknowledges the $name from canonical items', async ({ patch }) => {
    await mount({ items: [{ ...original, ...patch }] })
    expect(acknowledgeCalls()).toEqual([['source.record-reedit.acknowledge', {
      sourceRef: 'source-a', submissionId: committed.submissionId, version: 4,
    }]])
    expect(refreshCurrentWindow).not.toHaveBeenCalled()
  })

  it('retains a same-version partial candidate and refreshes the current window on the existing receipt cadence', async () => {
    const partial = { ...original, recordVersion: 4, mediaUnavailable: true, contentBlocks: [] }
    await mount({ items: [partial] })
    expect(projectRecordReedit(partial, state.jobs)).toMatchObject({ textContent: committed.textContent, mediaUnavailable: false })
    expect(acknowledgeCalls()).toEqual([])
    expect(refreshCurrentWindow).toHaveBeenCalledExactlyOnceWith()

    const refreshUpdatedWindow = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    await update({ items: [{ ...partial }], refresh: refreshUpdatedWindow })
    expect(refreshUpdatedWindow).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(refreshCurrentWindow).toHaveBeenCalledTimes(1)
    expect(refreshUpdatedWindow).toHaveBeenCalledExactlyOnceWith()
    expect(acknowledgeCalls()).toEqual([])

    await update({ items: [{ ...partial, mediaUnavailable: false }], refresh: refreshUpdatedWindow })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(acknowledgeCalls()).toHaveLength(1)
    expect(refreshUpdatedWindow).toHaveBeenCalledTimes(1)
  })

  it('does not refresh or acknowledge a receipt for a record outside the current window', async () => {
    await mount({ items: [{ ...original, itemUid: 'another-record' }] })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(state.jobs).toEqual([committed])
    expect(acknowledgeCalls()).toEqual([])
    expect(refreshCurrentWindow).not.toHaveBeenCalled()

    await update({ items: [original] })
    expect(refreshCurrentWindow).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(refreshCurrentWindow).toHaveBeenCalledExactlyOnceWith()
  })

  it.each(['source', 'identity', 'account', 'inactive'] as const)('does not hand off old receipts after a %s scope change', async kind => {
    let resolveOldRead!: (value: ArkmeRecordReeditSubmissionView[]) => void
    const oldRead = new Promise<ArkmeRecordReeditSubmissionView[]>(resolve => { resolveOldRead = resolve })
    mocks.callArkme.mockImplementation(async operation => operation === 'source.record-reedit.submissions' ? oldRead : {})
    await mount({ items: [original] })
    const acceptOld = state.accepted
    await act(async () => { acceptOld(committed); await flush() })
    expect(refreshCurrentWindow).toHaveBeenCalledExactlyOnceWith()

    mocks.callArkme.mockImplementation(async operation => operation === 'source.record-reedit.submissions' ? [] : {})
    const refreshNewWindow = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    await update({
      sourceRef: kind === 'source' ? 'source-b' : 'source-a',
      ...(kind === 'identity' ? { sourceKey: 'different-source' } : {}),
      accountKey: kind === 'account' ? 'account-b' : 'account-a',
      active: kind !== 'inactive',
      items: [{ ...original, recordVersion: 4 }], refresh: refreshNewWindow,
    })
    await act(async () => { resolveOldRead([committed]); acceptOld(committed); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs).toEqual([])
    expect(acknowledgeCalls()).toEqual([])
    expect(refreshNewWindow).not.toHaveBeenCalled()
    expect(refreshCurrentWindow).toHaveBeenCalledTimes(1)
  })

  it('retains receipts after a refresh failure and retries through the existing poller', async () => {
    refreshCurrentWindow.mockRejectedValueOnce(new Error('timeline unavailable'))
    await mount({ items: [original] })
    expect(state.jobs).toEqual([committed])
    expect(refreshCurrentWindow).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(refreshCurrentWindow).toHaveBeenCalledTimes(2)
    expect(acknowledgeCalls()).toEqual([])
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.resume')).toHaveLength(1)
  })

  it('retains known receipts during a same-source capability renewal and failed read', async () => {
    await mount({ sourceKey: 'stable-source', items: [original] })
    const acceptBeforeRenewal = state.accepted
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'source.record-reedit.submissions') throw new Error('read unavailable')
      return {}
    })
    await update({ sourceKey: 'stable-source', sourceRef: 'renewed-ref', items: [original] })
    expect(state.jobs).toEqual([committed])
    const next = { ...committed, submissionId: 'new-submit', textContent: '新接受的候选' }
    await act(async () => { acceptBeforeRenewal(next); await flush() })
    expect(state.jobs).toEqual([next])
  })

  it.each([false, true])('rejects the old capability read without rejecting a same-source accepted receipt (returns to original ref: %s)', async returnsToOriginalRef => {
    let resolveOld!: (value: ArkmeRecordReeditSubmissionView[]) => void
    const oldRead = new Promise<ArkmeRecordReeditSubmissionView[]>(resolve => { resolveOld = resolve })
    mocks.callArkme.mockImplementation(async operation => operation === 'source.record-reedit.submissions' ? oldRead : {})
    await mount({ sourceKey: 'stable-source', items: [original] })
    const acceptBeforeRenewal = state.accepted
    mocks.callArkme.mockImplementation(async operation => operation === 'source.record-reedit.submissions' ? [committed] : {})
    await update({ sourceKey: 'stable-source', sourceRef: 'renewed-ref', items: [original] })
    if (returnsToOriginalRef) await update({ sourceKey: 'stable-source', items: [original] })
    await act(async () => { resolveOld([]); await flush() })
    expect(state.jobs).toEqual([committed])
    await act(async () => { acceptBeforeRenewal({ ...committed, textContent: '最新候选' }); await flush() })
    expect(state.jobs[0]?.textContent).toBe('最新候选')
  })

  it('auto-reconciles an uncertain submission with bounded backoff instead of staying wedged forever', async () => {
    receipts = [{ ...committed, state: 'uncertain', result: undefined } as ArkmeRecordReeditSubmissionView]
    await mount({ items: [original] })
    const reconcileCalls = () => mocks.callArkme.mock.calls.filter(([op, payload]) =>
      op === 'source.record-reedit.resume' && (payload as { reconcile?: boolean } | undefined)?.reconcile === true)
    expect(reconcileCalls()).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(3500) })
    expect(reconcileCalls().length).toBeGreaterThanOrEqual(1)
    receipts = [committed]
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(state.jobs).toEqual([committed])
  })

  it('polls quickly at 200ms after accepted() before settling back to 1500ms cadence', async () => {
    receipts = []
    await mount({ items: [original] })
    const pending = { ...committed, state: 'pending', result: undefined } as ArkmeRecordReeditSubmissionView
    receipts = [pending]
    await act(async () => { state.accepted(pending); await flush() })
    const before = readCalls().length
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(readCalls().length).toBe(before + 1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(readCalls().length).toBe(before + 1)
  })

  it('reschedules a 200ms fast poll when a second accepted() arrives while polling is already active', async () => {
    receipts = []
    await mount({ items: [original] })
    const first = { ...committed, submissionId: 'sub-1', state: 'pending', result: undefined, textContent: '第一版' } as ArkmeRecordReeditSubmissionView
    const second = { ...committed, submissionId: 'sub-2', state: 'pending', result: undefined, textContent: '第二版' } as ArkmeRecordReeditSubmissionView
    receipts = [first]
    await act(async () => { state.accepted(first); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    const afterFirstPoll = readCalls().length
    // Polling is now active on 1500ms cadence; accepting a superseding edit must reschedule to 200ms.
    receipts = [second]
    await act(async () => { state.accepted(second); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(readCalls().length).toBe(afterFirstPoll + 1)
    expect(state.jobs[0]?.submissionId).toBe('sub-2')
  })

  it('keeps Edit #2 projected when Edit #1 ACK advances timeline to baseVersion+1', async () => {
    receipts = []
    await mount({ items: [{ ...original, recordVersion: 3 }] })
    const edit2 = { ...committed, submissionId: 'sub-2', state: 'pending', result: undefined, baseVersion: 3, projectionBaseVersion: 4, textContent: '第二版内容' } as ArkmeRecordReeditSubmissionView
    receipts = [edit2]
    await act(async () => { state.accepted(edit2); await flush() })
    // Edit #1 finishes on server and pushes timeline to version 4 with Edit #1 text; Edit #2 must remain projected.
    const afterEdit1 = { ...original, recordVersion: 4, textContent: '第一版内容' }
    await update({ items: [afterEdit1] })
    expect(projectRecordReedit(afterEdit1, state.jobs).textContent).toBe('第二版内容')
  })
})
