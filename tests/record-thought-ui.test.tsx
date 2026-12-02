// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))
import { RecordThoughtEntry, RecordThoughtContent, RecordThoughtMessageFooter, RecordThoughtsProvider, useRecordThoughtReplySummary } from '../src/client/RecordThoughts.js'
import { publishThoughtInvalidation } from '../src/client/thought-invalidations.js'
import { ArkmeMessageTimestamp } from '../src/client/ArkmeMessageTimestamp.js'
const item = { itemUid: 'note', sendAtMillis: 1, isMe: true, version: 1 }
let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers()
  mocks.callArkme.mockReset().mockResolvedValue({ accountScope: 'production:42', items: [{ id: 'one', recordUid: 'note', content: '**建议内容**', biz: 1 }] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const load = () => act(async () => vi.advanceTimersByTimeAsync(32))
function App({ enabled = true, scope = 'production:42', own = true }: { enabled?: boolean; scope?: string; own?: boolean }) {
  const [open, setOpen] = useState(false)
  const record = { ...item, isMe: own }
  return <RecordThoughtsProvider accountScope={scope} enabled={enabled}>
    <p>原始消息正文</p><RecordThoughtEntry item={record} onOpen={() => setOpen(true)}/>
    {open && <RecordThoughtContent item={record}/>}
  </RecordThoughtsProvider>
}
it('opens the full Markdown thought from a quiet message entry without a second read', async () => {
  await act(async () => root.render(<App/>)); await load()
  expect(host.textContent).toContain('Arko有想法')
  expect(host.textContent).not.toContain('建议内容')
  await act(async () => host.querySelector<HTMLButtonElement>('[data-arkme-record-thought-entry]')!.click())
  expect(host.querySelector('[data-arkme-record-thought-content] strong')?.textContent).toBe('建议内容')
  await load(); expect(mocks.callArkme).toHaveBeenCalledOnce()
  expect(mocks.callArkme.mock.calls[0]!.slice(0, 2)).toEqual(['record.thoughts.query', { expectedAccountScope: 'production:42', recordUids: ['note'] }])
})
it('does not reserve space for empty results or expose entry UI outside the enabled self workspace', async () => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [] })
  await act(async () => root.render(<App/>)); await load()
  expect(host.textContent).toBe('原始消息正文')
  await act(async () => root.render(<App enabled={false}/>)); await load()
  expect(host.querySelector('[data-arkme-record-thought-entry]')).toBeNull()
  expect(mocks.callArkme).toHaveBeenCalledOnce()
})
it('never queries another author and clears old account content immediately on account switching', async () => {
  await act(async () => root.render(<App own={false}/>)); await load()
  expect(mocks.callArkme).not.toHaveBeenCalled()
  await act(async () => root.render(<App/>)); await load()
  expect(host.textContent).toContain('Arko有想法')
  await act(async () => root.render(<App scope="production:7"/>))
  expect(host.textContent).not.toContain('Arko有想法')
  await load(); expect(host.textContent).not.toContain('Arko有想法')
})

it('keeps a continuation row and its status line stable through temporary read recovery', async () => {
  const refresh = vi.fn()
  const thought = { id: 'pending', recordUid: 'note', biz: 2 as const, status: 'generating' as const, content: '' }
  const render = (error?: string) => root.render(<RecordThoughtContent item={item} embedded items={[thought]}
    refreshError={error} onRefresh={refresh}/>)
  await act(async () => render())
  const section = host.querySelector('[data-arkme-record-thought-content]')
  const row = host.querySelector('[data-arkme-thought-reply]')
  expect(host.querySelector<HTMLElement>('[role="status"]')?.style.minHeight).toBe('20px')
  await act(async () => render('Failed to fetch'))
  expect(host.querySelector('[data-arkme-record-thought-content]')).toBe(section)
  expect(host.querySelector('[data-arkme-thought-reply]')).toBe(row)
  expect(host.textContent).toContain('连接暂时不畅')
  expect(host.querySelector<HTMLElement>('[role="status"]')?.style.minHeight).toBe('20px')
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(refresh).toHaveBeenCalledOnce()
  expect(mocks.callArkme).not.toHaveBeenCalled()
  await act(async () => render())
  expect(host.querySelector('[data-arkme-thought-reply]')).toBe(row)
  expect(host.textContent).toContain('Arko 正在回复')
})
it('allows a failed detail read to retry without changing the original message', async () => {
  mocks.callArkme.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <p>原始消息正文</p><RecordThoughtContent item={item}/>
  </RecordThoughtsProvider>)); await load()
  expect(host.textContent).toContain('想法暂时无法读取')
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click()); await load()
  expect(host.textContent).toContain('建议内容'); expect(host.textContent).toContain('原始消息正文')
  expect(host.textContent).not.toContain('暂时无法读取')
})

