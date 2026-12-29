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
import type { LocalRecorderAudio, LocalRecorderBatchImportItem, LocalRecorderBatchImportResult, LocalRecorderDevice, LocalRecorderSnapshot } from './contract.js'
import { RecorderCatalog } from './catalog.js'
import { RecorderProtocol } from './protocol.js'
import { recorderSerialProvider, isRecorderRecoveryPort, normalizeRecorderPort, recorderPortGroups, recorderPortGroupKey, RecorderPortUnavailableError, type RecorderPort, type RecorderSerialProvider } from './serial.js'
import { atomicWrite, decodeRecorderAudio, digest, readRecorderBlock, recorderBlockPages, syncRecorderVolume, type RecorderManifest } from './volume.js'

interface Account { scope: string; userId: number }
interface StoredDevice { version: 1; device: LocalRecorderDevice; manifest?: RecorderManifest; archives?: RecorderManifest[] }
interface Media extends LocalRecorderAudio { path: string; scope: string; hash: string }
interface Job { scope: string; controller: AbortController; promise: Promise<void> }
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const fail = (message: string, status = 409) => new ArkmePluginError('local-recorder-unavailable', message, true, status)

export class LocalRecorderOwner {
  private readonly ports = new Map<string, RecorderPort>()
  private readonly jobs = new Map<string, Job>()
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
    portLease: LocalUsbPortLease = new LocalUsbPortLease()) {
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
    return { userId, scope }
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
    if (this.supported) {
      try {
        const listed = await this.serial.list()
        const ports = listed.map(port => normalizeRecorderPort(port))
        recorderPortsPresent = recorderPortGroups(listed).length > 0
        recoveryPortsPresent = listed.some(isRecorderRecoveryPort)
        for (const [id, port] of this.ports) if (!ports.some(current => current.path === port.path && (!port.serialNumber || current.serialNumber === port.serialNumber))) this.ports.delete(id)
      } catch { supported = false; reason = '串口组件暂不可用，请更新桌面运行环境或检查驱动后重试。已缓存录音仍可播放。' }
    }
    let names: string[] = []
    try { names = await readdir(join(this.directory, account.scope)) } catch { /* First use. */ }
    for (const id of names.filter(validId)) {
      try {
        const row = await this.load(account, id)
        const job = row.device.job?.state === 'syncing' && !this.jobs.has(`${account.scope}:${id}`)
          ? { ...row.device.job, state: 'stopped' as const, detail: '上次同步已停止，可继续读取' } : row.device.job
        devices.push({ ...row.device, recordings: row.device.recordings.slice(0, 100), recordingCount: row.device.recordings.length, connected: this.ports.has(id), job })
      } catch { /* A damaged local index must not expose another account's state. */ }
    }
    await this.guard(account)
    return { supported, ...(reason ? { reason } : {}), devices, recorderPortsPresent, recoveryPortsPresent }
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
  hasActiveWork(): boolean {
    return this.discovering || this.jobs.size > 0 || this.portLease.hasAnyLease() || this.preparing.size > 0 || this.importing.size > 0
  }
  async dispose() {
    this.closed = true
    this.cancelActive()
    await Promise.allSettled([...this.jobs.values()].map(job => job.promise))
    await Promise.allSettled([...this.preparing.values(), ...this.importing.values()])
  }
  cancelActive() {
    this.mediaLifetime.abort(); this.mediaLifetime = new AbortController()
    for (const batch of this.batchControllers) batch.abort()
    this.batchControllers.clear()
    for (const job of this.jobs.values()) job.controller.abort()
    this.media.clear()
  }
}
