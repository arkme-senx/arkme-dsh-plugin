// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import {
  decodeSmartText,
  decodeXmlBytes,
  detectSafeRasterImageMime,
  hasOle2Magic,
  parseXmlTree,
  parseZipDirectory,
  readZipEntryBytes,
  resolvePackageTarget,
  safeExternalHref,
  xmlAllDescendants,
  xmlElementChildren,
  xmlFirstChild,
  xmlTextContent,
  ZipArchiveError,
  type SimpleXmlNode,
  type ZipCentralEntry,
} from './ooxml-zip.js'

export type RichFilePreviewKind =
  | 'pdf'
  | 'text-code'
  | 'docx'
  | 'pptx'
  | 'zip'
  | 'svg'
  | 'legacy-office'
  | 'unsupported-archive'

export const RICH_AUTO_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024
export const RICH_MAX_INPUT_BYTES = 30 * 1024 * 1024
export const TEXT_CODE_MAX_INPUT_BYTES = 5 * 1024 * 1024
export const SVG_MAX_INPUT_BYTES = 5 * 1024 * 1024

const MAX_DOCX_XML_ENTRIES = 1_024
const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
const MAX_DOCX_IMAGES = 40
const MAX_DOCX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_DOCX_CHARS = 2_000_000
const MAX_PPTX_SLIDES = 200
const MAX_PPTX_IMAGES = 60
const MAX_PPTX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_ZIP_PREVIEW_ENTRIES = 2_000
const MAX_ZIP_EXTRACT_BYTES = 25 * 1024 * 1024
const MAX_TEXT_PREVIEW_LINES = 20_000
const MAX_TEXT_PREVIEW_CHARS = 2_000_000

export type RichPreviewErrorCode =
  | 'encrypted'
  | 'legacy-office'
  | 'unsupported-archive'
  | 'too-large'
  | 'binary-file'
  | 'invalid-format'
  | 'unsupported-compression'
  | 'parse-failed'

export class RichPreviewError extends Error {
  readonly code: RichPreviewErrorCode

  constructor(code: RichPreviewErrorCode, message: string) {
    super(message)
    this.name = 'RichPreviewError'
    this.code = code
  }
}

const TEXT_CODE_EXTENSIONS: Readonly<Record<string, string>> = {
  txt: 'plain',
  log: 'log',
  json: 'json',
  jsonl: 'json',
  ndjson: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  plist: 'xml',
  toml: 'toml',
  ini: 'ini',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',
  properties: 'ini',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  ps1: 'shell',
  bat: 'shell',
  py: 'python',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  go: 'go',
  rs: 'rust',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  java: 'java',
  c: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  h: 'c',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'css',
  less: 'css',
  vue: 'html',
  svelte: 'html',
  diff: 'diff',
  patch: 'diff',
  gradle: 'groovy',
  cmake: 'cmake',
  dockerfile: 'shell',
  ics: 'plain',
  rtf: 'plain',
}

const TEXT_CODE_BASENAMES: Readonly<Record<string, string>> = {
  dockerfile: 'shell',
  makefile: 'shell',
  procfile: 'ini',
  '.gitignore': 'plain',
  '.env': 'ini',
  '.editorconfig': 'ini',
  '.npmrc': 'ini',
  license: 'plain',
  readme: 'plain',
}

const LEGACY_OFFICE_EXTS = new Set(['doc', 'ppt'])
const UNSUPPORTED_ARCHIVE_EXTS = new Set(['rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'])

function extractExtension(fileName: string): string | undefined {
  const base = fileName.trim().split('/').pop() ?? ''
  const match = /\.([A-Za-z0-9]+)$/u.exec(base)
  return match?.[1]?.toLowerCase()
}

export function detectCodeLanguage(fileName: string, mimeType = ''): string {
  const ext = extractExtension(fileName)
  if (ext !== undefined && Object.hasOwn(TEXT_CODE_EXTENSIONS, ext)) {
    return TEXT_CODE_EXTENSIONS[ext]!
  }
  const base = (fileName.trim().split('/').pop() ?? '').toLowerCase()
  if (Object.hasOwn(TEXT_CODE_BASENAMES, base)) {
    return TEXT_CODE_BASENAMES[base]!
  }
  const mime = mimeType.trim().toLowerCase()
  if (mime.includes('json')) return 'json'
  if (mime.includes('yaml')) return 'yaml'
  if (mime.includes('xml')) return 'xml'
  if (mime.includes('html')) return 'html'
  if (mime.includes('css')) return 'css'
  if (mime.includes('javascript')) return 'javascript'
  return 'plain'
}

export function classifyRichPreviewFile(fileName: string, mimeType = ''): RichFilePreviewKind | undefined {
  const ext = extractExtension(fileName)
  const base = (fileName.trim().split('/').pop() ?? '').toLowerCase()
  // Markdown and spreadsheets keep their dedicated viewers.
  if (ext === 'md' || ext === 'markdown' || ext === 'xlsx' || ext === 'xlsm' || ext === 'csv' || ext === 'tsv' || ext === 'xls') {
    return undefined
  }
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx') return 'docx'
  if (ext === 'pptx') return 'pptx'
  if (ext === 'zip') return 'zip'
  if (ext === 'svg') return 'svg'
  if (ext !== undefined && LEGACY_OFFICE_EXTS.has(ext)) return 'legacy-office'
  if (ext !== undefined && UNSUPPORTED_ARCHIVE_EXTS.has(ext)) return 'unsupported-archive'
  if (ext !== undefined && Object.hasOwn(TEXT_CODE_EXTENSIONS, ext)) return 'text-code'
  if (ext === undefined && Object.hasOwn(TEXT_CODE_BASENAMES, base)) return 'text-code'

  const mime = mimeType.trim().toLowerCase()
  if (ext === undefined) {
    if (mime === 'application/pdf') return 'pdf'
    if (mime.includes('wordprocessingml')) return 'docx'
    if (mime.includes('presentationml')) return 'pptx'
    if (mime === 'application/zip' || mime === 'application/x-zip-compressed') return 'zip'
    if (mime === 'image/svg+xml') return 'svg'
    if (mime === 'application/msword' || mime === 'application/vnd.ms-powerpoint') return 'legacy-office'
    if (/rar|7z|x-tar|gzip|bzip2|xz/u.test(mime)) return 'unsupported-archive'
    if (mime === 'text/plain' || mime === 'application/json' || mime === 'application/xml' || mime === 'text/xml' || mime === 'text/yaml' || mime === 'application/x-yaml') {
      return 'text-code'
    }
  }
  return undefined
}

export function maxInputBytesForRichKind(kind: RichFilePreviewKind): number {
  if (kind === 'text-code') return TEXT_CODE_MAX_INPUT_BYTES
  if (kind === 'svg') return SVG_MAX_INPUT_BYTES
  return RICH_MAX_INPUT_BYTES
}

export function canInlineRichPreviewFile(fileName: string, mimeType = '', size = 0): boolean {
  const kind = classifyRichPreviewFile(fileName, mimeType)
  if (kind === undefined || kind === 'legacy-office' || kind === 'unsupported-archive') return false
  return size <= maxInputBytesForRichKind(kind)
}