it('presents a thought as an Arko reply without a second heading or invented message time', async () => {
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <RecordThoughtContent item={item}/>
  </RecordThoughtsProvider>)); await load()
  const reply = host.querySelector('[data-arkme-thought-reply="one"]')!
  expect(reply.querySelector('[data-arkme-avatar]')).not.toBeNull()
  expect(reply.querySelector('[data-arkme-thought-author]')?.textContent).toBe('Arko')
  expect(reply.querySelector('strong')?.textContent).toBe('建议内容')
  expect(reply.textContent).not.toContain('Arko有想法')
  expect(reply.querySelector('time')).toBeNull()
  expect(host.querySelector('[data-arkme-thought-reply-count]')?.textContent).toBe('共1条延展')
})

it('activates Arko replies by card click or keyboard without consuming links or selected text', async () => {
  const reply = vi.fn()
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'one', recordUid: 'note', content: '建议 [链接](https://example.com)', biz: 1 },
  ] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <RecordThoughtContent item={item} embedded onReply={reply} selectedThoughtId="one"/>
  </RecordThoughtsProvider>)); await load()
  const card = host.querySelector<HTMLElement>('[data-arkme-thought-reply]')!
  expect(card.getAttribute('role')).toBe('button')
  expect(card.getAttribute('aria-pressed')).toBe('true')
  const link = card.querySelector('a')!
  link.addEventListener('click', event => event.preventDefault())
  await act(async () => link.click())
  expect(reply).not.toHaveBeenCalled()
  const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '所选片段' } as Selection)
  await act(async () => card.click())
  expect(reply).not.toHaveBeenCalled()
  selection.mockRestore()
  await act(async () => card.click())
  await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await act(async () => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(reply).toHaveBeenCalledTimes(2)
  expect(reply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'one', recordUid: 'note' }))
})

it.each(['generating', 'failed'] as const)('retains the Arko author and %s state in embedded replies', async status => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'state', recordUid: 'note', content: '', biz: 2, status, visibility: 'user' },
    { id: 'old', recordUid: 'note', content: '旧回复', biz: 1, status: 'invalidated' },
  ] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <RecordThoughtContent item={item} embedded onReply={() => { throw new Error('unfinished replies are not selectable') }}/>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelectorAll('[data-arkme-thought-reply]')).toHaveLength(1)
  expect(host.querySelector('[data-arkme-thought-author]')?.textContent).toBe('Arko')
  expect(host.textContent).toContain(status === 'generating' ? 'Arko 正在思考' : 'Arko 暂时没能完成回应')
  expect(host.textContent).toContain('仅你可见')
  expect(host.textContent).not.toContain('旧回复')
  expect(host.querySelector('[data-arkme-thought-reply-count]')).toBeNull()
  expect(host.querySelector('[data-arkme-thought-reply]')?.getAttribute('role')).toBeNull()
})

