// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingOverviewItem, ArkmeRecordingTranscriptPage, ArkmeRecordingWorkbenchItem } from '../src/types.js'
import type { PublicRecordingImportOwnerTask } from '../src/recording-import-shared.js'

const api = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(),
  callArkme: api.call,
}))

import { ArkmeClientError } from '../src/client/api.js'
import { ArkmeRecordingTranscriptRow } from '../src/client/ArkmeRecordingSurface.js'
import { ArkmeRecordingTimeline } from '../src/client/recordings/ArkmeRecordingTimeline.js'
import { nearbyCorrectionItems } from '../src/client/recordings/ArkmeRecordingSpeakerCorrection.js'
import { speakerReviewItems } from '../src/client/recordings/ArkmeRecordingSpeakerReview.js'
import { recordingFileKey, recordingFileStatusLabel, recordingTaskStatusLabel } from '../src/client/recordings/recording-day-files.js'
import { useRecordingFileStorage } from '../src/client/recordings/recording-file-storage.js'
import { restoreRecordingTranscriptPrefix } from '../src/recording-transcript-page.js'
import { useRecordingDayOverview } from '../src/client/recordings/useRecordingDailyMetrics.js'
import { parseRawRecordingOrigin } from '../src/recording-origin.js'
import { originUploadChannelLabel } from '../src/client/recordings/recording-origin-presentation.js'

function makeOwnerFile(overrides: Partial<PublicRecordingImportOwnerTask> = {}): PublicRecordingImportOwnerTask {
  return {
    kind: 'owner',
    taskKey: 'task-1',
    sessionRef: 'session-1',
    ownership: 'self',
    fileName: '长录音',
    fileSize: 4096,
    parsedSize: 4096,
    durationMillis: 60_000,
    startAtMillis: 1_766_100_000_000,
    endAtMillis: 1_766_100_060_000,
    progress: null,
    status: 'processing',
    statusDetail: '处理中',
    createdAtMillis: 1_766_100_000_000,
    updatedAtMillis: 1_766_100_060_000,
    ...overrides,
  }
}

function makeWorkbenchItem(overrides: Partial<ArkmeRecordingWorkbenchItem> = {}): ArkmeRecordingWorkbenchItem {
  return {
    itemId: 'item-1',
    itemRef: 'ref-1',
    transcriptSource: 'system',
    sessionKey: 'sess-1',
    startAtMillis: 1_766_100_000_000,
    endAtMillis: 1_766_100_005_000,
    speakerNumber: 1,
    speakerKey: 'spk-1',
    speakerColorIndex: 2,
    speakerLabel: '说话人 1',
    canBindSpeaker: true,
    isSelf: false,
    isBackground: false,
    text: '这是一段测试转写文本',
    textStartOffset: 0,
    textEndOffset: 10,
    textTotalLength: 10,
    ...overrides,
  }
}

