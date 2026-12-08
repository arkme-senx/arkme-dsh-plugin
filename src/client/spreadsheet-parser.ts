// PARITY_SPEC: docs/feature-parity/spreadsheet-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
export type SpreadsheetFileFormat = 'xlsx' | 'csv' | 'legacy-xls'

export type SpreadsheetAlign = 'left' | 'center' | 'right'

export interface SpreadsheetCell {
  readonly text: string
  readonly rawNumber?: number
  readonly formula?: string
  readonly align?: SpreadsheetAlign
  readonly kind: 'empty' | 'string' | 'number' | 'date' | 'boolean' | 'error'
}

export interface SpreadsheetMerge {
  readonly startRow: number
  readonly startCol: number
  readonly endRow: number
  readonly endCol: number
}

export interface SpreadsheetSheet {
  readonly name: string
  readonly hidden?: boolean
  readonly rows: readonly (readonly (SpreadsheetCell | undefined)[])[]
  readonly rowCount: number
  readonly colCount: number
  readonly totalRows: number
  readonly totalCols: number
  readonly truncatedRows: boolean
  readonly truncatedCols: boolean
  readonly merges: readonly SpreadsheetMerge[]
  readonly colWidths: readonly number[]
  readonly frozenRows: number
  readonly frozenCols: number
}

export interface ParsedSpreadsheet {
  readonly format: 'xlsx' | 'csv'
  readonly sheets: readonly SpreadsheetSheet[]
}

export type SpreadsheetParseErrorCode =
  | 'encrypted'
  | 'legacy-xls'
  | 'too-large'
  | 'invalid-archive'
  | 'empty-workbook'
  | 'unsupported-compression'
  | 'parse-failed'

export class SpreadsheetParseError extends Error {
  readonly code: SpreadsheetParseErrorCode

  constructor(code: SpreadsheetParseErrorCode, message: string) {
    super(message)
    this.name = 'SpreadsheetParseError'
    this.code = code
  }
}

export const SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024
export const SPREADSHEET_MAX_INPUT_BYTES = 30 * 1024 * 1024
export const SPREADSHEET_MAX_PREVIEW_ROWS = 5_000
export const SPREADSHEET_MAX_PREVIEW_COLS = 200
export const SPREADSHEET_MAX_DISPLAY_CHARS_PER_SHEET = 2_000_000

const MAX_VALID_EXCEL_ROW = 1_048_576
const MAX_VALID_EXCEL_COL = 16_384
const MAX_ZIP_ENTRIES = 512
const MAX_MERGE_COUNT = 10_000
const MAX_ENTRY_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const
const ZIP_LOCAL_MAGIC = 0x04034b50
const ZIP_CENTRAL_MAGIC = 0x02014b50
const ZIP_EOCD_MAGIC = 0x06054b50
const ZIP64_EOCD_LOCATOR_MAGIC = 0x07064b50
const ZIP64_EOCD_MAGIC = 0x06064b50

export function classifySpreadsheetFile(fileName: string, mimeType = ''): SpreadsheetFileFormat | undefined {
  const trimmedName = fileName.trim().toLowerCase()
  const extMatch = /\.([a-z0-9]+)$/u.exec(trimmedName)
  const ext = extMatch?.[1]
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'xls') return 'legacy-xls'

  const mime = mimeType.trim().toLowerCase()
  if (ext === undefined) {
    if (mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel.sheet.macroenabled.12') return 'xlsx'
    if (mime === 'text/csv' || mime === 'text/tab-separated-values' || mime === 'application/csv') return 'csv'
    if (mime === 'application/vnd.ms-excel') return 'legacy-xls'
  }
  return undefined
}

export function canInlineSpreadsheetFile(fileName: string, mimeType = '', size = 0): boolean {
  const kind = classifySpreadsheetFile(fileName, mimeType)
  if (kind !== 'xlsx' && kind !== 'csv') return false
  return size <= SPREADSHEET_MAX_INPUT_BYTES
}

export function columnIndexToLabel(index: number): string {
  let n = index + 1
  let label = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    label = String.fromCharCode(65 + rem) + label
    n = Math.floor((n - 1) / 26)
  }
  return label
}

export function cellAddressLabel(rowIndex: number, colIndex: number): string {
  return `${columnIndexToLabel(colIndex)}${rowIndex + 1}`
}

function parseColumnRef(letters: string): number {
  let col = 0
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i)
    const upper = code >= 97 && code <= 122 ? code - 32 : code
    if (upper < 65 || upper > 90) return -1
    col = col * 26 + (upper - 64)
  }
  return col - 1
}

function parseCellRef(ref: string): { row: number; col: number } | undefined {
  const match = /^([A-Za-z]{1,4})(\d{1,7})$/u.exec(ref.trim())
  if (!match) return undefined
  const col = parseColumnRef(match[1]!)
  const row = Number.parseInt(match[2]!, 10) - 1
  if (col < 0 || col >= MAX_VALID_EXCEL_COL || !Number.isFinite(row) || row < 0 || row >= MAX_VALID_EXCEL_ROW) return undefined
  return { row, col }
}

function parseRangeRef(ref: string): SpreadsheetMerge | undefined {
  const parts = ref.split(':')
  const start = parseCellRef(parts[0] ?? '')
  if (!start) return undefined
  const end = parts.length > 1 ? parseCellRef(parts[1] ?? '') : start
  if (!end) return undefined
  return {
    startRow: Math.min(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endRow: Math.max(start.row, end.row),
    endCol: Math.max(start.col, end.col),
  }
}

function startsWithMagic(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.length < magic.length) return false
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false
  }
  return true
}

function normalizeZipPath(raw: string): string | undefined {
  const replaced = raw.replace(/\\/gu, '/').replace(/^\/+/u, '')
  const segments: string[] = []
  for (const part of replaced.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return undefined
    segments.push(part)
  }
  return segments.join('/')
}

interface ZipCentralEntry {
  readonly path: string
  readonly method: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localHeaderOffset: number
}

function readU64AsSafeNumber(view: DataView, offset: number): number | undefined {
  const lo = view.getUint32(offset, true)
  const hi = view.getUint32(offset + 4, true)
  if (hi > 0x1fffff) return undefined
  return hi * 0x100000000 + lo
}

