import { useEffect, useRef, useState } from 'react'
import { RECORDING_FILE_STORAGE_BATCH_LIMIT, type RecordingFileStorage, type RecordingFileStoragePage } from '../../recording-file-storage.js'
import { callArkme } from '../api.js'
import { arkmeIntlLocale, tr } from '../locale.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import { recordingFileKey, type RecordingFile } from './recording-day-files.js'

// Match the existing file list's 1024-based MB conversion. Keep small positive
// files visible instead of rounding them to a misleading zero.
const megabyteFormatters = Object.fromEntries(['zh-CN', 'en-US'].map(locale => [locale, {
  normal: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  small: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 6 }),
}]))
export function recordingMegabytesLabel(bytes: number): string {
  const megabytes = bytes / 1024 / 1024
  const formatters = megabyteFormatters[arkmeIntlLocale()]!
  return `${(megabytes > 0 && megabytes < 0.01 ? formatters.small : formatters.normal).format(megabytes)} MB`
}

export function useRecordingFileStorage(files: readonly RecordingFile[], active: boolean, refreshRevision: string) {
  const [observations, setObservations] = useState<Record<string, RecordingFileStorage>>({})
  const [error, setError] = useState(false)
  const [retryRevision, setRetryRevision] = useState(0)
  const latestTargetsRef = useRef<Array<{ key: string; sessionRef: string; version: string }>>([])
  const observedVersionRef = useRef<{ scope: string; versions: Map<string, string> }>({ scope: '', versions: new Map() })
  const targets: Array<{ key: string; sessionRef: string; version: string }> = []
  for (const file of files) {
    if ('sessionRef' in file) {
      const key = recordingFileKey(file)
      // Active tasks mint fresh sessionRef tokens on background progress polls; key storage
      // observations by stable task/file identity + status (and completed updatedAtMillis) so
      // 3s progress polling never cancels or re-queries storage for unchanged history files.
      const version = file.status === 'completed' ? `${file.status}:${file.updatedAtMillis}` : file.status
      targets.push({ key, sessionRef: file.sessionRef, version })
    }
  }
  latestTargetsRef.current = targets
  const signature = JSON.stringify(targets.map(item => [item.key, item.version]))
  useEffect(() => {
    if (!active) return
    const scopeKey = `${refreshRevision}:${retryRevision}`
    const resetScope = observedVersionRef.current.scope !== scopeKey
    if (resetScope) {
      observedVersionRef.current = { scope: scopeKey, versions: new Map() }
    }
    const currentTargets = latestTargetsRef.current
    const activeKeys = new Set(currentTargets.map(item => item.key))
    for (const key of [...observedVersionRef.current.versions.keys()]) {
      if (!activeKeys.has(key)) observedVersionRef.current.versions.delete(key)
    }
    setObservations(previous => {
      let pruned = false
      for (const key of Object.keys(previous)) {
        if (!activeKeys.has(key)) { pruned = true; break }
      }
      if (!pruned) return previous
      const next: Record<string, RecordingFileStorage> = {}
      for (const [key, value] of Object.entries(previous)) {
        if (activeKeys.has(key)) next[key] = value
      }
      return next
    })
    const pendingTargets = currentTargets.filter(item => resetScope || observedVersionRef.current.versions.get(item.key) !== item.version)
    if (pendingTargets.length === 0) {
      setError(false)
      return
    }
    const keyBySessionRef = new Map<string, { key: string; version: string }>()
    const refs: string[] = []
    for (const item of pendingTargets) {
      if (!keyBySessionRef.has(item.sessionRef)) {
        keyBySessionRef.set(item.sessionRef, { key: item.key, version: item.version })
        refs.push(item.sessionRef)
      }
    }
    const controller = new AbortController()
    setError(false)
    void (async () => {
      const received: Record<string, RecordingFileStorage> = {}
      const confirmedVersions: Array<[string, string]> = []
      let failed = false
      for (let offset = 0; offset < refs.length; offset += RECORDING_FILE_STORAGE_BATCH_LIMIT) {
        const batch = refs.slice(offset, offset + RECORDING_FILE_STORAGE_BATCH_LIMIT)
        try {
          const page = await withArkmeReadDeadline(signal => callArkme<RecordingFileStoragePage>('recordings.files.storage', { sessionRefs: batch }, signal), controller.signal)
          if (page.items.length !== batch.length || new Set(page.items.map(item => item.sessionRef)).size !== batch.length || page.items.some(item => !batch.includes(item.sessionRef) || !Number.isSafeInteger(item.bytes) || item.bytes < 0)) throw new Error('invalid storage response')
          if (controller.signal.aborted) return
          for (const item of page.items) {
            const meta = keyBySessionRef.get(item.sessionRef)
            if (meta) {
              received[meta.key] = item
              confirmedVersions.push([meta.key, meta.version])
            }
          }
        } catch {
          if (controller.signal.aborted) return
          failed = true
        }
      }
      if (controller.signal.aborted) return
      if (observedVersionRef.current.scope === scopeKey) {
        for (const [key, version] of confirmedVersions) {
          observedVersionRef.current.versions.set(key, version)
        }
      }
      setObservations(previous => {
        const next: Record<string, RecordingFileStorage> = {}
        for (const [key, value] of Object.entries(previous)) {
          if (activeKeys.has(key)) next[key] = value
        }
        Object.assign(next, received)
        return next
      })
      setError(failed)
    })()
    return () => controller.abort()
  }, [signature, active, refreshRevision, retryRevision])
  return { observations, error, retry: () => setRetryRevision(value => value + 1) }
}

export function RecordingFileStorageLabel({ value }: { value: RecordingFileStorage | undefined }) {
  if (!value) return null
  return <span tabIndex={0} title={tr('服务端已保存的音频大小，包含正式播放音频及增强补充音频；不包含原件、处理临时文件和算法对比产物。')}>{tr('云端 {size}', { size: recordingMegabytesLabel(value.bytes) })}</span>
}
