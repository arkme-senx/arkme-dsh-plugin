import { expect, it } from 'vitest'
import {
  normalizeFirmwareVersion,
  recordingBatteryRangeLabel,
  recordingByteSizeLabel,
  recordingCaptureEndStatusLabel,
  recordingDeviceLabel,
} from '../src/recording-snapshot.js'

it('shows the full hardware SN and optional firmware beneath the recorder name', () => {
  expect(recordingDeviceLabel({ platform: 'recorder', name: 'Arkme 录音器', serial_number: '2658DB36AE426580' }, '未记录'))
    .toBe('Arkme 录音器\nSN：2658DB36AE426580')
  expect(recordingDeviceLabel({ platform: 'recorder', name: 'Arkme 录音器', serial_number: '2658DB36AE426580', firmware_version: '2.5.1' }, '未记录'))
    .toBe('Arkme 录音器\nSN：2658DB36AE426580 · v2.5.1')
  expect(recordingDeviceLabel({ platform: 'recorder', name: 'Arkme 录音器', serial_number: '2658DB36AE426580', firmware_version: 'v2.5.1' }, '未记录'))
    .toBe('Arkme 录音器\nSN：2658DB36AE426580 · v2.5.1')
  expect(normalizeFirmwareVersion('  ')).toBeUndefined()
})

it('preserves old device names and missing values', () => {
  expect(recordingDeviceLabel({ platform: 'ios', name: ' 我的手机 ' }, '未记录')).toBe('我的手机')
  expect(recordingDeviceLabel(undefined, '未记录')).toBe('未记录')
  expect(recordingDeviceLabel({ platform: 'desktop' }, '未记录')).toBe('未记录')
})

it('formats Track-A byte sizes, percent-only battery ranges, and calm end statuses without inventing zeros', () => {
  expect(recordingByteSizeLabel(207_826_944)).toBe('198.2 MB')
  expect(recordingByteSizeLabel(0)).toBe('0 B')
  expect(recordingByteSizeLabel(undefined)).toBeUndefined()
  expect(recordingByteSizeLabel(-1)).toBeUndefined()

  expect(recordingBatteryRangeLabel(94, 89)).toBe('94% → 89%')
  expect(recordingBatteryRangeLabel(94, undefined)).toBe('94%')
  expect(recordingBatteryRangeLabel(undefined, 20)).toBe('20%')
  expect(recordingBatteryRangeLabel(undefined, undefined)).toBeUndefined()
  expect(recordingBatteryRangeLabel(-1, 105)).toBeUndefined()

  expect(recordingCaptureEndStatusLabel('segment_continue')).toBe('连续分段保存')
  expect(recordingCaptureEndStatusLabel('docked')).toBe('放回充电盒结束')
  expect(recordingCaptureEndStatusLabel('low_battery')).toBe('低电量自动结束')
  expect(recordingCaptureEndStatusLabel('storage_full')).toBe('存储空间已满结束')
  expect(recordingCaptureEndStatusLabel('paused')).toBe('已暂停')
  expect(recordingCaptureEndStatusLabel('ended')).toBe('已结束')
  expect(recordingCaptureEndStatusLabel('unknown_future')).toBeUndefined()
})
