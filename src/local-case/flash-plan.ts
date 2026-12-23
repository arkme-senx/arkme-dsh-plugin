import { createHash } from 'node:crypto'

export const ESP_PARTITION_TABLE_OFFSET = 0x8000
export const ESP_PARTITION_TABLE_SIZE = 0x1000
export const ESP_OTA_DATA_SECTOR_SIZE = 0x1000
export const ESP_OTA_DATA_SIZE = 0x2000

export const ESP_OTA_IMG_NEW = 0x00000000
export const ESP_OTA_IMG_PENDING_VERIFY = 0x00000001
export const ESP_OTA_IMG_VALID = 0x00000002
export const ESP_OTA_IMG_INVALID = 0x00000003
export const ESP_OTA_IMG_ABORTED = 0x00000004
export const ESP_OTA_IMG_UNDEFINED = 0xffffffff

const ESP_PARTITION_MAGIC = 0x50aa
const ESP_MD5_MAGIC = 0xebeb
const ESP_IMAGE_MAGIC = 0xe9
const ESP_CHIP_ID_ESP32S3 = 0x0009
const ESP_APP_DESC_MAGIC = 0xabcd5432
const ESP_APP_DESC_OFFSET = 32
const ESP_APP_DESC_SIZE = 256
const ESP_MAX_IMAGE_BYTES = 2 * 1024 * 1024

const MCUBOOT_MAGIC = 0x96f3b83d
const MCUBOOT_HEADER_SIZE = 512
const MCUBOOT_PROTECTED_TLV_MAGIC = 0x6908
const MCUBOOT_TLV_INFO_MAGIC = 0x6907
const MCUBOOT_TLV_SHA256_TAG = 0x10
const MCUBOOT_TLV_PROFILE_TAG = 0xc1
const MCUBOOT_MAX_APP_BYTES = 367_056

export interface EspPartitionEntry {
  type: number
  subtype: number
  offset: number
  size: number
  label: string
  flags: number
}

export interface EspPartitionTable {
  entries: EspPartitionEntry[]
  nvs: EspPartitionEntry
  otadata: EspPartitionEntry
  ota0: EspPartitionEntry
  ota1: EspPartitionEntry
  factory?: EspPartitionEntry | undefined
  maxEndOffset: number
}

export interface EspOtaSelectEntry {
  sectorIndex: 0 | 1
  otaSeq: number
  otaState: number
  crc: number
  valid: boolean
}

export interface EspInactiveSlotPlan {
  activeSlot: 'factory' | 'ota_0' | 'ota_1'
  targetSlot: 'ota_0' | 'ota_1'
  targetPartition: EspPartitionEntry
  activePartition: EspPartitionEntry
  nextSeq: number
  targetOtaDataSector: 0 | 1
  targetOtaDataOffset: number
}

export interface EspAppDescriptor {
  secureVersion: number
  version: string
  projectName: string
  appElfSha256: string
}

export interface McubootPendantDescriptor {
  version: string
  imageHash: string
  profile: string
}

/**
 * Exact ESP-IDF ROM `esp_rom_crc32_le(seed, data)` implementation.
 * Note: ESP-IDF `bootloader_common_ota_select_crc` calls `crc32_le(UINT32_MAX, &ota_seq, 4)`,
 * where `seed = 0xFFFFFFFF` starts with `crc = ~seed = 0x00000000` (different from standard zlib crc32 with seed 0).
 */
export function espRomCrc32Le(seed: number, data: Uint8Array): number {
  let crc = (~seed) >>> 0
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)) >>> 0
    }
  }
  return (~crc) >>> 0
}

export function espOtaSelectCrc(otaSeq: number): number {
  const buf = Buffer.alloc(4)
  buf.writeUInt32LE(otaSeq >>> 0, 0)
  return espRomCrc32Le(0xffffffff, buf)
}

function readCString(buf: Buffer): string {
  const zero = buf.indexOf(0)
  const slice = zero >= 0 ? buf.subarray(0, zero) : buf
  return slice.toString('utf8').trim()
}

