// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：团队工作区群聊首屏置顶状态提示与群主标签)
import {useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react'
import {ArrowLeft} from '@phosphor-icons/react/dist/icons/ArrowLeft'
import {UserPlus} from '@phosphor-icons/react/dist/icons/UserPlus'
import {TeamEntryRemovalList} from './TeamEntryRemovalFeedback.js'
import {useTeamConversationEntryActions} from './TeamConversationEntryActions.js'
import {ArkmePinnedCorner} from './ArkmePinnedCorner.js'
import type {TeamChannel} from '../team-app-contract.js'
import type {TeamGroupCommandResult,TeamGroupInvite,TeamGroupPage,TeamWorkspaceEntry,TeamWorkspacePage} from '../team-group-contract.js'
import {callArkme} from './api.js'
import {ArkmeOverlayScrollArea} from './ArkmeOverlayScrollArea.js'
import {ArkmeSourceAvatar} from './ArkmeAvatar.js'
import { isArkmeMutedPreviewText } from '../message-preview.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import {ArkmeTopicTagBadge} from './ArkmeTopicTagBadge.js'
import {TeamConversationRow} from './TeamMessagingPanel.js'
import {conversationDirectoryStyles as styles,conversationTimeLabel} from './conversation-directory-presentation.js'
import {openTeamMessages,subscribeTeamMessageChanges,subscribeTeamWorkspaceChanges} from './team-messaging-events.js'
import {openTeamOutbound} from './team-outbound.js'
import {arkmeUi} from './ui-controller.js'
import {arkmeTheme} from './arkme-theme.js'
import {tr,useArkmeLocale} from './locale.js'
import {teamDirectoryPreferences,teamEntryHidden,teamEntryPinned,teamEntryKey,teamFolderEntryKey,useTeamDirectoryPreferences,type TeamEntryTarget} from './team-directory-preferences.js'
import {readTeamDirectory,subscribeTeamDirectory} from './team-conversation-directory.js'
import {openedTeamConversations} from './team-opened-conversations.js'
import {mergeTeamWorkspaceRows,teamWorkspaceTarget} from './team-workspace-rows.js'
import {TeamPreviewRetryScheduler} from './team-preview-retry.js'

/** One server cursor owns the mixed stream. Client rows are presentation only. */
export function TeamWorkspaceDirectory({accountKey,teamRef,channel:initialChannel,selectedKey,onBack}:{accountKey:string;teamRef:string;channel?:TeamChannel|undefined;selectedKey?:string|undefined;onBack():void}) {
  useArkmeLocale()
  const [channel,setChannel]=useState(initialChannel),[rows,setRows]=useState<TeamWorkspaceEntry[]>([]),[page,setPage]=useState<TeamWorkspacePage>(),[loading,setLoading]=useState(false),[error,setError]=useState(''),[pinRows,setPinRows]=useState<TeamWorkspaceEntry[]>([]),[showRemoved,setShowRemoved]=useState(false)
  const [invites,setInvites]=useState<TeamGroupInvite[]>([]),[inviteBusy,setInviteBusy]=useState('')
  const controller=useRef<AbortController>(),lifecycle=useRef<AbortController>(),refreshPending=useRef(false),latest=useRef(page),rowsRef=useRef<TeamWorkspaceEntry[]>([]),scroll=useRef<HTMLDivElement>(null),sentinel=useRef<HTMLDivElement>(null),restored=useRef(false)
  const previewRetry=useRef<TeamPreviewRetryScheduler>()
  if(!previewRetry.current)previewRetry.current=new TeamPreviewRetryScheduler()
  const scope=JSON.stringify([accountKey,channel?.jotmoId??teamRef])
  const preferences=useTeamDirectoryPreferences(accountKey)
  const privateDirectory=useSyncExternalStore(subscribeTeamDirectory,()=>readTeamDirectory(accountKey),()=>readTeamDirectory(accountKey))
  const targetFor=(row:TeamWorkspaceEntry)=>teamWorkspaceTarget(row,channel)
  const allRows=mergeTeamWorkspaceRows({channel,rows,conversations:privateDirectory.items,opened:openedTeamConversations.read(accountKey),pinRows,hasPage:!!page,preferences,
    canPresent:target=>teamDirectoryPreferences.canPresentTarget(accountKey,target)})
  const visibleRows=allRows.filter(row=>!teamEntryHidden(preferences,targetFor(row))),removed=allRows.filter(row=>teamEntryHidden(preferences,targetFor(row)))
  useEffect(()=>{
    if(!page||!channel)return
    const request=new AbortController()
    void(async()=>{
      await teamDirectoryPreferences.hydrate(accountKey,true)
      await teamDirectoryPreferences.reconcileTargets(accountKey,rows.map(targetFor),request.signal)
      request.signal.throwIfAborted()
      const targets=teamDirectoryPreferences.workspacePins(accountKey,teamFolderEntryKey(channel),new Set(rows.map(r=>teamEntryKey(targetFor(r)))))
      const found:TeamWorkspaceEntry[]=[]
      for(let i=0;i<targets.length;i+=100) {
        const next=await callArkme<TeamWorkspacePage>('team.app.workspace.request',{expectedAccountKey:accountKey,request:{operation:'resolve-entries',teamRef,entries:targets.slice(i,i+100)}},request.signal)
        if(!next.complete||next.resetRequired)throw new Error(tr('来源权限已变化，请刷新目录'))
        found.push(...next.items)
      }
      request.signal.throwIfAborted()
      setPinRows(found)
    })().catch(()=>{if(!request.signal.aborted)setPinRows([])})
    return()=>request.abort()
  },[accountKey,teamRef,rows,channel])
  const load=useCallback(async(more=false):Promise<void>=>{
    const life=lifecycle.current
    if(!life||life.signal.aborted)return
    // A head invalidation supersedes paging; repeated hints need only one read.
    if(controller.current){if(!more)refreshPending.current=true;return}
    const previous=latest.current
    if(more&&(!previous?.hasMore||!previous.complete))return
    const request=new AbortController();controller.current=request;refreshPending.current=false;if(!more)previewRetry.current?.cancel();setLoading(true);setError('')
    try {
      const next=await callArkme<TeamWorkspacePage>('team.app.workspace',{expectedAccountKey:accountKey,teamRef,...(more?{cursor:previous!.nextCursor}:{})},request.signal)
      if(request.signal.aborted)return
      if(!Array.isArray(next.items)||typeof next.complete!=='boolean'||typeof next.hasMore!=='boolean'||next.hasMore&&!next.nextCursor||more&&next.complete&&next.hasMore&&next.nextCursor===previous?.nextCursor)throw new Error(tr('团队目录分页异常，请重试'))
      latest.current=next;setPage(next)
      const mergedRows=[...new Map([...(more&&!next.resetRequired?rowsRef.current:[]),...next.items].map(row=>[row.key,row])).values()]
      rowsRef.current=mergedRows
      setRows(mergedRows)
      if(!more){
        const customerConversations=mergedRows.filter((row):row is Extract<TeamWorkspaceEntry,{kind:'customer'}>=>row.kind==='customer').map(row=>row.conversation)
        previewRetry.current?.reconcile(customerConversations,()=>{void load(false)})
      }
    } catch(e) {
      if(request.signal.aborted)return
      setError(e instanceof Error?e.message:tr('团队目录暂时无法加载'))
      if(/team-(not_accessible|account-changed)|login-|team_group_(forbidden|membership_stale)/.test(String((e as {body?:{code?:string}})?.body?.code))){rowsRef.current=[];setRows([]);setPinRows([]);latest.current=undefined;setPage(undefined)}
    } finally {
      if(controller.current===request){
        controller.current=undefined
        if(!life.signal.aborted){setLoading(false);if(refreshPending.current)void load()}
      }
    }
  },[accountKey,teamRef])
  const loadInvites=useCallback(async(signal?:AbortSignal)=>{
    try {
      const next=await callArkme<TeamGroupPage<TeamGroupInvite>>('team.app.group.invites',{expectedAccountKey:accountKey,teamRef,limit:20},signal)
      if(!signal?.aborted && Array.isArray(next.items))setInvites(next.items)
    } catch { /* non-managers or older servers return empty silently */ }
  },[accountKey,teamRef])
  const respondInvite=async(invite:TeamGroupInvite,accept:boolean)=>{
    if(inviteBusy)return
    setInviteBusy(invite.key);setError('')
    try {
      await callArkme<TeamGroupCommandResult>('team.app.group.command',{
        expectedAccountKey:accountKey,
        action:accept?'accept_invite':'decline_invite',
        admissionRef:invite.admissionRef,
        requestUid:crypto.randomUUID(),
        expectedRevision:invite.revision,
      })
      setInvites(curr=>curr.filter(item=>item.key!==invite.key))
      if(accept)void load()
    } catch(e) { setError(e instanceof Error?e.message:tr('处理团队入群邀请失败')) }
    finally { setInviteBusy('') }
  }
  useEffect(()=>{if(initialChannel)setChannel(initialChannel)},[initialChannel])
  useEffect(()=>{
    // The parent key owns account/team state; rotating sealed refs only refresh rows.
    const life=new AbortController();lifecycle.current=life;refreshPending.current=false
    if(!initialChannel)void callArkme<TeamChannel>('team.app.channel',{expectedAccountKey:accountKey,teamRef},life.signal).then(value=>{if(!life.signal.aborted){setChannel(value);arkmeUi.resolveTeamDirectory(teamRef,value)}}).catch(e=>{if(!life.signal.aborted)setError(e instanceof Error?e.message:tr('团队暂不可用'))})
    void load()
    void loadInvites(life.signal)
    const stop=subscribeTeamMessageChanges(account=>{if(account===accountKey){void load();void loadInvites(life.signal)}})
    const stopWorkspace=subscribeTeamWorkspaceChanges(account=>{if(account===accountKey){void load();void loadInvites(life.signal)}})
    const focus=()=>{void load();void loadInvites(life.signal)},timer=setInterval(()=>{if(document.visibilityState==='visible')void load()},60_000)
    window.addEventListener('focus',focus)
    return()=>{life.abort();controller.current?.abort();controller.current=undefined;refreshPending.current=false;previewRetry.current?.reset();stop();stopWorkspace();clearInterval(timer);window.removeEventListener('focus',focus)}
  },[accountKey,teamRef,load,loadInvites])
  useLayoutEffect(()=>{
    if((!page&&!allRows.length)||!channel||restored.current||!scroll.current)return
    scroll.current.scrollTop=arkmeUi.readTeamDirectoryScroll(scope);restored.current=true
  },[page,scope,allRows.length])
  useLayoutEffect(()=>{
    if(!selectedKey||!scroll.current||!channel)return
    const selected=[...scroll.current.querySelectorAll<HTMLElement>('[data-team-conversation-key],[data-team-group-source-key]')]
      .find(row=>(row.dataset.teamConversationKey??row.dataset.teamGroupSourceKey)===selectedKey)
    if(!selected)return
    const container=scroll.current.getBoundingClientRect(),row=selected.getBoundingClientRect()
    if(row.top<container.top)scroll.current.scrollTop-=container.top-row.top
    else if(row.bottom>container.bottom)scroll.current.scrollTop+=row.bottom-container.bottom
  },[scope,selectedKey,page,JSON.stringify(visibleRows.map(row=>row.kind==='customer'?row.conversation.key:row.source.sourceKey))])
  useEffect(()=>{
    if(!page?.hasMore||!page.complete||loading||error||!sentinel.current||!scroll.current||typeof IntersectionObserver==='undefined')return
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))void load(true)},{root:scroll.current,rootMargin:'160px'})
    observer.observe(sentinel.current);return()=>observer.disconnect()
  },[page,loading,error,load])
  return <section aria-label={tr('团队会话列表')} style={{width:'100%',height:'100%',minHeight:0,display:'flex',flexDirection:'column',color:arkmeTheme.text,background:arkmeTheme.base}}>
    <header data-arkme-window-drag-region="conversation" style={{minHeight:64,flex:'none',display:'flex',alignItems:'center',gap:8,padding:'0 16px',boxSizing:'border-box'}}>
      <button type="button" data-arkme-feedback="neutral" aria-label={tr('返回 Arkme 会话列表')} onClick={onBack} style={{width:30,height:30,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}}><ArrowLeft size={20}/></button>
      <h2 style={{fontSize:15,lineHeight:'24px',fontWeight:500,margin:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{channel?.name??tr('团队对话')}</h2>
      <button type="button" data-arkme-feedback="neutral" aria-label={tr('联系用户')} disabled={!channel} style={{marginLeft:'auto',width:32,height:32,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}} onClick={()=>openTeamOutbound({accountKey,teamJotmoId:channel?.jotmoId})}><UserPlus size={20}/></button>
    </header>
    <ArkmeOverlayScrollArea ref={scroll} aria-label={tr('团队会话列表')} style={{padding:'0 6px 8px'}} onScroll={e=>{if(restored.current)arkmeUi.rememberTeamDirectoryScroll(scope,e.currentTarget.scrollTop)}}>
      {(!page&&loading&&visibleRows.length>0)&&<div role="status" style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,margin:'2px 6px 6px',padding:'6px 10px',borderRadius:8,background:arkmeTheme.subtle,color:arkmeTheme.secondary,fontSize:12}}>{tr('正在同步团队群聊…')}</div>}
      {(error||page&&!page.complete||page?.resetRequired)&&<div role="alert" className="team-opening-error" style={{margin:'2px 6px 8px'}}><p>{error||tr(page?.resetRequired?'来源权限已变化，请刷新目录':(Array.isArray(page?.unavailableSources)&&page.unavailableSources.includes('groups'))?'团队群聊暂不可用，当前列表尚不完整':'部分来源暂不可用，当前列表尚不完整')}</p><button type="button" disabled={loading} onClick={()=>{void load()}}>{tr('重试')}</button></div>}
      {invites.length>0&&<div aria-label={tr('待处理群聊邀请')} style={{display:'grid',gap:6,padding:'4px 6px 8px'}}>
        {invites.map(invite=><div key={invite.key} style={{padding:'10px 12px',borderRadius:10,background:arkmeTheme.subtle,fontSize:12,display:'grid',gap:6}}>
          <div style={{fontWeight:600}}>{tr('收到群聊邀请：「{v0}」',{v0:invite.groupTitle})}</div>
          {invite.inviteNote&&<div style={{color:arkmeTheme.secondary}}>{invite.inviteNote}</div>}
          <div style={{display:'flex',gap:8}}>
            <button type="button" disabled={inviteBusy===invite.key} style={{border:0,borderRadius:6,padding:'5px 10px',background:arkmeTheme.primaryAction,color:arkmeTheme.onPrimaryAction,cursor:'pointer',fontSize:12}} onClick={()=>{void respondInvite(invite,true)}}>{tr('同意加入')}</button>
            <button type="button" disabled={inviteBusy===invite.key} style={{border:`1px solid ${arkmeTheme.borderSoft}`,borderRadius:6,padding:'5px 10px',background:'transparent',color:arkmeTheme.text,cursor:'pointer',fontSize:12}} onClick={()=>{void respondInvite(invite,false)}}>{tr('拒绝')}</button>
          </div>
        </div>)}
      </div>}
      <div role="tree" aria-label={channel?.name??tr('团队对话')}><TeamEntryRemovalList accountKey={accountKey} targets={allRows.map(targetFor)} visible={visibleRows.map(targetFor)}>
        {targets=>targets.map(target=>target.kind==='conversation'
          ?<TeamConversationRow key={teamEntryKey(target)} accountKey={accountKey} conversation={target.conversation} showTeamName={false} selected={selectedKey===target.conversation.key} role="treeitem" onClick={()=>openTeamMessages({kind:'conversation',conversation:target.conversation})}/>
          :target.kind==='group'?<TeamWorkspaceGroupRow key={target.entryKey} accountKey={accountKey} target={target} selected={selectedKey===target.source.sourceKey}/>:null)}
      </TeamEntryRemovalList></div>
      {!!removed.length&&<div><button type="button" style={{border:0,padding:'8px 12px',background:'transparent',color:arkmeTheme.secondary,fontSize:12,cursor:'pointer'}} onClick={()=>setShowRemoved(v=>!v)}>{tr(showRemoved?'收起已移除对话':`查看已移除对话 (${removed.length})`)}</button>
        {showRemoved&&removed.map(row=>row.kind==='customer'?<TeamConversationRow key={row.key} accountKey={accountKey} conversation={row.conversation} showTeamName={false} onClick={()=>openTeamMessages({kind:'conversation',conversation:row.conversation})}/>:<TeamWorkspaceGroupRow key={row.key} accountKey={accountKey} target={targetFor(row) as Extract<TeamEntryTarget,{kind:'group'}>} selected={false}/>)}</div>}
      {(!page&&loading&&!visibleRows.length)&&<p className="team-empty" role="status">{tr('正在加载团队对话…')}</p>}
      {page?.complete&&!visibleRows.length&&!page.hasMore&&!error&&<p className="team-empty">{tr('还没有团队对话')}</p>}
      {page?.hasMore&&page.complete&&<div ref={sentinel} style={{minHeight:28,textAlign:'center',fontSize:12,color:arkmeTheme.secondary}}><button type="button" disabled={loading} onClick={()=>{void load(true)}}>{tr(loading?'正在加载更多…':'加载更多')}</button></div>}
    </ArkmeOverlayScrollArea>
  </section>
}

