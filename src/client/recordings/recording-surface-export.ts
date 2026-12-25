/** Deferred Blob URL revocation avoids cancelling browser downloads before navigation reads the object URL. */
const DOWNLOAD_URL_REVOKE_DELAY_MS = 60_000

export function downloadRecordingText(content: string, fileName: string): boolean {
  if (content === '') return false
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, DOWNLOAD_URL_REVOKE_DELAY_MS)
  return true
}
