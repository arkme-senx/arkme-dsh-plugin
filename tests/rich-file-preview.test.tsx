import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { deflateRawSync } from 'node:zlib'
import { inflateRawBounded, parseXmlTree } from '../src/client/ooxml-zip.js'
import { ArkmeFileViewer, arkmeCanPreviewFile } from '../src/client/ArkmeFileViewer.js'
import { ArkmeMediaAccessContext } from '../src/client/media-access.js'
import { ArkmeSdk } from '../src/sdk/index.js'
import { arkmeCanInlineLocalFile } from '../src/file-transfer-contract.js'
import {
  canInlineRichPreviewFile,
  classifyRichPreviewFile,
  extractZipArchiveItemBytes,
  parseDocxBuffer,
  parsePptxBuffer,
  parseTextCodeBuffer,
  parseZipArchiveBuffer,
  RICH_AUTO_DOWNLOAD_MAX_BYTES,
  RICH_MAX_INPUT_BYTES,
  RichPreviewError,
  richPreviewUnsupportedHint,
  shouldAutoDownloadRichPreview,
  TEXT_CODE_MAX_INPUT_BYTES,
  validatePdfBuffer,
  validateSvgBuffer,
} from '../src/client/rich-file-preview.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))
vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: ReactNode) => children,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

interface ZipBuilderEntry {
  name: string | Uint8Array
  data: Uint8Array
  method?: 0 | 8
  flags?: number
  spoofUncompressedSize?: number
}