export function shouldAutoDownloadRichPreview(fileName: string, mimeType = '', size = 0): boolean {
  if (!canInlineRichPreviewFile(fileName, mimeType, size)) return false
  return size <= RICH_AUTO_DOWNLOAD_MAX_BYTES
}

export function richPreviewUnsupportedHint(fileName: string, mimeType = '', size = 0): string | undefined {
  const kind = classifyRichPreviewFile(fileName, mimeType)
  if (kind === undefined) return undefined
  if (kind === 'legacy-office') {
    const ext = extractExtension(fileName)
    const label = ext ? `.${ext}` : '旧版 Office'
    return `旧版 ${label} 二进制格式暂不支持客户端内嵌预览，请点击「打开」使用本机应用查看或「另存为」`
  }
  if (kind === 'unsupported-archive') {
    const ext = extractExtension(fileName)
    const label = ext ? `.${ext}` : '该压缩包'
    return `${label} 格式暂不支持客户端内嵌预览，请点击「打开」使用本机应用解压或「另存为」`
  }
  const limit = maxInputBytesForRichKind(kind)
  if (size > limit) {
    const mb = Math.round(limit / (1024 * 1024))
    return `文件超过 ${mb} MB 安全预览上限，请点击「打开」使用本机应用查看或「另存为」`
  }
  return undefined
}

// ============================================================================
// PDF Validation
// ============================================================================

export function validatePdfBuffer(buffer: ArrayBuffer): Uint8Array {
  if (buffer.byteLength > RICH_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', 'PDF 超过 30 MB 安全预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  const scanLimit = Math.min(bytes.length, 1024)
  let found = false
  for (let i = 0; i + 5 <= scanLimit; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
      found = true
      break
    }
  }
  if (!found) {
    throw new RichPreviewError('invalid-format', '文件不是有效的 PDF 文档，可能已损坏或扩展名不匹配')
  }
  return bytes
}

// ============================================================================
// Safe Static SVG Validation (ONLY for <img src="blob:..."> rendering)
// ============================================================================

export function validateSvgBuffer(buffer: ArrayBuffer): Uint8Array {
  if (buffer.byteLength > SVG_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', 'SVG 超过 5 MB 安全预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  const sample = decodeSmartText(bytes.subarray(0, Math.min(bytes.length, 4096))).text.toLowerCase()
  if (!sample.includes('<svg')) {
    throw new RichPreviewError('invalid-format', '文件不是有效的 SVG 矢量图')
  }
  return bytes
}

// ============================================================================
// Text & Code Parser (UTF-8 / UTF-16 / GB18030 + Optional JSON Pretty-Print)
// ============================================================================

export interface ParsedTextCodeDocument {
  readonly kind: 'text-code'
  readonly text: string
  readonly lines: readonly string[]
  readonly totalLines: number
  readonly truncated: boolean
  readonly encoding: 'UTF-8' | 'UTF-16' | 'GB18030'
  readonly language: string
  readonly prettyJson?: string | undefined
  readonly canFormatJson: boolean
}

function looksLikeBinary(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return false
  }
  const sampleLen = Math.min(bytes.length, 4096)
  if (sampleLen === 0) return false
  let nulCount = 0
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) nulCount++
  }
  return nulCount > Math.max(2, sampleLen * 0.01)
}

/**
 * Token-preserving JSON pretty-printer: validates JSON syntax first, then formats
 * punctuation/indentation without converting numeric literals to IEEE-754 Numbers
 * (prevents silent corruption of 64-bit integers such as 9223372036854775807) and
 * strictly enforces both character and line-count preview budgets.
 */
function formatJsonPreservingTokens(
  source: string,
  maxChars: number,
  maxLines: number,
): string | undefined {
  try {
    JSON.parse(source)
  } catch {
    return undefined
  }
  const parts: string[] = []
  let outLen = 0
  let lineCount = 1
  let depth = 0
  let i = 0
  const n = source.length

  const push = (chunk: string): boolean => {
    outLen += chunk.length
    if (outLen > maxChars) return false
    parts.push(chunk)
    return true
  }
  const pushNewline = (): boolean => {
    lineCount += 1
    if (lineCount > maxLines) return false
    return push(`\n${'  '.repeat(depth)}`)
  }
  const skipWs = (idx: number): number => {
    let k = idx
    while (k < n) {
      const ch = source.charCodeAt(k)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) k += 1
      else break
    }
    return k
  }

  i = skipWs(0)
  while (i < n) {
    const ch = source[i]!
    if (ch === '"') {
      const start = i
      i += 1
      while (i < n) {
        const c = source[i]!
        if (c === '\\') { i += 2; continue }
        if (c === '"') { i += 1; break }
        i += 1
      }
      if (!push(source.slice(start, i))) return undefined
      i = skipWs(i)
      continue
    }
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']'
      const nextIdx = skipWs(i + 1)
      if (nextIdx < n && source[nextIdx] === close) {
        if (!push(ch + close)) return undefined
        i = skipWs(nextIdx + 1)
        continue
      }
      if (!push(ch)) return undefined
      depth += 1
      if (!pushNewline()) return undefined
      i = nextIdx
      continue
    }
    if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1)
      if (!pushNewline()) return undefined
      if (!push(ch)) return undefined
      i = skipWs(i + 1)
      continue
    }
    if (ch === ',') {
      if (!push(',')) return undefined
      if (!pushNewline()) return undefined
      i = skipWs(i + 1)
      continue
    }
    if (ch === ':') {
      if (!push(': ')) return undefined
      i = skipWs(i + 1)
      continue
    }
    const start = i
    while (i < n) {
      const c = source[i]!
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ',' || c === '}' || c === ']' || c === ':' || c === '{' || c === '[') break
      i += 1
    }
    if (i === start) return undefined
    if (!push(source.slice(start, i))) return undefined
    i = skipWs(i)
  }
  return parts.join('')
}

