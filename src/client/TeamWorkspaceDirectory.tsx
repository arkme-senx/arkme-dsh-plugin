// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：团队工作区群聊首屏置顶状态提示与群主标签)
// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道 Top-6 受控空闲预热契约)
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {ArrowLeft} from '@phosphor-icons/react/dist/icons/ArrowLeft'
import {EnvelopeSimple} from '@phosphor-icons/react/dist/icons/EnvelopeSimple'
import {GlobeHemisphereEast} from '@phosphor-icons/react/dist/icons/GlobeHemisphereEast'
import {UserPlus} from '@phosphor-icons/react/dist/icons/UserPlus'
import {arkmeMailMiniApp} from './mail-miniapp-controller.js'
import {WorldSubscriptionManager} from './WorldSubscriptions.js'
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
import { resolveSceneThemeTokens } from '../team-phase1-contract.js'
import { ArkmeTeamChannelAvatar } from './ArkmeTeamAvatar.js'
import { openTeamMessages,subscribeTeamMessageChanges,subscribeTeamWorkspaceChanges } from './team-messaging-events.js'
import {openTeamOutbound} from './team-outbound.js'
import {arkmeUi} from './ui-controller.js'
import {arkmeTheme} from './arkme-theme.js'
import {tr,useArkmeLocale} from './locale.js'
import {teamDirectoryPreferences,teamEntryHidden,teamEntryPinned,teamEntryKey,teamFolderEntryKey,useTeamDirectoryPreferences,type TeamEntryTarget} from './team-directory-preferences.js'
import {readTeamDirectory,subscribeTeamDirectory} from './team-conversation-directory.js'
import {openedTeamConversations} from './team-opened-conversations.js'
import {mergeTeamWorkspaceRows,teamWorkspaceTarget} from './team-workspace-rows.js'
import {TeamPreviewRetryScheduler} from './team-preview-retry.js'
import {warmTeamWorkspaceAvatars} from './team-avatar-image-runtime.js'
import {beginTeamWorkspaceAuthorityRead,commitTeamWorkspacePageAuthority,commitTeamWorkspacePinsAuthority,commitTeamWorkspaceSingleGroupAuthority,evictTeamWorkspaceCacheEntry,hasResolvedGroupAvatar,isTeamWorkspaceCacheFresh,isValidTeamWorkspacePage,markTeamWorkspaceCacheDirty,readTeamWorkspaceCache,subscribeTeamWorkspaceCache,teamWorkspaceCacheGeneration,updateTeamWorkspaceCacheInvites,type TeamWorkspaceCacheEntry} from './team-workspace-cache.js'
import {getTeamGroupReadVersion,isTeamWorkspaceAccessRevokedCode,needsTeamGroupScopeRevalidate,projectTeamWorkspaceEntry,shouldWorkspaceReloadForGroupEvent,shouldWorkspaceReloadForMessageEvent,subscribeTeamGroupReadState,teamGroupCanonicalKey,teamGroupScopeKey} from './team-group-read-sync.js'
import {TeamChannelPrewarmer} from './team-channel-prewarm.js'

