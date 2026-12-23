import { timelineRowChunks, type TimelineRowChunk } from './timeline-row-chunks.js'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

const CHUNK_SIZE = 40
const MAX_MOUNTED_ROWS = 200

function sameArrayItems<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    if (!Object.is(left[index], right[index])) return false
  }
  return true
}

/** Variable-height chunks share one observer. Off-screen media/reaction subtrees are unmounted. */
export const WindowedTimelineRows = memo(function WindowedTimelineRows({ children, renderRow, rowIds, scrollport, anchorId, onMountedRangeChange }: {
  rowIds: readonly { id: string; renderKey?: string }[]; scrollport: RefObject<HTMLDivElement>; anchorId?: string | undefined
  onMountedRangeChange?: ((ranges: ReadonlyArray<{ start: number; end: number }>) => void) | undefined
} & ({ children: ReactNode[]; renderRow?: never } | { renderRow: (index: number) => ReactNode; children?: never })) {
  const previousChunks = useRef<TimelineRowChunk[]>([])
  const chunks = useMemo(() => {
    const partition = timelineRowChunks(rowIds.map(row => ({ id: row.renderKey ?? row.id })), previousChunks.current, CHUNK_SIZE)
    let offset = 0
    return partition.map(chunk => {
      const start = offset
      offset += chunk.rowIds.length
      return { ...chunk, start, end: offset }
    })
  }, [rowIds])
  useLayoutEffect(() => { previousChunks.current = chunks }, [chunks])
  const chunkIdentity = chunks.map(chunk => chunk.id).join('\0')
  const anchor = rowIds.find(row => row.id === anchorId)
  const targetKey = anchor?.renderKey ?? anchorId
  const target = targetKey ? chunks.findIndex(chunk => chunk.rowIds.includes(targetKey)) : -1
  const [visible, setVisible] = useState<Set<string>>(() => new Set())
  const elements = useRef(new Map<string, HTMLLIElement>())
  const observed = useRef(new Map<string, HTMLLIElement>())
  const heights = useRef(new Map<string, number>())
  const observerRef = useRef<IntersectionObserver | null>(null)
  const candidatesRef = useRef(new Set<string>())
  const scheduleUpdateRef = useRef<() => void>(() => {})

  const registerChunk = useCallback((id: string, element: HTMLLIElement | null) => {
    const previous = elements.current.get(id)
    if (element) {
      if (previous && previous !== element) {
        observerRef.current?.unobserve?.(previous)
        if (observed.current.get(id) === previous) observed.current.delete(id)
      }
      elements.current.set(id, element)
      if (observerRef.current && observed.current.get(id) !== element) {
        observerRef.current.observe(element)
        observed.current.set(id, element)
      }
    } else {
      if (previous) observerRef.current?.unobserve?.(previous)
      elements.current.delete(id)
      observed.current.delete(id)
      candidatesRef.current.delete(id)
    }
  }, [])

  const measureChunk = useCallback((id: string, height: number) => {
    heights.current.set(id, height)
  }, [])

  useEffect(() => {
    const root = scrollport.current
    if (!root || typeof IntersectionObserver === 'undefined') return
    const candidates = candidatesRef.current
    candidates.clear()
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // Avoid destroying a native text selection while scrolling it.
        if (typeof window.getSelection === 'function' && window.getSelection()?.isCollapsed === false) return
        const middle = root.getBoundingClientRect().top + root.clientHeight / 2
        const sizes = new Map(previousChunks.current.map(chunk => [chunk.id, chunk.rowIds.length]))
        const nearby = [...candidates].map(id => ({ id, distance: Math.abs((elements.current.get(id)?.getBoundingClientRect().top ?? 0) - middle) }))
          .sort((a, b) => a.distance - b.distance)
        const ordered: string[] = []
        let count = 0
        for (const { id } of nearby) {
          const size = sizes.get(id) ?? CHUNK_SIZE
          if (count + size > MAX_MOUNTED_ROWS) break
          count += size; ordered.push(id)
        }
        setVisible(previous => previous.size === ordered.length && ordered.every(id => previous.has(id)) ? previous : new Set(ordered))
      })
    }
    scheduleUpdateRef.current = update
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.arkmeTimelineChunk!
        if (entry.isIntersecting) candidates.add(id); else candidates.delete(id)
      }
      update()
    }, { root, rootMargin: '800px 0px' })
    observerRef.current = observer
    observed.current.clear()
    for (const [id, element] of elements.current.entries()) {
      observer.observe(element)
      observed.current.set(id, element)
    }
    const ownerDocument = root.ownerDocument
    ownerDocument?.addEventListener('selectionchange', update)
    return () => {
      observer.disconnect()
      if (observerRef.current === observer) observerRef.current = null
      observed.current.clear()
      candidates.clear()
      scheduleUpdateRef.current = () => {}
      cancelAnimationFrame(frame)
      ownerDocument?.removeEventListener('selectionchange', update)
    }
  }, [scrollport])

  useEffect(() => {
    const ids = new Set(chunkIdentity ? chunkIdentity.split('\0') : [])
    for (const key of heights.current.keys()) if (!ids.has(key)) heights.current.delete(key)
    let pruned = false
    for (const key of candidatesRef.current) {
      if (!ids.has(key)) { candidatesRef.current.delete(key); pruned = true }
    }
    if (pruned) scheduleUpdateRef.current()
  }, [chunkIdentity])

  useEffect(() => {
    if (visible.size === 0) return
    // A scrollbar jump can land in an estimated block before it is mounted.
    // Capture the real row anchor after layout, even if the user stops scrolling.
    const frame = requestAnimationFrame(() => scrollport.current?.dispatchEvent?.(new Event('scroll')))
    return () => cancelAnimationFrame(frame)
  }, [visible, scrollport])

  // Keep the explicit restore target mounted until the observer catches up.
  const forced = chunks[target >= 0 ? target : chunks.length - 1]?.id
  const totalCount = children?.length ?? rowIds.length
  const mountedRanges = useMemo<ReadonlyArray<{ start: number; end: number }>>(() => {
    if (totalCount <= 3 * CHUNK_SIZE) return totalCount > 0 ? [{ start: 0, end: totalCount }] : []
    const visibleRanges: Array<{ start: number; end: number }> = []
    const forcedRanges: Array<{ start: number; end: number }> = []
    for (const chunk of chunks) {
      if (visible.has(chunk.id)) {
        visibleRanges.push({ start: chunk.start, end: chunk.end })
      } else if (chunk.id === forced) {
        forcedRanges.push({ start: chunk.start, end: chunk.end })
      }
    }
    // Keep genuinely visible chunks ahead of the forced anchor/tail chunk so scrolling deep into
    // history never lets unmounted middle rows or the bottom tail crowd out visible senders.
    if (visibleRanges.length > 0 || forcedRanges.length > 0) {
      return [...visibleRanges, ...forcedRanges]
    }
    return totalCount > 0 ? [{ start: 0, end: totalCount }] : []
  }, [chunks, totalCount, visible, forced])
  const mountedRangesSignature = mountedRanges.map(range => `${String(range.start)}:${String(range.end)}`).join(',')
  const onMountedRangeChangeRef = useRef(onMountedRangeChange)
  onMountedRangeChangeRef.current = onMountedRangeChange
  useEffect(() => {
    onMountedRangeChangeRef.current?.(mountedRanges)
  }, [mountedRangesSignature])
  return <>{chunks.map(chunk => <TimelineChunk key={chunk.id} id={chunk.id}
    mounted={totalCount <= 3 * CHUNK_SIZE || visible.has(chunk.id) || chunk.id === forced}
    estimate={heights.current.get(chunk.id) ?? chunk.rowIds.length * 100}
    register={registerChunk}
    measured={measureChunk}
    chunkRows={renderRow ? rowIds.slice(chunk.start, chunk.end) : undefined}
    chunkChildren={children ? children.slice(chunk.start, chunk.end) : undefined}
    renderRow={renderRow} start={chunk.start} end={chunk.end} />)}</>
})

