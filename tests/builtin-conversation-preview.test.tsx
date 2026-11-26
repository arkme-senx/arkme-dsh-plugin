// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
const { call, suspend } = vi.hoisted(() => ({ call: vi.fn(), suspend: vi.fn(() => vi.fn()) }))
vi.mock('../src/client/api.js', async () => ({ callArkme: call, ArkmeClientError: (await import('../src/sdk/index.js')).ArkmeClientError }))
vi.mock('../src/client/read-intent-visibility.js', () => ({ suspendArkmeVisibleReadIntent: suspend }))
vi.mock('../src/client/ArkmeRichContent.js', () => ({ ArkmeMessageContent: ({item}: any) => <span>{item.text}</span> }))
vi.mock('../src/client/ArkoImageAttachments.js', () => ({ ArkoMessageImages: () => null }))
vi.mock('../src/client/ArkmeMarkdownBody.js', () => ({ ArkmeMarkdownBody: ({text}: any) => <span>{text}</span> }))
import { ArkmeClientError } from '../src/sdk/index.js'
import { selfFeedLocalCursor } from '../src/self-feed-cursor.js'
import { BuiltinConversationPreview } from '../src/client/BuiltinConversationPreview.js'
import { BuiltinDirectoryPreferences, parseBuiltinPins } from '../src/client/builtin-directory-preferences.js'
import { ArkmeUiController } from '../src/client/ui-controller.js'
import type { ArkmeSourceItem } from '../src/types.js'
let host: HTMLDivElement, root: Root
const close = vi.fn()
const source = { sourceRef: 'my-topic', kind: 'topic', displayName: '工作', activeAtMillis: 1, unreadCount: 0 } as ArkmeSourceItem
const msg = (id: string, at=1) => ({ itemUid: id, text: id, sendAtMillis: at, isMe: true, senderName: '我' })
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!
beforeEach(() => { vi.clearAllMocks(); call.mockReset(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host=document.createElement('div'); document.body.append(host); root=createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
it('keeps remembered personal topic and reads only its timeline, with stable paged content on errors', async () => {
  const ui = new ArkmeUiController(); ui.selectSource(source); ui.showArko()
  const before = ui.getSnapshot(); expect(ui.getRememberedSelfSource()).toBe(source); expect(ui.getSnapshot()).toBe(before)
  call.mockResolvedValueOnce({ items: [msg('new', 2)], hasMore: true, nextCursor: { beforeMillis: 2 } })
    .mockRejectedValueOnce(new Error('网络断开')).mockResolvedValueOnce({ items: [msg('old')], hasMore: false })
  await act(async () => root.render(<BuiltinConversationPreview kind="self" name="发给自己" selfSource={source} onClose={close} />))
  expect(document.body.textContent).toContain('工作'); expect(document.body.textContent).toContain('new')
  await act(async () => button('加载更早消息').click())
  expect(document.body.textContent).toContain('网络断开'); expect(document.body.textContent).toContain('new')
  await act(async () => button('重试').click())
  expect(document.body.textContent).toContain('old'); expect(document.body.textContent).toContain('new')
  expect(call.mock.calls.every(([op,p]) => op === 'source.timeline' && p.sourceRef === 'my-topic')).toBe(true)
  expect(suspend).toHaveBeenCalledOnce()
  await act(async () => document.querySelector('[data-arkme-builtin-preview-backdrop]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  expect(close).toHaveBeenCalledOnce()
  ui.authChanged(false); expect(ui.getRememberedSelfSource()).toBeUndefined()
})
it('does not start an Arko session and drops a stale account response', async () => {
  let finish!: (value: unknown) => void
  call.mockImplementationOnce(() => new Promise(r => finish=r)).mockResolvedValueOnce({ items: [{sessionId:2,messageId:2,role:'assistant',text:'新账号消息',createdAtMillis:2}],hasMore:false })
  await act(async () => root.render(<BuiltinConversationPreview key="prod:11" kind="arko" name="Arko" onClose={close} />))
  const signal = call.mock.calls[0]![2] as AbortSignal
  await act(async () => root.render(<BuiltinConversationPreview key="prod:22" kind="arko" name="Arko" onClose={close} />))
  expect(signal.aborted).toBe(true)
  await act(async () => finish({ items:[{sessionId:1,messageId:1,role:'user',text:'旧账号隐私',createdAtMillis:1}],hasMore:false }))
  expect(document.body.textContent).not.toContain('旧账号隐私'); expect(document.body.textContent).toContain('新账号消息')
  expect(call.mock.calls.every(([op]) => op === 'arko.history')).toBe(true)
})
it('previews Harness tasks then real read-only history without navigation or commands', async () => {
  call.mockImplementation(async op => op === 'remote.sessions.list' ? { contractVersion:1,items:[{runtimeRef:'runtime',sessionRef:'session',title:'任务甲',presence:'offline',capabilities:[],workspaceName:'项目'}] }
    : { nodes:[{node_ref:'m',kind:'assistant',anchor_seq:1,ordinal:0,time:1,presentation:{details:'真实回复',tone:'neutral'}}],complete:true })
  await act(async () => root.render(<BuiltinConversationPreview kind="harness" name="DeepSeek Harness" onClose={close} />))
  await act(async () => button('任务甲项目').click())
  expect(document.body.textContent).toContain('真实回复')
  expect(call).toHaveBeenLastCalledWith('remote.session.read', {runtimeRef:'runtime',sessionRef:'session'},expect.any(AbortSignal))
  expect(call.mock.calls.every(([op]) => ['remote.sessions.list','remote.session.read'].includes(op))).toBe(true)
  await act(async () => document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  expect(close).toHaveBeenCalledOnce()
})
it('rejects repeating pagination without dropping loaded content', async () => {
  call.mockResolvedValue({ items:[{sessionId:1,messageId:1,role:'user',text:'保留',createdAtMillis:1}],hasMore:true,nextOffset:40 })
  await act(async () => root.render(<BuiltinConversationPreview kind="arko" name="Arko" onClose={close} />))
  await act(async () => button('加载更早消息').click())
  expect(document.body.textContent).toContain('历史分页异常');expect(document.body.textContent).toContain('保留')
})
it('persists only stable entry IDs, isolates accounts and reports save failures', () => {
  const data = new Map<string,string>(), storage = {getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value)}}
  const prefs=new BuiltinDirectoryPreferences(()=>storage), changed=vi.fn();prefs.subscribe(changed)
  prefs.pin('prod:11','self',true);prefs.pin('prod:11','harness',true)
  expect(prefs.read('prod:11').self).toBeGreaterThan(0);expect(prefs.read('test:11')).toEqual({});expect(changed).toHaveBeenCalledTimes(2)
  prefs.pin('prod:11','self',false);expect(prefs.read('prod:11').self).toBeUndefined()
  expect(parseBuiltinPins('{"self":-1,"harness":"bad","arko":5,"foreign":1}')).toEqual({arko:5})
  expect(()=>new BuiltinDirectoryPreferences(()=>undefined).pin('prod:11','self',true)).toThrow('本机设置保存失败')
})

const aggregate = { ...source, sourceRef: 'my-aggregate', kind: 'send_to_self' } as ArkmeSourceItem
const mountAggregate = async (key = 'account-one') => await act(async () => root.render(
  <BuiltinConversationPreview key={key} kind="self" name="发给自己" selfSource={aggregate} onClose={close} />))
const connectivity = (online: boolean) => vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(online)
const localPage = (id: string) => ({ items: [msg(id)], hasMore: false, cache: { origin: 'local', persistence: 'committed', stale: true } })
afterEach(() => vi.restoreAllMocks())

it('reads the saved personal head and continuation offline, then refreshes the head from the network on reconnect', async () => {
  const online = connectivity(false)
  const nextCursor = selfFeedLocalCursor({ sendAtMillis: 7, itemUid: 'boundary' })
  call.mockImplementation(async (_op, {cursor}) => cursor?.unified?.mode === 'older' ? localPage('本地旧页')
    : cursor?.unified?.cacheOnly ? {...localPage('本地首页'), hasMore:true, nextCursor} : {items:[msg('联网新页')],hasMore:false})
  await mountAggregate(); expect(document.body.textContent).toContain('本地首页')
  expect(document.body.textContent).toContain('当前离线')
  await act(async () => button('加载更早消息').click());expect(document.body.textContent).toContain('本地旧页')
  expect(call.mock.calls.map(([,p])=>p.cursor)).toEqual([selfFeedLocalCursor(),nextCursor])
  online.mockReturnValue(true);await act(async () => window.dispatchEvent(new Event('online')))
  expect(document.body.textContent).toContain('联网新页');expect(document.body.textContent).not.toContain('当前离线')
  expect(call.mock.calls.at(-1)?.[1]).toEqual({sourceRef:aggregate.sourceRef,limit:40})
})

it('uses the remote page boundary if the device goes offline before loading earlier messages', async () => {
  const online=connectivity(true), nextCursor={sendAtMillis:7,itemUid:'older'}
  call.mockImplementation(async (_op,{cursor})=> cursor?.unified?.mode==='older'?localPage('本地较早记录')
    :cursor?.unified?.cacheOnly?{items:[],hasMore:false}:{items:[msg('线上首页')],hasMore:true,nextCursor})
  await mountAggregate();online.mockReturnValue(false)
  await act(async () => button('加载更早消息').click())
  expect(call.mock.calls.at(-1)?.[1].cursor).toEqual(selfFeedLocalCursor(nextCursor));expect(document.body.textContent).toContain('本地较早记录')
})

it('waits for a deferred local read after the foreground transport fails on a seemingly online device', async () => {
  connectivity(true);let localReads=0
  call.mockImplementation(async (_op,{cursor},signal:AbortSignal)=>{
    if (!cursor) throw new ArkmeClientError({code:'arkme-network-error',message:'fixture断线',retryable:true})
    if (++localReads===1) return await new Promise((_ok,no)=>signal.addEventListener('abort',()=>no(signal.reason),{once:true}))
    return localPage('延迟缓存正文')
  })
  await mountAggregate();await act(async()=>{await vi.waitFor(()=>expect(localReads).toBe(2),{timeout:1000})})
  expect(document.body.textContent).toContain('延迟缓存正文');expect(document.body.textContent).toContain('当前离线')
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('distinguishes an unvisited cache from a previously confirmed empty personal feed', async () => {
  connectivity(false);call.mockResolvedValueOnce({items:[],hasMore:false}).mockResolvedValueOnce({...localPage(''),items:[]})
  await mountAggregate();expect(document.body.textContent).toContain('本机没有已保存的聊天记录');expect(document.body.textContent).not.toContain('暂无内容')
  await act(async()=>button('重试').click());expect(document.body.textContent).toContain('暂无内容');expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(call.mock.calls.every(([,p])=>p.cursor.unified.cacheOnly)).toBe(true)
})

it.each(['arkme-code-1004','read-account-changed','privacy-snapshot-changed'])('clears visible content and refuses offline fallback after %s',async code=>{
  const online=connectivity(false)
  call.mockImplementation(async(_op,{cursor})=>{if(cursor?.unified?.cacheOnly)return localPage('旧身份正文');throw new ArkmeClientError({code,message:'授权已变',retryable:true})})
  await mountAggregate();expect(document.body.textContent).toContain('旧身份正文')
  online.mockReturnValue(true);await act(async()=>window.dispatchEvent(new Event('online')))
  expect(document.body.textContent).toContain('授权已变');expect(document.body.textContent).not.toContain('旧身份正文')
  const before=call.mock.calls.length;online.mockReturnValue(false);await act(async()=>button('重试').click());expect(call).toHaveBeenCalledTimes(before)
  call.mockResolvedValue({items:[msg('恢复授权')],hasMore:false});online.mockReturnValue(true);await act(async()=>window.dispatchEvent(new Event('online')))
  expect(document.body.textContent).toContain('恢复授权')
})