function parseZipCentralDirectory(bytes: Uint8Array): Map<string, ZipCentralEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minEocdOffset = Math.max(0, bytes.length - 22 - 65_535)
  let eocdOffset = -1
  for (let pos = bytes.length - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === ZIP_EOCD_MAGIC) {
      const commentLength = view.getUint16(pos + 20, true)
      if (pos + 22 + commentLength === bytes.length) {
        eocdOffset = pos
        break
      }
    }
  }
  if (eocdOffset < 0) {
    throw new SpreadsheetParseError('invalid-archive', '文件不是有效的 .xlsx 表格压缩包，可能已损坏')
  }

  let entryCount = view.getUint16(eocdOffset + 10, true)
  let cdSize = view.getUint32(eocdOffset + 12, true)
  let cdOffset = view.getUint32(eocdOffset + 16, true)

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorOffset = eocdOffset - 20
    if (locatorOffset >= 0 && view.getUint32(locatorOffset, true) === ZIP64_EOCD_LOCATOR_MAGIC) {
      const zip64Offset = readU64AsSafeNumber(view, locatorOffset + 8)
      if (zip64Offset !== undefined && zip64Offset + 56 <= bytes.length && view.getUint32(zip64Offset, true) === ZIP64_EOCD_MAGIC) {
        entryCount = readU64AsSafeNumber(view, zip64Offset + 32) ?? entryCount
        cdSize = readU64AsSafeNumber(view, zip64Offset + 40) ?? cdSize
        cdOffset = readU64AsSafeNumber(view, zip64Offset + 48) ?? cdOffset
      }
    }
  }

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new SpreadsheetParseError('too-large', '表格内部结构过于复杂，请使用本机应用打开')
  }
  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > bytes.length) {
    throw new SpreadsheetParseError('invalid-archive', '表格文件目录结构损坏，请使用本机应用打开')
  }

  const utf8Decoder = new TextDecoder('utf-8')
  const entries = new Map<string, ZipCentralEntry>()
  let cursor = cdOffset
  const end = cdOffset + cdSize
  for (let i = 0; i < entryCount && cursor + 46 <= end; i++) {
    if (view.getUint32(cursor, true) !== ZIP_CENTRAL_MAGIC) {
      throw new SpreadsheetParseError('invalid-archive', '表格压缩包目录项无效')
    }
    const flags = view.getUint16(cursor + 8, true)
    if ((flags & 0x01) !== 0) {
      throw new SpreadsheetParseError('encrypted', '该表格已加密或受密码保护，暂不支持内嵌预览，请使用本机应用打开')
    }
    const method = view.getUint16(cursor + 10, true)
    let compressedSize = view.getUint32(cursor + 20, true)
    let uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    let localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameStart = cursor + 46
    const extraStart = nameStart + nameLen
    const nextCursor = extraStart + extraLen + commentLen
    if (nextCursor > bytes.length) {
      throw new SpreadsheetParseError('invalid-archive', '表格压缩包目录项越界')
    }

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let extraPos = extraStart
      const extraEnd = extraStart + extraLen
      while (extraPos + 4 <= extraEnd) {
        const headerId = view.getUint16(extraPos, true)
        const dataSize = view.getUint16(extraPos + 2, true)
        const dataStart = extraPos + 4
        if (dataStart + dataSize > extraEnd) break
        if (headerId === 0x0001) {
          let fieldPos = dataStart
          if (uncompressedSize === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            uncompressedSize = readU64AsSafeNumber(view, fieldPos) ?? uncompressedSize
            fieldPos += 8
          }
          if (compressedSize === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            compressedSize = readU64AsSafeNumber(view, fieldPos) ?? compressedSize
            fieldPos += 8
          }
          if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            localHeaderOffset = readU64AsSafeNumber(view, fieldPos) ?? localHeaderOffset
          }
          break
        }
        extraPos = dataStart + dataSize
      }
    }

    const rawName = utf8Decoder.decode(bytes.subarray(nameStart, nameStart + nameLen))
    const normalized = normalizeZipPath(rawName)
    if (normalized !== undefined && !normalized.endsWith('/')) {
      entries.set(normalized.toLowerCase(), {
        path: normalized,
        method,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      })
    }
    cursor = nextCursor
  }

  return entries
}

async function inflateRawBounded(
  compressed: Uint8Array,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new SpreadsheetParseError('unsupported-compression', '当前运行环境不支持在线解压 .xlsx，请使用本机应用打开')
  }
  const stream = new DecompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  const writePromise = (async () => {
    try {
      await writer.write(compressed as BufferSource)
      await writer.close()
    } catch {
      // Reader handles stream errors/abort.
    }
  })()

  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new SpreadsheetParseError('too-large', '表格解压后体积过大，为保障流畅性请使用本机应用打开')
        }
        chunks.push(value)
      }
    }
  } finally {
    await writePromise.catch(() => {})
    reader.releaseLock()
  }

  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

async function readZipEntryBytes(
  bytes: Uint8Array,
  entry: ZipCentralEntry,
  remainingBudget: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const maxAllowed = Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, remainingBudget)
  if (entry.uncompressedSize > maxAllowed) {
    throw new SpreadsheetParseError('too-large', '表格内容体积超出安全预览上限，请使用本机应用打开')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (entry.localHeaderOffset + 30 > bytes.length || view.getUint32(entry.localHeaderOffset, true) !== ZIP_LOCAL_MAGIC) {
    throw new SpreadsheetParseError('invalid-archive', '表格文件局部头损坏')
  }
  const localNameLen = view.getUint16(entry.localHeaderOffset + 26, true)
  const localExtraLen = view.getUint16(entry.localHeaderOffset + 28, true)
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataStart < 0 || dataEnd > bytes.length) {
    throw new SpreadsheetParseError('invalid-archive', '表格压缩数据区越界')
  }
  const slice = bytes.subarray(dataStart, dataEnd)
  if (entry.method === 0) {
    if (slice.byteLength > maxAllowed) {
      throw new SpreadsheetParseError('too-large', '表格内容体积超出安全预览上限，请使用本机应用打开')
    }
    return slice
  }
  if (entry.method === 8) {
    return await inflateRawBounded(slice, maxAllowed, signal)
  }
  throw new SpreadsheetParseError('unsupported-compression', '该表格使用了不受支持的压缩算法，请使用本机应用打开')
}

