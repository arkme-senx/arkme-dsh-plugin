import {afterEach, describe, expect, it, vi} from 'vitest'
import {conversationWindowTarget, openConversationWindow} from '../src/client/conversation-window.js'
import {ArkmeComposerDraftStore} from '../src/client/composer-draft-store.js'
import {connectConversationDrafts} from '../src/client/conversation-window-sync.js'
afterEach(() => vi.unstubAllGlobals())
const source = {kind:'private_chat', sourceKey:'chat:1', sourceRef:'signed', displayName:'张三'} as any
describe('conversation window entry', () => {
 it('accepts only the approved types and stable identities', () => {
  for (const kind of ['private_chat','group_chat','send_to_self']) expect(conversationWindowTarget('prod:7', {...source,kind})?.source.kind).toBe(kind)
  for (const kind of ['arko','bot','agent','topic']) expect(conversationWindowTarget('prod:7', {...source,kind})).toBeUndefined()
 })
 it('reports an unsupported shell without changing navigation', async () => {
  await expect(openConversationWindow(source)).rejects.toThrow('客户端')
 })
})
it('synchronizes text, attachments and clears by key without echo or deleting other drafts', async () => {
 const a = new ArkmeComposerDraftStore(), b = new ArkmeComposerDraftStore(); const listeners = new Map<number, Function>(); const states = new Map();
 const bridge = (id: number): any => ({snapshot: async () => [...states.values()], onEvent: (fn: Function) => {listeners.set(id,fn); return () => listeners.delete(id)}, publish: async (event: any) => {states.set(event.key,event); for (const [key, fn] of listeners) if(key !== id) fn(event); return true}})
 const key = 'arkme-composer:7:source:private_chat:chat%3A1';
 const stopA = await connectConversationDrafts(bridge(1),a,7,'prod:7'), stopB = await connectConversationDrafts(bridge(2),b,7,'prod:7');
 const parent = {itemUid:'parent',messageActionRef:'opaque-action',senderName:'作者',isMe:false,sendAtMillis:1,title:'',textContent:'父消息',status:1}
 a.setExtensionTarget(key,parent)
 a.setText(key,'hello'); await vi.waitFor(() => expect(b.get(key).text).toBe('hello')); expect(b.get(key).text).toBe('hello');
 expect(b.get(key).extensionTarget?.item).toEqual(parent)
 b.setText(key,'edited in secondary'); await vi.waitFor(() => expect(a.get(key).text).toBe('edited in secondary'))
 expect(a.get(key).extensionTarget?.item).toEqual(parent)
 b.setText('arkme-composer:7:source:group_chat:chat%3A2','group');
 a.clear(key); await vi.waitFor(() => expect(b.get(key).text).toBe('')); await vi.waitFor(() => expect(b.get('arkme-composer:7:source:group_chat:chat%3A2').text).toBe('group')); expect(b.get('arkme-composer:7:source:group_chat:chat%3A2').text).toBe('group');
 stopA(); stopB();
})
it('replicates replacement and removal of a cached long-article card', async () => {
 const {ComposerArticleStore} = await import('../src/client/composer-article-store.js')
 const a = new ArkmeComposerDraftStore(), b = new ArkmeComposerDraftStore(), aa = new ComposerArticleStore(), bb = new ComposerArticleStore()
 const listeners = new Map<number,Function>(); const states = new Map()
 const bridge = (id:number): any => ({snapshot:async()=>[...states.values()],onEvent:(fn:Function)=>{listeners.set(id,fn);return()=>listeners.delete(id)},publish:async(event:any)=>{states.set(event.key,event);for(const [k,fn] of listeners)if(k!==id)fn(event);return true}})
 const key='test:42:arkme-composer:42:source:private_chat:chat%3A1'
 const article=(name:string):any=>({kind:'existing',detail:{sourceRef:'ref',title:name,textContent:name},messageActionRef:name})
 const stopA=await connectConversationDrafts(bridge(1),a,42,'test:42',aa),stopB=await connectConversationDrafts(bridge(2),b,42,'test:42',bb)
 aa.set(key,article('A')); expect(bb.get(key)?.article).toEqual(aa.get(key)?.article)
 aa.set(key,article('B')); await vi.waitFor(()=>expect(bb.get(key)?.article).toEqual(aa.get(key)?.article))
 bb.remove(key); await vi.waitFor(()=>expect(aa.get(key)).toBeUndefined()); stopA();stopB()
})
it('replicates a parent-only extension draft and its cancellation without echo', async () => {
 const a = new ArkmeComposerDraftStore(), b = new ArkmeComposerDraftStore()
 const listeners = new Map<number, Function>()
 const publish = vi.fn(async (id: number, event: any) => {
  for (const [other, listener] of listeners) if (other !== id) listener(event)
  return true
 })
 const bridge = (id: number): any => ({snapshot: async () => [], onEvent: (fn: Function) => {listeners.set(id, fn); return () => listeners.delete(id)}, publish: (event: any) => publish(id, event)})
 const stopA = await connectConversationDrafts(bridge(1), a, 7, 'prod:7'), stopB = await connectConversationDrafts(bridge(2), b, 7, 'prod:7')
 const key = 'arkme-composer:7:source:private_chat:chat%3A1'
 try {
  a.setExtensionTarget(key, {itemUid:'parent',messageActionRef:'opaque-action',senderName:'作者',isMe:false,sendAtMillis:1,title:'',textContent:'父消息',status:1})
  await vi.waitFor(() => expect(b.get(key).extensionTarget?.item.itemUid).toBe('parent'))
  expect(b.get(key).text).toBe('')
  b.setExtensionTarget(key, undefined)
  await vi.waitFor(() => expect(a.get(key).extensionTarget).toBeUndefined())
  expect(publish).toHaveBeenCalledTimes(2)
 } finally { stopA(); stopB() }
})
it('does not republish a broker snapshot as a new local edit on window startup', async () => {
 const store = new ArkmeComposerDraftStore()
 const key = 'arkme-composer:7:source:private_chat:chat%3A1'
 const publish=vi.fn(async()=>true)
 const bridge:any={snapshot:async()=>[{kind:'draft',key,value:{text:'authoritative',attachments:[],mentions:[],emojis:[]}}],onEvent:()=>()=>{},publish}
 const stop=await connectConversationDrafts(bridge,store,7,'prod:7')
 expect(store.get(key).text).toBe('authoritative');expect(publish).not.toHaveBeenCalled();stop()
})