export function parseEspPartitionTable(buf: Buffer): EspPartitionTable {
  if (buf.length < 64) {
    throw new Error('分区表数据长度不足')
  }
  const entries: EspPartitionEntry[] = []
  let md5Verified = false
  let entryEndOffset = 0

  for (let off = 0; off + 32 <= buf.length; off += 32) {
    const magic = buf.readUInt16LE(off)
    if (magic === 0xffff) {
      break
    }
    if (magic === ESP_MD5_MAGIC) {
      // ESP-IDF MD5 record: 0xEBEB + 14 x 0xFF + 16-byte MD5 over all preceding partition entries.
      const expectedMd5 = buf.subarray(off + 16, off + 32)
      const actualMd5 = createHash('md5').update(buf.subarray(0, entryEndOffset)).digest()
      if (!expectedMd5.equals(actualMd5)) {
        throw new Error('分区表 MD5 校验失败')
      }
      md5Verified = true
      break
    }
    if (magic !== ESP_PARTITION_MAGIC) {
      throw new Error(`分区表存在未知记录头 0x${magic.toString(16)}`)
    }
    const type = buf[off + 2]!
    const subtype = buf[off + 3]!
    const offset = buf.readUInt32LE(off + 4)
    const size = buf.readUInt32LE(off + 8)
    const label = readCString(buf.subarray(off + 12, off + 28))
    const flags = buf.readUInt32LE(off + 28)
    if (!label || size === 0 || offset < ESP_PARTITION_TABLE_OFFSET + ESP_PARTITION_TABLE_SIZE) {
      throw new Error(`分区表项非法: ${label || '<empty>'}`)
    }
    entries.push({ type, subtype, offset, size, label, flags })
    entryEndOffset = off + 32
  }

  if (!entries.length || !md5Verified) {
    throw new Error('分区表缺少有效 MD5 校验记录')
  }

  // Verify no duplicate labels and no overlapping address ranges.
  const seenLabels = new Set<string>()
  const sorted = [...entries].sort((a, b) => a.offset - b.offset)
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!
    if (seenLabels.has(cur.label)) {
      throw new Error(`分区表存在重复分区名: ${cur.label}`)
    }
    seenLabels.add(cur.label)
    if (i > 0) {
      const prev = sorted[i - 1]!
      if (prev.offset + prev.size > cur.offset) {
        throw new Error(`分区表地址重叠: ${prev.label} 与 ${cur.label}`)
      }
    }
  }

  const nvs = entries.find(e => e.type === 0x01 && e.subtype === 0x02)
  const otadata = entries.find(e => e.type === 0x01 && e.subtype === 0x00)
  const ota0 = entries.find(e => e.type === 0x00 && e.subtype === 0x10)
  const ota1 = entries.find(e => e.type === 0x00 && e.subtype === 0x11)
  const factory = entries.find(e => e.type === 0x00 && e.subtype === 0x00)

  if (!nvs || !otadata || !ota0 || !ota1) {
    throw new Error('分区表缺少必需的 nvs/otadata/ota_0/ota_1 分区')
  }
  if (otadata.size !== ESP_OTA_DATA_SIZE) {
    throw new Error(`otadata 分区长度异常: 0x${otadata.size.toString(16)}`)
  }
  for (const required of [nvs, otadata, ota0, ota1]) {
    if ((required.flags & 0x01) !== 0) {
      throw new Error(`分区 ${required.label} 已启用加密标记，拒绝非加密刷写`)
    }
  }

  const maxEndOffset = sorted.reduce((max, item) => Math.max(max, item.offset + item.size), 0)
  return { entries, nvs, otadata, ota0, ota1, factory, maxEndOffset }
}

