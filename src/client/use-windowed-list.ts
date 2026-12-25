import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export interface WindowedListOptions {
  scrollRef?: RefObject<HTMLElement> | undefined
  count: number
  estimateRowHeight?: number
  overscan?: number
  threshold?: number
  align?: 'start' | 'end'
  fallbackViewportHeight?: number
}

export interface WindowedListResult {
  enabled: boolean
  startIndex: number
  endIndex: number
  topSpacer: number
  bottomSpacer: number
  scrollToIndex: (index: number) => void
  containerRef: RefObject<HTMLDivElement>
}

interface WindowRange {
  startIndex: number
  endIndex: number
}

const DEFAULT_ROW_HEIGHT = 52
const DEFAULT_OVERSCAN = 6
const DEFAULT_THRESHOLD = 40
const DEFAULT_FALLBACK_VIEWPORT_HEIGHT = 600

function computeRange(
  count: number,
  scrollTop: number,
  viewportHeight: number,
  estimateRowHeight: number,
  overscan: number,
  align: 'start' | 'end',
  hasLayout: boolean,
  userScrolled: boolean,
): WindowRange {
  if (count <= 0) return { startIndex: 0, endIndex: 0 }
  const safeHeight = Math.max(1, estimateRowHeight)
  const safeViewport = viewportHeight > 0 ? viewportHeight : DEFAULT_FALLBACK_VIEWPORT_HEIGHT
  const visibleCount = Math.max(1, Math.ceil(safeViewport / safeHeight))
  if (align === 'end' && !hasLayout && !userScrolled && scrollTop <= 0) {
    const endIndex = count
    const startIndex = Math.max(0, endIndex - (visibleCount + overscan * 2))
    return { startIndex, endIndex }
  }
  const rawStart = Math.floor(Math.max(0, scrollTop) / safeHeight) - overscan
  const startIndex = Math.max(0, Math.min(rawStart, count))
  const rawEnd = Math.ceil((Math.max(0, scrollTop) + safeViewport) / safeHeight) + overscan
  const endIndex = Math.max(startIndex, Math.min(rawEnd, count))
  return { startIndex, endIndex }
}

function findScrollContainer(node: HTMLElement | null): HTMLElement | null {
  let cursor = node?.parentElement ?? null
  while (cursor !== null) {
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(cursor)
      if (/(auto|scroll|overlay)/.test(style.overflowY)) return cursor
    }
    cursor = cursor.parentElement
  }
  return node?.parentElement ?? null
}

function relativeOffsetTop(container: HTMLElement | null, scrollEl: HTMLElement | null): number {
  if (!container || !scrollEl || container === scrollEl) return 0
  if (typeof container.getBoundingClientRect !== 'function' || typeof scrollEl.getBoundingClientRect !== 'function') {
    return 0
  }
  const containerRect = container.getBoundingClientRect()
  const scrollRect = scrollEl.getBoundingClientRect()
  if (containerRect.height === 0 && scrollRect.height === 0 && containerRect.top === 0 && scrollRect.top === 0) {
    return 0
  }
  return containerRect.top - scrollRect.top + scrollEl.scrollTop
}

/**
 * Lightweight zero-dependency list windowing hook with safe jsdom fallback
 * when scroll containers report zero layout height.
 */
export function useWindowedList(options: WindowedListOptions): WindowedListResult {
  const {
    scrollRef,
    count,
    estimateRowHeight = DEFAULT_ROW_HEIGHT,
    overscan = DEFAULT_OVERSCAN,
    threshold = DEFAULT_THRESHOLD,
    align = 'start',
    fallbackViewportHeight = DEFAULT_FALLBACK_VIEWPORT_HEIGHT,
  } = options
  const enabled = count > threshold
  const containerRef = useRef<HTMLDivElement>(null)
  const userScrolledRef = useRef(false)
  const [range, setRange] = useState<WindowRange>(() =>
    enabled
      ? computeRange(count, 0, fallbackViewportHeight, estimateRowHeight, overscan, align, false, false)
      : { startIndex: 0, endIndex: count },
  )

  const measure = useCallback(() => {
    if (!enabled) return
    const scrollEl = scrollRef?.current ?? findScrollContainer(containerRef.current)
    const hasLayout = Boolean(scrollEl && scrollEl.clientHeight > 0)
    const viewportHeight = hasLayout ? scrollEl!.clientHeight : fallbackViewportHeight
    const offset = relativeOffsetTop(containerRef.current, scrollEl)
    const localScrollTop = scrollEl ? Math.max(0, scrollEl.scrollTop - offset) : 0
    if (localScrollTop > 0) userScrolledRef.current = true
    const next = computeRange(
      count,
      localScrollTop,
      viewportHeight,
      estimateRowHeight,
      overscan,
      align,
      hasLayout,
      userScrolledRef.current,
    )
    setRange(prev => (prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next))
  }, [align, count, enabled, estimateRowHeight, fallbackViewportHeight, overscan, scrollRef])

  useEffect(() => {
    if (!enabled) return
    measure()
    const scrollEl = scrollRef?.current ?? findScrollContainer(containerRef.current)
    if (!scrollEl) return
    const onScroll = () => {
      userScrolledRef.current = true
      measure()
    }
    scrollEl.addEventListener('scroll', onScroll, { passive: true })
    const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    resizeObserver?.observe(scrollEl)
    return () => {
      scrollEl.removeEventListener('scroll', onScroll)
      resizeObserver?.disconnect()
    }
  }, [enabled, measure, scrollRef])

  const scrollToIndex = useCallback((index: number) => {
    if (count <= 0) return
    const clamped = Math.max(0, Math.min(index, count - 1))
    const scrollEl = scrollRef?.current ?? findScrollContainer(containerRef.current)
    const offset = relativeOffsetTop(containerRef.current, scrollEl)
    const targetTop = Math.max(0, offset + clamped * Math.max(1, estimateRowHeight))
    userScrolledRef.current = true
    if (scrollEl) {
      if (typeof scrollEl.scrollTo === 'function') {
        scrollEl.scrollTo({ top: targetTop })
      } else {
        scrollEl.scrollTop = targetTop
      }
    }
    if (!enabled) return
    const viewportHeight = scrollEl && scrollEl.clientHeight > 0 ? scrollEl.clientHeight : fallbackViewportHeight
    const next = computeRange(
      count,
      clamped * Math.max(1, estimateRowHeight),
      viewportHeight,
      estimateRowHeight,
      overscan,
      'start',
      true,
      true,
    )
    setRange(prev => (prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next))
  }, [count, enabled, estimateRowHeight, fallbackViewportHeight, overscan, scrollRef])

  if (!enabled) {
    return {
      enabled: false,
      startIndex: 0,
      endIndex: count,
      topSpacer: 0,
      bottomSpacer: 0,
      scrollToIndex,
      containerRef,
    }
  }

  const startIndex = Math.max(0, Math.min(range.startIndex, count))
  const endIndex = Math.max(startIndex, Math.min(range.endIndex, count))
  const safeHeight = Math.max(1, estimateRowHeight)
  return {
    enabled: true,
    startIndex,
    endIndex,
    topSpacer: startIndex * safeHeight,
    bottomSpacer: Math.max(0, count - endIndex) * safeHeight,
    scrollToIndex,
    containerRef,
  }
}