describe('navigation from a conversation window', () => {
 async function setupNavigation() {
  const {arkmeAuthStore} = await import('../src/client/auth-store.js')
  arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:42})
  vi.stubGlobal('location',{search:'?arkmeConversation=1'})
  const bridge = {version:1,account:vi.fn(async()=>false),context:vi.fn(async()=>({accountKey:'test:42'})),active:vi.fn(async()=>true),open:vi.fn(async()=>true),focusMain:vi.fn(async()=>true)}
  vi.stubGlobal('arkmeConversation',bridge)
  return bridge
 }
 it('opens another window without attempting to own the account', async () => {
  const bridge = await setupNavigation()
  await openConversationWindow(source)
  expect(bridge.account).not.toHaveBeenCalled()
  expect(bridge.open).toHaveBeenCalledWith(expect.objectContaining({accountKey:'test:42',source}))
 })
 it('falls back to the target conversation in main if native opening fails', async () => {
  const bridge = await setupNavigation(); bridge.open.mockRejectedValue(new Error('native failure'))
  const {navigateConversationWindow} = await import('../src/client/conversation-window.js')
  await expect(navigateConversationWindow(source)).resolves.toEqual({destination:'main',reason:'native failure'})
  expect(bridge.focusMain).toHaveBeenCalledWith(expect.objectContaining({source}))
 })
 it('reports failure when both destinations fail', async () => {
  const bridge = await setupNavigation(); bridge.open.mockResolvedValue(false); bridge.focusMain.mockResolvedValue(false)
  const {navigateConversationWindow} = await import('../src/client/conversation-window.js')
  await expect(navigateConversationWindow(source)).rejects.toThrow('主窗口')
 })
 it('never redirects an expired account window', async () => {
  const bridge = await setupNavigation(); bridge.active.mockResolvedValue(false)
  const {navigateConversationWindow} = await import('../src/client/conversation-window.js')
  await expect(navigateConversationWindow(source)).rejects.toThrow()
  expect(bridge.open).not.toHaveBeenCalled(); expect(bridge.focusMain).not.toHaveBeenCalled()
 })
})

