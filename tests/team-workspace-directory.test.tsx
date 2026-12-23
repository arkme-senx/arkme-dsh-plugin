// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {TeamWorkspaceDirectory} from '../src/client/TeamWorkspaceDirectory.js'
import {clearLastNavigationCache,reconcileNavigationProviderInstance} from '../src/client/navigation-cache.js'
import {markTeamWorkspaceCacheDirty,resetTeamWorkspaceCache,TEAM_WORKSPACE_CACHE_PREFIX} from '../src/client/team-workspace-cache.js'
import {teamDirectoryPreferences} from '../src/client/team-directory-preferences.js'
import {arkmeUi} from '../src/client/ui-controller.js'
import type {TeamChannel,TeamConversation} from '../src/team-app-contract.js'
import type {TeamWorkspacePage} from '../src/team-group-contract.js'
const {call,prefs,legacy}=vi.hoisted(()=>({call:vi.fn(),prefs:{} as Record<string,{pinned:boolean;dismissed:boolean}>,legacy:{items:[] as unknown[]}}))
vi.mock('../src/client/api.js',()=>({callArkme:call}))
vi.mock('../src/client/team-conversation-directory.js',()=>({readTeamDirectory:()=>legacy,subscribeTeamDirectory:()=>()=>{}}))
vi.mock('../src/client/team-directory-preferences.js',async original=>({...await original<typeof import('../src/client/team-directory-preferences.js')>(),useTeamDirectoryPreferences:()=>prefs}))
vi.mock('../src/client/TeamMessagingPanel.js',()=>({TeamConversationRow:({conversation,onClick}:{conversation:TeamConversation;onClick():void})=><button role="treeitem" data-last-seq={conversation.lastSeq} onClick={onClick}>{conversation.visitor?.nickname}</button>}))
const channel={teamRef:'selected-team',jotmoId:'support',name:'Support'} as TeamChannel
const customer=(key:string,at:number)=>({entryKey:key,key,ref:`ref-${key}`,side:'team',channel,visitor:{nickname:key},lastSeq:1,updatedAt:at,unread:0} as TeamConversation)
let host:HTMLDivElement,root:Root
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);resetTeamWorkspaceCache({clearPersisted:true});localStorage.clear();call.mockReset();for(const key of Object.keys(prefs))delete prefs[key];legacy.items=[];host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(async()=>{await act(async()=>root.unmount());host.remove();resetTeamWorkspaceCache({clearPersisted:true});localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
const group={kind:'group_chat' as const,sourceRef:'encrypted-source',sourceKey:'team-scope',accessKind:'team_delegation' as const,displayName:'客户群',activeAtMillis:300,unreadCount:0}
const page:TeamWorkspacePage={items:[{kind:'group',key:'group',activityAt:300,source:group,entryKey:'group-pref',entryRef:'group-pref-ref'},{kind:'customer',key:'customer-a',activityAt:200,conversation:customer('hidden',200)},{kind:'customer',key:'customer-b',activityAt:100,conversation:customer('ordinary',100)}],hasMore:false,complete:true,resetRequired:false,unavailableSources:[]}
async function mount(){teamDirectoryPreferences.setWorkspaceAvailable('test:90',true);await act(async()=>root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} onBack={()=>{}}/>))}

it('keeps private customer dismissal and pins outside the current page in the same mixed team directory',async()=>{
  prefs.hidden={pinned:false,dismissed:true};prefs.deep={pinned:true,dismissed:false};legacy.items=[customer('deep',1)]
  call.mockImplementation(async operation=>operation==='team.app.workspace'?page:{schemaVersion:2,items:[],hasMore:false})
  const select=vi.spyOn(arkmeUi,'selectSource').mockImplementation(()=>{})
  await mount()
  const rows=[...host.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')]
  expect(rows.map(row=>row.textContent)).toEqual(['deep',expect.stringContaining('客户群'),'ordinary'])
  expect(host.textContent).not.toContain('hidden')
  await act(async()=>rows[1]!.click())
  expect(select).toHaveBeenCalledWith(group)
  expect(call.mock.calls.filter(([operation])=>operation==='team.app.workspace')).toHaveLength(1)
  expect(call.mock.calls.some(([operation,params])=>operation==='team.app.entries.list'&&params.scope==='workspace')).toBe(true)
})

it('retains explicit source gaps and retries from a fresh server merge instead of advancing a partial cursor',async()=>{
  call.mockResolvedValueOnce({...page,complete:false,hasMore:true,nextCursor:'partial-position',unavailableSources:['groups']})
  await mount()
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('当前列表尚不完整')
  expect([...host.querySelectorAll('button')].some(button=>button.textContent==='加载更多')).toBe(false)
  call.mockResolvedValue(page)
  await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='重试')!.click())
  expect(call.mock.calls.filter(([operation])=>operation==='team.app.workspace').at(-1)![1]).toEqual({expectedAccountKey:'test:90',teamRef:'selected-team'})
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it('removes previously displayed group rows when current admission becomes stale',async()=>{
 let stale=false
 call.mockImplementation(async operation=>{
  if(operation==='team.app.workspace'){
   if(stale)throw {message:'团队群资格已变化',body:{code:'team-team_group_membership_stale'}}
   return page
  }
  return {schemaVersion:2,items:[],hasMore:false}
 })
 await mount()
 expect(host.textContent).toContain('客户群')
 stale=true
 await act(async()=>window.dispatchEvent(new Event('focus')))
 expect(host.textContent).not.toContain('客户群')
 expect(host.querySelector('[role="alert"]')).not.toBeNull()
})

import {invalidateTeamMessages,invalidateTeamWorkspace} from '../src/client/team-messaging-events.js'
for(const hint of ['message','workspace'])it(`retains a ${hint} refresh received during an older pending page`,async()=>{
 let release!:(v:TeamWorkspacePage)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 const fresh:TeamWorkspacePage={...page,items:[{kind:'customer',key:'new-contact',activityAt:400,conversation:customer('new-contact',400)}]}
 call.mockImplementation(async operation=>operation==='team.app.workspace'?(++reads===1?pending:fresh):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 expect(reads).toBe(1)
 await act(async()=>{if(hint==='message')invalidateTeamMessages('test:90',false,{kind:'team.message.published'});else invalidateTeamWorkspace('test:90')})
 await act(async()=>{release({...page,items:[]});await Promise.resolve()})
 expect(reads,'the completed old page must be followed by the invalidated head read').toBe(2)
 expect(host.textContent).toContain('new-contact')
})

it('keeps a first-publish head refresh while an older contact page is pending',async()=>{
 const before={...customer('用户5',100),lastSeq:0,memberInitiated:true}
 const oldPage={...page,items:[{kind:'customer' as const,key:before.key,activityAt:100,conversation:before}]}
 const after={...before,lastSeq:1,updatedAt:200,preview:{text:'已发布的首条消息',status:'available',hasMedia:false}}
 let release!:(p:TeamWorkspacePage)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?oldPage:reads===2?pending:{...oldPage,items:[{kind:'customer',key:after.key,activityAt:200,conversation:after}]}):{schemaVersion:2,items:[],hasMore:false})
 await mount();expect(host.querySelector('[data-last-seq]')?.getAttribute('data-last-seq')).toBe('0')
 await act(async()=>window.dispatchEvent(new Event('focus')))
 await act(async()=>invalidateTeamMessages('test:90',false,{kind:'team.message.published',conversationKeys:[before.key]}))
 await act(async()=>release(oldPage))
 expect(reads,'published data must supersede the page requested before publication').toBe(3)
 expect(host.querySelector('[data-last-seq]')?.getAttribute('data-last-seq')).toBe('1')
})


