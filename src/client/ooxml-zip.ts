// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

export const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const
const ZIP_LOCAL_MAGIC = 0x04034b50
const ZIP_CENTRAL_MAGIC = 0x02014b50
const ZIP_EOCD_MAGIC = 0x06054b50
const ZIP64_EOCD_LOCATOR_MAGIC = 0x07064b50
const ZIP64_EOCD_MAGIC = 0x06064b50

export const DEFAULT_MAX_ZIP_ENTRIES = 512
export const DEFAULT_MAX_ENTRY_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
export const DEFAULT_MAX_XML_NODES = 120_000
export const DEFAULT_MAX_XML_DEPTH = 128

export type ZipErrorCode =
  | 'encrypted'
  | 'too-large'
  | 'invalid-archive'
  | 'unsupported-compression'

export class ZipArchiveError extends Error {
  readonly code: ZipErrorCode

  constructor(code: ZipErrorCode, message: string) {
    super(message)
    this.name = 'ZipArchiveError'
    this.code = code
  }
}

export interface ZipCentralEntry {
  readonly path: string
  readonly isDirectory: boolean
  readonly encrypted: boolean
  readonly method: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localHeaderOffset: number
}

export interface ZipDirectoryResult {
  readonly entries: readonly ZipCentralEntry[]
  readonly byLowerPath: ReadonlyMap<string, ZipCentralEntry>
  readonly totalEntries: number
  readonly truncated: boolean
  readonly hasEncryptedEntries: boolean
}

export function hasOle2Magic(bytes: Uint8Array): boolean {
  if (bytes.length < OLE2_MAGIC.length) return false
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false
  }
  return true
}

export function normalizeZipPath(raw: string): string | undefined {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return undefined
  }
  const replaced = raw.replace(/\\/gu, '/').replace(/^\/+/u, '')
  const trailingSlash = replaced.endsWith('/')
  const segments: string[] = []
  for (const part of replaced.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return undefined
    segments.push(part)
  }
  if (segments.length === 0) return undefined
  return trailingSlash ? `${segments.join('/')}/` : segments.join('/')
}

export function resolvePackageTarget(baseDir: string, target: string): string | undefined {
  const cleaned = target.trim().replace(/\\/gu, '/')
  if (cleaned === '') return undefined
  if (cleaned.startsWith('/')) {
    return normalizeZipPath(cleaned)
  }
  const combined = baseDir === '' ? cleaned : `${baseDir.replace(/\/+$/u, '')}/${cleaned}`
  const segments: string[] = []
  for (const part of combined.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (segments.length === 0) return undefined
      segments.pop()
      continue
    }
    segments.push(part)
  }
  return segments.length > 0 ? segments.join('/') : undefined
}

function readU64AsSafeNumber(view: DataView, offset: number): number | undefined {
  const lo = view.getUint32(offset, true)
  const hi = view.getUint32(offset + 4, true)
  if (hi > 0x1fffff) return undefined
  return hi * 0x100000000 + lo
}

function decodeZipEntryName(rawBytes: Uint8Array, isUtf8Flag: boolean): string {
  if (isUtf8Flag) {
    return new TextDecoder('utf-8').decode(rawBytes)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(rawBytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(rawBytes)
    } catch {
      return new TextDecoder('utf-8').decode(rawBytes)
    }
  }
}

