import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExploreService } from '../src/services/explore-service.js'
import type { ServiceRuntime } from '../src/services/service.js'
import type { ExploreModule } from '../src/explore-contract.js'
import { mergeExploreEvidence } from '../src/explore-evidence.js'
import { profileProgress } from '../src/services/explore-projection.js'

const disposers:Array<()=>void>=[]
afterEach(()=>disposers.splice(0).forEach(fn=>fn()))
function fixture(){
  let user=11,epochCallback=()=>{}
  const writes:Array<{path:string;body:Record<string,unknown>}>=[],calls:Array<{path:string;body:Record<string,unknown>}>=[]
  const state={relationRecords:undefined as Array<Record<string,unknown>>|undefined,modelRoute:'private-model-a',ignoreModelWrite:false,removeModelB:false,analysisEnabled:true,capabilityFailure:false,version:'v1',factValue:'喜欢散步',factDeleted:false,failWrite:false,available:true,progress:'paused',afterRead:()=>{},entities:Array.from({length:65},(_,i)=>({entity_id:`private-person-${i}`,name:`人物 ${i}`,linked_user_id:i===0?27:0,type:i<60?1:2,mention_count:2,last_mention_at:1000,ai_summary:'有依据的摘要'}))}
  const fact=()=>({fact_key:'private-fact',predicate_label:'偏好',value:state.factValue,state:'active',support_count:1,evidence:[{record_uid:'private-record',event_at:1000,speaker_role:'self'}]})
  const home=()=>({activated:true,state:'processing',snapshot:{snapshot_id:state.version,sections:[{section_id:'identity',title:'我是谁',total_count:state.factDeleted?0:1}]},processing:{phase:state.progress,rebuild_run_id:'private-run',can_resume:state.progress==='paused',can_pause:state.progress==='running',planning_complete:true,processed_units:5,total_units:10},sources:[{source:'personal_record',display_name:'个人记录',enabled:true},{source:'native_chat',display_name:'聊天',enabled:false},{source:'wechat_import',display_name:'微信导入',enabled:true}]})
  const anniversary=()=>({id:'private-anniversary',title:'生日',status:'pending',calendar_type:'solar',date_label:'10月28日',why:'明确提到日期',evidences:[{message_id:'private-message',content:'10月28日',source_type:6,owner_ref:{provider:'audio',container_id:'private-audio'},is_anchor:true}]})
  const send=async(path:string,body:Record<string,unknown>={})=>{
    calls.push({path,body});state.afterRead()
    if(path.endsWith('/capabilities/query')) {
      if(state.capabilityFailure)throw new Error('设置暂不可用')
      return ['personal_profile','goal_insight','event_insight'].map(key=>({key,title:key,enabled:state.analysisEnabled,version:1,enabled_at:1}))
    }
    if(path.includes('/override')||path.endsWith('/follow')||path.endsWith('/delete')||path.endsWith('/activate')||path.endsWith('/resume')||path.endsWith('/pause')||path.endsWith('/set')||path.endsWith('/reclassify')){
      if(state.failWrite)throw new Error('服务暂不可用')
      writes.push({path,body})
      if(path.endsWith('/activate')&&body.route_key&&!state.ignoreModelWrite)state.modelRoute=String(body.route_key)
      if(path.endsWith('/override')){if(body.action==='delete')state.factDeleted=true;else state.factValue=String(body.value)}
      return {}
    }
    if(path.endsWith('/refresh')) {writes.push({path,body});return {accepted:true}}
    if(path.endsWith('/experience/home'))return home()
    if(path.endsWith('/section/get'))return {snapshot_id:state.version,items:state.factDeleted?[]:[fact()],has_more:false}
    if(path.startsWith('/api/v1/relation/list'))return {entities:state.entities,private_chats:[]}
    if(path.endsWith('/detail-full')||path==='/api/v1/entity/detail'){
      const found=state.entities.find(x=>x.entity_id===body.entity_id)!
      return state.detailRedirect&&body.entity_id===state.detailRedirect.from?{...found,entity_id:state.detailRedirect.to,name:state.detailRedirect.name}:found
    }
    if(path.endsWith('/entity/records/list'))return {records:state.relationRecords??[{record_uid:'private-record',content:'来源文字',created_at:1000,sender_is_self:true}],has_more:false,total:1}
    if(path==='/api/v1/entity/record-entities')return state.recordEntitiesResponse??{record_uid:body.record_uid,record_version:1,text_sha256:'',is_analyzed:true,entities:[],mentions:[]}
    if(path.endsWith('/event/stream'))return {items:[{event_record_id:'private-event-record',event_id:'study',event_name:'学习',summary:'学习了新内容',occurred_at:1000}],total:1,user_progress:{active:false,can_trigger:true}}
    if(path.endsWith('/event/plaza'))return {all:[{event_id:'study',event_name:'学习'},{event_id:'exercise',event_name:'运动'}]}
    if(path.endsWith('/event/detail'))return {event_id:'study',event_name:'学习',records:[{event_record_id:'private-event-record',source_record_uid:'private-record',summary:'事件整理',occurred_at:1000,fields:{reflection:'新的思考'}}]}
    if(path.endsWith('/goal/list'))return {snapshot:{result_version:state.version},items:[{goal_id:'private-goal',title:'学习吉他',latest_update_summary:'每天练习'}],total:1,has_more:false}
    if(path.endsWith('/goal/detail'))return {snapshot:{result_version:state.version},item:{goal_id:'private-goal',title:'学习吉他',records:[{record_uid:'private-record',text:'每天练习'}]}}
    if(path.endsWith('/anniversary/home'))return {result_version:state.version,saved_anniversaries:[],pending_ai_discoveries:[anniversary()],material_coverage:{audio_unavailable_count:2}}
    if(path.endsWith('/evidence/open'))return {available:state.available,owner_ref:{provider:'audio',container_id:'private-audio',transcript_source:'doubao'}}
    if(path.endsWith('/section-summary'))return {sections:[]}
    if(path.endsWith('/model/list')||path.endsWith('/event-model/list')||path.endsWith('/model-panel/get')) {
      const items=[{route_key:'private-model-a',display_name:'模型 A',provider:'dashscope'},{route_key:'private-model-b',display_name:'模型 B',provider:'managed-ai'}].filter(x=>!state.removeModelB||x.route_key!=='private-model-b').map((x,i)=>({...x,available:true,binding:{catalog_release_id:'1',offering_revision_id:String(i+1),public_model_code:x.route_key},execution:{available:true,binding:{catalog_release_id:'1',offering_revision_id:String(i+1),public_model_code:x.route_key}}}))
      return path.endsWith('/model-panel/get')?{config:{effective_route_key:state.modelRoute,allowed_route_options:items}}:{effective_route_key:state.modelRoute,items}
    }
    if(path.endsWith('/records/detail'))return {record_core:{record_uid:'private-record',status:1,content_access_state:1,origin_kind:1}}
    return {}
  }
  const runtime={config:{environment:'prod'},stateStore:{uniqueCode:async()=>'explore-test-seed'},requireSession:async()=>({userId:user,accessToken:'test',refreshToken:'test'}),subscribeAccountScope:(fn:()=>void)=>{epochCallback=fn;return()=>{}},authenticatedMemoryCorePost:send,authenticatedRelationGet:send,authenticatedRelationPost:send,authenticatedDataPost:send,authenticatedIntelligentPost:send,authenticatedPost:send} as unknown as ServiceRuntime
  const recording={exploreRecordingEvidence:vi.fn(async()=>({kind:'recording' as const,dateStamp:1000,focusItemId:'row',items:[]}))}
  const records={personalRecordDetail:vi.fn(async()=>({itemUid:'private-record',textContent:'当前原文'}))}
  const sources={privateRemarksByUserIds:vi.fn(async()=>new Map([[27,'同事备注']])),searchTargetSource:vi.fn()}
  const privacy={lockedRecordUids:vi.fn(async()=>new Set<string>())}
  const service=new ExploreService(runtime,recording,records as never,sources,privacy)
  disposers.push(()=>service.dispose())
  return {service,state,writes,calls,recording,records,privacy,sources,switchAccount:()=>{user=22;epochCallback()}}
}
describe('Explore domain migration',()=>{
  it.each<ExploreModule>(['profile','relations','events','goals','anniversaries'])('loads actual-shaped %s contracts and opens its detail without leaking owner refs',async module=>{
    const f=fixture(),page=await f.service.page({module})
    expect(page.items.length).toBeGreaterThan(0)
    expect(JSON.stringify(page)).not.toMatch(/private-person|private-fact|private-goal|private-run|private-anniversary|private-record/)
    const detail=await f.service.detail(page.items[0]!.ref)
    expect(detail.item.title).toBeTruthy();expect(detail.evidence).toHaveLength(1)
    expect(detail.evidence[0]?.ref).toBeTruthy()
    expect(f.writes).toHaveLength(0)
  })
  it('paginates the legacy full relation response before rendering and uses remarks',async()=>{
    const f=fixture(),a=await f.service.page({module:'relations',filter:'1'})
    expect(a.total).toBe(60);expect(a.items).toHaveLength(50);expect(a.items[0]?.title).toBe('人物 0');expect(a.items[0]?.linkedContactName).toBeUndefined();expect(a.needsEnrichment).toBe(true)
    expect((await f.service.enrich(a.items.map(x=>x.ref))).items[0]?.linkedContactName).toBe('同事备注')
    const b=await f.service.page({module:'relations',filter:'1',cursor:a.nextCursor!})
    expect(b.items).toHaveLength(10);expect(b.nextCursor).toBeUndefined()
    expect(new Set([...a.items,...b.items].map(x=>x.key)).size).toBe(60)
    await expect(f.service.page({module:'relations',filter:'2',cursor:a.nextCursor!})).rejects.toThrow()
  })
  it('revalidates the already displayed relation window with a matching continuation cursor',async()=>{
    const f=fixture(),page=await f.service.page({module:'relations',limit:60})
    expect(page.items).toHaveLength(60)
    const rest=await f.service.page({module:'relations',cursor:page.nextCursor!})
    expect(rest.items).toHaveLength(5)
    expect(new Set([...page.items,...rest.items].map(x=>x.key)).size).toBe(65)
  })
  it('rejects a changed relation snapshot between pages instead of mixing counts',async()=>{
    const f=fixture(),a=await f.service.page({module:'relations'})
    f.state.entities.unshift({...f.state.entities[0]!,entity_id:'private-new-person'})
    await expect(f.service.page({module:'relations',cursor:a.nextCursor!})).rejects.toThrow()
  })
  it('searches the linked contact remark without replacing an entity identity',async()=>{
    const f=fixture(),page=await f.service.page({module:'relations',query:'同事备注'})
    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject({title:'人物 0',linkedContactName:'同事备注'})
  })
  it('returns the first relation page before optional slow or failed contact enrichment',async()=>{
    const f=fixture()
    f.sources.privateRemarksByUserIds.mockRejectedValue(new Error('联系人暂不可用'))
    const page=await f.service.page({module:'relations'})
    expect(page.items).toHaveLength(50)
    expect(f.sources.privateRemarksByUserIds).not.toHaveBeenCalled()
    await expect(f.service.enrich(page.items.map(x=>x.ref))).rejects.toThrow('联系人暂不可用')
    expect((await f.service.page({module:'relations'})).items).toHaveLength(50)
  })
  it('reads overview and records independently without a complete-detail or directory request',async()=>{
    const f=fixture(),page=await f.service.page({module:'relations'}),ref=page.items[0]!.ref
    f.calls.length=0
    const overview=await f.service.detail(ref,undefined,undefined,'overview')
    expect(overview.item.title).toBe('人物 0');expect(overview.evidence).toEqual([])
    expect(f.calls.map(x=>x.path)).toEqual(['/api/v1/entity/detail'])
    f.calls.length=0
    expect((await f.service.detail(ref,undefined,undefined,'records')).evidence).toHaveLength(1)
    expect(f.calls.map(x=>x.path)).toEqual(['/api/v1/entity/records/page','/api/v1/entity/records/list'])
    expect(f.sources.privateRemarksByUserIds).not.toHaveBeenCalled()
  })
  it('rejects enrichment references after account changes and rejects other module refs',async()=>{
    const f=fixture(),page=await f.service.page({module:'relations'})
    const goals=await f.service.page({module:'goals'})
    await expect(f.service.enrich([goals.items[0]!.ref])).rejects.toThrow()
    f.switchAccount()
    await expect(f.service.enrich([page.items[0]!.ref])).rejects.toThrow()
    expect(f.sources.privateRemarksByUserIds).not.toHaveBeenCalled()
  })
  it('reclassifies using the owner catalog, including categories without loaded occurrences',async()=>{
    const f=fixture(),page=await f.service.page({module:'events'}),detail=await f.service.detail(page.items[0]!.ref)
    expect(detail.reclassifyTargets?.map(x=>x.label)).toEqual(['运动'])
    await f.service.mutate({ref:page.items[0]!.ref,action:'reclassify',targetRef:detail.reclassifyTargets![0]!.ref})
    expect(f.writes.at(-1)?.body).toEqual({event_record_id:'private-event-record',source_event_id:'study',target_event_id:'exercise'})
    await expect(f.service.mutate({ref:page.items[0]!.ref,action:'reclassify',targetRef:page.items[0]!.ref})).rejects.toThrow()
  })
  it('keeps paused processing distinct from active processing',()=>{
    expect(profileProgress({processing:{phase:'paused',processed_units:5,total_units:10,planning_complete:true}})).toMatchObject({active:false,label:'整理已暂停',completed:5,total:10})
  })
  it('saves a profile correction and rereads it after reopening the page',async()=>{
    const f=fixture(),a=await f.service.page({module:'profile'}),ref=a.items[0]!.ref
    await f.service.mutate({ref,action:'correct',value:'喜欢骑行'})
    const b=await f.service.page({module:'profile'})
    expect((await f.service.detail(b.items[0]!.ref)).item.summary).toBe('喜欢骑行')
    expect(f.writes[0]).toMatchObject({body:{fact_key:'private-fact',action:'correct',value:'喜欢骑行'}})
  })
  it('does not turn a failed write into a saved or removed result',async()=>{
    const f=fixture(),a=await f.service.page({module:'profile'});f.state.failWrite=true
    await expect(f.service.mutate({ref:a.items[0]!.ref,action:'delete'})).rejects.toThrow('服务暂不可用')
    expect((await f.service.page({module:'profile'})).items).toHaveLength(1)
  })
  it('rejects stale profile snapshots before writing a correction',async()=>{
    const f=fixture(),a=await f.service.page({module:'profile'});f.state.version='v2'
    await expect(f.service.mutate({ref:a.items[0]!.ref,action:'correct',value:'修改'})).rejects.toThrow()
    expect(f.writes).toHaveLength(0)
  })
  it('rejects cross-account and tampered references',async()=>{
    const f=fixture(),a=await f.service.page({module:'goals'}),ref=a.items[0]!.ref
    await expect(f.service.detail(ref+'x')).rejects.toThrow()
    f.switchAccount();await expect(f.service.detail(ref)).rejects.toThrow()
    await expect(f.service.mutate({ref,action:'delete'})).rejects.toThrow()
  })
  it('drops a result when the account changes during its owner read',async()=>{
    const f=fixture();f.state.afterRead=()=>{f.state.afterRead=()=>{};f.switchAccount()}
    await expect(f.service.page({module:'goals'})).rejects.toThrow()
  })
  it('uses the anniversary evidence owner before opening the exact ASR source',async()=>{
    const f=fixture(),a=await f.service.page({module:'anniversaries'}),d=await f.service.detail(a.items[0]!.ref)
    expect(await f.service.source(d.evidence[0]!.ref!)).toMatchObject({kind:'recording'})
    expect(f.recording.exploreRecordingEvidence).toHaveBeenCalledWith(expect.objectContaining({transcript_source:'doubao'}),'10月28日',undefined)
    f.state.available=false
    await expect(f.service.source(d.evidence[0]!.ref!)).rejects.toThrow()
    expect(f.recording.exploreRecordingEvidence).toHaveBeenCalledTimes(1)
  })
  it('checks current source privacy and never uses an inferred timestamp fallback',async()=>{
    const f=fixture(),a=await f.service.page({module:'goals'}),d=await f.service.detail(a.items[0]!.ref)
    f.privacy.lockedRecordUids.mockResolvedValue(new Set(['private-record']))
    await expect(f.service.source(d.evidence[0]!.ref!)).rejects.toThrow()
    expect(f.records.personalRecordDetail).not.toHaveBeenCalled()
  })
  it('validates calendar dates before any anniversary confirmation write',async()=>{
    const f=fixture(),a=await f.service.page({module:'anniversaries'}),ref=a.items[0]!.ref
    await expect(f.service.mutate({ref,action:'confirm',title:'生日',calendarType:'solar',year:2026,month:2,day:30})).rejects.toThrow()
    expect(f.writes).toHaveLength(0)
    await f.service.mutate({ref,action:'confirm',title:'生日',calendarType:'lunar',year:0,month:6,day:15,leapMonth:true})
    expect(f.writes[0]).toMatchObject({body:{candidate_id:'private-anniversary',calendar_type:'lunar',is_lunar_leap_month:true}})
  })
  it('keeps source settings independent of model reads and rejects cross-module model refs',async()=>{
    const f=fixture(),a=await f.service.settings('profile',undefined,{part:'sources'})
    expect(a.models).toEqual([])
    expect(a.sources.map(x=>x.key)).toEqual(['personal_record','native_chat'])
    expect(f.calls.some(x=>x.path.includes('/model/'))).toBe(false)
    const eventModels=await f.service.settings('events')
    await expect(f.service.saveSettings({ref:a.ref,modelRef:eventModels.models[0]!.ref})).rejects.toThrow()
    await expect(f.service.saveSettings({ref:a.ref,sources:['wechat_import']})).rejects.toThrow()
    await expect(f.service.saveSettings({ref:a.ref,sources:['unknown']})).rejects.toThrow()
    await f.service.saveSettings({ref:a.ref,sources:['personal_record','native_chat']})
    expect(f.writes.at(-1)?.body).toEqual({sources:['personal_record','native_chat']})
  })
})