function TeamWorkspaceGroupRow({accountKey,target,selected}:{accountKey:string;target:Extract<TeamEntryTarget,{kind:'group'}>;selected:boolean}) {
  const actions=useTeamConversationEntryActions(accountKey,target),source=target.source
  const visiblePreview = source.privacyLocked === true ? '' : (source.latestPreview ?? '')
  const preview = visiblePreview || tr('代表团队参与群聊')
  const muted = !visiblePreview || isArkmeMutedPreviewText(visiblePreview)
  return <><button type="button" role="treeitem" aria-selected={selected} data-team-group-source-key={source.sourceKey} data-arkme-feedback="neutral" onContextMenu={actions.onContextMenu} style={{...styles.chatRow,...(selected?{background:arkmeTheme.active}:{}),...actions.rowStyle}} onClick={()=>{void actions.open(()=>arkmeUi.selectSource(source))}}>
    <span style={styles.sourceAvatarWrap}><ArkmeSourceAvatar kind="group" groupAvatar={source.groupAvatar} avatarRefs={source.avatarRefs} size={38}/>{source.unreadCount>0&&<span style={styles.mentionUnread}>{source.unreadCount>99?'99+':source.unreadCount}</span>}</span>
    <span data-arkme-conversation-content style={styles.chatContent}><span style={styles.chatTop}><span style={styles.entryName}>{source.displayName}</span><ArkmeTopicTagBadge label={tr(target.isOwner?'群主':'群聊')} truncate/><span style={{...styles.chatTime,marginLeft:'auto'}}>{conversationTimeLabel(source.activeAtMillis)}</span></span><span style={styles.chatBottom}><span style={styles.preview} data-arkme-preview-muted={muted ? 'true' : undefined}><ArkmeRichText text={preview} presentation="preview" emojiSize={20} /></span></span></span>
    {actions.pinned&&<ArkmePinnedCorner/>}{actions.feedback}
  </button>{actions.overlays}</>
}