function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  return new TextDecoder('utf-8').decode(bytes.subarray(start))
}

function decodeXmlEntities(raw: string): string {
  let out = raw
  if (out.includes('&')) {
    out = out.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/gu, (match, entity: string) => {
      switch (entity) {
        case 'amp': return '&'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'quot': return '"'
        case 'apos': return "'"
        default: {
          const code = entity.startsWith('#x') || entity.startsWith('#X')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10)
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match
          try { return String.fromCodePoint(code) } catch { return match }
        }
      }
    })
  }
  if (out.includes('_x')) {
    out = out.replace(/_x([0-9A-Fa-f]{4})_/gu, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      if (code === 0) return ''
      return String.fromCharCode(code)
    })
  }
  return out
}

function localXmlName(name: string): string {
  const colon = name.indexOf(':')
  return colon >= 0 ? name.slice(colon + 1) : name
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const regex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu
  let match: RegExpExecArray | null
  while ((match = regex.exec(attrSource)) !== null) {
    const rawName = match[1]!
    const value = decodeXmlEntities(match[2] ?? match[3] ?? '')
    attrs[rawName] = value
    const local = localXmlName(rawName)
    if (!(local in attrs)) attrs[local] = value
  }
  return attrs
}

interface XmlToken {
  readonly kind: 'open' | 'close' | 'self' | 'text'
  readonly name: string
  readonly attrSource: string
  readonly text: string
}

function* scanXmlTokens(xml: string): Generator<XmlToken> {
  const len = xml.length
  let pos = 0
  while (pos < len) {
    const lt = xml.indexOf('<', pos)
    if (lt < 0) {
      if (pos < len) yield { kind: 'text', name: '', attrSource: '', text: xml.slice(pos) }
      break
    }
    if (lt > pos) {
      yield { kind: 'text', name: '', attrSource: '', text: xml.slice(pos, lt) }
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      pos = end < 0 ? len : end + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9)
      const cdata = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end)
      yield { kind: 'text', name: '', attrSource: '', text: cdata }
      pos = end < 0 ? len : end + 3
      continue
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2)
      pos = end < 0 ? len : end + 2
      continue
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2)
      pos = end < 0 ? len : end + 1
      continue
    }
    // Scan tag end respecting quotes
    let i = lt + 1
    let quote: string | undefined
    while (i < len) {
      const ch = xml[i]!
      if (quote !== undefined) {
        if (ch === quote) quote = undefined
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      i++
    }
    if (i >= len) break
    const inner = xml.slice(lt + 1, i).trim()
    pos = i + 1
    if (inner === '') continue
    if (inner.startsWith('/')) {
      const name = localXmlName(inner.slice(1).trim())
      yield { kind: 'close', name, attrSource: '', text: '' }
      continue
    }
    const selfClosing = inner.endsWith('/')
    const body = selfClosing ? inner.slice(0, -1).trim() : inner
    const spaceIdx = body.search(/\s/u)
    const rawName = spaceIdx < 0 ? body : body.slice(0, spaceIdx)
    const attrSource = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1)
    yield {
      kind: selfClosing ? 'self' : 'open',
      name: localXmlName(rawName),
      attrSource,
      text: '',
    }
  }
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = []
  let inSi = false
  let inT = false
  let phoneticDepth = 0
  let buffer = ''

  for (const token of scanXmlTokens(xml)) {
    if (token.kind === 'open') {
      if (token.name === 'si') {
        inSi = true
        buffer = ''
      } else if (inSi && token.name === 'rPh') {
        phoneticDepth++
      } else if (inSi && phoneticDepth === 0 && token.name === 't') {
        inT = true
      }
    } else if (token.kind === 'self') {
      if (token.name === 'si') {
        strings.push('')
      }
    } else if (token.kind === 'close') {
      if (token.name === 't' && inT) {
        inT = false
      } else if (token.name === 'rPh' && phoneticDepth > 0) {
        phoneticDepth--
      } else if (token.name === 'si' && inSi) {
        strings.push(decodeXmlEntities(buffer))
        inSi = false
        inT = false
        phoneticDepth = 0
        buffer = ''
      }
    } else if (token.kind === 'text' && inT && phoneticDepth === 0) {
      buffer += token.text
    }
  }

  return strings
}

interface CellXfStyle {
  readonly numFmtId: number
  readonly formatCode?: string
  readonly align?: SpreadsheetAlign
}

function parseStylesXml(xml: string): readonly CellXfStyle[] {
  const numFmts = new Map<number, string>()
  const cellXfs: CellXfStyle[] = []
  let inCellXfs = false
  let pendingXf: { numFmtId: number; align?: SpreadsheetAlign } | undefined

  for (const token of scanXmlTokens(xml)) {
    if (token.kind === 'open' || token.kind === 'self') {
      if (token.name === 'numFmt') {
        const attrs = parseXmlAttributes(token.attrSource)
        const id = Number.parseInt(attrs.numFmtId ?? '', 10)
        if (Number.isFinite(id) && attrs.formatCode !== undefined) {
          numFmts.set(id, attrs.formatCode)
        }
      } else if (token.name === 'cellXfs') {
        inCellXfs = token.kind === 'open'
      } else if (inCellXfs && token.name === 'xf') {
        const attrs = parseXmlAttributes(token.attrSource)
        const numFmtId = Number.parseInt(attrs.numFmtId ?? '0', 10)
        const normalizedId = Number.isFinite(numFmtId) ? numFmtId : 0
        if (token.kind === 'self') {
          cellXfs.push({
            numFmtId: normalizedId,
            ...(numFmts.has(normalizedId) ? { formatCode: numFmts.get(normalizedId)! } : {}),
          })
        } else {
          pendingXf = { numFmtId: normalizedId }
        }
      } else if (inCellXfs && pendingXf && token.name === 'alignment') {
        const attrs = parseXmlAttributes(token.attrSource)
        const horizontal = attrs.horizontal?.toLowerCase()
        if (horizontal === 'center' || horizontal === 'centercontinuous') pendingXf.align = 'center'
        else if (horizontal === 'right') pendingXf.align = 'right'
        else if (horizontal === 'left') pendingXf.align = 'left'
      }
    } else if (token.kind === 'close') {
      if (token.name === 'xf' && pendingXf) {
        cellXfs.push({
          numFmtId: pendingXf.numFmtId,
          ...(numFmts.has(pendingXf.numFmtId) ? { formatCode: numFmts.get(pendingXf.numFmtId)! } : {}),
          ...(pendingXf.align ? { align: pendingXf.align } : {}),
        })
        pendingXf = undefined
      } else if (token.name === 'cellXfs') {
        inCellXfs = false
      }
    }
  }

  return cellXfs
}