it('renders private chat companion thoughts (scene 5) strictly on user-authored messages and opens normal detail for follow-up', async () => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'companion-5', recordUid: 'note', content: '对方语气确实有点冲，但你回得很体面。', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 1, replyTargetRef: 'signed-reply', speechMood: 'caring', speechLead: '心疼你一下' },
  ] })
  const openDetail = vi.fn(), reply = vi.fn()
  const ownRecord = { ...item, isMe: true, messageActionRef: 'signed' }
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="chat-source" chat enabled>
    <RecordThoughtEntry item={ownRecord} onOpen={openDetail}/><RecordThoughtContent item={ownRecord} onReply={reply}/>
  </RecordThoughtsProvider>)); await load()
  expect(mocks.callArkme.mock.calls[0]!.slice(0, 2)).toEqual(['chat.thoughts.query', { expectedAccountScope: 'production:42', sourceRef: 'chat-source', messageActionRefs: ['signed'] }])
  const entry = host.querySelector<HTMLButtonElement>('[data-arkme-thought-entry-button]')!
  expect(entry.textContent).toContain('Arko有想法')
  expect(entry.textContent).toContain('仅你可见')
  expect(host.textContent).not.toContain('填入输入框')
  expect(host.textContent).not.toContain('换一句')
  expect(document.querySelector('[data-arkme-chat-suggestion-dialog]')).toBeNull()
  await act(async () => entry.click())
  expect(openDetail).toHaveBeenCalledOnce()
  const card = host.querySelector<HTMLElement>('[data-arkme-thought-reply="companion-5"]')!
  expect(card.textContent).toContain('对方语气确实有点冲')
  await act(async () => card.click())
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ id: 'companion-5', scene: 5, replyTargetRef: 'signed-reply' }))
})

it('hides automatic chat companion thoughts (scene 4/5) on counterpart messages and stays silent when generating or failed', async () => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'peer-5', recordUid: 'note', content: '不应出现在对方消息下', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 1 },
  ] })
  const peerRecord = { ...item, isMe: false, messageActionRef: 'signed' }
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="chat-source" chat enabled>
    <div className="arkme-timed-bubble"><RecordThoughtMessageFooter item={peerRecord} onOpen={() => {}}><ArkmeMessageTimestamp at={item.sendAtMillis}/></RecordThoughtMessageFooter></div>
    <RecordThoughtContent item={peerRecord}/>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelector('[data-arkme-thought-message-footer]')).toBeNull()
  expect(host.querySelector('[data-arkme-thought-entry-button]')).toBeNull()
  expect(host.textContent).not.toContain('不应出现在对方消息下')

  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'gen-5', recordUid: 'note', content: '', biz: 1, scene: 5, visibility: 'user', status: 'generating', generation: 1 },
    { id: 'fail-4', recordUid: 'note', content: '', biz: 1, scene: 4, visibility: 'user', status: 'failed', generation: 1 },
  ] })
  const ownRecord = { ...item, isMe: true, messageActionRef: 'signed' }
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="chat-source-2" chat enabled>
    <RecordThoughtEntry item={ownRecord} onOpen={() => {}}/><RecordThoughtContent item={ownRecord}/>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelector('[data-arkme-thought-entry-button]')).toBeNull()
  expect(host.textContent).not.toContain('正在思考')
  expect(host.textContent).not.toContain('暂时没能完成')
})
it('counts ready sender companion thoughts together with manual Arko replies in detail summary', async () => {
  function Summary() { const summary = useRecordThoughtReplySummary({ ...item, isMe: true, messageActionRef: 'signed' }); return <output>{JSON.stringify(summary)}</output> }
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'companion', recordUid: 'note', content: '伴随想法', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 1 },
    { id: 'reply', recordUid: 'note', content: '主动回应', biz: 2, scene: 2, visibility: 'members', status: 'ready', generation: 1 },
  ] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="chat" chat enabled><Summary/></RecordThoughtsProvider>)); await load()
  expect(host.textContent).toBe('{"count":2,"hasContent":true}')
})

