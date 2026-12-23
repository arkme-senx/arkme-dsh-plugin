import { describe, expect, it } from 'vitest'
import {
  ESP_OTA_DATA_SECTOR_SIZE,
  ESP_OTA_DATA_SIZE,
  ESP_OTA_IMG_ABORTED,
  ESP_OTA_IMG_INVALID,
  ESP_OTA_IMG_NEW,
  ESP_OTA_IMG_PENDING_VERIFY,
  ESP_OTA_IMG_VALID,
  buildEspOtaDataSector,
  espOtaSelectCrc,
  espRomCrc32Le,
  parseEsp32S3AppImage,
  parseEspAppDesc,
  parseEspOtaData,
  parseEspPartitionTable,
  requiredSpiFlashSizeBytes,
  selectInactiveOtaSlot,
  verifyMcubootPendantImage,
} from '../src/local-case/flash-plan.js'
import {
  JW_STATION_PARTITIONS,
  buildTestEsp32S3Image,
  buildTestMcubootImage,
  buildTestPartitionTable,
} from './local-case-fixture.js'

describe('local-case flash-plan binary parsers & safety checks', () => {
  it('matches ESP-IDF ROM esp_rom_crc32_le(UINT32_MAX, &ota_seq, 4) bit-for-bit', () => {
    expect(espOtaSelectCrc(1)).toBe(0x4743989a)
    expect(espOtaSelectCrc(2)).toBe(0x55f63774)
    expect(espOtaSelectCrc(3)).toBe(0xed4a5011)
    expect(espOtaSelectCrc(42)).toBe(0x3070b0a5)
    expect(espRomCrc32Le(0, Buffer.from('123456789'))).toBe(0xcbf43926)
  })

  it('parses valid 8 MiB JW_Station partition table and rejects corruption, overlap, or encryption flags', () => {
    const tableBuf = buildTestPartitionTable(JW_STATION_PARTITIONS)
    const table = parseEspPartitionTable(tableBuf)
    expect(table.nvs.offset).toBe(0x9000)
    expect(table.nvs.size).toBe(0x4000)
    expect(table.otadata.offset).toBe(0xd000)
    expect(table.factory?.offset).toBe(0x10000)
    expect(table.ota0.label).toBe('ota_0')
    expect(table.ota1.label).toBe('ota_1')
    expect(table.maxEndOffset).toBe(0x610000)
    expect(requiredSpiFlashSizeBytes(table.maxEndOffset)).toBe(8 * 1024 * 1024)

    expect(() => parseEspPartitionTable(buildTestPartitionTable(JW_STATION_PARTITIONS, { corruptMd5: true }))).toThrow(/MD5/)

    const overlapping = [
      ...JW_STATION_PARTITIONS.slice(0, 5),
      { type: 0x00, subtype: 0x11, offset: 0x300000, size: 0x200000, label: 'ota_1' },
    ]
    expect(() => parseEspPartitionTable(buildTestPartitionTable(overlapping))).toThrow(/重叠/)

    const encryptedNvs = JW_STATION_PARTITIONS.map((e, i) => (i === 0 ? { ...e, flags: 1 } : e))
    expect(() => parseEspPartitionTable(buildTestPartitionTable(encryptedNvs))).toThrow(/加密/)
  })

  it('selects inactive OTA slot safely and refuses unconfirmed NEW/PENDING_VERIFY active slots', () => {
    const table = parseEspPartitionTable(buildTestPartitionTable(JW_STATION_PARTITIONS))

    // 1. Blank otadata (running factory) -> writes ota_0 with seq=1 into otadata sector 0
    const blankOta = Buffer.alloc(ESP_OTA_DATA_SIZE, 0xff)
    const planFromFactory = selectInactiveOtaSlot(table, blankOta)
    expect(planFromFactory.activePartition.label).toBe('factory')
    expect(planFromFactory.targetPartition.label).toBe('ota_0')
    expect(planFromFactory.nextSeq).toBe(1)
    expect(planFromFactory.targetOtaDataSector).toBe(0)

    // 2. ota_0 VALID (seq=1) -> writes ota_1 with seq=2 into otadata sector 1
    const ota0Valid = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_VALID),
      Buffer.alloc(ESP_OTA_DATA_SECTOR_SIZE, 0xff),
    ])
    const [e0, e1] = parseEspOtaData(ota0Valid)
    expect(e0.valid).toBe(true)
    expect(e0.otaSeq).toBe(1)
    expect(e1.valid).toBe(false)
    const planFromOta0 = selectInactiveOtaSlot(table, ota0Valid)
    expect(planFromOta0.activePartition.label).toBe('ota_0')
    expect(planFromOta0.targetPartition.label).toBe('ota_1')
    expect(planFromOta0.nextSeq).toBe(2)
    expect(planFromOta0.targetOtaDataSector).toBe(1)

    // 3. ota_1 VALID (seq=2), ota_0 VALID (seq=1) -> writes ota_0 with seq=3 into otadata sector 0
    const ota1Valid = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_VALID),
      buildEspOtaDataSector(2, ESP_OTA_IMG_VALID),
    ])
    const planFromOta1 = selectInactiveOtaSlot(table, ota1Valid)
    expect(planFromOta1.activePartition.label).toBe('ota_1')
    expect(planFromOta1.targetPartition.label).toBe('ota_0')
    expect(planFromOta1.nextSeq).toBe(3)
    expect(planFromOta1.targetOtaDataSector).toBe(0)

    // 4. ota_1 ABORTED (seq=2), ota_0 VALID (seq=1) -> active is ota_0, writes ota_1 with seq=2 (even seq -> ota_1 parity!)
    const ota1Aborted = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_VALID),
      buildEspOtaDataSector(2, ESP_OTA_IMG_ABORTED),
    ])
    const planAfterRollback = selectInactiveOtaSlot(table, ota1Aborted)
    expect(planAfterRollback.activePartition.label).toBe('ota_0')
    expect(planAfterRollback.targetPartition.label).toBe('ota_1')
    expect(planAfterRollback.nextSeq).toBe(2)
    expect(planAfterRollback.targetOtaDataSector).toBe(1)

    // 5. Active PENDING_VERIFY or NEW must be refused fail-closed
    const pendingBuf = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_PENDING_VERIFY),
      Buffer.alloc(ESP_OTA_DATA_SECTOR_SIZE, 0xff),
    ])
    expect(() => selectInactiveOtaSlot(table, pendingBuf)).toThrow(/启动确认窗口内/)

    const newBuf = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_NEW),
      Buffer.alloc(ESP_OTA_DATA_SECTOR_SIZE, 0xff),
    ])
    expect(() => selectInactiveOtaSlot(table, newBuf)).toThrow(/启动确认窗口内/)

    // 6. Both slots INVALID -> falls back safely to factory active -> targets ota_0
    const bothInvalid = Buffer.concat([
      buildEspOtaDataSector(1, ESP_OTA_IMG_INVALID),
      buildEspOtaDataSector(2, ESP_OTA_IMG_INVALID),
    ])
    expect(selectInactiveOtaSlot(table, bothInvalid).activePartition.label).toBe('factory')
  })

  it('validates ESP32-S3 app images and rejects wrong chip, XOR corruption, or SHA-256 tamper', () => {
    const good = buildTestEsp32S3Image({ projectName: 'JW_Station', version: '1.4.2', elfSha256Hex: '12'.repeat(32) })
    const desc = parseEsp32S3AppImage(good)
    expect(desc.projectName).toBe('JW_Station')
    expect(desc.version).toBe('1.4.2')
    expect(desc.appElfSha256).toBe('12'.repeat(32))

    expect(parseEspAppDesc(good.subarray(32, 32 + 256)).projectName).toBe('JW_Station')

    expect(() => parseEsp32S3AppImage(buildTestEsp32S3Image({ chipId: 0 }))).toThrow(/目标芯片不匹配/)
    expect(() => parseEsp32S3AppImage(buildTestEsp32S3Image({ corruptXor: true }))).toThrow(/XOR/)
    expect(() => parseEsp32S3AppImage(buildTestEsp32S3Image({ corruptSha: true }))).toThrow(/SHA-256/)
    expect(() => parseEsp32S3AppImage(buildTestEsp32S3Image({ corruptAppDescMagic: true }))).toThrow(/esp_app_desc/)
  })

  it('verifies MCUboot pendant images including 0xC1 protected hardware profile and 0x10 SHA-256 TLV', () => {
    const good = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const parsed = verifyMcubootPendantImage(good.binary)
    expect(parsed.profile).toBe('JW_REC_V4')
    expect(parsed.version).toBe('2.3.1')
    expect(parsed.imageHash).toBe(good.imageHash)

    expect(() => verifyMcubootPendantImage(buildTestMcubootImage({ corruptHash: true }).binary)).toThrow(/SHA-256/)
    expect(() => verifyMcubootPendantImage(buildTestMcubootImage({ omitProfile: true }).binary)).toThrow(/硬件族标签/)
  })
})
