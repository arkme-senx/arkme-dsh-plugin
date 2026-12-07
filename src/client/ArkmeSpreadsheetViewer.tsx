// PARITY_SPEC: docs/feature-parity/spreadsheet-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { AttachmentPreviewSurface } from './attachment-preview-window.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  cellAddressLabel,
  columnIndexToLabel,
  type ParsedSpreadsheet,
  type SpreadsheetCell,
  type SpreadsheetMerge,
  type SpreadsheetSheet,
} from './spreadsheet-parser.js'

const VIRTUAL_ROW_THRESHOLD = 200
const VIRTUAL_COL_THRESHOLD = 60
const WINDOW_ROWS = 80
const OVERSCAN_ROWS = 12
const WINDOW_COLS = 40
const OVERSCAN_COLS = 6
const ESTIMATED_ROW_HEIGHT = 32
const MAX_MERGE_COUNT = 10_000
const MAX_MERGE_WORK_CELLS = 150_000
const MAX_SEARCH_MATCHES = 2_000

interface ActiveCellCoord {
  readonly row: number
  readonly col: number
}

interface SearchMatch {
  readonly row: number
  readonly col: number
}

interface MergeLookup {
  readonly origins: Map<string, { rowSpan: number; colSpan: number }>
  readonly covered: Set<string>
  readonly accepted: readonly SpreadsheetMerge[]
}

export interface ClippedMergeOrigin {
  readonly rowSpan: number
  readonly colSpan: number
  readonly originRow: number
  readonly originCol: number
}

export interface WindowMergeMap {
  readonly origins: Map<string, ClippedMergeOrigin>
  readonly covered: Set<string>
}

export function buildMergeLookup(
  merges: readonly SpreadsheetMerge[],
  rowCount: number,
  colCount: number,
): MergeLookup {
  const origins = new Map<string, { rowSpan: number; colSpan: number }>()
  const covered = new Set<string>()
  const accepted: SpreadsheetMerge[] = []
  let workCount = 0
  const limit = Math.min(merges.length, MAX_MERGE_COUNT)
  for (let i = 0; i < limit; i++) {
    if (workCount >= MAX_MERGE_WORK_CELLS) break
    const merge = merges[i]!
    const startRow = Math.max(0, merge.startRow)
    const startCol = Math.max(0, merge.startCol)
    const endRow = Math.min(rowCount - 1, merge.endRow)
    const endCol = Math.min(colCount - 1, merge.endCol)
    if (startRow > endRow || startCol > endCol) continue
    const rowSpan = endRow - startRow + 1
    const colSpan = endCol - startCol + 1
    if (rowSpan <= 1 && colSpan <= 1) continue
    const area = rowSpan * colSpan
    if (area > MAX_MERGE_WORK_CELLS - workCount) continue
    let overlaps = false
    for (let r = startRow; r <= endRow && !overlaps; r++) {
      for (let c = startCol; c <= endCol; c++) {
        workCount++
        const key = `${r}:${c}`
        if (covered.has(key) || origins.has(key) || workCount >= MAX_MERGE_WORK_CELLS) {
          overlaps = true
          break
        }
      }
    }
    if (overlaps) continue
    origins.set(`${startRow}:${startCol}`, { rowSpan, colSpan })
    accepted.push({ startRow, startCol, endRow, endCol })
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        if (r === startRow && c === startCol) continue
        covered.add(`${r}:${c}`)
      }
    }
  }
  return { origins, covered, accepted }
}

export function buildWindowMergeMap(
  accepted: readonly SpreadsheetMerge[],
  rowStart: number,
  rowEnd: number,
  colStart: number,
  colEnd: number,
): WindowMergeMap {
  const origins = new Map<string, ClippedMergeOrigin>()
  const covered = new Set<string>()
  if (rowStart >= rowEnd || colStart >= colEnd || accepted.length === 0) {
    return { origins, covered }
  }
  for (const merge of accepted) {
    if (merge.endRow < rowStart || merge.startRow >= rowEnd || merge.endCol < colStart || merge.startCol >= colEnd) {
      continue
    }
    const r0 = Math.max(merge.startRow, rowStart)
    const r1 = Math.min(merge.endRow, rowEnd - 1)
    const c0 = Math.max(merge.startCol, colStart)
    const c1 = Math.min(merge.endCol, colEnd - 1)
    const rowSpan = r1 - r0 + 1
    const colSpan = c1 - c0 + 1
    origins.set(`${r0}:${c0}`, {
      rowSpan,
      colSpan,
      originRow: merge.startRow,
      originCol: merge.startCol,
    })
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r === r0 && c === c0) continue
        covered.add(`${r}:${c}`)
      }
    }
  }
  return { origins, covered }
}

