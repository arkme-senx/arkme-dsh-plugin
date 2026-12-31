import { recordingTimeZone } from '../recording-import-time.js'
// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { randomUUID, createHash } from 'node:crypto'
import { copyFile, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArkmeService } from '../arkme-service.js'
import { ArkmePluginError } from '../services/service.js'
import { recordingCreateRequestUID } from '../recording-import-identity.js'
import { MAX_RECORDING_IMPORT_BYTES, MAX_RECORDING_IMPORT_DURATION_MILLIS, validRecordingImportTaskId } from '../recording-import-contract.js'
import { LocalUsbPortLease, UsbPortLeaseBusyError, type UsbPortLeaseHandle } from '../local-device/port-lease.js'
import type {
  LocalRecorderAudio,
  LocalRecorderAudioGain,
  LocalRecorderBatchImportItem,
  LocalRecorderBatchImportResult,
  LocalRecorderDevice,
  LocalRecorderSnapshot,
  LocalRecorderStorage,
  PendantUsbDeviceState,
  PendantUsbSyncStatus,
} from './contract.js'
import { RecorderCatalog } from './catalog.js'
import {
  computeReclaimableBlocks,
  loadMirrorManifest,
  mirrorBoundPendantViaUsbBridge,
  packageAndUploadMirroredPendant,
  reclaimConfirmedBlocksViaUsbBridge,
  saveMirrorManifest,
  syncBoundPendantClockViaUsbBridge,
  type PendantMirrorManifest,
  type PendantUsbDeviceRpcPort,
} from './pendant-usb-bridge.js'
import { BLOCK_SIZE, RecorderProtocol, type RecorderTransport } from './protocol.js'
import { recorderSerialProvider, isRecorderRecoveryPort, normalizeRecorderPort, recorderPortGroups, recorderPortGroupKey, RecorderPortUnavailableError, type RecorderPort, type RecorderSerialProvider } from './serial.js'
import { atomicWrite, decodeRecorderAudio, digest, readRecorderBlock, recorderBlockPages, syncRecorderVolume, type RecorderManifest } from './volume.js'

interface Account { scope: string; userId: number }
interface StoredDevice { version: 1; device: LocalRecorderDevice; manifest?: RecorderManifest; archives?: RecorderManifest[] }
interface Media extends LocalRecorderAudio { path: string; scope: string; hash: string }
interface Job { scope: string; controller: AbortController; promise: Promise<void> }
interface PendantLiveCache {
  firmwareVersion: string | null
  storage: LocalRecorderStorage | null
  audioGain: LocalRecorderAudioGain | null
  sync: PendantUsbSyncStatus | null
  lastClockSyncAtMs: number | null
  updatedAtMs: number
}
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const VALID_PENDANT_SERIAL = /^[0-9A-F]{16}$/
function normalizePendantSerial(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}
const fail = (message: string, status = 409) => new ArkmePluginError('local-recorder-unavailable', message, true, status)

export class LocalRecorderOwner {
  private readonly ports = new Map<string, RecorderPort>()
  private readonly pendantPorts = new Map<string, string>()
  private readonly jobs = new Map<string, Job>()
  private readonly pendantJobs = new Map<string, Job>()
  private readonly pendantStates = new Map<string, PendantLiveCache>()
  private readonly portLease: LocalUsbPortLease
  private readonly preparing = new Map<string, Promise<Media>>()
  private readonly media = new Map<string, Media>()
  private mediaLifetime = new AbortController()
  private currentScope = ''
  private readonly importing = new Map<string, Promise<unknown>>()
  private readonly receiptLocks = new Map<string, Promise<unknown>>()
  private readonly batchControllers = new Set<AbortController>()
  private discovering = false
  private closed = false
  constructor(private readonly directory: string,
    private readonly service: Pick<ArkmeService, 'recordingImportUserId' | 'acceptRecordingImport' | 'recordingImportReceipt'>,
    private readonly serial: RecorderSerialProvider = recorderSerialProvider,
    private readonly supported = ['darwin', 'win32'].includes(process.platform),
    private readonly namespace = 'local',
    portLease: LocalUsbPortLease = new LocalUsbPortLease(),
    private readonly deviceRpc?: PendantUsbDeviceRpcPort) {
    this.portLease = portLease
  }

  /** Expose active account identity for cross-owner snapshot consistency checks. */
  async currentAccountUserId(): Promise<number> {
    return (await this.account()).userId
  }

  private acquireRecorderLease(group: readonly RecorderPort[], label: string): UsbPortLeaseHandle {
    const groupKey = `rec:${recorderPortGroupKey(group[0]!)}`
    try {
      for (const port of group) {
        this.portLease.assertSafeToOpenPort(port.path, { allowReconcileAfterCooldown: false })
      }
      return this.portLease.acquire(group.map(p => p.path), {
        groupKey,
        label,
        busyMessage: '此录音器正在使用中',
      })
    } catch (error) {
      if (error instanceof UsbPortLeaseBusyError) throw fail(error.message)
      throw error
    }
  }