it('ignores thought-reply realtime wakeups in the root thought store', async () => {
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <RecordThoughtEntry item={item} onOpen={() => {}}/>
  </RecordThoughtsProvider>)); await load()
  expect(mocks.callArkme).toHaveBeenCalledOnce()
  await act(async () => publishThoughtInvalidation({ accountScope: 'production:42', thoughtReplyRootUid: 'note' })); await load()
  expect(mocks.callArkme).toHaveBeenCalledOnce()
})
it('separates group-public replies from private whispers and hides invalidated projections', async () => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [
    { id: 'public', recordUid: 'note', content: '公开回答', biz: 2, scene: 2, visibility: 'members', status: 'ready' },
    { id: 'private', recordUid: 'note', content: '私人分析', biz: 2, scene: 3, visibility: 'user', status: 'ready' },
    { id: 'old', recordUid: 'note', content: '旧建议', biz: 1, scene: 5, visibility: 'user', status: 'invalidated' },
  ] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="group" chat enabled>
    <RecordThoughtEntry item={{ ...item, messageActionRef: 'signed' }} onOpen={() => {}}/>
    <RecordThoughtContent item={{ ...item, messageActionRef: 'signed' }}/>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelectorAll('[data-arkme-thought-entry-button]')).toHaveLength(2)
  expect([...host.querySelectorAll('[data-arkme-thought-entry-button]')].every(entry => entry.textContent?.startsWith('Arko有想法'))).toBe(true)
  expect(host.textContent).toContain('公开回答'); expect(host.textContent).toContain('私人分析'); expect(host.textContent).not.toContain('旧建议')
  expect(host.querySelectorAll('[data-arkme-record-thought-entry] button')[0]?.textContent).not.toContain('仅你可见')
  expect(host.querySelectorAll('[data-arkme-record-thought-entry] button')[1]?.textContent).toContain('仅你可见')
})
it('shows generation and failure states without inventing a completed result or automatically generating', async () => {
  const fill = vi.fn()
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [{ id: 'pending', recordUid: 'note', content: '', biz: 2, scene: 1, status: 'generating' }] })
  const render = () => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="chat" chat enabled onFill={fill}><RecordThoughtEntry item={{ ...item, messageActionRef: 'signed' }} onOpen={() => {}}/></RecordThoughtsProvider>)
  await act(async () => { render() }); await load(); expect(host.textContent).toContain('Arko 正在思考')
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [{ id: 'pending', recordUid: 'note', content: '', biz: 2, scene: 1, status: 'failed' }] })
  await act(async () => vi.advanceTimersByTimeAsync(4_032)); expect(host.textContent).toContain('暂时没能完成')
  await act(async () => host.querySelector('button')!.click()); expect(fill).toHaveBeenCalledExactlyOnceWith('@阿森 ', true)
  expect(mocks.callArkme.mock.calls.every(([operation]) => operation === 'chat.thoughts.query')).toBe(true)
})

it('keeps the thought entry and original clock inside the bubble and opens its detail once', async () => {
  const open = vi.fn(), bubbleClick = vi.fn(), scroll = vi.fn()
  HTMLElement.prototype.scrollIntoView = scroll
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <div className="arkme-timed-bubble" onClick={bubbleClick}><p>短消息</p>
      <RecordThoughtMessageFooter item={item} onOpen={open}><ArkmeMessageTimestamp at={item.sendAtMillis}/></RecordThoughtMessageFooter>
    </div>
    <RecordThoughtContent item={item}/>
  </RecordThoughtsProvider>)); await load()
  const entry = host.querySelector<HTMLButtonElement>('[data-arkme-record-thought-entry]')!
  expect(entry.closest('.arkme-timed-bubble')).not.toBeNull()
  expect(entry.parentElement?.hasAttribute('data-arkme-thought-message-footer')).toBe(true)
  expect(entry.parentElement?.querySelector('time')?.dateTime).toBe(new Date(1).toISOString())
  await act(async () => entry.click())
  expect(open).toHaveBeenCalledOnce(); expect(bubbleClick).not.toHaveBeenCalled()
  expect(scroll).not.toHaveBeenCalled()
  await load(); expect(mocks.callArkme).toHaveBeenCalledOnce()
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView
})

it.each(['empty', 'invalidated'] as const)('retains the original direct timestamp and no footer for %s thoughts', async mode => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: mode === 'empty' ? [] : [{ id: 'old', recordUid: 'note', content: '过期想法', biz: 1, status: 'invalidated' }] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <div className="arkme-timed-bubble"><p>消息正文</p><RecordThoughtMessageFooter item={item} onOpen={() => {}}><ArkmeMessageTimestamp at={item.sendAtMillis}/></RecordThoughtMessageFooter></div>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelector('[data-arkme-thought-message-footer]')).toBeNull()
  expect(host.querySelector('.arkme-timed-bubble > time')).not.toBeNull()
  expect(host.textContent).not.toContain('过期想法')
})