it('coalesces head hints during paging and drains them even when the page fails',async()=>{
 let reject!:(e:Error)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>((_,fail)=>{reject=fail})
 const fresh={...page,items:[{kind:'customer' as const,key:'fresh',activityAt:400,conversation:customer('fresh',400)}]}
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?{...page,hasMore:true,nextCursor:'older'}:reads===2?pending:fresh):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='加载更多')!.click())
 await act(async()=>{for(let i=0;i<5;i++)invalidateTeamWorkspace('test:90');window.dispatchEvent(new Event('focus'))})
 expect(reads).toBe(2)
 await act(async()=>reject(new Error('old page unavailable')))
 expect(reads).toBe(3)
 expect(call.mock.calls.filter(([op])=>op==='team.app.workspace').map(([,params])=>params.cursor)).toEqual([undefined,'older',undefined])
 expect(host.textContent).toContain('fresh')
 expect(host.querySelector('[role="alert"]')).toBeNull()
})

it('starts the new account read immediately and never publishes or drains the disposed account',async()=>{
 let release!:(p:TeamWorkspacePage)=>void
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async(op,params)=>op==='team.app.workspace'?(params.expectedAccountKey==='test:90'?pending:{...page,items:[]}):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 await act(async()=>invalidateTeamWorkspace('test:90'))
 const oldSignal=call.mock.calls.find(([op])=>op==='team.app.workspace')![2] as AbortSignal
 await act(async()=>root.render(<TeamWorkspaceDirectory key="test:91:support" accountKey="test:91" teamRef={channel.teamRef} channel={channel} onBack={()=>{}}/>))
 expect(oldSignal.aborted).toBe(true)
 await act(async()=>release(page))
 expect(call.mock.calls.filter(([op])=>op==='team.app.workspace').map(([,params])=>params.expectedAccountKey)).toEqual(['test:90','test:91'])
 expect(host.textContent).not.toContain('客户群')
})

it('cancels an invalidated read on unmount without starting its queued refresh',async()=>{
 let release!:(p:TeamWorkspacePage)=>void,reads=0
 call.mockImplementation(async op=>op==='team.app.workspace'?(reads++,new Promise<TeamWorkspacePage>(resolve=>{release=resolve})):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 await act(async()=>invalidateTeamWorkspace('test:90'))
 await act(async()=>root.render(null))
 await act(async()=>release(page))
 expect(reads).toBe(1)
 expect(host.textContent).toBe('')
})


it('retains the same team rows when only its encrypted reference rotates',async()=>{
 let release!:(p:TeamWorkspacePage)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?page:pending):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 await act(async()=>root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef="rotated-team-ref" channel={{...channel,teamRef:'rotated-team-ref'}} onBack={()=>{}}/>))
 expect(reads).toBe(2)
 expect(host.textContent).toContain('客户群')
 await act(async()=>release({...page,items:[]}))
 expect(host.textContent).not.toContain('客户群')
})

it('shows top loading status above cached customers, top alert for unavailable groups, and owner tag',async()=>{
 legacy.items=[customer('cached-customer',100)]
 let release!:(p:TeamWorkspacePage)=>void
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async op=>op==='team.app.workspace'?pending:{schemaVersion:2,items:[],hasMore:false})
 await mount()
 const status=host.querySelector('[role="status"]')
 const tree=host.querySelector('[role="tree"]')
 expect(status?.textContent).toContain('正在同步团队群聊')
 expect(tree).not.toBeNull()
 expect(Boolean(status&&tree&&(status.compareDocumentPosition(tree)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)

 await act(async()=>release({...page,complete:false,unavailableSources:['groups'],items:[{kind:'customer',key:'customer-b',activityAt:100,conversation:customer('ordinary',100)}]}))
 const alert=host.querySelector('[role="alert"]')
 expect(alert?.textContent).toContain('团队群聊暂不可用，当前列表尚不完整')
 expect(Boolean(alert&&tree&&(alert.compareDocumentPosition(tree)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)

 const ownerPage:TeamWorkspacePage={...page,items:[{kind:'group',key:'owner-group',activityAt:500,source:{...group,sourceKey:'team-owner-scope',displayName:'即我群聊1号群'},entryKey:'owner-pref',entryRef:'owner-pref-ref',isOwner:true},{kind:'group',key:'member-group',activityAt:300,source:group,entryKey:'group-pref',entryRef:'group-pref-ref'}]}
 call.mockImplementation(async op=>op==='team.app.workspace'?ownerPage:{schemaVersion:2,items:[],hasMore:false})
 await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='重试')!.click())
 const rows=[...host.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')]
 expect(rows[0]?.textContent).toContain('即我群聊1号群')
 expect(rows[0]?.textContent).toContain('群主')
 expect(rows[1]?.textContent).toContain('客户群')
 expect(rows[1]?.textContent).toContain('群聊')
})

it('serves L1 cached team groups immediately on unmount/remount without re-sync banner or redundant fetch within fresh TTL',async()=>{
 legacy.items=[customer('cached-customer',100)]
 call.mockImplementation(async op=>op==='team.app.workspace'?page:{schemaVersion:2,items:[],hasMore:false})
 await mount()
 expect(host.textContent).toContain('客户群')
 expect(call.mock.calls.filter(([op])=>op==='team.app.workspace')).toHaveLength(1)

 // Leave team directory back to main list (unmount) and immediately re-enter.
 await act(async()=>root.render(null))
 await mount()
 expect(host.textContent).toContain('客户群')
 expect(host.querySelector('[role="status"]')).toBeNull()
 expect(call.mock.calls.filter(([op])=>op==='team.app.workspace')).toHaveLength(1)
})

it('renders cached groups immediately on remount after invalidation and revalidates silently in background',async()=>{
 legacy.items=[customer('cached-customer',100)]
 const updatedGroup={...group,displayName:'即我群聊1号群'}
 const updatedPage:TeamWorkspacePage={...page,items:[{kind:'group',key:'group',activityAt:600,source:updatedGroup,entryKey:'group-pref',entryRef:'group-pref-ref',isOwner:true}]}
 let release!:(p:TeamWorkspacePage)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?page:pending):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 expect(host.textContent).toContain('客户群')

 // Unmount, mark dirty (as SSE team.group.timeline.changed does while outside folder), then remount.
 await act(async()=>root.render(null))
 markTeamWorkspaceCacheDirty('test:90')
 await mount()
 // Frame 0 renders cached group immediately with zero "正在同步团队群聊…" banner.
 expect(host.textContent).toContain('客户群')
 expect(host.querySelector('[role="status"]')).toBeNull()
 expect(reads).toBe(2)

 await act(async()=>release(updatedPage))
 expect(host.textContent).toContain('即我群聊1号群')
})

it('hydrates sanitized L2 localStorage snapshot after memory clear (no sync banner, no stale cursor, stripped locked preview) and clears on logout/provider rotation',async()=>{
 const lockedGroup={...group,sourceKey:'locked-group',displayName:'隐私群',privacyLocked:true,latestPreview:'机密消息'}
 const pagedFirst:TeamWorkspacePage={...page,hasMore:true,nextCursor:'stale-cursor-1',items:[{kind:'group',key:'group',activityAt:500,source:lockedGroup,entryKey:'group-pref',entryRef:'group-pref-ref'}]}
 let release!:(p:TeamWorkspacePage)=>void,reads=0
 const pending=new Promise<TeamWorkspacePage>(resolve=>{release=resolve})
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?pagedFirst:pending):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).not.toContain('机密消息')
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).not.toContain('stale-cursor-1')

 // Simulate desktop restart: unmount and wipe L1 memory only (keep localStorage).
 await act(async()=>root.render(null))
 resetTeamWorkspaceCache({clearPersisted:false})
 await mount()
 expect(host.textContent).toContain('隐私群')
 expect(host.textContent).not.toContain('机密消息')
 expect(host.querySelector('[role="status"]')).toBeNull()
 expect([...host.querySelectorAll('button')].some(b=>b.textContent==='加载更多')).toBe(false)
 expect(reads).toBe(2)

 await act(async()=>release({...page,hasMore:false}))
 // Provider instance change and logout both purge L2 cache.
 reconcileNavigationProviderInstance('provider-instance-2')
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).toBeNull()
 call.mockImplementation(async op=>op==='team.app.workspace'?page:{schemaVersion:2,items:[],hasMore:false})
 await act(async()=>root.render(null))
 await mount()
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).not.toBeNull()
 clearLastNavigationCache()
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).toBeNull()
})

