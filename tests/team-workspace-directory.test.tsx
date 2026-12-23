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

it('does not yank scroll position on background refresh, preserves pinRows on transient resolve-entries error, filters unrelated team events, and applies in-place read patch without stale revert',async()=>{
 const { patchTeamWorkspaceGroupRead } = await import('../src/client/team-workspace-cache.js')
 const unreadGroup = { ...group, canonicalChatSourceKey: 'arkme-chat-v1.group-1', unreadCount: 4, badgeUnreadCount: 4, readSequence: 6, latestSequence: 10 }
 const unreadPage: TeamWorkspacePage = {
  items: [
   { kind: 'group', key: 'group', activityAt: 300, source: unreadGroup, entryKey: 'group-pref', entryRef: 'group-pref-ref' },
   { kind: 'customer', key: 'customer-b', activityAt: 100, conversation: customer('ordinary', 100) },
  ],
  hasMore: false,
  complete: true,
  resetRequired: false,
  unavailableSources: [],
 }
 const pinnedGroup = { ...group, sourceKey: 'pinned-scope', canonicalChatSourceKey: 'arkme-chat-v1.pinned', displayName: '置顶远端群', unreadCount: 0 }
 const pinnedEntry = { kind: 'group' as const, key: 'pinned-group', activityAt: 50, source: pinnedGroup, entryKey: 'pinned-pref', entryRef: 'pinned-pref-ref' }
 prefs['pinned-pref'] = { pinned: true, dismissed: false }
 vi.spyOn(teamDirectoryPreferences, 'workspacePins').mockReturnValue([{ kind: 'group', ref: 'pinned-pref-ref' } as never])

 let resolveEntriesShouldFail = false
 let workspaceCalls = 0
 let releaseStaleRefresh: ((p: TeamWorkspacePage) => void) | undefined
 call.mockImplementation(async (op, params) => {
  if (op === 'team.app.workspace') {
   workspaceCalls += 1
   if (workspaceCalls === 2) return new Promise<TeamWorkspacePage>(resolve => { releaseStaleRefresh = resolve })
   if (workspaceCalls >= 3) return { ...unreadPage, items: [{ ...unreadPage.items[0]!, source: { ...unreadGroup, unreadCount: 0, badgeUnreadCount: 0, readSequence: 10 } } as never, unreadPage.items[1]!] }
   return unreadPage
  }
  if (op === 'team.app.workspace.request' && (params as { request?: { operation?: string } })?.request?.operation === 'resolve-entries') {
   if (resolveEntriesShouldFail) throw new Error('transient network failure')
   return { items: [pinnedEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
  }
  return { schemaVersion: 2, items: [], hasMore: false }
 })

 teamDirectoryPreferences.setWorkspaceAvailable('test:90', true)
 await act(async () => root.render(<TeamWorkspaceDirectory accountKey="test:90" teamRef={channel.teamRef} channel={channel} selectedKey={unreadGroup.sourceKey} onBack={() => {}} />))
 expect(host.textContent).toContain('置顶远端群')
 expect(host.textContent).toContain('4')

 // 1) Unrelated team group timeline event must NOT trigger workspace reload.
 const callsBeforeUnrelated = workspaceCalls
 await act(async () => { invalidateTeamWorkspace('test:90', 'arkme-chat-v1.other-team-group', 'timeline') })
 expect(workspaceCalls).toBe(callsBeforeUnrelated)

 // 2) Scroll position manually moved by user must NOT be yanked back when a background refresh completes.
 const scrollArea = host.querySelector('[aria-label="团队会话列表"] [data-arkme-scroll-viewport], [role="tree"]')?.parentElement as HTMLElement | null
 if (scrollArea) {
  scrollArea.scrollTop = 240
  vi.spyOn(scrollArea, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200, x: 0, y: 100, toJSON: () => ({}) })
 }
 const selectedRow = host.querySelector<HTMLElement>(`[data-team-group-source-key="${unreadGroup.sourceKey}"]`)
 if (selectedRow) {
  vi.spyOn(selectedRow, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: 0, toJSON: () => ({}) })
 }

 // 3) Start background refresh #2 (stale unread=4 in flight), then patch read in-place AND emit read invalidation,
 // and simulate transient resolve-entries failure.
 resolveEntriesShouldFail = true
 await act(async () => { window.dispatchEvent(new Event('focus')) })
 expect(workspaceCalls).toBe(2)

 await act(async () => {
  patchTeamWorkspaceGroupRead('test:90', 'arkme-chat-v1.group-1', { readSequence: 10, unreadCount: 0, latestSequence: 10 })
  invalidateTeamWorkspace('test:90', 'arkme-chat-v1.group-1', 'read')
 })
 // Green badge clears immediately (0ms) even while stale request #2 is still in flight.
 expect(selectedRow?.textContent).not.toContain('4')

 // When stale request #2 resolves with old unread=4, it must NOT flash 4 back before fresh request #3 completes.
 await act(async () => { releaseStaleRefresh?.(unreadPage); await Promise.resolve() })
 expect(workspaceCalls).toBe(3)
 expect(selectedRow?.textContent).not.toContain('4')
 // Pinned row survived transient resolve-entries failure.
 expect(host.textContent).toContain('置顶远端群')
 // User scroll position was NOT yanked back by background refresh.
 if (scrollArea) expect(scrollArea.scrollTop).toBe(240)
})