export function parseZipDirectory(
  bytes: Uint8Array,
  options?: {
    maxEntries?: number
    allowEncryptedEntries?: boolean
    truncateBeyondMaxEntries?: boolean
  },
): ZipDirectoryResult {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES
  const allowEncryptedEntries = options?.allowEncryptedEntries ?? false
  const truncateBeyondMaxEntries = options?.truncateBeyondMaxEntries ?? false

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
    throw new ZipArchiveError('invalid-archive', '文件不是有效的压缩包格式，可能已损坏')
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

  if (!truncateBeyondMaxEntries && entryCount > maxEntries) {
    throw new ZipArchiveError('too-large', '文件内部条目过多，为保障流畅性请使用本机应用打开')
  }
  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > bytes.length) {
    throw new ZipArchiveError('invalid-archive', '压缩包目录结构损坏，请使用本机应用打开')
  }

  const entries: ZipCentralEntry[] = []
  const byLowerPath = new Map<string, ZipCentralEntry>()
  let hasEncryptedEntries = false
  let truncated = false
  let cursor = cdOffset
  const end = cdOffset + cdSize
  const parseLimit = truncateBeyondMaxEntries ? Math.min(entryCount, maxEntries) : entryCount
  if (truncateBeyondMaxEntries && entryCount > maxEntries) {
    truncated = true
  }

  for (let i = 0; i < parseLimit && cursor + 46 <= end; i++) {
    if (view.getUint32(cursor, true) !== ZIP_CENTRAL_MAGIC) {
      throw new ZipArchiveError('invalid-archive', '压缩包目录项无效')
    }
    const flags = view.getUint16(cursor + 8, true)
    const encrypted = (flags & 0x01) !== 0
    if (encrypted) {
      hasEncryptedEntries = true
      if (!allowEncryptedEntries) {
        throw new ZipArchiveError('encrypted', '该文档已加密或受密码保护，暂不支持内嵌预览，请使用本机应用打开')
      }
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
      throw new ZipArchiveError('invalid-archive', '压缩包目录项越界')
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

    const rawName = decodeZipEntryName(bytes.subarray(nameStart, nameStart + nameLen), (flags & 0x0800) !== 0)
    const normalized = normalizeZipPath(rawName)
    if (normalized !== undefined) {
      const isDirectory = normalized.endsWith('/')
      const cleanPath = isDirectory ? normalized.slice(0, -1) : normalized
      if (cleanPath !== '') {
        const entry: ZipCentralEntry = {
          path: cleanPath,
          isDirectory,
          encrypted,
          method,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
        }
        entries.push(entry)
        if (!isDirectory) {
          byLowerPath.set(cleanPath.toLowerCase(), entry)
        }
      }
    }
    cursor = nextCursor
  }

  return {
    entries,
    byLowerPath,
    totalEntries: entryCount,
    truncated,
    hasEncryptedEntries,
  }
}

export async function inflateRawBounded(
  compressed: Uint8Array,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new ZipArchiveError('unsupported-compression', '当前运行环境不支持在线解压，请使用本机应用打开')
  }
  signal?.throwIfAborted()
  const stream = new DecompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let terminated = false

  const terminateStreams = (reason?: unknown) => {
    if (terminated) return
    terminated = true
    void reader.cancel(reason).catch(() => {})
    void writer.abort(reason).catch(() => {})
  }

  const onAbort = () => {
    terminateStreams(signal?.reason ?? new Error('Aborted'))
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  const writePromise = (async () => {
    try {
      await writer.write(compressed as BufferSource)
      await writer.close()
    } catch {
      // Reader/abort path handles stream errors and cancellation.
    } finally {
      try { writer.releaseLock() } catch { /* ignore */ }
    }
  })()

  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          terminateStreams(new Error('Inflate size limit exceeded'))
          throw new ZipArchiveError('too-large', '解压后体积超出安全预览上限，请使用本机应用打开')
        }
        chunks.push(value)
      }
    }
  } catch (error) {
    terminateStreams(error)
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    await writePromise.catch(() => {})
    try { reader.releaseLock() } catch { /* ignore */ }
  }

  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