it('preserves cached group rows when a background refresh encounters a transient groups gap while showing alert',async()=>{
 let reads=0
 call.mockImplementation(async op=>op==='team.app.workspace'?(++reads===1?page:{...page,complete:false,unavailableSources:['groups'],items:[{kind:'customer',key:'customer-b',activityAt:100,conversation:customer('ordinary',100)}]}):{schemaVersion:2,items:[],hasMore:false})
 await mount()
 expect(host.textContent).toContain('客户群')
 await act(async()=>window.dispatchEvent(new Event('focus')))
 expect(host.textContent).toContain('客户群')
 expect(host.querySelector('[role="alert"]')?.textContent).toContain('团队群聊暂不可用，当前列表尚不完整')
})

it('fences stale in-flight workspace writes across markTeamWorkspaceCacheDirty and invalidates sibling teams',async()=>{
 const { prewarmTeamWorkspacePages, readTeamWorkspaceCache, isTeamWorkspaceCacheFresh, writeTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 writeTeamWorkspaceCache('test:90', 'alpha', 'team-ref-a', { rows: page.items, page })
 writeTeamWorkspaceCache('test:90', 'beta', 'team-ref-b', { rows: [], page: { ...page, items: [] } })
 expect(isTeamWorkspaceCacheFresh(readTeamWorkspaceCache('test:90', 'alpha', 'team-ref-a'), 'team-ref-a')).toBe(true)
 expect(isTeamWorkspaceCacheFresh(readTeamWorkspaceCache('test:90', 'beta', 'team-ref-b'), 'team-ref-b')).toBe(true)

 // Start an in-flight prewarm for team gamma, then invalidate mid-flight via SSE group event for alpha's group.
 let resolvePrewarm!: (p: TeamWorkspacePage) => void
 const prewarmPromise = prewarmTeamWorkspacePages(
  'test:90',
  [{ channel: { ...channel, jotmoId: 'gamma', teamRef: 'team-ref-g', name: 'Gamma' }, groupCount: 1, unreadCount: 0, activityAt: 999 }],
  new AbortController().signal,
  () => new Promise<TeamWorkspacePage>(resolve => { resolvePrewarm = resolve }),
 )
 markTeamWorkspaceCacheDirty('test:90', group.sourceKey)
 resolvePrewarm(page)
 await prewarmPromise

 // Both alpha and sibling beta are marked dirty, and the stale pre-invalidation prewarm was fenced out.
 expect(isTeamWorkspaceCacheFresh(readTeamWorkspaceCache('test:90', 'alpha', 'team-ref-a'), 'team-ref-a')).toBe(false)
 expect(isTeamWorkspaceCacheFresh(readTeamWorkspaceCache('test:90', 'beta', 'team-ref-b'), 'team-ref-b')).toBe(false)
 expect(readTeamWorkspaceCache('test:90', 'gamma', 'team-ref-g')).toBeUndefined()
})

it('fences in-flight prewarm writes across eviction, protects paginated foreground rows from prewarm overwrite, avoids aborting on async channel load, and purges corrupt L2 on eviction',async()=>{
 const { evictTeamWorkspaceCacheEntry, prewarmTeamWorkspacePages, readTeamWorkspaceCache, writeTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 // 1) Eviction generation fence blocks an already in-flight prewarm from writing revoked data back to L1/L2.
 let releaseRevoked!: (p: TeamWorkspacePage) => void
 const revokedPrewarm = prewarmTeamWorkspacePages(
  'test:90',
  [{ channel: { ...channel, jotmoId: 'revoked', teamRef: 'team-ref-revoked', name: 'Revoked' }, groupCount: 1, unreadCount: 0, activityAt: 500 }],
  new AbortController().signal,
  () => new Promise<TeamWorkspacePage>(resolve => { releaseRevoked = resolve }),
 )
 evictTeamWorkspaceCacheEntry('test:90', 'revoked', 'team-ref-revoked')
 releaseRevoked(page)
 await revokedPrewarm
 expect(readTeamWorkspaceCache('test:90', 'revoked', 'team-ref-revoked')).toBeUndefined()
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).toBeNull()

 // 2) Corrupted L2 payload is purged cleanly on eviction instead of lingering.
 localStorage.setItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`, '{corrupt-json')
 evictTeamWorkspaceCacheEntry('test:90', 'alpha', 'team-ref-a')
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}test:90`)).toBeNull()

 // 3) Paginated foreground directory is never overwritten by a first-page prewarm write.
 const page1: TeamWorkspacePage = { ...page, hasMore: true, nextCursor: 'c-2' }
 const page2: TeamWorkspacePage = { ...page, hasMore: false, items: [{ kind: 'customer', key: 'customer-p2', activityAt: 50, conversation: customer('page2-customer', 50) }] }
 call.mockImplementation(async (op, payload) => {
  if (op !== 'team.app.workspace') return { schemaVersion: 2, items: [], hasMore: false }
  return (payload as { cursor?: string })?.cursor === 'c-2' ? page2 : page1
 })
 await mount()
 const loadMoreBtn = [...host.querySelectorAll('button')].find(b => b.textContent === '加载更多') as HTMLButtonElement
 await act(async () => { loadMoreBtn.click() })
 expect(host.textContent).toContain('page2-customer')
 // Even a late direct prewarm write cannot overwrite foreground multi-page rows.
 writeTeamWorkspaceCache('test:90', channel.jotmoId, 'team-ref-1', { rows: page1.items, page: page1, fetchedAt: Date.now() + 5_000, source: 'prewarm' })
 expect(host.textContent).toContain('page2-customer')

 // 4) Async channel resolution when initialChannel is omitted does NOT abort and duplicate team.app.workspace.
 await act(async () => root.render(null))
 resetTeamWorkspaceCache({ clearPersisted: true })
 let workspaceCalls = 0
 call.mockImplementation(async op => {
  if (op === 'team.app.channel') return channel
  if (op === 'team.app.workspace') { workspaceCalls += 1; return page }
  return { schemaVersion: 2, items: [], hasMore: false }
 })
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef="team-ref-async" onBack={() => {}} />))
 expect(workspaceCalls).toBe(1)
 expect(host.textContent).toContain('客户群')
})

