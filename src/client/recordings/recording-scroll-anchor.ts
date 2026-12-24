export interface RecordingScrollAnchor { item: string; time: number; offset: number; viewportTop: number; pane: HTMLElement; restore(): void }

export function captureRecordingScrollAnchor(pane: HTMLElement | null, preferredItemId?: string): RecordingScrollAnchor | undefined {
  if (pane === null) return undefined
  const bounds = pane.getBoundingClientRect()
  const rows = [...pane.querySelectorAll<HTMLElement>('[data-recording-transcript-item]')]
  const visible = (row: HTMLElement) => row.getBoundingClientRect().bottom > bounds.top && row.getBoundingClientRect().top < bounds.bottom
  const preferred = rows.find(row => row.dataset.recordingTranscriptItem === preferredItemId)
  const row = preferred && visible(preferred) ? preferred : rows.find(visible)
  if (row === undefined) return undefined
  const viewportTop = row.getBoundingClientRect().top
  const anchor: RecordingScrollAnchor = { item: row.dataset.recordingTranscriptItem!, time: Number(row.dataset.recordingStart), offset: viewportTop - bounds.top, viewportTop, pane, restore: () => { restoreRecordingScrollAnchor(pane, anchor) } }
  return anchor
}

/** Stable identity first; a replaced page falls forward to the source time. */
export function restoreRecordingScrollAnchor(pane: HTMLElement | null, anchor: Pick<RecordingScrollAnchor, 'item' | 'time' | 'offset'> | undefined): void {
  if (pane === null || anchor === undefined) return
  const rows = [...pane.querySelectorAll<HTMLElement>('[data-recording-transcript-item]')]
  const row = rows.find(element => element.dataset.recordingTranscriptItem === anchor.item)
    ?? rows.find(element => Number(element.dataset.recordingStart) >= anchor.time) ?? rows.at(-1)
  if (row !== undefined && pane.contains(row)) pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - anchor.offset
}

/** A short located excerpt may need extra room below it to preserve its
 * position when rows are prepended before the first later page arrives. */
export function restoreRecordingContextAnchor(anchor: RecordingScrollAnchor, spacer: HTMLElement): void {
  const pane = anchor.pane
  const rows = [...pane.querySelectorAll<HTMLElement>('[data-recording-transcript-item]')]
  const row = rows.find(element => element.dataset.recordingTranscriptItem === anchor.item)
    ?? rows.find(element => Number(element.dataset.recordingStart) >= anchor.time)
    ?? rows.at(-1)
  if (!row || !pane.contains(spacer)) return
  const bounds = pane.getBoundingClientRect()
  const desired = Math.max(0, pane.scrollTop + row.getBoundingClientRect().top - anchor.viewportTop)
  const contentBottom = pane.scrollTop + spacer.getBoundingClientRect().top - bounds.top - pane.clientTop
  spacer.style.height = `${Math.max(0, Math.ceil(desired + pane.clientHeight - contentBottom))}px`
  pane.scrollTop = desired
}
