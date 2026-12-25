import { deflateRawSync } from 'node:zlib'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeFileViewer, arkmeCanPreviewFile } from '../src/client/ArkmeFileViewer.js'
import { ArkmeSpreadsheetViewer, buildMergeLookup } from '../src/client/ArkmeSpreadsheetViewer.js'
import { ArkmeMediaAccessContext } from '../src/client/media-access.js'
import {
  classifySpreadsheetFile,
  columnIndexToLabel,
  parseSpreadsheetBuffer,
  SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES,
  SPREADSHEET_MAX_PREVIEW_COLS,
  SpreadsheetParseError,
  type ParsedSpreadsheet,
} from '../src/client/spreadsheet-parser.js'
import { ArkmeSdk } from '../src/sdk/index.js'
import {
  createStandaloneLocalFileOpener,
  resolveStandaloneOpenCommand,
} from '../src/standalone-local-file-opener.js'
import type { ArkmeContentBlock } from '../src/types.js'

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom')
  return { ...actual, createPortal: (node: unknown) => node }
})

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]!
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(files: Record<string, string | Uint8Array>, options?: { method?: 0 | 8; flags?: number }): Uint8Array {
  const method = options?.method ?? 8
  const flags = options?.flags ?? 0
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name)
    const rawBytes = typeof content === 'string' ? encoder.encode(content) : content
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes
    const sum = crc32(rawBytes)

    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint32(14, sum, true)
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, rawBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    localHeader.set(nameBytes, 30)
    localParts.push(localHeader, compressed)

    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint32(16, sum, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, rawBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    centralHeader.set(nameBytes, 46)
    centralParts.push(centralHeader)

    offset += localHeader.length + compressed.length
  }

  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, centralParts.length, true)
  ev.setUint16(10, centralParts.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const total = offset + cdSize + eocd.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

function buildSampleXlsx(): Uint8Array {
  return buildZip({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <workbookPr date1904="0"/>
        <sheets>
          <sheet name="工资汇总" sheetId="1" r:id="rId1"/>
          <sheet name="部门明细" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>
      </Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">
        <si><t>2026年11月汇总表</t></si>
        <si><t>部门</t><rPh sb="0" eb="2"><t>ignored-phonetic</t></rPh></si>
        <si><r><t>实发</t></r><r><t>金额</t></r></si>
        <si><t>入职日期</t></si>
        <si><t>研发部 &amp; 产品</t></si>
      </sst>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="2">
          <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
          <numFmt numFmtId="165" formatCode="¥#,##0.00"/>
        </numFmts>
        <cellXfs count="4">
          <xf numFmtId="0"/>
          <xf numFmtId="164"/>
          <xf numFmtId="165"><alignment horizontal="right"/></xf>
          <xf numFmtId="10"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetViews><sheetView tabSelected="1"><pane ySplit="2" state="frozen"/></sheetView></sheetViews>
        <cols><col min="1" max="1" width="20"/><col min="2" max="3" width="16"/></cols>
        <sheetData>
          <row r="1"><c r="A1" t="s"><v>0</v></c></row>
          <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="s"><v>3</v></c><c r="D2" t="inlineStr"><is><t>完成率</t></is></c></row>
          <row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" s="2"><f>SUM(B4:B4)</f><v>12800.5</v></c><c r="C3" s="1"><v>46326</v></c><c r="D3" s="3"><v>0.955</v></c></row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells>
      </worksheet>`,
    'xl/worksheets/sheet2.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>备注_x000A_第二行</t></is></c><c r="B1" t="b"><v>1</v></c></row>
        </sheetData>
      </worksheet>`,
  })
}

const baseBlock: ArkmeContentBlock = {
  kind: 'file',
  mediaRef: 'arkme-media-v1.xlsx-sample',
  originalRef: 'arkme-media-v1.xlsx-sample',
  fileName: '报表 2026.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size: 4096,
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('spreadsheet-parser', () => {
  it('classifies xlsx, xlsm, csv, tsv and legacy xls cleanly', () => {
    expect(classifySpreadsheetFile('report.xlsx')).toBe('xlsx')
    expect(classifySpreadsheetFile('REPORT.XLSM')).toBe('xlsx')
    expect(classifySpreadsheetFile('data.csv')).toBe('csv')
    expect(classifySpreadsheetFile('data.tsv')).toBe('csv')
    expect(classifySpreadsheetFile('old.xls')).toBe('legacy-xls')
    expect(classifySpreadsheetFile('doc.pdf', 'application/pdf')).toBeUndefined()
    expect(columnIndexToLabel(0)).toBe('A')
    expect(columnIndexToLabel(25)).toBe('Z')
    expect(columnIndexToLabel(26)).toBe('AA')
  })

  it('parses multi-sheet xlsx with sharedStrings, phonetic stripping, merges, dates, currencies, formulas and percentages', async () => {
    const parsed = await parseSpreadsheetBuffer(buildSampleXlsx(), '工资表.xlsx')
    expect(parsed.format).toBe('xlsx')
    expect(parsed.sheets).toHaveLength(2)

    const s1 = parsed.sheets[0]!
    expect(s1.name).toBe('工资汇总')
    expect(s1.frozenRows).toBe(2)
    expect(s1.merges).toEqual([{ startRow: 0, startCol: 0, endRow: 0, endCol: 3 }])
    expect(s1.rows[0]?.[0]?.text).toBe('2026年11月汇总表')
    expect(s1.rows[1]?.[0]?.text).toBe('部门')
    expect(s1.rows[1]?.[1]?.text).toBe('实发金额')
    expect(s1.rows[1]?.[3]?.text).toBe('完成率')
    expect(s1.rows[2]?.[0]?.text).toBe('研发部 & 产品')
    expect(s1.rows[2]?.[1]?.text).toBe('¥12,800.50')
    expect(s1.rows[2]?.[1]?.formula).toBe('SUM(B4:B4)')
    expect(s1.rows[2]?.[2]?.text).toBe('2026-10-31')
    expect(s1.rows[2]?.[2]?.kind).toBe('date')
    expect(s1.rows[2]?.[3]?.text).toBe('95.50%')

    const s2 = parsed.sheets[1]!
    expect(s2.name).toBe('部门明细')
    expect(s2.rows[0]?.[0]?.text).toBe('备注\n第二行')
    expect(s2.rows[0]?.[1]?.text).toBe('TRUE')
  })

  it('detects password-protected OLE2 xlsx and legacy xls with actionable errors', async () => {
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    await expect(parseSpreadsheetBuffer(ole2, 'secret.xlsx')).rejects.toMatchObject({
      name: 'SpreadsheetParseError',
      code: 'encrypted',
    })
    await expect(parseSpreadsheetBuffer(ole2, 'old.xls')).rejects.toMatchObject({
      name: 'SpreadsheetParseError',
      code: 'legacy-xls',
    })
  })

  it('detects zip-level encryption flag and corrupted archives', async () => {
    const encryptedZip = buildZip({ 'xl/workbook.xml': '<workbook/>' }, { method: 0, flags: 0x01 })
    await expect(parseSpreadsheetBuffer(encryptedZip, 'locked.xlsx')).rejects.toBeInstanceOf(SpreadsheetParseError)
    await expect(parseSpreadsheetBuffer(new Uint8Array([1, 2, 3, 4]), 'broken.xlsx')).rejects.toMatchObject({
      code: 'invalid-archive',
    })
  })

  it('parses CSV with UTF-8 BOM, quotes, embedded commas and numeric alignment', async () => {
    const csv = '\uFEFF姓名,部门,备注,金额\r\n张三,"研发,基础","第一行\n""引用""",12800.5\r\n'
    const parsed = await parseSpreadsheetBuffer(new TextEncoder().encode(csv), 'export.csv', 'text/csv')
    expect(parsed.format).toBe('csv')
    expect(parsed.sheets).toHaveLength(1)
    expect(parsed.sheets[0]?.rows[0]?.[0]?.text).toBe('姓名')
    expect(parsed.sheets[0]?.rows[1]?.[1]?.text).toBe('研发,基础')
    expect(parsed.sheets[0]?.rows[1]?.[2]?.text).toBe('第一行\n"引用"')
    expect(parsed.sheets[0]?.rows[1]?.[3]?.kind).toBe('number')
  })

  it('rejects local-header-only encryption flag inherited from ooxml-zip', async () => {
    const archive = buildZip({ 'xl/workbook.xml': '<workbook/>' }, { method: 0, flags: 0 })
    // Flip encryption bit only in the local file header (offset 6), keeping central directory flags = 0.
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    view.setUint16(6, 0x01, true)
    await expect(parseSpreadsheetBuffer(archive, 'spoofed-local-enc.xlsx')).rejects.toMatchObject({
      name: 'SpreadsheetParseError',
      code: 'encrypted',
    })
  })

  it('blocks zip-bomb entry whose deflated payload exceeds 25 MB despite lying header size', async () => {
    const bombPayload = new Uint8Array(26 * 1024 * 1024)
    const compressed = new Uint8Array(deflateRawSync(bombPayload))
    const nameBytes = new TextEncoder().encode('xl/workbook.xml')
    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, 8, true)
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, 128, true) // Lie about uncompressed size in headers.
    lv.setUint16(26, nameBytes.length, true)
    localHeader.set(nameBytes, 30)

    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 8, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, 128, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, 0, true)
    centralHeader.set(nameBytes, 46)

    const cdOffset = localHeader.length + compressed.length
    const eocd = new Uint8Array(22)
    const ev = new DataView(eocd.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(8, 1, true)
    ev.setUint16(10, 1, true)
    ev.setUint32(12, centralHeader.length, true)
    ev.setUint32(16, cdOffset, true)

    const out = new Uint8Array(cdOffset + centralHeader.length + eocd.length)
    out.set(localHeader, 0)
    out.set(compressed, localHeader.length)
    out.set(centralHeader, cdOffset)
    out.set(eocd, cdOffset + centralHeader.length)

    await expect(parseSpreadsheetBuffer(out, 'bomb.xlsx')).rejects.toMatchObject({
      name: 'SpreadsheetParseError',
      code: 'too-large',
    })
  })

  it('ignores path traversal entries, control-char names, and rejects malformed EOCD', async () => {
    const traversalZip = buildZip({
      '../../evil.xml': '<sheetData/>',
      'xl/bad\u0000name.xml': '<sheetData/>',
      'xl/workbook.xml': `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="Safe" sheetId="1" r:id="rId1"/>
          <sheet name="Escape" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships>
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="../../evil.xml"/>
      </Relationships>`,
      'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE worksheet [<!ENTITY xxe "bad>text">]>
        <worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>`,
    })
    const parsed = await parseSpreadsheetBuffer(traversalZip, 'traversal.xlsx')
    expect(parsed.sheets).toHaveLength(1)
    expect(parsed.sheets[0]?.name).toBe('Safe')
    expect(parsed.sheets[0]?.rows[0]?.[0]?.text).toBe('ok')

    const brokenEocd = buildZip({ 'xl/workbook.xml': '<workbook/>' })
    const bv = new DataView(brokenEocd.buffer, brokenEocd.byteOffset, brokenEocd.byteLength)
    bv.setUint16(brokenEocd.length - 2, 123, true) // Invalid EOCD comment length.
    await expect(parseSpreadsheetBuffer(brokenEocd, 'bad-eocd.xlsx')).rejects.toMatchObject({
      name: 'SpreadsheetParseError',
      code: 'invalid-archive',
    })
  })

  it('rejects aborted spreadsheet parsing promptly via AbortSignal', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(parseSpreadsheetBuffer(buildSampleXlsx(), 'aborted.xlsx', '', controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('ArkmeFileViewer spreadsheet integration', () => {
  it('treats xlsx and csv as inline-previewable and auto-downloads <= 20MB spreadsheets', async () => {
    expect(arkmeCanPreviewFile(baseBlock)).toBe(true)
    expect(arkmeCanPreviewFile({ ...baseBlock, fileName: 'data.csv', mimeType: 'text/csv' })).toBe(true)
    expect(arkmeCanPreviewFile({ ...baseBlock, fileName: 'legacy.xls', mimeType: 'application/vnd.ms-excel' })).toBe(false)

    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const xlsxBytes = buildSampleXlsx()
    const receive = vi.spyOn(ArkmeSdk.prototype, 'receiveFile').mockResolvedValue({
      state: 'ready',
      receivedBytes: xlsxBytes.byteLength,
      totalBytes: xlsxBytes.byteLength,
      file: {
        fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000011',
        fileName: baseBlock.fileName,
        mimeType: baseBlock.mimeType,
        size: xlsxBytes.byteLength,
        fileKind: 4,
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(xlsxBytes)))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(<ArkmeFileViewer block={baseBlock} onClose={() => {}} />)
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      expect(receive).toHaveBeenCalledWith(baseBlock.originalRef, true, expect.any(AbortSignal))
      const treeText = JSON.stringify(view.toJSON())
      expect(treeText).toContain('工资汇总')
      expect(treeText).toContain('部门明细')
      expect(treeText).toContain('研发部 & 产品')
      expect(treeText).toContain('¥12,800.50')

      // Search inside sheet
      const searchInput = view.root.findByProps({ 'aria-label': '表内搜索' })
      await act(async () => {
        searchInput.props.onChange({ target: { value: '研发部' } })
      })
      expect(JSON.stringify(view.toJSON())).toContain('1/1')

      // Switch to second sheet tab
      const secondTab = view.root.findAllByProps({ role: 'tab' })[1]!
      await act(async () => { secondTab.props.onClick() })
      expect(JSON.stringify(view.toJSON())).toContain('备注\\n第二行')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('previews xlsx directly from contextual mediaUrl without requiring originalRef', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const xlsxBytes = buildSampleXlsx()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(xlsxBytes)))
    const contextBlock: ArkmeContentBlock = {
      kind: 'file',
      mediaRef: 'context-only',
      fileName: 'direct.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: xlsxBytes.byteLength,
    }
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeMediaAccessContext.Provider value={{ url: () => '/authorized-direct.xlsx' }}>
            <ArkmeFileViewer block={contextBlock} onClose={() => {}} />
          </ArkmeMediaAccessContext.Provider>,
        )
        await new Promise(resolve => setTimeout(resolve, 30))
      })
      expect(JSON.stringify(view.toJSON())).toContain('2026年11月汇总表')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('does not auto-download spreadsheets larger than 20 MB until user confirms', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const receive = vi.spyOn(ArkmeSdk.prototype, 'receiveFile').mockResolvedValue({
      state: 'missing',
      receivedBytes: 0,
      totalBytes: SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES + 1024,
    })
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{ ...baseBlock, size: SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES + 1024 }}
            onClose={() => {}}
          />,
        )
      })
      expect(receive).toHaveBeenCalledWith(baseBlock.originalRef, false, expect.any(AbortSignal))
      expect(JSON.stringify(view.toJSON())).toContain('表格体积较大')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('shows clear fallback notice for encrypted xlsx and legacy xls', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(ole2)))
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{ ...baseBlock, localFileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000012' }}
            openLocalFile
            onClose={() => {}}
          />,
        )
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(JSON.stringify(view.toJSON())).toContain('该表格已加密或受密码保护')

      await act(async () => {
        view.update(
          <ArkmeFileViewer
            block={{ ...baseBlock, fileName: 'old.xls', mimeType: 'application/vnd.ms-excel' }}
            onClose={() => {}}
          />,
        )
      })
      expect(JSON.stringify(view.toJSON())).toContain('旧版 .xls 格式暂不支持客户端内嵌预览')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('requires explicit confirmation for 20-30 MB spreadsheets even with contextual mediaUrl and openLocalFile=true', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const xlsxBytes = buildSampleXlsx()
    const fetchMock = vi.fn(async () => new Response(xlsxBytes))
    vi.stubGlobal('fetch', fetchMock)
    const bigBlock: ArkmeContentBlock = {
      kind: 'file',
      mediaRef: 'big-direct-xlsx',
      fileName: 'big-direct.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES + 2 * 1024 * 1024,
    }
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeMediaAccessContext.Provider value={{ url: () => '/authorized-big.xlsx' }}>
            <ArkmeFileViewer block={bigBlock} openLocalFile onClose={() => {}} />
          </ArkmeMediaAccessContext.Provider>,
        )
        await new Promise(resolve => setTimeout(resolve, 25))
      })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(JSON.stringify(view.toJSON())).toContain('表格体积较大')

      const openBtn = view.root.findByProps({ 'aria-label': '打开文件' })
      await act(async () => {
        openBtn.props.onClick()
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30))
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(view.toJSON())).toContain('2026年11月汇总表')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('preserves 13-15 digit numbers, counts CSV columns past preview cap, and guards overlapping merges & 5000x200 DOM size', async () => {
    // F3: 15-digit exact integer & high-precision decimal
    const wbXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Precision" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="xl/worksheets/sheet1.xml"/>
</Relationships>`
    const s1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1"><v>123456789012345</v></c><c r="B1"><v>12345678.901234</v></c></row>
  </sheetData>
</worksheet>`
    const precisionZip = buildZip({
      'xl/workbook.xml': wbXml,
      'xl/_rels/workbook.xml.rels': relsXml,
      'xl/worksheets/sheet1.xml': s1Xml,
    })
    const parsedPrec = await parseSpreadsheetBuffer(precisionZip, 'precision.xlsx')
    expect(parsedPrec.sheets[0]!.rows[0]![0]?.text).toBe('123456789012345')
    expect(parsedPrec.sheets[0]!.rows[0]![1]?.text).toBe('12345678.901234')

    // F5: 205-column CSV & wider row after 5000 rows
    const header205 = Array.from({ length: 205 }, (_, i) => `C${i + 1}`).join(',')
    const parsedWide = await parseSpreadsheetBuffer(new TextEncoder().encode(`${header205}\n`), 'wide.csv')
    expect(parsedWide.sheets[0]!.colCount).toBe(SPREADSHEET_MAX_PREVIEW_COLS)
    expect(parsedWide.sheets[0]!.totalCols).toBe(205)
    expect(parsedWide.sheets[0]!.truncatedCols).toBe(true)

    // F2: Reverse-ordered overlapping merges stay bounded in time
    const evilMerges = Array.from({ length: 200 }, (_, i) => ({
      startRow: 4999 - i,
      startCol: 0,
      endRow: 4999,
      endCol: 199,
    }))
    const t0 = performance.now()
    const lookup = buildMergeLookup(evilMerges, 5000, 200)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(lookup.origins.size).toBe(1)

    // F4: 5000x200 virtualized viewer stays strictly bounded in rendered <td> count
    const largeRows = Array.from({ length: 5000 }, (_, r) =>
      r === 4999
        ? [{ text: 'TARGET_ROW_5000', kind: 'string' as const }]
        : [{ text: `R${r + 1}`, kind: 'string' as const }],
    )
    const largeWorkbook: ParsedSpreadsheet = {
      format: 'xlsx',
      sheets: [{
        name: 'Large',
        rows: largeRows,
        rowCount: 5000,
        colCount: 200,
        totalRows: 5000,
        totalCols: 200,
        truncatedRows: false,
        truncatedCols: false,
        merges: [],
        colWidths: Array.from({ length: 200 }, () => 100),
        frozenRows: 1,
        frozenCols: 0,
      }],
    }
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeSpreadsheetViewer
            workbook={largeWorkbook}
            fileName="huge.xlsx"
            mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            sizeLabel="5 MB"
            standalone={false}
            onClose={() => {}}
          />,
        )
      })
      const tdCount = view.root.findAllByType('td').length
      expect(tdCount).toBeLessThan(7000)

      // Search for row 5000 jumps virtual window so target cell mounts while keeping DOM bounded
      const searchInput = view.root.findByType('input')
      await act(async () => {
        searchInput.props.onChange({ target: { value: 'TARGET_ROW_5000' } })
      })
      expect(JSON.stringify(view.toJSON())).toContain('TARGET_ROW_5000')
      expect(view.root.findAllByType('td').length).toBeLessThan(7000)

      // Virtualized mode preserves merged cells (e.g. A1:D1) AND fixes row height to 32px
      const mergedLargeWorkbook: ParsedSpreadsheet = {
        format: 'xlsx',
        sheets: [{
          name: 'MergedLarge',
          rows: [
            [{ text: '跨列合并标题', kind: 'string' }],
            ...Array.from({ length: 249 }, (_, r) => [{ text: `Line1\nLine2-${r}`, kind: 'string' as const }]),
          ],
          rowCount: 250,
          colCount: 65,
          totalRows: 250,
          totalCols: 65,
          truncatedRows: false,
          truncatedCols: false,
          merges: [
            { startRow: 0, startCol: 0, endRow: 0, endCol: 3 },
            { startRow: 2, startCol: 0, endRow: 4, endCol: 2 },
          ],
          colWidths: Array.from({ length: 65 }, () => 100),
          frozenRows: 1,
          frozenCols: 0,
        }],
      }
      await act(async () => {
        view.update(
          <ArkmeSpreadsheetViewer
            workbook={mergedLargeWorkbook}
            fileName="merged-large.xlsx"
            mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            sizeLabel="2 MB"
            standalone={false}
            onClose={() => {}}
          />,
        )
      })
      const headerMergedTd = view.root.findByProps({ 'data-cell-coord': '0:0' })
      expect(headerMergedTd.props.colSpan).toBe(4)
      expect(headerMergedTd.props.style.whiteSpace).toBe('nowrap')
      expect(headerMergedTd.props.style.height).toBe(32)
      const bodyMergedTd = view.root.findByProps({ 'data-cell-coord': '2:0' })
      expect(bodyMergedTd.props.rowSpan).toBe(3)
      expect(bodyMergedTd.props.colSpan).toBe(3)
      expect(bodyMergedTd.props.style.height).toBe(96)
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('distinguishes ordinary time-of-day (h:mm) from elapsed duration ([h]:mm:ss)', async () => {
    const wbXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Time" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
</Relationships>`
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="4">
    <numFmt numFmtId="164" formatCode="[h]:mm:ss"/>
    <numFmt numFmtId="165" formatCode="[m]:ss"/>
    <numFmt numFmtId="166" formatCode="[s]"/>
    <numFmt numFmtId="167" formatCode="0.00E+00"/>
  </numFmts>
  <cellXfs count="7"><xf numFmtId="0"/><xf numFmtId="20"/><xf numFmtId="46"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="167"/></cellXfs>
</styleSheet>`
    const s1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" s="1"><v>1.5</v></c><c r="B1" s="2"><v>1.5</v></c><c r="C1" s="3"><v>1.5</v></c><c r="D1" s="4"><v>1.5</v></c><c r="E1" s="5"><v>1.5</v></c><c r="F1" s="6"><v>0.0000123</v></c></row>
    <row r="9223372036854775807"><c><v>1</v></c></row>
    <row><c><v>2</v></c></row>
  </sheetData>
</worksheet>`
    const parsed = await parseSpreadsheetBuffer(buildZip({
      'xl/workbook.xml': wbXml,
      'xl/_rels/workbook.xml.rels': relsXml,
      'xl/styles.xml': stylesXml,
      'xl/worksheets/sheet1.xml': s1Xml,
    }), 'time.xlsx')
    expect(parsed.sheets[0]!.rows[0]![0]?.text).toBe('12:00')
    expect(parsed.sheets[0]!.rows[0]![1]?.text).toBe('36:00:00')
    expect(parsed.sheets[0]!.rows[0]![2]?.text).toBe('36:00:00')
    expect(parsed.sheets[0]!.rows[0]![3]?.text).toBe('2160:00')
    expect(parsed.sheets[0]!.rows[0]![4]?.text).toBe('129600')
    expect(parsed.sheets[0]!.rows[0]![5]?.text).toBe('1.23E-05')
    expect(parsed.sheets[0]!.totalRows).toBe(1)
  })

  it('scrolls both axes on search jump when only one axis is virtualized', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const scrollEl = {
      scrollTop: 0,
      scrollLeft: 0,
      clientHeight: 300,
      clientWidth: 400,
      querySelector: () => ({ offsetTop: 1200, offsetHeight: 32 }),
    }
    const rowOnlyWb: ParsedSpreadsheet = {
      format: 'xlsx',
      sheets: [{
        name: 'RowOnly',
        rows: Array.from({ length: 260 }, (_, r) => {
          const row: Array<{ text: string; kind: 'string' } | undefined> = []
          if (r === 240) row[24] = { text: 'FAR_RIGHT_CELL', kind: 'string' }
          return row
        }),
        rowCount: 260,
        colCount: 25,
        totalRows: 260,
        totalCols: 25,
        truncatedRows: false,
        truncatedCols: false,
        merges: [],
        colWidths: Array.from({ length: 25 }, () => 120),
        frozenRows: 1,
        frozenCols: 0,
      }],
    }
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeSpreadsheetViewer
            workbook={rowOnlyWb}
            fileName="row-only.xlsx"
            mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            sizeLabel="1 MB"
            standalone={false}
            onClose={() => {}}
          />,
          {
            createNodeMock: element => {
              if (element.type === 'div' && element.props.onScroll) return scrollEl
              return null
            },
          },
        )
      })
      const searchInput = view.root.findByType('input')
      await act(async () => {
        searchInput.props.onChange({ target: { value: 'FAR_RIGHT_CELL' } })
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(scrollEl.scrollTop).toBeGreaterThan(0)
      expect(scrollEl.scrollLeft).toBeGreaterThan(2000)

      // Col-only virtualization (40 rows x 80 cols) scrolls scrollTop via target.offsetTop
      scrollEl.scrollTop = 0
      scrollEl.scrollLeft = 0
      const colOnlyWb: ParsedSpreadsheet = {
        format: 'xlsx',
        sheets: [{
          name: 'ColOnly',
          rows: Array.from({ length: 40 }, (_, r) => {
            const row: Array<{ text: string; kind: 'string' } | undefined> = []
            if (r === 35) row[75] = { text: 'FAR_BOTTOM_RIGHT', kind: 'string' }
            return row
          }),
          rowCount: 40,
          colCount: 80,
          totalRows: 40,
          totalCols: 80,
          truncatedRows: false,
          truncatedCols: false,
          merges: [],
          colWidths: Array.from({ length: 80 }, () => 100),
          frozenRows: 1,
          frozenCols: 0,
        }],
      }
      await act(async () => {
        view.update(
          <ArkmeSpreadsheetViewer
            workbook={colOnlyWb}
            fileName="col-only.xlsx"
            mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            sizeLabel="1 MB"
            standalone={false}
            onClose={() => {}}
          />,
        )
      })
      await act(async () => {
        view.root.findByType('input').props.onChange({ target: { value: 'FAR_BOTTOM_RIGHT' } })
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(scrollEl.scrollTop).toBeGreaterThan(900)
      expect(scrollEl.scrollLeft).toBeGreaterThan(6000)
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })
})

describe('standalone-local-file-opener', () => {
  it('resolves cross-platform argv arrays without shell invocation (including paths with spaces)', () => {
    expect(resolveStandaloneOpenCommand('darwin', '/tmp/my dir/报表 2026.xlsx')).toEqual({
      file: '/usr/bin/open',
      args: ['/tmp/my dir/报表 2026.xlsx'],
    })
    expect(resolveStandaloneOpenCommand('win32', 'C:\\Users\\Alice Smith\\报表 2026.xlsx')).toEqual({
      file: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', 'C:\\Users\\Alice Smith\\报表 2026.xlsx'],
    })
    expect(resolveStandaloneOpenCommand('linux', '/home/user/my files/报表.xlsx')).toEqual({
      file: 'xdg-open',
      args: ['/home/user/my files/报表.xlsx'],
    })
  })

  it('validates absolute existing file/folder paths and rejects invalid or aborted inputs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme opener space '))
    const file = join(dir, '工资表 2026.xlsx')
    writeFileSync(file, 'dummy')
    try {
      const invoked: Array<{ file: string; args: readonly string[] }> = []
      const opener = createStandaloneLocalFileOpener({
        platform: 'darwin',
        execCommand: async (cmd, args) => { invoked.push({ file: cmd, args }) },
      })
      const ac = new AbortController()
      await opener(file, ac.signal)
      await opener(dir, ac.signal)
      expect(invoked).toEqual([
        { file: '/usr/bin/open', args: [file] },
        { file: '/usr/bin/open', args: [dir] },
      ])

      await expect(opener('relative/path.xlsx', ac.signal)).rejects.toThrow('无效的本机文件路径')
      await expect(opener('/tmp/bad\0path.xlsx', ac.signal)).rejects.toThrow('无效的本机文件路径')

      const aborted = new AbortController()
      aborted.abort(new Error('cancelled'))
      await expect(opener(file, aborted.signal)).rejects.toThrow('cancelled')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
