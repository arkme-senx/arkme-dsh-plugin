// @vitest-environment jsdom
import { act, useCallback, useEffect, useMemo, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { arkmeConversationTargetAnchor, arkmeConversationTargetRow } from '../src/client/conversation-viewport.js'
import { WindowedTimelineRows } from '../src/client/WindowedTimelineRows.js'
it('does not remount existing rows when a new message extends the last chunk', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const mount = vi.fn(), unmount = vi.fn()
  function Row({ id }: { id: string }) {
    useEffect(() => { mount(id); return () => unmount(id) }, [id])
    return <li data-row={id}>{id}</li>
  }
  function Fixture({ count }: { count: number }) {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: count }, (_, index) => ({ id: `row-${index}` }))
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}>
      {rows.map(row => <Row key={row.id} id={row.id} />)}
    </WindowedTimelineRows></ul></div>
  }
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<Fixture count={1999} />))
    mount.mockClear(); unmount.mockClear()
    await act(async () => root.render(<Fixture count={2000} />))
    expect(mount.mock.calls).toEqual([['row-1999']])
    expect(unmount).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})
it('resumes the visible window when a text selection ends without another scroll', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let notify: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {}; constructor(callback: IntersectionObserverCallback) { notify = callback } })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  let selected = true
  vi.spyOn(window, 'getSelection').mockImplementation(() => ({ isCollapsed: !selected }) as Selection)
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  function Fixture() {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 2000 }, (_, index) => ({ id: `row-${index}` }))
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body} anchorId="row-1005">
      {rows.map(row => <li key={row.id} data-row={row.id}>{row.id}</li>)}
    </WindowedTimelineRows></ul></div>
  }
  try {
    await act(async () => root.render(<Fixture />))
    const target = host.querySelectorAll('[data-arkme-timeline-chunk]')[40]!
    await act(async () => { notify!([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); await vi.advanceTimersByTimeAsync(20) })
    expect(host.querySelector('[data-row="row-1600"]')).toBeNull()
    selected = false
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); await vi.advanceTimersByTimeAsync(20) })
    expect(host.querySelector('[data-row="row-1600"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-row]').length).toBeLessThanOrEqual(240)
  } finally {
    await act(async () => root.unmount())
    host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})
it('mounts bounded rows around a restored anchor and disconnects observers on unmount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const disconnect = vi.fn(), observe = vi.fn()
  vi.stubGlobal('IntersectionObserver', class { observe = observe; disconnect = disconnect; constructor(public callback: unknown) {} })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = disconnect })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const renderRow = vi.fn((index: number) => <li key={index} data-row={`row-${index}`} />)
  function Fixture() {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 2000 }, (_, index) => ({ id: `row-${index}` }))
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}
      anchorId="row-1005" renderRow={renderRow} /></ul></div>
  }
  try {
    await act(async () => root.render(<Fixture />))
    expect(host.querySelector('[data-row="row-1005"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-row]')).toHaveLength(40)
    expect(renderRow.mock.calls.flat()).toEqual(Array.from({ length: 40 }, (_, index) => 1000 + index))
    expect(observe).toHaveBeenCalledTimes(50)
    await act(async () => root.unmount())
    expect(disconnect).toHaveBeenCalled()
  } finally { host.remove(); vi.unstubAllGlobals() }
})

it('keeps surviving message components mounted as the bounded tail slides for 300 arrivals', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const mounts = new Map<number, number>()
  function Row({ id }: { id: number }) {
    useEffect(() => { mounts.set(id, (mounts.get(id) ?? 0) + 1) }, [id])
    return <li data-row={id}>{id}</li>
  }
  function Fixture({ end }: { end: number }) {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 80 }, (_, i) => ({ id: String(end - 79 + i) }))
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}>
      {rows.map(row => <Row key={row.id} id={Number(row.id)} />)}
    </WindowedTimelineRows></ul></div>
  }
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    for (let end = 79; end < 380; end++) await act(async () => root.render(<Fixture end={end} />))
    expect([...mounts.values()].every(n => n === 1)).toBe(true)
    expect(host.querySelectorAll('[data-row]')).toHaveLength(80)
    expect(host.querySelectorAll('[data-arkme-timeline-chunk]').length).toBeLessThanOrEqual(3)
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})