it('does not yank scroll position on background refresh, redacts pinRows preview on incomplete/transient resolve-entries, preserves multi-page pagination on read events, and reflects prewarm optimistic reads without stale revert',async()=>{
 const { recordTeamGroupReadConfirmed, recordTeamGroupReadOptimistic } = await import('../src/client/team-group-read-sync.js')
 const { writeTeamWorkspaceCache, resetTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const unreadGroup = { ...group, canonicalChatSourceKey: 'arkme-chat-v1.group-1', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, unreadCount: 4, badgeUnreadCount: 4, readSequence: 6, latestSequence: 10 }
 const page2Group = { ...group, sourceKey: 'page2-scope', canonicalChatSourceKey: 'arkme-chat-v1.group-page2', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '第二页群', unreadCount: 2, badgeUnreadCount: 2, readSequence: 3, latestSequence: 5 }
 const page1: TeamWorkspacePage = {
  items: [
   { kind: 'group', key: 'group', activityAt: 300, source: unreadGroup, entryKey: 'group-pref', entryRef: 'group-pref-ref' },
   { kind: 'customer', key: 'customer-b', activityAt: 100, conversation: customer('ordinary', 100) },
  ],
  hasMore: true,
  nextCursor: 'cursor-page-2',
  complete: true,
  resetRequired: false,
  unavailableSources: [],
 }
 const page2: TeamWorkspacePage = {
  items: [
   { kind: 'group', key: 'group-page2', activityAt: 50, source: page2Group, entryKey: 'group-page2-pref', entryRef: 'group-page2-ref' },
  ],
  hasMore: false,
  complete: true,
  resetRequired: false,
  unavailableSources: [],
 }
 const pinnedGroup = { ...group, sourceKey: 'pinned-scope', canonicalChatSourceKey: 'arkme-chat-v1.pinned', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '置顶远端群', latestPreview: '撤回前的敏感旧正文', unreadCount: 0 }
 const pinnedEntry = { kind: 'group' as const, key: 'pinned-group', activityAt: 400, source: pinnedGroup, entryKey: 'pinned-pref', entryRef: 'pinned-pref-ref' }
 prefs['pinned-pref'] = { pinned: true, dismissed: false }
 vi.spyOn(teamDirectoryPreferences, 'workspacePinEntries').mockReturnValue([{ key: 'pinned-pref', target: { kind: 'group', ref: 'pinned-pref-ref' } }])

 let resolveEntriesMode: 'ok' | 'incomplete' | 'throw' | 'updated' = 'ok'
 let workspaceCalls = 0
 let resolveEntriesCalls = 0
 let releaseStaleRefresh: ((p: TeamWorkspacePage) => void) | undefined
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') {
   workspaceCalls += 1
   const cursor = (params as { cursor?: string })?.cursor
   if (cursor === 'cursor-page-2') return page2
   if (workspaceCalls === 2) return new Promise<TeamWorkspacePage>(resolve => { releaseStaleRefresh = resolve })
   return page1
  }
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string; entries?: Array<{ ref: string }> } })?.request?.operation === 'resolve-entries') {
   resolveEntriesCalls += 1
   const requestedRefs = ((params as { request?: { entries?: Array<{ ref: string }> } })?.request?.entries ?? []).map(e => e.ref)
   if (requestedRefs.includes('group-page2-ref')) {
    return {
     items: [{ kind: 'group', key: 'group-page2', activityAt: 50, source: { ...page2Group, unreadCount: 1, badgeUnreadCount: 1, readSequence: 4, latestSequence: 5 }, entryKey: 'group-page2-pref', entryRef: 'group-page2-ref' }],
     hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
    }
   }
   if (resolveEntriesMode === 'throw') throw new Error('transient network failure')
   if (resolveEntriesMode === 'incomplete') return { items: [], hasMore: false, complete: false, resetRequired: false, unavailableSources: ['groups'] }
   if (resolveEntriesMode === 'updated') return { items: [{ ...pinnedEntry, source: { ...pinnedGroup, latestPreview: '校验后的新正文' } }], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
   return { items: [pinnedEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 // Seed prewarm cache before mount to verify prewarm-initialized directory still reacts immediately to optimistic reads.
 writeTeamWorkspaceCache('test:90', channel.jotmoId, channel.teamRef, { rows: page1.items, page: page1, source: 'prewarm', fetchedAt: Date.now() })
 teamDirectoryPreferences.setWorkspaceAvailable('test:90', true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} selectedKey={unreadGroup.sourceKey} onBack={() => {}} />))
 expect(host.textContent).toContain('置顶远端群')
 expect(host.textContent).toContain('撤回前的敏感旧正文')
 expect(host.textContent).toContain('4')

 // Load page 2 via "加载更多" so multi-page pagination is active.
 const loadMoreBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('加载更多'))
 expect(loadMoreBtn).toBeTruthy()
 await act(async () => { loadMoreBtn!.click(); await Promise.resolve() })
 expect(host.textContent).toContain('第二页群')

 // 1) Unrelated team group timeline event must NOT trigger workspace reload.
 const callsBeforeUnrelated = workspaceCalls
 await act(async () => { invalidateTeamWorkspace('test:90', 'arkme-chat-v1.other-team-group', 'timeline') })
 expect(workspaceCalls).toBe(callsBeforeUnrelated)

 // 2) Read ACK for page-2 group MUST NOT reload page 1 or discard page 2, and MUST NOT re-run pin resolve-entries!
 const callsBeforeRead = workspaceCalls
 const resolveCallsBeforeRead = resolveEntriesCalls
 await act(async () => {
  recordTeamGroupReadOptimistic('test:90', 'arkme-chat-v1.group-page2', { readSequence: 5, scopeKey: `team:${channel.jotmoId}` })
 })
 const page2Row = host.querySelector<HTMLElement>(`[data-team-group-source-key="${page2Group.sourceKey}"]`)
 expect(page2Row?.textContent).not.toContain('2')
 await act(async () => {
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.group-page2', { readSequence: 5, unreadCount: 0, latestSequence: 5, scopeKey: `team:${channel.jotmoId}` })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.group-page2', 'read')
  await Promise.resolve()
 })
 expect(workspaceCalls).toBe(callsBeforeRead)
 expect(resolveEntriesCalls).toBe(resolveCallsBeforeRead)
 expect(host.textContent).toContain('第二页群')

 // 3) Cross-device partial read on page-2 group uses single-entry resolve-entries without discarding page 2 or reloading page 1.
 await act(async () => {
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.group-page2', { readSequence: 4, scopeKey: 'personal' })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.group-page2', 'read')
  await Promise.resolve()
 })
 expect(workspaceCalls).toBe(callsBeforeRead)
 expect(host.textContent).toContain('第二页群')

 // 4) Scroll position manually moved by user must NOT be yanked back when a background refresh completes,
 // AND optimistic read during an in-flight stale focus refresh must NOT flash unread=4 back when the stale response lands.
 const scrollArea = host.querySelector('[aria-label="团队会话列表"] [data-arkme-scroll-viewport], [role="tree"]')?.parentElement as HTMLElement | null
 if (scrollArea) {
  scrollArea.scrollTop = 240
  vi.spyOn(scrollArea, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200, x: 0, y: 100, toJSON: () => ({}) })
 }
 const selectedRow = host.querySelector<HTMLElement>(`[data-team-group-source-key="${unreadGroup.sourceKey}"]`)
 if (selectedRow) {
  vi.spyOn(selectedRow, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: 0, toJSON: () => ({}) })
 }

 // Trigger focus refresh #2 (stale unread=4 in flight) with incomplete resolve-entries so pinned preview gets redacted.
 resolveEntriesMode = 'incomplete'
 await act(async () => { window.dispatchEvent(new Event('focus')) })
 expect(workspaceCalls).toBe(2)

 // Optimistically clear group-1 while stale request #2 is STILL in flight (before ACK).
 await act(async () => {
  recordTeamGroupReadOptimistic('test:90', 'arkme-chat-v1.group-1', { readSequence: 10, scopeKey: `team:${channel.jotmoId}` })
 })
 expect(selectedRow?.textContent).not.toContain('4')

 // When stale request #2 lands with old unread=4, SSOT overlay keeps badge at 0 (no flash back!).
 await act(async () => { releaseStaleRefresh?.(page1); await Promise.resolve() })
 expect(selectedRow?.textContent).not.toContain('4')
 // Pinned row structure survived incomplete resolve-entries, but stale plaintext preview was redacted!
 expect(host.textContent).toContain('置顶远端群')
 expect(host.textContent).not.toContain('撤回前的敏感旧正文')
 // User scroll position was NOT yanked back by background refresh.
 if (scrollArea) expect(scrollArea.scrollTop).toBe(240)
})

