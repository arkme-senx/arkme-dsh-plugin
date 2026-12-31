// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (§5 设备中心列表、云端/USB 融合详情与录音器侧栏边界)
import {
  ArrowsClockwise,
  CaretDown,
  Check,
  Cloud,
  Copy,
  DownloadSimple,
  GearSix,
  HardDrives,
  MagnifyingGlass,
  Microphone,
  Plug,
  Warning,
  Waveform,
  X,
} from './DeviceIcons.js'
import { recordingBatchOffset } from '../../recording-time.js'
import { useArkmeEffectiveTimeZone } from '../display-time-zone.js'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { callArkme } from '../api.js'
import type { LocalRecorderAudio, LocalRecorderBatchImportResult, LocalRecorderDevice, LocalRecorderSnapshot, LocalRecorderRecordingPage } from '../../local-recorder/contract.js'
import type { CaseUpgradeConfirmConstraints, LocalCaseDiagnosticExport } from '../../local-case/contract.js'
import type {
  AdoptPendantResult,
  DeviceCenterOverview,
  DeviceSyncSettings,
  ProjectedCaseView,
  ProjectedPendingAdoption,
  ProjectedPendantView,
  RemoveNowResult,
} from '../../local-device/cloud-contract.js'
import type { PublicRecordingImportJob } from '../../recording-import-contract.js'
import { tr, useArkmeLocale } from '../locale.js'
import { parseArkmeLocalDateTime } from '../ArkmeLocalDateTimeInput.js'
import { CloudCaseDetail } from './CloudCaseDetail.js'
import { CaseStorageSheet } from './CaseStorageSheet.js'
import { CaseWifiSheet } from './CaseWifiSheet.js'
import { HardwareDevicesMiniAppPanel } from './HardwareDevicesMiniAppPanel.js'
import { arkmeHardwareDevicesMiniAppPref } from '../hardware-devices-miniapp-pref.js'
import { LegacyRecorderDetailPane, LegacyRecorderListPane } from './LegacyRecorderWorkspace.js'
import { formatStorageBytes as bytes } from './device-format.js'
import { LocalCaseDetail } from './LocalCaseDetail.js'
import { PendantDetailView, type FrozenRemovalRequest } from './PendantDetailView.js'
import recorderCss from './local-recorder.css?inline'

type StructuredNotice = { kind: 'import_accepted' | 'info' | 'warning'; text: string }

const localDate = (stamp: number | null, zone: string) => stamp === null ? '' : new Date(stamp + recordingBatchOffset(stamp, zone)).toISOString().slice(0, 23)

function Glyph({ name, size = 16 }: { name: 'wave' | 'case' | 'alert' | 'sync' | 'down' | 'search' | 'close' | 'chevron' | 'plug'; size?: number }) {
  const props = { size, 'aria-hidden': true as const, weight: 'regular' as const }
  switch (name) {
    case 'search': return <MagnifyingGlass {...props} />
    case 'close': return <X {...props} />
    case 'chevron': return <CaretDown {...props} />
    case 'wave': return <Waveform {...props} />
    case 'case': return <HardDrives {...props} />
    case 'alert': return <Warning {...props} />
    case 'sync': return <ArrowsClockwise {...props} />
    case 'down': return <DownloadSimple {...props} />
    case 'plug': return <Plug {...props} />
  }
}

function findBackgroundBanner(snap: LocalRecorderSnapshot | undefined) {
  if (!snap) return null
  const activeCase = (snap.cases ?? []).find(row => row.upgradeJob?.state === 'running' || row.upgradeJob?.doNotUnplug)
  if (activeCase?.upgradeJob) {
    const job = activeCase.upgradeJob
    const critical = Boolean(job.doNotUnplug)
    const pct = Math.max(0, Math.min(100, Math.round(job.progressPct)))
    return {
      targetValue: `case:${activeCase.id}`,
      critical,
      label: job.state === 'running'
        ? `${activeCase.name} · ${critical ? tr('升级中请勿拔线') : job.currentStepLabel} ${pct}%`
        : `${activeCase.name} · ${tr('待确认结果，请勿拔线')}`,
    }
  }
  const activePendantEntry = Object.values(snap.pendantUsbBySerial ?? {}).find(
    entry => entry.sync && ['mirroring', 'uploading', 'reclaiming'].includes(entry.sync.state),
  )
  if (activePendantEntry?.sync) {
    const s = activePendantEntry.sync
    const tail = activePendantEntry.recorderId.slice(-4).toUpperCase()
    const pct = s.state === 'mirroring' && s.totalBlocks > 0
      ? Math.min(99, Math.round((s.mirroredBlocks / s.totalBlocks) * 100))
      : s.state === 'uploading' && s.capturesTotal > 0
        ? Math.min(99, Math.round(((s.capturesUploaded + s.capturesSkipped) / s.capturesTotal) * 100))
        : null
    const stageLabel = s.state === 'reclaiming' ? tr('释放空间中') : s.state === 'uploading' ? tr('USB 上传') : tr('USB 同步')
    return {
      targetValue: `pendant:${activePendantEntry.recorderId}`,
      critical: s.state === 'reclaiming',
      label: `${tr('吊坠')} ${tail} · ${stageLabel} ${pct === null ? '…' : `${pct}%`}`,
    }
  }
  const syncingRec = (snap.devices ?? []).find(row => row.job?.state === 'syncing')
  if (syncingRec?.job) {
    const t = syncingRec.job.transfer
    const pct = t?.totalBlocks ? Math.floor(Math.max(0, Math.min(1, t.scannedBlocks / t.totalBlocks)) * 100) : null
    return {
      targetValue: `recorder:${syncingRec.id}`,
      critical: false,
      label: `${syncingRec.name} · ${tr('后台读取')} ${pct === null ? '…' : `${pct}%`}`,
    }
  }
  return null
}

export function LocalRecorderEntry({ style, accountKey, mediaPath, onShowImports, onImportsAccepted }: { style?: CSSProperties | undefined; accountKey?: string | undefined; mediaPath: string; onShowImports(): void; onImportsAccepted?: ((startTimestampsMillis: number[]) => void) | undefined }) {
  const [open, setOpen] = useState(false)
  const [initialTarget, setInitialTarget] = useState('')
  const [forceLegacyWorkspace, setForceLegacyWorkspace] = useState(false)
  const [useMiniApp, setUseMiniApp] = useState(() => arkmeHardwareDevicesMiniAppPref.isEnabled(accountKey))
  const [bgSnapshot, setBgSnapshot] = useState<LocalRecorderSnapshot>()

  useEffect(() => {
    setForceLegacyWorkspace(false)
    setUseMiniApp(arkmeHardwareDevicesMiniAppPref.isEnabled(accountKey))
    return arkmeHardwareDevicesMiniAppPref.subscribe(() => {
      setUseMiniApp(arkmeHardwareDevicesMiniAppPref.isEnabled(accountKey))
    })
  }, [accountKey])

  // Lightweight zero-port-open passive watcher when panel is collapsed so running upgrades,
  // do-not-unplug guards, and connected badges remain visible without opening any serial port.
  useEffect(() => {
    if (open || !accountKey) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const pollPassive = async () => {
      try {
        const snap = await callArkme<LocalRecorderSnapshot>('recorders.local.snapshot', {}, controller.signal)
        if (controller.signal.aborted) return
        setBgSnapshot(snap)
        const hasActive = Boolean(findBackgroundBanner(snap))
        if (hasActive) {
          timer = setTimeout(() => { void pollPassive() }, 3000)
        }
      } catch {
        /* Passive background indicator stays silent in webMode or on transient read errors. */
      }
    }
    void pollPassive()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [open, accountKey])

  const banner = !open ? findBackgroundBanner(bgSnapshot) : null
  const anyConnected = Boolean(
    (bgSnapshot?.cases ?? []).some(c => c.connected) ||
      (bgSnapshot?.devices ?? []).some(d => d.connected) ||
      (bgSnapshot?.presentRecorderSerials?.length ?? 0) > 0,
  )
  const openWithTarget = (target = '') => {
    setForceLegacyWorkspace(false)
    setInitialTarget(target)
    setOpen(true)
  }

  return <>
    <button
      type="button"
      style={style}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => openWithTarget('')}
    >
      <Waveform size={16} aria-hidden />
      <span>{tr('本地设备')}</span>
      {(banner || anyConnected) && (
        <span
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            marginLeft: 'auto',
            background: banner?.critical ? '#dc2626' : banner ? '#1677ff' : '#22c55e',
          }}
        />
      )}
    </button>
    {banner && (
      <button
        type="button"
        role="status"
        aria-label={banner.label}
        onClick={() => openWithTarget(banner.targetValue)}
        style={{
          gridColumn: '1 / -1',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          width: '100%',
          padding: '8px 10px',
          borderRadius: 10,
          border: `1px solid ${banner.critical ? 'rgba(220,38,38,.35)' : 'rgba(22,119,255,.3)'}`,
          background: banner.critical ? 'rgba(220,38,38,.08)' : 'rgba(22,119,255,.08)',
          color: banner.critical ? '#b91c1c' : '#1677ff',
          fontSize: 12,
          fontWeight: 600,
          textAlign: 'left',
          cursor: 'pointer',
        }}
      >
        <Plug size={14} aria-hidden />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{banner.label}</span>
        <span style={{ flexShrink: 0, textDecoration: 'underline' }}>{tr('查看进度')}</span>
      </button>
    )}
    {open && (
      accountKey && useMiniApp && !forceLegacyWorkspace ? (
        <HardwareDevicesMiniAppPanel
          key={`hw-miniapp:${accountKey}`}
          accountKey={accountKey}
          onSnapshotChange={setBgSnapshot}
          onClose={() => { setOpen(false); setForceLegacyWorkspace(false) }}
          onSwitchToLegacy={(target = '') => {
            setInitialTarget(target)
            setForceLegacyWorkspace(true)
          }}
        />
      ) : (
        <LocalRecorderPanel
          key={accountKey ?? 'local'}
          accountKey={accountKey}
          initialTarget={initialTarget}
          mediaPath={mediaPath}
          onSnapshotChange={setBgSnapshot}
          onClose={() => { setOpen(false); setForceLegacyWorkspace(false) }}
          onSwitchToMiniApp={accountKey ? () => {
            arkmeHardwareDevicesMiniAppPref.setEnabled(accountKey, true)
            setForceLegacyWorkspace(false)
          } : undefined}
          onShowImports={onShowImports}
          onImportsAccepted={onImportsAccepted}
        />
      )
    )}
  </>
}

