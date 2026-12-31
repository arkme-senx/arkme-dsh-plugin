// PARITY_SPEC: docs/feature-parity/team-invite-and-face-enroll.md (跨端对齐必读：通用团队外链邀请与成员自助门禁人脸)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { ArkmeClientError, callArkme } from '../../api.js'
import { tr, useArkmeLocale } from '../../locale.js'
import type {
  TeamHardwareDoorOpenPolicy,
  TeamHardwareJobView,
  TeamHardwareSelfDeviceStatus,
  TeamHardwareSelfStatusResult,
} from '../../../team-app-contract.js'
import { TeamFeatureDialog } from './TeamFeatureDialog.js'

function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createDataURL(4, 6)
}

function makeDoorIdemKey(): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `dshdoor_${Date.now().toString(36)}_${rand}`.slice(0, 40)
}

function faceBadge(status: string): { label: string; color: string } {
  switch (status) {
    case 'active': return { label: tr('已录人脸'), color: '#15803d' }
    case 'pending': return { label: tr('录入同步中'), color: '#0369a1' }
    case 'deleting': return { label: tr('删除同步中'), color: '#b45309' }
    case 'uncertain': return { label: tr('状态待核验'), color: '#b45309' }
    default: return { label: tr('未录人脸'), color: '#64748b' }
  }
}

function isTerminal(status: string): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'timed_out' || status === 'cancelled'
}

export interface PendingDoorOutcome {
  deviceId: string
  deviceName: string
  jobId: string
  idempotencyKey: string
}

interface SharedPolicyOverride {
  deviceId: string
  doorOpenPolicy: TeamHardwareDoorOpenPolicy
  doorOpenAllowedUserIds?: number[] | undefined
  version: number
}

const MAX_SHARED_ENTRIES = 128
const pendingDoorOutcomeStore = new Map<string, PendingDoorOutcome>()
const inFlightDeviceOps = new Map<string, number>()
const sharedPolicyOverrides = new Map<string, SharedPolicyOverride>()
const storeListeners = new Set<() => void>()
let nextSharedOpSeq = 1
let sharedPolicyVersionSeq = 1

function notifySharedStore(): void {
  for (const listener of storeListeners) {
    listener()
  }
}

function scopePrefix(accountKey: string | undefined, stableTeamKey: string): string {
  return `${accountKey ?? 'default'}|${stableTeamKey}|`
}

function readPendingOutcomesForTeam(
  accountKey: string | undefined,
  stableTeamKey: string,
): Record<string, PendingDoorOutcome> {
  const prefix = scopePrefix(accountKey, stableTeamKey)
  const result: Record<string, PendingDoorOutcome> = {}
  for (const [k, v] of pendingDoorOutcomeStore.entries()) {
    if (k.startsWith(prefix)) {
      result[v.deviceId] = v
    }
  }
  return result
}

function readInFlightDevicesForTeam(
  accountKey: string | undefined,
  stableTeamKey: string,
): Record<string, number> {
  const prefix = scopePrefix(accountKey, stableTeamKey)
  const result: Record<string, number> = {}
  for (const [k, token] of inFlightDeviceOps.entries()) {
    if (k.startsWith(prefix)) {
      result[k.slice(prefix.length)] = token
    }
  }
  return result
}

function readPolicyOverridesForTeam(
  accountKey: string | undefined,
  stableTeamKey: string,
): Record<string, SharedPolicyOverride> {
  const prefix = scopePrefix(accountKey, stableTeamKey)
  const result: Record<string, SharedPolicyOverride> = {}
  for (const [k, v] of sharedPolicyOverrides.entries()) {
    if (k.startsWith(prefix)) {
      result[v.deviceId] = v
    }
  }
  return result
}