it('preserves concurrent page-2 pagination across read invalidation (R2-001), re-validates sparse pins on same-membership authority refresh (R2-002), and passes non-optimistic base source on navigation (R2-003)', async () => {
 const { recordTeamGroupReadConfirmed, recordTeamGroupReadOptimistic, projectDelegatedSourceRead } = await import('../src/client/team-group-read-sync.js')
 const { markTeamWorkspaceCacheDirty, resetTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const group1 = { ...group, canonicalChatSourceKey: 'arkme-chat-v1.r2-p1', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '首屏群', unreadCount: 4, badgeUnreadCount: 4, readSequence: 6, latestSequence: 10 }
 const group2 = { ...group, sourceKey: 'p2-scope', canonicalChatSourceKey: 'arkme-chat-v1.r2-p2', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '分页二群', unreadCount: 1, badgeUnreadCount: 1, readSequence: 4, latestSequence: 5 }
 const pinnedBase = { ...group, sourceKey: 'pin-r2-scope', canonicalChatSourceKey: 'arkme-chat-v1.r2-pin', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '置顶群', latestPreview: '旧置顶预览', unreadCount: 0 }
 const pinnedEntry = { kind: 'group' as const, key: 'r2-pin', activityAt: 500, source: pinnedBase, entryKey: 'r2-pin-pref', entryRef: 'r2-pin-ref' }
 const page1: TeamWorkspacePage = {
  items: [{ kind: 'group', key: 'r2-g1', activityAt: 300, source: group1, entryKey: 'r2-g1-pref', entryRef: 'r2-g1-ref' }],
  hasMore: true, nextCursor: 'r2-cursor-2', complete: true, resetRequired: false, unavailableSources: [],
 }
 const page2: TeamWorkspacePage = {
  items: [{ kind: 'group', key: 'r2-g2', activityAt: 100, source: group2, entryKey: 'r2-g2-pref', entryRef: 'r2-g2-ref' }],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }
 prefs['r2-pin-pref'] = { pinned: true, dismissed: false }
 vi.spyOn(teamDirectoryPreferences, 'workspacePinEntries').mockReturnValue([{ key: 'r2-pin-pref', target: { kind: 'group', ref: 'r2-pin-ref' } }])

 let releasePage2: ((p: TeamWorkspacePage) => void) | undefined
 let releaseSingleRevalidate: ((p: TeamWorkspacePage) => void) | undefined
 let pinResolveCount = 0
 let pinPreview = '旧置顶预览'
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') {
   const cursor = (params as { cursor?: string })?.cursor
   if (cursor === 'r2-cursor-2') return new Promise<TeamWorkspacePage>(resolve => { releasePage2 = resolve })
   return page1
  }
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string; entries?: Array<{ ref: string }> } })?.request?.operation === 'resolve-entries') {
   const refs = ((params as { request?: { entries?: Array<{ ref: string }> } })?.request?.entries ?? []).map(e => e.ref)
   if (refs.includes('r2-g1-ref')) {
    return new Promise<TeamWorkspacePage>(resolve => { releaseSingleRevalidate = resolve })
   }
   pinResolveCount += 1
   return { items: [{ ...pinnedEntry, source: { ...pinnedBase, latestPreview: pinPreview } }], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 teamDirectoryPreferences.setWorkspaceAvailable('test:90', true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} onBack={() => {}} />))
 expect(host.textContent).toContain('旧置顶预览')
 expect(pinResolveCount).toBe(1)

 // R2-003: While an optimistic read is in flight, clicking the row MUST pass authoritative (non-optimistic) base source
 // to arkmeUi.selectSource so rollback restores unread=4 cleanly in the active conversation.
 const selectSpy = vi.spyOn(arkmeUi, 'selectSource')
 let rollbackOpt!: () => void
 await act(async () => {
  rollbackOpt = recordTeamGroupReadOptimistic('test:90', 'arkme-chat-v1.r2-p1', { readSequence: 10, scopeKey: `team:${channel.jotmoId}` })
 })
 const g1Row = host.querySelector<HTMLButtonElement>(`[data-team-group-source-key="${group1.sourceKey}"]`)!
 expect(g1Row.textContent).not.toContain('4')
 await act(async () => { g1Row.click() })
 const selectedArg = selectSpy.mock.calls.at(-1)?.[0] as typeof group1
 expect(selectedArg.unreadCount).toBe(4)
 // Active sidebar projects optimistic 0 while in-flight, and restores 4 upon rollback!
 expect(projectDelegatedSourceRead('test:90', selectedArg, { includeOptimistic: true }).unreadCount).toBe(0)
 await act(async () => { rollbackOpt() })
 expect(projectDelegatedSourceRead('test:90', selectedArg, { includeOptimistic: true }).unreadCount).toBe(4)

 // R2-001: Start loading page 2, trigger read-only cache dirty + single-group revalidation concurrently,
 // let page 2 finish first, then single-group revalidation finish -> page 2 MUST NOT be dropped!
 const loadMoreBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('加载更多'))!
 await act(async () => { loadMoreBtn.click() })
 await act(async () => {
  markTeamWorkspaceCacheDirty('test:90', 'arkme-chat-v1.r2-p1', { readOnly: true })
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.r2-p1', { readSequence: 7, scopeKey: 'personal' })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.r2-p1', 'read')
 })
 await act(async () => { releasePage2?.(page2); await Promise.resolve() })
 expect(host.textContent).toContain('分页二群')
 await act(async () => {
  releaseSingleRevalidate?.({
   items: [{ kind: 'group', key: 'r2-g1', activityAt: 300, source: { ...group1, readSequence: 7, unreadCount: 3, badgeUnreadCount: 3 }, entryKey: 'r2-g1-pref', entryRef: 'r2-g1-ref' }],
   hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
  })
  await Promise.resolve()
 })
 expect(host.textContent).toContain('分页二群')

 // R2-002: Authoritative focus refresh returning the SAME page-1 membership signature MUST still re-run sparse pin resolve-entries!
 pinPreview = '撤回后的权威新预览'
 await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve() })
 expect(pinResolveCount).toBeGreaterThanOrEqual(2)
 expect(host.textContent).toContain('撤回后的权威新预览')
 expect(host.textContent).not.toContain('旧置顶预览')
})