it('coalesces a typing burst and flushes the final draft when disconnecting', async () => {
 const store = new ArkmeComposerDraftStore(), publish = vi.fn(async () => true)
 const bridge: any = { snapshot: async () => [], onEvent: () => () => {}, publish }
 const stop = await connectConversationDrafts(bridge, store, 7, 'prod:7')
 const key = 'arkme-composer:7:source:private_chat:chat%3A1'
 for (let i = 1; i <= 20; i++) store.setText(key, 'x'.repeat(i))
 expect(publish).not.toHaveBeenCalled()
 await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
 expect(publish.mock.calls[0]?.[0]).toMatchObject({ key, value: { text: 'x'.repeat(20) } })
 store.take(key); stop()
 expect(publish).toHaveBeenLastCalledWith({ kind: 'draft', key, value: null }, 'prod:7')
})

it('keeps a local unflushed edit when an older remote snapshot arrives', async () => {
 const store = new ArkmeComposerDraftStore(), publish = vi.fn(async () => true)
 let receive!: (event: any) => void
 const bridge: any = {snapshot:async()=>[],onEvent:(fn:any)=>{receive=fn;return()=>{}},publish}
 const stop = await connectConversationDrafts(bridge,store,7,'prod:7')
 const key = 'arkme-composer:7:source:private_chat:chat%3A1'
 store.setText(key,'new local draft')
 receive({kind:'draft',key,value:{text:'old remote',attachments:[],mentions:[],emojis:[]}})
 expect(store.get(key).text).toBe('new local draft')
 stop()
 expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({value:expect.objectContaining({text:'new local draft'})}),'prod:7')
})

it('flushes the last key before acquiring send ownership and keeps concurrent submits single', async () => {
 const {arkmeAuthStore} = await import('../src/client/auth-store.js')
 const {arkmeComposerDraftStore: store} = await import('../src/client/composer-draft-store.js')
 const {withConversationSend} = await import('../src/client/conversation-window-sync.js')
 arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:42})
 const key = 'arkme-composer:42:source:private_chat:chat%3A1'
 let current: any = null, owned = false, releaseSend!: () => void
 const hold = new Promise<void>(resolve => { releaseSend = resolve })
 const order: string[] = []
 const bridge: any = {version:1,onEvent:()=>()=>{},snapshot:async()=>current ? [current] : [],
  publish:async(event:any)=>{if(event.kind==='draft') { current=event;order.push('publish') };return true},
  acquire:async()=>{order.push('acquire');if(owned)return false;owned=true;return true},
  consumed:async()=>{},release:async()=>{owned=false},
 }
 vi.stubGlobal('arkmeConversation',bridge)
 const stop = await connectConversationDrafts(bridge,store,42,'test:42')
 store.setText(key,'最后一个字')
 const sent: string[] = []
 const send = async (consumed:()=>Promise<void>) => {sent.push(store.take(key).text);await consumed();await hold}
 const first = withConversationSend(key,send), second = withConversationSend(key,send)
 await vi.waitFor(()=>expect(sent).toEqual(['最后一个字']))
 expect(order.indexOf('publish')).toBeLessThan(order.indexOf('acquire'))
 releaseSend(); await Promise.all([first,second]);stop();store.clearAccount(42)
})


it.each([['acquire', false], ['snapshot', false], ['acquire', true], ['snapshot', true]] as const)('protects drafts while awaiting %s, account change=%s', async (phase, accountChanged) => {
 const {arkmeAuthStore} = await import('../src/client/auth-store.js')
 const {arkmeComposerDraftStore: store} = await import('../src/client/composer-draft-store.js')
 const {withConversationSend} = await import('../src/client/conversation-window-sync.js')
 vi.useFakeTimers()
 arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:42})
 const key = 'arkme-composer:42:source:private_chat:send-race'
 let current: any, inSend = false, release!: () => void, entered!: () => void
 const waiting = new Promise<void>(resolve => { entered = resolve })
 const hold = new Promise<void>(resolve => { release = resolve })
 const bridge: any = {version:1,onEvent:()=>()=>{},
  snapshot:async()=>{
   const snapshot = current ? [current] : []
   if (phase === 'snapshot' && inSend) { inSend = false; entered(); await hold }
   return snapshot
  },
  publish:async(event:any)=>{if(event.kind==='draft')current=event;return true},
  acquire:async()=>{inSend=true;if(phase==='acquire'){entered();await hold}return true},
  consumed:vi.fn(async()=>{}),release:vi.fn(async()=>{}),
 }
 vi.stubGlobal('arkmeConversation',bridge)
 const stop = await connectConversationDrafts(bridge,store,42,'test:42')
 try {
  store.setText(key,'A')
  let sent = ''
  const work = withConversationSend(key,async consumed=>{
   sent = store.take(key).text
   store.setText(key,'next draft')
   await consumed()
  })
  await waiting;store.setText(key,'AB')
  if(accountChanged)arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:43})
  release();await work
  expect(sent).toBe(accountChanged ? '' : 'AB')
  expect(store.get(key).text).toBe(accountChanged ? 'AB' : 'next draft')
  expect(bridge.consumed).toHaveBeenCalledTimes(accountChanged ? 0 : 1)
  expect(bridge.release).toHaveBeenCalledOnce()
 } finally {release();stop();store.clearAccount(42);vi.useRealTimers()}
})