it('fills the viewport after removals leave many short chunks, while keeping the row budget', async () => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let notify: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {}; constructor(callback: IntersectionObserverCallback) { notify = callback } })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  function Fixture({ sparse }: { sparse: boolean }) {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 2000 }, (_, n) => ({ id: `row-${n}` })).filter((_, n) => !sparse || n % 40 < 4)
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}>
      {rows.map(row => <li key={row.id} data-row={row.id}>{row.id}</li>)}
    </WindowedTimelineRows></ul></div>
  }
  try {
    await act(async () => root.render(<Fixture sparse={false} />))
    await act(async () => root.render(<Fixture sparse />))
    await act(async () => {
      notify!([...host.querySelectorAll('[data-arkme-timeline-chunk]')].slice(0, 20).map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry), {} as IntersectionObserver)
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(host.querySelector('[data-row="row-763"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-row]').length).toBeLessThanOrEqual(240)
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers() }
})

it('mounts an offscreen context target in a long conversation before DOM locating', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const rows = Array.from({ length: 2000 }, (_, index) => index === 505
    ? { id: 'context:505', kind: 'offline-context', entryRef: 'opaque-card' }
    : { id: `message:${index}`, kind: 'message', item: { itemUid: String(index) } })
  function Fixture({ locate }: { locate: boolean }) {
    const body = useRef<HTMLDivElement>(null)
    const target = { itemUid: 'opaque-card', contextRef: 'opaque-card' }
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}
      anchorId={locate ? arkmeConversationTargetAnchor(rows, target) : undefined}>
      {rows.map(row => <li key={row.id} data-offline-context-ref={row.entryRef}>{row.id}</li>)}
    </WindowedTimelineRows></ul></div>
  }
  try {
    await act(async () => root.render(<Fixture locate={false} />))
    expect(arkmeConversationTargetRow(host, { itemUid: 'opaque-card', contextRef: 'opaque-card' })).toBeUndefined()
    await act(async () => root.render(<Fixture locate />))
    expect(arkmeConversationTargetRow(host, { itemUid: 'opaque-card', contextRef: 'opaque-card' })).toBeDefined()
    expect(host.querySelectorAll('[data-arkme-timeline-chunk]:not([aria-hidden])')).toHaveLength(1)
    expect(arkmeConversationTargetAnchor(rows, { itemUid: '3' })).toBe('message:3')
    expect(arkmeConversationTargetAnchor(rows, { itemUid: 'missing', contextRef: 'missing' })).toBeUndefined()
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})

it('mounts and locates the requested owner when two group records share a UID', () => {
  const rows = ['7', '9223372036854775807'].map(owner => ({
    id: `message:event-${owner}`, kind: 'message', item: { itemUid: 'shared', recordOwnerUserId: owner },
  }))
  const host = document.createElement('div')
  for (const row of rows) {
    const element = document.createElement('li')
    element.dataset.arkmeMessageItemUid = row.item.itemUid
    element.dataset.arkmeMessageOwnerId = row.item.recordOwnerUserId
    host.append(element)
  }
  const target = { itemUid: 'shared', recordOwnerUserId: '9223372036854775807' }
  expect(arkmeConversationTargetAnchor(rows, target)).toBe(rows[1]!.id)
  expect(arkmeConversationTargetRow(host, target)).toBe(host.children[1])
  expect(arkmeConversationTargetRow(host, { ...target, recordOwnerUserId: '9' })).toBeUndefined()
  const legacy = { id: 'message:legacy', kind: 'message', item: { itemUid: 'shared' } }
  expect(arkmeConversationTargetAnchor([legacy], target)).toBe(legacy.id)
  expect(arkmeConversationTargetAnchor([legacy, rows[0]!], target)).toBeUndefined()
})