function defaultActiveCell(sheet: SpreadsheetSheet | undefined): ActiveCellCoord | undefined {
  if (!sheet || sheet.rowCount === 0 || sheet.colCount === 0) return undefined
  for (let r = 0; r < Math.min(sheet.rowCount, 20); r++) {
    const row = sheet.rows[r]
    if (!row) continue
    for (let c = 0; c < sheet.colCount; c++) {
      if (row[c]?.text) return { row: r, col: c }
    }
  }
  return { row: 0, col: 0 }
}

export interface ArkmeSpreadsheetViewerProps {
  readonly workbook: ParsedSpreadsheet
  readonly fileName: string
  readonly mimeType: string
  readonly sizeLabel: string
  readonly standalone: boolean
  readonly onClose: () => void
  readonly onOpenNative?: (() => void) | undefined
  readonly openNativeDisabled?: boolean | undefined
  readonly openNativeBusy?: boolean | undefined
  readonly onSave?: (() => void) | undefined
  readonly saveDisabled?: boolean | undefined
  readonly saveBusy?: boolean | undefined
  readonly onOpenFolder?: (() => void) | undefined
  readonly openFolderDisabled?: boolean | undefined
  readonly statusMessage?: string | undefined
  readonly errorMessage?: string | undefined
  readonly onNotify?: ((message: string, kind: 'success' | 'error') => void) | undefined
}

const toolbarButtonStyle: CSSProperties = {
  height: 30,
  padding: '0 10px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
  background: 'var(--dsw-alias-bg-elevated, transparent)',
  color: arkmeTheme.text,
  fontSize: 12,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
}