export function parseTextCodeBuffer(buffer: ArrayBuffer, fileName: string, mimeType = ''): ParsedTextCodeDocument {
  if (buffer.byteLength > TEXT_CODE_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', '文本/代码文件超过 5 MB 预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  if (looksLikeBinary(bytes)) {
    throw new RichPreviewError('binary-file', '检测到二进制文件内容，无法以纯文本预览，请使用本机应用打开')
  }
  const { text: decoded, encoding } = decodeSmartText(bytes)
  const normalized = decoded.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
  const language = detectCodeLanguage(fileName, mimeType)

  let truncated = false
  let text = normalized
  if (text.length > MAX_TEXT_PREVIEW_CHARS) {
    text = text.slice(0, MAX_TEXT_PREVIEW_CHARS)
    truncated = true
  }
  const allLines = text.split('\n')
  const totalLines = normalized.split('\n').length
  let lines = allLines
  if (allLines.length > MAX_TEXT_PREVIEW_LINES) {
    lines = allLines.slice(0, MAX_TEXT_PREVIEW_LINES)
    text = lines.join('\n')
    truncated = true
  }

  let prettyJson: string | undefined
  if (language === 'json' && !truncated && normalized.length <= 2 * 1024 * 1024) {
    prettyJson = formatJsonPreservingTokens(normalized, MAX_TEXT_PREVIEW_CHARS, MAX_TEXT_PREVIEW_LINES)
  }

  return {
    kind: 'text-code',
    text,
    lines,
    totalLines,
    truncated,
    encoding,
    language,
    prettyJson,
    canFormatJson: prettyJson !== undefined,
  }
}

// ============================================================================
// OOXML Shared Helpers (Relationships + Embedded Images)
// ============================================================================

export interface RichTextRun {
  readonly text: string
  readonly bold?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly strike?: boolean | undefined
  readonly code?: boolean | undefined
  readonly color?: string | undefined
  readonly href?: string | undefined
}

export interface RichTableCell {
  readonly runs: readonly RichTextRun[]
  readonly text: string
  readonly colSpan: number
  readonly rowSpan: number
  readonly isHeader?: boolean | undefined
}

export interface RichTable {
  readonly rows: readonly (readonly RichTableCell[])[]
}

export interface RichEmbeddedImage {
  readonly id: string
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/bmp'
  readonly bytes: Uint8Array
  readonly alt: string
}

interface PackageRelationship {
  readonly target: string
  readonly external: boolean
  readonly type: string
}

function parseRelationshipsXml(xml: string): { rels: Map<string, PackageRelationship>; truncated: boolean } {
  const rels = new Map<string, PackageRelationship>()
  const root = parseXmlTree(xml, { maxNodes: 8_000 })
  if (!root) return { rels, truncated: false }
  for (const rel of xmlAllDescendants(root, 'Relationship')) {
    const id = rel.attrs['Id']
    const target = rel.attrs['Target']
    if (!id || !target) continue
    rels.set(id, {
      target,
      external: (rel.attrs['TargetMode'] ?? '').toLowerCase() === 'external',
      type: rel.attrs['Type'] ?? '',
    })
  }
  return { rels, truncated: root.truncated === true }
}

function normalizeHexColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const clean = raw.trim().replace(/^#/u, '')
  if (!/^[0-9a-fA-F]{6}$/u.test(clean)) return undefined
  const lower = clean.toLowerCase()
  if (lower === '000000' || lower === 'ffffff' || lower === 'auto') return undefined
  return `#${clean}`
}

function resolveOoxmlEntry(
  byLowerPath: ReadonlyMap<string, ZipCentralEntry>,
  baseDir: string,
  target: string,
  fallbackPrefix?: string,
): ZipCentralEntry | undefined {
  const direct = resolvePackageTarget(baseDir, target)
  if (direct !== undefined) {
    const found = byLowerPath.get(direct.toLowerCase())
    if (found) return found
  }
  if (fallbackPrefix !== undefined) {
    const prefixed = resolvePackageTarget(fallbackPrefix, target)
    if (prefixed !== undefined) {
      const found = byLowerPath.get(prefixed.toLowerCase())
      if (found) return found
    }
  }
  const bare = resolvePackageTarget('', target)
  return bare !== undefined ? byLowerPath.get(bare.toLowerCase()) : undefined
}

function mapZipError(error: unknown, fallbackMessage: string): RichPreviewError {
  if (error instanceof RichPreviewError) return error
  if (error instanceof ZipArchiveError) {
    if (error.code === 'encrypted') return new RichPreviewError('encrypted', error.message)
    if (error.code === 'too-large') return new RichPreviewError('too-large', error.message)
    if (error.code === 'unsupported-compression') return new RichPreviewError('unsupported-compression', error.message)
    return new RichPreviewError('invalid-format', error.message)
  }
  return new RichPreviewError('parse-failed', fallbackMessage)
}

// ============================================================================
// DOCX Parser (Zero-Dep OOXML word/document.xml)
// ============================================================================

export type DocxBlock =
  | { readonly type: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly runs: readonly RichTextRun[]; readonly text: string }
  | { readonly type: 'paragraph'; readonly runs: readonly RichTextRun[]; readonly text: string; readonly align?: 'left' | 'center' | 'right' | undefined }
  | { readonly type: 'list-item'; readonly ordered: boolean; readonly level: number; readonly runs: readonly RichTextRun[]; readonly text: string }
  | { readonly type: 'table'; readonly table: RichTable }
  | { readonly type: 'image'; readonly imageId: string; readonly alt: string }

export interface ParsedDocxDocument {
  readonly kind: 'docx'
  readonly blocks: readonly DocxBlock[]
  readonly images: ReadonlyMap<string, RichEmbeddedImage>
  readonly plainText: string
  readonly truncated: boolean
}

function parseWordStyles(xml: string): { headingLevels: Map<string, number>; truncated: boolean } {
  const headingLevels = new Map<string, number>()
  const root = parseXmlTree(xml, { maxNodes: 20_000 })
  if (!root) return { headingLevels, truncated: false }
  for (const style of xmlAllDescendants(root, 'style')) {
    const id = style.attrs['styleId']
    if (!id) continue
    const nameNode = xmlFirstChild(style, 'name')
    const nameVal = (nameNode?.attrs['val'] ?? '').toLowerCase()
    const pPr = xmlFirstChild(style, 'pPr')
    const outlineLvl = pPr ? xmlFirstChild(pPr, 'outlineLvl') : undefined
    if (outlineLvl?.attrs['val'] !== undefined) {
      const parsed = Number.parseInt(outlineLvl.attrs['val'], 10)
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 5) {
        headingLevels.set(id, parsed + 1)
        continue
      }
    }
    const headingMatch = /^(?:heading|标题)\s*([1-6])$/u.exec(nameVal)
    if (headingMatch) {
      headingLevels.set(id, Number.parseInt(headingMatch[1]!, 10))
    } else if (nameVal === 'title') {
      headingLevels.set(id, 1)
    } else if (nameVal === 'subtitle') {
      headingLevels.set(id, 2)
    }
  }
  return { headingLevels, truncated: root.truncated === true }
}

function parseWordNumbering(xml: string): { orderedNumIds: Set<string>; truncated: boolean } {
  const orderedNumIds = new Set<string>()
  const root = parseXmlTree(xml, { maxNodes: 20_000 })
  if (!root) return { orderedNumIds, truncated: false }
  const abstractOrdered = new Set<string>()
  for (const abs of xmlAllDescendants(root, 'abstractNum')) {
    const absId = abs.attrs['abstractNumId']
    if (!absId) continue
    const lvl0 = xmlElementChildren(abs, 'lvl').find(l => l.attrs['ilvl'] === '0') ?? xmlFirstChild(abs, 'lvl')
    const fmt = lvl0 ? xmlFirstChild(lvl0, 'numFmt')?.attrs['val']?.toLowerCase() : undefined
    if (fmt && fmt !== 'bullet' && fmt !== 'none') {
      abstractOrdered.add(absId)
    }
  }
  for (const num of xmlAllDescendants(root, 'num')) {
    const numId = num.attrs['numId']
    const absRef = xmlFirstChild(num, 'abstractNumId')?.attrs['val']
    if (numId && absRef && abstractOrdered.has(absRef)) {
      orderedNumIds.add(numId)
    }
  }
  return { orderedNumIds, truncated: root.truncated === true }
}