describe('minimal desktop recording optimization', () => {
  beforeEach(() => {
    api.call.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('formats business status labels with processing percentage and accepts mobile_ble origin', () => {
    const processing = makeOwnerFile({ status: 'processing', statusDetail: '处理中', progress: 0.47 })
    expect(recordingFileStatusLabel(processing)).toBe('处理中 · 47%')
    expect(recordingTaskStatusLabel(processing)).toBe('处理中 · 47%')

    const quotaPaused = makeOwnerFile({ status: 'paused', statusDetail: '额度不足已暂停' })
    expect(recordingFileStatusLabel(quotaPaused)).toBe('额度不足已暂停')

    const syncing = makeOwnerFile({ status: 'uploading', statusDetail: '同步中' })
    expect(recordingFileStatusLabel(syncing)).toBe('同步中')

    const bleOrigin = parseRawRecordingOrigin({
      origin_key: 'pendant:1699',
      origin_kind: 'pendant',
      display_name: '吊坠 1699',
      upload_channel: 'mobile_ble',
      provenance: 'verified_hardware',
    })
    expect(bleOrigin?.upload_channel).toBe('mobile_ble')
    expect(originUploadChannelLabel('mobile_ble')).toBe('手机蓝牙同步')
  })

  it('excludes provisional speakers from the timeline top speaker bar and renders transcript rows as 待识别 without letters', () => {
    const dayStart = 1_766_073_600_000
    const items: ArkmeRecordingOverviewItem[] = [
      {
        itemId: 'prov-1',
        itemRef: '',
        startAtMillis: dayStart + 3_600_000,
        endAtMillis: dayStart + 3_620_000,
        speakerKey: 'spk-prov',
        speakerLabel: '说话人 1',
        speakerColorIndex: 1,
        speakerProvisional: true,
        isBackground: false,
        textCount: 12,
        textPreview: '处理中的句子',
      },
      {
        itemId: 'formal-1',
        itemRef: 'ref-formal',
        startAtMillis: dayStart + 7_200_000,
        endAtMillis: dayStart + 7_220_000,
        speakerKey: 'spk-formal',
        speakerLabel: '说话人 151',
        speakerColorIndex: 3,
        isBackground: false,
        textCount: 20,
        textPreview: '已归并的句子',
      },
    ]

    let timeline!: ReactTestRenderer
    act(() => {
      timeline = create(
        <ArkmeRecordingTimeline
          items={items}
          dayStartMillis={dayStart}
          dayEndMillis={dayStart + 86_400_000}
          loading={false}
          emptyState={false}
          onSelectAtMillis={() => {}}
          onTogglePlayback={() => {}}
          isPlaying={false}
          hasActivePlayback={false}
          playbackLoading={false}
        />,
      )
    })
    const speakerBarButtons = timeline.root
      .findByProps({ 'data-timeline-layer': 'speakers' })
      .findAllByType('button')
      .map(btn => String(btn.props.title ?? ''))
      .filter(Boolean)
    expect(speakerBarButtons).toEqual(['说话人 151'])
    expect(speakerBarButtons).not.toContain('说话人 1')
    expect(speakerBarButtons).not.toContain('声音 A')
    act(() => { timeline.unmount() })

    let row!: ReactTestRenderer
    act(() => {
      row = create(
        <ArkmeRecordingTranscriptRow
          item={makeWorkbenchItem({ speakerProvisional: true, speakerLabel: '说话人 1' })}
          continuesSpeaker={false}
          selected={false}
          selectable={false}
          searchHighlighted={false}
          isPlaying={false}
          speakerUpdated={false}
          readOnly={false}
        />,
      )
    })
    const rowText = JSON.stringify(row.toJSON())
    expect(rowText).toContain('待识别')
    expect(rowText).not.toContain('声音 A')
    expect(rowText).not.toContain('说话人 1')
    expect(row.root.findAllByProps({ className: 'arkme-recording-transcript-speaker' })).toHaveLength(0)
    act(() => { row.unmount() })

    // Provisional items must also be excluded from nearby speaker correction & evidence review lists.
    const anchor = makeWorkbenchItem({ itemId: 'formal-anchor', itemRef: 'ref-formal', speakerProvisional: undefined })
    const provisionalNeighbor = makeWorkbenchItem({
      itemId: 'prov-neighbor',
      itemRef: 'ref-prov',
      startAtMillis: anchor.startAtMillis + 5_000,
      endAtMillis: anchor.endAtMillis + 5_000,
      speakerProvisional: true,
    })
    expect(nearbyCorrectionItems([anchor, provisionalNeighbor], anchor).map(item => item.itemId)).toEqual(['formal-anchor'])
    expect(speakerReviewItems([anchor, provisionalNeighbor], anchor, true).map(item => item.itemId)).toEqual(['formal-anchor'])
  })

  it('deduplicates storage lookups across rotating sessionRefs for unchanged live tasks and refreshes on status transitions', async () => {
    api.call.mockResolvedValueOnce({
      items: [{ sessionRef: 'session-ref-1', bytes: 1024, state: 'confirmed' }],
    }).mockResolvedValueOnce({
      items: [{ sessionRef: 'session-ref-3', bytes: 2048, state: 'confirmed' }],
    })

    let latest: ReturnType<typeof useRecordingFileStorage> | undefined
    function Harness({ files, refreshRevision }: { files: PublicRecordingImportOwnerTask[]; refreshRevision: string }) {
      latest = useRecordingFileStorage(files, true, refreshRevision)
      return null
    }

    const file1 = makeOwnerFile({ taskKey: 'live-task-1', sessionRef: 'session-ref-1', status: 'processing', progress: 0.2 })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Harness files={[file1]} refreshRevision="day-1:1" />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const stableKey = recordingFileKey(file1)
    expect(api.call).toHaveBeenCalledTimes(1)
    expect(latest?.observations[stableKey]?.bytes).toBe(1024)

    // Next 3s poll rotates sealed sessionRef and advances progress with same taskKey + status: must NOT re-query storage.
    const file2 = makeOwnerFile({ taskKey: 'live-task-1', sessionRef: 'session-ref-2', status: 'processing', progress: 0.45 })
    await act(async () => {
      renderer.update(<Harness files={[file2]} refreshRevision="day-1:1" />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(api.call).toHaveBeenCalledTimes(1)
    expect(latest?.observations[stableKey]?.bytes).toBe(1024)

    // When business status transitions (processing -> completed), storage MUST re-query for the settled file.
    const file3 = makeOwnerFile({ taskKey: 'live-task-1', sessionRef: 'session-ref-3', status: 'completed', progress: 1 })
    await act(async () => {
      renderer.update(<Harness files={[file3]} refreshRevision="day-1:1" />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(api.call).toHaveBeenCalledTimes(2)
    expect(latest?.observations[stableKey]?.bytes).toBe(2048)
    act(() => { renderer.unmount() })
  })

  it('recovers silently from 409 view-changed overview responses without surfacing a red error', async () => {
    vi.useFakeTimers()
    const onStale = vi.fn()
    api.call.mockRejectedValue(
      new ArkmeClientError({ code: 'recording-view-changed', message: '转写内容已更新，请刷新后重试', retryable: true }),
    )

    const page: ArkmeRecordingTranscriptPage = {
      dateStamp: 1_766_073_600_000,
      transcriptSource: 'system',
      viewRef: 'view-1',
      retainedSnapshot: true,
      nextCursor: 'cursor-1',
      state: 'ready',
      message: '',
      items: [makeWorkbenchItem()],
      processingCount: 1,
      totalDurationMillis: 60_000,
    }

    let latest: ReturnType<typeof useRecordingDayOverview> | undefined
    function Harness({ refreshVersion }: { refreshVersion: number }) {
      latest = useRecordingDayOverview(page, '2026-12-19', true, refreshVersion, {
        cache: {
          getOverview: () => undefined,
          getOverviewEntry: () => undefined,
          setOverview: () => {},
        } as never,
        account: 'test:1998',
        onStale,
      })
      return null
    }

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Harness refreshVersion={1} />)
      await Promise.resolve()
    })

    expect(latest?.error).toBe('')
    expect(latest?.staleUpdating).toBe(true)
    expect(onStale).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600)
    })
    expect(onStale).toHaveBeenCalledTimes(1)

    // After exhausting the bounded silent retries via retryAfterSync (unchanged refs),
    // budget MUST NOT reset and MUST converge to a calm status notice (never infinite loop).
    for (let attempt = 0; attempt < 3; attempt++) {
      await act(async () => {
        latest?.retryAfterSync()
        await Promise.resolve()
        await vi.advanceTimersByTimeAsync(1_600)
      })
    }
    expect(latest?.error).toBe('')
    expect(latest?.staleNotice).toBe('转写持续更新中，请稍后刷新')
    expect(onStale).toHaveBeenCalledTimes(3)

    // Manual sync preparation resets budget and shows staleUpdating without firing an immediate stale overview request.
    const callsBeforeManual = api.call.mock.calls.length
    await act(async () => {
      latest?.prepareManualSync()
    })
    expect(api.call.mock.calls.length).toBe(callsBeforeManual)
    expect(latest?.staleUpdating).toBe(true)
    expect(latest?.staleNotice).toBe('')

    // If the targeted transcript sync fails, abortStaleSync exits staleUpdating cleanly.
    await act(async () => {
      latest?.abortStaleSync()
    })
    expect(latest?.staleUpdating).toBe(false)
    expect(latest?.staleNotice).toBe('转写持续更新中，请稍后刷新')
    act(() => { renderer.unmount() })
  })

  it('stops forced transcript prefix restoration at the exact previous boundary item without advancing to page 3', async () => {
    const p1Item = makeWorkbenchItem({ itemId: 'p1', startAtMillis: 1_766_100_000_000, endAtMillis: 1_766_100_005_000, textEndOffset: 10, textTotalLength: 10 })
    const p2Item = makeWorkbenchItem({ itemId: 'p2', startAtMillis: 1_766_100_010_000, endAtMillis: 1_766_100_015_000, textEndOffset: 10, textTotalLength: 10, speakerProvisional: true })
    const p3Item = makeWorkbenchItem({ itemId: 'p3', startAtMillis: 1_766_100_020_000, endAtMillis: 1_766_100_025_000, textEndOffset: 10, textTotalLength: 10 })
    const previous: ArkmeRecordingTranscriptPage = {
      dateStamp: 1_766_073_600_000,
      transcriptSource: 'system',
      viewRef: 'v1',
      presentationRef: 'pres1',
      nextCursor: 'cursor-p3',
      state: 'ready',
      message: '',
      items: [p1Item, p2Item],
      processingCount: 1,
      totalDurationMillis: 60_000,
    }
    const first: ArkmeRecordingTranscriptPage = { ...previous, items: [p1Item], nextCursor: 'cursor-p2' }
    const read = vi.fn(async (cursor: string): Promise<ArkmeRecordingTranscriptPage> => {
      if (cursor === 'cursor-p2') return { ...previous, items: [p2Item], nextCursor: 'cursor-p3' }
      return { ...previous, items: [p3Item], nextCursor: '' }
    })
    const restored = await restoreRecordingTranscriptPrefix(previous, first, read, new AbortController().signal, true)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith('cursor-p2')
    expect(restored.items.map(item => item.itemId)).toEqual(['p1', 'p2'])
    expect(restored.nextCursor).toBe('cursor-p3')
  })
})
