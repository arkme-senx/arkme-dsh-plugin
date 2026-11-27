import { execFile } from 'node:child_process'
import { hostname, platform } from 'node:os'
import type { RecordingDevice } from './recording-snapshot.js'

/** Called only through the local, same-origin recording bridge, at capture start. */
export async function localRecordingDevice(): Promise<RecordingDevice> {
  let name = hostname()
  if (platform() === 'darwin') {
    name = await new Promise<string>(resolve => {
      execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 1_000, maxBuffer: 4_096 }, (error, stdout) => {
        resolve(error ? name : stdout.trim() || name)
      })
    })
  }
  // Audio's name field is at most 256 UTF-8 bytes, including non-ASCII names.
  name = Array.from(name.trim()).slice(0, 64).join('')
  return { platform: 'desktop', ...(name ? { name } : {}) }
}