function extractWordRunText(runNode: SimpleXmlNode): string {
  let out = ''
  for (const child of runNode.children) {
    if (typeof child === 'string') continue
    if (child.tag === 't' || child.tag === 'delText' || child.tag === 'instrText') {
      if (child.tag === 't') out += xmlTextContent(child)
    } else if (child.tag === 'tab') {
      out += '\t'
    } else if (child.tag === 'br' || child.tag === 'cr') {
      out += '\n'
    }
  }
  return out
}

function extractWordBlipEmbedIds(node: SimpleXmlNode): Array<{ rId: string; alt: string }> {
  const found: Array<{ rId: string; alt: string }> = []
  for (const drawing of xmlAllDescendants(node, 'drawing')) {
    const docPr = xmlAllDescendants(drawing, 'docPr')[0]
    const alt = docPr?.attrs['descr'] || docPr?.attrs['title'] || docPr?.attrs['name'] || '内嵌图片'
    for (const blip of xmlAllDescendants(drawing, 'blip')) {
      const rId = blip.attrs['r:embed'] ?? blip.attrs['embed']
      if (rId) found.push({ rId, alt })
    }
  }
  for (const pict of xmlAllDescendants(node, 'pict')) {
    for (const imagedata of xmlAllDescendants(pict, 'imagedata')) {
      const rId = imagedata.attrs['r:id'] ?? imagedata.attrs['id']
      if (rId) found.push({ rId, alt: imagedata.attrs['title'] || '内嵌图片' })
    }
  }
  return found
}

function parseWordParagraphRuns(
  pNode: SimpleXmlNode,
  rels: ReadonlyMap<string, PackageRelationship>,
): { runs: RichTextRun[]; imageRefs: Array<{ rId: string; alt: string }> } {
  const runs: RichTextRun[] = []
  const imageRefs: Array<{ rId: string; alt: string }> = []

  const appendRun = (rNode: SimpleXmlNode, href?: string) => {
    for (const img of extractWordBlipEmbedIds(rNode)) imageRefs.push(img)
    const text = extractWordRunText(rNode)
    if (text === '') return
    const rPr = xmlFirstChild(rNode, 'rPr')
    const hasFlag = (tag: string): boolean => {
      if (!rPr) return false
      const child = xmlFirstChild(rPr, tag)
      if (!child) return false
      const val = child.attrs['val']?.toLowerCase()
      return val !== '0' && val !== 'false' && val !== 'none'
    }
    const fontName = rPr ? (xmlFirstChild(rPr, 'rFonts')?.attrs['ascii'] ?? '').toLowerCase() : ''
    const isCode = /consolas|courier|menlo|monaco|fira code|jetbrains/u.test(fontName)
    const color = rPr ? normalizeHexColor(xmlFirstChild(rPr, 'color')?.attrs['val']) : undefined
    runs.push({
      text,
      bold: hasFlag('b') || undefined,
      italic: hasFlag('i') || undefined,
      underline: hasFlag('u') || undefined,
      strike: hasFlag('strike') || hasFlag('dstrike') || undefined,
      code: isCode || undefined,
      color,
      href,
    })
  }

  for (const child of pNode.children) {
    if (typeof child === 'string') continue
    if (child.tag === 'r') {
      appendRun(child)
    } else if (child.tag === 'hyperlink') {
      const rId = child.attrs['r:id'] ?? child.attrs['id']
      const rel = rId ? rels.get(rId) : undefined
      const href = rel?.external ? safeExternalHref(rel.target) : undefined
      for (const inner of xmlElementChildren(child, 'r')) {
        appendRun(inner, href)
      }
    } else if (child.tag === 'smartTag' || child.tag === 'sdt' || child.tag === 'ins') {
      for (const inner of xmlAllDescendants(child, 'r')) {
        appendRun(inner)
      }
    }
  }
  return { runs, imageRefs }
}

function parseWordTable(
  tblNode: SimpleXmlNode,
  rels: ReadonlyMap<string, PackageRelationship>,
): RichTable {
  const trNodes = xmlElementChildren(tblNode, 'tr').slice(0, 500)
  interface WorkingCell {
    runs: RichTextRun[]
    text: string
    colSpan: number
    rowSpan: number
    isHeader: boolean
    mergedIntoAbove: boolean
  }
  const grid: WorkingCell[][] = []
  const activeColOrigin = new Map<number, WorkingCell>()

  for (let rowIdx = 0; rowIdx < trNodes.length; rowIdx++) {
    const tr = trNodes[rowIdx]!
    const trPr = xmlFirstChild(tr, 'trPr')
    const isHeaderRow = rowIdx === 0 || (trPr !== undefined && xmlFirstChild(trPr, 'tblHeader') !== undefined)
    const rowCells: WorkingCell[] = []
    let colCursor = 0

    for (const tc of xmlElementChildren(tr, 'tc').slice(0, 80)) {
      const tcPr = xmlFirstChild(tc, 'tcPr')
      const spanRaw = tcPr ? xmlFirstChild(tcPr, 'gridSpan')?.attrs['val'] : undefined
      const colSpan = Math.max(1, Math.min(40, Number.parseInt(spanRaw ?? '1', 10) || 1))
      const vMergeNode = tcPr ? xmlFirstChild(tcPr, 'vMerge') : undefined
      const vMergeVal = vMergeNode?.attrs['val']?.toLowerCase()
      const isContinue = vMergeNode !== undefined && vMergeVal !== 'restart'

      if (isContinue) {
        const origin = activeColOrigin.get(colCursor)
        if (origin) origin.rowSpan += 1
        colCursor += colSpan
        continue
      }

      const cellRuns: RichTextRun[] = []
      const pNodes = xmlElementChildren(tc, 'p')
      for (let pIdx = 0; pIdx < pNodes.length; pIdx++) {
        const { runs } = parseWordParagraphRuns(pNodes[pIdx]!, rels)
        if (pIdx > 0 && cellRuns.length > 0 && runs.length > 0) {
          cellRuns.push({ text: '\n' })
        }
        cellRuns.push(...runs)
      }
      const cellText = cellRuns.map(r => r.text).join('')
      const working: WorkingCell = {
        runs: cellRuns,
        text: cellText,
        colSpan,
        rowSpan: 1,
        isHeader: isHeaderRow,
        mergedIntoAbove: false,
      }
      rowCells.push(working)
      for (let c = 0; c < colSpan; c++) {
        if (vMergeNode !== undefined && vMergeVal === 'restart') {
          activeColOrigin.set(colCursor + c, working)
        } else {
          activeColOrigin.delete(colCursor + c)
        }
      }
      colCursor += colSpan
    }
    grid.push(rowCells)
  }

  return {
    rows: grid.map(row => row.map(cell => ({
      runs: cell.runs,
      text: cell.text,
      colSpan: cell.colSpan,
      rowSpan: cell.rowSpan,
      isHeader: cell.isHeader || undefined,
    }))),
  }
}