export function ArkmeSpreadsheetViewer({
  workbook,
  fileName,
  mimeType,
  sizeLabel,
  standalone,
  onClose,
  onOpenNative,
  openNativeDisabled = false,
  openNativeBusy = false,
  onSave,
  saveDisabled = false,
  saveBusy = false,
  onOpenFolder,
  openFolderDisabled = true,
  statusMessage,
  errorMessage,
  onNotify,
}: ArkmeSpreadsheetViewerProps) {
  useArkmeLocale()
  const previewDocument = useContext(AttachmentPreviewSurface)
  const doc = previewDocument ?? globalThis.document
  const win = previewDocument?.defaultView ?? globalThis.window

  const [sheetIndex, setSheetIndex] = useState(0)
  const [freezeHeader, setFreezeHeader] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [matchCursor, setMatchCursor] = useState(0)
  const [rowWindowStart, setRowWindowStart] = useState(0)
  const [colWindowStart, setColWindowStart] = useState(0)
  const [activeCoord, setActiveCoord] = useState<ActiveCellCoord | undefined>(() => defaultActiveCell(workbook.sheets[0]))
  const [copiedCoord, setCopiedCoord] = useState<string>()
  const searchInputRef = useRef<HTMLInputElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>()

  const safeSheetIndex = Math.min(sheetIndex, Math.max(0, workbook.sheets.length - 1))
  const sheet = workbook.sheets[safeSheetIndex]!

  useEffect(() => {
    setSheetIndex(0)
    setSearchQuery('')
    setMatchCursor(0)
    setRowWindowStart(0)
    setColWindowStart(0)
    setActiveCoord(defaultActiveCell(workbook.sheets[0]))
  }, [workbook])

  useEffect(() => {
    setRowWindowStart(0)
    setColWindowStart(0)
    setMatchCursor(0)
    setActiveCoord(defaultActiveCell(sheet))
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0
      scrollContainerRef.current.scrollLeft = 0
    }
  }, [safeSheetIndex, sheet])

  useEffect(() => () => {
    if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    doc.addEventListener?.('keydown', onKeyDown)
    return () => { doc.removeEventListener?.('keydown', onKeyDown) }
  }, [doc])

  const mergeLookup = useMemo(() => buildMergeLookup(sheet.merges, sheet.rowCount, sheet.colCount), [sheet])

  const colOffsets = useMemo(() => {
    const offsets = new Array<number>(sheet.colCount + 1)
    offsets[0] = 0
    for (let c = 0; c < sheet.colCount; c++) {
      offsets[c + 1] = offsets[c]! + (sheet.colWidths[c] ?? 100)
    }
    return offsets
  }, [sheet])

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const searchMatches = useMemo<readonly SearchMatch[]>(() => {
    if (normalizedQuery === '') return []
    const matches: SearchMatch[] = []
    for (let r = 0; r < sheet.rowCount; r++) {
      const row = sheet.rows[r]
      if (!row) continue
      for (let c = 0; c < sheet.colCount; c++) {
        if (mergeLookup.covered.has(`${r}:${c}`)) continue
        const cell = row[c]
        if (!cell || cell.text === '') continue
        if (cell.text.toLowerCase().includes(normalizedQuery)) {
          matches.push({ row: r, col: c })
          if (matches.length >= MAX_SEARCH_MATCHES) return matches
        }
      }
    }
    return matches
  }, [sheet, mergeLookup, normalizedQuery])

  const matchSet = useMemo(() => {
    const set = new Set<string>()
    for (const match of searchMatches) set.add(`${match.row}:${match.col}`)
    return set
  }, [searchMatches])

  const currentMatch = searchMatches.length > 0 ? searchMatches[matchCursor % searchMatches.length] : undefined
  const effectiveFrozenRows = freezeHeader ? Math.max(sheet.frozenRows, sheet.rowCount > 1 ? 1 : 0) : 0
  const virtualizeRows = sheet.rowCount > VIRTUAL_ROW_THRESHOLD
  const virtualizeCols = sheet.colCount > VIRTUAL_COL_THRESHOLD

  const scrollToCell = useCallback((row: number, col: number) => {
    if (virtualizeRows && row >= effectiveFrozenRows) {
      const maxStart = Math.max(effectiveFrozenRows, sheet.rowCount - WINDOW_ROWS)
      const centeredStart = Math.max(effectiveFrozenRows, Math.min(maxStart, row - Math.floor(WINDOW_ROWS / 3)))
      setRowWindowStart(centeredStart)
    }
    if (virtualizeCols) {
      const maxColStart = Math.max(0, sheet.colCount - WINDOW_COLS)
      const centeredCol = Math.max(0, Math.min(maxColStart, col - Math.floor(WINDOW_COLS / 3)))
      setColWindowStart(centeredCol)
    }
    setActiveCoord({ row, col })
    const schedule = typeof win?.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : (cb: () => void) => setTimeout(cb, 0)
    schedule(() => {
      const container = scrollContainerRef.current
      if (!container) return
      const target = container.querySelector<HTMLElement>(`[data-cell-coord="${row}:${col}"]`)
      if (!virtualizeRows && !virtualizeCols) {
        target?.scrollIntoView?.({ block: 'center', inline: 'center' })
        return
      }
      // Handle each axis independently so single-axis virtualization still scrolls the non-virtualized axis.
      if (virtualizeRows) {
        if (row >= effectiveFrozenRows) {
          const desiredTop = (row - effectiveFrozenRows) * ESTIMATED_ROW_HEIGHT - Math.max(0, (container.clientHeight - ESTIMATED_ROW_HEIGHT) / 2)
          container.scrollTop = Math.max(0, desiredTop)
        }
      } else if (target) {
        const desiredTop = target.offsetTop - Math.max(0, (container.clientHeight - target.offsetHeight) / 2)
        container.scrollTop = Math.max(0, desiredTop)
      }
      // colOffsets is exact for both virtualized and non-virtualized column layouts.
      const colWidth = sheet.colWidths[col] ?? 100
      const desiredLeft = (colOffsets[col] ?? 0) - Math.max(0, (container.clientWidth - colWidth) / 2)
      container.scrollLeft = Math.max(0, desiredLeft)
    })
  }, [virtualizeRows, virtualizeCols, effectiveFrozenRows, sheet.rowCount, sheet.colCount, colOffsets, win])

  useEffect(() => {
    if (searchMatches.length === 0) {
      setMatchCursor(0)
      return
    }
    const nextIndex = Math.min(matchCursor, searchMatches.length - 1)
    const target = searchMatches[nextIndex]!
    scrollToCell(target.row, target.col)
  }, [normalizedQuery])

  const jumpMatch = (delta: number) => {
    if (searchMatches.length === 0) return
    const next = (matchCursor + delta + searchMatches.length) % searchMatches.length
    setMatchCursor(next)
    const target = searchMatches[next]!
    scrollToCell(target.row, target.col)
  }

  const activeCell: SpreadsheetCell | undefined = activeCoord ? sheet.rows[activeCoord.row]?.[activeCoord.col] : undefined
  const activeAddress = activeCoord ? cellAddressLabel(activeCoord.row, activeCoord.col) : ''

  const copyActiveCell = async () => {
    if (!activeCell?.text) return
    const clipboard = win?.navigator?.clipboard ?? globalThis.navigator?.clipboard
    try {
      if (!clipboard?.writeText) throw new Error('clipboard unavailable')
      await clipboard.writeText(activeCell.text)
      setCopiedCoord(`${activeAddress}:${activeCell.text}`)
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedCoord(undefined), 1500)
      onNotify?.('已复制单元格内容', 'success')
    } catch {
      onNotify?.('复制失败', 'error')
    }
  }

  const bodyStartRow = virtualizeRows
    ? Math.max(effectiveFrozenRows, Math.min(rowWindowStart, Math.max(effectiveFrozenRows, sheet.rowCount - WINDOW_ROWS)))
    : effectiveFrozenRows
  const renderRowStart = virtualizeRows ? Math.max(effectiveFrozenRows, bodyStartRow - OVERSCAN_ROWS) : effectiveFrozenRows
  const renderRowEnd = virtualizeRows
    ? Math.min(sheet.rowCount, bodyStartRow + WINDOW_ROWS + OVERSCAN_ROWS)
    : sheet.rowCount
  const topSpacerPx = virtualizeRows ? Math.max(0, (renderRowStart - effectiveFrozenRows) * ESTIMATED_ROW_HEIGHT) : 0
  const bottomSpacerPx = virtualizeRows ? Math.max(0, (sheet.rowCount - renderRowEnd) * ESTIMATED_ROW_HEIGHT) : 0

  const renderColStart = virtualizeCols ? Math.max(0, colWindowStart - OVERSCAN_COLS) : 0
  const renderColEnd = virtualizeCols ? Math.min(sheet.colCount, colWindowStart + WINDOW_COLS + OVERSCAN_COLS) : sheet.colCount
  const leftSpacerPx = virtualizeCols ? (colOffsets[renderColStart] ?? 0) : 0
  const rightSpacerPx = virtualizeCols ? Math.max(0, (colOffsets[sheet.colCount] ?? 0) - (colOffsets[renderColEnd] ?? 0)) : 0
  const visibleColIndices = useMemo(() => {
    const cols: number[] = []
    for (let c = renderColStart; c < renderColEnd; c++) cols.push(c)
    return cols
  }, [renderColStart, renderColEnd])
  const visibleRowIndices = useMemo(() => {
    const rows: number[] = []
    for (let r = 0; r < Math.min(effectiveFrozenRows, sheet.rowCount); r++) rows.push(r)
    for (let r = renderRowStart; r < renderRowEnd; r++) rows.push(r)
    return rows
  }, [effectiveFrozenRows, sheet.rowCount, renderRowStart, renderRowEnd])

  const frozenMerges = useMemo(
    () => buildWindowMergeMap(mergeLookup.accepted, 0, Math.min(effectiveFrozenRows, sheet.rowCount), renderColStart, renderColEnd),
    [mergeLookup.accepted, effectiveFrozenRows, sheet.rowCount, renderColStart, renderColEnd],
  )
  const bodyMerges = useMemo(
    () => buildWindowMergeMap(mergeLookup.accepted, renderRowStart, renderRowEnd, renderColStart, renderColEnd),
    [mergeLookup.accepted, renderRowStart, renderRowEnd, renderColStart, renderColEnd],
  )

  const handleGridScroll = () => {
    const el = scrollContainerRef.current
    if (!el) return
    if (virtualizeRows) {
      const approxBodyRow = effectiveFrozenRows + Math.floor(el.scrollTop / ESTIMATED_ROW_HEIGHT)
      const clampedRow = Math.max(effectiveFrozenRows, Math.min(Math.max(effectiveFrozenRows, sheet.rowCount - WINDOW_ROWS), approxBodyRow))
      if (Math.abs(clampedRow - rowWindowStart) >= Math.floor(OVERSCAN_ROWS / 2)) {
        setRowWindowStart(clampedRow)
      }
    }
    if (virtualizeCols) {
      const x = el.scrollLeft
      let lo = 0
      let hi = sheet.colCount - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if ((colOffsets[mid + 1] ?? 0) <= x) lo = mid + 1
        else hi = mid
      }
      const clampedCol = Math.max(0, Math.min(Math.max(0, sheet.colCount - WINDOW_COLS), lo))
      if (Math.abs(clampedCol - colWindowStart) >= Math.floor(OVERSCAN_COLS / 2)) {
        setColWindowStart(clampedCol)
      }
    }
  }

  const totalWidthPx = 48 + (colOffsets[sheet.colCount] ?? 0)

  return (
    <div
      data-arkme-spreadsheet-viewer={workbook.format}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        background: arkmeTheme.menu,
        color: arkmeTheme.text,
        overflow: 'hidden',
      }}
    >
      {/* Top toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: standalone ? '10px 14px' : '12px 48px 10px 14px',
          borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18))',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 200px' }}>
          <ArkmeFileIcon fileName={fileName} mimeType={mimeType} size={22} />
          <div style={{ minWidth: 0 }}>
            <div
              title={fileName}
              style={{
                fontSize: 13,
                fontWeight: 600,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {fileName}
            </div>
            <div style={{ fontSize: 11, color: arkmeTheme.tertiary }}>
              {sizeLabel}
              {' · '}
              {workbook.sheets.length > 1 ? `${workbook.sheets.length} 张表 · ` : ''}
              {sheet.totalRows} 行 × {sheet.totalCols} 列
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: 30,
              padding: '0 8px',
              borderRadius: 8,
              border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
              background: 'var(--dsw-alias-bg-base, transparent)',
            }}
          >
            <input
              ref={searchInputRef}
              type="search"
              aria-label={tr('表内搜索')}
              placeholder={tr('搜索单元格...')}
              value={searchQuery}
              onChange={event => { setSearchQuery(event.target.value); setMatchCursor(0) }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  jumpMatch(event.shiftKey ? -1 : 1)
                }
              }}
              style={{
                width: 132,
                border: 0,
                outline: 'none',
                background: 'transparent',
                color: arkmeTheme.text,
                fontSize: 12,
              }}
            />
            {normalizedQuery !== '' && (
              <>
                <span style={{ fontSize: 11, color: arkmeTheme.tertiary, fontVariantNumeric: 'tabular-nums' }}>
                  {searchMatches.length === 0 ? '0/0' : `${(matchCursor % searchMatches.length) + 1}/${searchMatches.length}`}
                </span>
                <button
                  type="button"
                  aria-label={tr('上一个匹配')}
                  disabled={searchMatches.length === 0}
                  onClick={() => jumpMatch(-1)}
                  style={{ border: 0, background: 'transparent', color: arkmeTheme.text, cursor: searchMatches.length ? 'pointer' : 'default', padding: '0 2px', fontSize: 12 }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={tr('下一个匹配')}
                  disabled={searchMatches.length === 0}
                  onClick={() => jumpMatch(1)}
                  style={{ border: 0, background: 'transparent', color: arkmeTheme.text, cursor: searchMatches.length ? 'pointer' : 'default', padding: '0 2px', fontSize: 12 }}
                >
                  ↓
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            aria-pressed={freezeHeader}
            aria-label={tr('冻结首行')}
            onClick={() => setFreezeHeader(prev => !prev)}
            style={{
              ...toolbarButtonStyle,
              background: freezeHeader ? 'var(--dsw-alias-interactive-bg-hover, rgba(57,100,254,.12))' : 'transparent',
            }}
          >
            {freezeHeader ? tr('已冻结首行') : tr('冻结首行')}
          </button>

          {onOpenNative && (
            <button
              type="button"
              aria-label={tr('用本机应用打开')}
              disabled={openNativeDisabled || openNativeBusy}
              onClick={onOpenNative}
              style={{
                ...toolbarButtonStyle,
                opacity: openNativeDisabled || openNativeBusy ? 0.5 : 1,
                cursor: openNativeBusy ? 'progress' : openNativeDisabled ? 'default' : 'pointer',
              }}
            >
              {openNativeBusy ? tr('正在打开…') : tr('本机打开')}
            </button>
          )}

          {onSave && (
            <button
              type="button"
              aria-label={tr('另存为文件')}
              disabled={saveDisabled || saveBusy}
              onClick={onSave}
              style={{
                ...toolbarButtonStyle,
                opacity: saveDisabled || saveBusy ? 0.5 : 1,
                cursor: saveBusy ? 'progress' : saveDisabled ? 'default' : 'pointer',
              }}
            >
              {saveBusy ? tr('保存中…') : tr('另存为')}
            </button>
          )}

          {onOpenFolder && (
            <button
              type="button"
              aria-label={tr('打开文件夹')}
              disabled={openFolderDisabled || openNativeBusy}
              onClick={onOpenFolder}
              style={{
                ...toolbarButtonStyle,
                opacity: openFolderDisabled || openNativeBusy ? 0.5 : 1,
                cursor: openFolderDisabled ? 'default' : 'pointer',
              }}
            >
              {tr('打开文件夹')}
            </button>
          )}

          {!standalone && (
            <button
              type="button"
              aria-label={tr('关闭文件预览')}
              onClick={onClose}
              style={{
                position: 'absolute',
                right: 10,
                top: 10,
                width: 30,
                height: 30,
                border: 0,
                borderRadius: 8,
                background: 'transparent',
                color: arkmeTheme.tertiary,
                cursor: 'pointer',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Formula / Cell inspector bar */}
      <div
        data-arkme-spreadsheet-inspector="true"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 14px',
          minHeight: 34,
          borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16))',
          background: 'var(--dsw-alias-bg-base, rgba(128,128,128,.04))',
          fontSize: 12,
          flexShrink: 0,
        }}
      >
        <span
          style={{
            minWidth: 44,
            textAlign: 'center',
            padding: '2px 6px',
            borderRadius: 5,
            background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12))',
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
            flexShrink: 0,
          }}
        >
          {activeAddress || '—'}
        </span>
        {activeCell?.formula && (
          <span
            title={`=${activeCell.formula}`}
            style={{
              maxWidth: 220,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              padding: '2px 6px',
              borderRadius: 5,
              color: arkmeTheme.tertiary,
              background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08))',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11,
              flexShrink: 0,
            }}
          >
            ={activeCell.formula}
          </span>
        )}
        <div
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            maxHeight: 54,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: activeCell?.text ? arkmeTheme.text : arkmeTheme.tertiary,
          }}
        >
          {activeCell?.text || tr('点击任意单元格查看完整内容')}
        </div>
        {activeCell?.text && (
          <button
            type="button"
            aria-label={tr('复制单元格内容')}
            onClick={() => { void copyActiveCell() }}
            style={{
              ...toolbarButtonStyle,
              height: 24,
              padding: '0 8px',
              fontSize: 11,
              flexShrink: 0,
            }}
          >
            {copiedCoord === `${activeAddress}:${activeCell.text}` ? tr('已复制') : tr('复制')}
          </button>
        )}
      </div>

      {/* Status / truncation / error notices */}
      {(sheet.truncatedRows || sheet.truncatedCols || errorMessage || statusMessage) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            padding: '6px 14px',
            fontSize: 12,
            borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16))',
            background: errorMessage ? 'rgba(220,38,38,.08)' : 'rgba(245,158,11,.10)',
            color: errorMessage ? '#dc2626' : arkmeTheme.text,
            flexShrink: 0,
          }}
        >
          {(sheet.truncatedRows || sheet.truncatedCols) && (
            <span role="status">
              {`当前表格较大，已预览前 ${sheet.rowCount} 行 × ${sheet.colCount} 列（共 ${sheet.totalRows} 行 × ${sheet.totalCols} 列），可点击「本机打开」查看全部内容`}
            </span>
          )}
          {errorMessage && <span role="alert">{errorMessage}</span>}
          {!errorMessage && statusMessage && <span role="status">{statusMessage}</span>}
        </div>
      )}

      {/* Spreadsheet Grid */}
      <div
        ref={scrollContainerRef}
        onScroll={handleGridScroll}
        style={{
          flex: '1 1 0',
          minHeight: 0,
          minWidth: 0,
          overflow: 'auto',
          position: 'relative',
          background: 'var(--dsw-alias-bg-base, transparent)',
        }}
      >
        {sheet.rowCount === 0 || sheet.colCount === 0 ? (
          <div style={{ padding: 48, textAlign: 'center', color: arkmeTheme.tertiary, fontSize: 13 }}>
            {tr('当前工作表暂无数据')}
          </div>
        ) : (
          <>
            <table
              role="grid"
              aria-label={sheet.name}
              style={{
                borderCollapse: 'separate',
                borderSpacing: 0,
                tableLayout: 'fixed',
                width: totalWidthPx,
                fontSize: 13,
                lineHeight: '20px',
              }}
            >
              <colgroup>
                <col style={{ width: 48 }} />
                {leftSpacerPx > 0 && <col style={{ width: leftSpacerPx }} />}
                {visibleColIndices.map(colIdx => (
                  <col key={colIdx} style={{ width: sheet.colWidths[colIdx] ?? 100 }} />
                ))}
                {rightSpacerPx > 0 && <col style={{ width: rightSpacerPx }} />}
              </colgroup>
              <thead>
                <tr>
                  <th
                    scope="col"
                    style={{
                      position: 'sticky',
                      top: 0,
                      left: 0,
                      zIndex: 5,
                      height: 28,
                      background: arkmeTheme.menu,
                      borderRight: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
                      borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
                      color: arkmeTheme.tertiary,
                      fontSize: 11,
                      fontWeight: 500,
                      userSelect: 'none',
                    }}
                  />
                  {leftSpacerPx > 0 && <th aria-hidden="true" style={{ padding: 0, border: 0 }} />}
                  {visibleColIndices.map(colIdx => (
                    <th
                      key={colIdx}
                      scope="col"
                      style={{
                        position: 'sticky',
                        top: 0,
                        zIndex: 4,
                        height: 28,
                        background: arkmeTheme.menu,
                        borderRight: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
                        borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
                        color: arkmeTheme.tertiary,
                        fontSize: 11,
                        fontWeight: 600,
                        textAlign: 'center',
                        userSelect: 'none',
                      }}
                    >
                      {columnIndexToLabel(colIdx)}
                    </th>
                  ))}
                  {rightSpacerPx > 0 && <th aria-hidden="true" style={{ padding: 0, border: 0 }} />}
                </tr>
              </thead>
              <tbody>
                {visibleRowIndices.map((rowIdx, idxInVisible) => {
                  const row = sheet.rows[rowIdx] ?? []
                  const isFrozenRow = rowIdx < effectiveFrozenRows
                  const stickyTop = isFrozenRow ? 28 + rowIdx * ESTIMATED_ROW_HEIGHT : undefined
                  const isHeaderRow = rowIdx === 0 && freezeHeader
                  const bandMerges = isFrozenRow ? frozenMerges : bodyMerges
                  const insertTopSpacerBefore = topSpacerPx > 0 && rowIdx === renderRowStart && idxInVisible === Math.min(effectiveFrozenRows, sheet.rowCount)
                  const totalRenderedCols = 1 + (leftSpacerPx > 0 ? 1 : 0) + visibleColIndices.length + (rightSpacerPx > 0 ? 1 : 0)
                  const rowElement = (
                    <tr
                      key={rowIdx}
                      style={{
                        ...(virtualizeRows ? { height: ESTIMATED_ROW_HEIGHT } : {}),
                        background: isHeaderRow
                          ? arkmeTheme.menu
                          : rowIdx % 2 === 1
                            ? 'var(--dsw-alias-bg-elevated, rgba(128,128,128,.03))'
                            : 'transparent',
                      }}
                    >
                      <th
                        scope="row"
                        style={{
                          position: 'sticky',
                          left: 0,
                          ...(stickyTop !== undefined ? { top: stickyTop, zIndex: 4 } : { zIndex: 2 }),
                          ...(virtualizeRows ? { height: ESTIMATED_ROW_HEIGHT, padding: '0 4px', lineHeight: `${ESTIMATED_ROW_HEIGHT - 2}px` } : { padding: '5px 4px' }),
                          background: arkmeTheme.menu,
                          borderRight: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
                          borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16))',
                          color: arkmeTheme.tertiary,
                          fontSize: 11,
                          fontWeight: 500,
                          textAlign: 'center',
                          userSelect: 'none',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {rowIdx + 1}
                      </th>
                      {leftSpacerPx > 0 && <td aria-hidden="true" style={{ padding: 0, border: 0 }} />}
                      {visibleColIndices.map(colIdx => {
                        const coordKey = `${rowIdx}:${colIdx}`
                        if (bandMerges.covered.has(coordKey)) return null
                        const span = bandMerges.origins.get(coordKey)
                        const sourceRow = span ? span.originRow : rowIdx
                        const sourceCol = span ? span.originCol : colIdx
                        const sourceKey = `${sourceRow}:${sourceCol}`
                        const cell = span ? sheet.rows[sourceRow]?.[sourceCol] : row[colIdx]
                        const isActive = activeCoord?.row === sourceRow && activeCoord?.col === sourceCol
                        const isCurrentMatch = currentMatch?.row === sourceRow && currentMatch?.col === sourceCol
                        const isMatch = matchSet.has(sourceKey)
                        const cellBg = isCurrentMatch
                          ? 'rgba(245, 158, 11, 0.36)'
                          : isMatch
                            ? 'rgba(245, 158, 11, 0.16)'
                            : isFrozenRow
                              ? arkmeTheme.menu
                              : undefined
                        const displayText = virtualizeRows
                          ? (cell?.text ?? '').replace(/\r?\n/gu, ' ')
                          : (cell?.text ?? '')
                        const virtualHeight = virtualizeRows ? (span?.rowSpan ?? 1) * ESTIMATED_ROW_HEIGHT : undefined

                        return (
                          <td
                            key={colIdx}
                            data-cell-coord={sourceKey}
                            rowSpan={span && span.rowSpan > 1 ? span.rowSpan : undefined}
                            colSpan={span && span.colSpan > 1 ? span.colSpan : undefined}
                            onClick={() => setActiveCoord({ row: sourceRow, col: sourceCol })}
                            style={{
                              ...(stickyTop !== undefined && !(span && span.rowSpan > 1) ? { position: 'sticky', top: stickyTop, zIndex: 3 } : {}),
                              ...(virtualizeRows
                                ? {
                                  height: virtualHeight,
                                  maxHeight: virtualHeight,
                                  padding: '0 8px',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }
                                : {
                                  padding: '5px 8px',
                                  minHeight: 30,
                                  whiteSpace: 'pre-wrap',
                                  overflowWrap: 'anywhere',
                                }),
                              borderRight: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16))',
                              borderBottom: isHeaderRow
                                ? '2px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28))'
                                : '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16))',
                              background: cellBg,
                              outline: isActive ? '2px solid var(--dsw-alias-state-business-primary, #3964fe)' : undefined,
                              outlineOffset: isActive ? -2 : undefined,
                              textAlign: cell?.align ?? (cell?.kind === 'number' || cell?.kind === 'date' ? 'right' : 'left'),
                              fontWeight: isHeaderRow ? 600 : 400,
                              fontVariantNumeric: cell?.kind === 'number' || cell?.kind === 'date' ? 'tabular-nums' : undefined,
                              color: cell?.kind === 'error' ? '#dc2626' : arkmeTheme.text,
                              verticalAlign: 'middle',
                              cursor: 'cell',
                            }}
                          >
                            {displayText}
                          </td>
                        )
                      })}
                      {rightSpacerPx > 0 && <td aria-hidden="true" style={{ padding: 0, border: 0 }} />}
                    </tr>
                  )
                  if (!insertTopSpacerBefore) return rowElement
                  return [
                    <tr key="__top-spacer__" aria-hidden="true" style={{ height: topSpacerPx }}>
                      <td colSpan={totalRenderedCols} style={{ padding: 0, border: 0 }} />
                    </tr>,
                    rowElement,
                  ]
                })}
                {bottomSpacerPx > 0 && (
                  <tr aria-hidden="true" style={{ height: bottomSpacerPx }}>
                    <td
                      colSpan={1 + (leftSpacerPx > 0 ? 1 : 0) + visibleColIndices.length + (rightSpacerPx > 0 ? 1 : 0)}
                      style={{ padding: 0, border: 0 }}
                    />
                  </tr>
                )}
              </tbody>
            </table>

            {(virtualizeRows || virtualizeCols) && (
              <div style={{ padding: '8px 16px', fontSize: 12, color: arkmeTheme.tertiary }}>
                {`虚拟滚动视图：已渲染第 ${renderRowStart + 1}–${renderRowEnd} 行（共 ${sheet.rowCount} 行）· 第 ${columnIndexToLabel(renderColStart)}–${columnIndexToLabel(Math.max(renderColStart, renderColEnd - 1))} 列（共 ${sheet.colCount} 列）`}
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Sheet Tab Bar */}
      <div
        role="tablist"
        aria-label={tr('工作表列表')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '8px 14px',
          borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18))',
          background: arkmeTheme.menu,
          overflowX: 'auto',
          flexShrink: 0,
        }}
      >
        {workbook.sheets.map((item, idx) => {
          const selected = idx === safeSheetIndex
          return (
            <button
              key={`${item.name}-${idx}`}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setSheetIndex(idx)}
              style={{
                height: 28,
                padding: '0 12px',
                borderRadius: 7,
                border: selected
                  ? '1px solid var(--dsw-alias-state-business-primary, #3964fe)'
                  : '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2))',
                background: selected
                  ? 'var(--dsw-alias-state-business-primary, #3964fe)'
                  : 'transparent',
                color: selected ? '#fff' : arkmeTheme.text,
                fontSize: 12,
                fontWeight: selected ? 600 : 500,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              {item.name}
              {item.hidden ? ' (隐藏)' : ''}
            </button>
          )
        })}
      </div>
    </div>
  )
}
