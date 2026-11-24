import type { RecordingUploadLocation } from '../../recording-snapshot.js'
import { convertBaiduPoints, loadBaiduMaps, type BaiduMaps } from '../baidu-map.js'

/** Reverse only the original upload observation, before its immutable first write.
 * This lives in the metadata outbox; audio never waits for SDK load or geocoding. */
export async function enrichRecordingUploadAddress(
  location: RecordingUploadLocation,
  browserAk: string,
  options: { timeoutMillis?: number; loadMaps?: (key: string) => Promise<BaiduMaps> } = {},
): Promise<RecordingUploadLocation> {
  if (location.status !== 'available' || location.address || !browserAk.trim()
    || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return location
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const address = await Promise.race([
      (async () => {
        const sdk = await (options.loadMaps ?? loadBaiduMaps)(browserAk)
        controller.signal.throwIfAborted()
        if (!sdk.Geocoder) return undefined
        // Baidu reverse geocoding consumes BD09; the persisted observation stays WGS84.
        const [point] = await convertBaiduPoints(sdk, [{ lng: location.longitude!, lat: location.latitude! }], new Map(), controller.signal)
        controller.signal.throwIfAborted()
        return await new Promise<string | undefined>(resolve => {
          new sdk.Geocoder!().getLocation(point!, result => {
            if (controller.signal.aborted || typeof result?.address !== 'string') { resolve(undefined); return }
            // Audio allows at most 1024 UTF-8 bytes. Never split Unicode characters.
            resolve(Array.from(result.address.trim()).slice(0, 256).join('') || undefined)
          })
        })
      })(),
      new Promise<undefined>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(undefined) }, options.timeoutMillis ?? 5_000) }),
    ])
    return address ? { ...location, address } : location
  } catch { return location }
  finally { clearTimeout(timer); controller.abort() }
}
