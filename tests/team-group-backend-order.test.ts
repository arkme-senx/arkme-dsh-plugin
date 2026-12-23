import {expect,it,vi} from 'vitest'
import {UnifiedChatTimelineService} from '../src/services/unified-chat-timeline-service.js'
import {CHAT_TIMELINE_SOURCES} from '../src/unified-chat-timeline.js'
import {TimelineTokenCodec} from '../src/services/timeline-token.js'
import {ArkmePluginError} from '../src/services/service.js'

const missing=()=>new ArkmePluginError('arkme-http-404','Not Found',false,502,{upstreamStatus:404})
const response=(version:2|3|4)=>({protocol_version:version,chat_session_uid:'group',timeline_items:[],sources:CHAT_TIMELINE_SOURCES.filter(s=>(version>=4||s!=='dingtalk_import')&&(version>=3||s!=='team_membership')).map(source=>({source,status:'ready',item_count:0})),complete:true,window_token:`v${version}-window`,older_cursor:`v${version}-older`,has_more:false,older_has_more:false,newer_has_more:false})
function fixture(delegated=false){
 const post=vi.fn(async(path:string)=>{if(path.endsWith('/access'))return {state:'ready',access_kind:'team_delegation',representation:{group_membership_uid:'epoch',group_membership_revision:1}};if(path.endsWith('/v4')||path.endsWith('/v3'))throw missing();return response(2)})
 const session={userId:7,refreshToken:'fake'}
 const source={kind:'group_chat',ownerRef:'group',...(delegated?{groupDelegation:{accessRef:'frame',groupMembershipUid:'epoch',groupMembershipRevision:1}}:{})}
 const service=new UnifiedChatTimelineService({requireSession:async()=>session,config:{environment:'test'},stateStore:{uniqueCode:async()=> 'key'},authenticatedChatPost:post} as never,{openSourceRef:async()=>source,sourceItem:async()=>({kind:'group_chat',sourceKey:delegated?'team':'personal'}),chatDirectorySourceKey:async()=> 'canonical'} as never,{projectChatTimelineItems:async()=>[]} as never,{} as never)
 return {post,service}
}
it('reads an existing personal group on a v2-only backend and keeps its cursor and refresh on v2',async()=>{
 const f=fixture()
 try{
  const initial=await f.service.read('source')
  await f.service.read('source',{mode:'older',cursor:initial.unified!.olderCursor!})
  await f.service.read('source',{mode:'refresh',windowTokens:initial.unified!.windowTokens})
  expect(f.post.mock.calls.map(([path])=>path)).toEqual(['/api/v1/chat/timeline/unified/v4','/api/v1/chat/timeline/unified/v3','/api/v1/chat/timeline/unified/v2','/api/v1/chat/timeline/unified/v2','/api/v1/chat/timeline/unified/v2'])
 }finally{f.service.dispose()}
})
it('never reads a delegated group through the personal v2 protocol when v3 is missing',async()=>{
 const f=fixture(true)
 try{await expect(f.service.read('source')).rejects.toThrow();expect(f.post.mock.calls.some(([path])=>path.endsWith('/v2'))).toBe(false)}finally{f.service.dispose()}
})
it.each([403,500,503])('does not reinterpret HTTP %s as an unsupported timeline protocol',async status=>{
 const f=fixture();f.post.mockImplementation(async()=>{throw new ArkmePluginError('upstream','failed',true,502,{upstreamStatus:status})})
 try{await expect(f.service.read('source')).rejects.toThrow();expect(f.post).toHaveBeenCalledTimes(1)}finally{f.service.dispose()}
})
it('keeps a confirmed v4 cursor on v4, rejecting its disappearance instead of widening its scope',async()=>{
 const f=fixture();f.post.mockResolvedValue(response(4))
 try{
  const page=await f.service.read('source');f.post.mockRejectedValue(missing())
  await expect(f.service.read('source',{mode:'older',cursor:page.unified!.olderCursor!})).rejects.toThrow()
  expect(f.post.mock.calls.every(([path])=>path.endsWith('/v4'))).toBe(true)
 }finally{f.service.dispose()}
})

