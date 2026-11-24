import { afterEach, expect, it, vi } from 'vitest'
import { enrichRecordingUploadAddress } from '../src/client/recordings/recording-upload-address.js'
import type { BaiduMaps } from '../src/client/baidu-map.js'
const location = { status: 'available' as const, coordinate_system: 'wgs84' as const, latitude: 31.23, longitude: 121.47, captured_at: 12345, accuracy_meters: 20 }
const geocode = vi.fn()
const sdk = { Point: class { constructor(public lng: number, public lat: number) {} }, Convertor: class { translate(points: any[], from: number, to: number, callback: Function) { expect([from,to]).toEqual([1,5]);callback({ status: 0, points: points.map(p=>({lng:p.lng+.01,lat:p.lat+.01})) }) } }, Geocoder: class { getLocation = geocode } } as unknown as BaiduMaps
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })
it('reverse geocodes converted coordinates and preserves the original observation', async () => {
  geocode.mockImplementation((point, callback) => { expect(point).toEqual({ lng: 121.48, lat: 31.240000000000002 });callback({ address: ' 上海市黄浦区人民大道 ' }) })
  const result = await enrichRecordingUploadAddress(location, 'public-browser-ak', { loadMaps: async () => sdk })
  expect(result).toEqual({ ...location, address: '上海市黄浦区人民大道' })
  expect(location).not.toHaveProperty('address')
})
it('keeps coordinates when SDK loading is hung or reverse geocoding fails', async () => {
  vi.useFakeTimers()
  const pending = enrichRecordingUploadAddress(location, 'ak', { loadMaps: () => new Promise(() => {}) })
  await vi.advanceTimersByTimeAsync(5000); expect(await pending).toBe(location)
  geocode.mockImplementation((_point, callback) => callback(null))
  expect(await enrichRecordingUploadAddress(location, 'ak', { loadMaps: async () => sdk })).toBe(location)
})
it('ignores a late reverse result after timeout and never replaces a frozen address', async () => {
  vi.useFakeTimers(); let callback!: (result: { address: string }) => void
  geocode.mockImplementation((_point, next) => { callback = next })
  const pending = enrichRecordingUploadAddress(location, 'ak', { loadMaps: async () => sdk })
  await vi.advanceTimersByTimeAsync(5000); const result = await pending
  callback({ address: 'late address' }); expect(result).toBe(location)
  const frozen = { ...location, address: 'original address' }, loadMaps = vi.fn(async () => sdk)
  expect(await enrichRecordingUploadAddress(frozen, 'ak', { loadMaps })).toBe(frozen);expect(loadMaps).not.toHaveBeenCalled()
})
it('does not request a map for denied location and bounds address bytes', async () => {
  const loadMaps=vi.fn(async()=>sdk),denied={status:'denied' as const,coordinate_system:'wgs84' as const}
  expect(await enrichRecordingUploadAddress(denied,'ak',{loadMaps})).toBe(denied);expect(loadMaps).not.toHaveBeenCalled()
  geocode.mockImplementation((_point, callback)=>callback({address:'😀'.repeat(1000)}))
  const result=await enrichRecordingUploadAddress(location,'ak',{loadMaps})
  expect(new TextEncoder().encode(result.address!).length).toBeLessThanOrEqual(1024)
})
