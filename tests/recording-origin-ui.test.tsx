// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingOriginSummary } from '../src/recording-origin-shared.js'
import {
  FileOriginChip,
  SingleOriginHeaderPill,
  TranscriptOriginBadge,
  TranscriptOriginPopover,
  computeOriginPopoverPosition,
  type TranscriptOriginPopoverTarget,
} from '../src/client/recordings/RecordingOriginBadge.js'
import { RecordingOriginBar } from '../src/client/recordings/RecordingOriginBar.js'
import {
  RECORDING_ORIGIN_INDICATORS_STORAGE_KEY,
  buildOriginVisualMap,
  localizeFallbackOriginDisplayName,
  localizedOriginDisplayName,
  readOriginIndicatorsPreference,
  recordingOriginsEqual,
  shouldShowInlineOriginBadges,
  soloOriginVisibility,
  toggleOriginVisibility,
  writeOriginIndicatorsPreference,
} from '../src/client/recordings/recording-origin-presentation.js'
import { connectArkmeLocale } from '../src/client/locale.js'
import { useState } from 'react'

const mock = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mock.call,
}))
import { ArkmeRecordingFiles } from '../src/client/recordings/ArkmeRecordingFiles.js'
import { RecordingSnapshotDialog } from '../src/client/recordings/RecordingSnapshotDialog.js'
import { recordingVisibleTimelineItems } from '../src/client/recordings/ArkmeRecordingTimeline.js'
import { useRecordingOriginFilter } from '../src/client/recordings/useRecordingOriginFilter.js'
import type { PublicRecordingImportHistoryItem } from '../src/recording-import-shared.js'
import type { ArkmeRecordingDay } from '../src/types.js'
import { useRef } from 'react'

const pendantA: ArkmeRecordingOriginSummary = {
  originKey: 'arkme-recording-origin-v1.pendantA',
  originKind: 'pendant',
  displayName: '吊坠 A1F8',
  shortSuffix: 'A1F8',
  uploadChannel: 'case_wifi',
  provenance: 'verified_hardware',
  sessionCount: 2,
}

const pendantB: ArkmeRecordingOriginSummary = {
  originKey: 'arkme-recording-origin-v1.pendantB',
  originKind: 'pendant',
  displayName: '吊坠 B2F8',
  shortSuffix: 'B2F8',
  uploadChannel: 'case_wifi',
  provenance: 'verified_hardware',
  sessionCount: 1,
}

const pendantSingle: ArkmeRecordingOriginSummary = {
  originKey: 'arkme-recording-origin-v1.pendantSingle',
  originKind: 'pendant',
  displayName: '吊坠 A1F8',
  shortSuffix: 'F8',
  uploadChannel: 'case_wifi',
  provenance: 'verified_hardware',
  sessionCount: 2,
}