it('resolves the exact unread occurrence when one author sends the same record twice', () => {
  const rows = [8, 15].map(sequence => ({ id: `message:relation-${sequence}`, kind: 'message',
    item: { itemUid: 'record', recordOwnerUserId: 7, sequence } }))
  const target = { itemUid: 'record', recordOwnerUserId: 7, sequence: 15 }
  const body = document.createElement('div')
  for (const row of rows) {
    const node = document.createElement('li')
    Object.assign(node.dataset, { arkmeConversationRow: row.id, arkmeMessageItemUid: row.item.itemUid,
      arkmeMessageOwnerId: '7', arkmeMessageSequence: String(row.item.sequence) })
    body.append(node)
  }
  expect(arkmeConversationTargetAnchor(rows, target)).toBe(rows[1]!.id)
  expect(arkmeConversationTargetRow(body, target)).toBe(body.children[1])
  expect(arkmeConversationTargetAnchor(rows, { ...target, sequence: 20 })).toBeUndefined()
})

it('locates a system event by its signed row identity, never by an unrelated record at the same time', () => {
 const rows = [{ id: 'chat-event:signed-system', kind: 'notice' }, { id: 'message:other', kind: 'message', item: { itemUid: 'chat-event:signed-system' } }]
 const target = { itemUid: 'chat-event:signed-system', systemRef: 'opaque-anchor' }
 expect(arkmeConversationTargetAnchor(rows, target)).toBe('chat-event:signed-system')
 const host = document.createElement('div')
 host.innerHTML = '<li data-arkme-message-item-uid="chat-event:signed-system"></li><li data-arkme-conversation-row="chat-event:signed-system"></li>'
 expect(arkmeConversationTargetRow(host, target)).toBe(host.children[1])
 expect(arkmeConversationTargetRow(host, { ...target, itemUid: 'missing' })).toBeUndefined()
})

it('records deferred media heights without an extra React commit for measurement alone', async () => {
  const { Profiler } = await import('react')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  const resize: ResizeObserverCallback[] = []
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {}; constructor(callback: ResizeObserverCallback) { resize.push(callback) } })
  let height = 4000
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height }) as DOMRect)
  const commit = vi.fn()
  function Fixture() {
    const body = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 2000 }, (_, n) => ({ id: `row-${n}` }))
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}>
      {rows.map(row => <li key={row.id}>{row.id}</li>)}
    </WindowedTimelineRows></ul></div>
  }
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<Profiler id="timeline" onRender={commit}><Fixture /></Profiler>))
    const before = commit.mock.calls.length
    for (let n = 0; n < 50; n++) {
      height += 20
      await act(async () => resize.forEach(callback => callback([], {} as ResizeObserver)))
    }
    expect(commit.mock.calls.length).toBe(before)
  } finally { await act(async () => root.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals() }
})