interface TimelineChunkProps {
  id: string; mounted: boolean; estimate: number; register(id: string, element: HTMLLIElement | null): void
  measured(id: string, height: number): void
  chunkRows: readonly { id: string; renderKey?: string }[] | undefined
  chunkChildren: ReactNode[] | undefined
  renderRow: ((index: number) => ReactNode) | undefined; start: number; end: number
}

const TimelineRowSlot = memo(function TimelineRowSlot({ index, renderRow }: {
  index: number; row: { id: string; renderKey?: string }; renderRow: (index: number) => ReactNode
}) {
  return <>{renderRow(index)}</>
}, (previous, next) => previous.index === next.index
  && previous.renderRow === next.renderRow
  && Object.is(previous.row, next.row))

const TimelineChunk = memo(function TimelineChunk({ id, mounted, estimate, register, measured, chunkRows, chunkChildren, renderRow, start, end }: TimelineChunkProps) {
  const rows = useMemo(() => {
    if (!mounted) return undefined
    if (renderRow) {
      return Array.from({ length: end - start }, (_, index) => {
        const row = chunkRows?.[index] ?? { id: String(start + index) }
        return <TimelineRowSlot key={row.renderKey ?? row.id} index={start + index} row={row} renderRow={renderRow} />
      })
    }
    return chunkChildren
  }, [mounted, renderRow, chunkRows, chunkChildren, start, end])
  const element = useRef<HTMLLIElement | null>(null)
  const height = useRef(estimate)
  const measureRef = useRef(measured); measureRef.current = measured
  const setNode = useCallback((node: HTMLLIElement | null) => {
    element.current = node
    register(id, node)
  }, [id, register])
  useLayoutEffect(() => {
    const node = element.current
    if (!mounted || !node) return
    const measure = () => {
      const value = node.getBoundingClientRect().height
      // A mounted chunk has no fixed height. Retain its measured spacer size
      // without scheduling an extra React commit for every media resize.
      if (value > 0) { height.current = value; measureRef.current(id, value) }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure); observer.observe(node)
    return () => observer.disconnect()
  }, [id, mounted])
  return <li ref={setNode} data-arkme-timeline-chunk={id}
    aria-hidden={!mounted || undefined} style={{ listStyle: 'none', flex: 'none', ...(mounted ? {} : { height: height.current }) }}>
    {mounted && <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>{rows}</ul>}
  </li>
}, (previous, next) => previous.id === next.id
  && previous.mounted === next.mounted
  && previous.start === next.start
  && previous.end === next.end
  && previous.renderRow === next.renderRow
  && previous.register === next.register
  && previous.measured === next.measured
  && (next.mounted
    ? (next.renderRow ? sameArrayItems(previous.chunkRows, next.chunkRows) : sameArrayItems(previous.chunkChildren, next.chunkChildren))
    : previous.estimate === next.estimate))