export async function readZipEntryBytes(
  bytes: Uint8Array,
  entry: ZipCentralEntry,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (entry.encrypted) {
    throw new ZipArchiveError('encrypted', '该条目已加密或受密码保护，暂不支持内嵌预览，请使用本机应用打开')
  }
  const maxAllowed = Math.min(DEFAULT_MAX_ENTRY_UNCOMPRESSED_BYTES, maxBytes)
  if (entry.uncompressedSize > maxAllowed) {
    throw new ZipArchiveError('too-large', '文件内容体积超出安全预览上限，请使用本机应用打开')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (entry.localHeaderOffset + 30 > bytes.length || view.getUint32(entry.localHeaderOffset, true) !== ZIP_LOCAL_MAGIC) {
    throw new ZipArchiveError('invalid-archive', '压缩包局部头损坏')
  }
  const localFlags = view.getUint16(entry.localHeaderOffset + 6, true)
  if ((localFlags & 0x01) !== 0) {
    throw new ZipArchiveError('encrypted', '该条目已加密或受密码保护，暂不支持内嵌预览，请使用本机应用打开')
  }
  const localNameLen = view.getUint16(entry.localHeaderOffset + 26, true)
  const localExtraLen = view.getUint16(entry.localHeaderOffset + 28, true)
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataStart < 0 || dataEnd > bytes.length) {
    throw new ZipArchiveError('invalid-archive', '压缩数据区越界')
  }
  const slice = bytes.subarray(dataStart, dataEnd)
  if (entry.method === 0) {
    if (slice.byteLength > maxAllowed) {
      throw new ZipArchiveError('too-large', '文件内容体积超出安全预览上限，请使用本机应用打开')
    }
    return slice
  }
  if (entry.method === 8) {
    return await inflateRawBounded(slice, maxAllowed, signal)
  }
  throw new ZipArchiveError('unsupported-compression', '使用了不受支持的压缩算法，请使用本机应用打开')
}

export function decodeSmartText(bytes: Uint8Array): { text: string; encoding: 'UTF-8' | 'UTF-16' | 'GB18030' } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16' }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' }
  } catch {
    try {
      return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'GB18030' }
    } catch {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' }
    }
  }
}

export function decodeXmlBytes(bytes: Uint8Array): string {
  return decodeSmartText(bytes).text
}

