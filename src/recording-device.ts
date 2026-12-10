// PARITY_SPEC: docs/feature-parity/audio-source-traceability.md (跨端对齐必读：录音来源追溯 Host 加密令牌、脱敏与展示契约)
import { execFile } from 'node:child_process'
import { hostname, platform } from 'node:os'
import type { ArkmeRecordingUploadChannel } from './recording-origin.js'
import type { RecordingDevice } from './recording-snapshot.js'

let cachedComputerName: Promise<string> | undefined

function readComputerName(): Promise<string> {
  if (cachedComputerName !== undefined) return cachedComputerName
  cachedComputerName = (async () => {
    let name = hostname()
    if (platform() === 'darwin') {
      name = await new Promise<string>(resolve => {
        execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 1_000, maxBuffer: 4_096 }, (error, stdout) => {
          resolve(error ? name : stdout.trim() || name)
        })
      })
    }
    // Audio's name field is at most 256 UTF-8 bytes and rejects control characters.
    return Array.from(name.replace(/\p{Cc}/gu, '').trim()).slice(0, 64).join('')
  })()
  return cachedComputerName
}

export interface LocalRecordingDeviceOptions {
  deviceUid?: string
  uploadChannel?: Extract<ArkmeRecordingUploadChannel, 'pc_direct'>
}

/**
 * Physical capture identity of the local desktop running this Host.
 * Used strictly for local microphone direct captures (`pc_direct`), never for imported external files.
 */
export async function localRecordingDevice(options: LocalRecordingDeviceOptions = {}): Promise<RecordingDevice> {
  const name = await readComputerName()
  return {
    platform: 'desktop',
    ...(name ? { name } : {}),
    ...(options.deviceUid ? { device_uid: options.deviceUid } : {}),
    ...(options.uploadChannel ? { upload_channel: options.uploadChannel } : {}),
  }
}

/**
 * Channel-only descriptor for external audio files manually imported from PC.
 * Deliberately omits the uploading Host's ComputerName and device_uid so the uploader
 * machine is never conflated with the original recording device.
 */
export function pcImportChannelDevice(sourceTag?: string): RecordingDevice {
  const cleanTag = sourceTag?.trim()
  return {
    platform: 'desktop',
    upload_channel: 'pc_import',
    ...(cleanTag ? { source_tag: cleanTag } : {}),
  }
}