it('flushes the last coalesced edit and waits for its durable acknowledgement before closing', async () => {
 const {flushConversationDrafts}=await import('../src/client/conversation-window-sync.js')
 const store=new ArkmeComposerDraftStore(), key='arkme-composer:7:source:private_chat:close'
 let acknowledge!:()=>void
 const publish=vi.fn(()=>new Promise<boolean>(resolve=>{acknowledge=()=>resolve(true)}))
 const stop=await connectConversationDrafts({snapshot:async()=>[],onEvent:()=>()=>{},publish} as any,store,7,'prod:7')
 try {
  store.setText(key,'最后一笔编辑')
  let closed=false; const closing=flushConversationDrafts().then(()=>{closed=true})
  await vi.waitFor(()=>expect(publish).toHaveBeenCalledTimes(1)); expect(closed).toBe(false)
  acknowledge(); await closing; expect(closed).toBe(true)
 } finally {stop()}
})
it('fails the close barrier on a failed save and retries only on an explicit flush', async () => {
 const {flushConversationDrafts}=await import('../src/client/conversation-window-sync.js')
 const store=new ArkmeComposerDraftStore(), key='arkme-composer:7:source:private_chat:failed-close'
 const publish=vi.fn(async()=>false)
 const stop=await connectConversationDrafts({snapshot:async()=>[],onEvent:()=>()=>{},publish} as any,store,7,'prod:7')
 try {
  store.setText(key,'不能丢')
  await expect(flushConversationDrafts()).rejects.toThrow('尚未保存')
  expect(store.get(key).text).toBe('不能丢'); expect(publish).toHaveBeenCalledTimes(1)
  publish.mockResolvedValue(true); await flushConversationDrafts(); expect(publish).toHaveBeenCalledTimes(2)
 } finally {stop()}
})
it.each(['edit','clear'])('keeps a local %s that happens while the cold-start snapshot is loading', async mode => {
 const store=new ArkmeComposerDraftStore(), key='arkme-composer:7:source:private_chat:boot'
 store.setText(key,'previous browser state')
 let resolve!:(value:any)=>void
 const publish=vi.fn(async()=>true)
 const connecting=connectConversationDrafts({snapshot:()=>new Promise(done=>{resolve=done}),onEvent:()=>()=>{},publish} as any,store,7,'prod:7')
 if(mode==='edit')store.setText(key,'new local text');else store.clear(key)
 resolve([{kind:'draft',key,value:{text:'old disk text',attachments:[],mentions:[],emojis:[]}}])
 const stop=await connecting
 try {expect(store.get(key).text).toBe(mode==='edit'?'new local text':'');expect(publish).toHaveBeenCalledWith(expect.objectContaining({key,value:mode==='edit'?expect.objectContaining({text:'new local text'}):null}),'prod:7')}finally{stop()}
})
it('restores Arko drafts through the same native snapshot without republishing them', async()=>{
 const store=new ArkmeComposerDraftStore(),key='arkme-composer:7:arko',publish=vi.fn(async()=>true)
 const stop=await connectConversationDrafts({snapshot:async()=>[{kind:'draft',key,value:{text:'Arko草稿',attachments:[],mentions:[],emojis:[]}}],onEvent:()=>()=>{},publish} as any,store,7,'prod:7')
 try{expect(store.get(key).text).toBe('Arko草稿');expect(publish).not.toHaveBeenCalled()}finally{stop()}
})