function buildTestZip(entries: ZipBuilderEntry[]): ArrayBuffer {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = typeof entry.name === 'string' ? encoder.encode(entry.name) : entry.name
    const method = entry.method ?? 8
    const flags = entry.flags ?? (typeof entry.name === 'string' ? 0x0800 : 0)
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data

    const local = new Uint8Array(30 + nameBytes.length + compressed.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    const declaredUncompressed = entry.spoofUncompressedSize ?? entry.data.length
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, declaredUncompressed, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(compressed, 30 + nameBytes.length)
    localParts.push(local)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, declaredUncompressed, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.length
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const total = offset + centralSize + eocd.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of localParts) { out.set(p, pos); pos += p.length }
  for (const p of centralParts) { out.set(p, pos); pos += p.length }
  out.set(eocd, pos)
  return out.buffer
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

function buildSampleDocx(): ArrayBuffer {
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
</w:styles>`

  const numbering = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/docs" TargetMode="External"/>
  <Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>
  <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/bad.svg"/>
</Relationships>`

  const document = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE foo [<!ENTITY xxe "blocked">]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>2026 Q4 复盘报告</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:b/><w:color w:val="C0392B"/></w:rPr><w:t>重点结论：</w:t></w:r>
      <w:hyperlink r:id="rId1"><w:r><w:t>查看外链</w:t></w:r></w:hyperlink>
      <w:hyperlink r:id="rIdBad"><w:r><w:t>危险链接</w:t></w:r></w:hyperlink>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
      <w:r><w:t>第一条编号任务</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:docPr descr="示例图"/><a:blip r:embed="rIdImg"/></w:drawing></w:r>
      <w:r><w:drawing><wp:docPr descr="恶意SVG"/><a:blip r:embed="rIdSvg"/></w:drawing></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并表头</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>华东</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>120 万</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>150 万</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`

  return buildTestZip([
    { name: 'word/document.xml', data: utf8(document) },
    { name: 'word/_rels/document.xml.rels', data: utf8(rels) },
    { name: 'word/styles.xml', data: utf8(styles) },
    { name: 'word/numbering.xml', data: utf8(numbering) },
    { name: 'word/media/logo.png', data: TINY_PNG, method: 0 },
    { name: 'word/media/bad.svg', data: utf8('<svg><script>alert(1)</script></svg>'), method: 0 },
  ])
}

function buildSamplePptx(): ArrayBuffer {
  const presentation = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId1"/>
  </p:sldIdLst>
</p:presentation>`

  const presRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="slides/slide2.xml"/>
  <Relationship Id="rId2" Target="slides/slide1.xml"/>
</Relationships>`

  const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>第一页封面</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:txBody><a:p><a:pPr lvl="0"/><a:r><a:rPr b="1"/><a:t>零依赖轻量浏览</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:pic><p:nvPicPr><p:cNvPr descr="架构图"/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdPic"/></p:blipFill></p:pic>
  </p:spTree></p:cSld>
</p:sld>`

  const slide1Rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
  <Relationship Id="rIdPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/chart.png"/>
</Relationships>`

  const notes1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>讲稿：开场介绍多格式预览收益</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`

  const slide2 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>第二页数据</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>格式</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>体积增量</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>PDF</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>0 KB</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`

  return buildTestZip([
    { name: 'ppt/presentation.xml', data: utf8(presentation) },
    { name: 'ppt/_rels/presentation.xml.rels', data: utf8(presRels) },
    { name: 'ppt/slides/slide1.xml', data: utf8(slide1) },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: utf8(slide1Rels) },
    { name: 'ppt/notesSlides/notesSlide1.xml', data: utf8(notes1) },
    { name: 'ppt/media/chart.png', data: TINY_PNG, method: 0 },
    { name: 'ppt/slides/slide2.xml', data: utf8(slide2) },
  ])
}

describe('multi-format rich file classification & policy', () => {
  it('classifies PDF, text/code, DOCX, PPTX, ZIP, SVG and legacy/unsupported formats accurately', () => {
    expect(classifyRichPreviewFile('manual.pdf')).toBe('pdf')
    expect(classifyRichPreviewFile('notes.txt')).toBe('text-code')
    expect(classifyRichPreviewFile('config.json')).toBe('text-code')
    expect(classifyRichPreviewFile('deploy.yaml')).toBe('text-code')
    expect(classifyRichPreviewFile('Dockerfile')).toBe('text-code')
    expect(classifyRichPreviewFile('Makefile')).toBe('text-code')
    expect(classifyRichPreviewFile('spec.docx')).toBe('docx')
    expect(classifyRichPreviewFile('deck.pptx')).toBe('pptx')
    expect(classifyRichPreviewFile('bundle.zip')).toBe('zip')
    expect(classifyRichPreviewFile('diagram.svg')).toBe('svg')
    expect(classifyRichPreviewFile('old.doc')).toBe('legacy-office')
    expect(classifyRichPreviewFile('old.ppt')).toBe('legacy-office')
    expect(classifyRichPreviewFile('pack.rar')).toBe('unsupported-archive')
    expect(classifyRichPreviewFile('pack.7z')).toBe('unsupported-archive')
    expect(classifyRichPreviewFile('readme.md')).toBeUndefined()
    expect(classifyRichPreviewFile('sheet.xlsx')).toBeUndefined()
  })

  it('enforces size limits, auto-download boundaries, and audio gap fixes', () => {
    expect(canInlineRichPreviewFile('a.pdf', 'application/pdf', RICH_AUTO_DOWNLOAD_MAX_BYTES)).toBe(true)
    expect(shouldAutoDownloadRichPreview('a.pdf', 'application/pdf', RICH_AUTO_DOWNLOAD_MAX_BYTES)).toBe(true)
    expect(canInlineRichPreviewFile('a.pdf', 'application/pdf', 25 * 1024 * 1024)).toBe(true)
    expect(shouldAutoDownloadRichPreview('a.pdf', 'application/pdf', 25 * 1024 * 1024)).toBe(false)
    expect(canInlineRichPreviewFile('a.pdf', 'application/pdf', RICH_MAX_INPUT_BYTES + 1)).toBe(false)
    expect(richPreviewUnsupportedHint('a.pdf', 'application/pdf', RICH_MAX_INPUT_BYTES + 1)).toContain('30 MB')

    expect(canInlineRichPreviewFile('big.log', 'text/plain', TEXT_CODE_MAX_INPUT_BYTES)).toBe(true)
    expect(canInlineRichPreviewFile('big.log', 'text/plain', TEXT_CODE_MAX_INPUT_BYTES + 1)).toBe(false)
    expect(richPreviewUnsupportedHint('big.log', 'text/plain', TEXT_CODE_MAX_INPUT_BYTES + 1)).toContain('5 MB')

    expect(richPreviewUnsupportedHint('old.doc', '', 1024)).toContain('.doc')
    expect(richPreviewUnsupportedHint('old.ppt', '', 1024)).toContain('.ppt')
    expect(richPreviewUnsupportedHint('bundle.rar', '', 1024)).toContain('.rar')

    expect(arkmeCanInlineLocalFile('audio/flac', 'track.flac')).toBe(true)
    expect(arkmeCanInlineLocalFile('audio/aac', 'voice.aac')).toBe(true)
    expect(arkmeCanInlineLocalFile('audio/opus', 'clip.opus')).toBe(true)
    expect(arkmeCanInlineLocalFile('application/octet-stream', 'track.flac')).toBe(true)
  })
})

describe('PDF, SVG, and Text/Code parsers', () => {
  it('validates %PDF- header and rejects HTML spoofed as PDF', () => {
    const valid = utf8('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF')
    expect(validatePdfBuffer(valid.buffer).byteLength).toBe(valid.byteLength)

    const html = utf8('<html><script>alert(1)</script></html>')
    expect(() => validatePdfBuffer(html.buffer)).toThrow(RichPreviewError)
  })

  it('validates SVG safely and rejects non-SVG payloads', () => {
    const svg = utf8('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>')
    expect(validateSvgBuffer(svg.buffer).byteLength).toBe(svg.byteLength)
    expect(() => validateSvgBuffer(utf8('<html></html>').buffer)).toThrow(RichPreviewError)
  })

  it('decodes UTF-8 BOM, GB18030 Chinese, formats JSON preserving 64-bit integers and line limits, and blocks binary files', () => {
    const bomJson = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('{"id":9223372036854775807,"amount":1.00,"name":"即我","items":[1,2]}')])
    const doc = parseTextCodeBuffer(bomJson.buffer, 'data.json', 'application/json')
    expect(doc.encoding).toBe('UTF-8')
    expect(doc.language).toBe('json')
    expect(doc.canFormatJson).toBe(true)
    expect(doc.prettyJson).toContain('\n  "name": "即我"')
    expect(doc.prettyJson).toContain('9223372036854775807')
    expect(doc.prettyJson).toContain('1.00')

    // Single-line JSON array whose formatted line count exceeds MAX_TEXT_PREVIEW_LINES disables prettyJson
    const hugeArray = utf8(`[${Array.from({ length: 20_050 }, () => '0').join(',')}]`)
    const hugeDoc = parseTextCodeBuffer(hugeArray.buffer, 'huge.json', 'application/json')
    expect(hugeDoc.canFormatJson).toBe(false)

    // GB18030 for "中文测试" = D6 D0 CE C4 B2 E2 CA D4
    const gbBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4])
    const gbDoc = parseTextCodeBuffer(gbBytes.buffer, 'notes.txt', 'text/plain')
    expect(gbDoc.encoding).toBe('GB18030')
    expect(gbDoc.text).toBe('中文测试')

    const binary = new Uint8Array([0x00, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x04])
    expect(() => parseTextCodeBuffer(binary.buffer, 'dump.txt')).toThrow(RichPreviewError)
  })
})

describe('DOCX and PPTX zero-dep OOXML parsers', () => {
  it('parses DOCX headings, styled runs, safe links, lists, colspan/rowspan tables, and raster images while ignoring SVG & javascript: links', async () => {
    const doc = await parseDocxBuffer(buildSampleDocx())
    expect(doc.blocks[0]).toMatchObject({ type: 'heading', level: 1, text: '2026 Q4 复盘报告' })

    const para = doc.blocks.find(b => b.type === 'paragraph')
    expect(para?.type).toBe('paragraph')
    if (para?.type === 'paragraph') {
      expect(para.runs[0]).toMatchObject({ text: '重点结论：', bold: true, color: '#C0392B' })
      expect(para.runs[1]).toMatchObject({ text: '查看外链', href: 'https://example.com/docs' })
      expect(para.runs[2]).toMatchObject({ text: '危险链接' })
      expect(para.runs[2]?.href).toBeUndefined()
    }

    expect(doc.blocks.some(b => b.type === 'list-item' && b.ordered && b.text === '第一条编号任务')).toBe(true)
    expect(doc.images.size).toBe(1)
    expect(doc.images.get('rIdImg')?.mimeType).toBe('image/png')
    expect(doc.images.has('rIdSvg')).toBe(false)

    const tableBlock = doc.blocks.find(b => b.type === 'table')
    expect(tableBlock?.type).toBe('table')
    if (tableBlock?.type === 'table') {
      expect(tableBlock.table.rows[0]?.[0]?.colSpan).toBe(2)
      expect(tableBlock.table.rows[1]?.[0]?.rowSpan).toBe(2)
      expect(tableBlock.table.rows[1]?.[0]?.text).toBe('华东')
    }
  })

  it('rejects OLE2 encrypted DOCX/PPTX cleanly', async () => {
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    await expect(parseDocxBuffer(ole2.buffer)).rejects.toMatchObject({ code: 'encrypted' })
    await expect(parsePptxBuffer(ole2.buffer)).rejects.toMatchObject({ code: 'encrypted' })
  })

  it('parses PPTX slide order from presentation.xml even when reversed relative to slideN filenames, plus tables, safe images, and speaker notes', async () => {
    const doc = await parsePptxBuffer(buildSamplePptx())
    expect(doc.slides).toHaveLength(2)
    expect(doc.slides[0]?.title).toBe('第一页封面')
    expect(doc.slides[0]?.notes).toContain('开场介绍多格式预览收益')
    expect(doc.images.size).toBe(1)
    expect(doc.slides[1]?.title).toBe('第二页数据')
    expect(doc.slides[1]?.blocks.some(b => b.type === 'table')).toBe(true)

    // Explicitly verify presentation.xml r:id order overrides slide1/slide2 filename order
    const reversedPres = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rIdSecond"/><p:sldId id="257" r:id="rIdFirst"/></p:sldIdLst>
</p:presentation>`
    const reversedRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdFirst" Target="slides/slide1.xml"/>
  <Relationship Id="rIdSecond" Target="slides/slide2.xml"/>
</Relationships>`
    const s1 = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>文件名1应排第二</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    const s2 = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>文件名2应排第一</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    const reversedPptx = buildTestZip([
      { name: 'ppt/presentation.xml', data: utf8(reversedPres) },
      { name: 'ppt/_rels/presentation.xml.rels', data: utf8(reversedRels) },
      { name: 'ppt/slides/slide1.xml', data: utf8(s1) },
      { name: 'ppt/slides/slide2.xml', data: utf8(s2) },
    ])
    const reversedDoc = await parsePptxBuffer(reversedPptx)
    expect(reversedDoc.slides.map(s => s.title)).toEqual(['文件名2应排第一', '文件名1应排第二'])
  })

  it('rejects aborted multi-chunk inflate promptly without hanging and enforces cumulative DOCX decompression budget', async () => {
    const largePayload = new Uint8Array(2 * 1024 * 1024).fill(0x41)
    const compressed = new Uint8Array(deflateRawSync(largePayload))
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(inflateRawBounded(compressed, 4 * 1024 * 1024, controller.signal)).rejects.toThrow('cancelled')

    // Cumulative > 64 MB across 4 individually < 25 MB DOCX XML parts must fail with too-large
    const pad20MB = 'a'.repeat(20 * 1024 * 1024)
    const xmlDoc = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${pad20MB}</w:t></w:r></w:p></w:body></w:document>`
    const xmlRels = `<Relationships><!--${pad20MB}--></Relationships>`
    const xmlStyles = `<w:styles><!--${pad20MB}--></w:styles>`
    const xmlNum = `<w:numbering><!--${pad20MB}--></w:numbering>`
    const hugeBudgetDocx = buildTestZip([
      { name: 'word/document.xml', data: utf8(xmlDoc) },
      { name: 'word/_rels/document.xml.rels', data: utf8(xmlRels) },
      { name: 'word/styles.xml', data: utf8(xmlStyles) },
      { name: 'word/numbering.xml', data: utf8(xmlNum) },
    ])
    await expect(parseDocxBuffer(hugeBudgetDocx)).rejects.toMatchObject({ code: 'too-large' })
  })

  it('caches rejected embedded images, deducts decompression budget, and propagates XML node truncation', async () => {
    // 1. Mid-stream abort during multi-chunk inflate must settle promptly without deadlock
    const bigPayload = new Uint8Array(4 * 1024 * 1024)
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xff
    const bigCompressed = new Uint8Array(deflateRawSync(bigPayload))
    const midCtrl = new AbortController()
    const timer = setTimeout(() => midCtrl.abort(new Error('mid-abort')), 1)
    try {
      await expect(inflateRawBounded(bigCompressed, 8 * 1024 * 1024, midCtrl.signal)).rejects.toThrow()
    } finally {
      clearTimeout(timer)
    }

    // 2. Repeated references to a 5 MB non-raster entry only inflate once and charge remainingBudget
    const fakeMedia = new Uint8Array(5 * 1024 * 1024).fill(0x58) // not a valid PNG/JPEG
    const refs = Array.from({ length: 15 }, (_, idx) => `<Relationship Id="rIdBad${idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/not-image.bin"/>`).join('')
    const drawings = Array.from({ length: 15 }, (_, idx) => `<w:p><w:r><w:drawing><a:blip r:embed="rIdBad${idx}"/></w:drawing></w:r></w:p>`).join('')
    const repeatDocx = buildTestZip([
      { name: 'word/document.xml', data: utf8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>${drawings}<w:p><w:r><w:t>尾部正常文本</w:t></w:r></w:p></w:body></w:document>`) },
      { name: 'word/_rels/document.xml.rels', data: utf8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${refs}</Relationships>`) },
      { name: 'word/media/not-image.bin', data: fakeMedia },
    ])
    const parsedRepeat = await parseDocxBuffer(repeatDocx)
    expect(parsedRepeat.images.size).toBe(0)
    expect(parsedRepeat.plainText).toContain('尾部正常文本')

    // 3. XML exceeding maxNodes explicitly marks root truncated=true
    const tinyTree = parseXmlTree('<root><a>1</a><b>2</b><c>3</c><d>4</d></root>', { maxNodes: 3 })
    expect(tinyTree?.truncated).toBe(true)

    // 4. Spoofed uncompressedSize=1 image bomb (> 10 MB DOCX image budget) exhausts image budget immediately across distinct paths
    const bombPayload = new Uint8Array(11 * 1024 * 1024) // > 10 MB MAX_DOCX_IMAGE_BYTES, compresses tiny
    const bombDocx = buildTestZip([
      {
        name: 'word/document.xml',
        data: utf8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>' +
            '<w:p><w:r><w:drawing><a:blip r:embed="rIdBomb1"/></w:drawing></w:r></w:p>' +
            '<w:p><w:r><w:drawing><a:blip r:embed="rIdGoodAfter"/></w:drawing></w:r></w:p>' +
            '<w:p><w:r><w:t>正文安全</w:t></w:r></w:p></w:body></w:document>',
        ),
      },
      {
        name: 'word/_rels/document.xml.rels',
        data: utf8(
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rIdBomb1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/bomb1.png"/>' +
            '<Relationship Id="rIdGoodAfter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/good.png"/>' +
            '</Relationships>',
        ),
      },
      { name: 'word/media/bomb1.png', data: bombPayload, spoofUncompressedSize: 1 },
      { name: 'word/media/good.png', data: TINY_PNG, method: 0 },
    ])
    const parsedBomb = await parseDocxBuffer(bombDocx)
    expect(parsedBomb.images.size).toBe(0)
    expect(parsedBomb.plainText).toContain('正文安全')

    // 5. PPTX speaker notes exceeding 10,000 XML nodes propagates truncated=true to final document
    const manyNoteParas = Array.from({ length: 4000 }, (_, idx) => `<a:p><a:r><a:t>备注${idx}</a:t></a:r></a:p>`).join('')
    const notesTruncPptx = buildTestZip([
      {
        name: 'ppt/slides/slide1.xml',
        data: utf8('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
      },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        data: utf8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>'),
      },
      {
        name: 'ppt/notesSlides/notesSlide1.xml',
        data: utf8(`<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${manyNoteParas}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`),
      },
    ])
    const parsedNotesTrunc = await parsePptxBuffer(notesTruncPptx)
    expect(parsedNotesTrunc.truncated).toBe(true)
  })
})

