import { describe, expect, it, vi } from 'vitest'
import { ArkmeChatTimelineDeltaStore } from '../../src/client/chat-directory-store.js'
import {
  ArkmeMessageSnapshotRefreshController,
  arkmeMessageSnapshotLiveSignal,
  arkmeSnapshotHasUnresolvedBackground,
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
  title: '',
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

function sig(targetSignal: string, broadSignal = 'chat-broad:0||0', observedTargetItemSig?: string): ArkmeMessageSnapshotLiveSignal {
  return {
    targetSignal,
    broadSignal,
    ...(observedTargetItemSig === undefined ? {} : { observedTargetItemSig }),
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

    // timeline-changed(deleted) resets itemChangeVersion to 0.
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

    // Non-chat personal record source tracks sourceProjectionRevision via targetSignal (full target budget).
    expect(signalOf(0, 1, false).targetSignal).not.toBe(signalOf(0, 2, false).targetSignal)
  })

  it('does not trigger a refresh when target disappears from rolling chatDelta.items due to an unrelated publish', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const fetchDetail = vi.fn().mockResolvedValue(makeDetail('uploading'))
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:|0', 'chat-broad:0||0', '1:7:action-target'),
      fetchDetail,
      isActive: () => true,
      onDetail: vi.fn(),
      onError: vi.fn(),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(1)

    // Target leaves rolling chatDelta.items window when another message publishes: 0 extra fetches.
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
    })
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(1)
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

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: sig('chat-target:s0'),
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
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

      controller.open({
        sourceRef: 'src-1',
        actionRef: 'action-err',
        liveSignal: sig('chat-target:v1'),
        fetchDetail,
        isActive: () => true,
        onDetail,
        onError,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(onDetail).toHaveBeenCalledTimes(1)

      // 1. Retryable network error on silent refresh: keeps UI intact, does NOT call onError, schedules zero timers.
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
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
      expect(setTimeoutSpy).not.toHaveBeenCalled()

      // 2. Next push event recovers normally.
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
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(3)
      expect(onDetail).toHaveBeenCalledTimes(2)

      // 3. Non-retryable rejection (e.g. privacy-lock / 40001 protected) immediately calls onError and closes controller.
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
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchDetail).toHaveBeenCalledTimes(5)
      expect(onDetail).toHaveBeenLastCalledWith(settled)
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })

  it('invalidates a cold-opened uploading snapshot on the first terminal deleted event even when local itemChangeVersion was 0 (R1-004)', async () => {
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

    const controller = new ArkmeMessageSnapshotRefreshController()
    const fetchDetail = vi.fn()
      .mockResolvedValueOnce(makeDetail('uploading'))
      .mockRejectedValueOnce({ body: { code: 'arkme-code-2001', message: '资源不存在', retryable: false } })
    const onDetail = vi.fn()
    const onError = vi.fn()

    const initialSig = signalOf()
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: initialSig,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(1)

    // First terminal deleted event arrives with no prior change cursor -> targetSignal MUST advance and trigger revocation.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: TARGET_ITEM.timelineItemKey!,
      changeKind: 'deleted',
      changeVersion: 1,
      relationTerminal: true,
      throughSequence: 12,
    })
    const deletedSig = signalOf()
    expect(deletedSig.targetSignal).not.toBe(initialSig.targetSignal)

    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: deletedSig,
      hasUnresolvedBackground: true,
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledTimes(1)
  })
})