it('ignores an out-of-order broker revision after receiving a newer draft', async()=>{
 const store=new ArkmeComposerDraftStore(),key='arkme-composer:7:arko'
 let receive!:(event:any)=>void
 const stop=await connectConversationDrafts({snapshot:async()=>[],publish:async()=>true,onEvent:(fn:any)=>{receive=fn;return()=>{}}} as any,store,7,'prod:7')
 try {
  const event=(revision:number,text:string)=>({kind:'draft',key,revision,value:{text,attachments:[],mentions:[],emojis:[]}})
  receive(event(3,'new'));receive(event(2,'old'));expect(store.get(key).text).toBe('new')
 } finally {stop()}
})
it('imports legacy browser drafts once, stops duplicate writes, and keeps account eviction off disk', async()=>{
 const key='arkme-composer:7:arko', storage={getItem:()=>null,setItem:vi.fn()}
 const store=new ArkmeComposerDraftStore(storage), publish=vi.fn(async()=>true)
 store.setText(key,'legacy memory')
 const stop=await connectConversationDrafts({draftPersistence:1,snapshot:async()=>[],onEvent:()=>()=>{},publish} as any,store,7,'prod:7')
 try {
  const before=storage.setItem.mock.calls.length
  store.setText(key,'native only')
  const {flushConversationDrafts}=await import('../src/client/conversation-window-sync.js');await flushConversationDrafts()
  expect(storage.setItem).toHaveBeenCalledTimes(before)
  const writes=publish.mock.calls.length;store.clearAccount(7);await flushConversationDrafts()
  expect(publish).toHaveBeenCalledTimes(writes)
 } finally {stop()}
})
it('accepts a newer remote edit while the previously published local edit is awaiting disk confirmation', async()=>{
 const store=new ArkmeComposerDraftStore(),key='arkme-composer:7:arko'
 let receive!:(event:any)=>void,ack!:()=>void
 const stop=await connectConversationDrafts({snapshot:async()=>[],onEvent:(fn:any)=>{receive=fn;return()=>{}},publish:()=>new Promise<boolean>(done=>{ack=()=>done(true)})} as any,store,7,'prod:7')
 try {
  store.setText(key,'local');await vi.waitFor(()=>expect(ack).toBeTypeOf('function'))
  receive({kind:'draft',key,revision:2,value:{text:'newer remote',attachments:[],mentions:[],emojis:[]}})
  expect(store.get(key).text).toBe('newer remote');ack()
  const {flushConversationDrafts}=await import('../src/client/conversation-window-sync.js');await flushConversationDrafts()
  expect(store.get(key).text).toBe('newer remote')
 }finally{stop()}
})
it('does not apply or migrate a delayed snapshot after its account connection is cancelled',async()=>{
 const store=new ArkmeComposerDraftStore(),controller=new AbortController(),key='arkme-composer:7:arko',publish=vi.fn(async()=>true)
 let loaded!:(events:any[])=>void
 const connecting=connectConversationDrafts({snapshot:()=>new Promise(done=>{loaded=done}),onEvent:()=>()=>{},publish} as any,store,7,'prod:7',undefined,controller.signal)
 controller.abort();store.setText(key,'new account content')
 loaded([{kind:'draft',key,value:{text:'old account content',attachments:[],mentions:[],emojis:[]}}])
 const stop=await connecting
 expect(store.get(key).text).toBe('new account content');expect(publish).not.toHaveBeenCalled();stop()
})