const pcImport: ArkmeRecordingOriginSummary = {
  originKey: 'arkme-recording-origin-v1.pcImport',
  originKind: 'manual_import',
  displayName: 'PC 手动上传',
  uploadChannel: 'pc_import',
  provenance: 'client_declared',
  fileNames: ['zoom_review.m4a', 'design_sync.wav'],
  sessionCount: 2,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  mock.call.mockReset()
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

describe('recording origin UI components', () => {
  it('renders SingleOriginHeaderPill quietly and triggers navigation to files tab', async () => {
    const onOpenFiles = vi.fn()
    await act(async () => {
      root.render(<SingleOriginHeaderPill origin={pendantA} onOpenFiles={onOpenFiles} />)
    })
    const pill = host.querySelector<HTMLButtonElement>('[data-recording-single-origin]')!
    expect(pill.textContent).toContain('吊坠 A1F8')
    expect(pill.style.fontSize).toBe('11px')
    expect(pill.title).toContain('充电盒 Wi-Fi 自动同步')
    expect(pill.title).toContain('硬件身份已校验')
    await act(async () => { pill.click() })
    expect(onOpenFiles).toHaveBeenCalledOnce()

    // Tagged manual import must NOT duplicate "Zoom 会议 · Zoom 会议" in SingleOriginHeaderPill
    const tagged: ArkmeRecordingOriginSummary = {
      originKey: 'arkme-recording-origin-v1.zoom',
      originKind: 'manual_import',
      displayName: 'Zoom 会议',
      sourceTag: 'Zoom 会议',
      uploadChannel: 'pc_import',
      provenance: 'client_declared',
    }
    await act(async () => {
      root.render(<SingleOriginHeaderPill origin={tagged} onOpenFiles={onOpenFiles} />)
    })
    const taggedPill = host.querySelector<HTMLButtonElement>('[data-recording-single-origin]')!
    expect(taggedPill.textContent).toBe('Zoom 会议')
  })

  it('supports toggle, anti-blank auto-reset, solo, and hover slot callbacks in RecordingOriginBar', async () => {
    const visuals = buildOriginVisualMap([pendantA, pendantB, pcImport])
    const allKeys = visuals.list.map(v => v.origin.originKey)
    const hovered: Array<string | null> = []

    function Harness() {
      const [selected, setSelected] = useState<readonly string[] | null>(null)
      return <RecordingOriginBar
        visuals={visuals.list}
        selectedOriginKeys={selected}
        onToggleOrigin={key => setSelected(cur => toggleOriginVisibility(cur, allKeys, key))}
        onSoloOrigin={key => setSelected(cur => soloOriginVisibility(cur, allKeys, key))}
        onResetAll={() => setSelected(null)}
        onHoverSlot={slot => { hovered.push(slot) }}
      />
    }

    await act(async () => { root.render(<Harness />) })
    const pill0 = host.querySelector<HTMLButtonElement>('[data-recording-origin-pill="o0"]')!
    const pill1 = host.querySelector<HTMLButtonElement>('[data-recording-origin-pill="o1"]')!
    const pill2 = host.querySelector<HTMLButtonElement>('[data-recording-origin-pill="o2"]')!

    // Collision-adaptive pendant labels (both end with F8 -> expand to 4 chars!)
    expect(pill0.textContent).toContain('吊坠 · A1F8')
    expect(pill1.textContent).toContain('吊坠 · B2F8')
    expect(pill2.textContent).toContain('PC 手动上传')
    expect(pill0.getAttribute('aria-pressed')).toBe('true')

    // Click to hide pendantA -> shows "已隐藏 1 个来源" + reset button
    await act(async () => { pill0.click() })
    expect(pill0.getAttribute('aria-pressed')).toBe('false')
    expect(host.textContent).toContain('已隐藏 1 个来源')

    // Hide pendantB too -> only pcImport visible
    await act(async () => { pill1.click() })
    expect(host.textContent).toContain('已隐藏 2 个来源')

    // Anti-blank rule: hiding the last remaining visible origin resets to ALL visible!
    await act(async () => { pill2.click() })
    expect(pill0.getAttribute('aria-pressed')).toBe('true')
    expect(pill1.getAttribute('aria-pressed')).toBe('true')
    expect(pill2.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[data-recording-origin-reset]')).toBeNull()

    // Solo button shows only pendantA, reset brings all back
    const soloBtn = host.querySelector<HTMLButtonElement>('[aria-label="仅看 吊坠 A1F8"]')!
    await act(async () => { soloBtn.click() })
    expect(pill0.getAttribute('aria-pressed')).toBe('true')
    expect(pill1.getAttribute('aria-pressed')).toBe('false')
    expect(pill2.getAttribute('aria-pressed')).toBe('false')

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-recording-origin-reset]')!.click() })
    expect(pill1.getAttribute('aria-pressed')).toBe('true')
    expect(hovered).toEqual([])
  })

  it('opens lifted TranscriptOriginPopover from stateless TranscriptOriginBadge with Plan A filename and solo action', async () => {
    const visuals = buildOriginVisualMap([pendantA, pcImport])
    const manualVisual = visuals.byKey.get(pcImport.originKey)!
    const onSolo = vi.fn(), onToggle = vi.fn(), onReset = vi.fn(), onFiles = vi.fn()

    function PopoverHarness() {
      const [target, setTarget] = useState<TranscriptOriginPopoverTarget>()
      return <>
        <TranscriptOriginBadge
          visual={manualVisual}
          fileName="zoom_review.m4a"
          expanded={target !== undefined}
          onOpenPopover={(visual, anchor, fileName) => {
            const pos = computeOriginPopoverPosition(anchor)
            setTarget(cur => (cur?.anchor === anchor ? undefined : { visual, anchor, ...pos, ...(fileName ? { fileName } : {}) }))
          }}
        />
        <TranscriptOriginPopover
          target={target}
          isSolo={false}
          onClose={() => setTarget(undefined)}
          onSolo={onSolo}
          onToggleVisibility={onToggle}
          onResetAll={onReset}
          onOpenFiles={onFiles}
        />
      </>
    }

    await act(async () => { root.render(<PopoverHarness />) })

    const badge = host.querySelector<HTMLButtonElement>('[data-recording-origin-badge]')!
    expect(badge.textContent).toBe('PC导入')
    expect(badge.title).toContain('文件：zoom_review.m4a')

    await act(async () => { badge.click() })
    const menu = document.querySelector<HTMLDivElement>('[role="menu"][aria-label="录音来源操作"]')!
    expect(menu.textContent).toContain('zoom_review.m4a')
    expect(menu.textContent).toContain('PC 手动上传')

    // Scrolling inside the lifted popover must NOT close it.
    await act(async () => { menu.dispatchEvent(new Event('scroll', { bubbles: false })) })
    expect(document.querySelector('[role="menu"][aria-label="录音来源操作"]')).not.toBeNull()

    const soloItem = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(btn => btn.textContent === '仅看此来源')!
    await act(async () => { soloItem.click() })
    expect(onSolo).toHaveBeenCalledWith(pcImport.originKey)
  })

  it('uses explicit hasCustomAlias instead of Chinese displayName regex and checks structural origin equality', () => {
    const defaultPendant: ArkmeRecordingOriginSummary = { ...pendantA, hasCustomAlias: false }
    const aliasedPendant: ArkmeRecordingOriginSummary = { ...pendantB, displayName: '吊坠 办公室', hasCustomAlias: true }
    const visuals = buildOriginVisualMap([defaultPendant, aliasedPendant])
    expect(visuals.byKey.get(defaultPendant.originKey)?.pillLabel).toBe('吊坠 · A1F8')
    expect(visuals.byKey.get(aliasedPendant.originKey)?.pillLabel).toBe('吊坠 办公室')
    expect(recordingOriginsEqual([defaultPendant], [{ ...defaultPendant }])).toBe(true)
    expect(recordingOriginsEqual([defaultPendant], [aliasedPendant])).toBe(false)
  })

  it('displays origin chips in ArkmeRecordingFiles and syncs with active origin filter', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const historyItems: PublicRecordingImportHistoryItem[] = [
      {
        taskKey: 't1', sessionRef: 's1', ownership: 'self', fileName: 'pendant_seg.opus',
        fileSize: 1024, parsedSize: 1024, durationMillis: 60_000, startAtMillis: day + 1000, endAtMillis: day + 61_000,
        progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: day + 1000, updatedAtMillis: day + 61_000,
        origin: pendantSingle,
      },
      {
        taskKey: 't2', sessionRef: 's2', ownership: 'self', fileName: 'zoom_review.m4a',
        fileSize: 2048, parsedSize: 2048, durationMillis: 120_000, startAtMillis: day + 70_000, endAtMillis: day + 190_000,
        progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: day + 70_000, updatedAtMillis: day + 190_000,
        origin: pcImport,
      },
      {
        taskKey: 't3', sessionRef: 's3', ownership: 'self', fileName: 'brand_new_processing.wav',
        fileSize: 4096, parsedSize: 4096, durationMillis: 90_000, startAtMillis: day + 200_000, endAtMillis: day + 290_000,
        progress: null, status: 'processing', statusDetail: '处理中', createdAtMillis: day + 200_000, updatedAtMillis: day + 290_000,
        origin: {
          originKey: 'arkme-recording-origin-v1.notYetInLegend',
          originKind: 'manual_import',
          displayName: '新导入备注',
          sourceTag: '新导入备注',
          uploadChannel: 'pc_import',
          provenance: 'client_declared',
        },
      },
    ]
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false, nextOffset: 0 } }
      if (operation === 'recordings.import.history') return { items: historyItems, hasMore: false, offset: 0 }
      if (operation === 'recordings.files.storage') return { items: [] }
      return {}
    })
    const visuals = buildOriginVisualMap([pendantSingle, pcImport])
    const onReset = vi.fn()
    // Multi-source (unfiltered): every row displays its origin chip.
    await act(async () => {
      root.render(<ArkmeRecordingFiles
        accountKey="test:42"
        dateStamp={day}
        refreshRevision={0}
        active
        selectedOriginKeys={null}
        originVisualsByKey={visuals.byKey}
        onResetOriginFilter={onReset}
        onChanged={() => {}}
      />)
    })
    const allRows = host.querySelectorAll('[data-recording-file-key]')
    expect(allRows).toHaveLength(3)
    expect(allRows[0]?.textContent).toContain('吊坠 · F8')
    expect(allRows[1]?.textContent).toContain('PC 手动上传')

    // Single-source filter: pendantSingle (selected, redundant chip hidden) + brand_new_processing.wav (exempt because its origin isn't in the legend yet); Hidden: pcImport!
    await act(async () => {
      root.render(<ArkmeRecordingFiles
        accountKey="test:42"
        dateStamp={day}
        refreshRevision={0}
        active
        selectedOriginKeys={[pendantSingle.originKey]}
        originVisualsByKey={visuals.byKey}
        onResetOriginFilter={onReset}
        onChanged={() => {}}
      />)
    })

    const rows = host.querySelectorAll('[data-recording-file-key]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.querySelector('[data-recording-file-origin]')).toBeNull()
    expect(rows[1]?.textContent).toContain('brand_new_processing.wav')
    expect(rows[1]?.querySelector('[data-recording-file-origin]')).not.toBeNull()
    expect(host.textContent).toContain('已按设备来源筛选，隐藏了 1 个文件')
  })

  it('displays resolved origin provenance and owner-only serial from recording_device in RecordingSnapshotDialog', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const item: PublicRecordingImportHistoryItem = {
      taskKey: 't1', sessionRef: 's1', ownership: 'self', fileName: 'pendant_seg.opus',
      fileSize: 1024, parsedSize: 1024, durationMillis: 60_000, startAtMillis: day + 1000, endAtMillis: day + 61_000,
      progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: day + 1000, updatedAtMillis: day + 61_000,
      origin: pendantA,
    }
    mock.call.mockResolvedValue({
      session_id: 's1',
      status: 'uploaded',
      recording_kind: 2,
      recording_device: { platform: 'recorder', name: 'Arkme 录音器', serial_number: '2658DB36AE42A1F8' },
      origin: pendantA,
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={item} accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="录音详情"]')!
    expect(dialog.textContent).toContain('录音设备')
    expect(dialog.textContent).toContain('吊坠 A1F8 (2658DB36AE42A1F8)')
    expect(dialog.textContent).toContain('充电盒 Wi-Fi 自动同步 · 硬件身份已校验 · 全天候录音')
  })

  it('labels manual imports as 录音来源 rather than 录音设备 in RecordingSnapshotDialog', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const item: PublicRecordingImportHistoryItem = {
      taskKey: 't2', sessionRef: 's2', ownership: 'self', fileName: 'zoom_review.m4a',
      fileSize: 2048, parsedSize: 2048, durationMillis: 120_000, startAtMillis: day + 70_000, endAtMillis: day + 190_000,
      progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: day + 70_000, updatedAtMillis: day + 190_000,
      origin: pcImport,
    }
    mock.call.mockResolvedValue({
      session_id: 's2',
      status: 'uploaded',
      recording_kind: 3,
      recording_device: { platform: 'desktop', upload_channel: 'pc_import' },
      origin: pcImport,
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={item} accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="录音详情"]')!
    expect(dialog.textContent).toContain('录音来源')
    expect(dialog.textContent).toContain('PC 手动上传')
    expect(dialog.textContent).toContain('PC 端手动导入 · 客户端上报来源 · 文件导入')
  })

  it('labels redacted shared or empty-device snapshots as 录音来源 rather than 录音设备 in RecordingSnapshotDialog (Cross-Repo P1-2)', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const item: PublicRecordingImportHistoryItem = {
      taskKey: 't-shared', sessionRef: 's-shared', ownership: 'other', fileName: 'shared.wav',
      fileSize: 1024, parsedSize: 1024, durationMillis: 60_000, startAtMillis: day + 90_000, endAtMillis: day + 150_000,
      progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: day + 90_000, updatedAtMillis: day + 150_000,
    }
    mock.call.mockResolvedValue({
      session_id: 's-shared',
      status: 'uploaded',
      recording_kind: 0,
      ingest_origin: 0,
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={item} accountKey="test:42" onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="录音详情"]')!
    expect(dialog.textContent).toContain('录音来源')
    expect(dialog.textContent).not.toContain('录音设备')
  })

  it('portals +N overflow menu to document.body outside overflowX container and preserves 11px chip font (P1-6 & P2-12)', async () => {
    const manyOrigins: ArkmeRecordingOriginSummary[] = Array.from({ length: 7 }, (_, i) => ({
      originKey: `arkme-recording-origin-v1.p${String(i)}`,
      originKind: 'pendant' as const,
      displayName: `吊坠 000${String(i)}`,
      shortSuffix: `0${String(i)}`,
      uploadChannel: 'case_wifi' as const,
      provenance: 'verified_hardware' as const,
      sessionCount: 1,
    }))
    const visuals = buildOriginVisualMap(manyOrigins)
    const onHoverSlot = vi.fn()
    const onToggle = vi.fn()
    const onSolo = vi.fn()
    await act(async () => {
      root.render(<RecordingOriginBar
        visuals={visuals.list}
        selectedOriginKeys={null}
        onToggleOrigin={onToggle}
        onSoloOrigin={onSolo}
        onResetAll={() => {}}
        onHoverSlot={onHoverSlot}
      />)
    })
    // Chip fontSize must stay 11px (not overwritten by `font: inherit`)
    const pill0 = host.querySelector<HTMLButtonElement>('[data-recording-origin-pill="o0"]')!
    expect(pill0.style.fontSize).toBe('11px')

    // Click +2 overflow button -> menu renders in document.body (outside host's overflowX container!)
    const overflowBtn = host.querySelector<HTMLButtonElement>('[aria-label="还有 2 个录音来源"]')!
    await act(async () => { overflowBtn.click() })
    expect(host.querySelector('[role="menu"][aria-label="更多录音来源"]')).toBeNull()
    const portalMenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="更多录音来源"]')!
    expect(portalMenu).not.toBeNull()
    expect(portalMenu.textContent).toContain('吊坠 · 05')
    expect(portalMenu.textContent).toContain('吊坠 · 06')

    // Scrolling INSIDE the portal menu must NOT close it (Round-2 P2-1)
    await act(async () => { portalMenu.dispatchEvent(new Event('scroll', { bubbles: false })) })
    expect(document.body.querySelector('[role="menu"][aria-label="更多录音来源"]')).not.toBeNull()

    // Shrinking visuals below overflow threshold auto-closes the popover & cleans listeners (Round-2 P2-2)
    const shrunk = buildOriginVisualMap(manyOrigins.slice(0, 3))
    await act(async () => {
      root.render(<RecordingOriginBar
        visuals={shrunk.list}
        selectedOriginKeys={null}
        onToggleOrigin={onToggle}
        onSoloOrigin={onSolo}
        onResetAll={() => {}}
        onHoverSlot={onHoverSlot}
      />)
    })
    expect(document.body.querySelector('[role="menu"][aria-label="更多录音来源"]')).toBeNull()

    // Crossing the visuals.length < 2 <-> >= 2 boundary must preserve React hook ordering (P0 regression)
    const singleOrigin = buildOriginVisualMap(manyOrigins.slice(0, 1))
    await act(async () => {
      root.render(<RecordingOriginBar
        visuals={singleOrigin.list}
        selectedOriginKeys={null}
        onToggleOrigin={onToggle}
        onSoloOrigin={onSolo}
        onResetAll={() => {}}
        onHoverSlot={onHoverSlot}
      />)
    })
    expect(host.querySelector('[data-recording-origin-pill]')).toBeNull()

    const twoOrigins = buildOriginVisualMap(manyOrigins.slice(0, 2))
    await act(async () => {
      root.render(<RecordingOriginBar
        visuals={twoOrigins.list}
        selectedOriginKeys={null}
        onToggleOrigin={onToggle}
        onSoloOrigin={onSolo}
        onResetAll={() => {}}
        onHoverSlot={onHoverSlot}
      />)
    })
    expect(host.querySelectorAll('[data-recording-origin-pill]')).toHaveLength(2)
  })

  it('renders TranscriptOriginBadge as non-interactive pill when readOnly is true (Round-2 P1-2)', async () => {
    const visuals = buildOriginVisualMap([pendantA, pcImport])
    const manualVisual = visuals.byKey.get(pcImport.originKey)!
    await act(async () => {
      root.render(<TranscriptOriginBadge visual={manualVisual} fileName="history.m4a" readOnly />)
    })
    const badge = host.querySelector<HTMLElement>('[data-recording-origin-badge]')!
    expect(badge.tagName).toBe('SPAN')
    expect(badge.textContent).toBe('PC导入')
    expect(badge.title).toContain('文件：history.m4a')
    await act(async () => { badge.click() })
    expect(document.querySelector('[role="menu"][aria-label="录音来源操作"]')).toBeNull()
  })

  it('retains all originKeys across mixed-origin aggregate timeline buckets (>maxNodes)', () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      itemId: `i-${String(idx)}`,
      startAtMillis: 1_000 + idx * 1_000,
      endAtMillis: 1_500 + idx * 1_000,
      speakerKey: 's1',
      speakerLabel: '张三',
      speakerColorIndex: 0,
      isBackground: false,
      originKey: idx % 2 === 0 ? pendantA.originKey : pcImport.originKey,
    }))
    const buckets = recordingVisibleTimelineItems(items, 0, 12_000, 2)
    expect(buckets).toHaveLength(2)
    expect(buckets[0]?.originKeys).toEqual([pendantA.originKey, pcImport.originKey])
    expect(buckets[1]?.originKeys).toEqual([pcImport.originKey, pendantA.originKey])
  })

  it('skips server transcript fetch on files tab, exposes non-blocking refresh error, and resumes aborted retry on tab return (P1-1 & P1-3)', async () => {
    vi.useFakeTimers()
    try {
      const dayStamp = new Date(2026, 10, 18).getTime()
      const makeTranscript = (viewRef: string, speakerLabel: string, nextCursor = 'c1'): ArkmeRecordingDay['transcript'] => ({
        state: 'ready',
        message: '',
        dateStamp: dayStamp,
        transcriptSource: 'system',
        viewRef,
        presentationRef: viewRef,
        nextCursor,
        processingCount: 0,
        totalDurationMillis: 60_000,
        origins: [pendantA, pcImport],
        items: [{
          itemId: 'i1',
          sessionKey: 's1',
          transcriptSource: 'system',
          originKey: pendantA.originKey,
          startAtMillis: dayStamp + 1000,
          endAtMillis: dayStamp + 2000,
          speakerKey: 'spk1',
          speakerLabel,
          speakerColorIndex: 0,
          isBackground: false,
          soundSource: 'microphone',
          containsPlayback: false,
          text: 'hello',
          textStartOffset: 0,
          textEndOffset: 5,
          textTotalLength: 5,
        }],
      })
      const baseDay: ArkmeRecordingDay = {
        dateStamp: dayStamp,
        totalDurationMillis: 60_000,
        summary: { state: 'empty', items: [], message: '' },
        timeline: { state: 'empty', items: [], message: '' },
        transcript: makeTranscript('v1', '原人名', 'next-1'),
      }

      let latestHook!: ReturnType<typeof useRecordingOriginFilter>
      function Harness({ activeTab, day }: { activeTab: 'transcript' | 'files'; day: ArkmeRecordingDay }) {
        const ref = useRef<HTMLElement>(null)
        latestHook = useRecordingOriginFilter({
          active: true,
          activeTab,
          day,
          dayScope: `test:42:${String(dayStamp)}`,
          detailSectionRef: ref,
          onBeforeOriginChange: () => {},
          onBeforeFilteredPageCommit: () => {},
          formatError: err => err instanceof Error ? err.message : String(err),
        })
        return <section ref={ref} />
      }

      // 1. Mount on files tab & solo pendantA -> ZERO server transcript queries!
      await act(async () => {
        root.render(<Harness activeTab="files" day={baseDay} />)
      })
      await act(async () => { latestHook.handleSoloOrigin(pendantA.originKey) })
      await act(async () => { vi.advanceTimersByTime(300) })
      expect(mock.call).not.toHaveBeenCalled()

      // 2. Switch to transcript tab -> hydrates filtered page cleanly.
      mock.call.mockResolvedValueOnce(makeTranscript('v1', '原人名', ''))
      await act(async () => {
        root.render(<Harness activeTab="transcript" day={baseDay} />)
      })
      await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve() })
      expect(mock.call).toHaveBeenCalledTimes(1)
      expect(latestHook.serverFilteredPage?.items[0]?.speakerLabel).toBe('原人名')
      expect(latestHook.activeOriginRefreshError).toBeNull()

      // 3. Explicit retry (e.g. after speaker edit) fails with network error -> preserves items AND exposes non-blocking activeOriginRefreshError!
      mock.call.mockRejectedValueOnce(new Error('network timeout'))
      await act(async () => { latestHook.retryOriginFilter() })
      await act(async () => { vi.advanceTimersByTime(10); await Promise.resolve() })
      expect(latestHook.serverFilteredPage?.items[0]?.speakerLabel).toBe('原人名')
      expect(latestHook.activeOriginFilterError).toBeNull()
      expect(latestHook.activeOriginRefreshError).toBe('network timeout')

      // 4. Retry starts, user switches to files tab mid-flight (aborting), then returns to transcript -> retry token was NOT prematurely consumed so return completes refresh!
      let resolvePending!: (v: ArkmeRecordingDay['transcript']) => void
      mock.call.mockImplementationOnce(() => new Promise(resolve => { resolvePending = resolve }))
      await act(async () => { latestHook.retryOriginFilter() })
      await act(async () => { vi.advanceTimersByTime(10) })
      // Switch to files tab while in-flight
      await act(async () => { root.render(<Harness activeTab="files" day={baseDay} />) })
      // Resolve the aborted promise
      resolvePending(makeTranscript('v2-aborted', '不应生效', ''))
      await act(async () => { await Promise.resolve() })
      expect(latestHook.serverFilteredPage?.items[0]?.speakerLabel).toBe('原人名')

      // Switch back to transcript -> automatically resumes refresh and updates speakerLabel!
      mock.call.mockResolvedValueOnce(makeTranscript('v2', '新人名', ''))
      await act(async () => { root.render(<Harness activeTab="transcript" day={baseDay} />) })
      await act(async () => { vi.advanceTimersByTime(10); await Promise.resolve() })
      expect(latestHook.serverFilteredPage?.items[0]?.speakerLabel).toBe('新人名')
      expect(latestHook.activeOriginRefreshError).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('localizes default pendant (2-digit shortSuffix), multi legacy_hardware, and FileOriginChip fallback in English locale', async () => {
    const disconnectEn = connectArkmeLocale({ getLocale: () => ({ active: 'en-US' }), subscribe: () => () => {} })
    try {
      const singlePendant: ArkmeRecordingOriginSummary = {
        originKey: 'arkme-recording-origin-v1.p-en',
        originKind: 'pendant',
        displayName: '吊坠 A1F8',
        shortSuffix: 'F8',
        uploadChannel: 'case_wifi',
        provenance: 'verified_hardware',
        hasCustomAlias: false,
        sessionCount: 1,
      }
      expect(localizedOriginDisplayName(singlePendant)).toBe('Pendant A1F8')

      const hw1: ArkmeRecordingOriginSummary = {
        originKey: 'arkme-recording-origin-v1.hw1',
        originKind: 'legacy_hardware',
        displayName: '录音硬件 99A1',
        uploadChannel: 'case_wifi',
        provenance: 'inferred_legacy',
        sessionCount: 1,
      }
      const hw2: ArkmeRecordingOriginSummary = {
        originKey: 'arkme-recording-origin-v1.hw2',
        originKind: 'legacy_hardware',
        displayName: '录音硬件 77B2',
        uploadChannel: 'case_wifi',
        provenance: 'inferred_legacy',
        sessionCount: 1,
      }
      expect(localizedOriginDisplayName(hw1)).toBe('Recording Hardware 99A1')
      const visuals = buildOriginVisualMap([hw1, hw2])
      expect(visuals.byKey.get(hw1.originKey)?.badgeLabel).not.toContain('录音硬件')
      expect(visuals.byKey.get(hw1.originKey)?.pillLabel).toContain('Recording')
      expect(visuals.byKey.get(hw1.originKey)?.pillLabel).not.toContain('录音硬件')

      await act(async () => {
        root.render(<div>
          <SingleOriginHeaderPill origin={singlePendant} />
          <FileOriginChip fallbackOrigin={singlePendant} />
        </div>)
      })
      const headerPill = host.querySelector('[data-recording-single-origin]')!
      expect(headerPill.textContent).toBe('Pendant A1F8')
      const fileChip = host.querySelector('[data-recording-file-origin]')!
      expect(fileChip.textContent).toBe('Pendant A1F8')
      expect(localizeFallbackOriginDisplayName('吊坠 A1F8')).toBe('Pendant A1F8')
      expect(localizeFallbackOriginDisplayName('录音硬件 99A1')).toBe('Recording Hardware 99A1')
      expect(localizeFallbackOriginDisplayName('电脑麦克风')).toBe('Computer Mic')
      expect(localizeFallbackOriginDisplayName('PC 手动上传')).toBe('PC Manual Upload')
      expect(localizeFallbackOriginDisplayName('我的定制设备')).toBe('我的定制设备')
    } finally {
      disconnectEn()
      const restoreZh = connectArkmeLocale({ getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} })
      restoreZh()
    }
  })

  it('does not force multi-page refetch on unchanged retainedSnapshot background polls while explicit retry still refreshes', async () => {
    vi.useFakeTimers()
    try {
      const dayStamp = new Date(2026, 10, 19).getTime()
      const makePage = (viewRef: string, cursor: string, itemId: string, speakerLabel: string, retainedSnapshot = true): ArkmeRecordingDay['transcript'] => ({
        state: 'ready',
        message: '',
        dateStamp: dayStamp,
        transcriptSource: 'system',
        viewRef,
        presentationRef: viewRef,
        retainedSnapshot,
        nextCursor: cursor,
        processingCount: 0,
        totalDurationMillis: 60_000,
        origins: [pendantA, pcImport],
        items: [{
          itemId,
          sessionKey: 's1',
          transcriptSource: 'system',
          originKey: pendantA.originKey,
          startAtMillis: dayStamp + 1000,
          endAtMillis: dayStamp + 2000,
          speakerKey: 'spk1',
          speakerLabel,
          speakerColorIndex: 0,
          isBackground: false,
          soundSource: 'microphone',
          containsPlayback: false,
          text: itemId,
          textStartOffset: 0,
          textEndOffset: itemId.length,
          textTotalLength: itemId.length,
        }],
      })
      const makeDay = (baseViewRef: string): ArkmeRecordingDay => ({
        dateStamp: dayStamp,
        totalDurationMillis: 60_000,
        summary: { state: 'empty', items: [], message: '' },
        timeline: { state: 'empty', items: [], message: '' },
        transcript: makePage(baseViewRef, 'next-base', 'base-1', '原人名', true),
      })

      let latestHook!: ReturnType<typeof useRecordingOriginFilter>
      function Harness({ day }: { day: ArkmeRecordingDay }) {
        const ref = useRef<HTMLElement>(null)
        latestHook = useRecordingOriginFilter({
          active: true,
          activeTab: 'transcript',
          day,
          dayScope: `test:42:${String(dayStamp)}`,
          detailSectionRef: ref,
          onBeforeOriginChange: () => {},
          onBeforeFilteredPageCommit: () => {},
          formatError: err => err instanceof Error ? err.message : String(err),
        })
        return <section ref={ref} />
      }

      // 1. Solo pendantA -> initial page 1 + loadMore page 2.
      mock.call.mockResolvedValueOnce(makePage('fv1', 'cursor-p2', 'p1-item', '原人名', true))
      await act(async () => { root.render(<Harness day={makeDay('base-v1')} />) })
      await act(async () => { latestHook.handleSoloOrigin(pendantA.originKey) })
      await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve() })
      expect(mock.call).toHaveBeenCalledTimes(1)

      mock.call.mockResolvedValueOnce(makePage('fv1', '', 'p2-item', '原人名', true))
      await act(async () => { await latestHook.filteredPages.next() })
      expect(mock.call).toHaveBeenCalledTimes(2)
      expect(latestHook.serverFilteredPage?.items.map(i => i.itemId)).toEqual(['p1-item', 'p2-item'])

      // 2. Background poll updates base day viewRef, but filtered origin page's viewRef/presentationRef is unchanged.
      // MUST only fetch page 1 and MUST NOT force re-fetching page 2!
      mock.call.mockResolvedValueOnce(makePage('fv1', 'cursor-p2', 'p1-item', '原人名', true))
      await act(async () => { root.render(<Harness day={makeDay('base-v2')} />) })
      await act(async () => { vi.advanceTimersByTime(10); await Promise.resolve(); await Promise.resolve() })
      expect(mock.call).toHaveBeenCalledTimes(3)
      expect(latestHook.serverFilteredPage?.items.map(i => i.itemId)).toEqual(['p1-item', 'p2-item'])

      // 3. Explicit retry (e.g. after speaker edit on retainedSnapshot) MUST force refresh page 2 as well!
      mock.call.mockResolvedValueOnce(makePage('fv1', 'cursor-p2', 'p1-item', '新人名', true))
      mock.call.mockResolvedValueOnce(makePage('fv1', '', 'p2-item', '新人名', true))
      await act(async () => { latestHook.retryOriginFilter() })
      await act(async () => { vi.advanceTimersByTime(10); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
      expect(mock.call).toHaveBeenCalledTimes(5)
      expect(latestHook.serverFilteredPage?.items.map(i => i.speakerLabel)).toEqual(['新人名', '新人名'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('auto-hides inline origin badges when filtered to a single origin and persists global hide preference', async () => {
    expect(shouldShowInlineOriginBadges({ indicatorsVisible: true, totalOriginCount: 3, selectedOriginKeys: null })).toBe(true)
    expect(shouldShowInlineOriginBadges({ indicatorsVisible: true, totalOriginCount: 3, selectedOriginKeys: ['a', 'b'] })).toBe(true)
    expect(shouldShowInlineOriginBadges({ indicatorsVisible: true, totalOriginCount: 3, selectedOriginKeys: ['a'] })).toBe(false)
    expect(shouldShowInlineOriginBadges({ indicatorsVisible: false, totalOriginCount: 3, selectedOriginKeys: null })).toBe(false)
    expect(shouldShowInlineOriginBadges({ indicatorsVisible: true, totalOriginCount: 1, selectedOriginKeys: null })).toBe(false)

    window.localStorage.removeItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY)
    expect(readOriginIndicatorsPreference()).toBe(true)
    writeOriginIndicatorsPreference(false)
    expect(readOriginIndicatorsPreference()).toBe(false)
    writeOriginIndicatorsPreference(true)
    expect(readOriginIndicatorsPreference()).toBe(true)

    const visuals = buildOriginVisualMap([pendantA, pcImport])
    const onHideIndicators = vi.fn()
    await act(async () => {
      root.render(<RecordingOriginBar
        visuals={visuals.list}
        selectedOriginKeys={null}
        onToggleOrigin={() => {}}
        onSoloOrigin={() => {}}
        onResetAll={() => {}}
        onHoverSlot={() => {}}
        onHideIndicators={onHideIndicators}
      />)
    })
    const hideBtn = host.querySelector<HTMLButtonElement>('[data-recording-origin-hide-all]')!
    expect(hideBtn.textContent).toBe('隐藏来源')
    await act(async () => { hideBtn.click() })
    expect(onHideIndicators).toHaveBeenCalledTimes(1)
  })

  it('renders scannable time-range titles for hardware captures, subdues <1s bumps, and hides redundant file origin chip when filtered to 1 origin', async () => {
    const day = new Date(2026, 10, 18).getTime()
    const longStart = new Date(2026, 10, 18, 15, 49, 0).getTime()
    const longEnd = longStart + 15_899_000 // 4h24m59s -> 20:13
    const bumpStart = new Date(2026, 10, 18, 13, 49, 10).getTime()
    const desktopStart = new Date(2026, 10, 18, 17, 58, 38).getTime()
    const importStart = new Date(2026, 10, 18, 14, 0, 0).getTime()
    const desktopOrigin: ArkmeRecordingOriginSummary = {
      originKey: 'arkme-recording-origin-v1.macbook',
      originKind: 'desktop_mic',
      displayName: 'MacBook Pro (3)',
      uploadChannel: 'pc_direct',
      provenance: 'client_declared',
      platform: 'desktop',
      deviceName: 'MacBook Pro (3)',
    }
    const historyItems: PublicRecordingImportHistoryItem[] = [
      {
        taskKey: 'pendant-long', sessionRef: 's-long', ownership: 'self', fileName: '',
        fileSize: 5_242_880, parsedSize: 5_242_880, durationMillis: 15_899_000,
        startAtMillis: longStart, endAtMillis: longEnd,
        progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: longEnd, updatedAtMillis: longEnd,
        origin: pendantA,
      },
      {
        taskKey: 'pendant-bump', sessionRef: 's-bump', ownership: 'self', fileName: '',
        fileSize: 2_560, parsedSize: 2_560, durationMillis: 680,
        startAtMillis: bumpStart, endAtMillis: bumpStart + 680,
        progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: bumpStart + 680, updatedAtMillis: bumpStart + 680,
        origin: pendantA,
      },
      {
        taskKey: 'desktop-short', sessionRef: 's-desktop', ownership: 'self', fileName: '即我录音-20261118175838-8ea74316.wav',
        fileSize: 238_636, parsedSize: 238_636, durationMillis: 7_456,
        startAtMillis: desktopStart, endAtMillis: desktopStart + 7_456,
        progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: desktopStart + 7_456, updatedAtMillis: desktopStart + 7_456,
        origin: desktopOrigin,
      },
      {
        taskKey: 'import-file', sessionRef: 's-import', ownership: 'self', fileName: '产品评审会.m4a',
        fileSize: 1_048_576, parsedSize: 1_048_576, durationMillis: 3_600_000,
        startAtMillis: importStart, endAtMillis: importStart + 3_600_000,
        progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: importStart, updatedAtMillis: importStart,
        origin: pcImport,
      },
    ]
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false, nextOffset: 0 } }
      if (operation === 'recordings.import.history') return { items: historyItems, hasMore: false, offset: 0 }
      if (operation === 'recordings.files.storage') return { items: [] }
      return {}
    })
    const visuals = buildOriginVisualMap([pendantA, desktopOrigin, pcImport])

    await act(async () => {
      root.render(<ArkmeRecordingFiles
        accountKey="test:42"
        dateStamp={day}
        refreshRevision={0}
        active
        selectedOriginKeys={null}
        originVisualsByKey={visuals.byKey}
        onChanged={() => {}}
      />)
    })

    const longRow = host.querySelector<HTMLLIElement>('[data-recording-file-key="pendant-long"]')!
    expect(longRow.textContent).toContain('15:49–20:13')
    expect(longRow.textContent).toContain('4小时24分')
    expect(longRow.textContent).not.toContain('录音 2026/')
    expect(longRow.querySelector('[data-recording-file-origin]')).not.toBeNull()
    expect(longRow.dataset.recordingFileSubdued).toBeUndefined()

    const bumpRow = host.querySelector<HTMLLIElement>('[data-recording-file-key="pendant-bump"]')!
    expect(bumpRow.textContent).toContain('13:49:10')
    expect(bumpRow.textContent).not.toContain('13:49–13:49')
    expect(bumpRow.textContent).toContain('<1秒')
    expect(bumpRow.textContent).not.toContain('680ms')
    expect(bumpRow.dataset.recordingFileSubdued).toBe('true')

    const desktopRow = host.querySelector<HTMLLIElement>('[data-recording-file-key="desktop-short"]')!
    expect(desktopRow.textContent).toContain('17:58:38–17:58:45')
    expect(desktopRow.textContent).not.toContain('即我录音-')
    expect(desktopRow.textContent).toContain('MacBook Pro (3)')
    expect(desktopRow.textContent).toContain('7秒')

    const importRow = host.querySelector<HTMLLIElement>('[data-recording-file-key="import-file"]')!
    expect(importRow.textContent).toContain('产品评审会.m4a')
    expect(importRow.textContent).toContain('14:00–15:00')
    expect(importRow.textContent).toContain('1小时')
    expect(importRow.querySelector('[data-recording-file-origin]')).not.toBeNull()

    // Filtering down to a single origin hides redundant per-row origin chip on matching rows.
    await act(async () => {
      root.render(<ArkmeRecordingFiles
        accountKey="test:42"
        dateStamp={day}
        refreshRevision={0}
        active
        selectedOriginKeys={[pendantA.originKey]}
        originVisualsByKey={visuals.byKey}
        onChanged={() => {}}
      />)
    })
    const filteredLongRow = host.querySelector<HTMLLIElement>('[data-recording-file-key="pendant-long"]')!
    expect(filteredLongRow.querySelector('[data-recording-file-origin]')).toBeNull()
  })

  it('renders Track-A audio size, battery, explicit 0 B remaining space, 4-state end status, continuous recording, and mobile BLE slice notice in RecordingSnapshotDialog', async () => {
    const baseFile = {
      sessionRef: 's-case-1',
      fileName: 'long.wav',
      startAtMillis: 1_791_936_000_000,
      endAtMillis: 1_791_937_800_000,
      durationMillis: 1_800_000,
      status: 'uploaded' as const,
      origin: pendantA,
    }
    mock.call.mockResolvedValueOnce({
      status: 'uploaded',
      start_at: 1_791_936_000_000,
      end_at: 1_791_937_800_000,
      duration: 1_800_000,
      audio_bytes: 5 * 1024 * 1024,
      origin: pendantA,
      capture_telemetry: {
        start_battery_pct: 94,
        end_battery_pct: 0,
        end_battery_low_voltage: true,
        remaining_storage_bytes: 0,
        end_status: 'storage_full',
        continuous_recording: {
          start_at: 1_791_934_200_000,
          end_at: 1_791_946_200_000,
          total_duration_ms: 12_000_000,
          start_battery_pct: 98,
          end_battery_pct: 0,
          is_final: true,
        },
      },
    })

    await act(async () => {
      root.render(<RecordingSnapshotDialog file={baseFile} accountKey="test:42" onClose={() => {}} />)
    })
    const dlg = document.body.querySelector('dialog')!
    expect(dlg.textContent).toContain('音频大小')
    expect(dlg.textContent).toContain('5.0 MB')
    expect(dlg.textContent).toContain('录音电量')
    expect(dlg.textContent).toContain('94% → 0%（低电量）')
    expect(dlg.textContent).toContain('录音结束剩余空间')
    expect(dlg.textContent).toContain('0 B')
    expect(dlg.textContent).toContain('录音结束状态')
    expect(dlg.textContent).toContain('存储已满自动结束')
    expect(dlg.textContent).toContain('本次连续录音')
    expect(dlg.textContent).toContain('3小时20分')
    expect(dlg.textContent).not.toContain('200分钟')
    expect(dlg.textContent).not.toContain('手机蓝牙同步片段')

    // Verified hardware pendant with mixed day-level channels (uploadChannel: 'unknown')
    // MUST NOT show contradictory "历史同步通道 · 硬件身份已校验" anywhere (pill, popover, dialog),
    // while true inferred_legacy unknown origins retain "历史同步通道 · 历史记录推断".
    const mixedDayPendant: ArkmeRecordingOriginSummary = {
      ...pendantA,
      uploadChannel: 'unknown',
      provenance: 'verified_hardware',
    }
    const legacyUnknown: ArkmeRecordingOriginSummary = {
      originKey: 'arkme-recording-origin-v1.legacy',
      originKind: 'legacy_unknown',
      displayName: '历史录音',
      uploadChannel: 'unknown',
      provenance: 'inferred_legacy',
    }
    await act(async () => {
      root.render(
        <div>
          <SingleOriginHeaderPill origin={mixedDayPendant} />
          <SingleOriginHeaderPill origin={legacyUnknown} />
        </div>,
      )
    })
    const pills = host.querySelectorAll<HTMLElement>('[data-recording-single-origin]')
    expect(pills).toHaveLength(2)
    expect(pills[0].title).toContain('来源：硬件身份已校验')
    expect(pills[0].title).not.toContain('历史同步通道')
    expect(pills[1].title).toContain('来源：历史同步通道 · 历史记录推断')

    // Mobile BLE clip shows clear notice and hides battery/storage EVEN if full telemetry arrives
    const bleOrigin: ArkmeRecordingOriginSummary = {
      ...pendantA,
      uploadChannel: 'mobile_ble',
    }
    mock.call.mockResolvedValueOnce({
      status: 'uploaded',
      start_at: 1_791_936_000_000,
      end_at: 1_791_936_600_000,
      duration: 600_000,
      audio_bytes: 2 * 1024 * 1024,
      origin: bleOrigin,
      capture_telemetry: {
        start_battery_pct: 94,
        end_battery_pct: 86,
        remaining_storage_bytes: 4096,
        end_status: 'docked',
      },
    })
    await act(async () => {
      root.render(<RecordingSnapshotDialog file={{ ...baseFile, sessionRef: 's-ble-1', origin: bleOrigin }} accountKey="test:42" onClose={() => {}} />)
    })
    const bleDlg = document.body.querySelector('dialog')!
    expect(bleDlg.textContent).toContain('手机蓝牙同步片段')
    expect(bleDlg.textContent).toContain('该片段通过手机蓝牙同步，不含完整设备电量与剩余空间记录。')
    expect(bleDlg.textContent).toContain('手机蓝牙同步')
    expect(bleDlg.textContent).not.toContain('录音电量')
    expect(bleDlg.textContent).not.toContain('录音结束剩余空间')

    // Same pendant with both charging_case and mobile_ble clips on the same day keeps per-file tooltip channel
    const visuals = buildOriginVisualMap([pendantA])
    await act(async () => {
      root.render(
        <div>
          <FileOriginChip visual={visuals.byKey.get(pendantA.originKey)} fallbackOrigin={pendantA} />
          <FileOriginChip visual={visuals.byKey.get(pendantA.originKey)} fallbackOrigin={bleOrigin} />
        </div>,
      )
    })
    const chips = document.body.querySelectorAll('[data-recording-file-origin]')
    expect(chips).toHaveLength(2)
    expect(chips[0].getAttribute('title')).toContain('充电盒 Wi-Fi 自动同步')
    expect(chips[1].getAttribute('title')).toContain('手机蓝牙同步')
  })
})