export function requiredSpiFlashSizeBytes(maxEndOffset: number): number {
  // Minimum 8 MiB for JW_Station standard partition layout (ota_1 ends at 0x610000);
  // bump to next power of two (16 MiB / 32 MiB) if a partition exceeds 8 MiB.
  let size = 8 * 1024 * 1024
  while (size < maxEndOffset && size < 32 * 1024 * 1024) {
    size *= 2
  }
  if (size < maxEndOffset) {
    throw new Error(`分区结束地址超出支持的 Flash 容量上限: 0x${maxEndOffset.toString(16)}`)
  }
  return size
}

export function parseEspOtaData(buf: Buffer): [EspOtaSelectEntry, EspOtaSelectEntry] {
  if (buf.length !== ESP_OTA_DATA_SIZE) {
    throw new Error(`otadata 数据长度错误: ${buf.length}`)
  }
  const parseOne = (sectorIndex: 0 | 1): EspOtaSelectEntry => {
    const off = sectorIndex * ESP_OTA_DATA_SECTOR_SIZE
    const otaSeq = buf.readUInt32LE(off)
    const otaState = buf.readUInt32LE(off + 24)
    const crc = buf.readUInt32LE(off + 28)
    const valid =
      otaSeq !== 0xffffffff &&
      otaSeq !== 0 &&
      crc === espOtaSelectCrc(otaSeq) &&
      otaState !== ESP_OTA_IMG_INVALID &&
      otaState !== ESP_OTA_IMG_ABORTED
    return { sectorIndex, otaSeq, otaState, crc, valid }
  }
  return [parseOne(0), parseOne(1)]
}

export function selectInactiveOtaSlot(table: EspPartitionTable, otaDataBuf: Buffer): EspInactiveSlotPlan {
  const [s0, s1] = parseEspOtaData(otaDataBuf)
  const validEntries = [s0, s1].filter(entry => entry.valid)

  if (validEntries.length === 0) {
    // Erased / uninitialized otadata: ESP-IDF boots `factory` if present, else `ota_0`.
    if (table.factory) {
      return {
        activeSlot: 'factory',
        activePartition: table.factory,
        targetSlot: 'ota_0',
        targetPartition: table.ota0,
        nextSeq: 1,
        targetOtaDataSector: 0,
        targetOtaDataOffset: table.otadata.offset,
      }
    }
    return {
      activeSlot: 'ota_0',
      activePartition: table.ota0,
      targetSlot: 'ota_1',
      targetPartition: table.ota1,
      nextSeq: 2,
      targetOtaDataSector: 1,
      targetOtaDataOffset: table.otadata.offset + ESP_OTA_DATA_SECTOR_SIZE,
    }
  }

  const active = validEntries.length === 2
    ? (validEntries[0]!.otaSeq >= validEntries[1]!.otaSeq ? validEntries[0]! : validEntries[1]!)
    : validEntries[0]!

  // Rollback safety: NEVER overwrite the fallback slot while the current boot is still unconfirmed!
  if (active.otaState === ESP_OTA_IMG_NEW || active.otaState === ESP_OTA_IMG_PENDING_VERIFY) {
    throw new Error('当前固件尚在启动确认窗口内，请等待充电盒确认完成后再升级')
  }

  const activeIsOta0 = ((active.otaSeq - 1) % 2) === 0
  const activeSlot = activeIsOta0 ? 'ota_0' : 'ota_1'
  const targetSlot = activeIsOta0 ? 'ota_1' : 'ota_0'
  const activePartition = activeIsOta0 ? table.ota0 : table.ota1
  const targetPartition = activeIsOta0 ? table.ota1 : table.ota0
  const nextSeq = (active.otaSeq + 1) >>> 0
  if (nextSeq === 0 || nextSeq === 0xffffffff) {
    throw new Error('otadata 序列号溢出，无法安全轮换')
  }
  const targetOtaDataSector: 0 | 1 = active.sectorIndex === 0 ? 1 : 0
  return {
    activeSlot,
    activePartition,
    targetSlot,
    targetPartition,
    nextSeq,
    targetOtaDataSector,
    targetOtaDataOffset: table.otadata.offset + targetOtaDataSector * ESP_OTA_DATA_SECTOR_SIZE,
  }
}