describe('Explore model selection',()=>{
  it('publishes all Explore identities read-only without granting another module activation refs',async()=>{
    const f=fixture(),directory=await f.service.modelDirectory('prod:11')
    expect(directory.models).toHaveLength(2);expect(directory.failures).toEqual([])
    expect(directory.models.every(model=>!model.explore&&!!model.exploreRouteKey)).toBe(true)
    expect(f.calls.filter(call=>call.path.endsWith('/model/list')||call.path.endsWith('/event-model/list')||call.path.endsWith('/model-panel/get'))).toHaveLength(4)
    expect(f.writes).toHaveLength(0)
  })
  it.each(['profile','events','goals','anniversaries'] as const)('reads %s choices without starting analysis and retains stable identities across refreshes',async module=>{
    const f=fixture(),a=await f.service.settings(module,undefined,{part:'models',expectedAccountScope:'prod:11'})
    const b=await f.service.settings(module,undefined,{part:'models'})
    expect(a.accountScope).toBe('prod:11');expect(a.models.map(x=>x.key)).toEqual(b.models.map(x=>x.key))
    expect(a.models.map(x=>x.selected)).toEqual([true,false]);expect(a.models[1]?.provider).toBe('managed-ai')
    expect(a.models.every(model=>!model.ref.includes('private-model'))).toBe(true);expect(f.writes).toEqual([])
    expect(f.calls.some(x=>x.path.endsWith('/experience/home'))).toBe(false)
  })
  it.each([
    ['profile','/api/v1/personal-profile/v3/model/activate'],['events','/api/v1/event-model/activate'],
    ['goals','/api/v1/insight/goal/model/activate'],['anniversaries','/api/v1/insight/anniversary/model/activate'],
  ] as const)('activates %s through its existing owner and confirms the effective selection',async(module,path)=>{
    const f=fixture(),settings=await f.service.settings(module,undefined,{part:'models'})
    const result=await f.service.saveSettings({ref:settings.ref,modelRef:settings.models[1]!.ref})
    expect(f.writes).toEqual([{path,body:{route_key:'private-model-b',model_binding:{catalog_release_id:'1',offering_revision_id:'2',public_model_code:'private-model-b'},...(module==='goals'?{trigger_refresh:true}:{})}}])
    expect(result).toMatchObject({saved:true,settings:{accountScope:'prod:11',models:[{selected:false},{selected:true}]}})
    expect(result.message).not.toContain('分析完成')
  })
  it('does not submit the already active model again',async()=>{
    const f=fixture(),settings=await f.service.settings('profile',undefined,{part:'models'})
    await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[0]!.ref})).resolves.toMatchObject({saved:true})
    expect(f.writes).toEqual([])
  })
  it('rejects stale choices and cross-account settings before any model write',async()=>{
    const f=fixture(),settings=await f.service.settings('events',undefined,{part:'models'})
    f.state.removeModelB=true
    await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[1]!.ref})).rejects.toThrow()
    f.switchAccount()
    await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[0]!.ref})).rejects.toThrow()
    await expect(f.service.settings('events',undefined,{part:'models',expectedAccountScope:'prod:11'})).rejects.toThrow()
    expect(f.writes).toEqual([])
  })
  it('does not report a model as applied when the owner still returns the previous selection',async()=>{
    const f=fixture(),settings=await f.service.settings('events',undefined,{part:'models'});f.state.ignoreModelWrite=true
    await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[1]!.ref})).rejects.toThrow('暂时无法确认生效状态')
    expect(f.writes).toHaveLength(1)
  })
  it.each(['profile','events'] as const)('retains %s choices while disabled but does not bypass automatic AI authorization on activation',async module=>{
    const f=fixture();f.state.analysisEnabled=false
    const settings=await f.service.settings(module,undefined,{part:'models'})
    expect(settings.models).toHaveLength(2)
    await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[1]!.ref})).rejects.toThrow('自动使用额度')
    expect(f.writes).toEqual([])
  })
})

