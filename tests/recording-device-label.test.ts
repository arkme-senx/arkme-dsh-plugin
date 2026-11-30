import { expect, it } from 'vitest'
import { recordingDeviceLabel } from '../src/recording-snapshot.js'
it('shows the full hardware SN beneath the recorder name', () => {
 expect(recordingDeviceLabel({platform:'recorder',name:'Arkme 录音器',serial_number:'2658DB36AE426580'}, '未记录')).toBe('Arkme 录音器\nSN：2658DB36AE426580')
})
it('preserves old device names and missing values', () => {
 expect(recordingDeviceLabel({platform:'ios',name:' 我的手机 '}, '未记录')).toBe('我的手机')
 expect(recordingDeviceLabel(undefined, '未记录')).toBe('未记录')
 expect(recordingDeviceLabel({platform:'desktop'}, '未记录')).toBe('未记录')
})
