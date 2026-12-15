// @vitest-environment jsdom
import { useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeChatDirectoryStore } from '../../src/client/chat-directory-store.js'
import { useVisibleMessageRead } from '../../src/client/visible-message-read.js'
import type { ArkmeSourceItem } from '../../src/types.js'

function createViewportWithRows(sequences: number[]): HTMLElement {
  const doc = document
  vi.spyOn(doc, 'hasFocus').mockReturnValue(true)
  Object.defineProperty(doc, 'visibilityState', { value: 'visible', configurable: true })

  const viewport = doc.createElement('div')
  Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true })
  Object.defineProperty(viewport, 'clientTop', { value: 0, configurable: true })
  Object.defineProperty(viewport, 'scrollTop', { value: 0, configurable: true })
  Object.defineProperty(viewport, 'scrollHeight', { value: 600, configurable: true })
  viewport.getBoundingClientRect = () => ({
    top: 0, bottom: 600, left: 0, right: 400, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}),
  })
  sequences.forEach((seq, index) => {
    const row = doc.createElement('div')
    row.dataset.arkmeReadSequence = String(seq)
    const top = index * 50
    row.getBoundingClientRect = () => ({
      top, bottom: top + 40, left: 0, right: 400, width: 400, height: 40, x: 0, y: top, toJSON: () => ({}),
    })
    viewport.appendChild(row)
  })
  return viewport
}

describe('visible-message-read exit flush and optimistic unread retention', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('flushes synchronously sampled visible read sequence on conversation switch even when rAF never fires, without reading replacement DOM', async () => {
    // Queue rAF callbacks without ever executing them, simulating a rapid click-away before the next paint frame.
    const queuedFrames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queuedFrames.push(cb)
      return queuedFrames.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const firstViewport = createViewportWithRows([11, 12])
    const replacementViewport = createViewportWithRows([999])
    const reads: Array<{ scope: string; sequence: number }> = []

    const sharedViewportRef: { current: HTMLElement | null } = { current: firstViewport }
    const contentNode = document.createElement('div')

    function Harness({ scope, rows }: { scope: string; rows: number[] }) {
      const contentRef = useRef<HTMLElement>(contentNode)
      useVisibleMessageRead(
        scope,
        sharedViewportRef as React.RefObject<HTMLElement>,
        contentRef,
        rows,
        sequence => { reads.push({ scope, sequence }) },
      )
      return null
    }

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Harness scope="chat:A" rows={[11, 12]} />)
    })

    // Before rAF fires, nothing has flushed yet, but sequence 12 was synchronously sampled.
    expect(reads).toEqual([])
    expect(queuedFrames.length).toBeGreaterThan(0)

    // Mutate the ref to the replacement conversation DOM BEFORE switching scope,
    // verifying cleanup flushes chat:A's previously sampled sequence (12), NOT replacement DOM's 999.
    sharedViewportRef.current = replacementViewport
    await act(async () => {
      renderer.update(<Harness scope="chat:B" rows={[999]} />)
    })

    expect(reads).toEqual([{ scope: 'chat:A', sequence: 12 }])

    // Transitioning to inactive (scope -> undefined) must cancel pending read intent without marking read.
    await act(async () => {
      renderer.update(<Harness scope={undefined as unknown as string} rows={[999]} />)
    })
    expect(reads).toEqual([{ scope: 'chat:A', sequence: 12 }])
    await act(async () => {
      renderer.unmount()
    })
    expect(reads).toEqual([{ scope: 'chat:A', sequence: 12 }])
  })

  it('drops pending read intent on window blur or document hidden without marking read', async () => {
    const queuedFrames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queuedFrames.push(cb)
      return queuedFrames.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const firstViewport = createViewportWithRows([21, 22])
    const sharedViewportRef: { current: HTMLElement | null } = { current: firstViewport }
    const contentNode = document.createElement('div')
    const reads: Array<{ scope: string; sequence: number }> = []

    function Harness({ scope, rows }: { scope: string; rows: number[] }) {
      const contentRef = useRef<HTMLElement>(contentNode)
      useVisibleMessageRead(
        scope,
        sharedViewportRef as React.RefObject<HTMLElement>,
        contentRef,
        rows,
        sequence => { reads.push({ scope, sequence }) },
      )
      return null
    }

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Harness scope="chat:A" rows={[21, 22]} />)
    })

    // Window blur before rAF must clear pendingObservedRef so switching scopes or firing rAF does not mark read.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
      for (const frame of queuedFrames.splice(0)) frame(0)
    })
    await act(async () => {
      renderer.update(<Harness scope="chat:B" rows={[30]} />)
    })
    expect(reads).toEqual([])

    // Restoring focus, sampling chat:B, then hiding document must also discard pending read intent.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      for (const frame of queuedFrames.splice(0)) frame(0)
    })
    await act(async () => {
      renderer.update(<Harness scope="chat:C" rows={[40]} />)
    })
    expect(reads).toEqual([])
    await act(async () => { renderer.unmount() })
  })

  it('keeps optimistic unread badge cleared on source-read-pending while preserving server-confirmed readSequence until read-ack', () => {
    const store = new ArkmeChatDirectoryStore()
    const source: ArkmeSourceItem = {
      sourceRef: 'ref-chat-1',
      sourceKey: 'chat:1',
      kind: 'private_chat',
      displayName: '同事 A',
      activeAtMillis: 1000,
      readSequence: 10,
      latestSequence: 12,
      unreadCount: 2,
    }
    store.publish([source])

    // Optimistic read clears the badge immediately while leaving server-authoritative readSequence intact.
    expect(store.markReadOptimistic(source, source.sourceKey, 12)).toBe(true)
    const afterOptimistic = store.getSnapshot().sources[0]!
    expect(afterOptimistic.unreadCount).toBe(0)
    expect(afterOptimistic.readSequence).toBe(10)

    // Even if a stale directory upsert arrives with unreadCount=2 while source-read-pending is queued in Host,
    // retaining the optimistic watermark keeps the badge at 0 until Host confirms via read-ack.
    store.upsert({ ...source, unreadCount: 2, readSequence: 10, latestSequence: 12 })
    const afterStaleUpsert = store.getSnapshot().sources[0]!
    expect(afterStaleUpsert.unreadCount).toBe(0)
    expect(afterStaleUpsert.readSequence).toBe(10)

    // Once Host confirms read-ack, confirmed readSequence advances to 12.
    store.updateReadAck(source.sourceRef, source.sourceKey, 12, 0, 12)
    const afterAck = store.getSnapshot().sources[0]!
    expect(afterAck.unreadCount).toBe(0)
    expect(afterAck.readSequence).toBe(12)
  })
})