it('keeps generating thought state inside the bubble footer without presenting a completed entry', async () => {
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [{ id: 'pending', recordUid: 'note', content: '', biz: 2, status: 'generating' }] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled>
    <div className="arkme-timed-bubble"><RecordThoughtMessageFooter item={item} onOpen={() => {}}><ArkmeMessageTimestamp at={item.sendAtMillis}/></RecordThoughtMessageFooter></div>
  </RecordThoughtsProvider>)); await load()
  expect(host.querySelector('[data-arkme-thought-message-footer] [role="status"]')?.textContent).toContain('Arko 正在思考')
  expect(host.querySelector('[data-arkme-thought-message-footer] button')).toBeNull()
})

it.each([
  { source: 'self', chat: false, scene: 1, biz: 1, visibility: 'user', isMe: true },
  { source: 'private', chat: true, scene: 5, biz: 1, visibility: 'user', isMe: true },
  { source: 'group-companion', chat: true, scene: 4, biz: 1, visibility: 'user', isMe: true },
  { source: 'group', chat: true, scene: 2, biz: 2, visibility: 'members', isMe: true },
])('shares the in-bubble footer and activation for $source thoughts', async ({ source, chat, scene, biz, visibility, isMe }) => {
  const open = vi.fn(), bubbleClick = vi.fn(), record = { ...item, isMe, messageActionRef: 'signed' }
  mocks.callArkme.mockResolvedValue({ accountScope: 'production:42', items: [{ id: 'one', recordUid: 'note', content: '私有正文不在入口展开', scene, biz, visibility, status: 'ready' }] })
  await act(async () => root.render(<RecordThoughtsProvider accountScope="production:42" enabled chat={chat} sourceRef={source}>
    <div className="arkme-timed-bubble" onClick={bubbleClick}><p>消息正文</p>
      <RecordThoughtMessageFooter item={record} onOpen={open}><ArkmeMessageTimestamp at={item.sendAtMillis}/></RecordThoughtMessageFooter>
    </div>
  </RecordThoughtsProvider>)); await load()
  const footer = host.querySelector('[data-arkme-thought-message-footer]')!
  const entry = footer.querySelector<HTMLButtonElement>('[data-arkme-thought-entry-button]')!
  expect(entry.textContent).toContain('Arko有想法')
  expect(entry.closest('.arkme-timed-bubble')).not.toBeNull()
  expect(footer.querySelectorAll('time')).toHaveLength(1)
  expect(host.textContent).not.toContain('私有正文不在入口展开')
  if (chat) expect(entry.textContent?.includes('仅你可见')).toBe(visibility === 'user')
  await act(async () => entry.click())
  expect(open).toHaveBeenCalledOnce(); expect(bubbleClick).not.toHaveBeenCalled()
  await load(); expect(mocks.callArkme).toHaveBeenCalledOnce()
})

it('drops a chat footer immediately when its source is no longer readable', async () => {
  const render = (enabled: boolean) => root.render(<RecordThoughtsProvider accountScope="production:42" sourceRef="group" chat enabled={enabled}>
    <div className="arkme-timed-bubble"><RecordThoughtMessageFooter item={{ ...item, messageActionRef: 'signed' }} onOpen={() => {}}>
      <ArkmeMessageTimestamp at={item.sendAtMillis}/>
    </RecordThoughtMessageFooter></div>
  </RecordThoughtsProvider>)
  await act(async () => render(true)); await load()
  expect(host.querySelector('[data-arkme-thought-message-footer]')).not.toBeNull()
  await act(async () => render(false))
  expect(host.querySelector('[data-arkme-thought-message-footer]')).toBeNull()
  expect(host.querySelector('.arkme-timed-bubble > time')).not.toBeNull()
})