  private async account(): Promise<Account> {
    if (this.closed) throw fail('设备服务已关闭')
    const userId = await this.service.recordingImportUserId(), scope = digest(`${this.namespace}:${userId}`)
    if (this.currentScope && this.currentScope !== scope) this.cancelActive()
    this.currentScope = scope
    for (const job of this.jobs.values()) if (job.scope !== scope) job.controller.abort()
    for (const job of this.pendantJobs.values()) if (job.scope !== scope) job.controller.abort()
    return { userId, scope }
  }
  private pendantMirrorDirectory(account: Account, serial: string) {
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    return join(this.directory, account.scope, 'pendant-usb', serial, 'v4-mirror')
  }
  private assertDeviceRpc(): PendantUsbDeviceRpcPort {
    if (!this.deviceRpc) throw fail('当前环境暂未启用吊坠直连云端桥接服务', 501)
    return this.deviceRpc
  }
  private summarizeManifest(serial: string, manifest: PendantMirrorManifest, lastClockSyncAtMs: number | null): PendantUsbSyncStatus {
    const reclaimable = computeReclaimableBlocks(manifest)
    const receipts = Object.values(manifest.receipts)
    const uploadedCount = receipts.filter(r => r.state === 'complete' && r.carrierKind === 'desktop_usb').length
    const skippedCount = receipts.filter(r => r.state === 'complete' && r.carrierKind !== 'desktop_usb').length
    const mirroredBytes = manifest.blocks.length * BLOCK_SIZE
    const totalBytes = manifest.totalBlocks * BLOCK_SIZE
    let detail = '已通过电脑 USB 连接，可高速同步录音'
    if (reclaimable.length > 0) {
      detail = `云端已确认，可释放 ${reclaimable.length} 个区块`
    } else if (manifest.blocks.length > 0 && manifest.blocks.length < manifest.totalBlocks) {
      detail = `本机已缓存 ${manifest.blocks.length} / ${manifest.totalBlocks} 块，可继续同步`
    } else if (manifest.blocks.length > 0) {
      detail = `本机已保全 ${manifest.blocks.length} 块，等待核对上传`
    }
    return {
      recorderId: serial,
      state: 'idle',
      detail,
      mirroredBlocks: manifest.blocks.length,
      totalBlocks: manifest.totalBlocks,
      mirroredBytes,
      totalBytes,
      bytesPerSec: null,
      capturesTotal: uploadedCount + skippedCount,
      capturesUploaded: uploadedCount,
      capturesSkipped: skippedCount,
      capturesFailed: 0,
      reclaimableBlocks: reclaimable.length,
      reclaimableBytes: reclaimable.length * BLOCK_SIZE,
      lastClockSyncAtMs,
      updatedAtMs: manifest.updatedAtMs,
    }
  }
  private async guard(account: Account) {
    const current = await this.account()
    if (current.scope !== account.scope) throw fail('账号已切换，设备操作已停止')
  }
  private deviceDirectory(account: Account, id: string) {
    if (!validId(id)) throw fail('设备标识无效', 400)
    return join(this.directory, account.scope, id)
  }
  private async load(account: Account, id: string): Promise<StoredDevice> {
    const row = JSON.parse(await readFile(join(this.deviceDirectory(account, id), 'device.json'), 'utf8')) as StoredDevice
    if (row.version !== 1 || row.device.id !== id || !Array.isArray(row.device.recordings)) throw fail('本机设备索引无效')
    return row
  }
  private async save(account: Account, row: StoredDevice) {
    await this.guard(account)
    const directory = this.deviceDirectory(account, row.device.id)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await atomicWrite(join(directory, 'device.json'), JSON.stringify(row))
  }
  async snapshot(): Promise<LocalRecorderSnapshot> {
    const account = await this.account(), devices: LocalRecorderDevice[] = []
    let supported = this.supported, reason = supported ? '' : '本地设备目前支持 Windows 和 macOS 桌面端'
    let recorderPortsPresent = false
    let recoveryPortsPresent = false
    const presentSerialSet = new Set<string>()
    if (this.supported) {
      try {
        const listed = await this.serial.list()
        const ports = listed.map(port => normalizeRecorderPort(port))
        const groups = recorderPortGroups(listed)
        recorderPortsPresent = groups.length > 0
        recoveryPortsPresent = listed.some(isRecorderRecoveryPort)
        for (const group of groups) {
          for (const port of group) {
            const serial = normalizePendantSerial(port.serialNumber)
            if (VALID_PENDANT_SERIAL.test(serial)) presentSerialSet.add(serial)
          }
        }
        for (const [id, port] of this.ports) if (!ports.some(current => current.path === port.path && (!port.serialNumber || current.serialNumber === port.serialNumber))) this.ports.delete(id)
      } catch { supported = false; reason = '串口组件暂不可用，请更新桌面运行环境或检查驱动后重试。已缓存录音仍可播放。' }
    }
    let names: string[] = []
    try { names = await readdir(join(this.directory, account.scope)) } catch { /* First use. */ }
    const cachedBySerial = new Map<string, LocalRecorderDevice>()
    for (const id of names.filter(validId)) {
      try {
        const row = await this.load(account, id)
        const job = row.device.job?.state === 'syncing' && !this.jobs.has(`${account.scope}:${id}`)
          ? { ...row.device.job, state: 'stopped' as const, detail: '上次同步已停止，可继续读取' } : row.device.job
        const projected = { ...row.device, recordings: row.device.recordings.slice(0, 100), recordingCount: row.device.recordings.length, connected: this.ports.has(id), job }
        devices.push(projected)
        const serial = normalizePendantSerial(projected.serialNumber)
        if (VALID_PENDANT_SERIAL.test(serial)) cachedBySerial.set(serial, projected)
      } catch { /* A damaged local index must not expose another account's state. */ }
    }
    const knownPendantSerials = new Set<string>(presentSerialSet)
    for (const serial of cachedBySerial.keys()) knownPendantSerials.add(serial)
    for (const key of this.pendantStates.keys()) {
      if (key.startsWith(`${account.scope}:`)) knownPendantSerials.add(key.slice(account.scope.length + 1))
    }
    let mirrorDirs: string[] = []
    try { mirrorDirs = await readdir(join(this.directory, account.scope, 'pendant-usb')) } catch { /* None yet. */ }
    for (const dirName of mirrorDirs) {
      const serial = normalizePendantSerial(dirName)
      if (VALID_PENDANT_SERIAL.test(serial)) knownPendantSerials.add(serial)
    }

    const pendantUsbBySerial: Record<string, PendantUsbDeviceState> = {}
    for (const serial of knownPendantSerials) {
      const portPresent = presentSerialSet.has(serial)
      const live = this.pendantStates.get(`${account.scope}:${serial}`)
      const cached = cachedBySerial.get(serial)
      const manifest = await loadMirrorManifest(this.pendantMirrorDirectory(account, serial)).catch(() => null)
      const jobRunning = this.pendantJobs.has(`${account.scope}:${serial}`)
      let sync = live?.sync ?? null
      if (sync && (sync.state === 'mirroring' || sync.state === 'uploading' || sync.state === 'reclaiming') && !jobRunning) {
        sync = { ...sync, state: 'stopped', detail: '上次同步已中断，可点击继续同步' }
      } else if (!sync && manifest) {
        sync = this.summarizeManifest(serial, manifest, live?.lastClockSyncAtMs ?? null)
      }
      pendantUsbBySerial[serial] = {
        recorderId: serial,
        portPresent,
        firmwareVersion: live?.firmwareVersion ?? cached?.firmwareVersion ?? null,
        storage: live?.storage ?? cached?.storage ?? null,
        audioGain: live?.audioGain ?? cached?.audioGain ?? null,
        sync,
        updatedAtMs: Math.max(live?.updatedAtMs ?? 0, cached?.updatedAtMillis ?? 0, manifest?.updatedAtMs ?? 0),
      }
    }

    const presentRecorderSerials = [...presentSerialSet].sort()
    await this.guard(account)
    return {
      supported,
      ...(reason ? { reason } : {}),
      devices,
      recorderPortsPresent,
      recoveryPortsPresent,
      presentRecorderSerials,
      pendantUsbBySerial,
    }
  }
  async discover(signal: AbortSignal): Promise<LocalRecorderSnapshot> {
    if (!this.supported) return this.snapshot()
    if (this.discovering) throw fail('正在查找设备，请稍候')
    const account = await this.account()
    this.discovering = true
    try {
      const groups = recorderPortGroups(await this.serial.list()).slice(0, 16), candidates = groups.flat()
      const visible = new Set(candidates.map(port => port.path))
      for (const [id, port] of this.ports) if (!visible.has(port.path)) this.ports.delete(id)
      const failures: unknown[] = []
      let discovered = 0, attempts = 0
      for (const group of groups) {
        signal.throwIfAborted(); await this.guard(account)
        if (group.some(port => this.portLease.isPortHeld(port.path))) continue
        try { await this.serial.assertAvailable?.(group) }
        catch (error) { failures.push(error); continue }
        signal.throwIfAborted(); await this.guard(account)
        if (group.some(port => this.portLease.isPortHeld(port.path))) continue
        let lease: UsbPortLeaseHandle
        try { lease = this.acquireRecorderLease(group, 'local-recorder-discover') }
        catch { continue }
        try {
          for (const candidate of group) {
            if (attempts >= 16) break
            signal.throwIfAborted(); await this.guard(account)
            attempts++
            let connection
            try {
              connection = await this.serial.open(candidate)
              signal.throwIfAborted(); await this.guard(account)
              const protocol = new RecorderProtocol(connection)
              const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(3500)])
              await protocol.info(probeSignal)
              // Probe read-only unencrypted metadata & positive read capability evidence (never treats 0x08/BUSY/UNSUPPORTED as disconnect!).
              let storage: LocalRecorderDevice['storage'] = null
              try { storage = await protocol.storage(probeSignal) } catch { signal.throwIfAborted(); storage = null }
              let audioGain: LocalRecorderDevice['audioGain'] = null
              try { audioGain = await protocol.audioGain(probeSignal) } catch { signal.throwIfAborted(); audioGain = null }
              let identity: Awaited<ReturnType<RecorderProtocol['queryDeviceIdentity']>> = null
              if (protocol.capabilities !== 0) {
                // Only send text DEVICE_IDENTITY when 0x02 INFO capability flags indicate current firmware,
                // keeping legacy V2 discovery zero-overhead.
                identity = await protocol.queryDeviceIdentity(probeSignal)
              }
              let usbMode: LocalRecorderDevice['usbMode'] = 'legacy_v2_sync'
              if (protocol.capabilities !== 0) {
                try {
                  const cap = await protocol.probePlaintextReadCapability(probeSignal)
                  if (cap === 'encrypted_only' || cap === 'unsupported') usbMode = 'current_pendant_readonly'
                  else if (cap === 'busy') usbMode = 'busy'
                  else usbMode = 'legacy_v2_sync'
                } catch {
                  signal.throwIfAborted()
                  usbMode = 'current_pendant_readonly'
                }
              }
              const stableSerial = candidate.serialNumber || identity?.deviceId || null
              const id = digest(`arkme-recorder:${stableSerial || candidate.path}`)
              let row: StoredDevice
              try { row = await this.load(account, id) } catch {
                row = { version: 1, device: { id, name: usbMode === 'current_pendant_readonly' && stableSerial ? `吊坠 ${stableSerial.slice(-4).toUpperCase()}` : 'Arkme Recorder', serialNumber: stableSerial,
                  connected: true, storage: null, recordings: [], recordingCount: 0, updatedAtMillis: 0, job: null } }
              }
              row.device.storage = storage
              row.device.usbMode = usbMode
              if (identity?.firmwareVersion) row.device.firmwareVersion = identity.firmwareVersion
              if (audioGain) row.device.audioGain = audioGain
              if (usbMode === 'current_pendant_readonly' && stableSerial && row.device.name === 'Arkme Recorder') {
                row.device.name = `吊坠 ${stableSerial.slice(-4).toUpperCase()}`
              }
              this.ports.set(id, candidate)
              row.device.updatedAtMillis = Date.now(); await this.save(account, row)
              discovered++; break
            } catch (error) {
              signal.throwIfAborted()
              failures.push(error)
              for (const [id, port] of this.ports) if (port.path === candidate.path) this.ports.delete(id)
            } finally { await connection?.close() }
          }
        } finally { lease.release() }
      }
      if (!discovered && failures.length) {
        const unavailable = failures.find(error => error instanceof RecorderPortUnavailableError)
        throw fail(unavailable instanceof Error ? unavailable.message : '已发现录音器 USB 接口，但未能读取设备信息，请确认其他客户端已退出后重试')
      }
      return await this.snapshot()
    } finally { this.discovering = false }
  }
  async sync(id: string): Promise<LocalRecorderSnapshot> {
    const account = await this.account(), key = `${account.scope}:${id}`, candidate = this.ports.get(id)
    if (!this.supported || !candidate) throw fail('请先查找并连接录音器')
    if (this.jobs.has(key) || this.portLease.isPortHeld(candidate.path)) throw fail('此录音器正在使用中')
    const row = await this.load(account, id), controller = new AbortController()
    if (row.device.usbMode === 'current_pendant_readonly') {
      throw fail('该录音吊坠采用安全加密同步，请放回充电盒自动上传或使用手机即我 App 同步')
    }
    if (row.device.usbMode === 'busy') {
      throw fail('录音吊坠当前正忙，暂无法判定读取能力，请稍后重新点击「查找设备」检测')
    }
    const group = recorderPortGroups(await this.serial.list()).find(ports => recorderPortGroupKey(ports[0]!) === recorderPortGroupKey(candidate))
    if (!group?.some(port => port.path === candidate.path)) throw fail('录音器连接已变化，请重新查找设备')
    try { await this.serial.assertAvailable?.(group) } catch (error) {
      throw fail(error instanceof RecorderPortUnavailableError ? error.message : '无法访问录音器，请检查连接后重试')
    }
    await this.guard(account)
    const lease = this.acquireRecorderLease(group, 'local-recorder-sync')
    row.device.job = { state: 'syncing', blocks: 0, detail: '正在读取录音卷', transfer: {
      phase: 'checking', startedAtMillis: Date.now(), elapsedMillis: 0, readMillis: 0, readBytes: 0, scannedBlocks: 0, totalBlocks: null } }
    try { await this.save(account, row) } catch (error) { lease.release(); throw error }
    const promise = this.runSync(account, candidate, row, controller.signal).finally(() => {
      this.jobs.delete(key); lease.release()
    })
    this.jobs.set(key, { scope: account.scope, controller, promise })
    return this.snapshot()
  }
  private async runSync(account: Account, candidate: RecorderPort, row: StoredDevice, signal: AbortSignal) {
    let connection
    const catalog = new RecorderCatalog(), directory = this.deviceDirectory(account, row.device.id)
    const transfer = row.device.job!.transfer!
    let lastPublished = 0
    const publish = async (force = false) => {
      if (!force && Date.now() - lastPublished < 750) return
      await this.guard(account)
      if (row.manifest) {
        const current = catalog.recordings(row.manifest)
        row.device.recordings = [...row.device.recordings.filter(recording => !recording.id.startsWith(`${row.manifest!.volume}.`)), ...current]
        row.device.recordingCount = row.device.recordings.length
      }
      transfer.elapsedMillis = Math.max(0, Date.now() - transfer.startedAtMillis)
      row.device.updatedAtMillis = Math.max(Date.now(), row.device.updatedAtMillis + 1)
      await this.save(account, row); lastPublished = Date.now()
    }
    try {
      connection = await this.serial.open(candidate)
      const read = connection.readExactly.bind(connection)
      connection.readExactly = async (length, abort) => {
        const began = performance.now()
        try { const bytes = await read(length, abort); transfer.readBytes += bytes.length; return bytes }
        finally { transfer.readMillis += Math.max(0, performance.now() - began) }
      }
      const protocol = new RecorderProtocol(connection)
      await protocol.info(signal)
      await syncRecorderVolume(protocol, directory, signal, async (manifest, detail) => {
        if (row.manifest && row.manifest.volume !== manifest.volume) {
          row.archives ??= []
          if (!row.archives.some(old => old.volume === row.manifest!.volume)) row.archives.push(row.manifest)
        }
        row.manifest = manifest
        await catalog.update(directory, manifest, signal)
        row.device.job = { state: 'syncing', blocks: manifest.blocks.length, detail, transfer }
        await publish(detail === '同步完成' || detail === '设备中暂无录音')
      }, () => this.guard(account), async progress => {
        const firstRead = transfer.totalBlocks === null && progress.totalBlocks !== null
        Object.assign(transfer, progress)
        if (row.device.job) {
          const pct =
            progress.totalBlocks && progress.totalBlocks > 0
              ? Math.min(99, Math.max(1, Math.round(((progress.scannedBlocks + 1) / progress.totalBlocks) * 100)))
              : null
          row.device.job.detail =
            progress.phase === 'checking'
              ? '正在核对设备状态'
              : progress.phase === 'indexing'
                ? '正在整理录音列表'
                : pct !== null
                  ? `正在读取录音 (${pct}%)`
                  : '正在读取录音'
        }
        if (firstRead) { transfer.elapsedMillis = Math.max(0, Date.now() - transfer.startedAtMillis); await this.save(account, row) }
      })
      try { row.device.storage = await protocol.storage(signal) } catch { signal.throwIfAborted() }
      transfer.phase = 'completed'
      if (transfer.totalBlocks !== null) transfer.scannedBlocks = transfer.totalBlocks
      row.device.job = { state: 'completed', blocks: row.manifest?.blocks.length ?? 0, detail: '同步完成', transfer }
    } catch (error) {
      transfer.phase = signal.aborted ? 'stopped' : 'failed'
      row.device.job = { state: signal.aborted ? 'stopped' : 'failed', blocks: row.manifest?.blocks.length ?? 0, transfer,
        detail: signal.aborted ? '已停止，已读取内容保留，可继续同步' : error instanceof RecorderPortUnavailableError
          ? error.message : '读取中断，已保留进度。请检查设备连接后继续同步。' }
    } finally {
      await connection?.close()
      try {
        await this.guard(account)
        if (row.manifest) await catalog.update(directory, row.manifest)
        await publish(true)
      } catch { /* Account switch or invalid cache: retain the last committed index. */ }
    }
  }
  async stop(id: string) {
    const account = await this.account()
    if (!validId(id)) throw fail('设备标识无效', 400)
    this.jobs.get(`${account.scope}:${id}`)?.controller.abort()
    return this.snapshot()
  }
  async recordings(id: string, offset: number, revision: number) {
    const account = await this.account(), row = await this.load(account, id)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > row.device.recordings.length) throw fail('录音分页参数无效', 400)
    if (revision !== row.device.updatedAtMillis) throw fail('录音列表已变化，请重新选择设备后继续')
    await this.guard(account)
    return { items: row.device.recordings.slice(offset, offset + 100), total: row.device.recordings.length, revision }
  }
  async prepare(id: string, recordingId: string): Promise<LocalRecorderAudio> {
    const account = await this.account(), key = `${account.scope}:${id}:${recordingId}`
    let promise = this.preparing.get(key)
    if (!promise) {
      if (this.preparing.size >= 2) throw fail('正在准备其他音频，请稍候')
      promise = this.buildAudio(account, id, recordingId).finally(() => this.preparing.delete(key))
      this.preparing.set(key, promise)
    }
    const { path, scope, hash, ...result } = await promise
    await this.guard(account)
    return result
  }
  private async buildAudio(account: Account, id: string, recordingId: string): Promise<Media> {
    const lifetime = this.mediaLifetime.signal
    const row = await this.load(account, id), recording = row.device.recordings.find(item => item.id === recordingId)
    const manifest = [row.manifest, ...(row.archives ?? [])].find(value => value && recordingId.startsWith(`${value.volume}.`))
    if (!manifest || !recording || recording.id !== `${manifest.volume}.${recording.sessionId}`) throw fail('请先同步这条录音')
    const directory = this.deviceDirectory(account, id), temporary = join(directory, `${randomUUID()}.wav.part`)
    const handle = await open(temporary, 'wx', 0o600)
    let bytes = 0
    try {
      await handle.writeFile(Buffer.alloc(44))
      for (const block of manifest.blocks) {
        lifetime.throwIfAborted(); await this.guard(account)
        for (const page of recorderBlockPages(await readRecorderBlock(directory, manifest, block))) {
          if (page.type !== 4 || page.sessionId !== recording.sessionId) continue
          const pcm = decodeRecorderAudio(page); bytes += pcm.length
          if (bytes + 44 > MAX_RECORDING_IMPORT_BYTES) throw fail('这条录音超过 1 GB，请使用原客户端分段导出')
          await handle.writeFile(pcm)
        }
      }
      if (!bytes) throw fail('这条录音没有已缓存的音频')
      const header = Buffer.alloc(44)
      header.write('RIFF'); header.writeUInt32LE(bytes + 36, 4); header.write('WAVEfmt ', 8)
      header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
      header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
      header.write('data', 36); header.writeUInt32LE(bytes, 40)
      await handle.write(header, 0, 44, 0); await handle.sync(); await handle.close()
      // Includes the header so import's SHA256 is the exact file identity.
      const sha = createHash('sha256'); const file = await open(temporary, 'r')
      try { for await (const chunk of file.createReadStream()) sha.update(chunk) } finally { await file.close() }
      const fileHash = sha.digest('hex'), ref = digest(`${account.scope}:${id}:${recordingId}:${fileHash}`)
      const path = join(directory, `${ref}.wav`)
      lifetime.throwIfAborted(); await this.guard(account)
      // Windows cannot replace a WAV held open by the player. Content-addressed
      // output is immutable; verify and reuse an existing copy instead.
      let existing = false
      try {
        if ((await stat(path)).size === bytes + 44) {
          const oldHash = createHash('sha256'), old = await open(path, 'r')
          try { for await (const chunk of old.createReadStream()) oldHash.update(chunk) } finally { await old.close() }
          existing = oldHash.digest('hex') === fileHash
        }
      } catch { /* No verified output yet. */ }
      if (existing) await unlink(temporary)
      else await rename(temporary, path)
      // Sanitize newly prepared filename: readable timestamp + opaque short hash (ZERO device serial or sessionId),
      // while preserving frozen receipt identity for previously admitted imports.
      const timeTag = recording.startAtMillis && Number.isFinite(recording.startAtMillis) && recording.startAtMillis > 0
        ? new Date(recording.startAtMillis).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
        : 'Unknown'
      const media: Media = { ref, path, scope: account.scope, hash: fileHash,
        fileName: `Arkme-Recording-${timeTag}-${fileHash.slice(0, 8)}.wav`,
        durationMillis: Math.floor(bytes / 32), size: bytes + 44 }
      this.media.set(ref, media)
      // Bounded handles; audio files remain durable and can be prepared again.
      if (this.media.size > 256) this.media.delete(this.media.keys().next().value!)
      return media
    } finally { await handle.close().catch(() => undefined); await unlink(temporary).catch(() => undefined) }
  }
  async resolveAudio(ref: string): Promise<Media & { signal: AbortSignal }> {
    const account = await this.account(), media = this.media.get(ref)
    if (!validId(ref) || !media || media.scope !== account.scope) throw fail('音频引用已失效，请重新点击播放', 404)
    if ((await stat(media.path)).size !== media.size) throw fail('本机音频文件已变化，请重新同步')
    await this.guard(account)
    return { ...media, signal: this.mediaLifetime.signal }
  }
  async importAudio(
    id: string,
    recordingId: string,
    startAtMillis: number,
    ownership: string,
    timeZone?: string,
    options: { pinnedAccount?: Account; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    options.signal?.throwIfAborted()
    const account = options.pinnedAccount ?? await this.account()
    await this.guard(account)
    // Normalize timezone suffix consistently with receiptPath so default vs explicit UTC never race.
    const tzKey = timeZone === undefined ? 'default' : recordingTimeZone(timeZone)
    const key = `${account.scope}:${id}:${recordingId}:${startAtMillis}:${ownership}:${tzKey}`
    let promise = this.importing.get(key)
    if (!promise) {
      promise = this.admitAudio(account, id, recordingId, startAtMillis, ownership, timeZone, options.signal)
        .finally(() => this.importing.delete(key))
      this.importing.set(key, promise)
    }
    return await promise
  }
  private async admitAudio(
    account: Account,
    id: string,
    recordingId: string,
    startAtMillis: number,
    ownership: string,
    timeZone?: string,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    await this.guard(account)
    const archiveZone = recordingTimeZone(timeZone ?? 'UTC')
    const row = await this.load(account, id)
    if (!row.device.recordings.find(item => item.id === recordingId)?.complete) throw fail('录音尚未结束，请完成同步后再导入')
    if (!Number.isSafeInteger(startAtMillis) || startAtMillis <= 0
      || !['self', 'other'].includes(ownership)) throw fail('请核对真实录音时间及归属', 400)
    const prepared = await this.prepare(id, recordingId)
    signal?.throwIfAborted(); await this.guard(account)
    const audio = await this.resolveAudio(prepared.ref)
    if (audio.durationMillis > MAX_RECORDING_IMPORT_DURATION_MILLIS) throw fail('导入单条录音最长支持 10 小时，请先分段导出')
    const receiptHashKey = `${audio.hash}:${startAtMillis}:${ownership}${timeZone === undefined ? '' : ':' + archiveZone}`
    const receiptLockKey = `${account.scope}:${id}:${receiptHashKey}`
    // Serialize receipt admission by canonical final receipt key to prevent concurrent duplicate writes.
    const previous = this.receiptLocks.get(receiptLockKey)
    let releaseLock!: () => void
    const currentLock = new Promise<void>(resolve => { releaseLock = resolve })
    const chained = (previous ?? Promise.resolve()).then(() => currentLock)
    this.receiptLocks.set(receiptLockKey, chained)
    if (previous) await previous.catch(() => undefined)
    try {
      signal?.throwIfAborted(); await this.guard(account)
      const receiptPath = join(this.deviceDirectory(account, id), `import-${digest(receiptHashKey)}.json`)
      let taskId = ''
      let frozenFileName: string | undefined
      try {
        const storedReceipt = JSON.parse(await readFile(receiptPath, 'utf8')) as { taskId?: string; fileName?: string }
        taskId = storedReceipt.taskId ?? ''
        frozenFileName = typeof storedReceipt.fileName === 'string' && storedReceipt.fileName !== '' ? storedReceipt.fileName : undefined
      } catch { /* New admission. */ }
      if (taskId && validRecordingImportTaskId(taskId)) {
        const receipt = await this.service.recordingImportReceipt(taskId, account.userId)
        if (receipt) { await this.guard(account); return receipt }
      } else if (taskId) throw fail('此导入已超过续传期限，请在导入记录中核对后处理')
      else {
        taskId = recordingCreateRequestUID()
        frozenFileName = audio.fileName
        await atomicWrite(receiptPath, JSON.stringify({ taskId, fileName: frozenFileName }))
      }
      const temporary = join(this.deviceDirectory(account, id), `${randomUUID()}.upload`)
      let accepted = false
      try {
        await copyFile(audio.path, temporary); signal?.throwIfAborted(); await this.guard(account)
        if (await this.service.recordingImportUserId() !== account.userId) throw fail('账号已切换，导入已停止')
        const job = await this.service.acceptRecordingImport(temporary, { clientTaskId: taskId, fileName: frozenFileName ?? audio.fileName,
          mimeType: 'audio/wav', fileSize: audio.size, sha256: audio.hash, startAtMillis, timeZone: archiveZone,
          belongUserId: ownership === 'self' ? account.userId : 0, recordingKind: 0 }, account.userId)
        accepted = true; await this.guard(account); return job
      } finally { if (!accepted) await unlink(temporary).catch(() => undefined) }
    } finally {
      releaseLock()
      if (this.receiptLocks.get(receiptLockKey) === chained) {
        this.receiptLocks.delete(receiptLockKey)
      }
    }
  }

  /**
   * Bounded batch import reusing single-item importAudio (concurrency <= 2),
   * strictly pinned to the launch account scope and AbortSignal so an account switch
   * or cancellation immediately stops taking further items.
   */
  async importAudioBatch(
    id: string,
    items: readonly LocalRecorderBatchImportItem[],
    options: { signal?: AbortSignal } = {},
  ): Promise<LocalRecorderBatchImportResult> {
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      throw fail('批量导入每次需选择 1 至 50 条录音', 400)
    }
    options.signal?.throwIfAborted()
    const pinnedAccount = await this.account()
    const controller = new AbortController()
    this.batchControllers.add(controller)
    const onExternalAbort = () => controller.abort(options.signal?.reason)
    if (options.signal) {
      if (options.signal.aborted) controller.abort(options.signal.reason)
      else options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    const accepted: LocalRecorderBatchImportResult['accepted'] = []
    const failed: LocalRecorderBatchImportResult['failed'] = []
    let stoppedByAccountOrAbort = false
    const concurrency = 2
    let cursor = 0
    const worker = async () => {
      while (true) {
        if (controller.signal.aborted || stoppedByAccountOrAbort || cursor >= items.length) break
        try {
          await this.guard(pinnedAccount)
        } catch {
          stoppedByAccountOrAbort = true
          controller.abort()
          break
        }
        // Claim index synchronously AFTER await so concurrent workers can never oversubscribe the last item!
        if (controller.signal.aborted || stoppedByAccountOrAbort || cursor >= items.length) break
        const item = items[cursor++]
        if (!item) break
        try {
          const job = await this.importAudio(id, item.recordingId, item.startAtMillis, item.ownership, item.timeZone, {
            pinnedAccount,
            signal: controller.signal,
          })
          accepted.push({ recordingId: item.recordingId, startAtMillis: item.startAtMillis, job })
        } catch (error) {
          const msg = error instanceof Error ? error.message : '导入失败'
          const isStop =
            controller.signal.aborted ||
            (error instanceof Error && error.name === 'AbortError') ||
            msg.includes('账号已切换') ||
            msg.includes('设备服务已关闭')
          if (isStop) {
            stoppedByAccountOrAbort = true
            controller.abort()
            failed.push({ recordingId: item.recordingId, message: '账号已切换或任务已取消，已停止剩余导入' })
            break
          }
          failed.push({ recordingId: item.recordingId, message: msg })
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
      return { accepted, failed }
    } finally {
      this.batchControllers.delete(controller)
      options.signal?.removeEventListener('abort', onExternalAbort)
    }
  }
  private async openBoundPendantConnection(
    account: Account,
    serial: string,
    signal: AbortSignal,
    label: string,
  ): Promise<{ transport: RecorderTransport; protocol: RecorderProtocol; lease: UsbPortLeaseHandle; port: RecorderPort }> {
    if (!this.supported) throw fail('本地设备目前支持 Windows 和 macOS 桌面端')
    const groups = recorderPortGroups(await this.serial.list())
    const group = groups.find(ports => ports.some(p => normalizePendantSerial(p.serialNumber) === serial))
    if (!group || group.length === 0) throw fail('未检测到该吊坠的 USB 连接，请确认数据线已插牢')
    try {
      await this.serial.assertAvailable?.(group)
    } catch (error) {
      throw fail(error instanceof RecorderPortUnavailableError ? error.message : '无法访问吊坠串口，请检查是否被其他程序占用')
    }
    await this.guard(account)
    const lease = this.acquireRecorderLease(group, label)
    let transferred = false
    try {
      const preferredPath = this.pendantPorts.get(serial)
      const ordered = preferredPath
        ? [...group.filter(p => p.path === preferredPath), ...group.filter(p => p.path !== preferredPath)]
        : [...group]
      let lastError: unknown
      for (const candidate of ordered) {
        signal.throwIfAborted()
        let transport: RecorderTransport | undefined
        try {
          transport = await this.serial.open(candidate)
          await this.guard(account)
          const protocol = new RecorderProtocol(transport)
          const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)])
          await protocol.info(probeSignal)
          this.pendantPorts.set(serial, candidate.path)
          transferred = true
          return { transport, protocol, lease, port: candidate }
        } catch (error) {
          await transport?.close().catch(() => undefined)
          lastError = error
          if (signal.aborted) {
            throw error
          }
        }
      }
      throw fail(lastError instanceof RecorderPortUnavailableError
        ? lastError.message
        : '已检测到吊坠 USB 端口，但未能建立通信，请重新拔插数据线后重试')
    } finally {
      if (!transferred) {
        lease.release()
      }
    }
  }

  private updatePendantLiveCache(account: Account, serial: string, patch: Partial<PendantLiveCache>): PendantLiveCache {
    const key = `${account.scope}:${serial}`
    const prev = this.pendantStates.get(key) ?? {
      firmwareVersion: null,
      storage: null,
      audioGain: null,
      sync: null,
      lastClockSyncAtMs: null,
      updatedAtMs: Date.now(),
    }
    const next: PendantLiveCache = {
      ...prev,
      ...patch,
      updatedAtMs: Date.now(),
    }
    this.pendantStates.set(key, next)
    return next
  }

  /** Read-only probe of a bound USB-connected pendant (0x02 INFO, 0x04 STORAGE, 0x0B AUDIO_GAIN, DEVICE_IDENTITY). */
  async probeBoundPendant(recorderId: string, signal: AbortSignal): Promise<LocalRecorderSnapshot> {
    const serial = normalizePendantSerial(recorderId)
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    const account = await this.account()
    const key = `${account.scope}:${serial}`
    if (this.pendantJobs.has(key)) return this.snapshot()

    const controller = new AbortController()
    const onAbort = () => controller.abort(signal.reason)
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
    const jobSignal = controller.signal

    const run = (async () => {
      const opened = await this.openBoundPendantConnection(account, serial, jobSignal, `pendant-probe:${serial}`)
      try {
        const probeSignal = AbortSignal.any([jobSignal, AbortSignal.timeout(5000)])
        let storage: LocalRecorderStorage | null = null
        try { storage = await opened.protocol.storage(probeSignal) } catch { jobSignal.throwIfAborted() }
        let audioGain: LocalRecorderAudioGain | null = null
        try { audioGain = await opened.protocol.audioGain(probeSignal) } catch { jobSignal.throwIfAborted() }
        let firmwareVersion: string | null = null
        if (opened.protocol.capabilities !== 0) {
          try {
            const identity = await opened.protocol.queryDeviceIdentity(probeSignal)
            firmwareVersion = identity?.firmwareVersion ?? null
          } catch { jobSignal.throwIfAborted() }
        }
        await this.guard(account)
        this.updatePendantLiveCache(account, serial, {
          ...(storage ? { storage } : {}),
          ...(audioGain ? { audioGain } : {}),
          ...(firmwareVersion ? { firmwareVersion } : {}),
        })
      } finally {
        await opened.transport.close().catch(() => undefined)
        opened.lease.release()
      }
    })()

    this.pendantJobs.set(key, { scope: account.scope, controller, promise: run.catch(() => undefined) })
    try {
      await run
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (this.pendantJobs.get(key)?.controller === controller) {
        this.pendantJobs.delete(key)
      }
    }
    return this.snapshot()
  }

  /** Starts 2-phase USB bridge sync for a bound pendant: ① mirror blocks locally (zero flash erase), ② package & upload via desktop_usb. */
  async startBoundPendantSync(recorderId: string, tzOffsetMs = -new Date().getTimezoneOffset() * 60_000): Promise<LocalRecorderSnapshot> {
    const serial = normalizePendantSerial(recorderId)
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    const rpc = this.assertDeviceRpc()
    const account = await this.account()
    const key = `${account.scope}:${serial}`
    if (this.pendantJobs.has(key)) throw fail('该吊坠正在同步中，请稍候')

    const controller = new AbortController()
    const prev = this.pendantStates.get(key)
    const initialSync: PendantUsbSyncStatus = {
      recorderId: serial,
      state: 'mirroring',
      phase: 'connecting',
      detail: '正在连接吊坠并建立安全通道…',
      mirroredBlocks: prev?.sync?.mirroredBlocks ?? 0,
      totalBlocks: prev?.sync?.totalBlocks ?? 0,
      mirroredBytes: prev?.sync?.mirroredBytes ?? 0,
      totalBytes: prev?.sync?.totalBytes ?? 0,
      bytesPerSec: null,
      capturesTotal: 0,
      capturesUploaded: 0,
      capturesSkipped: 0,
      capturesFailed: 0,
      reclaimableBlocks: prev?.sync?.reclaimableBlocks ?? 0,
      reclaimableBytes: prev?.sync?.reclaimableBytes ?? 0,
      lastClockSyncAtMs: prev?.lastClockSyncAtMs ?? null,
      updatedAtMs: Date.now(),
    }
    this.updatePendantLiveCache(account, serial, { sync: initialSync })

    const promise = this.runBoundPendantSync(account, serial, rpc, tzOffsetMs, controller.signal)
      .finally(() => {
        if (this.pendantJobs.get(key)?.controller === controller) {
          this.pendantJobs.delete(key)
        }
      })
    this.pendantJobs.set(key, { scope: account.scope, controller, promise })
    return this.snapshot()
  }

  private async runBoundPendantSync(
    account: Account,
    serial: string,
    rpc: PendantUsbDeviceRpcPort,
    tzOffsetMs: number,
    signal: AbortSignal,
  ): Promise<void> {
    const mirrorDir = this.pendantMirrorDirectory(account, serial)
    const publishProgress = (p: PendantUsbSyncStatus) => {
      this.updatePendantLiveCache(account, serial, { sync: p })
    }
    try {
      // Phase 1: Open CDC0, refresh read-only metadata, and mirror encrypted blocks to local disk.
      let manifest: PendantMirrorManifest
      const opened = await this.openBoundPendantConnection(account, serial, signal, `pendant-sync:${serial}`)
      try {
        const metaSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
        try {
          const storage = await opened.protocol.storage(metaSignal)
          this.updatePendantLiveCache(account, serial, { storage })
        } catch { signal.throwIfAborted() }
        if (opened.protocol.capabilities !== 0) {
          try {
            const identity = await opened.protocol.queryDeviceIdentity(metaSignal)
            if (identity?.firmwareVersion) {
              this.updatePendantLiveCache(account, serial, { firmwareVersion: identity.firmwareVersion })
            }
          } catch { signal.throwIfAborted() }
        }
        manifest = await mirrorBoundPendantViaUsbBridge({
          transport: opened.transport,
          rpc,
          recorderId: serial,
          mirrorDir,
          signal,
          checkGuard: () => this.guard(account),
          onProgress: p => {
            publishProgress({
              recorderId: serial,
              state: 'mirroring',
              phase: p.phase,
              detail: p.detail,
              mirroredBlocks: p.mirroredBlocks,
              totalBlocks: p.totalBlocks,
              mirroredBytes: p.mirroredBytes,
              totalBytes: p.totalBytes,
              bytesPerSec: p.bytesPerSec,
              capturesTotal: p.capturesTotal,
              capturesUploaded: p.capturesUploaded,
              capturesSkipped: p.capturesSkipped,
              capturesFailed: p.capturesFailed,
              reclaimableBlocks: p.reclaimableBlocks,
              reclaimableBytes: p.reclaimableBytes,
              lastClockSyncAtMs: this.pendantStates.get(`${account.scope}:${serial}`)?.lastClockSyncAtMs ?? null,
              updatedAtMs: Date.now(),
            })
          },
        })
      } finally {
        await opened.transport.close().catch(() => undefined)
        opened.lease.release()
      }

      // Phase 2: Package locally & upload to cloud via desktop_usb (serial port is already released!).
      await this.guard(account)
      const result = await packageAndUploadMirroredPendant({
        rpc,
        manifest,
        mirrorDir,
        tzOffsetMs,
        signal,
        checkGuard: () => this.guard(account),
        onProgress: p => {
          publishProgress({
            recorderId: serial,
            state: 'uploading',
            phase: p.phase,
            detail: p.detail,
            mirroredBlocks: p.mirroredBlocks,
            totalBlocks: p.totalBlocks,
            mirroredBytes: p.mirroredBytes,
            totalBytes: p.totalBytes,
            bytesPerSec: p.bytesPerSec,
            capturesTotal: p.capturesTotal,
            capturesUploaded: p.capturesUploaded,
            capturesSkipped: p.capturesSkipped,
            capturesFailed: p.capturesFailed,
            reclaimableBlocks: p.reclaimableBlocks,
            reclaimableBytes: p.reclaimableBytes,
            lastClockSyncAtMs: this.pendantStates.get(`${account.scope}:${serial}`)?.lastClockSyncAtMs ?? null,
            updatedAtMs: Date.now(),
          })
        },
      })

      const eligibleCaptures = result.captures.filter(c => c.complete && c.startAtMs !== null && c.endAtMs !== null)
      const failedPackageCaptures = result.captures.filter(c => !c.complete && !c.isLegacy)
      const totalTrackedCaptures = eligibleCaptures.length + failedPackageCaptures.length
      let uploadedCount = 0
      let skippedCount = 0
      let deletedCount = 0
      let uploadFailedCount = 0
      for (const cap of eligibleCaptures) {
        const receipt = result.manifest.receipts[cap.captureId]
        if (!receipt) {
          uploadFailedCount++
        } else if (receipt.state === 'deleted') {
          deletedCount++
        } else if (receipt.carrierKind === 'desktop_usb') {
          uploadedCount++
        } else {
          skippedCount++
        }
      }
      const failedCount = uploadFailedCount + failedPackageCaptures.length
      const firstPackageError = failedPackageCaptures.find(c => c.errorReason)?.errorReason ?? null
      const accountedOkCount = uploadedCount + skippedCount + deletedCount

      const detail =
        totalTrackedCaptures === 0
          ? '同步完成：吊坠中暂无可上传的新录音'
          : failedCount > 0
            ? (firstPackageError
              ? `已保全本机，${accountedOkCount}/${totalTrackedCaptures} 段已对账，${failedCount} 段未入云（${firstPackageError}）`
              : `已保全本机，${accountedOkCount}/${totalTrackedCaptures} 段已对账，${failedCount} 段待重试`)
            : deletedCount > 0
              ? `已完成对账：${uploadedCount + skippedCount} 段已入云，${deletedCount} 段云端已删除${result.reclaimableBlocks > 0 ? '，可按需释放已确认空间' : ''}`
              : result.reclaimableBlocks > 0
                ? `全部 ${eligibleCaptures.length} 段已入云转写，可按需释放吊坠空间`
                : `全部 ${eligibleCaptures.length} 段已上传并进入云端转写`

      publishProgress({
        recorderId: serial,
        state: failedCount > 0 ? 'failed' : 'completed',
        phase: 'completed',
        detail,
        mirroredBlocks: result.manifest.blocks.length,
        totalBlocks: result.manifest.totalBlocks,
        mirroredBytes: result.manifest.blocks.length * BLOCK_SIZE,
        totalBytes: result.manifest.totalBlocks * BLOCK_SIZE,
        bytesPerSec: null,
        capturesTotal: totalTrackedCaptures,
        capturesUploaded: uploadedCount,
        capturesSkipped: skippedCount + deletedCount,
        capturesFailed: failedCount,
        reclaimableBlocks: result.reclaimableBlocks,
        reclaimableBytes: result.reclaimableBytes,
        lastClockSyncAtMs: this.pendantStates.get(`${account.scope}:${serial}`)?.lastClockSyncAtMs ?? null,
        updatedAtMs: Date.now(),
      })
    } catch (error) {
      const prev = this.pendantStates.get(`${account.scope}:${serial}`)?.sync
      const aborted = signal.aborted
      publishProgress({
        recorderId: serial,
        state: aborted ? 'stopped' : 'failed',
        detail: aborted
          ? '已暂停，本机已读取的录音镜像已安全保留，可随时继续同步'
          : error instanceof Error && error.message
            ? error.message
            : 'USB 同步中断，已读取数据保留在本机，请检查连接后重试',
        mirroredBlocks: prev?.mirroredBlocks ?? 0,
        totalBlocks: prev?.totalBlocks ?? 0,
        mirroredBytes: prev?.mirroredBytes ?? 0,
        totalBytes: prev?.totalBytes ?? 0,
        bytesPerSec: null,
        capturesTotal: prev?.capturesTotal ?? 0,
        capturesUploaded: prev?.capturesUploaded ?? 0,
        capturesSkipped: prev?.capturesSkipped ?? 0,
        capturesFailed: prev?.capturesFailed ?? 0,
        reclaimableBlocks: prev?.reclaimableBlocks ?? 0,
        reclaimableBytes: prev?.reclaimableBytes ?? 0,
        lastClockSyncAtMs: this.pendantStates.get(`${account.scope}:${serial}`)?.lastClockSyncAtMs ?? null,
        updatedAtMs: Date.now(),
      })
    }
  }

  async stopBoundPendantSync(recorderId: string): Promise<LocalRecorderSnapshot> {
    const serial = normalizePendantSerial(recorderId)
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    const account = await this.account()
    this.pendantJobs.get(`${account.scope}:${serial}`)?.controller.abort()
    return this.snapshot()
  }

  /** Syncs server trusted clock to a bound USB-connected pendant via usb-bridge 0x0E. */
  async syncBoundPendantTime(recorderId: string, signal: AbortSignal): Promise<{ serverTimeMs: number; snapshot: LocalRecorderSnapshot }> {
    const serial = normalizePendantSerial(recorderId)
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    const rpc = this.assertDeviceRpc()
    const account = await this.account()
    const key = `${account.scope}:${serial}`
    if (this.pendantJobs.has(key)) throw fail('吊坠正在执行同步或维护任务，请稍候再校准时间')
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal.reason)
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
    const jobSignal = controller.signal

    let serverTimeMs = 0
    const run = (async () => {
      const opened = await this.openBoundPendantConnection(account, serial, jobSignal, `pendant-time:${serial}`)
      try {
        const res = await syncBoundPendantClockViaUsbBridge({
          transport: opened.transport,
          rpc,
          recorderId: serial,
          signal: jobSignal,
        })
        serverTimeMs = res.serverTimeMs
        await this.guard(account)
        const prev = this.pendantStates.get(key)
        this.updatePendantLiveCache(account, serial, {
          lastClockSyncAtMs: serverTimeMs,
          ...(prev?.sync ? { sync: { ...prev.sync, lastClockSyncAtMs: serverTimeMs, updatedAtMs: Date.now() } } : {}),
        })
      } finally {
        await opened.transport.close().catch(() => undefined)
        opened.lease.release()
      }
    })()
    this.pendantJobs.set(key, { scope: account.scope, controller, promise: run.catch(() => undefined) })
    try {
      await run
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (this.pendantJobs.get(key)?.controller === controller) {
        this.pendantJobs.delete(key)
      }
    }
    return { serverTimeMs, snapshot: await this.snapshot() }
  }

  /**
   * Starts background reclamation of ONLY server-confirmed uploaded blocks on a bound
   * USB-connected pendant (0x11+0x10 -> verified 0x13 ACCEPT_HANDOFF -> batched 0x15 MAINTAIN),
   * checkpointing manifest + disk per accepted batch and refreshing 0x0A STORAGE on completion.
   */
  async reclaimBoundPendantSpace(
    recorderId: string,
    options: { allowDeleted?: boolean },
    signal: AbortSignal,
  ): Promise<{ acceptedBlocks: number; reclaimedBlocks: number; started: boolean; snapshot: LocalRecorderSnapshot }> {
    signal.throwIfAborted()
    const serial = normalizePendantSerial(recorderId)
    if (!VALID_PENDANT_SERIAL.test(serial)) throw fail('吊坠序列号无效', 400)
    const rpc = this.assertDeviceRpc()
    const account = await this.account()
    const key = `${account.scope}:${serial}`
    if (this.pendantJobs.has(key)) throw fail('吊坠正在执行同步或维护任务，请等待完成后再释放空间')

    const mirrorDir = this.pendantMirrorDirectory(account, serial)
    const manifest = await loadMirrorManifest(mirrorDir)
    signal.throwIfAborted()
    if (!manifest) throw fail('尚未完成本机镜像与云端确认，暂不可释放吊坠空间')
    const eligible = computeReclaimableBlocks(manifest, { allowDeleted: options.allowDeleted })
    if (eligible.length === 0) throw fail('当前没有已完成云端确认对账的可释放录音块')
    if (this.pendantJobs.has(key)) throw fail('吊坠正在执行同步或维护任务，请等待完成后再释放空间')

    const controller = new AbortController()
    const jobSignal = controller.signal
    const baseSync = this.pendantStates.get(key)?.sync ?? this.summarizeManifest(serial, manifest, this.pendantStates.get(key)?.lastClockSyncAtMs ?? null)
    this.updatePendantLiveCache(account, serial, {
      sync: {
        ...baseSync,
        state: 'reclaiming',
        phase: 'reclaiming',
        detail: `正在安全释放 ${eligible.length} 个已入云区块…`,
        reclaimableBlocks: eligible.length,
        reclaimableBytes: eligible.length * BLOCK_SIZE,
        updatedAtMs: Date.now(),
      },
    })

    const job = { scope: account.scope, controller, promise: Promise.resolve() as Promise<void> }
    this.pendantJobs.set(key, job)

    const run = (async () => {
      let acceptedSoFar = 0
      const blocksDir = join(mirrorDir, 'blocks')
      let opened: Awaited<ReturnType<LocalRecorderOwner['openBoundPendantConnection']>> | null = null
      try {
        opened = await this.openBoundPendantConnection(account, serial, jobSignal, `pendant-reclaim:${serial}`)
        const result = await reclaimConfirmedBlocksViaUsbBridge({
          transport: opened.transport,
          rpc,
          manifest,
          mirrorDir,
          signal: jobSignal,
          allowDeleted: options.allowDeleted,
          checkGuard: () => this.guard(account),
          onProgress: p => {
            const cur = this.pendantStates.get(key)?.sync ?? baseSync
            const remainingBlocks = Math.max(0, p.totalBlocks - p.acceptedBlocks)
            this.updatePendantLiveCache(account, serial, {
              sync: {
                ...cur,
                state: 'reclaiming',
                phase: 'reclaiming',
                detail: p.detail,
                mirroredBlocks: manifest.blocks.length,
                totalBlocks: manifest.totalBlocks,
                mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
                totalBytes: manifest.totalBlocks * BLOCK_SIZE,
                reclaimableBlocks: remainingBlocks,
                reclaimableBytes: remainingBlocks * BLOCK_SIZE,
                updatedAtMs: Date.now(),
              },
            })
          },
          onBatchAccepted: async batch => {
            const acceptedKeys = new Set(batch.map(b => `${b.blockSequence}:${b.physicalBlock}`))
            const filesToRemove = manifest.blocks
              .filter(b => acceptedKeys.has(`${b.blockSequence}:${b.physicalBlock}`) && /^blk_\d+_\d+\.bin$/.test(b.fileName))
              .map(b => b.fileName)
            const nextBlocks = manifest.blocks.filter(b => !acceptedKeys.has(`${b.blockSequence}:${b.physicalBlock}`))
            const nextCoverage = manifest.blockCoverage
              ? manifest.blockCoverage.filter(b => !acceptedKeys.has(`${b.blockSequence}:${b.physicalBlock}`))
              : undefined
            const nextTotalBlocks = Math.max(0, manifest.totalBlocks - batch.length)
            const nextUpdatedAtMs = Date.now()
            const nextManifest: PendantMirrorManifest = {
              ...manifest,
              blocks: nextBlocks,
              ...(nextCoverage !== undefined ? { blockCoverage: nextCoverage } : {}),
              totalBlocks: nextTotalBlocks,
              updatedAtMs: nextUpdatedAtMs,
            }
            // Persist updated manifest BEFORE mutating in-memory state or unlinking local block files so
            // disk-full/IO failures keep memory and disk strictly consistent.
            await saveMirrorManifest(mirrorDir, nextManifest)
            manifest.blocks = nextBlocks
            if (nextCoverage !== undefined) manifest.blockCoverage = nextCoverage
            manifest.totalBlocks = nextTotalBlocks
            manifest.updatedAtMs = nextUpdatedAtMs
            for (const fileName of filesToRemove) {
              await unlink(join(blocksDir, fileName)).catch(() => undefined)
            }
            acceptedSoFar += batch.length
            const remainingReclaimable = computeReclaimableBlocks(manifest, { allowDeleted: options.allowDeleted })
            const cur = this.pendantStates.get(key)?.sync ?? baseSync
            this.updatePendantLiveCache(account, serial, {
              sync: {
                ...cur,
                state: 'reclaiming',
                phase: 'reclaiming',
                mirroredBlocks: manifest.blocks.length,
                totalBlocks: manifest.totalBlocks,
                mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
                totalBytes: manifest.totalBlocks * BLOCK_SIZE,
                reclaimableBlocks: remainingReclaimable.length,
                reclaimableBytes: remainingReclaimable.length * BLOCK_SIZE,
                updatedAtMs: Date.now(),
              },
            })
          },
        })

        let storage: LocalRecorderStorage | null = null
        try { storage = await opened.protocol.storage(AbortSignal.any([jobSignal, AbortSignal.timeout(5000)])) } catch { /* best-effort */ }
        await this.guard(account)
        const remainingReclaimable = computeReclaimableBlocks(manifest, { allowDeleted: options.allowDeleted })
        const cur = this.pendantStates.get(key)?.sync ?? baseSync
        const doneDetail = result.drained
          ? `已安全释放 ${result.acceptedBlocks} 个区块（吊坠回收 ${result.reclaimedBlocks} 块）`
          : `已安全释放 ${result.acceptedBlocks} 个区块（已回收 ${result.reclaimedBlocks} 块，吊坠将在空闲时完成剩余擦除）`
        this.updatePendantLiveCache(account, serial, {
          ...(storage ? { storage } : {}),
          sync: {
            ...cur,
            state: 'completed',
            phase: 'completed',
            detail: doneDetail,
            mirroredBlocks: manifest.blocks.length,
            totalBlocks: manifest.totalBlocks,
            mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
            totalBytes: manifest.totalBlocks * BLOCK_SIZE,
            reclaimableBlocks: remainingReclaimable.length,
            reclaimableBytes: remainingReclaimable.length * BLOCK_SIZE,
            updatedAtMs: Date.now(),
          },
        })
      } catch (error) {
        let storage: LocalRecorderStorage | null = null
        if (opened && !jobSignal.aborted && acceptedSoFar > 0) {
          try { storage = await opened.protocol.storage(AbortSignal.timeout(3000)) } catch { /* best-effort */ }
        }
        const remainingReclaimable = computeReclaimableBlocks(manifest, { allowDeleted: options.allowDeleted })
        const cur = this.pendantStates.get(key)?.sync ?? baseSync
        const errMsg = error instanceof Error && error.message ? error.message : '释放吊坠空间未完成，请重试'
        const detail = jobSignal.aborted
          ? (acceptedSoFar > 0 ? `已暂停释放，已安全释放 ${acceptedSoFar} 个区块，剩余可随时继续` : '已暂停释放吊坠空间')
          : (acceptedSoFar > 0 ? `已安全释放 ${acceptedSoFar} 个区块，后续中断：${errMsg}` : errMsg)
        this.updatePendantLiveCache(account, serial, {
          ...(storage ? { storage } : {}),
          sync: {
            ...cur,
            state: jobSignal.aborted ? 'stopped' : 'failed',
            detail,
            mirroredBlocks: manifest.blocks.length,
            totalBlocks: manifest.totalBlocks,
            mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
            totalBytes: manifest.totalBlocks * BLOCK_SIZE,
            reclaimableBlocks: remainingReclaimable.length,
            reclaimableBytes: remainingReclaimable.length * BLOCK_SIZE,
            updatedAtMs: Date.now(),
          },
        })
      } finally {
        if (opened) {
          await opened.transport.close().catch(() => undefined)
          opened.lease.release()
        }
        if (this.pendantJobs.get(key)?.controller === controller) {
          this.pendantJobs.delete(key)
        }
      }
    })()

    job.promise = run.catch(() => undefined)
    return {
      acceptedBlocks: 0,
      reclaimedBlocks: 0,
      started: true,
      snapshot: await this.snapshot(),
    }
  }

  hasActiveWork(): boolean {
    return this.discovering || this.jobs.size > 0 || this.pendantJobs.size > 0 || this.portLease.hasAnyLease() || this.preparing.size > 0 || this.importing.size > 0
  }
  async dispose() {
    this.closed = true
    this.cancelActive()
    await Promise.allSettled([...this.jobs.values(), ...this.pendantJobs.values()].map(job => job.promise))
    await Promise.allSettled([...this.preparing.values(), ...this.importing.values()])
  }
  cancelActive() {
    this.mediaLifetime.abort(); this.mediaLifetime = new AbortController()
    for (const batch of this.batchControllers) batch.abort()
    this.batchControllers.clear()
    for (const job of this.jobs.values()) job.controller.abort()
    for (const job of this.pendantJobs.values()) job.controller.abort()
    this.media.clear()
  }
}