it('serializes concurrent batch pin vs single-group authority outcomes (R3-002) and removes revoked ordinary + pinned rows from UI and cache (R3-003)', async () => {
 const { recordTeamGroupReadConfirmed } = await import('../src/client/team-group-read-sync.js')
 const { readTeamWorkspaceCache, resetTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const ordinaryGroup = { ...group, canonicalChatSourceKey: 'arkme-chat-v1.r3-ord', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '普通待撤权群', latestPreview: '普通旧正文', unreadCount: 3, readSequence: 5, latestSequence: 8 }
 const pinnedGroup = { ...group, sourceKey: 'pin-r3-scope', canonicalChatSourceKey: 'arkme-chat-v1.r3-pin', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '置顶待撤权群', latestPreview: '置顶旧正文', unreadCount: 2, readSequence: 4, latestSequence: 6 }
 const pinnedEntry = { kind: 'group' as const, key: 'r3-pin', activityAt: 400, source: pinnedGroup, entryKey: 'r3-pin-pref', entryRef: 'r3-pin-ref' }
 const page1: TeamWorkspacePage = {
  items: [{ kind: 'group', key: 'r3-ord', activityAt: 300, source: ordinaryGroup, entryKey: 'r3-ord-pref', entryRef: 'r3-ord-ref' }],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }
 prefs['r3-pin-pref'] = { pinned: true, dismissed: false }
 vi.spyOn(teamDirectoryPreferences, 'workspacePinEntries').mockReturnValue([{ key: 'r3-pin-pref', target: { kind: 'group', ref: 'r3-pin-ref' } }])

 let batchCallNum = 0
 let releaseStaleBatch: ((p: TeamWorkspacePage) => void) | undefined
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') return page1
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string; entries?: Array<{ ref: string }> } })?.request?.operation === 'resolve-entries') {
   const refs = ((params as { request?: { entries?: Array<{ ref: string }> } })?.request?.entries ?? []).map(e => e.ref)
   if (refs.includes('r3-ord-ref')) {
    throw Object.assign(new Error('group forbidden'), { body: { code: 'team_group_forbidden' } })
   }
   if (refs.includes('r3-pin-ref')) {
    batchCallNum += 1
    // Call #1: initial batch pin resolve succeeds.
    if (batchCallNum === 1) return { items: [pinnedEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
    // Call #2: focus-triggered batch pin resolve is delayed (in flight).
    if (batchCallNum === 2) return new Promise<TeamWorkspacePage>(resolve => { releaseStaleBatch = resolve })
    // Call #3: newer single-group revalidation for pinned group reports group revocation (empty items).
    return { items: [], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
   }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 teamDirectoryPreferences.setWorkspaceAvailable('test:90', true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} onBack={() => {}} />))
 expect(host.textContent).toContain('普通待撤权群')
 expect(host.textContent).toContain('置顶待撤权群')

 // R3-003: Single-group revalidation throws team_group_forbidden on ordinary row -> MUST remove ordinary row from UI AND L1 cache!
 await act(async () => {
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.r3-ord', { readSequence: 6, scopeKey: 'personal' })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.r3-ord', 'read')
  await Promise.resolve()
 })
 expect(host.textContent).not.toContain('普通待撤权群')
 expect(readTeamWorkspaceCache('test:90', channel.jotmoId, channel.teamRef)?.rows).toHaveLength(0)

 // R3-002: Start batch pin refresh (#2, delayed) AND verify it is actively in-flight before newer single-group revocation (#3) lands,
 // then let stale batch #2 finally resolve with old pinnedEntry -> MUST NOT resurrect revoked pinned group!
 await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve() })
 expect(releaseStaleBatch).toBeDefined()
 await act(async () => {
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.r3-pin', { readSequence: 5, scopeKey: 'personal' })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.r3-pin', 'read')
  await Promise.resolve()
 })
 expect(host.textContent).not.toContain('置顶待撤权群')
 await act(async () => {
  releaseStaleBatch?.({ items: [pinnedEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] })
  await Promise.resolve()
 })
 expect(host.textContent).not.toContain('置顶待撤权群')
 expect(readTeamWorkspaceCache('test:90', channel.jotmoId, channel.teamRef)?.pinRows).toEqual([])
})

