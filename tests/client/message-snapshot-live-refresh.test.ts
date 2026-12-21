import { describe, expect, it, vi } from 'vitest'
import { ArkmeChatTimelineDeltaStore } from '../../src/client/chat-directory-store.js'
import {
  ArkmeMessageSnapshotRefreshController,
  arkmeMessageSnapshotLiveSignal,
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('arkmeMessageSnapshotLiveSignal & ArkmeMessageSnapshotRefreshController', () => {
  it('ignores unrelated chat messages while reacting precisely to P2.2 syncChanges, target timeline-changed, and full invalidation', () => {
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

    const initial = signalOf()

    // Unrelated message publish, timeline-changed, and P2.2 sync projection must NOT alter the signal.
    store.publish([{
      source: { sourceRef: 'src-1', sourceKey: SOURCE_KEY, latestSequence: 11 },
      items: [{ ...TARGET_ITEM, itemUid: 'rec-other-1', timelineItemKey: 'rel-other-1', textContent: '别人说话 1' }],
    }])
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
    expect(signalOf()).toBe(initial)

    // P2.2 sync projection targeting our message MUST change the signal even when chatDelta.revision does not increment.
    store.applySyncProjections([{
      sourceKey: SOURCE_KEY,
      changes: [{ itemKey: 'rel-target', revision: 11, version: 2, item: TARGET_ITEM }],
    }])
    const afterSync = signalOf()
    expect(afterSync).not.toBe(initial)

    // timeline-changed(extended) targeting our message MUST change the signal.
    store.applyTimelineChange({
      sourceKey: SOURCE_KEY,
      timelineItemKey: 'rel-target',
      changeKind: 'extended',
      changeVersion: 3,
      relationTerminal: false,
      throughSequence: 12,
    })
    const afterExtended = signalOf()
    expect(afterExtended).not.toBe(afterSync)

    // timeline-changed(deleted) resets itemChangeVersion to 0 and should not be treated as a ready background update.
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

    // Whole-conversation invalidation bumps fullInvalidationRevision.
    const beforeInv = signalOf()
    store.invalidateWindows([SOURCE_KEY])
    expect(signalOf()).not.toBe(beforeInv)

    // Non-chat personal record source tracks sourceProjectionRevision.
    expect(signalOf(0, 1, false)).not.toBe(signalOf(0, 2, false))
  })

  it('eliminates the open-in-flight race by running one follow-up silent refresh when an update arrives before initial detail returns', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController()
    const first = deferred<ArkmeMessageSnapshotDetail>()
    const second = deferred<ArkmeMessageSnapshotDetail>()
    const fetchDetail = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const received: ArkmeMessageSnapshotDetail[] = []

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:v1',
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
      onError: vi.fn(),
    })

    // Realtime signal arrives BEFORE the initial open fetch resolves.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:v2',
      backgroundState: undefined,
      fetchDetail,
      isActive: () => true,
      onDetail: detail => { received.push(detail) },
    })
    expect(fetchDetail).toHaveBeenCalledTimes(1)

    // Initial fetch resolves with stale `uploading`: controller must immediately follow up once.
    first.resolve(makeDetail('uploading'))
    await Promise.resolve()
    await Promise.resolve()
    expect(received.map(d => d.backgroundSound)).toEqual(['uploading'])
    expect(fetchDetail).toHaveBeenCalledTimes(2)

    second.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    expect(received.map(d => d.backgroundSound)).toEqual(['uploading', 'available'])
  })

  it('coalesces burst signals into single-flight silent refreshes without aborting an in-flight read and stops once available', async () => {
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

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:s0',
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError: vi.fn(),
    })
    openReq.resolve(makeDetail('uploading'))
    await Promise.resolve()
    await Promise.resolve()

    // First signal starts silent refresh #1.
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:s1',
      backgroundState: 'uploading',
      fetchDetail,
      isActive: () => true,
      onDetail,
    })
    expect(fetchDetail).toHaveBeenCalledTimes(2)

    // Burst signals s2 & s3 arrive while silent #1 is still in flight: MUST NOT abort silent #1!
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:s2',
      backgroundState: 'uploading',
      fetchDetail,
      isActive: () => true,
      onDetail,
    })
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:s3',
      backgroundState: 'uploading',
      fetchDetail,
      isActive: () => true,
      onDetail,
    })
    expect(signals[1]!.aborted).toBe(false)
    expect(fetchDetail).toHaveBeenCalledTimes(2)

    // Silent #1 finishes still uploading -> coalesced follow-up silent #2 launches once.
    silent1.resolve(makeDetail('uploading'))
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDetail).toHaveBeenCalledTimes(3)

    // Silent #2 finishes available -> further signals must NOT trigger extra requests.
    silent2.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    controller.observe({
      active: true,
      sourceRef: 'src-1',
      actionRef: 'action-target',
      liveSignal: 'chat:s4',
      backgroundState: 'available',
      fetchDetail,
      isActive: () => true,
      onDetail,
    })
    expect(fetchDetail).toHaveBeenCalledTimes(3)
    expect(received.map(d => d.backgroundSound)).toEqual(['uploading', 'uploading', 'available'])
  })

  it('aborts and discards late responses on close or reopen, keeps state on transient errors, and enforces the silent refresh cap', async () => {
    const controller = new ArkmeMessageSnapshotRefreshController({ maxSilentRefreshes: 2 })
    const openReq = deferred<ArkmeMessageSnapshotDetail>()
    const signals: AbortSignal[] = []
    const fetchDetail = vi.fn((_src: string, _act: string, signal: AbortSignal) => {
      signals.push(signal)
      return openReq.promise
    })
    const onDetail = vi.fn()
    const onError = vi.fn()

    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-1',
      liveSignal: 'chat:0',
      fetchDetail,
      isActive: () => true,
      onDetail,
      onError,
    })
    controller.close()
    expect(signals[0]!.aborted).toBe(true)
    openReq.resolve(makeDetail('available'))
    await Promise.resolve()
    await Promise.resolve()
    expect(onDetail).not.toHaveBeenCalled()

    // Reopen and verify transient silent error does not invoke onError or tight-loop, and cap stops at 2.
    const fetchCapped = vi.fn()
      .mockResolvedValueOnce(makeDetail('failed', { backgroundSoundFailureCode: 'upload_expired' }))
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce(makeDetail('failed', { backgroundSoundFailureCode: 'upload_expired' }))
    controller.open({
      sourceRef: 'src-1',
      actionRef: 'action-2',
      liveSignal: 'chat:a0',
      fetchDetail: fetchCapped,
      isActive: () => true,
      onDetail,
      onError,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(onDetail).toHaveBeenCalledTimes(1)

    for (const sig of ['chat:a1', 'chat:a2', 'chat:a3', 'chat:a4']) {
      controller.observe({
        active: true,
        sourceRef: 'src-1',
        actionRef: 'action-2',
        liveSignal: sig,
        backgroundState: 'failed',
        fetchDetail: fetchCapped,
        isActive: () => true,
        onDetail,
      })
      await Promise.resolve()
      await Promise.resolve()
    }
    // 1 initial open + at most 2 capped silent refreshes = 3 total calls; transient error never surfaced as fatal dialog error.
    expect(fetchCapped).toHaveBeenCalledTimes(3)
    expect(onError).not.toHaveBeenCalled()
  })
})