describe('Explore automatic AI authorization',()=>{
  it.each(['profile','goals'] as const)('keeps saved %s readable while disabled or settings are unavailable',async module=>{
    const f=fixture();f.state.analysisEnabled=false
    const page=await f.service.page({module})
    expect(page.items).toHaveLength(1);expect(page.analysisEnabled).toBe(false)
    expect(page.actions.some(x=>['activate','resume','refresh'].includes(x.id))).toBe(module==='goals')
    expect(page.progress).toBeUndefined();expect(f.writes).toHaveLength(0)
    f.state.capabilityFailure=true
    const unavailable=await f.service.page({module})
    expect(unavailable.items).toHaveLength(1);expect(unavailable.analysisEnabled).toBeNull()
    if(module==='profile') {
      await expect(f.service.mutate({ref:page.contextRef,action:'refresh'})).rejects.toThrow('设置暂不可用')
      expect(f.writes).toHaveLength(0)
    } else {
      await expect(f.service.mutate({ref:page.contextRef,action:'refresh'})).resolves.toMatchObject({saved:true})
      expect(f.writes).toHaveLength(1)
    }
  })
  it.each(['activate','refresh','resume'] as const)('rechecks permission before %s and never changes consent',async action=>{
    const f=fixture(),page=await f.service.page({module:'profile'})
    f.state.analysisEnabled=false
    await expect(f.service.mutate({ref:page.contextRef,action})).rejects.toThrow('自动使用额度')
    expect(f.writes).toHaveLength(0)
    expect(f.calls.some(x=>x.path.endsWith('/capabilities/update'))).toBe(false)
  })
  it('resumes the existing run after authorization, while pause remains available after closing',async()=>{
    const f=fixture(),page=await f.service.page({module:'profile'})
    await f.service.mutate({ref:page.contextRef,action:'resume'})
    expect(f.writes).toEqual([{path:'/api/v1/personal-profile/v3/experience/rebuild/resume',body:{run_id:'private-run'}}])
    f.state.analysisEnabled=false;f.state.progress='running'
    await f.service.mutate({ref:page.contextRef,action:'pause'})
    expect(f.writes.at(-1)?.path).toMatch(/rebuild\/pause$/)
  })
  it('does not create a rebuild from source settings while disabled',async()=>{
    const f=fixture(),settings=await f.service.settings('profile');f.state.analysisEnabled=false
    await expect(f.service.saveSettings({ref:settings.ref,sources:['native_chat']})).rejects.toThrow('自动使用额度')
    expect(f.writes).toHaveLength(0)
  })
})