/** One server cursor owns the mixed stream. Client rows are presentation only. */
export function TeamWorkspaceDirectory({accountKey,teamRef,channel:initialChannel,selectedKey,onBack}:{accountKey:string;teamRef:string;channel?:TeamChannel|undefined;selectedKey?:string|undefined;onBack():void}) {
  useArkmeLocale()
  const initialCached=useRef<TeamWorkspaceCacheEntry|null|undefined>(undefined)
  if(initialCached.current===undefined)initialCached.current=readTeamWorkspaceCache(accountKey,initialChannel?.jotmoId,teamRef)??null
  const [channel,setChannel]=useState(initialChannel),[rows,setRows]=useState<TeamWorkspaceEntry[]>(()=>initialCached.current?.rows??[]),[page,setPage]=useState<TeamWorkspacePage|undefined>(()=>initialCached.current?.page),[loading,setLoading]=useState(false),[error,setError]=useState(''),[pinRows,setPinRows]=useState<TeamWorkspaceEntry[]>(()=>initialCached.current?.pinRows??[]),[showRemoved,setShowRemoved]=useState(false)
  const [invites,setInvites]=useState<TeamGroupInvite[]>(()=>initialCached.current?.invites??[]),[inviteBusy,setInviteBusy]=useState(''),[subscriptionsOpen,setSubscriptionsOpen]=useState(false),[authorityRefreshEpoch,setAuthorityRefreshEpoch]=useState(0)
  const controller=useRef<AbortController>(),lifecycle=useRef<AbortController>(),refreshPending=useRef(false),singleGroupRevalidatingRef=useRef<Set<string>>(new Set()),latest=useRef<TeamWorkspacePage|undefined>(initialCached.current?.page),rowsRef=useRef<TeamWorkspaceEntry[]>(initialCached.current?.rows??[]),pinRowsRef=useRef<TeamWorkspaceEntry[]>(initialCached.current?.pinRows??[]),syncedAtRef=useRef<number>(initialCached.current?.fetchedAt??0),syncedRevisionRef=useRef<number>(initialCached.current?.revision??0),channelRef=useRef<TeamChannel|undefined>(initialChannel),scroll=useRef<HTMLDivElement>(null),sentinel=useRef<HTMLDivElement>(null),restored=useRef(false),lastScrolledSelectionRef=useRef<string|undefined>(undefined),groupAvatarRetryTimer=useRef<ReturnType<typeof setTimeout>>(),groupAvatarRetryAttempted=useRef(false)
  channelRef.current=channel
  pinRowsRef.current=pinRows
  const previewRetry=useRef<TeamPreviewRetryScheduler>()
  if(!previewRetry.current)previewRetry.current=new TeamPreviewRetryScheduler()
  const prewarmerRef=useRef<TeamChannelPrewarmer>()
  useEffect(()=>{
    const prewarmer=new TeamChannelPrewarmer()
    prewarmerRef.current=prewarmer
    const onEnvChange=()=>{prewarmer.noteEnvironmentChange()}
    window.addEventListener('online',onEnvChange)
    window.addEventListener('offline',onEnvChange)
    document.addEventListener('visibilitychange',onEnvChange)
    return()=>{
      window.removeEventListener('online',onEnvChange)
      window.removeEventListener('offline',onEnvChange)
      document.removeEventListener('visibilitychange',onEnvChange)
      prewarmer.dispose()
      if(prewarmerRef.current===prewarmer)prewarmerRef.current=undefined
    }
  },[])
  const scope=JSON.stringify([accountKey,channel?.jotmoId??teamRef])
  const preferences=useTeamDirectoryPreferences(accountKey)
  const privateDirectory=useSyncExternalStore(subscribeTeamDirectory,()=>readTeamDirectory(accountKey),()=>readTeamDirectory(accountKey))
  const teamReadVersion=useSyncExternalStore(subscribeTeamGroupReadState,getTeamGroupReadVersion,getTeamGroupReadVersion)
  const rawGroupSourceByKey=useMemo(()=>{
    const map=new Map<string,import('../types.js').ArkmeSourceItem>()
    for(const row of pinRows)if(row.kind==='group'&&row.source.sourceKey)map.set(row.source.sourceKey,row.source)
    for(const row of rows)if(row.kind==='group'&&row.source.sourceKey)map.set(row.source.sourceKey,row.source)
    return map
  },[rows,pinRows])
  const projectedRows=useMemo(
    ()=>rows.map(row=>projectTeamWorkspaceEntry(accountKey,row,{teamJotmoId:channel?.jotmoId,includeOptimistic:true})),
    [accountKey,rows,channel?.jotmoId,teamReadVersion],
  )
  const projectedPinRows=useMemo(
    ()=>pinRows.map(row=>projectTeamWorkspaceEntry(accountKey,row,{teamJotmoId:channel?.jotmoId,includeOptimistic:true})),
    [accountKey,pinRows,channel?.jotmoId,teamReadVersion],
  )
  const targetFor=(row:TeamWorkspaceEntry)=>teamWorkspaceTarget(row,channel)
  const allRows=mergeTeamWorkspaceRows({channel,rows:projectedRows,conversations:privateDirectory.items,opened:openedTeamConversations.read(accountKey),pinRows:projectedPinRows,hasPage:!!page,preferences,
    canPresent:target=>teamDirectoryPreferences.canPresentTarget(accountKey,target)})
  const visibleRows=allRows.filter(row=>!teamEntryHidden(preferences,targetFor(row))),removed=allRows.filter(row=>teamEntryHidden(preferences,targetFor(row)))
  const rowsMembershipSignature=useMemo(
    ()=>rows.map(row=>row.kind==='group'?`g:${row.entryKey}`:`c:${row.conversation.key}`).join('\u0000'),
    [rows],
  )
  const hasWorkspacePage=Boolean(page)
  const channelJotmoId=channel?.jotmoId
  const clearTeamWorkspaceView=useCallback(()=>{
    rowsRef.current=[];setRows([]);pinRowsRef.current=[];setPinRows([]);setInvites([]);latest.current=undefined;setPage(undefined)
  },[])
  useEffect(()=>{
    const currentChannel=channelRef.current
    if(!hasWorkspacePage||!currentChannel)return
    const request=new AbortController()
    const currentRows=rowsRef.current
    let token=beginTeamWorkspaceAuthorityRead(accountKey)
    void(async()=>{
      await teamDirectoryPreferences.hydrate(accountKey,true)
      await teamDirectoryPreferences.reconcileTargets(accountKey,currentRows.map(row=>teamWorkspaceTarget(row,currentChannel)),request.signal)
      request.signal.throwIfAborted()
      token=beginTeamWorkspaceAuthorityRead(accountKey)
      const pinEntries=teamDirectoryPreferences.workspacePinEntries(accountKey,teamFolderEntryKey(currentChannel),new Set(currentRows.map(r=>teamEntryKey(teamWorkspaceTarget(r,currentChannel)))))
      if(pinEntries.length===0){
        if(!request.signal.aborted){
          const committed=commitTeamWorkspacePinsAuthority({
            accountKey,jotmoId:currentChannel.jotmoId,teamRef,token,currentPinRows:pinRowsRef.current,outcome:{kind:'resolved',entries:[]},
          })
          if(committed.accepted){
            pinRowsRef.current=committed.pinRows
            setPinRows(current=>current.length===0&&committed.pinRows.length===0?current:committed.pinRows)
          }
        }
        return
      }
      const targets=pinEntries.map(item=>item.target)
      const requestedGroupEntryKeys=pinEntries.filter(item=>item.target.kind==='group').map(item=>item.key)
      const found:TeamWorkspaceEntry[]=[]
      for(let i=0;i<targets.length;i+=100) {
        const next=await callArkme<TeamWorkspacePage>('team.app.workspace.request',{expectedAccountKey:accountKey,request:{operation:'resolve-entries',teamRef,entries:targets.slice(i,i+100)}},request.signal)
        if(next.resetRequired){
          const resetError = Object.assign(new Error(tr('来源权限已变化，请刷新目录')), { body: { code: 'team-not_accessible' } })
          throw resetError
        }
        if(!next.complete)throw new Error(tr('来源权限已变化，请刷新目录'))
        found.push(...next.items)
      }
      request.signal.throwIfAborted()
      const committed=commitTeamWorkspacePinsAuthority({
        accountKey,jotmoId:currentChannel.jotmoId,teamRef,token,currentPinRows:pinRowsRef.current,currentRows:rowsRef.current,
        requestedGroupEntryKeys,outcome:{kind:'resolved',entries:found},
      })
      if(!committed.accepted)return
      pinRowsRef.current=committed.pinRows
      setPinRows(committed.pinRows)
      if(committed.rowsChanged&&committed.rows){
        rowsRef.current=committed.rows
        setRows(committed.rows)
        if(latest.current){
          const updatedPage={...latest.current,items:committed.rows}
          latest.current=updatedPage
          setPage(updatedPage)
        }
      }
      if(committed.cacheRevision!==undefined&&committed.cacheRevision>syncedRevisionRef.current)syncedRevisionRef.current=committed.cacheRevision
    })().catch((e)=>{
      if(request.signal.aborted)return
      const code = (e as { body?: { code?: string } })?.body?.code
      const committed=commitTeamWorkspacePinsAuthority({
        accountKey,jotmoId:currentChannel.jotmoId,teamRef,token,currentPinRows:pinRowsRef.current,
        outcome:isTeamWorkspaceAccessRevokedCode(code)?{kind:'team_revoked'}:{kind:'transient_incomplete'},
      })
      if(!committed.accepted)return
      if(committed.teamRevoked){
        clearTeamWorkspaceView()
      } else {
        pinRowsRef.current=committed.pinRows
        setPinRows(committed.pinRows)
      }
    })
    return()=>request.abort()
  },[accountKey,teamRef,hasWorkspacePage,rowsMembershipSignature,channelJotmoId,authorityRefreshEpoch,clearTeamWorkspaceView])
  const load=useCallback(async(more=false):Promise<void>=>{
    const life=lifecycle.current
    if(!life||life.signal.aborted)return
    // A head invalidation supersedes paging; repeated hints need only one read.
    if(controller.current){if(!more)refreshPending.current=true;return}
    const previous=latest.current
    if(more&&(!previous?.hasMore||!previous.complete))return
    const request=new AbortController();controller.current=request;refreshPending.current=false;if(!more)previewRetry.current?.cancel();setLoading(true);setError('')
    const token=beginTeamWorkspaceAuthorityRead(accountKey)
    try {
      const next=await callArkme<TeamWorkspacePage>('team.app.workspace',{expectedAccountKey:accountKey,teamRef,...(more?{cursor:previous!.nextCursor}:{})},request.signal)
      if(request.signal.aborted)return
      if(!isValidTeamWorkspacePage(next)||more&&next.complete&&next.hasMore&&next.nextCursor===previous?.nextCursor)throw new Error(tr('团队目录分页异常，请重试'))
      // Never delete previously authorized cached group rows on an incomplete background response
      // where the groups source is transiently unavailable (keep them visible alongside the alert/retry strip).
      const preserveCachedGroups=!more&&!next.complete&&!next.resetRequired&&Array.isArray(next.unavailableSources)&&next.unavailableSources.includes('groups')
      const supersededByNewerInvalidation=!more&&!next.resetRequired&&teamWorkspaceCacheGeneration(accountKey)!==token.startGen&&refreshPending.current&&rowsRef.current.length>0
      const committed=commitTeamWorkspacePageAuthority({
        accountKey,
        jotmoId:channelRef.current?.jotmoId,
        teamRef,
        token,
        page:next,
        existingRows:rowsRef.current,
        mergeWithExisting:more&&!next.resetRequired,
        preserveExistingGroupsOnGap:preserveCachedGroups,
        source:'foreground',
        supersededByNewerInvalidation,
      })
      if(committed.teamRevoked){
        if(next.resetRequired){
          latest.current=committed.page;setPage(committed.page)
          rowsRef.current=[];setRows([]);pinRowsRef.current=[];setPinRows([])
        }else{
          clearTeamWorkspaceView()
        }
      } else if(committed.accepted){
        latest.current=committed.page;setPage(committed.page)
        rowsRef.current=committed.rows
        setRows(committed.rows)
        warmTeamWorkspaceAvatars(accountKey,committed.rows)
        if(!more)setAuthorityRefreshEpoch(v=>v+1)
        if(committed.cacheWritten){
          syncedAtRef.current=Date.now()
          if(committed.cacheRevision!==undefined)syncedRevisionRef.current=committed.cacheRevision
        }
      }
      if(!more&&committed.accepted&&!committed.teamRevoked){
        const customerConversations=committed.rows.filter((row):row is Extract<TeamWorkspaceEntry,{kind:'customer'}>=>row.kind==='customer').map(row=>row.conversation)
        previewRetry.current?.reconcile(customerConversations,()=>{void load(false)})
        const missingGroupAvatar=!next.resetRequired&&next.complete&&committed.rows.some(row=>row.kind==='group'&&!hasResolvedGroupAvatar(row.source))
        if(missingGroupAvatar&&!groupAvatarRetryAttempted.current&&groupAvatarRetryTimer.current===undefined){
          groupAvatarRetryAttempted.current=true
          groupAvatarRetryTimer.current=setTimeout(()=>{
            groupAvatarRetryTimer.current=undefined
            if(!lifecycle.current?.signal.aborted)void load(false)
          },3_000)
        } else if(!missingGroupAvatar&&groupAvatarRetryTimer.current!==undefined){
          clearTimeout(groupAvatarRetryTimer.current)
          groupAvatarRetryTimer.current=undefined
        }
      }
    } catch(e) {
      if(request.signal.aborted)return
      setError(e instanceof Error?e.message:tr('团队目录暂时无法加载'))
      if(isTeamWorkspaceAccessRevokedCode((e as {body?:{code?:string}})?.body?.code)){
        evictTeamWorkspaceCacheEntry(accountKey,channelRef.current?.jotmoId,teamRef)
        clearTeamWorkspaceView()
      }
    } finally {
      if(controller.current===request){
        controller.current=undefined
        if(!life.signal.aborted){setLoading(false);if(refreshPending.current)void load()}
      }
    }
  },[accountKey,teamRef,clearTeamWorkspaceView])
  const loadInvites=useCallback(async(signal?:AbortSignal)=>{
    try {
      const next=await callArkme<TeamGroupPage<TeamGroupInvite>>('team.app.group.invites',{expectedAccountKey:accountKey,teamRef,limit:20},signal)
      if(!signal?.aborted && Array.isArray(next.items)){setInvites(next.items);updateTeamWorkspaceCacheInvites(accountKey,channelRef.current?.jotmoId,teamRef,next.items)}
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
      setInvites(curr=>{const updated=curr.filter(item=>item.key!==invite.key);updateTeamWorkspaceCacheInvites(accountKey,channelRef.current?.jotmoId,teamRef,updated);return updated})
      if(accept){markTeamWorkspaceCacheDirty(accountKey);void load()}
    } catch(e) { setError(e instanceof Error?e.message:tr('处理团队入群邀请失败')) }
    finally { setInviteBusy('') }
  }
  const mountedKeyRef=useRef(`${accountKey}\u0000${teamRef}`)
  useEffect(()=>{if(initialChannel)setChannel(initialChannel)},[initialChannel])
  // Keep lightweight cache subscription & opportunistic hydration decoupled from the main
  // data-fetching effect so async `team.app.channel` resolution never aborts an in-flight `load()`.
  useEffect(()=>{
    let disposed=false
    const cached=readTeamWorkspaceCache(accountKey,channel?.jotmoId,teamRef)
    if(cached&&!latest.current){
      latest.current=cached.page;rowsRef.current=cached.rows;pinRowsRef.current=cached.pinRows;syncedAtRef.current=cached.fetchedAt;syncedRevisionRef.current=cached.revision;setPage(cached.page);setRows(cached.rows);setPinRows(cached.pinRows);setInvites(cached.invites)
      warmTeamWorkspaceAvatars(accountKey,cached.rows)
    } else if (rowsRef.current.length > 0) {
      warmTeamWorkspaceAvatars(accountKey,rowsRef.current)
    }
    const stopCache=subscribeTeamWorkspaceCache(accountKey,channel?.jotmoId,teamRef,()=>{
      if(disposed)return
      const synced=readTeamWorkspaceCache(accountKey,channel?.jotmoId,teamRef)
      if(!synced)return
      // Never let a first-page background prewarm or a shorter stale cache snapshot overwrite an already-loaded multi-page foreground directory.
      if(synced.source==='prewarm'&&latest.current)return
      if(latest.current&&!synced.page.resetRequired&&synced.rows.length<rowsRef.current.length)return
      if(!latest.current||synced.fetchedAt>syncedAtRef.current||synced.revision>syncedRevisionRef.current){
        latest.current=synced.page;rowsRef.current=synced.rows;pinRowsRef.current=synced.pinRows;syncedAtRef.current=synced.fetchedAt;syncedRevisionRef.current=synced.revision;setPage(synced.page);setRows(synced.rows);setPinRows(synced.pinRows)
      }
    })
    return()=>{disposed=true;stopCache()}
  },[accountKey,teamRef,channel?.jotmoId])
  useEffect(()=>{
    // The parent key owns account/team state; rotating sealed refs only refresh rows.
    const life=new AbortController();lifecycle.current=life;refreshPending.current=false;groupAvatarRetryAttempted.current=false
    if(groupAvatarRetryTimer.current!==undefined){clearTimeout(groupAvatarRetryTimer.current);groupAvatarRetryTimer.current=undefined}
    const nextMountKey=`${accountKey}\u0000${teamRef}`
    if(mountedKeyRef.current!==nextMountKey){
      mountedKeyRef.current=nextMountKey
      const nextCached=readTeamWorkspaceCache(accountKey,channelRef.current?.jotmoId,teamRef)
      if(nextCached){
        latest.current=nextCached.page;rowsRef.current=nextCached.rows;pinRowsRef.current=nextCached.pinRows;syncedAtRef.current=nextCached.fetchedAt;syncedRevisionRef.current=nextCached.revision
        setPage(nextCached.page);setRows(nextCached.rows);setPinRows(nextCached.pinRows);setInvites(nextCached.invites)
      } else {
        latest.current=undefined;rowsRef.current=[];pinRowsRef.current=[];syncedAtRef.current=0;syncedRevisionRef.current=0
        setPage(undefined);setRows([]);setPinRows([]);setInvites([])
      }
      restored.current=false
      lastScrolledSelectionRef.current=undefined
    }
    if(!initialChannel)void callArkme<TeamChannel>('team.app.channel',{expectedAccountKey:accountKey,teamRef},life.signal).then(value=>{if(!life.signal.aborted){setChannel(value);arkmeUi.resolveTeamDirectory(teamRef,value)}}).catch(e=>{if(!life.signal.aborted)setError(e instanceof Error?e.message:tr('团队暂不可用'))})
    const cached=readTeamWorkspaceCache(accountKey,channelRef.current?.jotmoId,teamRef)
    if(!isTeamWorkspaceCacheFresh(cached,teamRef)) {
      void load()
    } else if (channelRef.current?.jotmoId && cached) {
      const teamConvs = readTeamDirectory(accountKey).items.filter(c => c.side === 'team' && c.channel.jotmoId === channelRef.current!.jotmoId)
      const hasNewerConv = teamConvs.some(c => Math.max(c.updatedAt, c.worldAlertAt ?? 0) > cached.fetchedAt)
      if (hasNewerConv) {
        markTeamWorkspaceCacheDirty(accountKey)
        void load()
      }
    }
    void loadInvites(life.signal)
    const currentTeamGroupCanonicalKeys=()=>{
      const keys=new Set<string>()
      for(const row of rowsRef.current)if(row.kind==='group')keys.add(teamGroupCanonicalKey(row.source))
      for(const row of pinRowsRef.current)if(row.kind==='group')keys.add(teamGroupCanonicalKey(row.source))
      const jotmoId=channelRef.current?.jotmoId
      if(jotmoId){
        const folder=readTeamDirectory(accountKey).workspaceFolders?.find(item=>item.channel.jotmoId===jotmoId)
        if(folder)for(const group of folder.groups)if(group.sourceKey)keys.add(group.sourceKey)
      }
      return keys
    }
    const stop=subscribeTeamMessageChanges((account,receiptOnly,change)=>{
      if(account!==accountKey)return
      const currentTeamConversationKeys=new Set<string>()
      for(const row of rowsRef.current)if(row.kind==='customer')currentTeamConversationKeys.add(row.conversation.key)
      for(const row of pinRowsRef.current)if(row.kind==='customer')currentTeamConversationKeys.add(row.conversation.key)
      const knownOtherConversationKeys=new Set<string>()
      const currentJotmoId=channelRef.current?.jotmoId
      for(const conv of readTeamDirectory(accountKey).items){
        if(currentJotmoId&&conv.side==='team'&&conv.channel.jotmoId===currentJotmoId)currentTeamConversationKeys.add(conv.key)
        else if(currentJotmoId)knownOtherConversationKeys.add(conv.key)
      }
      const decision=shouldWorkspaceReloadForMessageEvent({
        receiptOnly,
        conversationKeys:change?.conversationKeys,
        currentTeamConversationKeys,
        knownOtherConversationKeys,
      })
      if(!decision.reloadWorkspace)return
      markTeamWorkspaceCacheDirty(accountKey)
      void load()
      if(decision.reloadInvites)void loadInvites(life.signal)
    })
    const stopWorkspace=subscribeTeamWorkspaceChanges((account,canonicalGroupKey,changeKind)=>{
      if(account!==accountKey)return
      if(changeKind==='read'){
        // Never discard loaded multi-page rows or yank scroll on read cursor updates.
        // In-place SSOT overlay already reflects local/covered reads; only run a single-entry
        // `resolve-entries` revalidation when this team's scope needs authoritative unread/mention counts.
        if(!canonicalGroupKey||!latest.current)return
        const matchedRow=rowsRef.current.find(row=>row.kind==='group'&&teamGroupCanonicalKey(row.source)===canonicalGroupKey)
          ??pinRowsRef.current.find(row=>row.kind==='group'&&teamGroupCanonicalKey(row.source)===canonicalGroupKey)
        if(!matchedRow||matchedRow.kind!=='group')return
        const scopeKey=teamGroupScopeKey(channelRef.current?.jotmoId??matchedRow.source.teamWorkspace?.jotmoId,matchedRow.source.sourceKey)
        if(!needsTeamGroupScopeRevalidate(accountKey,canonicalGroupKey,scopeKey))return
        if(singleGroupRevalidatingRef.current.has(canonicalGroupKey))return
        singleGroupRevalidatingRef.current.add(canonicalGroupKey)
        const token=beginTeamWorkspaceAuthorityRead(accountKey)
        const applyCommitted=(outcome:{kind:'resolved';entry?:TeamWorkspaceEntry|undefined}|{kind:'revoked';teamWide?:boolean|undefined}|{kind:'transient_incomplete'})=>{
          const committed=commitTeamWorkspaceSingleGroupAuthority({
            accountKey,jotmoId:channelRef.current?.jotmoId,teamRef,groupEntryKey:matchedRow.entryKey,canonicalGroupKey,token,
            currentRows:rowsRef.current,currentPinRows:pinRowsRef.current,outcome,
          })
          if(!committed.accepted)return false
          if(committed.teamRevoked){
            clearTeamWorkspaceView()
            return true
          }
          if(committed.rowsChanged){
            rowsRef.current=committed.rows
            setRows(committed.rows)
            if(latest.current){
              const updatedPage={...latest.current,items:committed.rows}
              latest.current=updatedPage
              setPage(updatedPage)
            }
          }
          if(committed.pinsChanged){
            pinRowsRef.current=committed.pinRows
            setPinRows(committed.pinRows)
          }
          if(committed.cacheRevision!==undefined&&committed.cacheRevision>syncedRevisionRef.current){
            syncedRevisionRef.current=committed.cacheRevision
          }
          return false
        }
        void callArkme<TeamWorkspacePage>('team.app.workspace.request',{
          expectedAccountKey:accountKey,
          request:{operation:'resolve-entries',teamRef,entries:[{kind:'group',ref:matchedRow.entryRef}]},
        },life.signal).then(next=>{
          if(life.signal.aborted)return
          if(next.resetRequired){
            if(applyCommitted({kind:'revoked',teamWide:true}))void load()
            return
          }
          if(!next.complete){
            applyCommitted({kind:'transient_incomplete'})
            return
          }
          const resolved=next.items.find(item=>item.kind==='group'&&(item.entryKey===matchedRow.entryKey||teamGroupCanonicalKey(item.source)===canonicalGroupKey))
          applyCommitted({kind:'resolved',entry:resolved})
        }).catch((e)=>{
          if(life.signal.aborted)return
          const code=(e as {body?:{code?:string}})?.body?.code
          if(isTeamWorkspaceAccessRevokedCode(code)){
            const teamWide=typeof code==='string'&&/team-(not_accessible|account-changed)|login-/.test(code)
            applyCommitted({kind:'revoked',teamWide})
          }else{
            applyCommitted({kind:'transient_incomplete'})
          }
        }).finally(()=>{
          singleGroupRevalidatingRef.current.delete(canonicalGroupKey)
        })
        return
      }
      const decision=shouldWorkspaceReloadForGroupEvent({
        canonicalGroupKey,
        changeKind,
        hasPage:latest.current!==undefined,
        currentTeamGroupCanonicalKeys:currentTeamGroupCanonicalKeys(),
      })
      if(!decision.reloadWorkspace)return
      markTeamWorkspaceCacheDirty(accountKey,canonicalGroupKey)
      void load()
      if(decision.reloadInvites)void loadInvites(life.signal)
    })
    const focus=()=>{void load();void loadInvites(life.signal)},timer=setInterval(()=>{if(document.visibilityState==='visible')void load()},60_000)
    window.addEventListener('focus',focus)
    return()=>{life.abort();controller.current?.abort();controller.current=undefined;refreshPending.current=false;singleGroupRevalidatingRef.current.clear();if(groupAvatarRetryTimer.current!==undefined){clearTimeout(groupAvatarRetryTimer.current);groupAvatarRetryTimer.current=undefined};previewRetry.current?.reset();stop();stopWorkspace();clearInterval(timer);window.removeEventListener('focus',focus)}
  },[accountKey,teamRef,load,loadInvites,clearTeamWorkspaceView])
  useLayoutEffect(()=>{
    if((!page&&!allRows.length)||!channel||restored.current||!scroll.current)return
    scroll.current.scrollTop=arkmeUi.readTeamDirectoryScroll(scope);restored.current=true
  },[page,scope,allRows.length])
  useLayoutEffect(()=>{
    if(!selectedKey||!scroll.current||!channel){
      lastScrolledSelectionRef.current=undefined
      return
    }
    const selectionToken=`${scope}\u0000${selectedKey}`
    if(lastScrolledSelectionRef.current===selectionToken)return
    const selected=[...scroll.current.querySelectorAll<HTMLElement>('[data-team-conversation-key],[data-team-group-source-key]')]
      .find(row=>(row.dataset.teamConversationKey??row.dataset.teamGroupSourceKey)===selectedKey)
    if(!selected)return
    lastScrolledSelectionRef.current=selectionToken
    const container=scroll.current.getBoundingClientRect(),row=selected.getBoundingClientRect()
    if(row.top<container.top)scroll.current.scrollTop-=container.top-row.top
    else if(row.bottom>container.bottom)scroll.current.scrollTop+=row.bottom-container.bottom
  },[scope,selectedKey,channel,visibleRows.length])
  useEffect(()=>{
    prewarmerRef.current?.setScope(accountKey,channel?.jotmoId??teamRef)
  },[accountKey,channel?.jotmoId,teamRef])
  useEffect(()=>{
    prewarmerRef.current?.noteForegroundActivity(selectedKey ?? '')
  },[selectedKey])
  useEffect(()=>{
    prewarmerRef.current?.setRows(visibleRows)
  },[visibleRows])
  useEffect(()=>{
    if(!page?.hasMore||!page.complete||loading||error||!sentinel.current||!scroll.current||typeof IntersectionObserver==='undefined')return
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))void load(true)},{root:scroll.current,rootMargin:'160px'})
    observer.observe(sentinel.current);return()=>observer.disconnect()
  },[page,loading,error,load])
  return <section aria-label={tr('团队会话列表')} style={{width:'100%',height:'100%',minHeight:0,display:'flex',flexDirection:'column',color:arkmeTheme.text,background:arkmeTheme.base}}>
    <header data-arkme-window-drag-region="conversation" style={{minHeight:64,flex:'none',display:'flex',alignItems:'center',gap:8,padding:'0 16px',boxSizing:'border-box'}}>
      <button type="button" data-arkme-feedback="neutral" aria-label={tr('返回 Arkme 会话列表')} onClick={onBack} style={{width:30,height:30,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}}><ArrowLeft size={20}/></button>
      <h2 style={{fontSize:15,lineHeight:'24px',fontWeight:500,margin:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{channel?.name??tr('团队对话')}</h2>
      <button type="button" data-arkme-feedback="neutral" data-team-workspace-open-mail={channel?.jotmoId} aria-label={tr('团队邮箱')} title={tr('团队邮箱')} disabled={!channel} style={{marginLeft:'auto',width:32,height:32,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}} onClick={()=>{if(channel)arkmeMailMiniApp.open({route:'team-settings',team_ref:channel.teamRef})}}><EnvelopeSimple size={20}/></button>
      <button type="button" data-arkme-feedback="neutral" aria-label={tr('团队订阅')} title={tr('团队订阅')} disabled={!channel} style={{width:32,height:32,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}} onClick={()=>setSubscriptionsOpen(true)}><GlobeHemisphereEast size={20}/></button>
      <button type="button" data-arkme-feedback="neutral" aria-label={tr('联系用户')} disabled={!channel} style={{width:32,height:32,display:'grid',placeItems:'center',padding:0,border:0,borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}} onClick={()=>openTeamOutbound({accountKey,teamJotmoId:channel?.jotmoId})}><UserPlus size={20}/></button>
    </header>
    {channel&&<div style={{padding:'0 12px 8px',flex:'none'}}>
      <button
        type="button"
        data-team-workspace-open-space={channel.jotmoId}
        onClick={()=>arkmeUi.showTeamHub({tab:'space',teamJotmoId:channel.jotmoId})}
        style={{
          width:'100%',height:30,padding:'0 10px',borderRadius:8,
          border:`1px solid ${resolveSceneThemeTokens().borderHex}`,
          background:resolveSceneThemeTokens().surfaceHex,
          color:'#1E40AF',fontSize:12,fontWeight:600,
          display:'flex',alignItems:'center',justifyContent:'space-between',gap:6,cursor:'pointer',
        }}
      >
        <span>{tr('进入团队空间')}</span>
        <span style={{fontSize:10.5,opacity:0.8}}>{tr('小程序 · 文档 · 推荐')}</span>
      </button>
    </div>}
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
          ?<TeamConversationRow key={teamEntryKey(target)} accountKey={accountKey} conversation={target.conversation} showTeamName={false} selected={selectedKey===target.conversation.key} role="treeitem" onClick={()=>{prewarmerRef.current?.noteForegroundActivity(target.conversation.key);openTeamMessages({kind:'conversation',conversation:target.conversation})}}/>
          :target.kind==='group'?<TeamWorkspaceGroupRow key={target.entryKey} accountKey={accountKey} target={target} authoritativeSource={rawGroupSourceByKey.get(target.source.sourceKey??'')??target.source} selected={selectedKey===target.source.sourceKey} onSelectStart={()=>prewarmerRef.current?.noteForegroundActivity(target.source.sourceKey ?? target.source.sourceRef)}/>:null)}
      </TeamEntryRemovalList></div>
      {!!removed.length&&<div><button type="button" style={{border:0,padding:'8px 12px',background:'transparent',color:arkmeTheme.secondary,fontSize:12,cursor:'pointer'}} onClick={()=>setShowRemoved(v=>!v)}>{tr(showRemoved?'收起已移除对话':`查看已移除对话 (${removed.length})`)}</button>
        {showRemoved&&removed.map(row=>row.kind==='customer'?<TeamConversationRow key={row.key} accountKey={accountKey} conversation={row.conversation} showTeamName={false} onClick={()=>openTeamMessages({kind:'conversation',conversation:row.conversation})}/>:<TeamWorkspaceGroupRow key={row.key} accountKey={accountKey} target={targetFor(row) as Extract<TeamEntryTarget,{kind:'group'}>} authoritativeSource={rawGroupSourceByKey.get(row.source.sourceKey??'')??row.source} selected={false}/>)}</div>}
      {(!page&&loading&&!visibleRows.length)&&<p className="team-empty" role="status">{tr('正在加载团队对话…')}</p>}
      {page?.complete&&!visibleRows.length&&!page.hasMore&&!error&&<p className="team-empty">{tr('还没有团队对话')}</p>}
      {page?.hasMore&&page.complete&&<div ref={sentinel} style={{minHeight:28,textAlign:'center',fontSize:12,color:arkmeTheme.secondary}}><button type="button" disabled={loading} onClick={()=>{void load(true)}}>{tr(loading?'正在加载更多…':'加载更多')}</button></div>}
    </ArkmeOverlayScrollArea>
    {subscriptionsOpen&&channel&&<WorldSubscriptionManager account={accountKey} initialTeam={channel.jotmoId} initialTab="team-following" onClose={()=>setSubscriptionsOpen(false)}/>}
  </section>
}