export async function parseDocxBuffer(buffer: ArrayBuffer, signal?: AbortSignal): Promise<ParsedDocxDocument> {
  if (buffer.byteLength > RICH_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', 'Word 文档超过 30 MB 安全预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  if (hasOle2Magic(bytes)) {
    throw new RichPreviewError('encrypted', '该 Word 文档已加密或为旧版 .doc 格式，暂不支持内嵌预览，请使用本机应用打开')
  }

  try {
    const zip = parseZipDirectory(bytes, { maxEntries: MAX_DOCX_XML_ENTRIES, allowEncryptedEntries: false })
    let remainingBudget = MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES
    const readTextPart = async (entry: ZipCentralEntry | undefined): Promise<string | undefined> => {
      if (!entry) return undefined
      if (remainingBudget <= 0) {
        throw new RichPreviewError('too-large', 'Word 文档解压后超出安全预览上限，请使用本机应用打开')
      }
      const data = await readZipEntryBytes(bytes, entry, remainingBudget, signal)
      remainingBudget = Math.max(0, remainingBudget - data.byteLength)
      return decodeXmlBytes(data)
    }

    const docEntry = zip.byLowerPath.get('word/document.xml')
    if (!docEntry) {
      throw new RichPreviewError('invalid-format', 'Word 文档缺少正文内容（word/document.xml），请使用本机应用打开')
    }
    const docXml = await readTextPart(docEntry)
    const relsXml = await readTextPart(zip.byLowerPath.get('word/_rels/document.xml.rels'))
    const stylesXml = await readTextPart(zip.byLowerPath.get('word/styles.xml'))
    const numXml = await readTextPart(zip.byLowerPath.get('word/numbering.xml'))
    if (!docXml) {
      throw new RichPreviewError('invalid-format', '无法读取 Word 正文内容')
    }

    const relsParsed = relsXml ? parseRelationshipsXml(relsXml) : { rels: new Map<string, PackageRelationship>(), truncated: false }
    const stylesParsed = stylesXml ? parseWordStyles(stylesXml) : { headingLevels: new Map<string, number>(), truncated: false }
    const numParsed = numXml ? parseWordNumbering(numXml) : { orderedNumIds: new Set<string>(), truncated: false }
    const rels = relsParsed.rels
    const headingStyles = stylesParsed.headingLevels
    const orderedNums = numParsed.orderedNumIds
    const docTree = parseXmlTree(docXml)
    const body = docTree ? xmlFirstChild(docTree, 'body') : undefined
    if (!body) {
      throw new RichPreviewError('invalid-format', 'Word 文档结构不完整，请使用本机应用打开')
    }

    const blocks: DocxBlock[] = []
    const images = new Map<string, RichEmbeddedImage>()
    const attemptedEntries = new Map<string, string | null>()
    const plainChunks: string[] = []
    let totalChars = 0
    let totalImageBytes = 0
    let imageAttempts = 0
    let truncated = Boolean(docTree?.truncated || relsParsed.truncated || stylesParsed.truncated || numParsed.truncated)

    const loadImage = async (rId: string, alt: string): Promise<string | undefined> => {
      if (images.has(rId)) return rId
      if (images.size >= MAX_DOCX_IMAGES || totalImageBytes >= MAX_DOCX_IMAGE_BYTES || imageAttempts >= MAX_DOCX_IMAGES * 3) return undefined
      const rel = rels.get(rId)
      if (!rel || rel.external) return undefined
      const entry = resolveOoxmlEntry(zip.byLowerPath, 'word', rel.target, 'word')
      if (!entry) return undefined
      const entryKey = entry.path.toLowerCase()
      const cached = attemptedEntries.get(entryKey)
      if (cached !== undefined) return cached ?? undefined
      imageAttempts += 1
      const budget = Math.min(remainingBudget, MAX_DOCX_IMAGE_BYTES - totalImageBytes)
      if (budget <= 0 || entry.uncompressedSize > budget) {
        attemptedEntries.set(entryKey, null)
        return undefined
      }
      try {
        const imgBytes = await readZipEntryBytes(bytes, entry, budget, signal)
        // Always charge cumulative decompression & image budgets regardless of raster validation.
        remainingBudget = Math.max(0, remainingBudget - imgBytes.byteLength)
        totalImageBytes = Math.min(MAX_DOCX_IMAGE_BYTES, totalImageBytes + imgBytes.byteLength)
        const mime = detectSafeRasterImageMime(imgBytes)
        if (!mime) {
          attemptedEntries.set(entryKey, null)
          return undefined
        }
        images.set(rId, { id: rId, mimeType: mime, bytes: imgBytes, alt })
        attemptedEntries.set(entryKey, rId)
        return rId
      } catch (err) {
        if (signal?.aborted) throw err
        // Conservatively charge the full authorized budget so spoofed ZIP directory sizes
        // cannot bypass cumulative decompression caps across distinct image paths.
        remainingBudget = Math.max(0, remainingBudget - budget)
        totalImageBytes = Math.min(MAX_DOCX_IMAGE_BYTES, totalImageBytes + budget)
        attemptedEntries.set(entryKey, null)
        return undefined
      }
    }

    for (const child of body.children) {
      if (typeof child === 'string') continue
      if (totalChars >= MAX_DOCX_CHARS) {
        truncated = true
        break
      }
      if (child.tag === 'p') {
        const { runs, imageRefs } = parseWordParagraphRuns(child, rels)
        for (const ref of imageRefs) {
          const id = await loadImage(ref.rId, ref.alt)
          if (id) blocks.push({ type: 'image', imageId: id, alt: ref.alt })
        }
        const text = runs.map(r => r.text).join('')
        if (text.trim() === '') continue
        totalChars += text.length
        plainChunks.push(text)

        const pPr = xmlFirstChild(child, 'pPr')
        const styleId = pPr ? xmlFirstChild(pPr, 'pStyle')?.attrs['val'] : undefined
        const outlineLvl = pPr ? xmlFirstChild(pPr, 'outlineLvl')?.attrs['val'] : undefined
        const jcVal = pPr ? xmlFirstChild(pPr, 'jc')?.attrs['val']?.toLowerCase() : undefined
        const align: 'left' | 'center' | 'right' | undefined =
          jcVal === 'center' ? 'center' : jcVal === 'right' || jcVal === 'end' ? 'right' : undefined

        let headingLevel: number | undefined
        if (outlineLvl !== undefined) {
          const parsed = Number.parseInt(outlineLvl, 10)
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 5) headingLevel = parsed + 1
        }
        if (headingLevel === undefined && styleId !== undefined) {
          headingLevel = headingStyles.get(styleId)
          if (headingLevel === undefined) {
            const match = /^(?:heading|h)\s*([1-6])$/iu.exec(styleId)
            if (match) headingLevel = Number.parseInt(match[1]!, 10)
          }
        }

        const numPr = pPr ? xmlFirstChild(pPr, 'numPr') : undefined
        if (headingLevel !== undefined) {
          const clamped = Math.max(1, Math.min(6, headingLevel)) as 1 | 2 | 3 | 4 | 5 | 6
          blocks.push({ type: 'heading', level: clamped, runs, text })
        } else if (numPr !== undefined) {
          const ilvl = Math.max(0, Math.min(4, Number.parseInt(xmlFirstChild(numPr, 'ilvl')?.attrs['val'] ?? '0', 10) || 0))
          const numId = xmlFirstChild(numPr, 'numId')?.attrs['val'] ?? ''
          blocks.push({ type: 'list-item', ordered: orderedNums.has(numId), level: ilvl, runs, text })
        } else {
          blocks.push({ type: 'paragraph', runs, text, align })
        }
      } else if (child.tag === 'tbl') {
        const table = parseWordTable(child, rels)
        if (table.rows.length > 0) {
          blocks.push({ type: 'table', table })
          for (const row of table.rows) {
            const line = row.map(c => c.text.replace(/\s+/gu, ' ').trim()).join('\t')
            totalChars += line.length
            plainChunks.push(line)
          }
        }
      }
    }

    return {
      kind: 'docx',
      blocks,
      images,
      plainText: plainChunks.join('\n'),
      truncated,
    }
  } catch (error) {
    throw mapZipError(error, 'Word 文档解析失败，请使用本机应用打开')
  }
}