it('manual Goal selection remains available when continuous analysis is disabled',async()=>{
 const f=fixture();f.state.analysisEnabled=false
 const settings=await f.service.settings('goals',undefined,{part:'models'})
 await expect(f.service.saveSettings({ref:settings.ref,modelRef:settings.models[1]!.ref})).resolves.toMatchObject({saved:true})
 expect(f.writes.at(-1)?.path).toBe('/api/v1/insight/goal/model/activate')
})

it('deduplicates canonical relation sources across different person parents, normalizes core fallback, and preserves provider boundaries',async()=>{
 const f=fixture(),page=await f.service.page({module:'relations'})
 const record={record_uid:'shared-record',content:'甲和乙提到了同一原文',created_at:1000}
 f.state.relationRecords=[{...record,roles:['mentioned'],mentions:[{start_position:0,end_position:1,mention_text:'甲'}]}]
 const first=await f.service.detail(page.items[0]!.ref,undefined,undefined,'records')
 f.state.relationRecords=[{...record,source_identity:{provider:'core_record'},roles:['speaker'],mentions:[{start_position:2,end_position:3,mention_text:'乙'}]}]
 const second=await f.service.detail(page.items[1]!.ref,undefined,undefined,'records')
 expect(first.evidence[0]!.key).toBe(second.evidence[0]!.key)
 expect(first.evidence[0]!.ref).toBeTruthy();expect(second.evidence[0]!.ref).toBeTruthy()
 const merged=mergeExploreEvidence(first.evidence,second.evidence)
 expect(merged).toHaveLength(1);expect(merged[0]!.mentions?.map(m=>m.text)).toEqual(['甲','乙'])
 expect(merged[0]!.roles).toEqual(['mentioned','speaker'])
 f.state.relationRecords=[{...record,source_identity:{provider:'external_archive'}}]
 const foreign=await f.service.detail(page.items[1]!.ref,undefined,undefined,'records')
 expect(foreign.evidence[0]!.key).not.toBe(first.evidence[0]!.key)
 expect(foreign.evidence[0]!.ref).toBeUndefined()
 expect(mergeExploreEvidence(merged,foreign.evidence)).toHaveLength(2)
})

