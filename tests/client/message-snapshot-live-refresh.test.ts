import { describe, expect, it, vi } from 'vitest'
import { ArkmeChatTimelineDeltaStore } from '../../src/client/chat-directory-store.js'
import {
  ArkmeMessageSnapshotRefreshController,
  applyArkmeMessageSnapshotDetail,
  applyArkmeMessageSnapshotError,
  arkmeMessageSnapshotLiveSignal,
  arkmeSnapshotHasUnresolvedBackground,
  beginArkmeMessageSnapshotLoad,
  isNonRetryableSnapshotError,
  type ArkmeMessageSnapshotLiveSignal,
} from '../../src/client/message-snapshot-live-refresh.js'
import type { ArkmeMessageSnapshotDetail, ArkmeTimelineItem } from '../../src/types.js'

const SOURCE_KEY = 'chat:group-1'
const TARGET_ITEM: ArkmeTimelineItem = {
  itemUid: 'rec-target',
  timelineItemKey: 'rel-target',
  senderName: '我',
  isMe: true,
  sendAtMillis: 1_786_000_000_000,
  title: '敏感标题',
  textContent: '带背景音的消息',
  status: 1,
  messageActionRef: 'action-target',
}

function makeDetail(backgroundSound: ArkmeMessageSnapshotDetail['backgroundSound'], extra: Partial<ArkmeMessageSnapshotDetail> = {}): ArkmeMessageSnapshotDetail {
  return {
    itemUid: TARGET_ITEM.itemUid,
    textContent: TARGET_ITEM.textContent,
    backgroundSound,
    ...extra,
  }
}