// ============================================================================
// PPTX Parser (Zero-Dep OOXML Light Slide Deck Preview)
// ============================================================================

export type PptxSlideBlock =
  | { readonly type: 'paragraph'; readonly runs: readonly RichTextRun[]; readonly text: string; readonly bullet?: boolean; readonly level: number }
  | { readonly type: 'table'; readonly table: RichTable }
  | { readonly type: 'image'; readonly imageId: string; readonly alt: string }

export interface ParsedPptxSlide {
  readonly index: number
  readonly title: string
  readonly blocks: readonly PptxSlideBlock[]
  readonly notes: string
}

export interface ParsedPptxDocument {
  readonly kind: 'pptx'
  readonly slides: readonly ParsedPptxSlide[]
  readonly totalSlides: number
  readonly images: ReadonlyMap<string, RichEmbeddedImage>
  readonly plainText: string
  readonly truncated: boolean
}

function extractDrawingParagraphRuns(pNode: SimpleXmlNode, rels: ReadonlyMap<string, PackageRelationship>): RichTextRun[] {
  const runs: RichTextRun[] = []
  for (const child of pNode.children) {
    if (typeof child === 'string') continue
    if (child.tag === 'r' || child.tag === 'fld') {
      const tNode = xmlFirstChild(child, 't')
      const text = tNode ? xmlTextContent(tNode) : ''
      if (text === '') continue
      const rPr = xmlFirstChild(child, 'rPr')
      const hlink = rPr ? xmlFirstChild(rPr, 'hlinkClick') : undefined
      const hlinkId = hlink?.attrs['r:id'] ?? hlink?.attrs['id']
      const rel = hlinkId ? rels.get(hlinkId) : undefined
      const href = rel?.external ? safeExternalHref(rel.target) : undefined
      const solidFill = rPr ? xmlFirstChild(rPr, 'solidFill') : undefined
      const srgbClr = solidFill ? xmlFirstChild(solidFill, 'srgbClr')?.attrs['val'] : undefined
      runs.push({
        text,
        bold: rPr?.attrs['b'] === '1' || rPr?.attrs['b'] === 'true' || undefined,
        italic: rPr?.attrs['i'] === '1' || rPr?.attrs['i'] === 'true' || undefined,
        underline: rPr?.attrs['u'] && rPr.attrs['u'] !== 'none' ? true : undefined,
        strike: rPr?.attrs['strike'] && rPr.attrs['strike'] !== 'noStrike' ? true : undefined,
        color: normalizeHexColor(srgbClr),
        href,
      })
    } else if (child.tag === 'br') {
      runs.push({ text: '\n' })
    }
  }
  return runs
}

function parseDrawingTable(tblNode: SimpleXmlNode, rels: ReadonlyMap<string, PackageRelationship>): RichTable {
  const rows: RichTableCell[][] = []
  const trNodes = xmlElementChildren(tblNode, 'tr').slice(0, 100)
  for (let rIdx = 0; rIdx < trNodes.length; rIdx++) {
    const tr = trNodes[rIdx]!
    const rowCells: RichTableCell[] = []
    for (const tc of xmlElementChildren(tr, 'tc').slice(0, 40)) {
      if (tc.attrs['hMerge'] === '1' || tc.attrs['vMerge'] === '1') continue
      const colSpan = Math.max(1, Math.min(20, Number.parseInt(tc.attrs['gridSpan'] ?? '1', 10) || 1))
      const rowSpan = Math.max(1, Math.min(20, Number.parseInt(tc.attrs['rowSpan'] ?? '1', 10) || 1))
      const txBody = xmlFirstChild(tc, 'txBody')
      const runs: RichTextRun[] = []
      if (txBody) {
        const pNodes = xmlElementChildren(txBody, 'p')
        for (let pIdx = 0; pIdx < pNodes.length; pIdx++) {
          const pRuns = extractDrawingParagraphRuns(pNodes[pIdx]!, rels)
          if (pIdx > 0 && runs.length > 0 && pRuns.length > 0) runs.push({ text: '\n' })
          runs.push(...pRuns)
        }
      }
      rowCells.push({
        runs,
        text: runs.map(r => r.text).join(''),
        colSpan,
        rowSpan,
        isHeader: rIdx === 0 || undefined,
      })
    }
    if (rowCells.length > 0) rows.push(rowCells)
  }
  return { rows }
}