function publishPolicyOverride(
  accountKey: string | undefined,
  stableTeamKey: string,
  deviceId: string,
  doorOpenPolicy: TeamHardwareDoorOpenPolicy,
  doorOpenAllowedUserIds?: number[],
): number {
  const key = `${scopePrefix(accountKey, stableTeamKey)}${deviceId}`
  const version = ++sharedPolicyVersionSeq
  if (sharedPolicyOverrides.has(key)) sharedPolicyOverrides.delete(key)
  sharedPolicyOverrides.set(key, {
    deviceId,
    doorOpenPolicy,
    ...(doorOpenAllowedUserIds && doorOpenAllowedUserIds.length > 0 ? { doorOpenAllowedUserIds } : {}),
    version,
  })
  while (sharedPolicyOverrides.size > MAX_SHARED_ENTRIES) {
    const oldest = sharedPolicyOverrides.keys().next().value
    if (oldest === undefined) break
    sharedPolicyOverrides.delete(oldest)
  }
  notifySharedStore()
  return version
}

function clearPolicyOverridesUpToVersion(
  accountKey: string | undefined,
  stableTeamKey: string,
  fetchedAtVersion: number,
): void {
  const prefix = scopePrefix(accountKey, stableTeamKey)
  let changed = false
  for (const [k, v] of Array.from(sharedPolicyOverrides.entries())) {
    if (k.startsWith(prefix) && v.version <= fetchedAtVersion) {
      sharedPolicyOverrides.delete(k)
      changed = true
    }
  }
  if (changed) notifySharedStore()
}

function applyPolicyOverrides(
  res: TeamHardwareSelfStatusResult,
  overrides: Record<string, SharedPolicyOverride>,
  minVersionExclusive = 0,
): TeamHardwareSelfStatusResult {
  const keys = Object.keys(overrides)
  if (keys.length === 0) return res
  let modified = false
  const nextDevices = res.devices.map(item => {
    const ov = overrides[item.deviceId]
    if (!ov || ov.version <= minVersionExclusive) return item
    modified = true
    const nextItem: TeamHardwareSelfDeviceStatus = { ...item, doorOpenPolicy: ov.doorOpenPolicy }
    if (ov.doorOpenAllowedUserIds && ov.doorOpenAllowedUserIds.length > 0) {
      nextItem.doorOpenAllowedUserIds = ov.doorOpenAllowedUserIds
    } else {
      delete nextItem.doorOpenAllowedUserIds
    }
    return nextItem
  })
  return modified ? { ...res, devices: nextDevices } : res
}

function tryAcquireSharedDeviceOp(
  accountKey: string | undefined,
  stableTeamKey: string,
  deviceId: string,
): number | null {
  const key = `${scopePrefix(accountKey, stableTeamKey)}${deviceId}`
  if (inFlightDeviceOps.has(key)) return null
  const token = nextSharedOpSeq++
  inFlightDeviceOps.set(key, token)
  notifySharedStore()
  return token
}

function releaseSharedDeviceOp(
  accountKey: string | undefined,
  stableTeamKey: string,
  deviceId: string,
  token: number,
): void {
  const key = `${scopePrefix(accountKey, stableTeamKey)}${deviceId}`
  if (inFlightDeviceOps.get(key) === token) {
    inFlightDeviceOps.delete(key)
    notifySharedStore()
  }
}

function writePendingOutcome(
  accountKey: string | undefined,
  stableTeamKey: string,
  entry: PendingDoorOutcome,
): void {
  const key = `${scopePrefix(accountKey, stableTeamKey)}${entry.deviceId}`
  if (pendingDoorOutcomeStore.has(key)) pendingDoorOutcomeStore.delete(key)
  pendingDoorOutcomeStore.set(key, entry)
  while (pendingDoorOutcomeStore.size > MAX_SHARED_ENTRIES) {
    const oldest = pendingDoorOutcomeStore.keys().next().value
    if (oldest === undefined) break
    pendingDoorOutcomeStore.delete(oldest)
  }
  notifySharedStore()
}

function deletePendingOutcome(
  accountKey: string | undefined,
  stableTeamKey: string,
  deviceId: string,
): void {
  const key = `${scopePrefix(accountKey, stableTeamKey)}${deviceId}`
  if (pendingDoorOutcomeStore.delete(key)) {
    notifySharedStore()
  }
}

/** @internal Test helper for clearing shared in-flight, policy override, and unknown door-open locks across specs. */
export function clearPendingDoorOutcomesForTest(): void {
  pendingDoorOutcomeStore.clear()
  inFlightDeviceOps.clear()
  sharedPolicyOverrides.clear()
  notifySharedStore()
}