describe('ZIP archive browser and single-entry extraction', () => {
  it('lists entries with GB18030 filename fallback, filters __MACOSX, sanitizes traversal, marks encrypted entries, and blocks nested ZIP extraction', async () => {
    // GB18030 "报告.txt" = B1 A8 B8 E6 2E 74 78 74
    const gbName = new Uint8Array([0xb1, 0xa8, 0xb8, 0xe6, 0x2e, 0x74, 0x78, 0x74])
    const buf = buildTestZip([
      { name: gbName, data: utf8('你好压缩包'), flags: 0 },
      { name: '__MACOSX/._hidden.txt', data: utf8('junk') },
      { name: '../evil/escape.txt', data: utf8('nope') },
      { name: 'secret.txt', data: utf8('locked'), flags: 0x0801 },
      { name: 'nested.zip', data: utf8('PK\x03\x04') },
      { name: 'data/metrics.csv', data: utf8('项目,金额\nA,100') },
    ])

    const archive = parseZipArchiveBuffer(buf)
    expect(archive.items.some(i => i.path === '报告.txt')).toBe(true)
    expect(archive.items.some(i => i.path.includes('__MACOSX'))).toBe(false)
    expect(archive.items.some(i => i.path.includes('..'))).toBe(false)

    const secret = archive.items.find(i => i.path === 'secret.txt')
    expect(secret?.encrypted).toBe(true)
    await expect(extractZipArchiveItemBytes(archive, secret!)).rejects.toMatchObject({ code: 'encrypted' })

    const nested = archive.items.find(i => i.path === 'nested.zip')
    expect(nested?.previewable).toBe(false)
    await expect(extractZipArchiveItemBytes(archive, nested!)).rejects.toMatchObject({ code: 'unsupported-archive' })

    const csv = archive.items.find(i => i.path === 'data/metrics.csv')
    expect(csv?.previewable).toBe(true)
    const extracted = await extractZipArchiveItemBytes(archive, csv!)
    expect(new TextDecoder().decode(extracted)).toContain('项目,金额')
  })
})