export async function parsePptxBuffer(buffer: ArrayBuffer, signal?: AbortSignal): Promise<ParsedPptxDocument> {
  if (buffer.byteLength > RICH_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', 'PPT 文档超过 30 MB 安全预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  if (hasOle2Magic(bytes)) {
    throw new RichPreviewError('encrypted', '该 PPT 文档已加密或为旧版 .ppt 格式，暂不支持内嵌预览，请使用本机应用打开')
  }

  try {
    const zip = parseZipDirectory(bytes, { maxEntries: 2_048, allowEncryptedEntries: false })
    let remainingBudget = MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES
    const readTextPart = async (entry: ZipCentralEntry | undefined): Promise<string | undefined> => {
      if (!entry) return undefined
      if (remainingBudget <= 0) {
        throw new RichPreviewError('too-large', 'PPT 文档解压后超出安全预览上限，请使用本机应用打开')
      }
      const data = await readZipEntryBytes(bytes, entry, remainingBudget, signal)
      remainingBudget = Math.max(0, remainingBudget - data.byteLength)
      return decodeXmlBytes(data)
    }

    const presXml = await readTextPart(zip.byLowerPath.get('ppt/presentation.xml'))
    const presRelsXml = await readTextPart(zip.byLowerPath.get('ppt/_rels/presentation.xml.rels'))
    const presRelsParsed = presRelsXml ? parseRelationshipsXml(presRelsXml) : { rels: new Map<string, PackageRelationship>(), truncated: false }
    const presRels = presRelsParsed.rels

    let auxTruncated = presRelsParsed.truncated
    const slideEntries: ZipCentralEntry[] = []
    if (presXml) {
      const presTree = parseXmlTree(presXml, { maxNodes: 15_000 })
      if (presTree?.truncated) auxTruncated = true
      if (presTree) {
        for (const sldId of xmlAllDescendants(presTree, 'sldId')) {
          const rId = sldId.attrs['r:id'] ?? sldId.attrs['id']
          const rel = rId ? presRels.get(rId) : undefined
          if (!rel || rel.external) continue
          const entry = resolveOoxmlEntry(zip.byLowerPath, 'ppt', rel.target, 'ppt')
          if (entry) slideEntries.push(entry)
        }
      }
    }
    if (slideEntries.length === 0) {
      // Fallback: numeric sort of ppt/slides/slideN.xml
      const fallback = zip.entries
        .filter(e => !e.isDirectory && /^ppt\/slides\/slide\d+\.xml$/iu.test(e.path))
        .sort((a, b) => {
          const na = Number.parseInt(/slide(\d+)\.xml$/iu.exec(a.path)?.[1] ?? '0', 10)
          const nb = Number.parseInt(/slide(\d+)\.xml$/iu.exec(b.path)?.[1] ?? '0', 10)
          return na - nb
        })
      slideEntries.push(...fallback)
    }
    if (slideEntries.length === 0) {
      throw new RichPreviewError('invalid-format', 'PPT 中未找到可预览的幻灯片内容，请使用本机应用打开')
    }

    const totalSlides = slideEntries.length
    const truncatedBySlideCount = totalSlides > MAX_PPTX_SLIDES
    const slidesToParse = slideEntries.slice(0, MAX_PPTX_SLIDES)
    const slides: ParsedPptxSlide[] = []
    const images = new Map<string, RichEmbeddedImage>()
    const attemptedImageEntries = new Set<string>()
    const plainChunks: string[] = []
    let totalChars = 0
    let totalImageBytes = 0
    let imageAttempts = 0
    let truncated = truncatedBySlideCount || auxTruncated

    for (let sIdx = 0; sIdx < slidesToParse.length; sIdx++) {
      signal?.throwIfAborted()
      if (totalChars >= MAX_DOCX_CHARS) {
        truncated = true
        break
      }
      const slideEntry = slidesToParse[sIdx]!
      const slideXml = await readTextPart(slideEntry)
      if (!slideXml) continue
      const slashIdx = slideEntry.path.lastIndexOf('/')
      const slideDir = slashIdx >= 0 ? slideEntry.path.slice(0, slashIdx) : 'ppt/slides'
      const slideFileName = slashIdx >= 0 ? slideEntry.path.slice(slashIdx + 1) : slideEntry.path
      const slideRelsPath = `${slideDir}/_rels/${slideFileName}.rels`.toLowerCase()
      const slideRelsXml = await readTextPart(zip.byLowerPath.get(slideRelsPath))
      const slideRelsParsed = slideRelsXml ? parseRelationshipsXml(slideRelsXml) : { rels: new Map<string, PackageRelationship>(), truncated: false }
      const slideRels = slideRelsParsed.rels
      if (slideRelsParsed.truncated) truncated = true

      const tree = parseXmlTree(slideXml, { maxNodes: 30_000 })
      if (tree?.truncated) truncated = true
      let title = ''
      const blocks: PptxSlideBlock[] = []

      if (tree) {
        const spTree = xmlAllDescendants(tree, 'spTree')[0] ?? tree
        for (const child of spTree.children) {
          if (typeof child === 'string') continue
          if (child.tag === 'sp') {
            const nvSpPr = xmlFirstChild(child, 'nvSpPr')
            const nvPr = nvSpPr ? xmlFirstChild(nvSpPr, 'nvPr') : undefined
            const phType = nvPr ? xmlFirstChild(nvPr, 'ph')?.attrs['type']?.toLowerCase() : undefined
            const isTitlePlaceholder = phType === 'title' || phType === 'ctrtitle'
            const txBody = xmlFirstChild(child, 'txBody')
            if (!txBody) continue
            for (const pNode of xmlElementChildren(txBody, 'p')) {
              const runs = extractDrawingParagraphRuns(pNode, slideRels)
              const text = runs.map(r => r.text).join('').trim()
              if (text === '') continue
              totalChars += text.length
              if (isTitlePlaceholder && title === '') {
                title = text
                continue
              }
              const pPr = xmlFirstChild(pNode, 'pPr')
              const lvl = Math.max(0, Math.min(4, Number.parseInt(pPr?.attrs['lvl'] ?? '0', 10) || 0))
              const hasExplicitNoBullet = pPr ? xmlFirstChild(pPr, 'buNone') !== undefined : false
              const bullet = !hasExplicitNoBullet && (lvl > 0 || (pPr !== undefined && (xmlFirstChild(pPr, 'buChar') !== undefined || xmlFirstChild(pPr, 'buAutoNum') !== undefined)))
              blocks.push({ type: 'paragraph', runs, text, bullet, level: lvl })
            }
          } else if (child.tag === 'graphicFrame') {
            for (const tbl of xmlAllDescendants(child, 'tbl')) {
              const table = parseDrawingTable(tbl, slideRels)
              if (table.rows.length > 0) blocks.push({ type: 'table', table })
            }
          } else if (child.tag === 'pic') {
            const cNvPr = xmlAllDescendants(child, 'cNvPr')[0]
            const alt = cNvPr?.attrs['descr'] || cNvPr?.attrs['name'] || '幻灯片图片'
            const blip = xmlAllDescendants(child, 'blip')[0]
            const rId = blip?.attrs['r:embed'] ?? blip?.attrs['embed']
            if (rId && images.size < MAX_PPTX_IMAGES && totalImageBytes < MAX_PPTX_IMAGE_BYTES) {
              const rel = slideRels.get(rId)
              if (rel && !rel.external) {
                const imgEntry = resolveOoxmlEntry(zip.byLowerPath, slideDir, rel.target, 'ppt')
                if (imgEntry) {
                  const key = imgEntry.path.toLowerCase()
                  if (!images.has(key) && !attemptedImageEntries.has(key) && imageAttempts < MAX_PPTX_IMAGES * 3) {
                    attemptedImageEntries.add(key)
                    imageAttempts += 1
                    const budget = Math.min(remainingBudget, MAX_PPTX_IMAGE_BYTES - totalImageBytes)
                    if (budget > 0 && imgEntry.uncompressedSize <= budget) {
                      try {
                        const imgBytes = await readZipEntryBytes(bytes, imgEntry, budget, signal)
                        remainingBudget = Math.max(0, remainingBudget - imgBytes.byteLength)
                        totalImageBytes = Math.min(MAX_PPTX_IMAGE_BYTES, totalImageBytes + imgBytes.byteLength)
                        const mime = detectSafeRasterImageMime(imgBytes)
                        if (mime) {
                          images.set(key, { id: key, mimeType: mime, bytes: imgBytes, alt })
                        }
                      } catch (err) {
                        if (signal?.aborted) throw err
                        remainingBudget = Math.max(0, remainingBudget - budget)
                        totalImageBytes = Math.min(MAX_PPTX_IMAGE_BYTES, totalImageBytes + budget)
                      }
                    }
                  }
                  if (images.has(key)) {
                    blocks.push({ type: 'image', imageId: key, alt })
                  }
                }
              }
            }
          }
        }
      }

      // Parse optional speaker notes for this slide.
      let notes = ''
      for (const rel of slideRels.values()) {
        if (!rel.external && rel.type.toLowerCase().includes('notesslide')) {
          const notesEntry = resolveOoxmlEntry(zip.byLowerPath, slideDir, rel.target, 'ppt')
          const notesXml = await readTextPart(notesEntry)
          if (notesXml) {
            const notesTree = parseXmlTree(notesXml, { maxNodes: 10_000 })
            if (notesTree?.truncated) truncated = true
            if (notesTree) {
              const parts: string[] = []
              for (const sp of xmlAllDescendants(notesTree, 'sp')) {
                const phType = xmlAllDescendants(sp, 'ph')[0]?.attrs['type']?.toLowerCase()
                if (phType === 'sldnum' || phType === 'ftr' || phType === 'dt' || phType === 'hdr') continue
                const txBody = xmlFirstChild(sp, 'txBody')
                if (!txBody) continue
                for (const p of xmlElementChildren(txBody, 'p')) {
                  const t = extractDrawingParagraphRuns(p, new Map()).map(r => r.text).join('').trim()
                  if (t !== '') parts.push(t)
                }
              }
              notes = parts.join('\n')
            }
          }
          break
        }
      }

      slides.push({
        index: sIdx + 1,
        title: title || `第 ${sIdx + 1} 页`,
        blocks,
        notes,
      })
      const slidePlain = [
        `[${sIdx + 1}] ${title || `第 ${sIdx + 1} 页`}`,
        ...blocks.map(b => b.type === 'paragraph' ? b.text : b.type === 'table' ? b.table.rows.map(r => r.map(c => c.text).join('\t')).join('\n') : ''),
        notes ? `备注：${notes}` : '',
      ].filter(Boolean).join('\n')
      plainChunks.push(slidePlain)
    }

    return {
      kind: 'pptx',
      slides,
      totalSlides,
      images,
      plainText: plainChunks.join('\n\n'),
      truncated,
    }
  } catch (error) {
    throw mapZipError(error, 'PPT 文档解析失败，请使用本机应用打开')
  }
}

// ============================================================================
// ZIP Archive Browser (Directory Tree + Bounded Single-Entry Preview Extract)
// ============================================================================

export interface ZipArchiveItem {
  readonly path: string
  readonly name: string
  readonly parentDir: string
  readonly depth: number
  readonly isDirectory: boolean
  readonly encrypted: boolean
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly entry: ZipCentralEntry
  readonly previewable: boolean
}

export interface ParsedZipArchive {
  readonly kind: 'zip'
  readonly items: readonly ZipArchiveItem[]
  readonly fileCount: number
  readonly totalEntries: number
  readonly totalUncompressedBytes: number
  readonly hasEncryptedEntries: boolean
  readonly truncated: boolean
  readonly rawBytes: Uint8Array
}

export function isZipInnerFilePreviewable(fileName: string, uncompressedSize: number, encrypted: boolean): boolean {
  if (encrypted || uncompressedSize > MAX_ZIP_EXTRACT_BYTES) return false
  const ext = extractExtension(fileName)
  if (ext === undefined) {
    return classifyRichPreviewFile(fileName) === 'text-code'
  }
  // Strictly 1-level: forbid recursive .zip inside .zip.
  if (ext === 'zip' || UNSUPPORTED_ARCHIVE_EXTS.has(ext)) return false
  if (ext === 'xlsx' || ext === 'xlsm' || ext === 'csv' || ext === 'tsv') {
    return uncompressedSize <= RICH_MAX_INPUT_BYTES
  }
  if (ext === 'md' || ext === 'markdown') {
    return uncompressedSize <= 2 * 1024 * 1024
  }
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'mp3', 'm4a', 'wav', 'ogg', 'oga', 'flac', 'aac', 'opus'].includes(ext)) {
    return uncompressedSize <= RICH_MAX_INPUT_BYTES
  }
  return canInlineRichPreviewFile(fileName, '', uncompressedSize)
}