export function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/gu, (match, entity: string) => {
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

export function localXmlName(name: string): string {
  const colon = name.indexOf(':')
  return colon >= 0 ? name.slice(colon + 1) : name
}

export interface SimpleXmlNode {
  readonly tag: string
  readonly rawTag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly children: (SimpleXmlNode | string)[]
  readonly truncated?: boolean | undefined
}

function parseXmlAttrMap(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu
  let match: RegExpExecArray | null
  while ((match = pattern.exec(attrSource)) !== null) {
    const key = match[1]!
    const value = decodeXmlEntities(match[2] ?? match[3] ?? '')
    attrs[key] = value
    const local = localXmlName(key)
    if (local !== key && !(local in attrs)) {
      attrs[local] = value
    }
  }
  return attrs
}

/**
 * Advances past a `<!...>` declaration (DOCTYPE / ENTITY / ATTLIST) while tracking
 * nested `[...]` subsets and quotes so entities are never resolved (XXE / billion laughs safe).
 * `lt` must point at the opening `<` of `<!`.
 */
export function skipXmlDeclaration(xml: string, lt: number): number {
  const len = xml.length
  let pos = lt + 2
  let bracketDepth = 0
  let quote: string | undefined
  while (pos < len) {
    const ch = xml[pos]!
    if (quote !== undefined) {
      if (ch === quote) quote = undefined
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '[') {
      bracketDepth++
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth--
    } else if (ch === '>' && bracketDepth === 0) {
      return pos + 1
    }
    pos++
  }
  return pos
}

/**
 * Lightweight zero-dependency XML tree parser for OOXML documents (DOCX/PPTX).
 * Ignores XML declarations, DOCTYPE (XXE-safe), processing instructions, and comments.
 * Enforces strict node-count and depth limits against XML bombs.
 */
export function parseXmlTree(
  xml: string,
  options?: { maxNodes?: number; maxDepth?: number },
): SimpleXmlNode | undefined {
  const maxNodes = options?.maxNodes ?? DEFAULT_MAX_XML_NODES
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_XML_DEPTH
  const root: SimpleXmlNode = { tag: '#root', rawTag: '#root', attrs: {}, children: [] }
  const stack: SimpleXmlNode[] = [root]
  let nodeCount = 0
  let truncated = false
  let i = 0
  const len = xml.length

  while (i < len) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) {
      if (i < len) {
        const text = decodeXmlEntities(xml.slice(i))
        if (text !== '') stack[stack.length - 1]!.children.push(text)
      }
      break
    }
    if (lt > i) {
      const text = decodeXmlEntities(xml.slice(i, lt))
      if (text !== '') stack[stack.length - 1]!.children.push(text)
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9)
      if (end < 0) break
      const cdata = xml.slice(lt + 9, end)
      if (cdata !== '') stack[stack.length - 1]!.children.push(cdata)
      i = end + 3
      continue
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2)
      if (end < 0) break
      i = end + 2
      continue
    }
    if (xml.startsWith('<!', lt)) {
      i = skipXmlDeclaration(xml, lt)
      continue
    }

    // Find closing '>' respecting attribute quotes.
    let gt = lt + 1
    let quote: string | undefined
    while (gt < len) {
      const ch = xml[gt]!
      if (quote !== undefined) {
        if (ch === quote) quote = undefined
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      gt++
    }
    if (gt >= len) break

    const rawInside = xml.slice(lt + 1, gt).trim()
    i = gt + 1
    if (rawInside === '') continue

    if (rawInside.startsWith('/')) {
      const closeName = localXmlName(rawInside.slice(1).trim())
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s]!.tag === closeName) {
          stack.length = s
          break
        }
      }
      continue
    }

    const selfClosing = rawInside.endsWith('/')
    const body = selfClosing ? rawInside.slice(0, -1).trim() : rawInside
    const spaceIdx = body.search(/[\s\t\r\n]/u)
    const rawTag = spaceIdx >= 0 ? body.slice(0, spaceIdx) : body
    const attrStr = spaceIdx >= 0 ? body.slice(spaceIdx + 1) : ''
    const tag = localXmlName(rawTag)

    if (nodeCount >= maxNodes) {
      truncated = true
      break
    }
    nodeCount++

    const node: SimpleXmlNode = {
      tag,
      rawTag,
      attrs: attrStr === '' ? {} : parseXmlAttrMap(attrStr),
      children: [],
    }
    stack[stack.length - 1]!.children.push(node)
    if (!selfClosing) {
      if (stack.length < maxDepth) {
        stack.push(node)
      } else {
        truncated = true
      }
    }
  }

  for (const child of root.children) {
    if (typeof child !== 'string') {
      return truncated ? { ...child, truncated: true } : child
    }
  }
  return undefined
}

export function xmlElementChildren(node: SimpleXmlNode, tag?: string): SimpleXmlNode[] {
  const out: SimpleXmlNode[] = []
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (tag === undefined || child.tag === tag) out.push(child)
  }
  return out
}

export function xmlFirstChild(node: SimpleXmlNode, tag: string): SimpleXmlNode | undefined {
  for (const child of node.children) {
    if (typeof child !== 'string' && child.tag === tag) return child
  }
  return undefined
}

export function xmlAllDescendants(node: SimpleXmlNode, tag: string, out: SimpleXmlNode[] = []): SimpleXmlNode[] {
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (child.tag === tag) out.push(child)
    xmlAllDescendants(child, tag, out)
  }
  return out
}

export function xmlTextContent(node: SimpleXmlNode): string {
  let out = ''
  for (const child of node.children) {
    if (typeof child === 'string') out += child
    else out += xmlTextContent(child)
  }
  return out
}

export function safeExternalHref(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') {
      return parsed.href
    }
  } catch {
    // Reject relative or invalid URLs in offline documents.
  }
  return undefined
}

export function detectSafeRasterImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/bmp' | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  return undefined
}