it('fences late ordinary load() against newer single-group revocation and clears ordinary+pinned+cache on team-wide revocation (R4-001)', async () => {
 const { recordTeamGroupReadConfirmed } = await import('../src/client/team-group-read-sync.js')
 const { readTeamWorkspaceCache, resetTeamWorkspaceCache } = await import('../src/client/team-workspace-cache.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const liveGroup = { ...group, canonicalChatSourceKey: 'arkme-chat-v1.r4-live', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '保留群', unreadCount: 1, readSequence: 1, latestSequence: 2 }
 const revokedGroup = { ...group, sourceKey: 'r4-revoked-scope', canonicalChatSourceKey: 'arkme-chat-v1.r4-revoked', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '并发撤权群', latestPreview: '敏感旧正文', unreadCount: 3, readSequence: 5, latestSequence: 8 }
 const fullPage: TeamWorkspacePage = {
  items: [
   { kind: 'group', key: 'r4-live', activityAt: 300, source: liveGroup, entryKey: 'r4-live-pref', entryRef: 'r4-live-ref' },
   { kind: 'group', key: 'r4-revoked', activityAt: 200, source: revokedGroup, entryKey: 'r4-revoked-pref', entryRef: 'r4-revoked-ref' },
  ],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }

 let workspaceCallNum = 0
 let releaseStaleLoad: ((p: TeamWorkspacePage) => void) | undefined
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') {
   workspaceCallNum += 1
   if (workspaceCallNum === 1) return fullPage
   // Call #2 (focus refresh) is delayed while a newer single-group revocation commits!
   return new Promise<TeamWorkspacePage>(resolve => { releaseStaleLoad = resolve })
  }
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string; entries?: Array<{ ref: string }> } })?.request?.operation === 'resolve-entries') {
   const refs = ((params as { request?: { entries?: Array<{ ref: string }> } })?.request?.entries ?? []).map(e => e.ref)
   if (refs.includes('r4-revoked-ref')) {
    return { items: [], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
   }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 teamDirectoryPreferences.setWorkspaceAvailable('test:90', true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} onBack={() => {}} />))
 expect(host.textContent).toContain('并发撤权群')

 // Start background load #2 (stale fullPage in flight).
 await act(async () => { window.dispatchEvent(new Event('focus')) })
 expect(releaseStaleLoad).toBeDefined()

 // Newer single-group revalidation commits revocation BEFORE load #2 resolves.
 await act(async () => {
  recordTeamGroupReadConfirmed('test:90', 'arkme-chat-v1.r4-revoked', { readSequence: 6, scopeKey: 'personal' })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.r4-revoked', 'read')
  await Promise.resolve()
 })
 expect(host.textContent).not.toContain('并发撤权群')

 // Late load #2 resolves with the old fullPage containing revokedGroup -> unified authority gate MUST filter it out!
 await act(async () => { releaseStaleLoad?.(fullPage); await Promise.resolve() })
 expect(host.textContent).toContain('保留群')
 expect(host.textContent).not.toContain('并发撤权群')
 expect(host.textContent).not.toContain('敏感旧正文')
 expect(readTeamWorkspaceCache('test:90', channel.jotmoId, channel.teamRef)?.rows.map(r => r.key)).toEqual(['r4-live'])
})

it('records missing requested targets from complete batch pin resolve-entries as revoked so older loads/prewarms cannot resurrect them while keeping unrequested groups (R5-001)', async () => {
 const {
  beginTeamWorkspaceAuthorityRead,
  commitTeamWorkspacePageAuthority,
  commitTeamWorkspacePinsAuthority,
  readTeamWorkspaceCache,
  resetTeamWorkspaceCache,
 } = await import('../src/client/team-workspace-cache.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const unrequestedGroup: TeamWorkspaceEntry = {
  kind: 'group', key: 'r5-keep', activityAt: 300, entryKey: 'r5-keep-pref', entryRef: 'r5-keep-ref',
  source: { ...group, canonicalChatSourceKey: 'arkme-chat-v1.r5-keep', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '未请求保留群', unreadCount: 1, readSequence: 1, latestSequence: 2 },
 }
 const revokedPinGroup: TeamWorkspaceEntry = {
  kind: 'group', key: 'r5-revoked-pin', activityAt: 200, entryKey: 'r5-pin-pref', entryRef: 'r5-pin-ref',
  source: { ...group, sourceKey: 'r5-pin-scope', canonicalChatSourceKey: 'arkme-chat-v1.r5-revoked-pin', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '置顶已撤权群', latestPreview: '敏感正文', unreadCount: 2, readSequence: 1, latestSequence: 3 },
 }
 const stalePage: TeamWorkspacePage = {
  items: [unrequestedGroup, revokedPinGroup],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }

 // 1) Older page load AND prewarm start first (t1, t2).
 const olderPageToken = beginTeamWorkspaceAuthorityRead('test:90')
 const olderPrewarmToken = beginTeamWorkspaceAuthorityRead('test:90')

 // 2) Newer complete batch pin resolve-entries (t3) explicitly requested r5-revoked-pin and server omitted it -> revoked!
 const newerBatchToken = beginTeamWorkspaceAuthorityRead('test:90')
 const pinCommit = commitTeamWorkspacePinsAuthority({
  accountKey: 'test:90',
  jotmoId: channel.jotmoId,
  teamRef: channel.teamRef,
  token: newerBatchToken,
  currentPinRows: [revokedPinGroup],
  currentRows: [unrequestedGroup, revokedPinGroup],
  requestedGroupEntryKeys: ['r5-pin-pref'],
  outcome: { kind: 'resolved', entries: [] },
 })
 expect(pinCommit.accepted).toBe(true)
 expect(pinCommit.pinRows).toEqual([])
 expect(pinCommit.rows?.map(r => r.key)).toEqual(['r5-keep'])

 // 3) Older page load (t1) resolves with both groups -> revoked pin group is filtered out, unrequested group stays!
 const pageCommit = commitTeamWorkspacePageAuthority({
  accountKey: 'test:90',
  jotmoId: channel.jotmoId,
  teamRef: channel.teamRef,
  token: olderPageToken,
  page: stalePage,
  source: 'foreground',
 })
 expect(pageCommit.rows.map(r => r.key)).toEqual(['r5-keep'])
 expect(readTeamWorkspaceCache('test:90', channel.jotmoId, channel.teamRef)?.rows.map(r => r.key)).toEqual(['r5-keep'])

 // 4) Older prewarm (t2) also cannot resurrect the revoked group!
 const prewarmCommit = commitTeamWorkspacePageAuthority({
  accountKey: 'test:90',
  jotmoId: channel.jotmoId,
  teamRef: channel.teamRef,
  token: olderPrewarmToken,
  page: stalePage,
  source: 'prewarm',
 })
 expect(prewarmCommit.rows.map(r => r.key)).toEqual(['r5-keep'])
})

