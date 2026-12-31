// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道图片 L1 首帧直出、柔和骨架与受控流控契约)
import {forwardRef,useCallback,useEffect,useRef,useState,useSyncExternalStore,type ImgHTMLAttributes} from 'react'
import {runArkmeBrowserMediaSlot} from '../sdk/browser-request-admission.js'
import {arkmeAuthStore} from './auth-store.js'
import {backgroundUiReads} from './background-read.js'
import {tr} from './locale.js'
import {mediaPresentationStore,teamGalleryThumbnailUrl} from './media-presentation-store.js'

function accountScope():string|undefined {
  const auth=arkmeAuthStore.getSnapshot().auth
  return auth?.status==='authenticated'?`${auth.environment}:${auth.userId}`:undefined
}
type ImageAttempt={identity:string;sequence:number}
type ImageCompletion={attempt:ImageAttempt;image?:HTMLImageElement;finish():void}

/** DOM admission with synchronous L1 thumbnail reuse. The existing Team URL still authorizes every byte read. */
export const TeamGalleryImage=forwardRef<HTMLImageElement,ImgHTMLAttributes<HTMLImageElement>&{
  src:string
  readScopeKey:string
  cacheKey?:string
  scopeKeys?:readonly string[]
  mimeType?:string
  onUnavailable():void
}>(function TeamGalleryImage({src,readScopeKey,cacheKey,scopeKeys,mimeType,onLoad,onError,onUnavailable,style,...props},forwardedRef){
  const target=useRef<HTMLSpanElement>(null)
  const scope=useSyncExternalStore(arkmeAuthStore.subscribe,accountScope,()=>undefined)
  const cachedEntry=useSyncExternalStore(
    useCallback(listener=>mediaPresentationStore.subscribe(scope,cacheKey,listener),[scope,cacheKey]),
    useCallback(()=>mediaPresentationStore.current(scope,cacheKey),[scope,cacheKey]),
    ()=>undefined,
  )
  const effectiveSrc=teamGalleryThumbnailUrl(src)
  const identity=JSON.stringify([readScopeKey,effectiveSrc])
  const [visibleFor,setVisibleFor]=useState<string>()
  const [admitted,setAdmitted]=useState<ImageAttempt>()
  const [loaded,setLoaded]=useState<ImageAttempt>()
  const sequence=useRef(0)
  const completion=useRef<ImageCompletion>()
  const unavailable=useRef(onUnavailable);unavailable.current=onUnavailable
  const latestScopeKeys=useRef(scopeKeys);latestScopeKeys.current=scopeKeys
  const activeFence=useRef<ReturnType<typeof mediaPresentationStore.captureFence>>()
  const attach=useCallback((element:HTMLImageElement|null)=>{
    if(element&&completion.current)completion.current.image=element
    if(typeof forwardedRef==='function')forwardedRef(element)
    else if(forwardedRef)forwardedRef.current=element
  },[forwardedRef])

  const attempt=admitted?.identity===identity?admitted:undefined
  const coldReady=attempt!==undefined&&loaded===attempt
  // Only render from L1 when not already displaying a completed cold <img> node
  // (avoids swapping an already-painted DOM node when post-load capture finishes).
  const useL1=!coldReady&&cachedEntry!==undefined

  useEffect(()=>{
    if(!useL1)return
    return mediaPresentationStore.retain(scope,cacheKey)
  },[useL1,scope,cacheKey,cachedEntry?.src])

  useEffect(()=>{
    if(useL1)return
    const element=target.current
    if(!element||!effectiveSrc.trim()||loaded?.identity===identity)return
    if(typeof IntersectionObserver!=='function'){setVisibleFor(identity);return}
    let disposed=false
    const observer=new IntersectionObserver(entries=>{
      if(!disposed)setVisibleFor(entries.some(entry=>entry.isIntersecting)?identity:undefined)
    },{rootMargin:'300px 0px'})
    observer.observe(element)
    return()=>{disposed=true;observer.disconnect()}
  },[identity,loaded,effectiveSrc,useL1])

  useEffect(()=>{
    if(useL1)return
    if(visibleFor!==identity||!effectiveSrc.trim())return
    const activeScope=accountScope()
    if(!activeScope)return
    const controller=new AbortController(),nextAttempt={identity,sequence:++sequence.current}
    const fence=cacheKey?mediaPresentationStore.captureFence(activeScope,latestScopeKeys.current??[],cacheKey):undefined
    activeFence.current=fence
    let disposed=false,ownCompletion:ImageCompletion|undefined
    const clear=()=>{
      ownCompletion?.image?.removeAttribute('src')
      if(completion.current===ownCompletion)completion.current=undefined
      setAdmitted(value=>value===nextAttempt?undefined:value)
      setLoaded(value=>value===nextAttempt?undefined:value)
    }
    const stopAuth=arkmeAuthStore.subscribe(()=>{if(accountScope()!==activeScope){controller.abort();clear()}})
    void backgroundUiReads.run({scope:activeScope,lane:'image',service:'team',signal:controller.signal,operation:signal=>
      runArkmeBrowserMediaSlot(signal,admittedSignal=>{
        const effectiveSignal=admittedSignal??signal
        effectiveSignal.throwIfAborted()
        if(accountScope()!==activeScope)throw new DOMException('Account changed','AbortError')
        return new Promise<void>((resolve,reject)=>{
          const abort=()=>{clear();reject(effectiveSignal.reason)}
          const finish=()=>{effectiveSignal.removeEventListener('abort',abort);resolve()}
          ownCompletion={attempt:nextAttempt,finish};completion.current=ownCompletion
          effectiveSignal.addEventListener('abort',abort,{once:true})
          setAdmitted(nextAttempt)
        })
      })
    }).catch(()=>{
      if(!disposed&&!controller.signal.aborted&&accountScope()===activeScope)unavailable.current()
    }).finally(()=>{if(completion.current===ownCompletion)completion.current=undefined})
    return()=>{disposed=true;controller.abort();stopAuth();clear()}
  },[identity,visibleFor,effectiveSrc,useL1,cacheKey])

  if(useL1&&cachedEntry){
    return <span ref={target} data-arkme-team-gallery-image data-arkme-image-cached="l1" style={{...style,position:'relative'}}>
      <img {...props} ref={attach} src={cachedEntry.src} loading="eager" decoding="async" style={style}
        onLoad={event=>{onLoad?.(event)}}
        onError={event=>{
          if(scope&&cacheKey)mediaPresentationStore.invalidateItem(scope,cacheKey)
          onError?.(event)
        }}/>
    </span>
  }

  // The stable placeholder owns visibility. Each admitted request gets its own
  // image node, so cancelled/late DOM events cannot complete a later permit.
  // Keep hidden loading images at foreground priority; React 18 forwards the lowercase attribute.
  return <span ref={target} data-arkme-team-gallery-image style={{...style,position:'relative'}}>
    {attempt&&<img {...props} key={attempt.sequence} ref={attach} src={effectiveSrc} loading="eager" {...{fetchpriority:'high'}}
      style={{...style,visibility:coldReady?style?.visibility:'hidden'}}
      onLoad={event=>{
        if(completion.current?.attempt!==attempt)return
        completion.current.finish()
        setLoaded(attempt)
        if(scope&&cacheKey){
          mediaPresentationStore.captureImageElement(scope,cacheKey,latestScopeKeys.current??[],event.currentTarget,{
            ...(mimeType?{mimeType}:{}),
            ...(activeFence.current?{fence:activeFence.current}:{}),
          })
        }
        onLoad?.(event)
      }}
      onError={event=>{if(completion.current?.attempt!==attempt)return;completion.current.finish();onError?.(event)}}/>}
    {!coldReady&&<span data-arkme-image-loading role="status" className="arkme-media-shimmer" aria-label={tr('图片加载中…')} style={{position:'absolute',inset:0,borderRadius:'inherit',pointerEvents:'none'}}/>}
  </span>
})