export function parseZipArchiveBuffer(buffer: ArrayBuffer): ParsedZipArchive {
  if (buffer.byteLength > RICH_MAX_INPUT_BYTES) {
    throw new RichPreviewError('too-large', '压缩包超过 30 MB 安全预览上限，请使用本机应用打开')
  }
  const bytes = new Uint8Array(buffer)
  try {
    const dir = parseZipDirectory(bytes, {
      maxEntries: MAX_ZIP_PREVIEW_ENTRIES,
      allowEncryptedEntries: true,
      truncateBeyondMaxEntries: true,
    })

    const items: ZipArchiveItem[] = []
    let totalUncompressedBytes = 0
    let fileCount = 0

    for (const entry of dir.entries) {
      // Hide macOS Finder resource-fork metadata noise (__MACOSX/._*).
      if (entry.path === '__MACOSX' || entry.path.startsWith('__MACOSX/')) continue
      const segments = entry.path.split('/')
      const name = segments[segments.length - 1] ?? entry.path
      const parentDir = segments.length > 1 ? segments.slice(0, -1).join('/') : ''
      if (!entry.isDirectory) {
        fileCount += 1
        totalUncompressedBytes += entry.uncompressedSize
      }
      items.push({
        path: entry.path,
        name,
        parentDir,
        depth: Math.max(0, segments.length - 1),
        isDirectory: entry.isDirectory,
        encrypted: entry.encrypted,
        compressedSize: entry.compressedSize,
        uncompressedSize: entry.uncompressedSize,
        entry,
        previewable: !entry.isDirectory && isZipInnerFilePreviewable(name, entry.uncompressedSize, entry.encrypted),
      })
    }

    items.sort((a, b) => {
      if (a.parentDir === b.parentDir && a.isDirectory !== b.isDirectory) {
        return a.isDirectory ? -1 : 1
      }
      return a.path.localeCompare(b.path, 'zh-Hans-CN')
    })

    return {
      kind: 'zip',
      items,
      fileCount,
      totalEntries: dir.totalEntries,
      totalUncompressedBytes,
      hasEncryptedEntries: dir.hasEncryptedEntries,
      truncated: dir.truncated,
      rawBytes: bytes,
    }
  } catch (error) {
    throw mapZipError(error, '压缩包目录解析失败，请使用本机应用打开')
  }
}

export async function extractZipArchiveItemBytes(
  archive: ParsedZipArchive,
  item: ZipArchiveItem,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (item.isDirectory) {
    throw new RichPreviewError('invalid-format', '无法预览文件夹条目')
  }
  const ext = extractExtension(item.name)
  if (ext === 'zip') {
    throw new RichPreviewError('unsupported-archive', '为防止嵌套压缩炸弹，暂不支持在压缩包内继续展开子压缩包，请使用本机应用打开')
  }
  try {
    return await readZipEntryBytes(archive.rawBytes, item.entry, MAX_ZIP_EXTRACT_BYTES, signal)
  } catch (error) {
    throw mapZipError(error, '提取压缩包内文件失败，请使用本机应用打开')
  }
}