export function buildEspOtaDataSector(otaSeq: number, otaState: number = ESP_OTA_IMG_NEW): Buffer {
  if (!Number.isInteger(otaSeq) || otaSeq <= 0 || otaSeq >= 0xffffffff) {
    throw new Error(`非法的 otadata 序列号: ${otaSeq}`)
  }
  const sector = Buffer.alloc(ESP_OTA_DATA_SECTOR_SIZE, 0xff)
  sector.writeUInt32LE(otaSeq >>> 0, 0)
  // seq_label[20] remains 0xFF (matches ESP-IDF esp_ota_set_boot_partition)
  sector.writeUInt32LE(otaState >>> 0, 24)
  sector.writeUInt32LE(espOtaSelectCrc(otaSeq), 28)
  return sector
}

export function parseEspAppDesc(descBuf: Buffer): EspAppDescriptor {
  if (descBuf.length < ESP_APP_DESC_SIZE) {
    throw new Error('esp_app_desc 数据长度不足')
  }
  const magic = descBuf.readUInt32LE(0)
  if (magic !== ESP_APP_DESC_MAGIC) {
    throw new Error(`esp_app_desc 魔数不匹配: 0x${magic.toString(16)}`)
  }
  const secureVersion = descBuf.readUInt32LE(4)
  const version = readCString(descBuf.subarray(16, 48))
  const projectName = readCString(descBuf.subarray(48, 80))
  const elfSha = descBuf.subarray(144, 176)
  if (!projectName || elfSha.every(b => b === 0)) {
    throw new Error('esp_app_desc 缺少项目标识或 ELF SHA-256')
  }
  return {
    secureVersion,
    version,
    projectName,
    appElfSha256: elfSha.toString('hex'),
  }
}

export function parseEsp32S3AppImage(data: Buffer): EspAppDescriptor {
  if (data.length < ESP_APP_DESC_OFFSET + ESP_APP_DESC_SIZE + 33 || data.length > ESP_MAX_IMAGE_BYTES) {
    throw new Error(`充电盒固件体积超出范围 (${data.length} B)`)
  }
  if (data[0] !== ESP_IMAGE_MAGIC) {
    throw new Error('充电盒固件镜像头魔数非法')
  }
  const segCount = data[1]!
  if (segCount <= 0 || segCount > 16) {
    throw new Error(`充电盒固件段数非法: ${segCount}`)
  }
  const chipId = data.readUInt16LE(12)
  if (chipId !== ESP_CHIP_ID_ESP32S3) {
    throw new Error(`固件目标芯片不匹配: 0x${chipId.toString(16)}`)
  }
  if (data[23] !== 1) {
    throw new Error('充电盒固件缺少尾部 SHA-256 校验')
  }

  let off = 24
  let xorChk = 0xef
  for (let i = 0; i < segCount; i++) {
    if (off + 8 > data.length) {
      throw new Error(`固件段头截断: #${i}`)
    }
    const segLen = data.readUInt32LE(off + 4)
    off += 8
    if (segLen > data.length - off) {
      throw new Error(`固件段数据截断: #${i}`)
    }
    if (i === 0 && segLen < ESP_APP_DESC_SIZE) {
      throw new Error('首个固件段不足以容纳 esp_app_desc')
    }
    for (let j = 0; j < segLen; j++) {
      xorChk ^= data[off + j]!
    }
    off += segLen
  }

  const chkOff = off + ((15 - (off % 16)) % 16)
  const end = chkOff + 1 + 32
  if (end !== data.length) {
    throw new Error('充电盒固件长度与段结构不匹配')
  }
  if (data[chkOff] !== xorChk) {
    throw new Error('充电盒固件 XOR 校验失败')
  }
  const tailSha = createHash('sha256').update(data.subarray(0, chkOff + 1)).digest()
  if (!tailSha.equals(data.subarray(chkOff + 1, end))) {
    throw new Error('充电盒固件尾部 SHA-256 校验失败')
  }

  return parseEspAppDesc(data.subarray(ESP_APP_DESC_OFFSET, ESP_APP_DESC_OFFSET + ESP_APP_DESC_SIZE))
}

