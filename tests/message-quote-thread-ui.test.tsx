import { callArkme } from '../src/client/api.js'
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageQuoteThreadsProvider, MessageQuoteThreadBadge } from '../src/client/MessageQuoteThreads.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { invalidateMessageQuoteSources } from '../src/client/message-quote-invalidations.js'
import { quoteSourceContent } from '../src/message-quote.js'
import type { ArkmeTimelineItem } from '../src/types.js'
vi.mock('../src/client/api.js', async original => ({ ...await original<typeof import('../src/client/api.js')>(), callArkme: vi.fn(async () => ({})) }))
const original: ArkmeTimelineItem = { itemUid: 'original', messageActionRef: 'action', recordOwnerUserId: 7, sequence: 11,
  senderName: '作者', title: '', textContent: '可以。可以。', isMe: false, status: 1, sendAtMillis: 1 }
const quote = { version: 1 as const, projection: 'arkme-text-v1' as const,
  sourceDigest: createHash('sha256').update(quoteSourceContent(original)).digest('hex'), start: 3, end: 5, text: '可以', prefix: '可以。', suffix: '。' }
const reply: ArkmeTimelineItem = { ...original, itemUid: 'reply', sequence: 12, extensionParent: {
  itemUid: original.itemUid, recordOwnerUserId: 7, sequence: 11, senderName: '作者', title: '', textContent: original.textContent, quote, quoteState: 'available',
} }
let host: HTMLDivElement, root: Root, highlights: Map<string, { ranges: Range[] }>
const tick = () => new Promise(resolve => setTimeout(resolve, 40))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  highlights = new Map(); vi.stubGlobal('CSS', { highlights })
  vi.stubGlobal('Highlight', class { constructor(...ranges: Range[]) { this.ranges = ranges } ranges: Range[] })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 100))
  vi.mocked(callArkme).mockImplementation(async () => [{ actionRef: 'action', summary: { accessible: true, complete: true, commentCount: 125, quoteCount: 125, sourceRecordVersion: 1, anchors: [quote] } }] as never)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('underlines the exact occurrence in list and detail without replacing text nodes or selection, then invalidates cleanly', async () => {
  const open = vi.fn()
  await act(async () => { root.render(<MessageQuoteThreadsProvider scope="account:chat" sourceRef="source" chat items={[original, reply]} onOpenComments={open}>
    <ArkmeMessageContent item={original} sourceRef="source"/><div data-arkme-note-detail><ArkmeMessageContent item={original} sourceRef="source" presentation="detail"/></div>
    <MessageQuoteThreadBadge item={original}/>
  </MessageQuoteThreadsProvider>); await tick() })
  await act(tick)
  // Digest verification and highlight publication are asynchronous; a fixed
  // frame delay does not establish readiness under the full suite's load.
  await vi.waitFor(() => expect([...highlights.values()].flatMap(x => x.ranges)).toHaveLength(2))
  const ranges = [...highlights.values()].flatMap(x => x.ranges)
  for (const range of ranges) { expect(range.toString()).toBe('可以'); expect(range.startOffset).toBe(3) }
  const text = ranges[0]!.startContainer
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(ranges[0]!.cloneRange())
  await act(async () => { document.dispatchEvent(new Event('scroll')); await tick() })
  expect(selection.toString()).toBe('可以'); expect(text.isConnected).toBe(true)
  await act(async () => (host.querySelector('[data-arkme-quote-comments]') as HTMLButtonElement).click())
  expect(open).toHaveBeenCalledWith(original)
  vi.mocked(callArkme).mockImplementation(async () => new Promise(() => {}))
  await act(async () => { invalidateMessageQuoteSources(); await tick() })
  expect(host.querySelector('[data-arkme-quote-comments]')).toBeNull()
  expect([...highlights.values()].flatMap(x => x.ranges)).toHaveLength(0)
})
it('never applies a historical anchor to edited source text or an explicitly unavailable quote', async () => {
  await act(async () => { root.render(<MessageQuoteThreadsProvider scope="account:chat" sourceRef="source" chat
    items={[{ ...original, textContent: '修改后的正文' }, reply, { ...reply, itemUid: 'hidden', extensionParent: { ...reply.extensionParent!, quoteState: 'unavailable' } }]} onOpenComments={() => {}}>
    <ArkmeMessageContent item={{ ...original, textContent: '修改后的正文' }} sourceRef="source"/>
  </MessageQuoteThreadsProvider>); await tick() })
  await act(tick)
  expect([...highlights.values()].flatMap(x => x.ranges)).toHaveLength(0)
})