it('only re-renders changed and appended rows and incrementally observes new chunks without recreating IntersectionObserver', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let observerInstances = 0
  let notify!: IntersectionObserverCallback
  const observe = vi.fn()
  const unobserve = vi.fn()
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    observe = observe
    unobserve = unobserve
    disconnect = disconnect
    constructor(callback: IntersectionObserverCallback) {
      observerInstances += 1
      notify = callback
    }
  })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })

  const baseRows = Array.from({ length: 160 }, (_, index) => ({ id: `row-${index}` }))
  const renderCalls: number[] = []
  let latestRenderRow: ((index: number) => JSX.Element) | undefined

  function Fixture({ rows, placeholderUid }: { rows: { id: string }[]; placeholderUid?: string }) {
    const body = useRef<HTMLDivElement>(null)
    const rowsRef = useRef(rows)
    rowsRef.current = rows
    const placeholdersRef = useRef(new Map<string, 'admission' | 'confirmed'>())
    const sendPlaceholders = useMemo(() => {
      const next = new Map<string, 'admission' | 'confirmed'>()
      if (placeholderUid) next.set(placeholderUid, 'confirmed')
      const prev = placeholdersRef.current
      return prev.size === next.size && [...next.entries()].every(([k, v]) => prev.get(k) === v)
        ? prev : (placeholdersRef.current = next)
    }, [rows, placeholderUid])
    const renderRow = useCallback((index: number) => {
      renderCalls.push(index)
      const row = rowsRef.current[index]!
      return <li key={row.id} data-row={row.id} data-placeholder={sendPlaceholders.get(row.id) ?? ''}>{row.id}</li>
    }, [sendPlaceholders])
    latestRenderRow = renderRow
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body} renderRow={renderRow} /></ul></div>
  }

  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<Fixture rows={baseRows} />))
    const chunks = [...host.querySelectorAll('[data-arkme-timeline-chunk]')]
    await act(async () => {
      notify(chunks.map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry), {} as IntersectionObserver)
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(observerInstances).toBe(1)
    expect(observe).toHaveBeenCalledTimes(4)
    expect(disconnect).not.toHaveBeenCalled()

    const initialRenderRow = latestRenderRow
    renderCalls.length = 0
    observe.mockClear()

    // Append 1 new message crossing the 40-row chunk boundary while keeping old row references stable.
    // Simulate only the previous last row (gap change) and the appended row having new references.
    const nextRows = [
      ...baseRows.slice(0, 159),
      { ...baseRows[159]! },
      { id: 'row-160' },
    ]
    await act(async () => root.render(<Fixture rows={nextRows} />))
    expect(latestRenderRow).toBe(initialRenderRow)
    expect(observerInstances).toBe(1)
    expect(disconnect).not.toHaveBeenCalled()
    expect(observe).toHaveBeenCalledTimes(1)
    expect(renderCalls).toEqual([159, 160])

    // Mutate a single historical row (e.g. recall/re-edit) -> only that row re-renders.
    renderCalls.length = 0
    const editedRows = nextRows.map((row, index) => index === 12 ? { ...row } : row)
    await act(async () => root.render(<Fixture rows={editedRows} />))
    expect(renderCalls).toEqual([12])

    // Changing placeholder map contents updates renderRow identity and reflects the new state.
    renderCalls.length = 0
    await act(async () => root.render(<Fixture rows={editedRows} placeholderUid="row-160" />))
    expect(latestRenderRow).not.toBe(initialRenderRow)
    expect(host.querySelector('[data-row="row-160"]')?.getAttribute('data-placeholder')).toBe('confirmed')
  } finally {
    await act(async () => root.unmount())
    host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})

it('reports discrete visible chunks before forced tail chunk without merging unmounted middle rows', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let notify!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
    constructor(callback: IntersectionObserverCallback) { notify = callback }
  })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })

  const rows = Array.from({ length: 400 }, (_, index) => ({ id: `row-${index}` }))
  let latestRanges: ReadonlyArray<{ start: number; end: number }> = []
  function Fixture() {
    const body = useRef<HTMLDivElement>(null)
    return <div ref={body}><ul><WindowedTimelineRows rowIds={rows} scrollport={body}
      onMountedRangeChange={ranges => { latestRanges = ranges }}
      renderRow={index => <li key={rows[index]!.id}>{rows[index]!.id}</li>} /></ul></div>
  }

  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<Fixture />))
    const chunks = [...host.querySelectorAll('[data-arkme-timeline-chunk]')]
    expect(chunks.length).toBe(10)
    // Scroll to earliest chunk [0, 40) while tail chunk [360, 400) remains forced-mounted.
    await act(async () => {
      notify([{ target: chunks[0]!, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(latestRanges).toEqual([
      { start: 0, end: 40 },
      { start: 360, end: 400 },
    ])
  } finally {
    await act(async () => root.unmount())
    host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})