it('continues a published personal v2 cursor without probing or reinterpreting it',async()=>{
 const f=fixture(),codec=new TimelineTokenCodec('key',JSON.stringify(['test',7,'group']))
 try{await f.service.read('source',{mode:'older',cursor:codec.seal('old-opaque-cursor','older')});expect(f.post.mock.calls.map(([path])=>path)).toEqual(['/api/v1/chat/timeline/unified/v2'])}finally{f.service.dispose()}
})
it('rejects mixed protocol windows before sending an upstream read',async()=>{
 const f=fixture(),codec=new TimelineTokenCodec('key',JSON.stringify(['test',7,'group']))
 try{await expect(f.service.read('source',{mode:'refresh',windowTokens:[codec.seal(JSON.stringify(['wire',2,'a']),'window'),codec.seal(JSON.stringify(['wire',3,'b']),'window')]})).rejects.toMatchObject({code:'chat-timeline-window-invalid'});expect(f.post).not.toHaveBeenCalled()}finally{f.service.dispose()}
})
it('does not negotiate away a malformed successful response',async()=>{
 const f=fixture();f.post.mockResolvedValue({...response(3),sources:[]})
 try{await expect(f.service.read('source')).rejects.toMatchObject({code:'chat-timeline-contract-invalid'});expect(f.post).toHaveBeenCalledTimes(1)}finally{f.service.dispose()}
})
it('falls back cleanly from v4 to v3 when /v4 is 404 and pins subsequent reads to v3',async()=>{
 const f=fixture()
 f.post.mockImplementation(async(path:string)=>{if(path.endsWith('/v4'))throw missing();return response(3)})
 try{
  const initial=await f.service.read('source')
  await f.service.read('source',{mode:'older',cursor:initial.unified!.olderCursor!})
  await f.service.read('source',{mode:'refresh',windowTokens:initial.unified!.windowTokens})
  expect(f.post.mock.calls.map(([path])=>path)).toEqual(['/api/v1/chat/timeline/unified/v4','/api/v1/chat/timeline/unified/v3','/api/v1/chat/timeline/unified/v3','/api/v1/chat/timeline/unified/v3'])
 }finally{f.service.dispose()}
})
it('projects dingtalk_import rows (text, attachment fallback, metadata, and unavailable without source gap)',async()=>{
 const f=fixture()
 f.post.mockResolvedValue({
  ...response(4),
  timeline_items:[
   {event_id:'dingtalk_import:b1:r1',kind:'dingtalk_imported_record',source:'dingtalk_import',occurred_at:3000,order_tie:'b1:r1',content_status:'available',payload:{binding_id:'b1',mid:'m1',sent_at:3000,typ:'text',sender:'付小龙',sender_side:'peer',text:'历史讨论',attachment_count:0,dingtalk_chat_name:'付小龙'}},
   {event_id:'dingtalk_import:b1:r2',kind:'dingtalk_imported_record',source:'dingtalk_import',occurred_at:2000,order_tie:'b1:r2',content_status:'available',payload:{binding_id:'b1',mid:'',sent_at:2000,typ:'image',sender:'',sender_side:'bogus',text:'',attachment_count:-3}},
   {event_id:'dingtalk_import:b1:r3',kind:'dingtalk_imported_record',source:'dingtalk_import',occurred_at:1000,order_tie:'b1:r3',content_status:'unavailable',payload:{binding_id:'b1',mid:'m3',sent_at:1000,text:'SHOULD_NOT_APPEAR'}},
  ],
 })
 try{
  const page=await f.service.read('source')
  expect(page.unified!.complete).toBe(true)
  expect(page.unified!.sources.find(s=>s.source==='dingtalk_import')?.status).toBe('ready')
  const events=page.unified!.events
  expect(events).toHaveLength(3)
  expect(events[0]).toMatchObject({kind:'external',title:'来自钉钉历史',text:'历史内容暂不可用'})
  expect(events[1]).toMatchObject({kind:'external',title:'来自钉钉历史',text:'[image]'})
  expect('dingtalk' in events[1]!).toBe(false)
  expect(events[2]).toMatchObject({kind:'external',title:'来自钉钉历史 · 付小龙',text:'历史讨论',dingtalk:{bindingId:'b1',mid:'m1',senderName:'付小龙',senderSide:'peer',attachmentCount:0,dingtalkChatName:'付小龙'}})
 }finally{f.service.dispose()}
})