export function verifyMcubootPendantImage(data: Buffer): McubootPendantDescriptor {
  if (data.length <= MCUBOOT_HEADER_SIZE || data.length > MCUBOOT_MAX_APP_BYTES) {
    throw new Error(`吊坠固件体积超出范围 (${data.length} B)`)
  }
  if (
    data.readUInt32LE(0) !== MCUBOOT_MAGIC ||
    data.readUInt32LE(4) !== 0 ||
    data.readUInt16LE(8) !== MCUBOOT_HEADER_SIZE ||
    data.readUInt32LE(16) !== 0
  ) {
    throw new Error('吊坠 MCUboot 镜像头格式非法')
  }
  const protectedTlvSize = data.readUInt16LE(10)
  const payloadSize = data.readUInt32LE(12)
  if (payloadSize <= 0 || payloadSize > data.length - MCUBOOT_HEADER_SIZE || protectedTlvSize > data.length - MCUBOOT_HEADER_SIZE - payloadSize) {
    throw new Error('吊坠固件净荷长度非法')
  }
  const major = data[20]!
  const minor = data[21]!
  const rev = data.readUInt16LE(22)
  const version = `${major}.${minor}.${rev}`

  const tlvStart = MCUBOOT_HEADER_SIZE + payloadSize
  let off = tlvStart
  let profile = ''

  if (protectedTlvSize > 0) {
    if (off + 4 > data.length || data.readUInt16LE(off) !== MCUBOOT_PROTECTED_TLV_MAGIC) {
      throw new Error('吊坠固件受保护 TLV 魔数非法')
    }
    const pTotal = data.readUInt16LE(off + 2)
    if (pTotal !== protectedTlvSize || off + pTotal > data.length) {
      throw new Error('吊坠固件受保护 TLV 长度异常')
    }
    let pos = off + 4
    const pEnd = off + pTotal
    while (pos + 4 <= pEnd) {
      const tag = data.readUInt16LE(pos)
      const len = data.readUInt16LE(pos + 2)
      pos += 4
      if (pos + len > pEnd) throw new Error('吊坠受保护 TLV 项截断')
      if (tag === MCUBOOT_TLV_PROFILE_TAG) {
        profile = data.subarray(pos, pos + len).toString('utf8').replace(/\0+$/, '').trim()
      }
      pos += len
    }
    off = pEnd
  }

  if (off + 4 > data.length || data.readUInt16LE(off) !== MCUBOOT_TLV_INFO_MAGIC) {
    throw new Error('吊坠固件缺少未保护 TLV 校验区')
  }
  const uTotal = data.readUInt16LE(off + 2)
  if (off + uTotal > data.length) {
    throw new Error('吊坠固件 TLV 区截断')
  }
  const expectedDigest = createHash('sha256').update(data.subarray(0, tlvStart + protectedTlvSize)).digest()
  let imageHash = ''
  let pos = off + 4
  const uEnd = off + uTotal
  while (pos + 4 <= uEnd) {
    const tag = data.readUInt16LE(pos)
    const len = data.readUInt16LE(pos + 2)
    pos += 4
    if (pos + len > uEnd) throw new Error('吊坠 TLV 项截断')
    if (tag === MCUBOOT_TLV_SHA256_TAG && len === 32) {
      const stored = data.subarray(pos, pos + 32)
      if (!stored.equals(expectedDigest)) {
        throw new Error('吊坠固件 MCUboot SHA-256 摘要不匹配')
      }
      imageHash = stored.toString('hex')
    }
    pos += len
  }
  if (!imageHash) {
    throw new Error('吊坠固件缺少 MCUboot SHA-256 摘要')
  }
  if (!profile) {
    throw new Error('吊坠固件缺少受保护硬件族标签')
  }
  return { version, imageHash, profile }
}
