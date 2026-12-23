import { createHash } from 'node:crypto'
import { ESP_PARTITION_TABLE_SIZE } from '../src/local-case/flash-plan.js'

export const JW_STATION_PARTITIONS = [
  { type: 0x01, subtype: 0x02, offset: 0x9000, size: 0x4000, label: 'nvs' },
  { type: 0x01, subtype: 0x00, offset: 0xd000, size: 0x2000, label: 'otadata' },
  { type: 0x01, subtype: 0x01, offset: 0xf000, size: 0x1000, label: 'phy_init' },
  { type: 0x00, subtype: 0x00, offset: 0x10000, size: 0x200000, label: 'factory' },
  { type: 0x00, subtype: 0x10, offset: 0x210000, size: 0x200000, label: 'ota_0' },
  { type: 0x00, subtype: 0x11, offset: 0x410000, size: 0x200000, label: 'ota_1' },
]

export function buildTestPartitionTable(
  entries: Array<{ type: number; subtype: number; offset: number; size: number; label: string; flags?: number }>,
  options: { corruptMd5?: boolean } = {},
): Buffer {
  const buf = Buffer.alloc(ESP_PARTITION_TABLE_SIZE, 0xff)
  let pos = 0
  for (const e of entries) {
    buf.writeUInt16LE(0x50aa, pos)
    buf[pos + 2] = e.type
    buf[pos + 3] = e.subtype
    buf.writeUInt32LE(e.offset, pos + 4)
    buf.writeUInt32LE(e.size, pos + 8)
    buf.fill(0, pos + 12, pos + 28)
    buf.write(e.label, pos + 12, 16, 'utf8')
    buf.writeUInt32LE(e.flags ?? 0, pos + 28)
    pos += 32
  }
  const md5 = createHash('md5').update(buf.subarray(0, pos)).digest()
  if (options.corruptMd5) md5[0] ^= 0xff
  buf.writeUInt16LE(0xebeb, pos)
  buf.fill(0xff, pos + 2, pos + 16)
  md5.copy(buf, pos + 16)
  return buf
}

export function buildTestEsp32S3Image(options: {
  projectName?: string
  version?: string
  elfSha256Hex?: string
  chipId?: number
  corruptXor?: boolean
  corruptSha?: boolean
  corruptAppDescMagic?: boolean
} = {}): Buffer {
  const projectName = options.projectName ?? 'JW_Station'
  const version = options.version ?? '1.4.2'
  const elfSha = Buffer.from(options.elfSha256Hex ?? 'a'.repeat(64), 'hex')

  const desc = Buffer.alloc(256, 0)
  desc.writeUInt32LE(options.corruptAppDescMagic ? 0xdeadbeef : 0xabcd5432, 0)
  desc.write(version, 16, 32, 'utf8')
  desc.write(projectName, 48, 32, 'utf8')
  desc.write('12:00:00', 80, 16, 'utf8')
  desc.write('Dec 23 2026', 96, 16, 'utf8')
  desc.write('v6.0.3', 112, 32, 'utf8')
  elfSha.copy(desc, 144)

  const segData = Buffer.concat([desc, Buffer.alloc(128, 0x42)])
  const header = Buffer.alloc(24, 0)
  header[0] = 0xe9
  header[1] = 1
  header[2] = 2
  header[3] = 0x20
  header.writeUInt32LE(0x40374000, 4)
  header.writeUInt16LE(options.chipId ?? 9, 12)
  header[23] = 1

  const segHdr = Buffer.alloc(8)
  segHdr.writeUInt32LE(0x3c020020, 0)
  segHdr.writeUInt32LE(segData.length, 4)

  const body = Buffer.concat([header, segHdr, segData])
  const paddedLen = Math.ceil((body.length + 1) / 16) * 16
  const withPad = Buffer.alloc(paddedLen, 0)
  body.copy(withPad, 0)

  let xor = 0xef
  for (let i = 0; i < segData.length; i++) xor ^= segData[i]!
  if (options.corruptXor) xor ^= 0x01
  withPad[paddedLen - 1] = xor

  const tailSha = createHash('sha256').update(withPad).digest()
  if (options.corruptSha) tailSha[0] ^= 0xff
  return Buffer.concat([withPad, tailSha])
}

export function buildTestMcubootImage(options: {
  profile?: string
  version?: [number, number, number]
  corruptHash?: boolean
  omitProfile?: boolean
} = {}): { binary: Buffer; imageHash: string } {
  const [maj, min, rev] = options.version ?? [2, 3, 1]
  const hdrSize = 0x200
  const payload = Buffer.from('pendant-firmware-payload-bytes-0123456789abcdef')
  const header = Buffer.alloc(hdrSize, 0)
  header.writeUInt32LE(0x96f3b83d, 0)
  header.writeUInt16LE(hdrSize, 8)
  header.writeUInt32LE(payload.length, 12)
  header[20] = maj
  header[21] = min
  header.writeUInt16LE(rev, 22)

  const protEntries: Buffer[] = []
  if (!options.omitProfile) {
    const profBuf = Buffer.from(options.profile ?? 'JW_REC_V4', 'utf8')
    const entry = Buffer.alloc(4 + profBuf.length)
    entry.writeUInt16LE(0x00c1, 0)
    entry.writeUInt16LE(profBuf.length, 2)
    profBuf.copy(entry, 4)
    protEntries.push(entry)
  }
  const protBody = Buffer.concat(protEntries)
  const protHdr = Buffer.alloc(4)
  protHdr.writeUInt16LE(0x6908, 0)
  protHdr.writeUInt16LE(4 + protBody.length, 2)
  const protArea = Buffer.concat([protHdr, protBody])
  header.writeUInt16LE(protArea.length, 10)

  const digest = createHash('sha256').update(header).update(payload).update(protArea).digest()
  const digestHex = digest.toString('hex')
  if (options.corruptHash) digest[0] ^= 0x55
  const shaTlv = Buffer.alloc(4 + 32)
  shaTlv.writeUInt16LE(0x0010, 0)
  shaTlv.writeUInt16LE(32, 2)
  digest.copy(shaTlv, 4)
  const unprotHdr = Buffer.alloc(4)
  unprotHdr.writeUInt16LE(0x6907, 0)
  unprotHdr.writeUInt16LE(4 + shaTlv.length, 2)

  return {
    binary: Buffer.concat([header, payload, protArea, unprotHdr, shaTlv]),
    imageHash: digestHex,
  }
}
