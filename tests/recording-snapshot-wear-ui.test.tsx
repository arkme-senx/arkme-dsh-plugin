// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingOriginSummary } from '../src/recording-origin-shared.js'
import type { PublicRecordingImportHistoryItem } from '../src/recording-import-shared.js'

const mock = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mock.call,
}))

import { RecordingSnapshotDialog } from '../src/client/recordings/RecordingSnapshotDialog.js'
import { DeviceWearSessionsDialog } from '../src/client/recordings/DeviceWearSessionsDialog.js'

const pendantOrigin: ArkmeRecordingOriginSummary = {
  originKey: 'arkme-recording-origin-v1.pendantA',
  originKind: 'pendant',
  displayName: '吊坠 A1F8',
  hasCustomAlias: false,
  uploadChannel: 'case_wifi',
  provenance: 'verified_hardware',
}

describe('RecordingSnapshotDialog & DeviceWearSessionsDialog Track-A UI', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true })
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    mock.call.mockReset()
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    document.body.innerHTML = ''
  })

  it('renders Track-A hardware telemetry alongside #1616 origin provenance without coupling engineering firmware', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const item: PublicRecordingImportHistoryItem = {
      taskKey: 't1', sessionRef: 's1', ownership: 'self', fileName: 'pendant_seg.opus',
      fileSize: 2_640_000, parsedSize: 2_640_000, durationMillis: 1_800_000,
      startAtMillis: day + 1000, endAtMillis: day + 1_801_000,
      progress: null, status: 'completed', statusDetail: '已完成',
      createdAtMillis: day + 1000, updatedAtMillis: day + 1_801_000,
      origin: pendantOrigin,
    }
    mock.call.mockResolvedValue({
      session_id: 's1',
      status: 'uploaded',
      ingest_origin: 2,
      recording_kind: 2,
      audio_bytes: 2_640_000,
      recording_device: {
        platform: 'recorder',
        name: 'Arkme 录音器',
        serial_number: '2658DB36AE42A1F8',
        firmware_version: '2.5.1',
      },
      origin: pendantOrigin,
      capture_telemetry: {
        schema_version: 1,
        battery_curve_version: 1,
        start_battery_pct: 94,
        end_battery_pct: 89,
        remaining_storage_bytes: 207_826_944,
        end_status: 'segment_continue',
        wear_context: {
          segment_index: 3,
          segment_count: 21,
          start_at: day + 1000,
          end_at: day + 37_537_000,
          total_duration_ms: 37_536_000,
          total_audio_bytes: 48_000_000,
          start_battery_pct: 94,
          end_battery_pct: 20,
        },
      },
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={item} accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="录音详情"]')!
    expect(dialog.textContent).toContain('吊坠 A1F8 (2658DB36AE42A1F8)')
    expect(dialog.textContent).not.toContain('v2.5.1')
    expect(dialog.textContent).not.toContain('2.5.1')
    expect(dialog.textContent).not.toContain('mV')
    expect(dialog.textContent).toContain('充电盒 Wi-Fi 自动同步 · 硬件身份已校验 · 全天候录音')
    expect(dialog.textContent).toContain('音频大小')
    expect(dialog.textContent).toContain('2.5 MB')
    expect(dialog.textContent).toContain('录制电量')
    expect(dialog.textContent).toContain('94% → 89%')
    expect(dialog.textContent).toContain('可录音空间（录制结束时）')
    expect(dialog.textContent).toContain('198.2 MB')
    expect(dialog.textContent).toContain('结束方式')
    expect(dialog.textContent).toContain('连续分段保存')
    expect(dialog.textContent).toContain('所属连续佩戴')
    expect(dialog.textContent).toContain('第 3/21 段')
    expect(dialog.textContent).toContain('94% → 20%')
  })

  it('hides all hardware telemetry rows for shared or non-hardware recordings', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const item: PublicRecordingImportHistoryItem = {
      taskKey: 't2', sessionRef: 's-shared', ownership: 'other', fileName: 'shared.opus',
      fileSize: 1024, parsedSize: 1024, durationMillis: 60_000,
      startAtMillis: day + 1000, endAtMillis: day + 61_000,
      progress: null, status: 'completed', statusDetail: '已完成',
      createdAtMillis: day + 1000, updatedAtMillis: day + 61_000,
    }
    mock.call.mockResolvedValue({
      session_id: 's-shared',
      status: 'uploaded',
      ingest_origin: 0,
      // Even if a stale/mock payload accidentally carried capture_telemetry, non-hardware must ignore it.
      capture_telemetry: {
        schema_version: 1,
        start_battery_pct: 90,
        end_battery_pct: 50,
        remaining_storage_bytes: 0,
        end_status: 'docked',
      },
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={item} accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="录音详情"]')!
    expect(dialog.textContent).not.toContain('录制电量')
    expect(dialog.textContent).not.toContain('可录音空间（录制结束时）')
    expect(dialog.textContent).not.toContain('结束方式')
    expect(dialog.textContent).not.toContain('所属连续佩戴')
  })

  it('renders DeviceWearSessionsDialog with Host-safe suffix, 0 B storage, omitted absent battery, zero firmware/raw SN, and truncated notice', async () => {
    mock.call.mockResolvedValue({
      days: 14,
      truncated: true,
      sessions: [
        {
          cycle_id: 'wear-cycle-v1.opaqueKey0000000000000001',
          recorder_suffix: '6580',
          start_at: 1_765_321_416_000,
          end_at: 1_765_358_952_000,
          duration_ms: 37_536_000,
          segment_count: 12,
          audio_bytes: 24_000_000,
          remaining_storage_bytes: 0,
          end_status: 'storage_full',
        },
      ],
    })

    await act(async () => {
      root.render(<DeviceWearSessionsDialog accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="佩戴与续航记录"]')!
    expect(dialog.textContent).toContain('近 14 天 · 全部录音硬件')
    expect(dialog.textContent).not.toContain('录制电量')
    expect(dialog.textContent).not.toContain('0%')
    expect(dialog.textContent).toContain('可录音空间（录制结束时）')
    expect(dialog.textContent).toContain('0 B')
    expect(dialog.textContent).toContain('存储空间已满结束')
    expect(dialog.textContent).toContain('共 12 段录音')
    expect(dialog.textContent).toContain('吊坠 6580')
    expect(dialog.textContent).not.toContain('v2.5.1')
    expect(dialog.textContent).not.toContain('2658DB36AE426580')
    expect(dialog.textContent).not.toContain('mV')
    expect(dialog.textContent).toContain('记录较多，仅展示最近部分')
  })

  it('renders empty state and error retry cleanly in DeviceWearSessionsDialog', async () => {
    mock.call.mockRejectedValueOnce(new Error('network boom'))
    await act(async () => {
      root.render(<DeviceWearSessionsDialog accountKey="test:42" onClose={() => {}} />)
    })
    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="佩戴与续航记录"]')!
    expect(dialog.textContent).toContain('network boom')

    mock.call.mockResolvedValueOnce({ days: 14, sessions: [] })
    const retryBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.includes('重试'))!
    await act(async () => { retryBtn.click() })
    expect(dialog.textContent).toContain('暂无佩戴与续航记录')
    expect(dialog.textContent).not.toContain('记录较多，仅展示最近部分')
  })

  it('renders calm truncation notice instead of empty claim when sessions=[] and truncated=true', async () => {
    mock.call.mockResolvedValueOnce({ days: 14, sessions: [], truncated: true })
    await act(async () => {
      root.render(<DeviceWearSessionsDialog accountKey="test:42" onClose={() => {}} />)
    })
    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="佩戴与续航记录"]')!
    expect(dialog.textContent).toContain('记录较多，仅展示最近部分')
    expect(dialog.textContent).not.toContain('暂无佩戴与续航记录')
  })
})