it('strips personal extensionTarget from native draft bridge publish, never exposes legacy native disk plaintext on cold start, never clobbers a sibling window edit, and preserves local personal extensionTarget across withConversationSend', async () => {
 const { arkmeAuthStore } = await import('../src/client/auth-store.js')
 const { arkmeSelfPrivacyAuthority } = await import('../src/client/self-privacy-authority.js')
 const { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } = await import('../src/client/composer-draft-store.js')
 const { withConversationSend, flushConversationDrafts } = await import('../src/client/conversation-window-sync.js')
 arkmeSelfPrivacyAuthority.reset()
 arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 7 })
 const selfKey = arkmeSourceComposerDraftKey(7, { kind: 'send_to_self', sourceRef: 'self-ref', sourceKey: 'send_to_self:all' })!
 const legacyParent = {
  itemUid: 'locked-rec-1', messageActionRef: 'opaque-self-action', senderName: '我', isMe: true,
  sendAtMillis: 1000, title: '', textContent: '原生磁盘锁前私密父正文', status: 1,
 }
 const persisted = new Map<string, any>([
  [selfKey, {
   kind: 'draft',
   key: selfKey,
   revision: 1,
   value: {
    text: '旧磁盘正文',
    attachments: [],
    mentions: [],
    emojis: [],
    extensionTarget: { item: legacyParent, privacyEpoch: '0:0:0' },
    fileSendIdentity: {
     recordUid: '00000000-0000-4000-8000-000000000011',
     relationUid: '00000000-0000-4000-8000-000000000012',
     fingerprint: JSON.stringify(['source-message-extension', selfKey, 'locked-rec-1', { text: '锁前引用密文' }, null]),
    },
   },
  }],
 ])
 const publishedEvents: any[] = []
 const listeners = new Set<(event: any) => void>()
 let snapshotResolve!: (events: any[]) => void
 const snapshotPromise = new Promise<any[]>(resolve => { snapshotResolve = resolve })
 const bridge: any = {
  version: 1,
  draftPersistence: 1,
  snapshot: async () => await snapshotPromise,
  onEvent: (fn: (event: any) => void) => { listeners.add(fn); return () => listeners.delete(fn) },
  publish: async (event: any) => {
   publishedEvents.push(structuredClone(event))
   if (event.kind === 'draft') {
    if (event.value === null) persisted.delete(event.key)
    else persisted.set(event.key, { ...event, revision: (persisted.get(event.key)?.revision ?? 0) + 1 })
   }
   return true
  },
  acquire: async () => true,
  consumed: async () => {},
  release: async () => {},
 }
 const coldStore = new ArkmeComposerDraftStore()
 const connecting = connectConversationDrafts(bridge, coldStore, 7, 'prod:7')
 const legacySnapshot = [...persisted.values()]
 // Sibling Window B saves a newer clean edit on the broker BEFORE Window A finishes booting!
 persisted.set(selfKey, {
  kind: 'draft',
  key: selfKey,
  revision: 2,
  value: { text: '窗口B较新正文', attachments: [], mentions: [], emojis: [] },
 })
 snapshotResolve(legacySnapshot)
 const stop = await connecting
 try {
  // 1) Cold start MUST NEVER expose legacy native disk extensionTarget (even when authority has no epoch yet),
  //    AND MUST NOT issue a blind unguarded overwrite that clobbers sibling Window B's newer edit on the broker!
  expect(coldStore.get(selfKey).extensionTarget).toBeUndefined()
  expect(coldStore.get(selfKey).fileSendIdentity).toBeUndefined()
  await flushConversationDrafts()
  expect(publishedEvents).toHaveLength(0)
  expect(persisted.get(selfKey)?.value?.text).toBe('窗口B较新正文')

  // 2) Setting a new local personal extensionTarget + editing text MUST NEVER publish extensionTarget to native bridge!
  publishedEvents.length = 0
  coldStore.setExtensionTarget(selfKey, { ...legacyParent, itemUid: 'new-self-rec', textContent: '新私密快记正文' })
  coldStore.setText(selfKey, '继续编辑正文')
  await flushConversationDrafts()
  expect(coldStore.get(selfKey).extensionTarget?.item.textContent).toBe('新私密快记正文')
  expect(JSON.stringify(publishedEvents)).not.toContain('新私密快记正文')
  expect(JSON.stringify(persisted.get(selfKey))).not.toContain('新私密快记正文')
  expect(persisted.get(selfKey)?.value?.text).toBe('继续编辑正文')

  // 3) withConversationSend hydrates broker snapshot (without extensionTarget) -> MUST preserve valid local extensionTarget!
  bridge.snapshot = async () => [...persisted.values()]
  arkmeComposerDraftStore.clearAccount(7)
  arkmeComposerDraftStore.setExtensionTarget(selfKey, { ...legacyParent, itemUid: 'send-rec', textContent: '单窗待发延展正文' })
  arkmeComposerDraftStore.setText(selfKey, '继续编辑正文')
  vi.stubGlobal('arkmeConversation', bridge)
  let observedExtensionInsideSend: string | undefined
  await withConversationSend(selfKey, async consumed => {
   observedExtensionInsideSend = arkmeComposerDraftStore.get(selfKey).extensionTarget?.item.textContent
   await consumed()
  })
  expect(observedExtensionInsideSend).toBe('单窗待发延展正文')
 } finally {
  stop()
  arkmeComposerDraftStore.clearAccount(7)
  arkmeSelfPrivacyAuthority.reset()
 }
})