it('enforces canonical entity types on update_entity and passes block_future on block',async()=>{
 const f=fixture(),page=await f.service.page({module:'relations'}),ref=page.items[0]!.ref
 await expect(f.service.mutate({ref,action:'update_entity',entityType:5})).rejects.toThrow('实体分类无效')
 await expect(f.service.mutate({ref,action:'update_entity',entityType:9})).rejects.toThrow('实体分类无效')
 await f.service.mutate({ref,action:'update_entity',name:'Supabase',entityType:8,gloss:'数据库',aliases:['SB','SB'],asrWrongAliases:['苏帕贝斯'],speechBoostPinned:true})
 expect(f.calls.at(-1)).toMatchObject({
  path:'/api/v1/entity/update',
  body:{entity_id:'private-person-0',name:'Supabase',type:8,gloss:'数据库',aliases:['SB'],asr_wrong_aliases:['苏帕贝斯'],speech_boost_pinned:true},
 })
 await f.service.mutate({ref,action:'block'})
 expect(f.calls.at(-1)).toMatchObject({path:'/api/v1/entity/delete',body:{entity_id:'private-person-0',block_future:true}})
})

it('blocks recordEntities for privacy-locked records without calling upstream relation service',async()=>{
 const f=fixture()
 f.privacy.lockedRecordUids.mockResolvedValueOnce(new Set(['locked-rec-1']))
 f.calls.length=0
 const res=await f.service.recordEntities('locked-rec-1')
 expect(res).toEqual({recordUid:'locked-rec-1',recordVersion:0,textSha256:'',isAnalyzed:false,entities:[],mentions:[]})
 expect(f.calls).toHaveLength(0)
})