function TeamWorkspaceGroupRow({accountKey,target,authoritativeSource,selected,onSelectStart}:{accountKey:string;target:Extract<TeamEntryTarget,{kind:'group'}>;authoritativeSource:import('../types.js').ArkmeSourceItem;selected:boolean;onSelectStart?:()=>void}) {
  const actions=useTeamConversationEntryActions(accountKey,target),source=target.source
  const visiblePreview = source.privacyLocked === true ? '' : (source.latestPreview ?? '')
  const preview = visiblePreview || tr('代表团队参与群聊')
  const muted = !visiblePreview || isArkmeMutedPreviewText(visiblePreview)
  return <><button type="button" role="treeitem" aria-selected={selected} data-team-group-source-key={source.sourceKey} data-arkme-feedback="neutral" onContextMenu={actions.onContextMenu} style={{...styles.chatRow,...(selected?{background:arkmeTheme.active}:{}),...actions.rowStyle}} onClick={()=>{onSelectStart?.();void actions.open(()=>arkmeUi.selectSource(authoritativeSource))}}>
    <span style={styles.sourceAvatarWrap}><ArkmeSourceAvatar kind="group" groupAvatar={source.groupAvatar} avatarRefs={source.avatarRefs} size={38}/>{source.unreadCount>0&&<span style={styles.mentionUnread}>{source.unreadCount>99?'99+':source.unreadCount}</span>}</span>
    <span data-arkme-conversation-content style={styles.chatContent}><span style={styles.chatTop}><span style={styles.entryName}>{source.displayName}</span><ArkmeTopicTagBadge label={tr(target.isOwner?'群主':'群聊')} truncate/><span style={{...styles.chatTime,marginLeft:'auto'}}>{conversationTimeLabel(source.activeAtMillis)}</span></span><span style={styles.chatBottom}><span style={styles.preview} data-arkme-preview-muted={muted ? 'true' : undefined}><ArkmeRichText text={preview} presentation="preview" emojiSize={20} /></span></span></span>
    {actions.pinned&&<ArkmePinnedCorner/>}{actions.feedback}
  </button>{actions.overlays}</>
}