export function LocalRecorderPanel({
  accountKey,
  mediaPath,
  onClose,
  onSwitchToMiniApp,
  onShowImports,
  onImportsAccepted,
  initialTarget = '',
  onSnapshotChange,
}: {
  accountKey?: string | undefined
  mediaPath: string
  onClose(): void
  onSwitchToMiniApp?: (() => void) | undefined
  onShowImports(): void
  onImportsAccepted?: ((startTimestampsMillis: number[]) => void) | undefined
  initialTarget?: string | undefined
  onSnapshotChange?: ((snapshot: LocalRecorderSnapshot) => void) | undefined
}) {
  useArkmeLocale()
  const cloudModeEnabled = Boolean(accountKey)
  const displayTimeZone = useArkmeEffectiveTimeZone()
  const [editZone, setEditZone] = useState(displayTimeZone)
  const [offsetMinutes, setOffsetMinutes] = useState<number>()
  const [snapshot, setSnapshot] = useState<LocalRecorderSnapshot>()
  const [overview, setOverview] = useState<DeviceCenterOverview>()
  const [selectedTarget, setSelectedTarget] = useState(initialTarget)
  const [wifiSheetViewKey, setWifiSheetViewKey] = useState<string | null>(null)
  const [storageSheetViewKey, setStorageSheetViewKey] = useState<string | null>(null)
  const [recordingId, setRecordingId] = useState('')
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([])
  const [batchOwnership, setBatchOwnership] = useState<'self' | 'other'>('self')
  const [discovering, setDiscovering] = useState(false)
  const [busyActions, setBusyActions] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<StructuredNotice | null>(null)
  const [prepared, setPrepared] = useState<{ recordingId: string; audio: LocalRecorderAudio }>()
  const [startAt, setStartAt] = useState('')
  const [ownership, setOwnership] = useState<'self' | 'other'>('self')
  const [importOpen, setImportOpen] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [sidebarWidth, setSidebarWidth] = useState(320)
  const [copiedDirectTail, setCopiedDirectTail] = useState(false)
  const lifetime = useRef<AbortController | undefined>(undefined)
  const audio = useRef<HTMLAudioElement>(null)
  const panel = useRef<HTMLElement>(null)
  const detailRef = useRef<HTMLElement>(null)
  const selected = useRef('')
  const selectionEpochRef = useRef(0)
  const activeTargetRef = useRef('')
  const hasActiveDirectUsbSyncRef = useRef(false)
  const startDirty = useRef(false)
  const drag = useRef<{ x: number; width: number } | undefined>(undefined)

  const acceptSnapshot = (value: LocalRecorderSnapshot) => {
    setSnapshot(previous => {
      const next: LocalRecorderSnapshot = {
        ...value,
        devices: (value.devices ?? []).map(row => {
          const old = (previous?.devices ?? []).find(item => item.id === row.id && item.updatedAtMillis === row.updatedAtMillis)
          return old && old.recordings.length > row.recordings.length ? { ...row, recordings: old.recordings } : row
        }),
      }
      onSnapshotChange?.(next)
      return next
    })
  }

  const acceptOverview = (value: DeviceCenterOverview) => {
    setOverview(previous => {
      if (!previous) return value
      return {
        ...value,
        directRecorders: value.directRecorders.map(row => {
          const old = previous.directRecorders.find(item => item.id === row.id && item.updatedAtMillis === row.updatedAtMillis)
          return old && old.recordings.length > row.recordings.length ? { ...row, recordings: old.recordings } : row
        }),
      }
    })
    // Also mirror local USB subset to bgSnapshot so collapsed status pill stays accurate.
    const localCases = value.cases
      .map(c => c.localCase)
      .filter((lc): lc is NonNullable<typeof lc> => lc !== null)
    const allPendants = [...value.cases.flatMap(c => c.boundPendants), ...value.unassignedPendants]
    const presentRecorderSerials: string[] = []
    const pendantUsbBySerial: NonNullable<LocalRecorderSnapshot['pendantUsbBySerial']> = {}
    for (const p of allPendants) {
      if (!p.directUsb) continue
      const key = p.id.toUpperCase()
      if (p.directUsb.portPresent) presentRecorderSerials.push(key)
      pendantUsbBySerial[key] = {
        recorderId: key,
        portPresent: p.directUsb.portPresent,
        firmwareVersion: p.directUsb.firmwareVersion,
        storage: p.directUsb.storage,
        sync: p.directUsb.sync,
        updatedAtMs: p.directUsb.updatedAtMs,
      }
    }
    const synthesized: LocalRecorderSnapshot = {
      supported: value.desktopUsbSupported,
      devices: value.directRecorders,
      cases: localCases,
      casePortsPresent: value.casePortsPresent,
      recorderPortsPresent: value.recorderPortsPresent,
      recoveryPortsPresent: value.recoveryPortsPresent,
      presentRecorderSerials,
      pendantUsbBySerial,
    }
    acceptSnapshot(synthesized)
  }

  // Strictly passive snapshot / cloud overview polling: NEVER auto-opens CP210x serial ports on dialog open.
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    let consecutiveErrors = 0
    const poll = async (isFirst: boolean) => {
      try {
        if (cloudModeEnabled) {
          const nextOverview = await callArkme<DeviceCenterOverview>(
            'devices.hardware.overview',
            { refresh: true, background: !isFirst },
            controller.signal,
            isFirst ? undefined : { priority: 'background' },
          )
          if (controller.signal.aborted) return
          consecutiveErrors = 0
          acceptOverview(nextOverview)
        } else {
          const value = await callArkme<LocalRecorderSnapshot>('recorders.local.snapshot', {}, controller.signal)
          if (controller.signal.aborted) return
          consecutiveErrors = 0
          acceptSnapshot(value)
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        // If cloud overview fails in Desktop mode on first open, still try passive local USB snapshot!
        if (cloudModeEnabled) {
          try {
            const fallbackSnap = await callArkme<LocalRecorderSnapshot>('recorders.local.snapshot', {}, controller.signal)
            if (!controller.signal.aborted) acceptSnapshot(fallbackSnap)
          } catch {
            /* Ignore in webMode or when local USB unavailable. */
          }
        }
        consecutiveErrors += 1
        setError(cause instanceof Error ? cause.message : '设备状态读取失败')
      } finally {
        if (!controller.signal.aborted) {
          const activePendantSync = Boolean(
            hasActiveDirectUsbSyncRef.current,
          )
          const baseDelay = activePendantSync ? 1500 : cloudModeEnabled ? 5000 : 2000
          const delayMs = consecutiveErrors === 0
            ? baseDelay
            : Math.min(20_000, baseDelay * (2 ** Math.min(consecutiveErrors - 1, 3)))
          timer = setTimeout(() => { void poll(false) }, delayMs)
        }
      }
    }
    void poll(true)
    const previousFocus = document.activeElement as HTMLElement | null
    panel.current?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'Tab') {
        const nodes = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [role="separator"], a[href]')
        const visible = nodes ? [...nodes].filter(node => node.getClientRects().length) : []
        const first = visible[0], last = visible.at(-1), active = document.activeElement
        const outside = !active || active === panel.current || !panel.current?.contains(active)
        if (!first || !last) { event.preventDefault(); panel.current?.focus() }
        else if (event.shiftKey && (active === first || outside)) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && (active === last || outside)) { event.preventDefault(); first.focus() }
      }
    }
    const move = (event: PointerEvent) => { if (drag.current) setSidebarWidth(Math.max(280, Math.min(380, drag.current.width + event.clientX - drag.current.x))) }
    const stopDrag = () => { drag.current = undefined }
    window.addEventListener('keydown', escape); window.addEventListener('pointermove', move); window.addEventListener('pointerup', stopDrag)
    return () => {
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stopDrag)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [cloudModeEnabled])

  // Derive unified list of entities
  const effectiveAccountKey = overview?.accountKey ?? accountKey ?? ''
  const projectedCases: ProjectedCaseView[] = overview?.cases ?? []
  const unassignedPendants: ProjectedPendantView[] = overview?.unassignedPendants ?? []
  const allBoundPendants: ProjectedPendantView[] = [
    ...projectedCases.flatMap(c => c.boundPendants),
    ...unassignedPendants,
  ]
  const boundPendantSerialSet = new Set(allBoundPendants.map(p => p.id.trim().toUpperCase()))
  hasActiveDirectUsbSyncRef.current = allBoundPendants.some(
    p => Boolean(p.directUsb?.sync && ['mirroring', 'uploading', 'reclaiming'].includes(p.directUsb.sync.state)),
  )
  const cases = snapshot?.cases ?? []
  // Unify direct recorder list across overview & snapshot so sync/stop & pagination stay consistent in logged-in mode.
  // Bound cloud pendants are fused onto their own cloud cards and NEVER duplicated here.
  const recorders: LocalRecorderDevice[] = (() => {
    const base = overview?.directRecorders ?? snapshot?.devices ?? []
    const snapDevices = (snapshot?.devices ?? []).filter(row => {
      const serial = row.serialNumber?.trim().toUpperCase() ?? ''
      return !(serial && boundPendantSerialSet.has(serial))
    })
    if (!overview || snapDevices.length === 0) return base
    const merged = base.map(row => {
      const snapRow = snapDevices.find(item => item.id === row.id)
      if (!snapRow) return row
      if (snapRow.updatedAtMillis > row.updatedAtMillis) return snapRow
      if (snapRow.updatedAtMillis === row.updatedAtMillis && snapRow.recordings.length > row.recordings.length) {
        return { ...row, recordings: snapRow.recordings }
      }
      if (snapRow.job?.state === 'syncing' && row.job?.state !== 'syncing') return snapRow
      return row
    })
    for (const snapRow of snapDevices) {
      if (!merged.some(row => row.id === snapRow.id)) merged.push(snapRow)
    }
    return merged
  })()
  const desktopUsbSupported = overview ? overview.desktopUsbSupported : snapshot?.supported !== false

  const explicitProjectedCase =
    projectedCases.find(row => row.viewKey === selectedTarget) ??
    (selectedTarget.startsWith('case:')
      ? (projectedCases.find(row => row.id === selectedTarget.slice(5) && !row.localCase?.telemetryRedacted) ??
         projectedCases.find(row => row.id === selectedTarget.slice(5)))
      : undefined)
  const explicitLocalCase = !explicitProjectedCase && selectedTarget.startsWith('case:')
    ? cases.find(row => row.id === selectedTarget.slice(5))
    : undefined
  const explicitPendant = selectedTarget.startsWith('pendant:')
    ? allBoundPendants.find(row => row.id === selectedTarget.slice(8))
    : undefined
  const explicitRecorder = selectedTarget.startsWith('recorder:')
    ? recorders.find(row => row.id === selectedTarget.slice(9))
    : undefined
  const explicitSettings = selectedTarget === 'settings'

  const activeProjectedCase = explicitProjectedCase ?? (
    !explicitLocalCase && !explicitPendant && !explicitRecorder && !explicitSettings
      ? (projectedCases.find(c => c.localCase?.connected && !c.localCase.telemetryRedacted) ?? projectedCases[0])
      : undefined
  )
  const activeCase = !activeProjectedCase
    ? (explicitLocalCase ?? (
        !explicitPendant && !explicitRecorder && !explicitSettings
          ? (cases.find(row => row.connected) ?? (recorders.some(row => row.connected) ? undefined : cases[0]))
          : undefined
      ))
    : undefined
  const activePendant = explicitPendant ?? (
    !activeProjectedCase && !activeCase && !explicitRecorder && !explicitSettings
      ? unassignedPendants[0]
      : undefined
  )
  const device = explicitRecorder ?? (
    !activeProjectedCase && !activeCase && !activePendant && !explicitSettings
      ? recorders[0]
      : undefined
  )

  const activeTargetValue = explicitSettings
    ? 'settings'
    : activeProjectedCase
      ? activeProjectedCase.viewKey
      : activeCase
        ? `case:${activeCase.id}`
        : activePendant
          ? `pendant:${activePendant.id}`
          : device
            ? `recorder:${device.id}`
            : ''

  const anyConnected = Boolean(
    activeProjectedCase?.localCase?.connected ??
      activeCase?.connected ??
      device?.connected ??
      (activeProjectedCase?.observation.channel === 'cloud_live'),
  )
  const recording = device?.recordings.find(row => row.id === recordingId)
  selected.current = recording?.id ?? ''
  const startAtMillis = parseArkmeLocalDateTime(startAt, editZone, offsetMinutes)
  const syncing = device?.job?.state === 'syncing', transfer = device?.job?.transfer
  const progress = transfer?.totalBlocks ? Math.max(0, Math.min(1, transfer.scannedBlocks / transfer.totalBlocks)) : null
  const mediaUrl = (ref: string, download = false) => `${mediaPath.replace(/\/media$/, '')}/recording/local-audio?ref=${encodeURIComponent(ref)}${download ? '&download=1' : ''}`

  useEffect(() => { if (!recordingId && device?.recordings[0]) setRecordingId(device.recordings[0].id) }, [device?.id, device?.recordings, recordingId])
  useEffect(() => {
    startDirty.current = false
    setPrepared(undefined)
    setEditZone(displayTimeZone)
    setOffsetMinutes(recording?.startAtMillis == null ? undefined : recordingBatchOffset(recording.startAtMillis, displayTimeZone) / 60_000)
    setStartAt(localDate(recording?.startAtMillis ?? null, displayTimeZone))
    setOwnership('self')
    setNotice(null)
    setImportOpen(false)
    setPosition(0)
    setPlaying(false)
  }, [recording?.id])
  useEffect(() => {
    if (!startDirty.current) {
      setEditZone(displayTimeZone)
      setOffsetMinutes(recording?.startAtMillis == null ? undefined : recordingBatchOffset(recording.startAtMillis, displayTimeZone) / 60_000)
      setStartAt(localDate(recording?.startAtMillis ?? null, displayTimeZone))
    }
  }, [recording?.id, recording?.startAtMillis, displayTimeZone])

  const runTargetAction = async (scopeKey: string, actionName: string, run: () => Promise<void>) => {
    if (busyActions[scopeKey]) return
    setBusyActions(prev => ({ ...prev, [scopeKey]: actionName }))
    setError('')
    setNotice(null)
    try {
      await run()
    } catch (cause) {
      if (!lifetime.current?.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '设备操作未完成')
      }
    } finally {
      if (!lifetime.current?.signal.aborted) {
        setBusyActions(prev => {
          const next = { ...prev }
          delete next[scopeKey]
          return next
        })
      }
    }
  }

  const refreshCloudOverview = async (bypassInFlight = false): Promise<DeviceCenterOverview | undefined> => {
    if (!cloudModeEnabled) return undefined
    const next = await callArkme<DeviceCenterOverview>(
      'devices.hardware.overview',
      { refresh: true, bypassInFlight },
      lifetime.current?.signal,
    )
    if (!lifetime.current?.signal.aborted) {
      acceptOverview(next)
      return next
    }
    return undefined
  }

  const activeCaseId = activeProjectedCase?.id ?? activeCase?.id ?? ''
  const activeCaseScope = activeCaseId ? `case:${activeCaseId}` : ''
  const activePendantScope = activePendant ? `pendant:${activePendant.id}` : ''
  const activeRecorderScope = device ? `recorder:${device.id}` : ''
  const activeCaseBusy = activeCaseScope ? (busyActions[activeCaseScope] ?? '') : ''
  const activePendantBusy = activePendantScope ? (busyActions[activePendantScope] ?? '') : ''
  const activeRecorderBusy = activeRecorderScope ? (busyActions[activeRecorderScope] ?? '') : ''

  activeTargetRef.current = activeTargetValue

  const selectTarget = (value: string, source: 'user' | 'auto' = 'user') => {
    if (source === 'user') selectionEpochRef.current += 1
    if (value === activeTargetRef.current) {
      setSelectedTarget(prev => (prev === value ? prev : value))
      return
    }
    setSelectedTarget(value)
    setRecordingId('')
    setBatchSelectedIds([])
    setPrepared(undefined)
  }

  // Reset detail scroll position cleanly whenever switching between devices / sections.
  useEffect(() => {
    detailRef.current?.scrollTo?.({ top: 0 })
  }, [activeTargetValue])

  // A running or doNotUnplug case upgrade stays visible in header & blocks concurrent USB discovery.
  const upgradingCase = cases.find(row => row.upgradeJob?.state === 'running' || row.upgradeJob?.doNotUnplug)
  const discoverDisabled = discovering || Boolean(upgradingCase) || !desktopUsbSupported

  const discover = (requestedCase?: { id: string; name: string }) => {
    if (discoverDisabled) return
    const epochAtStart = selectionEpochRef.current
    setDiscovering(true)
    setError('')
    setNotice(null)
    void (async () => {
      try {
        const snap = await callArkme<LocalRecorderSnapshot>('recorders.local.discover', {}, lifetime.current?.signal)
        if (!lifetime.current?.signal.aborted) {
          acceptSnapshot(snap)
          let nextOverview: DeviceCenterOverview | undefined
          if (cloudModeEnabled) {
            nextOverview = await refreshCloudOverview(false).catch(() => undefined)
          }
          if (lifetime.current?.signal.aborted) return
          const allConnectedCases = (snap.cases ?? []).filter(c => c.connected)
          const usableConnectedCases = allConnectedCases.filter(c => !c.telemetryRedacted)
          const connectedDevices = (snap.devices ?? []).filter(d => d.connected)
          const userMovedDuringDiscover = selectionEpochRef.current !== epochAtStart

          const resolveCaseViewKey = (item: { id: string; telemetryRedacted?: boolean }) => {
            if (item.telemetryRedacted) {
              const restricted = nextOverview?.cases.find(c => c.id === item.id && Boolean(c.localCase?.telemetryRedacted))
              return restricted ? restricted.viewKey : `case:${item.id}`
            }
            const normal = nextOverview?.cases.find(c => c.id === item.id && !c.localCase?.telemetryRedacted)
            return normal ? normal.viewKey : `case:${item.id}`
          }

          if (requestedCase) {
            const matched = allConnectedCases.find(c => c.id === requestedCase.id)
            if (matched) {
              if (!userMovedDuringDiscover) {
                selectTarget(resolveCaseViewKey(matched), 'auto')
              }
            } else if (usableConnectedCases.length > 0) {
              setNotice({
                kind: 'warning',
                text: `未检测到「${requestedCase.name}」的 USB 连接；当前已通过 USB 识别到「${usableConnectedCases[0]!.name}」。`,
              })
            } else if (allConnectedCases.length > 0) {
              if (!userMovedDuringDiscover) {
                selectTarget(resolveCaseViewKey(allConnectedCases[0]!), 'auto')
              }
            } else {
              setNotice({
                kind: 'warning',
                text: `未检测到「${requestedCase.name}」的 USB 连接，请确认 USB 数据线已插牢后重试。`,
              })
            }
          } else if (!userMovedDuringDiscover) {
            if (usableConnectedCases.length > 0) {
              const currentTarget = activeTargetRef.current
              const currentAlreadyUsbCase = usableConnectedCases.some(c => resolveCaseViewKey(c) === currentTarget)
              if (!currentAlreadyUsbCase) {
                selectTarget(resolveCaseViewKey(usableConnectedCases[0]!), 'auto')
              }
            } else if (allConnectedCases.length > 0) {
              selectTarget(resolveCaseViewKey(allConnectedCases[0]!), 'auto')
            } else {
              const directBoundPendant = nextOverview
                ? [...nextOverview.cases.flatMap(c => c.boundPendants), ...nextOverview.unassignedPendants].find(
                    p => !p.hostCaseId && p.directUsb?.portPresent,
                  )
                : undefined
              if (directBoundPendant) {
                selectTarget(`pendant:${directBoundPendant.id}`, 'auto')
              } else if (connectedDevices.length > 0) {
                const currentTarget = activeTargetRef.current
                const currentAlreadyConnectedRec = connectedDevices.some(d => `recorder:${d.id}` === currentTarget)
                if (!currentAlreadyConnectedRec && !currentTarget) {
                  selectTarget(`recorder:${connectedDevices[0]!.id}`, 'auto')
                }
              }
            }
          }
        }
      } catch (cause) {
        if (!lifetime.current?.signal.aborted) {
          setError(cause instanceof Error ? cause.message : '未检测到可用设备，请检查 USB 连接后重试')
        }
      } finally {
        if (!lifetime.current?.signal.aborted) setDiscovering(false)
      }
    })()
  }

  const sync = () => {
    if (!device) return
    void runTargetAction(activeRecorderScope, 'sync', async () => {
      const nextSnap = await callArkme<LocalRecorderSnapshot>(
        syncing ? 'recorders.local.stop' : 'recorders.local.sync',
        { deviceId: device.id },
        lifetime.current?.signal,
      )
      if (!lifetime.current?.signal.aborted) {
        acceptSnapshot(nextSnap)
        setOverview(prev => (prev ? { ...prev, directRecorders: nextSnap.devices } : prev))
      }
    })
  }

  const refreshCaseUsb = (caseId: string) => {
    if (!caseId) return
    void runTargetAction(`case:${caseId}`, 'case-refresh', async () => {
      const snap = await callArkme<LocalRecorderSnapshot>('recorders.local.case.refresh', { caseId }, lifetime.current?.signal)
      acceptSnapshot(snap)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
    })
  }

  const connectOrRefreshCaseUsb = (view: ProjectedCaseView) => {
    if (view.localCase) {
      refreshCaseUsb(view.id)
    } else {
      discover({ id: view.id, name: view.name })
    }
  }

  const upgradeCase = (caseId: string, confirmedTargets?: CaseUpgradeConfirmConstraints) => {
    if (!caseId) return
    // Smoothly bring the top 4-step upgrade progress card into view right when user confirms upgrade.
    detailRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' })
    void runTargetAction(`case:${caseId}`, 'case-upgrade', async () => {
      const snap = await callArkme<LocalRecorderSnapshot>(
        'recorders.local.case.upgrade',
        { caseId, ...(confirmedTargets ? { confirmedTargets } : {}) },
        lifetime.current?.signal,
      )
      acceptSnapshot(snap)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
    })
  }

  const exportCaseDiagnostics = async (caseId: string, shortId: string, silentNotice = false): Promise<boolean> => {
    if (!caseId) return false
    let exported = false
    await runTargetAction(`case:${caseId}`, 'case-diag', async () => {
      const payload = await callArkme<LocalCaseDiagnosticExport>('recorders.local.case.diagnostics', { caseId }, lifetime.current?.signal)
      if (lifetime.current?.signal.aborted) return
      const json = JSON.stringify(payload, null, 2)
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      if (typeof URL.createObjectURL === 'function') {
        const href = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = href
        link.download = `jotmo-case-${shortId}-diagnostics.json`
        document.body.append(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(href)
      }
      exported = true
      if (!silentNotice) setNotice({ kind: 'info', text: '已导出充电盒脱敏诊断文件' })
    })
    return exported
  }

  const adoptPendant = (adoption: ProjectedPendingAdoption) => {
    void runTargetAction(`case:${adoption.caseId}`, `adopt:${adoption.recorderId}`, async () => {
      const result = await callArkme<AdoptPendantResult>(
        'devices.hardware.adopt',
        { caseId: adoption.caseId, recorderId: adoption.recorderId, expectedExpiresAt: adoption.expiresAt },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      if (result.overview) acceptOverview(result.overview)
      else await refreshCloudOverview(true)
      setNotice({ kind: 'info', text: result.message })
    })
  }

  const removeCaseSet = (frozen: FrozenRemovalRequest) => {
    if (frozen.deviceIds.length === 0) return
    if (frozen.accountKey !== effectiveAccountKey) {
      setNotice({ kind: 'warning', text: '当前账号已变化，已取消本次移除操作，请核对后重试。' })
      return
    }
    void runTargetAction(frozen.targetKey, 'remove-set', async () => {
      const result = await callArkme<RemoveNowResult>(
        'devices.hardware.remove-now',
        {
          deviceIds: frozen.deviceIds,
          ...(frozen.expectedStates ? { expectedStates: frozen.expectedStates } : {}),
        },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      if (result.overview) acceptOverview(result.overview)
      else await refreshCloudOverview(true)
      if (result.outcome === 'removed') {
        setSelectedTarget('')
        setNotice({ kind: 'info', text: result.message })
      } else {
        setNotice({ kind: 'warning', text: result.message })
      }
    })
  }

  const removePendant = (frozen: FrozenRemovalRequest, assignedCaseId: string | null) => {
    if (frozen.deviceIds.length !== 1) return
    if (frozen.accountKey !== effectiveAccountKey) {
      setNotice({ kind: 'warning', text: '当前账号已变化，已取消本次移除操作，请核对后重试。' })
      return
    }
    void runTargetAction(frozen.targetKey, 'remove-pendant', async () => {
      const result = await callArkme<RemoveNowResult>(
        'devices.hardware.remove-now',
        {
          deviceIds: frozen.deviceIds,
          ...(frozen.expectedStates ? { expectedStates: frozen.expectedStates } : {}),
        },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      if (result.overview) acceptOverview(result.overview)
      else await refreshCloudOverview(true)
      if (result.outcome === 'removed') {
        setSelectedTarget(assignedCaseId ? `cloud:${assignedCaseId}` : '')
        setNotice({ kind: 'info', text: result.message })
      } else {
        setNotice({ kind: 'warning', text: result.message })
      }
    })
  }

  const probeDirectUsbPendant = (recorderId: string) => {
    void runTargetAction(`pendant:${recorderId}`, 'pendant-probe', async () => {
      const snap = await callArkme<LocalRecorderSnapshot>(
        'recorders.local.pendant.probe',
        { recorderId, ...(effectiveAccountKey ? { expectedAccountKey: effectiveAccountKey } : {}) },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      acceptSnapshot(snap)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
    })
  }

  const startDirectUsbPendantSync = (recorderId: string) => {
    void runTargetAction(`pendant:${recorderId}`, 'pendant-sync', async () => {
      const tzOffsetMs = -new Date().getTimezoneOffset() * 60_000
      const snap = await callArkme<LocalRecorderSnapshot>(
        'recorders.local.pendant.sync',
        { recorderId, tzOffsetMs, ...(effectiveAccountKey ? { expectedAccountKey: effectiveAccountKey } : {}) },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      acceptSnapshot(snap)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
    })
  }

  const stopDirectUsbPendantSync = (recorderId: string) => {
    void runTargetAction(`pendant:${recorderId}`, 'pendant-stop', async () => {
      const snap = await callArkme<LocalRecorderSnapshot>(
        'recorders.local.pendant.stop',
        { recorderId, ...(effectiveAccountKey ? { expectedAccountKey: effectiveAccountKey } : {}) },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      acceptSnapshot(snap)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
    })
  }

  const syncDirectUsbPendantTime = (recorderId: string) => {
    void runTargetAction(`pendant:${recorderId}`, 'pendant-time', async () => {
      const res = await callArkme<{ serverTimeMs: number; snapshot: LocalRecorderSnapshot }>(
        'recorders.local.pendant.sync-time',
        { recorderId, ...(effectiveAccountKey ? { expectedAccountKey: effectiveAccountKey } : {}) },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      if (res.snapshot) acceptSnapshot(res.snapshot)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
      setNotice({ kind: 'info', text: '已使用服务端可信时间完成吊坠时钟校准' })
    })
  }

  const reclaimDirectUsbPendantSpace = (recorderId: string) => {
    void runTargetAction(`pendant:${recorderId}`, 'pendant-reclaim', async () => {
      const res = await callArkme<{ acceptedBlocks: number; reclaimedBlocks: number; started?: boolean; snapshot: LocalRecorderSnapshot }>(
        'recorders.local.pendant.reclaim',
        { recorderId, ...(effectiveAccountKey ? { expectedAccountKey: effectiveAccountKey } : {}) },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      if (res.snapshot) acceptSnapshot(res.snapshot)
      if (cloudModeEnabled) await refreshCloudOverview(false).catch(() => undefined)
      setNotice({
        kind: 'info',
        text: res.started
          ? '已开始安全释放吊坠空间，请保持 USB 连接直至完成'
          : `已安全释放 ${res.acceptedBlocks} 个已入云录音区块（吊坠回收 ${res.reclaimedBlocks} 块）`,
      })
    })
  }

  const updateSyncSettings = (patch: { autoSummaryEnabled?: boolean; pushEnabled?: boolean }) => {
    void runTargetAction('settings', 'sync-settings', async () => {
      const updated = await callArkme<DeviceSyncSettings>(
        'devices.sync-settings.set',
        patch,
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      setOverview(prev => (prev ? { ...prev, syncSettings: updated } : prev))
      setNotice({ kind: 'info', text: '同步与整理设置已保存' })
    })
  }

  const prepare = async (download: boolean) => {
    if (!device || !recording) return
    const result = await callArkme<LocalRecorderAudio>('recorders.local.prepare', { deviceId: device.id, recordingId: recording.id }, lifetime.current?.signal)
    if (lifetime.current?.signal.aborted || selected.current !== recording.id) return
    setPrepared({ recordingId: recording.id, audio: result })
    if (download) {
      const link = document.createElement('a'); link.href = mediaUrl(result.ref, true); link.download = result.fileName
      document.body.append(link); link.click(); link.remove(); setNotice({ kind: 'info', text: '已打开 WAV 文件另存为' })
    } else setTimeout(() => { if (!lifetime.current?.signal.aborted && selected.current === recording.id) void audio.current?.play().catch(() => undefined) }, 0)
  }
  const play = () => {
    const newerAudio = recording?.info && prepared && recording.info.cachedDurationMillis > prepared.audio.durationMillis
    if (prepared?.recordingId === recording?.id && audio.current && (playing || !newerAudio)) {
      if (playing) audio.current.pause(); else void audio.current.play().catch(() => setError('播放未启动，请再点击一次播放'))
    } else void runTargetAction(activeRecorderScope, 'play', () => prepare(false))
  }

  const usage = device?.storage?.totalBytes ? Math.min(1, device.storage.usedBytes / device.storage.totalBytes) : 0
  const syncButton = <button type="button" className="arkme-rec-button" disabled={Boolean(activeRecorderBusy) || (!device?.connected && !syncing)} onClick={sync}>{tr(syncing ? '停止同步' : '同步新增录音')}</button>
  const discoverLabel = tr(discovering ? '正在查找…' : '查找设备')

  const handleLoadMoreRecordings = () => {
    if (!device) return
    void runTargetAction(activeRecorderScope, 'more', async () => {
      const page = await callArkme<LocalRecorderRecordingPage>(
        'recorders.local.recordings',
        { deviceId: device.id, offset: device.recordings.length, revision: device.updatedAtMillis },
        lifetime.current?.signal,
      )
      if (!lifetime.current?.signal.aborted) {
        setSnapshot(previous =>
          previous && {
            ...previous,
            devices: (previous.devices ?? []).map(row =>
              row.id === device.id && row.updatedAtMillis === page.revision
                ? { ...row, recordings: [...row.recordings, ...page.items] }
                : row,
            ),
          },
        )
        setOverview(previous =>
          previous && {
            ...previous,
            directRecorders: previous.directRecorders.map(row =>
              row.id === device.id && row.updatedAtMillis === page.revision
                ? { ...row, recordings: [...row.recordings, ...page.items] }
                : row,
            ),
          },
        )
      }
    })
  }

  const handleRunBatchImport = () => {
    if (!device) return
    const items = device.recordings
      .filter(r => batchSelectedIds.includes(r.id) && r.complete && r.startAtMillis !== null)
      .map(r => ({
        recordingId: r.id,
        startAtMillis: r.startAtMillis!,
        ownership: batchOwnership,
        timeZone: displayTimeZone,
      }))
    if (items.length === 0) return
    void runTargetAction(activeRecorderScope, 'import-batch', async () => {
      const res = await callArkme<LocalRecorderBatchImportResult>(
        'recorders.local.import-batch',
        { deviceId: device.id, items },
        lifetime.current?.signal,
      )
      if (lifetime.current?.signal.aborted) return
      setBatchSelectedIds([])
      if (res.accepted.length > 0) {
        onImportsAccepted?.(res.accepted.map(a => a.startAtMillis))
      }
      if (res.failed.length === 0) {
        setNotice({ kind: 'import_accepted', text: `已将 ${res.accepted.length} 条录音加入即我导入队列，等待云端处理完成` })
      } else {
        setNotice({ kind: 'warning', text: `已加入 ${res.accepted.length} 条录音队列，${res.failed.length} 条未导入：${res.failed[0]!.message}` })
      }
    })
  }

  const handleToggleBatchRecording = (id: string, checked: boolean) => {
    setBatchSelectedIds(prev => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter(item => item !== id)))
  }

  const handleConfirmSingleImport = () => {
    if (!device || !recording) return
    void runTargetAction(activeRecorderScope, 'import', async () => {
      await callArkme<PublicRecordingImportJob>(
        'recorders.local.import',
        { deviceId: device.id, recordingId: recording.id, startAtMillis, ownership, timeZone: editZone },
        lifetime.current?.signal,
      )
      if (!lifetime.current?.signal.aborted) {
        if (Number.isFinite(startAtMillis)) onImportsAccepted?.([startAtMillis!])
        setNotice({ kind: 'import_accepted', text: '已加入即我录音导入队列' })
        setImportOpen(false)
      }
    })
  }

  const legacyListPaneNode = device ? (
    <LegacyRecorderListPane
      device={device}
      recordingId={recordingId}
      syncing={Boolean(syncing)}
      progress={progress}
      activeRecorderBusy={activeRecorderBusy}
      batchOwnership={batchOwnership}
      batchSelectedIds={batchSelectedIds}
      syncButton={syncButton}
      onSelectRecording={setRecordingId}
      onChangeBatchOwnership={setBatchOwnership}
      onToggleBatchRecording={handleToggleBatchRecording}
      onRunBatchImport={handleRunBatchImport}
      onLoadMore={handleLoadMoreRecordings}
    />
  ) : null

  const legacyDetailPaneNode = device && recording ? (
    <LegacyRecorderDetailPane
      device={device}
      recording={recording}
      syncing={Boolean(syncing)}
      activeRecorderBusy={activeRecorderBusy}
      prepared={prepared}
      playing={playing}
      position={position}
      audioRef={audio}
      mediaUrl={mediaUrl}
      importOpen={importOpen}
      startAt={startAt}
      editZone={editZone}
      offsetMinutes={offsetMinutes}
      ownership={ownership}
      startAtMillis={startAtMillis}
      onPlay={play}
      onSeek={value => {
        if (audio.current) audio.current.currentTime = value
        setPosition(value)
      }}
      onTimeUpdate={setPosition}
      onPlayingChange={setPlaying}
      onAudioError={() => setError('本地音频暂不可用，请重新准备后重试')}
      onSaveWav={() => {
        void runTargetAction(activeRecorderScope, 'save', () => prepare(true))
      }}
      onToggleImportOpen={() => setImportOpen(open => !open)}
      onChangeStartAt={next => {
        startDirty.current = true
        setStartAt(next)
        setOffsetMinutes(undefined)
      }}
      onChangeOffsetMinutes={setOffsetMinutes}
      onChangeOwnership={setOwnership}
      onConfirmImport={handleConfirmSingleImport}
    />
  ) : null

  const showDeviceCenterRail = Boolean(
    cloudModeEnabled &&
      overview &&
      (projectedCases.length > 0 || unassignedPendants.length > 0 || recorders.length > 0 || overview.syncSettings !== null),
  )

  const targetOptions = showDeviceCenterRail
    ? []
    : [
        ...cases.map(row => ({ value: `case:${row.id}`, label: `${tr('充电盒')} · ${row.shortId}`, connected: row.connected })),
        ...recorders.map(row => ({ value: `recorder:${row.id}`, label: `${tr('录音器')} · ${row.serialNumber ? row.serialNumber.slice(-4).toUpperCase() : row.name}`, connected: row.connected })),
      ]
  const hasDevices = targetOptions.length > 0
  const anyPortsDetected = Boolean(snapshot?.casePortsPresent || snapshot?.recorderPortsPresent || overview?.casePortsPresent || overview?.recorderPortsPresent)
  const recoveryPortDetected = Boolean(snapshot?.recoveryPortsPresent || overview?.recoveryPortsPresent)
  const isCurrentReadonlyPendant = device?.usbMode === 'current_pendant_readonly'
  const isBusyDirectRecorder = device?.usbMode === 'busy'
  const showRecorderSidebar = Boolean(device && !showDeviceCenterRail && !isCurrentReadonlyPendant && !isBusyDirectRecorder)
  const showAnySidebar = showDeviceCenterRail || showRecorderSidebar
  const initialLoading = cloudModeEnabled ? overview === undefined && snapshot === undefined : snapshot === undefined
  const showingEmptyRecoveryCard = Boolean(
    recoveryPortDetected &&
      !(explicitSettings && overview?.syncSettings) &&
      !activeProjectedCase &&
      !activePendant &&
      !activeCase &&
      !initialLoading &&
      !discovering &&
      !device,
  )
  const showTopRecoveryBanner = recoveryPortDetected && !showingEmptyRecoveryCard

  return <div role="presentation" className="arkme-rec-overlay">
    <style>{recorderCss}</style>
    <section ref={panel} role="dialog" aria-modal="true" aria-label={tr('本地设备')} tabIndex={-1} className="arkme-rec-panel" style={{ '--rec-sidebar': `${sidebarWidth}px` } as CSSProperties}>
      <header className="arkme-rec-header">
        <span className="arkme-rec-brand-badge" aria-hidden="true"><Glyph name={showDeviceCenterRail || activeProjectedCase || activeCase ? 'case' : 'wave'} size={16} /></span>
        <strong className="arkme-rec-title">{tr('本地设备')}</strong>
        {overview && showDeviceCenterRail && (
          <span className={`arkme-case-pill is-${overview.summaryBadge.tone}`} role="status">
            {tr(overview.summaryBadge.label)}
          </span>
        )}
        {hasDevices && <div className={`arkme-rec-switcher ${targetOptions.length > 1 ? 'is-selectable' : ''}`}>
          <span className={`arkme-rec-dot ${anyConnected ? 'is-online' : ''}`} aria-hidden="true" />
          <span className="arkme-rec-switcher-label">{targetOptions.find(option => option.value === activeTargetValue)?.label ?? targetOptions[0]?.label}</span>
          {targetOptions.length > 1 && <><select aria-label={tr('选择本地设备')} value={activeTargetValue} onChange={event => selectTarget(event.target.value)}>
            {targetOptions.map(option => <option key={option.value} value={option.value}>{option.connected ? option.label : `${option.label} · ${tr('未连接')}`}</option>)}
          </select><Glyph name="chevron" size={14} /></>}
        </div>}
        <span className={`arkme-rec-header-status ${upgradingCase?.upgradeJob?.doNotUnplug ? 'is-critical' : ''}`} role="status">
          {upgradingCase?.upgradeJob ? (
            <>
              {upgradingCase.id === activeCaseId
                ? <Glyph name="sync" size={14} />
                : <button type="button" className="arkme-rec-link" onClick={() => selectTarget(`case:${upgradingCase.id}`)}>{upgradingCase.name}</button>}
              {upgradingCase.upgradeJob.state === 'running'
                ? `${upgradingCase.upgradeJob.doNotUnplug ? tr('升级中，请勿拔线') : upgradingCase.upgradeJob.currentStepLabel} ${Math.round(upgradingCase.upgradeJob.progressPct)}%`
                : tr('待确认结果，请勿拔线')}
            </>
          ) : syncing && (
            <><Glyph name="down" size={14} />{tr('后台读取')} {progress === null ? '…' : `${Math.floor(progress * 100)}%`}</>
          )}
        </span>
        {desktopUsbSupported && (
          <button type="button" className="arkme-rec-button arkme-rec-ghost" aria-label={discoverLabel} disabled={discoverDisabled} onClick={() => discover()}>
            <Glyph name="search" size={15} /><span>{discoverLabel}</span>
          </button>
        )}
        {onSwitchToMiniApp && (
          <button
            type="button"
            className="arkme-rec-button arkme-rec-ghost"
            disabled={Boolean(upgradingCase?.upgradeJob?.doNotUnplug)}
            title={upgradingCase?.upgradeJob?.doNotUnplug ? tr('升级关键阶段暂不可切换页面') : tr('并行体验新版通用设备小程序')}
            onClick={onSwitchToMiniApp}
          >
            <span>{tr('体验新版')}</span>
          </button>
        )}
        <span className="arkme-rec-header-divider" aria-hidden="true" />
        <button type="button" className="arkme-rec-icon-button" aria-label={tr('关闭本地设备')} title={tr(upgradingCase ? '收起面板' : '关闭')} onClick={onClose}>
          <Glyph name="close" size={16} />
        </button>
      </header>
      {(error || notice || overview?.cloudError || showTopRecoveryBanner || (!cloudModeEnabled && snapshot?.supported === false)) && <div className="arkme-rec-messages">
        {error && <p role="alert" className="arkme-rec-error">{error}</p>}
        {!error && overview?.cloudError && <p role="status" className="arkme-rec-error">{overview.cloudError}</p>}
        {showTopRecoveryBanner && (
          <p role="status" className="arkme-case-banner is-warn" style={{ margin: 0 }}>
            <Warning size={14} aria-hidden="true" />
            <span>{`${tr('检测到处于恢复模式的吊坠')}：${tr('当前设备处于恢复状态，请使用手机即我 App 查看处理指引或联系技术支持。')}`}</span>
          </p>
        )}
        {notice && (
          <p role="status" className={`arkme-case-banner ${notice.kind === 'warning' ? 'is-warn' : 'is-info'}`} style={{ margin: 0 }}>
            <span>
              {tr(notice.text)}{' '}
              {notice.kind === 'import_accepted' && (
                <button type="button" className="arkme-rec-link" onClick={() => { onClose(); onShowImports() }}>
                  {tr('查看导入任务')}
                </button>
              )}
            </span>
          </p>
        )}
        {!cloudModeEnabled && snapshot?.supported === false && <p>{tr(snapshot.reason ?? '当前环境不支持本地设备')}</p>}
      </div>}
      <div className={`arkme-rec-body ${showAnySidebar ? '' : 'is-single'}`}>
        {/* Device Center Rail (Cloud + Local USB fused, preserving server order) */}
        {showDeviceCenterRail && overview && (
          <>
            <aside className="arkme-rec-sidebar arkme-device-rail" aria-label={tr('我的设备')}>
              <div className="arkme-device-rail-scroll">
                {projectedCases.length > 0 && (
                  <div className="arkme-device-rail-group">
                    <div className="arkme-device-rail-heading">
                      <span>{tr('我的充电盒')}</span>
                      <button
                        type="button"
                        className="arkme-rec-icon-button"
                        aria-label={tr('刷新列表')}
                        disabled={Boolean(busyActions['rail:refresh'])}
                        onClick={() => void runTargetAction('rail:refresh', 'refresh', async () => { await refreshCloudOverview(true) })}
                      >
                        <ArrowsClockwise size={13} className={busyActions['rail:refresh'] ? 'arkme-case-spin' : undefined} aria-hidden="true" />
                      </button>
                    </div>
                    {projectedCases.map(caseItem => {
                      const caseSelected = activeTargetValue === caseItem.viewKey
                      return (
                        <div key={caseItem.viewKey} className="arkme-rail-case-set">
                          <button
                            type="button"
                            className={`arkme-rail-item ${caseSelected ? 'is-selected' : ''}`}
                            aria-current={caseSelected ? 'true' : undefined}
                            onClick={() => selectTarget(caseItem.viewKey)}
                          >
                            <span className={`arkme-rail-dot is-${caseItem.headerTone}`} aria-hidden="true" />
                            <span className="arkme-rail-item-copy">
                              <strong>{caseItem.name}</strong>
                              <small>{tr(caseItem.headerSummary)}</small>
                            </span>
                            {caseItem.localCase?.connected ? (
                              <Plug size={13} className="arkme-rail-origin-icon is-usb" aria-hidden="true" />
                            ) : caseItem.observation.channel === 'cloud_live' ? (
                              <Cloud size={13} className="arkme-rail-origin-icon" aria-hidden="true" />
                            ) : null}
                          </button>
                          {caseItem.boundPendants.length > 0 && (
                            <div className="arkme-rail-nested">
                              {caseItem.boundPendants.map(pendant => {
                                const pSelected = activeTargetValue === `pendant:${pendant.id}`
                                return (
                                  <button
                                    key={pendant.id}
                                    type="button"
                                    className={`arkme-rail-subitem ${pSelected ? 'is-selected' : ''}`}
                                    aria-current={pSelected ? 'true' : undefined}
                                    onClick={() => selectTarget(`pendant:${pendant.id}`)}
                                  >
                                    {!pendant.hostCaseId && pendant.directUsb?.portPresent ? (
                                      <Plug size={13} className="arkme-rail-origin-icon is-usb" aria-hidden="true" />
                                    ) : (
                                      <Microphone size={13} aria-hidden="true" />
                                    )}
                                    <span className="arkme-rail-subitem-name">{pendant.name}</span>
                                    <span className={`arkme-rail-subitem-status is-${pendant.statusTone}`}>
                                      {tr(pendant.statusLabel)}
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {unassignedPendants.length > 0 && (
                  <div className="arkme-device-rail-group">
                    <div className="arkme-device-rail-heading">
                      <span>{tr('未归属吊坠')}</span>
                    </div>
                    {unassignedPendants.map(pendant => {
                      const pSelected = activeTargetValue === `pendant:${pendant.id}`
                      return (
                        <button
                          key={pendant.id}
                          type="button"
                          className={`arkme-rail-item ${pSelected ? 'is-selected' : ''}`}
                          aria-current={pSelected ? 'true' : undefined}
                          onClick={() => selectTarget(`pendant:${pendant.id}`)}
                        >
                          {!pendant.hostCaseId && pendant.directUsb?.portPresent ? (
                            <Plug size={14} className="arkme-rail-origin-icon is-usb" aria-hidden="true" />
                          ) : (
                            <Microphone size={14} aria-hidden="true" />
                          )}
                          <span className="arkme-rail-item-copy">
                            <strong>{pendant.name}</strong>
                            <small>{tr(pendant.statusLabel)}</small>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {recorders.length > 0 && (
                  <div className="arkme-device-rail-group">
                    <div className="arkme-device-rail-heading">
                      <span>{tr('USB 直连录音器')}</span>
                    </div>
                    {recorders.map(rec => {
                      const rSelected = activeTargetValue === `recorder:${rec.id}`
                      return (
                        <button
                          key={rec.id}
                          type="button"
                          className={`arkme-rail-item ${rSelected ? 'is-selected' : ''}`}
                          aria-current={rSelected ? 'true' : undefined}
                          onClick={() => selectTarget(`recorder:${rec.id}`)}
                        >
                          <span className={`arkme-rail-dot is-${rec.connected ? 'ok' : 'muted'}`} aria-hidden="true" />
                          <span className="arkme-rail-item-copy">
                            <strong>{rec.name}</strong>
                            <small>{tr(rec.connected ? 'USB 已连接' : '离线缓存')}</small>
                          </span>
                          {rec.connected && (
                            <Plug size={13} className="arkme-rail-origin-icon is-usb" aria-hidden="true" />
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                {overview.syncSettings && (
                  <div className="arkme-device-rail-group arkme-device-rail-footer">
                    <button
                      type="button"
                      className={`arkme-rail-item ${explicitSettings ? 'is-selected' : ''}`}
                      aria-current={explicitSettings ? 'true' : undefined}
                      onClick={() => selectTarget('settings')}
                    >
                      <GearSix size={15} aria-hidden="true" />
                      <span className="arkme-rail-item-copy">
                        <strong>{tr('自动整理与同步提醒')}</strong>
                        <small>{tr('适用于当前账号下所有设备')}</small>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </aside>
            <div role="separator" aria-label={tr('调整设备列表宽度')} aria-orientation="vertical" aria-valuemin={280} aria-valuemax={380} aria-valuenow={sidebarWidth} tabIndex={0} className="arkme-rec-resize" onPointerDown={event => { event.preventDefault(); drag.current = { x: event.clientX, width: sidebarWidth } }} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setSidebarWidth(width => Math.max(280, Math.min(380, width + (event.key === 'ArrowLeft' ? -16 : 16)))) } }} />
          </>
        )}

        {/* Legacy Recorder Recording List Sidebar (non-cloud mode) */}
        {showRecorderSidebar && device && (
          <>
            <aside className="arkme-rec-sidebar" aria-label={tr('设备与录音列表')}>
              {legacyListPaneNode}
            </aside>
            <div role="separator" aria-label={tr('调整录音列表宽度')} aria-orientation="vertical" aria-valuemin={280} aria-valuemax={380} aria-valuenow={sidebarWidth} tabIndex={0} className="arkme-rec-resize" onPointerDown={event => { event.preventDefault(); drag.current = { x: event.clientX, width: sidebarWidth } }} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setSidebarWidth(width => Math.max(280, Math.min(380, width + (event.key === 'ArrowLeft' ? -16 : 16)))) } }} />
          </>
        )}

        <main ref={detailRef} className="arkme-rec-detail" aria-label={tr(activeProjectedCase || activeCase ? '充电盒与吊坠详情' : activePendant || isCurrentReadonlyPendant || isBusyDirectRecorder ? '吊坠详情' : explicitSettings ? '自动整理与同步提醒' : '录音详情')}>
          {explicitSettings && overview?.syncSettings ? (
            <div className="arkme-case-workspace">
              <section className="arkme-case-section" aria-label={tr('自动整理与同步提醒')}>
                <div className="arkme-case-section-head">
                  <h3>{tr('自动整理与同步提醒')}</h3>
                  {Boolean(busyActions['settings']) && (
                    <span className="arkme-inline-saving" role="status">
                      <ArrowsClockwise size={12} className="arkme-case-spin" aria-hidden="true" />
                      <span>{tr('正在保存…')}</span>
                    </span>
                  )}
                </div>
                <div className="arkme-case-card arkme-entity-list">
                  <div className="arkme-settings-toggle-row">
                    <div className="arkme-entity-row-copy">
                      <strong>{tr('同步完成后自动整理')}</strong>
                      <p className="arkme-case-muted">{tr('充电盒上传完成一组录音后，自动生成当日整理与总结')}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      className="arkme-device-switch"
                      aria-label={tr('同步完成后自动整理')}
                      aria-checked={overview.syncSettings.autoSummaryEnabled}
                      disabled={Boolean(busyActions['settings'])}
                      onClick={() => updateSyncSettings({ autoSummaryEnabled: !overview.syncSettings!.autoSummaryEnabled })}
                    >
                      <span aria-hidden="true" />
                    </button>
                  </div>
                  <div className="arkme-settings-toggle-row">
                    <div className="arkme-entity-row-copy">
                      <strong>{tr('同步完成通知')}</strong>
                      <p className="arkme-case-muted">{tr('录音同步与整理完成后发送一条轻量通知提醒')}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      className="arkme-device-switch"
                      aria-label={tr('同步完成通知')}
                      aria-checked={overview.syncSettings.pushEnabled}
                      disabled={Boolean(busyActions['settings'])}
                      onClick={() => updateSyncSettings({ pushEnabled: !overview.syncSettings!.pushEnabled })}
                    >
                      <span aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </section>
            </div>
          ) : activeProjectedCase ? (
            <CloudCaseDetail
              key={activeProjectedCase.viewKey}
              accountKey={effectiveAccountKey}
              view={activeProjectedCase}
              busyAction={activeCaseBusy || (discovering ? 'discover' : '')}
              desktopUsbSupported={desktopUsbSupported}
              onRefreshCloud={() => void runTargetAction(`case:${activeProjectedCase.id}`, 'refresh', async () => { await refreshCloudOverview(true) })}
              onConnectOrRefreshUsb={() => connectOrRefreshCaseUsb(activeProjectedCase)}
              onStartUpgrade={constraints => upgradeCase(activeProjectedCase.id, constraints)}
              onExportDiagnostics={() => exportCaseDiagnostics(activeProjectedCase.id, activeProjectedCase.shortId, true)}
              onSelectPendant={pendantId => selectTarget(`pendant:${pendantId}`)}
              onAdoptPendant={adoptPendant}
              onRemoveSet={removeCaseSet}
              onStaleRemovalDismissed={reason => setNotice({ kind: 'warning', text: reason })}
              onOpenWifi={activeProjectedCase.wifiRow.canConfigureUsb ? () => setWifiSheetViewKey(activeProjectedCase.viewKey) : undefined}
              onOpenStorage={activeProjectedCase.storageRow.canManageUsb ? () => setStorageSheetViewKey(activeProjectedCase.viewKey) : undefined}
            />
          ) : activePendant ? (
            <PendantDetailView
              key={activePendant.id}
              accountKey={effectiveAccountKey}
              pendant={activePendant}
              busyAction={activePendantBusy}
              desktopUsbSupported={desktopUsbSupported}
              onSelectCase={caseId => selectTarget(`cloud:${caseId}`)}
              onRemovePendant={frozen => removePendant(frozen, activePendant.assignedCaseId)}
              onProbeDirectUsb={() => probeDirectUsbPendant(activePendant.id)}
              onStartDirectUsbSync={() => startDirectUsbPendantSync(activePendant.id)}
              onStopDirectUsbSync={() => stopDirectUsbPendantSync(activePendant.id)}
              onSyncDirectUsbTime={() => syncDirectUsbPendantTime(activePendant.id)}
              onReclaimDirectUsbSpace={() => reclaimDirectUsbPendantSpace(activePendant.id)}
              onStaleRemovalDismissed={reason => setNotice({ kind: 'warning', text: reason })}
            />
          ) : activeCase ? (
            <LocalCaseDetail
              key={activeCase.id}
              device={activeCase}
              pending={activeCaseBusy || (discovering ? 'discover' : '')}
              onRefresh={() => refreshCaseUsb(activeCase.id)}
              onStartUpgrade={constraints => upgradeCase(activeCase.id, constraints)}
              onExportDiagnostics={() => { void exportCaseDiagnostics(activeCase.id, activeCase.shortId) }}
            />
          ) : initialLoading ? (
            <div className="arkme-rec-empty" role="status">
              <span className="arkme-rec-empty-badge"><Glyph name="sync" size={26} /></span>
              <h2>{tr('正在读取本机设备…')}</h2>
            </div>
          ) : !device && discovering ? (
            <div className="arkme-rec-empty" role="status">
              <span className="arkme-rec-empty-badge"><ArrowsClockwise size={26} className="arkme-case-spin" aria-hidden /></span>
              <h2>{tr('正在查找已连接的设备…')}</h2>
              <p>{tr('请保持 USB 数据线连接，正在安全识别充电盒与录音吊坠。')}</p>
            </div>
          ) : !device && recoveryPortDetected ? (
            <div className="arkme-rec-empty" role="status">
              <span className="arkme-rec-empty-badge"><Glyph name="alert" size={28} /></span>
              <h2>{tr('检测到处于恢复模式的吊坠')}</h2>
              <p>{tr('当前设备处于恢复状态，请使用手机即我 App 查看处理指引或联系技术支持。')}</p>
            </div>
          ) : device && isCurrentReadonlyPendant ? (
            <div className="arkme-case-workspace">
              <section className="arkme-case-card arkme-cloud-conn-card" aria-label={tr('吊坠直连状态')}>
                <div className="arkme-cloud-conn-main">
                  <div className={`arkme-cloud-conn-emblem ${device.connected ? 'is-ok' : 'is-muted'}`} aria-hidden="true">
                    <Microphone size={20} />
                  </div>
                  <div className="arkme-cloud-conn-copy">
                    <div className="arkme-cloud-conn-title-row">
                      <h2>{device.name}</h2>
                      <span className={`arkme-case-pill ${device.connected ? 'is-ok' : 'is-muted'}`}>
                        {tr(device.connected ? 'USB 已连接' : '未连接')}
                      </span>
                      {device.firmwareVersion && (
                        <span className="arkme-case-pill is-muted">{`v${device.firmwareVersion}`}</span>
                      )}
                    </div>
                    <p className="arkme-case-muted">
                      {tr('录音文件在设备端加密保护，电脑端不直接导出音频；连接电脑 USB 会暂停录音，请放回充电盒自动上传或使用手机即我 App 同步。')}
                    </p>
                  </div>
                </div>
                {device.storage?.status === 'ready' && (
                  <div className="arkme-storage-summary-box">
                    <div className="arkme-entity-row-top">
                      <strong>{tr('存储空间')}</strong>
                      <span className="arkme-case-muted">
                        {`${tr('剩余')} ${bytes(device.storage.audioRemainingBytes ?? device.storage.remainingBytes)}`}
                      </span>
                    </div>
                    <div className="arkme-case-bar" style={{ margin: '8px 0' }} aria-hidden="true">
                      <div className="arkme-case-bar-fill is-ok" style={{ width: `${Math.max(4, Math.round(usage * 100))}%` }} />
                    </div>
                    <small className="arkme-case-muted">
                      {`${tr('已用')} ${bytes(device.storage.usedBytes)} / ${bytes(device.storage.physicalBytes ?? device.storage.totalBytes)}`}
                    </small>
                  </div>
                )}
              </section>

              <section className="arkme-case-section" aria-label={tr('关于')}>
                <div className="arkme-case-section-head">
                  <h3>{tr('关于')}</h3>
                </div>
                <div className="arkme-case-card arkme-entity-list">
                  {device.serialNumber && (
                    <div className="arkme-about-row">
                      <span className="arkme-entity-row-label">{tr('设备尾号')}</span>
                      <div className="arkme-about-value">
                        <code>{device.serialNumber.slice(-4).toUpperCase()}</code>
                        <button
                          type="button"
                          className="arkme-rec-button arkme-case-mini-btn"
                          onClick={() => {
                            const tail = device.serialNumber!.slice(-4).toUpperCase()
                            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                              void navigator.clipboard.writeText(tail).catch(() => undefined)
                            }
                            setCopiedDirectTail(true)
                            setTimeout(() => setCopiedDirectTail(false), 1800)
                          }}
                        >
                          {copiedDirectTail ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                          <span>{tr(copiedDirectTail ? '已复制' : '复制')}</span>
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="arkme-about-row">
                    <span className="arkme-entity-row-label">{tr('固件版本')}</span>
                    <div className="arkme-about-value">
                      <strong>{device.firmwareVersion ? `v${device.firmwareVersion}` : tr('暂未读取')}</strong>
                    </div>
                  </div>
                  <div className="arkme-about-row">
                    <span className="arkme-entity-row-label">{tr('录音同步方式')}</span>
                    <div className="arkme-about-value">
                      <span className="arkme-case-muted">{tr('放回充电盒自动上传，或使用手机即我 App 蓝牙同步')}</span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : device && isBusyDirectRecorder ? (
            <div className="arkme-case-workspace">
              <section className="arkme-case-card arkme-cloud-conn-card" aria-label={tr('设备正忙')}>
                <div className="arkme-cloud-conn-main">
                  <div className="arkme-cloud-conn-emblem is-warn" aria-hidden="true">
                    <Microphone size={20} />
                  </div>
                  <div className="arkme-cloud-conn-copy">
                    <div className="arkme-cloud-conn-title-row">
                      <h2>{device.name}</h2>
                      <span className="arkme-case-pill is-warn">{tr('设备正忙')}</span>
                    </div>
                    <p className="arkme-case-muted">
                      {tr('该录音吊坠当前正忙，暂无法判定可同步模式。请稍候或结束录音后点击「重新检测」。')}
                    </p>
                  </div>
                  {desktopUsbSupported && (
                    <button
                      type="button"
                      className="arkme-rec-button arkme-rec-primary"
                      disabled={discoverDisabled}
                      onClick={() => discover()}
                    >
                      {tr('重新检测')}
                    </button>
                  )}
                </div>
              </section>
            </div>
          ) : device && showDeviceCenterRail && !isCurrentReadonlyPendant ? (
            <div className="arkme-v2-workspace" aria-label={tr('设备与录音列表')}>
              <div className="arkme-v2-workspace-list">
                {legacyListPaneNode}
              </div>
              <div className="arkme-v2-workspace-detail">
                {!recording ? (
                  <div className="arkme-rec-empty">
                    <Glyph name="wave" size={44} />
                    <h2>{tr(device.recordings.length ? '选择一条录音' : syncing ? '正在读取录音' : '准备读取录音')}</h2>
                    <p>{tr(device.recordings.length ? '在左侧选择录音，查看详情并播放。' : syncing ? '已读取的录音会逐步显示在左侧列表。' : '点击“同步新增录音”读取设备中的录音。')}</p>
                    {!syncing && syncButton}
                  </div>
                ) : (
                  legacyDetailPaneNode
                )}
              </div>
            </div>
          ) : !recording ? (
            <div className="arkme-rec-empty">
              {!device ? <span className="arkme-rec-empty-badge"><Glyph name={anyPortsDetected ? 'plug' : 'case'} size={28} /></span> : <Glyph name="wave" size={44} />}
              <h2>{tr(!device ? (anyPortsDetected ? '已检测到连接电脑的设备' : desktopUsbSupported ? '连接本地设备' : '暂无已绑定设备') : device.recordings.length ? '选择一条录音' : syncing ? '正在读取录音' : '准备读取录音')}</h2>
              <p>{tr(!device
                ? (anyPortsDetected
                  ? '点击下方按钮即可安全读取设备状态（连接录音吊坠会暂停录音）。'
                  : desktopUsbSupported
                    ? '通过 USB 连接充电盒（含盒内吊坠）或录音器，再点击下方或右上方“查找设备”。'
                    : '在手机即我 App 绑定充电盒与录音吊坠后，即可在此查看云端状态与同步设置。')
                : device.recordings.length ? '在左侧选择录音，查看详情并播放。' : syncing ? '已读取的录音会逐步显示在左侧列表。' : '点击“同步新增录音”读取设备中的录音。')}</p>
              {!device && desktopUsbSupported && (
                <>
                  {!anyPortsDetected && <small style={{ fontSize: 12, opacity: 0.8 }}>{tr('连接录音吊坠至电脑会暂停当前录音。')}</small>}
                  <button type="button" className="arkme-rec-button arkme-rec-primary" disabled={discoverDisabled} onClick={() => discover()}>
                    {tr('查找设备')}
                  </button>
                </>
              )}
              {device && !syncing && syncButton}
            </div>
          ) : (
            legacyDetailPaneNode
          )}
        </main>
      </div>
      {wifiSheetViewKey && (() => {
        const target = projectedCases.find(c => c.viewKey === wifiSheetViewKey)
        if (!target || target.localCase?.telemetryRedacted) return null
        return (
          <CaseWifiSheet
            caseId={target.id}
            caseName={target.name}
            initialConnectedSsid={target.wifiRow.connected ? target.wifiRow.ssid : null}
            onChanged={() => { void refreshCloudOverview(false).catch(() => undefined) }}
            onClose={() => setWifiSheetViewKey(null)}
          />
        )
      })()}
      {storageSheetViewKey && (() => {
        const target = projectedCases.find(c => c.viewKey === storageSheetViewKey)
        if (!target || target.localCase?.telemetryRedacted) return null
        return (
          <CaseStorageSheet
            caseId={target.id}
            caseName={target.name}
            storage={target.storageRow}
            pendingSdCleanOpId={target.localCase?.pendingSdCleanOpId ?? null}
            onChanged={() => { void refreshCloudOverview(false).catch(() => undefined) }}
            onClose={() => setStorageSheetViewKey(null)}
          />
        )
      })()}
    </section>
  </div>
}