it('preserves selected item key while updating canonical ref on merged_into redirect',async()=>{
 const f=fixture(),page=await f.service.page({module:'relations'}),item=page.items[0]!
 f.state.detailRedirect={from:'private-person-0',to:'canonical-target-99',name:'合并后目标'}
 const detail=await f.service.detail(item.ref,undefined,undefined,'overview')
 expect(detail.item.key).toBe(item.key)
 expect(detail.item.ref).not.toBe(item.ref)
 await f.service.mutate({ref:detail.item.ref,action:'update_entity',speechBoostPinned:true})
 expect(f.calls.at(-1)).toMatchObject({path:'/api/v1/entity/update',body:{entity_id:'canonical-target-99',speech_boost_pinned:true}})
})

it('normalizes and seals recordEntities payload without leaking raw entity IDs',async()=>{
 const f=fixture()
 f.state.recordEntitiesResponse={
  record_uid:'rec-42',record_version:3,text_sha256:'ABCDEF',is_analyzed:true,
  entities:[{entity_id:'raw-ent-1',name:'Supabase',type:8}],
  mentions:[
   {mention_id:'m1',entity_id:'raw-ent-1',canonical_name:'Supabase',entity_type:8,lifecycle_state:'active',rune_start:0,rune_end:8,surface_text:'Supabase',confidence:0.95},
   {entity_id:'raw-ent-1',canonical_name:'Supabase',entity_type:8,lifecycle_state:'candidate',rune_start:10,rune_end:18,surface_text:'Supabase'},
   {entity_id:'raw-ent-bad',canonical_name:'Bad',entity_type:6,lifecycle_state:'active',rune_start:5,rune_end:2,surface_text:'Bad'},
  ],
 }
 const res=await f.service.recordEntities('rec-42')
 expect(res.textSha256).toBe('abcdef')
 expect(res.entities).toHaveLength(1)
 expect(res.mentions).toHaveLength(2)
 expect(res.mentions[0]!.key).toBe(res.entities[0]!.key)
 expect(res.mentions[1]!.ref).toBe(res.mentions[0]!.ref)
 expect(res.mentions[1]!.lifecycleState).toBe('candidate')
 expect(JSON.stringify(res)).not.toContain('raw-ent-1')
})