it('matches revoked batch pin targets by deterministic entryKey across rotated random-IV entryRefs through real TeamDirectoryPreferenceStore hydration (R6-001)', async () => {
 const {
  beginTeamWorkspaceAuthorityRead,
  commitTeamWorkspacePageAuthority,
  readTeamWorkspaceCache,
  resetTeamWorkspaceCache,
 } = await import('../src/client/team-workspace-cache.js')
 const { teamFolderEntryKey } = await import('../src/client/team-directory-preferences.js')
 resetTeamWorkspaceCache({ clearPersisted: true })

 const account = 'test:r6-rotated-ref'
 const revokedEntryKey = 'sha256-stable-group-entry-key'
 const keepEntryKey = 'sha256-stable-keep-entry-key'
 const unrequestedGroup: TeamWorkspaceEntry = {
  kind: 'group', key: 'r6-keep', activityAt: 300, entryKey: keepEntryKey, entryRef: 'sealed-keep-iv-1',
  source: { ...group, sourceKey: 'r6-keep-scope', canonicalChatSourceKey: 'arkme-chat-v1.r6-keep', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '未请求保留群', unreadCount: 1, readSequence: 1, latestSequence: 2 },
 }
 // Workspace rows carry a DIFFERENT random-IV sealed entryRef (`sealed-workspace-iv-2`) than preferences (`sealed-pref-iv-1`),
 // sharing the same deterministic `entryKey`.
 const revokedGroupWorkspaceRow: TeamWorkspaceEntry = {
  kind: 'group', key: 'r6-revoked-pin', activityAt: 200, entryKey: revokedEntryKey, entryRef: 'sealed-workspace-iv-2',
  source: { ...group, sourceKey: 'r6-pin-scope', canonicalChatSourceKey: 'arkme-chat-v1.r6-revoked', teamWorkspace: { ref: channel.teamRef, jotmoId: channel.jotmoId }, displayName: '置顶已撤权群', latestPreview: '敏感旧正文', unreadCount: 2, readSequence: 1, latestSequence: 3 },
 }
 const pageWithoutPin: TeamWorkspacePage = {
  items: [unrequestedGroup],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }
 const stalePageWithRevokedPin: TeamWorkspacePage = {
  items: [unrequestedGroup, revokedGroupWorkspaceRow],
  hasMore: false, complete: true, resetRequired: false, unavailableSources: [],
 }

 prefs[revokedEntryKey] = { pinned: true, dismissed: false }
 let workspaceCall = 0
 let releaseHydrateList: (() => void) | undefined
 let releaseStaleLoad: ((p: TeamWorkspacePage) => void) | undefined
 const resolvedRequestedRefs: string[] = []
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') {
   workspaceCall += 1
   if (workspaceCall === 1) return pageWithoutPin
   return new Promise<TeamWorkspacePage>(resolve => { releaseStaleLoad = resolve })
  }
  if (op === 'team.app.entries.cached') {
   return { schemaVersion: 2, items: [], hasMore: false }
  }
  if (op === 'team.app.entries.list') {
   await new Promise<void>(resolve => { releaseHydrateList = resolve })
   return {
    schemaVersion: 2,
    items: [{
     folderKey: teamFolderEntryKey(channel),
     key: revokedEntryKey,
     target: { kind: 'group', ref: 'sealed-pref-iv-1' },
     accessible: true,
     pinned: true,
     dismissed: false,
     version: 1,
     activitySeq: 1,
    }],
    hasMore: false,
   }
  }
  if (op === 'team.app.entries.query') {
   return { schemaVersion: 2, items: [], hasMore: false }
  }
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string } })?.request?.operation === 'resolve-entries') {
   const entries = (params as { request?: { entries?: Array<{ ref: string }> } })?.request?.entries ?? []
   resolvedRequestedRefs.push(...entries.map(e => e.ref))
   // Complete response omits revoked group!
   return { items: [], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 teamDirectoryPreferences.setWorkspaceAvailable(account, true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey={account} teamRef={channel.teamRef} channel={channel} onBack={() => {}} />))
 expect(workspaceCall).toBe(1)
 expect(releaseHydrateList).toBeTypeOf('function')

 // Seed L2 localStorage with a prior snapshot containing the revoked group (with rotated workspace ref).
 localStorage.setItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${account}`, JSON.stringify({
  version: 1,
  accountKey: account,
  teams: {
   [`jotmo:${channel.jotmoId}`]: {
    rows: [unrequestedGroup, revokedGroupWorkspaceRow],
    complete: true,
    unavailableSources: [],
    teamRef: channel.teamRef,
    savedAt: Date.now(),
   },
  },
 }))

 // Start an older in-flight foreground load #2 AND an older prewarm token BEFORE resolve-entries runs.
 await act(async () => { window.dispatchEvent(new Event('focus')) })
 expect(workspaceCall).toBe(2)
 expect(releaseStaleLoad).toBeTypeOf('function')
 const olderPrewarmToken = beginTeamWorkspaceAuthorityRead(account)

 // Now finish preference hydration -> real workspacePinEntries reads sealed-pref-iv-1 + stable revokedEntryKey ->
 // complete resolve-entries omits revoked group -> marks revoked by entryKey and purges L2!
 await act(async () => {
  releaseHydrateList?.()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
 })
 expect(resolvedRequestedRefs).toEqual(['sealed-pref-iv-1'])
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${account}`)).not.toContain('置顶已撤权群')
 expect(localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${account}`)).not.toContain('敏感旧正文')

 // Release the older in-flight foreground load #2 carrying revokedGroup with rotated entryRef `sealed-workspace-iv-2`.
 await act(async () => {
  releaseStaleLoad?.(stalePageWithRevokedPin)
  await Promise.resolve()
 })

 // Older prewarm also finishes with revokedGroup (`sealed-workspace-iv-2`).
 const prewarmRes = commitTeamWorkspacePageAuthority({
  accountKey: account,
  jotmoId: channel.jotmoId,
  teamRef: channel.teamRef,
  token: olderPrewarmToken,
  page: stalePageWithRevokedPin,
  source: 'prewarm',
 })
 expect(prewarmRes.rows.map(r => r.key)).toEqual(['r6-keep'])

 // UI, L1 cache, and L2 localStorage MUST all exclude the revoked group while retaining the unrequested group!
 expect(host.textContent).toContain('未请求保留群')
 expect(host.textContent).not.toContain('置顶已撤权群')
 expect(host.textContent).not.toContain('敏感旧正文')
 expect(readTeamWorkspaceCache(account, channel.jotmoId, channel.teamRef)?.rows.map(r => r.key)).toEqual(['r6-keep'])
 const persistedRaw = localStorage.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${account}`) ?? ''
 expect(persistedRaw).toContain('未请求保留群')
 expect(persistedRaw).not.toContain('置顶已撤权群')
 expect(persistedRaw).not.toContain('敏感旧正文')
})