const BUILTIN_DATE_NUM_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
])

function stripFormatLiterals(code: string): string {
  return code
    .split(';')[0]!
    .replace(/"[^"]*"/gu, '')
    .replace(/\\./gu, '')
    .replace(/\[[^\]]*\]/gu, '')
}

function classifyDateFormat(style: CellXfStyle | undefined): 'date' | 'datetime' | 'time' | 'elapsedHours' | 'elapsedMinutes' | 'elapsedSeconds' | undefined {
  if (!style) return undefined
  if (BUILTIN_DATE_NUM_FMT_IDS.has(style.numFmtId)) {
    if (style.numFmtId === 46) return 'elapsedHours'
    if ([18, 19, 20, 21, 32, 33, 45, 47].includes(style.numFmtId)) return 'time'
    if (style.numFmtId === 22) return 'datetime'
    return 'date'
  }
  const code = style.formatCode
  if (!code) return undefined
  const firstSectionLower = (code.split(';')[0] ?? code).toLowerCase()
  const elapsedKind = /\[hh?\]/u.test(firstSectionLower)
    ? 'elapsedHours'
    : /\[mm?\]/u.test(firstSectionLower)
      ? 'elapsedMinutes'
      : /\[ss?\]/u.test(firstSectionLower)
        ? 'elapsedSeconds'
        : undefined
  const stripped = stripFormatLiterals(code).toLowerCase()
  const hasDate = /[yd]|年|月|日/u.test(stripped)
  const hasTime = elapsedKind !== undefined || /[hs]|时|分|秒/u.test(stripped)
  if (hasDate && hasTime) return 'datetime'
  if (hasDate) return 'date'
  if (elapsedKind !== undefined) return elapsedKind
  if (hasTime) return 'time'
  return undefined
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function formatExcelDate(
  serial: number,
  date1904: boolean,
  kind: 'date' | 'datetime' | 'time' | 'elapsedHours' | 'elapsedMinutes' | 'elapsedSeconds',
  style: CellXfStyle | undefined,
): string {
  const wholeDays = Math.floor(serial)
  const dayFraction = Math.max(0, serial - wholeDays)
  const totalSeconds = Math.round(dayFraction * 86_400)
  const carryDays = Math.floor(totalSeconds / 86_400)
  const secInDay = totalSeconds % 86_400
  const hours = Math.floor(secInDay / 3_600)
  const minutes = Math.floor((secInDay % 3_600) / 60)
  const seconds = secInDay % 60
  const totalWholeSeconds = (wholeDays + carryDays) * 86_400 + secInDay

  if (kind === 'elapsedHours') {
    const totalHours = Math.floor(totalWholeSeconds / 3_600)
    return `${pad2(totalHours)}:${pad2(minutes)}:${pad2(seconds)}`
  }
  if (kind === 'elapsedMinutes') {
    const totalMinutes = Math.floor(totalWholeSeconds / 60)
    return `${totalMinutes}:${pad2(seconds)}`
  }
  if (kind === 'elapsedSeconds') {
    return String(totalWholeSeconds)
  }
  if (kind === 'time') {
    const numFmtId = style?.numFmtId ?? 0
    const code = (style?.formatCode ?? '').toLowerCase()
    const hasAmPm = numFmtId === 18 || numFmtId === 19 || code.includes('am/pm') || code.includes('a/p')
    const showSeconds = [19, 21, 33, 45, 47].includes(numFmtId) || code.includes('s') || code.includes('秒')
    if (hasAmPm) {
      const suffix = hours >= 12 ? 'PM' : 'AM'
      const h12 = hours % 12 === 0 ? 12 : hours % 12
      return showSeconds ? `${h12}:${pad2(minutes)}:${pad2(seconds)} ${suffix}` : `${h12}:${pad2(minutes)} ${suffix}`
    }
    return showSeconds ? `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(hours)}:${pad2(minutes)}`
  }

  let adjustedDays = wholeDays + carryDays
  let baseUtcMs: number
  if (date1904) {
    baseUtcMs = Date.UTC(1904, 0, 1)
  } else {
    // Excel 1900 epoch treats 1900-02-29 as serial 60.
    if (adjustedDays >= 60) adjustedDays -= 1
    baseUtcMs = Date.UTC(1899, 11, 31)
  }
  const date = new Date(baseUtcMs + adjustedDays * 86_400_000)
  const datePart = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
  if (kind === 'datetime' || secInDay > 0) {
    return seconds > 0
      ? `${datePart} ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`
      : `${datePart} ${pad2(hours)}:${pad2(minutes)}`
  }
  return datePart
}

function cleanNumberString(value: number, rawSource?: string): string {
  if (!Number.isFinite(value)) return String(value)
  if (Object.is(value, -0) || value === 0) return '0'
  if (rawSource !== undefined) {
    const trimmed = rawSource.trim()
    // Preserve exact plain decimal/integer literals up to 15 significant digits (e.g., IDs, financial amounts)
    if (/^[+-]?\d{1,15}(?:\.\d{1,12})?$/u.test(trimmed) && !/000000\d$/u.test(trimmed) && !/999999\d$/u.test(trimmed)) {
      return trimmed.startsWith('+') ? trimmed.slice(1) : trimmed
    }
  }
  if (Math.abs(value) >= 1e15 || Math.abs(value) < 1e-9) {
    return String(value)
  }
  return String(Number(value.toPrecision(15)))
}

function formatExcelNumber(rawValue: number, style: CellXfStyle | undefined, date1904: boolean, rawSource?: string): { text: string; kind: 'number' | 'date' } {
  const dateKind = classifyDateFormat(style)
  if (dateKind !== undefined && rawValue >= 0 && rawValue < 2_958_466) {
    return { text: formatExcelDate(rawValue, date1904, dateKind, style), kind: 'date' }
  }

  if (style) {
    const code = style.formatCode ?? ''
    const firstSection = stripFormatLiterals(code)
    const isScientific = style.numFmtId === 11 || style.numFmtId === 48 || /e[+-]/iu.test(firstSection)
    if (isScientific) {
      const decimals = style.numFmtId === 11 ? 2 : style.numFmtId === 48 ? 1 : (() => {
        const dot = /\.([0#]+)/u.exec(firstSection)
        return dot ? Math.min(6, dot[1]!.length) : 0
      })()
      const exp = rawValue.toExponential(decimals).replace(/e([+-])(\d)$/u, 'E$10$2').replace('e', 'E')
      return { text: exp, kind: 'number' }
    }
    const isPercent = style.numFmtId === 9 || style.numFmtId === 10 || firstSection.includes('%')
    if (isPercent) {
      const decimals = style.numFmtId === 9 ? 0 : style.numFmtId === 10 ? 2 : (() => {
        const dot = /\.([0#]+)/u.exec(firstSection)
        return dot ? Math.min(4, dot[1]!.length) : 0
      })()
      return { text: `${(rawValue * 100).toFixed(decimals)}%`, kind: 'number' }
    }

    const currencyMatch = /[¥￥$€£]/u.exec(code.split(';')[0] ?? '')
    const hasThousands = [3, 4, 37, 38, 39, 40].includes(style.numFmtId) || /#,##0/u.test(firstSection)
    const decimalMatch = /\.([0#]+)/u.exec(firstSection)
    const fixedDecimals = style.numFmtId === 2 || style.numFmtId === 4 || style.numFmtId === 39 || style.numFmtId === 40
      ? 2
      : style.numFmtId === 1 || style.numFmtId === 3 || style.numFmtId === 37 || style.numFmtId === 38
        ? 0
        : decimalMatch
          ? Math.min(6, decimalMatch[1]!.length)
          : undefined

    if (hasThousands || currencyMatch !== null || fixedDecimals !== undefined) {
      const prefix = currencyMatch ? currencyMatch[0] : ''
      const absVal = Math.abs(rawValue)
      const sign = rawValue < 0 ? '-' : ''
      const formatted = hasThousands
        ? absVal.toLocaleString('en-US', {
          minimumFractionDigits: fixedDecimals ?? 0,
          maximumFractionDigits: fixedDecimals ?? 4,
        })
        : fixedDecimals !== undefined
          ? absVal.toFixed(fixedDecimals)
          : cleanNumberString(absVal)
      return { text: `${sign}${prefix}${formatted}`, kind: 'number' }
    }
  }

  return { text: cleanNumberString(rawValue, rawSource), kind: 'number' }
}

interface WorkbookSheetMeta {
  readonly name: string
  readonly targetPath: string
  readonly hidden: boolean
}

function resolveWorkbookTarget(target: string, entries: Map<string, ZipCentralEntry>): string | undefined {
  const cleaned = target.replace(/\\/gu, '/')
  if (cleaned.startsWith('/')) return normalizeZipPath(cleaned.slice(1))
  const relativeToXl = normalizeZipPath(`xl/${cleaned}`)
  if (relativeToXl && entries.has(relativeToXl.toLowerCase())) return relativeToXl
  if (/^xl\//iu.test(cleaned)) {
    const direct = normalizeZipPath(cleaned)
    if (direct && entries.has(direct.toLowerCase())) return direct
  }
  return relativeToXl
}

function parseWorkbookMeta(
  workbookXml: string,
  relsXml: string | undefined,
  entries: Map<string, ZipCentralEntry>,
): { date1904: boolean; sheets: WorkbookSheetMeta[] } {
  const rels = new Map<string, string>()
  if (relsXml) {
    for (const token of scanXmlTokens(relsXml)) {
      if ((token.kind === 'open' || token.kind === 'self') && token.name === 'Relationship') {
        const attrs = parseXmlAttributes(token.attrSource)
        if (attrs.Id && attrs.Target) {
          rels.set(attrs.Id, attrs.Target)
        }
      }
    }
  }

  let date1904 = false
  const sheets: WorkbookSheetMeta[] = []
  let sheetIndex = 0
  for (const token of scanXmlTokens(workbookXml)) {
    if (token.kind !== 'open' && token.kind !== 'self') continue
    if (token.name === 'workbookPr') {
      const attrs = parseXmlAttributes(token.attrSource)
      date1904 = attrs.date1904 === '1' || attrs.date1904?.toLowerCase() === 'true'
    } else if (token.name === 'sheet') {
      sheetIndex++
      const attrs = parseXmlAttributes(token.attrSource)
      const state = attrs.state?.toLowerCase()
      if (state === 'veryhidden') continue
      const name = (attrs.name ?? '').trim() || `Sheet${sheetIndex}`
      const relId = attrs['r:id'] ?? attrs.id
      const rawTarget = relId ? rels.get(relId) : undefined
      const resolved = rawTarget ? resolveWorkbookTarget(rawTarget, entries) : `xl/worksheets/sheet${sheetIndex}.xml`
      if (resolved && entries.has(resolved.toLowerCase())) {
        sheets.push({ name, targetPath: resolved.toLowerCase(), hidden: state === 'hidden' })
      }
    }
  }

  if (sheets.length === 0) {
    const fallback = [...entries.entries()]
      .filter(([key]) => /^xl\/worksheets\/[^/]+\.xml$/u.test(key))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    fallback.forEach(([key], idx) => {
      sheets.push({ name: `Sheet${idx + 1}`, targetPath: key, hidden: false })
    })
  }

  return { date1904, sheets }
}

function excelColWidthToPx(excelWidth: number): number {
  if (!Number.isFinite(excelWidth) || excelWidth <= 0) return 100
  return Math.max(56, Math.min(340, Math.round(excelWidth * 8 + 16)))
}

function estimateColumnWidths(
  rows: readonly (readonly (SpreadsheetCell | undefined)[])[],
  colCount: number,
  explicitWidths: Map<number, number>,
): number[] {
  const sampleLimit = Math.min(rows.length, 80)
  const widths: number[] = []
  for (let c = 0; c < colCount; c++) {
    const explicit = explicitWidths.get(c)
    if (explicit !== undefined) {
      widths.push(explicit)
      continue
    }
    let maxUnits = 6
    for (let r = 0; r < sampleLimit; r++) {
      const cell = rows[r]?.[c]
      if (!cell || cell.text === '') continue
      const firstLine = cell.text.split('\n')[0] ?? cell.text
      let units = 0
      for (let i = 0; i < Math.min(firstLine.length, 40); i++) {
        units += firstLine.charCodeAt(i) > 255 ? 2 : 1
      }
      if (units > maxUnits) maxUnits = units
    }
    widths.push(Math.max(72, Math.min(280, Math.round(maxUnits * 8.2 + 24))))
  }
  return widths
}

function parseWorksheetXml(
  xml: string,
  meta: { name: string; hidden: boolean },
  sharedStrings: readonly string[],
  styles: readonly CellXfStyle[],
  date1904: boolean,
): SpreadsheetSheet {
  const rowMap = new Map<number, (SpreadsheetCell | undefined)[]>()
  const explicitWidths = new Map<number, number>()
  const merges: SpreadsheetMerge[] = []
  let frozenRows = 0
  let frozenCols = 0
  let maxRowSeen = -1
  let maxColSeen = -1
  let previewMaxRow = -1
  let previewMaxCol = -1
  let currentRowIndex = -1
  let rowOutOfBounds = false
  let nextColIndex = 0
  let materializedChars = 0
  let truncatedByBudget = false

  let inCell = false
  let cellRow = -1
  let cellCol = -1
  let cellType = ''
  let cellStyleIdx = -1
  let inV = false
  let inF = false
  let inIs = false
  let inIsT = false
  let phoneticDepth = 0
  let vBuf = ''
  let fBuf = ''
  let isBuf = ''

  const commitCell = () => {
    if (!inCell || cellRow < 0 || cellCol < 0) return
    const rawV = decodeXmlEntities(vBuf)
    const rawF = decodeXmlEntities(fBuf).trim()
    const rawIs = decodeXmlEntities(isBuf)
    const style = cellStyleIdx >= 0 ? styles[cellStyleIdx] : undefined

    let cell: SpreadsheetCell | undefined
    if (cellType === 's') {
      const idx = Number.parseInt(rawV.trim(), 10)
      const text = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : ''
      if (text !== '' || rawF !== '') {
        cell = { text, kind: 'string', ...(rawF ? { formula: rawF } : {}), ...(style?.align ? { align: style.align } : {}) }
      }
    } else if (cellType === 'inlineStr') {
      if (rawIs !== '') {
        cell = { text: rawIs, kind: 'string', ...(style?.align ? { align: style.align } : {}) }
      }
    } else if (cellType === 'str') {
      if (rawV !== '' || rawF !== '') {
        cell = { text: rawV, kind: 'string', ...(rawF ? { formula: rawF } : {}), ...(style?.align ? { align: style.align } : {}) }
      }
    } else if (cellType === 'b') {
      cell = { text: rawV.trim() === '1' ? 'TRUE' : 'FALSE', kind: 'boolean', align: style?.align ?? 'center', ...(rawF ? { formula: rawF } : {}) }
    } else if (cellType === 'e') {
      cell = { text: rawV || '#ERROR!', kind: 'error', align: style?.align ?? 'center', ...(rawF ? { formula: rawF } : {}) }
    } else if (cellType === 'd') {
      cell = { text: rawV, kind: 'date', align: style?.align ?? 'right', ...(rawF ? { formula: rawF } : {}) }
    } else if (rawV.trim() !== '') {
      const numeric = Number(rawV.trim())
      if (Number.isFinite(numeric)) {
        const formatted = formatExcelNumber(numeric, style, date1904, rawV)
        cell = {
          text: formatted.text,
          rawNumber: numeric,
          kind: formatted.kind,
          align: style?.align ?? 'right',
          ...(rawF ? { formula: rawF } : {}),
        }
      } else {
        cell = { text: rawV, kind: 'string', ...(rawF ? { formula: rawF } : {}), ...(style?.align ? { align: style.align } : {}) }
      }
    } else if (rawF !== '') {
      cell = { text: `=${rawF}`, formula: rawF, kind: 'string', ...(style?.align ? { align: style.align } : {}) }
    }

    if (cell !== undefined) {
      if (cellRow > maxRowSeen) maxRowSeen = cellRow
      if (cellCol > maxColSeen) maxColSeen = cellCol
      if (cellRow < SPREADSHEET_MAX_PREVIEW_ROWS && cellCol < SPREADSHEET_MAX_PREVIEW_COLS) {
        const cellCost = cell.text.length + (cell.formula?.length ?? 0) + 1
        if (!truncatedByBudget && materializedChars + cellCost <= SPREADSHEET_MAX_DISPLAY_CHARS_PER_SHEET) {
          materializedChars += cellCost
          let rowArr = rowMap.get(cellRow)
          if (!rowArr) {
            rowArr = []
            rowMap.set(cellRow, rowArr)
          }
          rowArr[cellCol] = cell
          if (cellRow > previewMaxRow) previewMaxRow = cellRow
          if (cellCol > previewMaxCol) previewMaxCol = cellCol
        } else {
          truncatedByBudget = true
        }
      }
    }

    inCell = false
    inV = false
    inF = false
    inIs = false
    inIsT = false
    phoneticDepth = 0
    vBuf = ''
    fBuf = ''
    isBuf = ''
  }

  for (const token of scanXmlTokens(xml)) {
    if (token.kind === 'open' || token.kind === 'self') {
      switch (token.name) {
        case 'pane': {
          const attrs = parseXmlAttributes(token.attrSource)
          const state = attrs.state?.toLowerCase()
          if (state === 'frozen' || state === 'frozensplit') {
            const y = Number.parseInt(attrs.ySplit ?? '0', 10)
            const x = Number.parseInt(attrs.xSplit ?? '0', 10)
            if (Number.isFinite(y) && y > 0) frozenRows = Math.min(5, y)
            if (Number.isFinite(x) && x > 0) frozenCols = Math.min(3, x)
          }
          break
        }
        case 'col': {
          const attrs = parseXmlAttributes(token.attrSource)
          const min = Number.parseInt(attrs.min ?? '0', 10)
          const max = Number.parseInt(attrs.max ?? '0', 10)
          const width = Number.parseFloat(attrs.width ?? '')
          if (Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(width) && min >= 1) {
            const px = excelColWidthToPx(width)
            const upper = Math.min(max, SPREADSHEET_MAX_PREVIEW_COLS)
            for (let c = min - 1; c < upper; c++) explicitWidths.set(c, px)
          }
          break
        }
        case 'row': {
          const attrs = parseXmlAttributes(token.attrSource)
          if (attrs.r !== undefined) {
            const parsedRow = Number.parseInt(attrs.r, 10)
            if (Number.isSafeInteger(parsedRow) && parsedRow >= 1 && parsedRow <= MAX_VALID_EXCEL_ROW) {
              currentRowIndex = parsedRow - 1
              rowOutOfBounds = false
            } else {
              rowOutOfBounds = true
            }
          } else if (!rowOutOfBounds && currentRowIndex < MAX_VALID_EXCEL_ROW - 1) {
            currentRowIndex += 1
          } else {
            rowOutOfBounds = true
          }
          nextColIndex = 0
          break
        }
        case 'c': {
          const attrs = parseXmlAttributes(token.attrSource)
          const ref = attrs.r ? parseCellRef(attrs.r) : undefined
          if (!ref && rowOutOfBounds) {
            inCell = false
            cellRow = -1
            cellCol = -1
            break
          }
          const resolvedRow = ref ? ref.row : currentRowIndex
          const resolvedCol = ref ? ref.col : nextColIndex
          if (resolvedRow < 0 || resolvedRow >= MAX_VALID_EXCEL_ROW || resolvedCol < 0 || resolvedCol >= MAX_VALID_EXCEL_COL) {
            inCell = false
            cellRow = -1
            cellCol = -1
            break
          }
          cellRow = resolvedRow
          cellCol = resolvedCol
          nextColIndex = resolvedCol < MAX_VALID_EXCEL_COL - 1 ? resolvedCol + 1 : MAX_VALID_EXCEL_COL
          cellType = attrs.t ?? ''
          const parsedStyle = attrs.s ? Number.parseInt(attrs.s, 10) : -1
          cellStyleIdx = Number.isFinite(parsedStyle) ? parsedStyle : -1
          vBuf = ''
          fBuf = ''
          isBuf = ''
          inCell = true
          if (token.kind === 'self') commitCell()
          break
        }
        case 'v': {
          if (inCell && token.kind === 'open') inV = true
          break
        }
        case 'f': {
          if (inCell && token.kind === 'open') inF = true
          break
        }
        case 'is': {
          if (inCell && token.kind === 'open') inIs = true
          break
        }
        case 'rPh': {
          if (inIs && token.kind === 'open') phoneticDepth++
          break
        }
        case 't': {
          if (inIs && phoneticDepth === 0 && token.kind === 'open') inIsT = true
          break
        }
        case 'mergeCell': {
          if (merges.length < MAX_MERGE_COUNT) {
            const attrs = parseXmlAttributes(token.attrSource)
            if (attrs.ref) {
              const range = parseRangeRef(attrs.ref)
              if (range && range.startRow < SPREADSHEET_MAX_PREVIEW_ROWS && range.startCol < SPREADSHEET_MAX_PREVIEW_COLS) {
                const clipped: SpreadsheetMerge = {
                  startRow: range.startRow,
                  startCol: range.startCol,
                  endRow: Math.min(range.endRow, SPREADSHEET_MAX_PREVIEW_ROWS - 1),
                  endCol: Math.min(range.endCol, SPREADSHEET_MAX_PREVIEW_COLS - 1),
                }
                merges.push(clipped)
                if (clipped.endRow > previewMaxRow) previewMaxRow = clipped.endRow
                if (clipped.endCol > previewMaxCol) previewMaxCol = clipped.endCol
                if (range.endRow > maxRowSeen) maxRowSeen = range.endRow
                if (range.endCol > maxColSeen) maxColSeen = range.endCol
              }
            }
          }
          break
        }
        default:
          break
      }
    } else if (token.kind === 'close') {
      if (token.name === 'v') inV = false
      else if (token.name === 'f') inF = false
      else if (token.name === 't') inIsT = false
      else if (token.name === 'rPh' && phoneticDepth > 0) phoneticDepth--
      else if (token.name === 'is') { inIs = false; inIsT = false; phoneticDepth = 0 }
      else if (token.name === 'c') commitCell()
    } else if (token.kind === 'text' && inCell) {
      if (inV) vBuf += token.text
      else if (inF) fBuf += token.text
      else if (inIsT && phoneticDepth === 0) isBuf += token.text
    }
  }

  const rowCount = previewMaxRow >= 0 ? previewMaxRow + 1 : 0
  const colCount = previewMaxCol >= 0 ? previewMaxCol + 1 : 0
  const totalRows = maxRowSeen >= 0 ? maxRowSeen + 1 : 0
  const totalCols = maxColSeen >= 0 ? maxColSeen + 1 : 0
  const rows: (readonly (SpreadsheetCell | undefined)[])[] = []
  for (let r = 0; r < rowCount; r++) {
    rows.push(rowMap.get(r) ?? [])
  }

  return {
    name: meta.name,
    ...(meta.hidden ? { hidden: true } : {}),
    rows,
    rowCount,
    colCount,
    totalRows,
    totalCols,
    truncatedRows: totalRows > SPREADSHEET_MAX_PREVIEW_ROWS || truncatedByBudget,
    truncatedCols: totalCols > SPREADSHEET_MAX_PREVIEW_COLS,
    merges,
    colWidths: estimateColumnWidths(rows, colCount, explicitWidths),
    frozenRows,
    frozenCols,
  }
}

function decodeCsvText(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

function detectCsvDelimiter(text: string, fileName: string): string {
  if (/\.tsv$/iu.test(fileName.trim())) return '\t'
  const sample = text.slice(0, 8_192)
  const counts = { ',': 0, '\t': 0, ';': 0 }
  let inQuotes = false
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i]!
    if (ch === '"') inQuotes = !inQuotes
    else if (!inQuotes && (ch === ',' || ch === '\t' || ch === ';')) counts[ch]++
  }
  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t'
  if (counts[';'] > counts[','] && counts[','] === 0) return ';'
  return ','
}

function parseCsvSpreadsheet(bytes: Uint8Array, fileName: string): ParsedSpreadsheet {
  const text = decodeCsvText(bytes)
  const delimiter = detectCsvDelimiter(text, fileName)
  const rows: (SpreadsheetCell | undefined)[][] = []
  let currentRow: (SpreadsheetCell | undefined)[] = []
  let field = ''
  let inQuotes = false
  let totalRows = 0
  let totalCols = 0
  let previewColCount = 0
  let currentInputCol = 0
  let currentRowHasValue = false
  let materializedChars = 0
  let truncatedByBudget = false

  const makeCell = (raw: string): SpreadsheetCell | undefined => {
    if (raw === '') return undefined
    const trimmed = raw.trim()
    if (trimmed !== '' && /^[+-]?\d+(?:\.\d+)?$/u.test(trimmed)) {
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric)) {
        return { text: raw, rawNumber: numeric, kind: 'number', align: 'right' }
      }
    }
    return { text: raw, kind: 'string' }
  }

  const pushField = () => {
    const colIndex = currentInputCol
    currentInputCol++
    if (field !== '') currentRowHasValue = true
    if (currentInputCol > totalCols) totalCols = currentInputCol
    if (totalRows < SPREADSHEET_MAX_PREVIEW_ROWS && colIndex < SPREADSHEET_MAX_PREVIEW_COLS) {
      const cell = makeCell(field)
      const cellCost = (cell?.text.length ?? 0) + 1
      if (!truncatedByBudget && materializedChars + cellCost <= SPREADSHEET_MAX_DISPLAY_CHARS_PER_SHEET) {
        materializedChars += cellCost
        currentRow.push(cell)
        if (colIndex + 1 > previewColCount) previewColCount = colIndex + 1
      } else if (cell !== undefined) {
        truncatedByBudget = true
      }
    }
    field = ''
  }

  const pushRow = () => {
    pushField()
    if (currentRowHasValue || totalRows > 0) {
      if (totalRows < SPREADSHEET_MAX_PREVIEW_ROWS && !truncatedByBudget) {
        rows.push(currentRow)
      }
      totalRows++
    }
    currentRow = []
    currentInputCol = 0
    currentRowHasValue = false
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true
    } else if (ch === delimiter) {
      pushField()
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      pushRow()
    } else if (ch === '\n') {
      pushRow()
    } else {
      field += ch
    }
  }
  if (field !== '' || currentInputCol > 0) {
    pushRow()
  }

  while (rows.length > 0 && rows[rows.length - 1]!.every(cell => cell === undefined)) {
    rows.pop()
    if (totalRows > rows.length) totalRows--
  }

  const baseName = fileName.trim().replace(/\.(csv|tsv)$/iu, '') || 'Sheet1'
  return {
    format: 'csv',
    sheets: [{
      name: baseName.slice(0, 31),
      rows,
      rowCount: rows.length,
      colCount: previewColCount,
      totalRows,
      totalCols,
      truncatedRows: totalRows > SPREADSHEET_MAX_PREVIEW_ROWS || truncatedByBudget,
      truncatedCols: totalCols > SPREADSHEET_MAX_PREVIEW_COLS,
      merges: [],
      colWidths: estimateColumnWidths(rows, previewColCount, new Map()),
      frozenRows: rows.length > 1 ? 1 : 0,
      frozenCols: 0,
    }],
  }
}

export async function parseSpreadsheetBuffer(
  input: ArrayBuffer | Uint8Array,
  fileName: string,
  mimeType = '',
  signal?: AbortSignal,
): Promise<ParsedSpreadsheet> {
  signal?.throwIfAborted()
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.byteLength > SPREADSHEET_MAX_INPUT_BYTES) {
    throw new SpreadsheetParseError('too-large', '文件体积超过 30 MB 预览上限，请使用本机应用打开或另存为')
  }

  const format = classifySpreadsheetFile(fileName, mimeType)
  if (format === 'legacy-xls') {
    throw new SpreadsheetParseError('legacy-xls', '旧版 .xls 格式暂不支持客户端内嵌预览，请点击「本机打开」或「另存为」查看')
  }
  if (format === 'csv') {
    return parseCsvSpreadsheet(bytes, fileName)
  }

  if (startsWithMagic(bytes, OLE2_MAGIC)) {
    throw new SpreadsheetParseError('encrypted', '该表格已加密或受密码保护，暂不支持内嵌预览，请使用本机应用打开')
  }

  const entries = parseZipCentralDirectory(bytes)
  let remainingBudget = MAX_TOTAL_UNCOMPRESSED_BYTES
  const readTextEntry = async (lowerPath: string): Promise<string | undefined> => {
    const entry = entries.get(lowerPath)
    if (!entry) return undefined
    const raw = await readZipEntryBytes(bytes, entry, remainingBudget, signal)
    remainingBudget = Math.max(0, remainingBudget - raw.byteLength)
    return decodeXmlBytes(raw)
  }

  const workbookXml = await readTextEntry('xl/workbook.xml')
  const relsXml = await readTextEntry('xl/_rels/workbook.xml.rels')
  const { date1904, sheets: sheetMetas } = parseWorkbookMeta(workbookXml ?? '', relsXml, entries)
  if (sheetMetas.length === 0) {
    throw new SpreadsheetParseError('empty-workbook', '未在表格中找到可预览的工作表')
  }

  const sharedStringsXml = await readTextEntry('xl/sharedstrings.xml')
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : []

  const stylesXml = await readTextEntry('xl/styles.xml')
  const styles = stylesXml ? parseStylesXml(stylesXml) : []

  const sheets: SpreadsheetSheet[] = []
  for (const meta of sheetMetas) {
    signal?.throwIfAborted()
    const sheetXml = await readTextEntry(meta.targetPath)
    if (!sheetXml) continue
    sheets.push(parseWorksheetXml(sheetXml, meta, sharedStrings, styles, date1904))
  }

  if (sheets.length === 0) {
    throw new SpreadsheetParseError('empty-workbook', '工作表内容为空或无法读取')
  }

  return { format: 'xlsx', sheets }
}