it('shows the complete server count and original underline with no replies loaded', async () => {
  const open = vi.fn()
  await act(async () => { root.render(<MessageQuoteThreadsProvider scope="cold-account:chat" sourceRef="source" chat items={[original]} onOpenComments={open}>
    <ArkmeMessageContent item={original} sourceRef="source"/><MessageQuoteThreadBadge item={original}/>
  </MessageQuoteThreadsProvider>); await tick() })
  await act(tick)
  expect(host.querySelector('[data-arkme-quote-comments]')?.textContent).toContain('125')
  await act(async () => { await tick(); await tick(); await tick() })
  await vi.waitFor(() => expect([...highlights.values()].flatMap(x => x.ranges)).toHaveLength(1))
  await act(async () => (host.querySelector('[data-arkme-quote-comments]') as HTMLButtonElement).click())
  expect(open).toHaveBeenCalledWith(original)
})

it('clears personal summary projections and never polls the human-member-only summary from a delegated source', async () => {
  const render = (accessKind: 'personal_membership' | 'team_delegation') => root.render(
    <MessageQuoteThreadsProvider scope="same-account:chat" sourceRef="source" accessKind={accessKind} chat items={[original, reply]} onOpenComments={() => {}}>
      <ArkmeMessageContent item={original} sourceRef="source"/><MessageQuoteThreadBadge item={original}/>
    </MessageQuoteThreadsProvider>)
  await act(async () => { render('personal_membership'); await tick() })
  await vi.waitFor(() => expect(host.querySelector('[data-arkme-quote-comments]')?.textContent).toContain('125'))
  vi.mocked(callArkme).mockClear()
  await act(async () => { render('team_delegation'); await tick() })
  await act(async () => { document.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('focus')); invalidateMessageQuoteSources(); await tick() })
  expect(callArkme).not.toHaveBeenCalled()
  expect(host.querySelector('[data-arkme-quote-comments]')).toBeNull()
  expect([...highlights.values()].flatMap(value => value.ranges)).toHaveLength(0)
  expect(host.textContent).not.toContain('重试')
})

it('exposes a keyboard-accessible retry after failure and recovers the complete count', async () => {
  vi.mocked(callArkme).mockRejectedValue(new Error('评论汇总读取失败，请重试'))
  await act(async () => { root.render(<MessageQuoteThreadsProvider scope="retry:chat" sourceRef="source" chat items={[original]} onOpenComments={() => {}}>
    <ArkmeMessageContent item={original} sourceRef="source"/><MessageQuoteThreadBadge item={original}/>
  </MessageQuoteThreadsProvider>); await tick() })
  await act(tick)
  const retry = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('重试'))!
  expect(retry.getAttribute('role')).toBeNull()
  expect(retry.getAttribute('aria-live')).toBe('polite')
  expect(host.querySelector('[data-arkme-quote-comments]')).toBeNull()
  vi.mocked(callArkme).mockResolvedValue([{ actionRef: 'action', summary: { accessible: true, complete: true, commentCount: 125, quoteCount: 125, sourceRecordVersion: 1, anchors: [quote] } }] as never)
  await act(async () => { retry.click(); await tick(); await tick(); await tick() })
  await vi.waitFor(() => expect(host.querySelector('[data-arkme-quote-comments]')?.textContent).toContain('125'))
})

it('does not abort in-flight summary requests or rebind global listeners when items array reference changes (B21)', async () => {
  const capturedSignals: AbortSignal[] = []
  let resolveSummary!: (value: unknown) => void
  vi.mocked(callArkme).mockImplementation(async (_op, _params, signal) => {
    if (signal) capturedSignals.push(signal)
    return await new Promise(resolve => { resolveSummary = resolve }) as never
  })
  const addWindow = vi.spyOn(window, 'addEventListener')
  const render = (list: ArkmeTimelineItem[]) => root.render(
    <MessageQuoteThreadsProvider scope="stable:chat" sourceRef="source" chat items={list} onOpenComments={() => {}}>
      <ArkmeMessageContent item={original} sourceRef="source"/><MessageQuoteThreadBadge item={original}/>
    </MessageQuoteThreadsProvider>,
  )
  await act(async () => { render([original]); await tick() })
  await vi.waitFor(() => expect(capturedSignals.length).toBe(1))
  const focusAdds = addWindow.mock.calls.filter(([name]) => name === 'focus').length
  await act(async () => { render([original, reply]); await tick() })
  expect(capturedSignals[0]?.aborted).toBe(false)
  expect(addWindow.mock.calls.filter(([name]) => name === 'focus').length).toBe(focusAdds)
  await act(async () => {
    resolveSummary([{ actionRef: 'action', summary: { accessible: true, complete: true, commentCount: 3, quoteCount: 3, sourceRecordVersion: 1, anchors: [quote] } }])
    await tick()
  })
  await vi.waitFor(() => expect(host.querySelector('[data-arkme-quote-comments]')?.textContent).toContain('3'))
})