function sig(
  targetSignal: string,
  broadSignal = 'chat-broad:0||0',
  observedTargetItemSig?: string,
  targetDeleted?: boolean,
): ArkmeMessageSnapshotLiveSignal {
  return {
    targetSignal,
    broadSignal,
    ...(observedTargetItemSig === undefined ? {} : { observedTargetItemSig }),
    ...(targetDeleted === true ? { targetDeleted: true } : {}),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('arkmeMessageSnapshotLiveSignal & ArkmeMessageSnapshotRefreshController', () => {
  it('preserves fullInvalidationRevision across unrelated publish, ignores target departure from rolling chatDelta.items, and tracks P2.2 / timeline-changed precisely', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.activateAccount('prod:42')
    const signalOf = (chatUiRevision = 0, sourceProjectionRevision = 0, sourceIsChat = true) => arkmeMessageSnapshotLiveSignal({
      sourceIsChat,
      item: TARGET_ITEM,
      chatDelta: store.getSnapshotForSource(SOURCE_KEY),
      itemChangeVersion: store.getItemChangeVersion(SOURCE_KEY, TARGET_ITEM.timelineItemKey!),
      chatUiRevision,
      sourceProjectionRevision,
    })

    // Place target in rolling delta window first, then overwrite with unrelated publish + invalidation.
    store.publish([{
      source: { sourceRef: 'src-1', sourceKey: SOURCE_KEY, latestSequence: 10 },
      items: [TARGET_ITEM],
    }])
    const withTargetInWindow = signalOf()
    expect(withTargetInWindow.observedTargetItemSig).toBeDefined()
    expect(withTargetInWindow.targetDeleted).toBeUndefined()

    // Trigger whole-conversation invalidation, then immediately publish unrelated message.
    store.invalidateWindows([SOURCE_KEY])
    const afterInvalidation = signalOf()
    expect(afterInvalidation.broadSignal).not.toBe(withTargetInWindow.broadSignal)

    store.publish([{
      source: { sourceRef: 'src-1', sourceKey: SOURCE_KEY, latestSequence: 11 },
      items: [{ ...TARGET_ITEM, itemUid: 'rec-other-1', timelineItemKey: 'rel-other-1', textContent: '别人说话 1' }],
    }])
    const afterUnrelatedPublish = signalOf()
    // fullInvalidationRevision MUST survive publish without reverting to 0.
    expect(afterUnrelatedPublish.broadSignal).toBe(afterInvalidation.broadSignal)
    expect(afterUnrelatedPublish.targetSignal).toBe(afterInvalidation.targetSignal)
    expect(afterUnrelatedPublish.observedTargetItemSig).toBeUndefined()
    expect(afterUnrelatedPublish.targetDeleted).toBeUndefined()

    // Unrelated timeline-changed and P2.2 sync projection must NOT alter either signal.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: 'rel-other-2',
      changeKind: 'extended',
      changeVersion: 2,
      relationTerminal: false,
      throughSequence: 12,
    })
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{
        itemKey: 'rel-other-3',
        revision: 10,
        version: 2,
        item: { ...TARGET_ITEM, itemUid: 'rec-other-3', timelineItemKey: 'rel-other-3' },
      }],
    }])
    expect(signalOf()).toEqual(afterUnrelatedPublish)

    // P2.2 sync projection targeting our message MUST change targetSignal even when chatDelta.revision does not increment.
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: 'rel-target', revision: 11, version: 2, item: TARGET_ITEM }],
    }])
    const afterSync = signalOf()
    expect(afterSync.targetSignal).not.toBe(afterUnrelatedPublish.targetSignal)

    // timeline-changed(extended) targeting our message MUST change targetSignal.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: 'rel-target',
      changeKind: 'extended',
      changeVersion: 3,
      relationTerminal: false,
      throughSequence: 12,
    })
    const afterExtended = signalOf()
    expect(afterExtended.targetSignal).not.toBe(afterSync.targetSignal)

    // timeline-changed(deleted) resets itemChangeVersion to 0 and marks independent targetDeleted=true via removedItemKeys.
    expect(store.getItemChangeVersion(SOURCE_KEY, 'rel-target')).toBe(3)
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: 'rel-target',
      changeKind: 'deleted',
      changeVersion: 4,
      relationTerminal: true,
      throughSequence: 12,
    })
    expect(store.getItemChangeVersion(SOURCE_KEY, 'rel-target')).toBe(0)
    expect(signalOf().targetDeleted).toBe(true)

    // Non-chat personal record source tracks sourceProjectionRevision via targetSignal (full target budget).
    expect(signalOf(0, 1, false).targetSignal).not.toBe(signalOf(0, 2, false).targetSignal)
  })

  it('does not trigger a refresh or close when target disappears from rolling chatDelta.items due to an unrelated publish', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const fetchDetail = vi.fn().mockResolvedValue(makeDetail('uploading'))
    const onTargetDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:|0', 'chat-broad:0||0', '1:7:action-target'),
      fetchDetail,
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
      onTargetDeleted,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(1)

    // Target leaves rolling chatDelta.items window when another message publishes: 0 extra fetches and NOT deleted.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:|0', 'chat-broad:0||0', undefined),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
      onTargetDeleted,
    })
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(1)
    expect(onTargetDeleted).not.toHaveBeenCalled()
  })

  it('isolates broad account/focus refresh budget from target-message budget so broad churn never starves the real completion event', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController({
      maxBroadRefreshes: 2,
      maxTargetRefreshes: 5,
    })
    const fetchDetail = vi.fn()
      .mockResolvedValueOnce(makeDetail('uploading'))
      .mockResolvedValueOnce(makeDetail('uploading'))
      .mockResolvedValueOnce(makeDetail('uploading'))
      .mockResolvedValueOnce(makeDetail('available'))
    const received: ArkmeMessageSnapshotDetail[] = []

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:v1', 'chat-broad:0||0'),
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()

    // Exhaust broad budget with 5 unrelated account/focus revisions -> only 2 broad refreshes run.
    for (let rev = 1; rev <= 5; rev += 1) {
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-target',
        liveSignal: sig('chat-target:v1', `chat-broad:0||${String(rev)}`),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail: detail => { received.push(detail) },
        onError: vi.fn(),
        onTargetDeleted: vi.fn(),
      })
      await Promise.resolve()
      await Promise.resolve()
    }
    expect(fetchDetail).toHaveBeenCalledTimes(3) // 1 open + 2 capped broad refreshes

    // Real target completion event arrives -> target budget is untouched and MUST refresh immediately.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:v2', 'chat-broad:0||5'),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(4)
    expect(received.at(-1)?.backgroundSound).toBe('available')
  })

  it('grants personal record sources the full target budget beyond 5 unrelated record invalidations', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const fetchDetail = vi.fn()
    for (let index = 0; index < 8; index += 1) {
      fetchDetail.mockResolvedValueOnce(makeDetail('uploading'))
    }
    fetchDetail.mockResolvedValueOnce(makeDetail('available'))
    const received: ArkmeMessageSnapshotDetail[] = []
    const recordSignal = (rev: number) => arkmeMessageSnapshotLiveSignal({
      sourceIsChat: false,
      item: TARGET_ITEM,
      chatDelta: { revision: 0, items: [], removedItemKeys: [], invalidationRevision: 0, windowMutationRevision: 0 },
      itemChangeVersion: 0,
      chatUiRevision: 0,
      sourceProjectionRevision: rev,
    })

    controller.open({
      sourceRef: 'self-src',
      actionRef: 'action-self',
      liveSignal: recordSignal(1),
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()

    for (let rev = 2; rev <= 9; rev += 1) {
      controller.observe({
        active: true,
        sourceRef: 'self-src',
        actionRef: 'action-self',
        liveSignal: recordSignal(rev),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail: detail => { received.push(detail) },
        onError: vi.fn(),
        onTargetDeleted: vi.fn(),
      })
      await Promise.resolve()
      await Promise.resolve()
    }

    expect(fetchDetail).toHaveBeenCalledTimes(9)
    expect(received.at(-1)?.backgroundSound).toBe('available')
  })

  it('continues refreshing partial multi-segment available snapshots until all slots resolve, then stops', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const firstReady = makeDetail('available', {
      backgroundSoundUnresolved: true,
      backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.5] },
    })
    const allReady = makeDetail('available', {
      backgroundSoundPlayback: { mediaRefs: ['seg-a', 'seg-b'], amplitudes: [0.5, 0.8] },
    })
    expect(arkmeSnapshotHasUnresolvedBackground(firstReady)).toBe(true)
    expect(arkmeSnapshotHasUnresolvedBackground(allReady)).toBe(false)

    const fetchDetail = vi.fn()
      .mockResolvedValueOnce(firstReady)
      .mockResolvedValueOnce(allReady)
    const received: ArkmeMessageSnapshotDetail[] = []

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-multi',
      liveSignal: sig('chat-target:v1'),
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()

    // Segment B finishes -> controller MUST refresh despite backgroundSound === 'available'.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-multi',
      liveSignal: sig('chat-target:v2'),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(2)
    expect(received.at(-1)?.backgroundSoundPlayback?.mediaRefs).toEqual(['seg-a', 'seg-b'])

    // Subsequent events stop once all segments converged.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-multi',
      liveSignal: sig('chat-target:v3'),
      hasUnresolvedBackground: false,
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
      onTargetDeleted: vi.fn(),
    })
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(2)
  })

  it('eliminates the open-in-flight race, coalesces burst signals without aborting silent refresh, and aborts on external close', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const openReq = deferred<ArkmeMessageSnapshotDetail>()
    const silent1 = deferred<ArkmeMessageSnapshotDetail>()
    const silent2 = deferred<ArkmeMessageSnapshotDetail>()
    const signals: AbortSignal[] = []
    const fetchDetail = vi.fn((_src: string, _act: string, signal: AbortSignal) => {
      signals.push(signal)
      if (signals.length === 1) return openReq.promise
      if (signals.length === 2) return silent1.promise
      return silent2.promise
    })
    const received: ArkmeMessageSnapshotDetail[] = []
    const onDetail = (detail: ArkmeMessageSnapshotDetail) => { received.push(detail) }
    const onError = vi.fn()
    const onTargetDeleted = vi.fn()

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:s0'),
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })

    // Signal s1 arrives BEFORE open resolves.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:s1'),
      hasUnresolvedBackground: undefined,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    openReq.resolve(makeDetail('uploading'))
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(2)

    // Burst signals s2 & s3 arrive while silent #1 is in flight -> MUST NOT abort silent #1.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:s2'),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:s3'),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    expect(signals[1]!.aborted).toBe(false)
    expect(fetchDetail).toHaveBeenCalledTimes(2)

    silent1.resolve(makeDetail('uploading'))
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(3)

    // External close (e.g., item removed from timeline) aborts silent #2 and ignores late resolution.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: undefined,
      liveSignal: sig('chat-target:s3'),
      hasUnresolvedBackground: undefined,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    expect(signals[2]!.aborted).toBe(true)
    silent2.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    expect(received.map(d => d.backgroundSound)).toEqual(['uploading', 'uploading'])
  })

  it('invokes onError and stops refreshing on non-retryable rejection, while keeping UI idle on retryable transient error until the next push', async () => {
    expect(isNonRetryableSnapshotError({ body: { code: 'record-privacy-locked', retryable: false } })).toBe(true)
    expect(isNonRetryableSnapshotError({ body: { code: 'arkme-code-40001', retryable: true } })).toBe(true)
    expect(isNonRetryableSnapshotError({ body: { code: 'arkme-code-2001', retryable: false } })).toBe(true)
    expect(isNonRetryableSnapshotError({ httpStatus: 403 })).toBe(true)
    expect(isNonRetryableSnapshotError({ body: { code: 'arkme-network-error', retryable: true } })).toBe(false)
    expect(isNonRetryableSnapshotError({ body: { code: 'arkme-code-50001', retryable: true } })).toBe(false)
    expect(isNonRetryableSnapshotError(new Error('network blip'))).toBe(false)

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      const controller = new ArkmeMessageSnapshotRefreshController()
      const playing = makeDetail('available', {
        backgroundSoundUnresolved: true,
        backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.5] },
      })
      const settled = makeDetail('available', {
        backgroundSoundPlayback: { mediaRefs: ['seg-a', 'seg-b'], amplitudes: [0.5, 0.8] },
      })
      const fetchDetail = vi.fn()
        .mockResolvedValueOnce(playing)
        .mockRejectedValueOnce({ body: { code: 'arkme-network-error', retryable: true } })
        .mockResolvedValueOnce(playing)
        .mockRejectedValueOnce({ body: { code: 'arkme-code-40001', message: 'record revision query target is protected', retryable: true } })
      const onDetail = vi.fn()
      const onError = vi.fn()
      const onTargetDeleted = vi.fn()

      controller.open({
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v1'),
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(onDetail).toHaveBeenCalledTimes(1)
      setTimeoutSpy.mockClear()

      // 1. Retryable network error on silent refresh: keeps UI intact, does NOT call onError, schedules one bounded recovery timer.
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v2'),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
      expect(setTimeoutSpy).toHaveBeenCalledTimes(1)

      // 2. Next push event cancels pending timer and recovers normally.
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v3'),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(3)
      expect(onDetail).toHaveBeenCalledTimes(2)

      // 3. Non-retryable rejection (e.g. privacy-lock / 40001 protected) immediately calls onError and closes controller without scheduling any retry.
      setTimeoutSpy.mockClear()
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v4'),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(4)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(setTimeoutSpy).not.toHaveBeenCalled()

      // 4. Subsequent signals after non-retryable close MUST NOT trigger any more silent fetches.
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v5'),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(4)

      // 5. Explicit user retry (`open()`) starts a fresh generation cleanly.
      fetchDetail.mockResolvedValueOnce(settled)
      controller.open({
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v5'),
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(5)
      expect(onDetail).toHaveBeenLastCalledWith(settled)
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })

  it('immediately aborts in-flight open or silent refresh and invokes onTargetDeleted on authoritative terminal deletion regardless of convergence or budget (R2-002/R2-003)', async () => {
    // 1. In-flight silent refresh (final segment settled before withdrawal) MUST NOT overwrite deletion.
    const store = new ArkmeChatTimelineDeltaStore()
    store.activateAccount('prod:42')
    const signalOf = () => arkmeMessageSnapshotLiveSignal({
      sourceIsChat: true,
      item: TARGET_ITEM,
      chatDelta: store.getSnapshotForSource(SOURCE_KEY),
      itemChangeVersion: store.getItemChangeVersion(SOURCE_KEY, TARGET_ITEM.timelineItemKey!),
      chatUiRevision: 0,
      sourceProjectionRevision: 0,
    })

    const controller = new ArkmeMessageSnapshotRefreshController({ maxTargetRefreshes: 1 })
    const silentFinal = deferred<ArkmeMessageSnapshotDetail>()
    const signals: AbortSignal[] = []
    const fetchDetail = vi.fn((_src: string, _act: string, signal: AbortSignal) => {
      signals.push(signal)
      if (signals.length === 1) {
        return Promise.resolve(makeDetail('available', {
          backgroundSoundUnresolved: true,
          backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.5] },
        }))
      }
      return silentFinal.promise
    })
    const onDetail = vi.fn()
    const onError = vi.fn()
    const onTargetDeleted = vi.fn()

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: signalOf(),
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(onDetail).toHaveBeenCalledTimes(1)

    // Exhaust the sole target refresh budget with an in-flight final-segment silent refresh.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: TARGET_ITEM.timelineItemKey!,
      changeKind: 'extended',
      changeVersion: 2,
      relationTerminal: false,
      throughSequence: 12,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: signalOf(),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    expect(fetchDetail).toHaveBeenCalledTimes(2)
    expect(signals[1]!.aborted).toBe(false)

    // Authoritative terminal deletion arrives WHILE silentFinal is still in flight (and budget is exhausted!).
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: TARGET_ITEM.timelineItemKey!,
      changeKind: 'deleted',
      changeVersion: 3,
      relationTerminal: true,
      throughSequence: 12,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: signalOf(),
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
      onTargetDeleted,
    })
    expect(signals[1]!.aborted).toBe(true)
    expect(onTargetDeleted).toHaveBeenCalledTimes(1)

    // Late pre-deletion settled response resolves -> MUST be discarded!
    silentFinal.resolve(makeDetail('available', {
      backgroundSoundPlayback: { mediaRefs: ['seg-a', 'seg-b'], amplitudes: [0.5, 0.8] },
    }))
    await Promise.resolve()
    await Promise.resolve()
    expect(onDetail).toHaveBeenCalledTimes(1)

    // 2. Initial open() in-flight variant: terminal deletion aborts open and discards late response.
    const openDeferred = deferred<ArkmeMessageSnapshotDetail>()
    const openSignals: AbortSignal[] = []
    const fetchOpen = vi.fn((_src: string, _act: string, signal: AbortSignal) => {
      openSignals.push(signal)
      return openDeferred.promise
    })
    const onOpenDetail = vi.fn()
    const onOpenDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-open-del',
      liveSignal: sig('chat-target:|0'),
      fetchDetail: fetchOpen,
      isActive: () => true,
      onDetail: onOpenDetail,
      onError: vi.fn(),
      onTargetDeleted: onOpenDeleted,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-open-del',
      liveSignal: sig('chat-target:|0', 'chat-broad:0||0', undefined, true),
      hasUnresolvedBackground: undefined,
      fetchDetail: fetchOpen,
      isActive: () => true,
      onDetail: onOpenDetail,
      onError: vi.fn(),
      onTargetDeleted: onOpenDeleted,
    })
    expect(openSignals[0]!.aborted).toBe(true)
    expect(onOpenDeleted).toHaveBeenCalledTimes(1)
    openDeferred.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    expect(onOpenDetail).not.toHaveBeenCalled()

    // 3. Already-settled snapshot (`hasUnresolvedBackground === false`) also closes immediately on targetDeleted.
    const onSettledDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-settled-del',
      liveSignal: sig('chat-target:|0'),
      fetchDetail: vi.fn().mockResolvedValue(makeDetail('available')),
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
      onTargetDeleted: onSettledDeleted,
    })
    await Promise.resolve()
    await Promise.resolve()
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-settled-del',
      liveSignal: sig('chat-target:|0', 'chat-broad:0||0', undefined, true),
      hasUnresolvedBackground: false,
      fetchDetail: vi.fn(),
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
      onTargetDeleted: onSettledDeleted,
    })
    expect(onSettledDeleted).toHaveBeenCalledTimes(1)
  })

  it('scrubs cached preview text/title on revocation and keeps snapshot redacted across retry loading and transient 502 until re-authorized (R2-001)', () => {
    // 1. Initial open -> 403 privacy lock -> retry (loading) -> transient 502 -> retry -> authorized detail.
    let state = beginArkmeMessageSnapshotLoad(TARGET_ITEM, 'action-target', false)
    expect(state.redactPreview).toBeUndefined()
    expect(state.item.textContent).toBe('带背景音的消息')

    state = applyArkmeMessageSnapshotError(
      state,
      'action-target',
      { body: { code: 'record-privacy-locked', retryable: false } },
      '隐私锁快记不能在 Arkme 插件中查看',
    )!
    expect(state.redactPreview).toBe(true)
    expect(state.detail).toBeUndefined()
    expect(state.item.textContent).toBe('')
    expect(state.item.title).toBe('')
    expect(state.item.messageActionRef).toBe('action-target')

    // User clicks Retry while revoked: loading state MUST stay redacted with empty preview text/title.
    state = beginArkmeMessageSnapshotLoad(state.item, 'action-target', state.redactPreview === true)
    expect(state.loading).toBe(true)
    expect(state.redactPreview).toBe(true)
    expect(state.item.textContent).toBe('')
    expect(state.item.title).toBe('')

    // Retry hits transient 502 (retryable: true): MUST remain redacted with empty preview text/title.
    state = applyArkmeMessageSnapshotError(
      state,
      'action-target',
      { body: { code: 'arkme-http-error', retryable: true } },
      'Arkme 服务返回 HTTP 502',
    )!
    expect(state.redactPreview).toBe(true)
    expect(state.detail).toBeUndefined()
    expect(state.item.textContent).toBe('')
    expect(state.item.title).toBe('')

    // Record is unlocked and retry succeeds: clears redactPreview and presents only authorized server detail.
    const authorized = makeDetail('available', { textContent: '解锁后的权威正文' })
    state = applyArkmeMessageSnapshotDetail(state, 'action-target', authorized)!
    expect(state.redactPreview).toBeUndefined()
    expect(state.loadError).toBeUndefined()
    expect(state.detail).toEqual(authorized)
    expect(state.item.textContent).toBe('')

    // 2. Silent refresh revocation from an already-loaded playing snapshot scrubs detail + item equally.
    let playingState = applyArkmeMessageSnapshotDetail(
      beginArkmeMessageSnapshotLoad(TARGET_ITEM, 'action-target', false),
      'action-target',
      makeDetail('available', {
        backgroundSoundUnresolved: true,
        backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.5] },
      }),
    )!
    playingState = applyArkmeMessageSnapshotError(
      playingState,
      'action-target',
      { body: { code: 'record-unavailable', retryable: false } },
      '当前快记不可访问',
    )!
    expect(playingState.redactPreview).toBe(true)
    expect(playingState.detail).toBeUndefined()
    expect(playingState.item.textContent).toBe('')
    expect(playingState.item.title).toBe('')
  })

  it('re-enables opening a snapshot after personal delete + P2.2 recovery while keeping group withdrawal terminal and cancelling in-flight reads on P2.2 tombstones (R3-001/R3-002)', async () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.activateAccount('prod:42')
    const signalOf = () => arkmeMessageSnapshotLiveSignal({
      sourceIsChat: true,
      item: TARGET_ITEM,
      chatDelta: store.getSnapshotForSource(SOURCE_KEY),
      itemChangeVersion: store.getItemChangeVersion(SOURCE_KEY, TARGET_ITEM.timelineItemKey!),
      chatUiRevision: 0,
      sourceProjectionRevision: 0,
    })

    // 1. Personal deletion push (relationTerminal=true) followed by zero-revision P2.2 tombstone marks targetDeleted=true.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: TARGET_ITEM.timelineItemKey!,
      changeKind: 'deleted',
      changeVersion: 5,
      relationTerminal: true,
      throughSequence: 12,
    })
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: TARGET_ITEM.timelineItemKey!, revision: 0, version: 5 }],
    }])
    expect(signalOf().targetDeleted).toBe(true)

    // Same-account recovery via P2.2 hydrated body clears removedItemKeys and tombstone -> clicking snapshot MUST fetch detail!
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: TARGET_ITEM.timelineItemKey!, revision: 12, version: 6, item: TARGET_ITEM }],
    }])
    expect(signalOf().targetDeleted).toBeUndefined()

    const controller = new ArkmeMessageSnapshotRefreshController()
    const fetchRecovered = vi.fn().mockResolvedValue(makeDetail('available'))
    const onRecoveredDetail = vi.fn()
    const onRecoveredDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-recovered',
      liveSignal: signalOf(),
      fetchDetail: fetchRecovered,
      isActive: () => true,
      onDetail: onRecoveredDetail,
      onError: vi.fn(),
      onTargetDeleted: onRecoveredDeleted,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchRecovered).toHaveBeenCalledTimes(1)
    expect(onRecoveredDetail).toHaveBeenCalledTimes(1)
    expect(onRecoveredDeleted).not.toHaveBeenCalled()

    // 2. P2.2-only deletion tombstone (no real-time applyTimelineChange) immediately aborts in-flight open AND silent refresh (R3-002).
    const openDeferred = deferred<ArkmeMessageSnapshotDetail>()
    const openSignals: AbortSignal[] = []
    const onP22OpenDetail = vi.fn()
    const onP22OpenDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-p22-open',
      liveSignal: signalOf(),
      fetchDetail: vi.fn((_s, _a, signal) => { openSignals.push(signal); return openDeferred.promise }),
      isActive: () => true,
      onDetail: onP22OpenDetail,
      onError: vi.fn(),
      onTargetDeleted: onP22OpenDeleted,
    })
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: TARGET_ITEM.timelineItemKey!, revision: 20, version: 7 }],
    }])
    expect(signalOf().targetDeleted).toBe(true)
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-p22-open',
      liveSignal: signalOf(),
      hasUnresolvedBackground: undefined,
      fetchDetail: vi.fn(),
      isActive: () => true,
      onDetail: onP22OpenDetail,
      onError: vi.fn(),
      onTargetDeleted: onP22OpenDeleted,
    })
    expect(openSignals[0]!.aborted).toBe(true)
    expect(onP22OpenDeleted).toHaveBeenCalledTimes(1)
    openDeferred.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    expect(onP22OpenDetail).not.toHaveBeenCalled()

    // 3. Stale older hydrated body (revision 15 < withdrawal tombstone revision 20) MUST NOT resurrect withdrawn snapshot.
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: TARGET_ITEM.timelineItemKey!, revision: 15, version: 6, item: TARGET_ITEM }],
    }])
    expect(signalOf().targetDeleted).toBe(true)
    const fetchWithdrawn = vi.fn()
    const onWithdrawnDeleted = vi.fn()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-withdrawn',
      liveSignal: signalOf(),
      fetchDetail: fetchWithdrawn,
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
      onTargetDeleted: onWithdrawnDeleted,
    })
    expect(fetchWithdrawn).not.toHaveBeenCalled()
    expect(onWithdrawnDeleted).toHaveBeenCalledTimes(1)

    // 4. P2.2-only tombstone arriving during in-flight final-segment silent refresh immediately aborts & discards late response.
    const freshStore = new ArkmeChatTimelineDeltaStore()
    freshStore.activateAccount('prod:42')
    const freshSignal = () => arkmeMessageSnapshotLiveSignal({
      sourceIsChat: true,
      item: TARGET_ITEM,
      chatDelta: freshStore.getSnapshotForSource(SOURCE_KEY),
      itemChangeVersion: freshStore.getItemChangeVersion(SOURCE_KEY, TARGET_ITEM.timelineItemKey!),
      chatUiRevision: 0,
      sourceProjectionRevision: 0,
    })
    const silentDeferred = deferred<ArkmeMessageSnapshotDetail>()
    const silentSignals: AbortSignal[] = []
    const onSilentDetail = vi.fn()
    const onSilentDeleted = vi.fn()
    const fetchSilent = vi.fn((_s: string, _a: string, signal: AbortSignal) => {
      silentSignals.push(signal)
      if (silentSignals.length === 1) {
        return Promise.resolve(makeDetail('available', {
          backgroundSoundUnresolved: true,
          backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.5] },
        }))
      }
      return silentDeferred.promise
    })
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-p22-silent',
      liveSignal: freshSignal(),
      fetchDetail: fetchSilent,
      isActive: () => true,
      onDetail: onSilentDetail,
      onError: vi.fn(),
      onTargetDeleted: onSilentDeleted,
    })
    await Promise.resolve()
    await Promise.resolve()
    freshStore.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: TARGET_ITEM.timelineItemKey!,
      changeKind: 'extended',
      changeVersion: 2,
      relationTerminal: false,
      throughSequence: 12,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-p22-silent',
      liveSignal: freshSignal(),
      hasUnresolvedBackground: true,
      fetchDetail: fetchSilent,
      isActive: () => true,
      onDetail: onSilentDetail,
      onError: vi.fn(),
      onTargetDeleted: onSilentDeleted,
    })
    expect(silentSignals[1]!.aborted).toBe(false)
    freshStore.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: TARGET_ITEM.timelineItemKey!, revision: 25, version: 8 }],
    }])
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-p22-silent',
      liveSignal: freshSignal(),
      hasUnresolvedBackground: true,
      fetchDetail: fetchSilent,
      isActive: () => true,
      onDetail: onSilentDetail,
      onError: vi.fn(),
      onTargetDeleted: onSilentDeleted,
    })
    expect(silentSignals[1]!.aborted).toBe(true)
    expect(onSilentDeleted).toHaveBeenCalledTimes(1)
    silentDeferred.resolve(makeDetail('available', {
      backgroundSoundPlayback: { mediaRefs: ['seg-a', 'seg-b'], amplitudes: [0.5, 0.8] },
    }))
    await Promise.resolve()
    await Promise.resolve()
    expect(onSilentDetail).toHaveBeenCalledTimes(1)
  })

  it('recovers playback after a final completion event hits transient media lag or 502 with no further push, while preserving text and active playback', async () => {
    vi.useFakeTimers()
    try {
      const controller = new ArkmeMessageSnapshotRefreshController({ transientRetryDelayMs: 500 })
      let state = beginArkmeMessageSnapshotLoad(TARGET_ITEM, 'action-recover')
      let call = 0
      const fetchDetail = vi.fn(async (): Promise<ArkmeMessageSnapshotDetail> => {
        call += 1
        // 1. Initial open hits transient media 502: returns authorized detail with backgroundSoundUnresolved=true and no playback.
        if (call === 1) {
          return makeDetail('available', { backgroundSoundUnresolved: true })
        }
        // 2. Bounded recovery retry on initial open recovers partial segment A.
        if (call === 2) {
          return makeDetail('available', {
            backgroundSoundUnresolved: true,
            backgroundSoundPlayback: { mediaRefs: ['seg-a'], amplitudes: [0.4], durationSeconds: 4 },
          })
        }
        // 3. Final completion event arrives, but batch-list temporarily returns empty delivery list.
        if (call === 3) {
          return makeDetail('available', { backgroundSoundUnresolved: true })
        }
        // 4. Single bounded recovery retry for the same final token delivers [seg-a, seg-b] and converges!
        return makeDetail('available', {
          backgroundSoundPlayback: { mediaRefs: ['seg-a', 'seg-b'], amplitudes: [0.4, 0.8], durationSeconds: 9 },
        })
      })
      const onDetail = vi.fn((detail: ArkmeMessageSnapshotDetail) => {
        state = applyArkmeMessageSnapshotDetail(state, 'action-recover', detail)!
      })
      const onError = vi.fn()
      const onTargetDeleted = vi.fn()

      controller.open({
        sourceRef: 'src-1',
        actionRef: 'action-recover',
        liveSignal: sig('chat-target:v1'),
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      // Initial open keeps authorized detail visible despite missing playback.
      expect(state.loadError).toBeUndefined()
      expect(state.detail?.textContent).toBe('带背景音的消息')
      expect(state.detail?.backgroundSound).toBe('available')
      expect(state.detail?.backgroundSoundPlayback).toBeUndefined()

      // Bounded recovery retry fires with no new event and recovers segment A.
      await vi.advanceTimersByTimeAsync(500)
      expect(fetchDetail).toHaveBeenCalledTimes(2)
      expect(state.detail?.backgroundSoundPlayback?.mediaRefs).toEqual(['seg-a'])
      // Same token retry is bounded to 1 attempt — advancing further without a new event MUST NOT poll.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(fetchDetail).toHaveBeenCalledTimes(2)

      // Final completion push arrives once, hits transient empty media delivery -> preserves existing [seg-a] playback!
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-recover',
        liveSignal: sig('chat-target:v2-final'),
        hasUnresolvedBackground: true,
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
        onTargetDeleted,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(3)
      expect(state.detail?.backgroundSoundPlayback?.mediaRefs).toEqual(['seg-a'])
      expect(onError).not.toHaveBeenCalled()

      // Single bounded recovery retry for v2-final fires with NO further push and delivers [seg-a, seg-b].
      await vi.advanceTimersByTimeAsync(500)
      expect(fetchDetail).toHaveBeenCalledTimes(4)
      expect(state.detail?.backgroundSoundPlayback?.mediaRefs).toEqual(['seg-a', 'seg-b'])
      expect(state.detail?.backgroundSoundUnresolved).toBeUndefined()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(fetchDetail).toHaveBeenCalledTimes(4)
      controller.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