describe('ArkmeFileViewer multi-format lazy UI integration', () => {
  const localRef = 'arkme-file-v1.00000000-0000-4000-8000-000000000099'

  it('auto-loads and renders DOCX via lazy ArkmeDocxPptxViewer', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:docx-img')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const docxBytes = buildSampleDocx()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(docxBytes)))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{ kind: 'file', mediaRef: '', fileName: 'review.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: docxBytes.byteLength, sortOrder: 0, localFileRef: localRef }}
            onClose={() => {}}
          />,
        )
      })
      const waitUntil = async (predicate: () => boolean, timeoutMs = 3000) => {
        const deadline = Date.now() + timeoutMs
        while (!predicate() && Date.now() < deadline) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
        }
      }
      await waitUntil(() => JSON.stringify(view.toJSON()).includes('2026 Q4 复盘报告'))
      const json = JSON.stringify(view.toJSON())
      expect(json).toContain('data-arkme-rich-viewer')
      expect(json).toContain('2026 Q4 复盘报告')
      expect(json).toContain('华东')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('renders ZIP directory, previews an inner JSON file on click, and returns to archive', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const zipBytes = buildTestZip([
      { name: 'config.json', data: utf8('{"env":"prod","ok":true}') },
      { name: 'notes.txt', data: utf8('hello world') },
    ])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(zipBytes)))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{ kind: 'file', mediaRef: '', fileName: 'release.zip', mimeType: 'application/zip', size: zipBytes.byteLength, sortOrder: 0, localFileRef: localRef }}
            onClose={() => {}}
          />,
        )
      })
      const waitUntil = async (predicate: () => boolean, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs
        while (!predicate() && Date.now() < deadline) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
        }
      }
      await waitUntil(() => JSON.stringify(view.toJSON()).includes('config.json'))
      expect(JSON.stringify(view.toJSON())).toContain('config.json')

      const textOf = (node: unknown): string => {
        if (typeof node === 'string' || typeof node === 'number') return String(node)
        if (Array.isArray(node)) return node.map(textOf).join('')
        if (node && typeof node === 'object' && 'children' in node) return textOf((node as { children: unknown }).children)
        return ''
      }
      const listItems = view.root.findAllByProps({ role: 'listitem' })
      const configRow = listItems.find(item => textOf(item).includes('config.json'))
      expect(configRow).toBeDefined()
      await act(async () => { configRow!.props.onClick() })
      await waitUntil(() => JSON.stringify(view.toJSON()).includes('prod'))
      const innerJson = JSON.stringify(view.toJSON())
      expect(innerJson).toContain('返回压缩包')
      expect(innerJson).toContain('prod')

      const backBtn = view.root.findAllByType('button').find(b => textOf(b).includes('返回压缩包'))
      await act(async () => { backBtn!.props.onClick() })
      await waitUntil(() => JSON.stringify(view.toJSON()).includes('notes.txt'))
      expect(JSON.stringify(view.toJSON())).toContain('notes.txt')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('renders SVG exclusively through safe Blob URL img tag without injecting raw SVG markup', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:safe-svg')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle r="5"/></svg>'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(svgText)))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{ kind: 'file', mediaRef: '', fileName: 'icon.svg', mimeType: 'image/svg+xml', size: svgText.length, sortOrder: 0, localFileRef: localRef }}
            onClose={() => {}}
          />,
        )
      })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
      const imgs = view.root.findAllByProps({ 'data-arkme-rich-viewer': 'svg' })
      expect(imgs).toHaveLength(1)
      expect(imgs[0]!.props.src).toBe('blob:safe-svg')
      expect(view.root.findAllByType('script')).toHaveLength(0)
      expect(createUrl).toHaveBeenCalledOnce()
    } finally {
      if (view) await act(async () => view.unmount())
    }
    expect(revokeUrl).toHaveBeenCalledWith('blob:safe-svg')
  })

  it('requires explicit confirmation for 20-30 MB PDF even with contextual mediaUrl and openLocalFile=true', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const receive = vi.spyOn(ArkmeSdk.prototype, 'receiveFile').mockResolvedValue({ state: 'missing', receivedBytes: 0, totalBytes: 25 * 1024 * 1024 })
    const fetcher = vi.fn(async () => new Response(utf8('%PDF-1.7\n%%EOF')))
    vi.stubGlobal('fetch', fetcher)

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeMediaAccessContext.Provider value={{ url: () => '/ctx/big.pdf' }}>
            <ArkmeFileViewer
              block={{ kind: 'file', mediaRef: '', fileName: 'big.pdf', mimeType: 'application/pdf', size: 25 * 1024 * 1024, sortOrder: 0, originalRef: 'arkme-media-v1.bigpdf' }}
              openLocalFile
              onClose={() => {}}
            />
          </ArkmeMediaAccessContext.Provider>,
        )
      })
      expect(receive).toHaveBeenCalledWith('arkme-media-v1.bigpdf', false, expect.any(AbortSignal))
      expect(fetcher).not.toHaveBeenCalled()
      expect(JSON.stringify(view.toJSON())).toContain('文件体积较大')
      expect(arkmeCanPreviewFile({ kind: 'file', mediaRef: '', fileName: 'big.pdf', mimeType: 'application/pdf', size: 25 * 1024 * 1024, sortOrder: 0 })).toBe(true)
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })
})