const DEFINITE_REJECTION_CODES = new Set([
  'invalid-input',
  'invalid_input',
  'invalid_request',
  'team-reference-invalid',
  'hardware-capability-unverified',
  'hardware-door-no-required',
  'forbidden',
  'permission_denied',
  'not_found',
  'device_offline',
  'capabilities_version_mismatch',
  'door_open_forbidden',
  'door_no_required',
  'invalid_door_no',
  'auth-required',
  'account-mismatch',
  'arkme-code-400',
  'arkme-code-401',
  'arkme-code-403',
  'arkme-code-404',
  'arkme-code-409',
  'arkme-code-422',
])

function isDefiniteDoorOpenRejection(err: unknown): boolean {
  if (!(err instanceof ArkmeClientError)) return false
  if (err.body.writeOutcome === 'not_written') return true
  if (err.body.writeOutcomeUnknown || err.body.writeOutcome === 'unknown') return false
  if (err.body.retryable) return false
  return DEFINITE_REJECTION_CODES.has(err.body.code)
}

export function TeamHardwareAccessDialog({
  accountKey,
  teamKey,
  teamRef,
  teamName,
  onClose,
}: {
  accountKey?: string | undefined
  /** Stable per-team key (survives random-IV teamRef rotation across reopens). */
  teamKey?: string | undefined
  teamRef: string
  teamName: string
  onClose(): void
}) {
  useArkmeLocale()
  const stableTeamKey = teamKey && teamKey.trim() !== '' ? teamKey.trim() : teamRef
  const [data, setData] = useState<TeamHardwareSelfStatusResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyDevices, setBusyDevices] = useState<Record<string, number>>(
    () => readInFlightDevicesForTeam(accountKey, stableTeamKey),
  )
  const [confirmDoorDevice, setConfirmDoorDevice] = useState<TeamHardwareSelfDeviceStatus>()
  const [confirmDoorNoInput, setConfirmDoorNoInput] = useState('')
  const [pendingDoorChecks, setPendingDoorChecks] = useState<Record<string, PendingDoorOutcome>>(
    () => readPendingOutcomesForTeam(accountKey, stableTeamKey),
  )
  const [error, setError] = useState<string>()
  const [refreshStaleWarning, setRefreshStaleWarning] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const scopeKeyRef = useRef(`${accountKey ?? 'default'}|${stableTeamKey}`)

  useEffect(() => {
    mountedRef.current = true
    const nextScope = `${accountKey ?? 'default'}|${stableTeamKey}`
    if (scopeKeyRef.current !== nextScope) {
      scopeKeyRef.current = nextScope
      setData(null)
      setLoading(true)
      setLoadFailed(false)
      setConfirmDoorDevice(undefined)
      setConfirmDoorNoInput('')
      setError(undefined)
      setRefreshStaleWarning(undefined)
      setNotice(undefined)
    }
    const syncShared = () => {
      if (!mountedRef.current) return
      setBusyDevices(readInFlightDevicesForTeam(accountKey, stableTeamKey))
      setPendingDoorChecks(readPendingOutcomesForTeam(accountKey, stableTeamKey))
      const overrides = readPolicyOverridesForTeam(accountKey, stableTeamKey)
      if (Object.keys(overrides).length > 0) {
        setData(prev => (prev ? applyPolicyOverrides(prev, overrides) : prev))
      }
    }
    storeListeners.add(syncShared)
    syncShared()
    return () => {
      mountedRef.current = false
      storeListeners.delete(syncShared)
      abortRef.current?.abort()
    }
  }, [accountKey, stableTeamKey])

  const reload = useCallback(async (opts?: { afterPolicyWrite?: boolean }) => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const fetchStartedAtPolicyVersion = sharedPolicyVersionSeq
    setLoading(true)
    if (!opts?.afterPolicyWrite) {
      setLoadFailed(false)
      setError(undefined)
    }
    setRefreshStaleWarning(undefined)
    try {
      const res = await callArkme<TeamHardwareSelfStatusResult>('team.app.hardware.self-status', {
        expectedAccountKey: accountKey,
        teamRef,
      }, ctrl.signal)
      if (!mountedRef.current || ctrl.signal.aborted) return
      // Re-apply any policy write that completed AFTER this status fetch started so stale reads never overwrite newer writes.
      const overrides = readPolicyOverridesForTeam(accountKey, stableTeamKey)
      const merged = applyPolicyOverrides(res, overrides, fetchStartedAtPolicyVersion)
      clearPolicyOverridesUpToVersion(accountKey, stableTeamKey, fetchStartedAtPolicyVersion)
      setLoadFailed(false)
      setData(merged)
    } catch (err) {
      if (!mountedRef.current || ctrl.signal.aborted) return
      const msg = err instanceof Error ? err.message : tr('加载门禁状态失败')
      if (opts?.afterPolicyWrite) {
        setRefreshStaleWarning(tr('策略已保存生效，但刷新完整门禁状态失败（{v0}），建议点击重试核验。', { v0: msg }))
      } else {
        setLoadFailed(true)
        setError(msg)
      }
    } finally {
      if (mountedRef.current && abortRef.current === ctrl) {
        setLoading(false)
      }
    }
  }, [accountKey, stableTeamKey, teamRef])

  useEffect(() => {
    void reload()
  }, [reload])

  const openDoor = async (dev: TeamHardwareSelfDeviceStatus, doorNo?: number) => {
    const scopeKey = `${scopePrefix(accountKey, stableTeamKey)}${dev.deviceId}`
    if (pendingDoorOutcomeStore.has(scopeKey)) return
    if (!dev.capabilitiesVersion) {
      setError(tr('设备能力版本缺失，请先点击刷新后再执行远程开门。'))
      return
    }
    if (dev.doorOpenRequiresDoorNo && (!Number.isInteger(doorNo) || (doorNo ?? 0) < 1 || (doorNo ?? 0) > 64)) {
      setError(tr('请选择有效的目标门号（1~64）后再执行远程开门。'))
      return
    }
    const opToken = tryAcquireSharedDeviceOp(accountKey, stableTeamKey, dev.deviceId)
    if (opToken === null) return
    setConfirmDoorDevice(undefined)
    setConfirmDoorNoInput('')
    setError(undefined)
    setNotice(undefined)
    const idemKey = makeDoorIdemKey()
    let dispatchedJobId = ''
    try {
      const started = await callArkme<{ job: TeamHardwareJobView }>('team.app.hardware.door-open', {
        expectedAccountKey: accountKey,
        teamRef,
        deviceId: dev.deviceId,
        idempotencyKey: idemKey,
        expectedCapabilitiesVersion: dev.capabilitiesVersion,
        ...(dev.doorOpenRequiresDoorNo && doorNo ? { doorNo } : {}),
      })
      let job = started.job
      dispatchedJobId = job.jobId
      for (let i = 0; i < 20 && !isTerminal(job.status); i += 1) {
        if (!mountedRef.current) {
          writePendingOutcome(accountKey, stableTeamKey, {
            deviceId: dev.deviceId,
            deviceName: dev.name || dev.deviceId,
            jobId: dispatchedJobId,
            idempotencyKey: idemKey,
          })
          return
        }
        await new Promise(resolve => setTimeout(resolve, 1000))
        if (!mountedRef.current) {
          writePendingOutcome(accountKey, stableTeamKey, {
            deviceId: dev.deviceId,
            deviceName: dev.name || dev.deviceId,
            jobId: dispatchedJobId,
            idempotencyKey: idemKey,
          })
          return
        }
        const polled = await callArkme<{ job: TeamHardwareJobView }>('team.app.hardware.door-job', {
          expectedAccountKey: accountKey,
          teamRef,
          jobId: job.jobId,
        })
        job = polled.job
      }
      if (!isTerminal(job.status) || job.status === 'timed_out' || job.errorCode === 'job_outcome_unknown') {
        writePendingOutcome(accountKey, stableTeamKey, {
          deviceId: dev.deviceId,
          deviceName: dev.name || dev.deviceId,
          jobId: job.jobId,
          idempotencyKey: idemKey,
        })
      } else if (job.status === 'succeeded') {
        if (mountedRef.current) {
          setNotice(tr('已向「{v0}」发送远程开门指令成功（电锁将按设备设置自动落锁）。', { v0: dev.name }))
        }
      } else if (mountedRef.current) {
        setError(job.errorMessage || tr('远程开门失败，请确认设备在线与开门权限。'))
      }
    } catch (err) {
      if (dispatchedJobId || !isDefiniteDoorOpenRejection(err)) {
        writePendingOutcome(accountKey, stableTeamKey, {
          deviceId: dev.deviceId,
          deviceName: dev.name || dev.deviceId,
          jobId: dispatchedJobId,
          idempotencyKey: idemKey,
        })
        if (mountedRef.current && !dispatchedJobId) {
          setError(tr('远程开门请求响应中断，无法确认指令是否已到达门禁机；已锁定该设备防止误重发，请先核实现场门锁状态。'))
        }
      } else if (mountedRef.current) {
        setError(err instanceof Error ? err.message : tr('远程开门失败'))
      }
    } finally {
      releaseSharedDeviceOp(accountKey, stableTeamKey, dev.deviceId, opToken)
    }
  }

  const recheckDoorJob = async (pending: PendingDoorOutcome) => {
    if (!pending.jobId) return
    const opToken = tryAcquireSharedDeviceOp(accountKey, stableTeamKey, pending.deviceId)
    if (opToken === null) return
    setError(undefined)
    try {
      const polled = await callArkme<{ job: TeamHardwareJobView }>('team.app.hardware.door-job', {
        expectedAccountKey: accountKey,
        teamRef,
        jobId: pending.jobId,
      })
      const job = polled.job
      if (job.status === 'succeeded') {
        deletePendingOutcome(accountKey, stableTeamKey, pending.deviceId)
        if (mountedRef.current) setNotice(tr('已确认「{v0}」开门指令执行成功。', { v0: pending.deviceName }))
      } else if (!isTerminal(job.status) || job.status === 'timed_out' || job.errorCode === 'job_outcome_unknown') {
        if (mountedRef.current) setError(tr('开门结果仍未确认，请优先核实门锁现场状态，避免重复触发。'))
      } else {
        deletePendingOutcome(accountKey, stableTeamKey, pending.deviceId)
        if (mountedRef.current) setError(job.errorMessage || tr('上次开门指令未成功执行。'))
      }
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : tr('查询开门回执失败'))
    } finally {
      releaseSharedDeviceOp(accountKey, stableTeamKey, pending.deviceId, opToken)
    }
  }

  const updatePolicy = async (dev: TeamHardwareSelfDeviceStatus, policy: TeamHardwareDoorOpenPolicy) => {
    if (policy !== 'admin_only' && policy !== 'all_members') return
    const opToken = tryAcquireSharedDeviceOp(accountKey, stableTeamKey, dev.deviceId)
    if (opToken === null) return
    setError(undefined)
    setRefreshStaleWarning(undefined)
    setNotice(undefined)
    try {
      const updated = await callArkme<{ deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }>(
        'team.app.hardware.door-policy',
        {
          expectedAccountKey: accountKey,
          teamRef,
          deviceId: dev.deviceId,
          expectedBindingEpoch: dev.bindingEpoch,
          expectedCapabilitiesVersion: dev.capabilitiesVersion,
          policy,
        },
      )
      const nextPolicy = (updated?.doorOpenPolicy || policy) as TeamHardwareDoorOpenPolicy
      const nextAllowed = updated?.doorOpenAllowedUserIds
      // Broadcast via shared store so even a remounted instance immediately updates and cannot be overwritten by stale reloads.
      publishPolicyOverride(accountKey, stableTeamKey, dev.deviceId, nextPolicy, nextAllowed)
      if (!mountedRef.current) return
      setNotice(tr('已更新「{v0}」的远程开门权限策略。', { v0: dev.name }))
      await reload({ afterPolicyWrite: true })
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : tr('更新远程开门权限失败'))
    } finally {
      releaseSharedDeviceOp(accountKey, stableTeamKey, dev.deviceId, opToken)
    }
  }

  const enrollQr = useMemo(
    () => (data?.webFaceEnrollUrl ? qrDataUrl(data.webFaceEnrollUrl) : ''),
    [data?.webFaceEnrollUrl],
  )

  const parsedDoorNo = Number(confirmDoorNoInput)
  const confirmDoorNoValid =
    !confirmDoorDevice?.doorOpenRequiresDoorNo ||
    (confirmDoorNoInput.trim() !== '' && Number.isInteger(parsedDoorNo) && parsedDoorNo >= 1 && parsedDoorNo <= 64)
  const anyDeviceBusy = Object.keys(busyDevices).length > 0

  return (
    <TeamFeatureDialog title={tr('门禁人脸与开关')} teamName={teamName} busy={anyDeviceBusy} onClose={onClose}>
      {Object.values(pendingDoorChecks).map(pending => {
        const deviceBusy = Boolean(busyDevices[pending.deviceId])
        return (
          <div key={pending.deviceId} role="alert" style={{ padding: 12, marginBottom: 10, borderRadius: 10, border: '1px solid #f59e0b', background: 'rgba(245,158,11,0.1)', fontSize: 13 }}>
            <p style={{ margin: '0 0 8px' }}>
              {tr('「{v0}」上次开门回执未确认，执行结果未知；为防误开不会自动重发，请先核实门锁现场状态。', { v0: pending.deviceName })}
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              {pending.jobId && (
                <button type="button" disabled={deviceBusy} onClick={() => { void recheckDoorJob(pending) }}>
                  {tr('查询上次开门结果（不重发指令）')}
                </button>
              )}
              <button
                type="button"
                disabled={deviceBusy}
                onClick={() => deletePendingOutcome(accountKey, stableTeamKey, pending.deviceId)}
              >
                {tr('我已核实现场状态')}
              </button>
            </div>
          </div>
        )
      })}
      {error && <p role="alert" style={{ color: 'var(--dsw-alias-label-danger, #d93025)', fontSize: 13, marginBottom: 10 }}>{error}</p>}
      {refreshStaleWarning && (
        <div role="alert" style={{ padding: 10, marginBottom: 10, borderRadius: 8, border: '1px solid #f59e0b', background: 'rgba(245,158,11,0.08)', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span>{refreshStaleWarning}</span>
          <button type="button" disabled={loading} onClick={() => { void reload() }}>{tr('重新刷新')}</button>
        </div>
      )}
      {notice && <p role="status" style={{ color: '#15803d', fontSize: 13, marginBottom: 10 }}>{notice}</p>}

      {confirmDoorDevice && (
        <div role="alert" style={{ padding: 12, marginBottom: 12, borderRadius: 10, border: '1px solid #f59e0b', background: 'rgba(245,158,11,0.08)', fontSize: 13 }}>
          <p style={{ margin: '0 0 8px' }}>
            {tr('确认向「{v0}」的「{v1}」发送单次远程开门指令？操作将记入团队门禁审计日志。', { v0: teamName, v1: confirmDoorDevice.name })}
          </p>
          {confirmDoorDevice.doorOpenRequiresDoorNo && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span>{tr('目标门号（1~64，必填）')}</span>
              <input
                type="number"
                min={1}
                max={64}
                step={1}
                value={confirmDoorNoInput}
                onChange={e => setConfirmDoorNoInput(e.target.value)}
                style={{ width: 84, padding: '4px 6px' }}
              />
            </label>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="arkme-team-action"
              disabled={!confirmDoorNoValid || Boolean(busyDevices[confirmDoorDevice.deviceId])}
              onClick={() => {
                void openDoor(confirmDoorDevice, confirmDoorDevice.doorOpenRequiresDoorNo ? parsedDoorNo : undefined)
              }}
            >
              {tr('立即开门')}
            </button>
            <button type="button" onClick={() => { setConfirmDoorDevice(undefined); setConfirmDoorNoInput('') }}>{tr('取消')}</button>
          </div>
        </div>
      )}

      {loading && !data ? (
        <p style={{ fontSize: 13, opacity: 0.7 }}>{tr('正在加载团队门禁设备与本人人脸状态…')}</p>
      ) : loadFailed && !data ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ fontSize: 13, margin: 0, opacity: 0.8 }}>{tr('暂时无法加载团队门禁状态，请检查网络或权限后重试。')}</p>
          <button type="button" className="arkme-team-action" disabled={loading} onClick={() => { void reload() }}>
            {tr('重新加载')}
          </button>
        </div>
      ) : !data || data.devices.length === 0 ? (
        <p style={{ fontSize: 13, opacity: 0.75 }}>{tr('当前团队暂未绑定支持自助录脸或远程开门的门禁设备。')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {data.devices.map(dev => {
              const badge = faceBadge(dev.faceStatus)
              const busy = Boolean(busyDevices[dev.deviceId])
              const hasPending = Boolean(pendingDoorChecks[dev.deviceId])
              const missingCapVersion = !dev.capabilitiesVersion
              return (
                <div key={dev.deviceId} style={{ padding: 12, borderRadius: 10, border: '1px solid rgba(148,163,184,0.28)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 14 }}>{dev.name || dev.deviceId}</strong>
                      {dev.location && <span style={{ marginLeft: 6, fontSize: 12, opacity: 0.68 }}>· {dev.location}</span>}
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: `${badge.color}1a`, color: badge.color }}>
                      {badge.label}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.72, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ color: dev.online ? '#15803d' : '#64748b' }}>{dev.online ? tr('● 在线') : tr('○ 离线')}</span>
                    {dev.displayName && <span>{tr('登记姓名：{v0}', { v0: dev.displayName })}</span>}
                    {missingCapVersion && <span style={{ color: '#b45309' }}>{tr('设备能力版本待刷新')}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {dev.supportsDoorOpen && dev.canOpenDoor && (
                      <button
                        type="button"
                        className="arkme-team-action"
                        disabled={!dev.online || busy || hasPending || missingCapVersion}
                        onClick={() => {
                          const key = `${scopePrefix(accountKey, stableTeamKey)}${dev.deviceId}`
                          if (inFlightDeviceOps.has(key) || pendingDoorOutcomeStore.has(key)) return
                          setConfirmDoorNoInput('')
                          setConfirmDoorDevice(dev)
                        }}
                      >
                        {busy ? tr('执行中…') : tr('远程开门')}
                      </button>
                    )}
                    {data.isAdmin && dev.supportsDoorOpen && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, marginLeft: 'auto' }}>
                        <span>{tr('开门权限')}</span>
                        <select
                          aria-label={tr('开门权限')}
                          value={dev.doorOpenPolicy || 'admin_only'}
                          disabled={busy}
                          onChange={e => {
                            const next = e.target.value as TeamHardwareDoorOpenPolicy
                            if (next === 'admin_only' || next === 'all_members') {
                              void updatePolicy(dev, next)
                            }
                          }}
                        >
                          <option value="admin_only">{tr('仅管理员（默认）')}</option>
                          <option value="all_members">{tr('全员可远程开门')}</option>
                          {dev.doorOpenPolicy === 'whitelist' && (
                            <option value="whitelist" disabled>
                              {tr('指定白名单成员（共 {v0} 人）', { v0: String(dev.doorOpenAllowedUserIds?.length ?? 0) })}
                            </option>
                          )}
                        </select>
                      </label>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {data.webFaceEnrollUrl && (
            <div style={{ padding: 12, borderRadius: 10, background: 'rgba(16,185,129,0.08)', display: 'flex', gap: 14, alignItems: 'center' }}>
              {enrollQr && (
                <div style={{ background: '#ffffff', padding: 6, borderRadius: 8, flexShrink: 0 }}>
                  <img src={enrollQr} alt={tr('手机扫码录脸二维码')} style={{ width: 96, height: 96, display: 'block' }} />
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                <strong style={{ fontSize: 13 }}>{tr('录入 / 更新 / 删除本人人脸')}</strong>
                <span style={{ opacity: 0.8 }}>
                  {tr('可使用手机扫码或直接在浏览器打开专属端到端加密录脸页（云端零留存人脸照片）。')}
                </span>
                <div>
                  <a href={data.webFaceEnrollUrl} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
                    {tr('在浏览器中打开录脸与门禁页 ↗')}
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </TeamFeatureDialog>
  )
}
