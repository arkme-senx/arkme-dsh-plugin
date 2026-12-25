// @vitest-environment jsdom
import {StrictMode,act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {TeamMessageContent} from '../src/client/TeamMessageContent.js'
import {ArkmeMediaPreview,ArkmeMessageContent} from '../src/client/ArkmeRichContent.js'
import {ArkmeStickerMedia} from '../src/client/ArkmeStickerMedia.js'
import {AttachmentPreviewImages} from '../src/client/attachment-preview-window.js'
import {backgroundUiReads} from '../src/client/background-read.js'
import {arkmeAuthStore} from '../src/client/auth-store.js'
import {runArkmeBrowserRequest} from '../src/sdk/browser-request-admission.js'
import type {TeamMessage} from '../src/team-app-contract.js'
vi.mock('../src/client/api.js',()=>({callArkme:vi.fn()}))
const message:TeamMessage={key:'message',ref:'message-ref',seq:1,revision:1,side:'team',sender:{nickname:'Synthetic'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:3,contentStatus:'available',media:['a','b','c','d'].map(key=>({key,ref:key,url:`/authorized-${key}`,name:`${key}.png`,mimeType:'image/png',size:1,kind:1}))}
let host:HTMLDivElement,root:Root
const observers=new Set<{element?:Element;elements:Set<Element>;callback:IntersectionObserverCallback;options?:IntersectionObserverInit}>()
beforeEach(()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 vi.stubGlobal('IntersectionObserver',class {
  element?:Element
  elements=new Set<Element>()
  constructor(public callback:IntersectionObserverCallback,public options?:IntersectionObserverInit){observers.add(this)}
  observe(element:Element){this.element=element;this.elements.add(element)}
  unobserve(element:Element){this.elements.delete(element);if(this.element===element)this.element=[...this.elements].at(-1)}
  disconnect(){this.elements.clear();this.element=undefined;observers.delete(this)}
 })
 arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:42})
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(async()=>{await act(async()=>root.unmount());host.remove();observers.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
async function render(value=message){await act(async()=>root.render(<TeamMessageContent message={value} conversationRef="conversation-ref" conversationKey="conversation"/>))}
async function visible(){await act(async()=>{for(const observer of [...observers])observer.callback([{target:observer.element,isIntersecting:true}] as IntersectionObserverEntry[],{} as IntersectionObserver)})}
const images=()=>[...host.querySelectorAll<HTMLImageElement>('img')]
const admitted=()=>images().filter(image=>image.hasAttribute('src'))
async function load(image:HTMLImageElement){Object.defineProperties(image,{naturalWidth:{configurable:true,value:800},naturalHeight:{configurable:true,value:600}});await act(async()=>image.dispatchEvent(new Event('load')))}

it('admits only visible Team images and holds the shared budget until load or error',async()=>{
 await render();expect(images()).toHaveLength(0);expect(host.querySelectorAll('[data-arkme-image-loading]')).toHaveLength(4)
 await visible();expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png'])
 expect(admitted().every(image=>image.getAttribute('loading')==='eager')).toBe(true)
 await load(admitted()[0]!);expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png','c.png'])
 await act(async()=>admitted().find(image=>image.alt==='b.png')!.dispatchEvent(new Event('error')))
 expect(admitted().map(image=>image.alt)).toEqual(['a.png','c.png','d.png'])
 expect(host.textContent).toContain('重试')
})

it('loads at most two images independently while background JSON occupies both of its permits',async()=>{
 const releases:Array<()=>void>=[]
 const jobs=[0,1].map(()=>backgroundUiReads.run({scope:'test:42',lane:'background-read',service:'other',operation:()=>new Promise<void>(resolve=>releases.push(resolve))}))
 try{
  await act(async()=>Promise.resolve());expect(releases).toHaveLength(2)
  await render();expect(admitted()).toHaveLength(0)
  await visible();expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png'])
  await act(async()=>releases[0]!());expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png'])
  await load(admitted()[0]!);expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png','c.png'])
 }finally{await act(async()=>{releases.forEach(release=>release());await Promise.all(jobs)})}
})

it('observes a bounded 300px vertical near-viewport window before borrowing image permits',async()=>{
 await render();expect(admitted()).toHaveLength(0)
 expect(observers.size).toBe(4)
 expect([...observers].every(observer=>observer.options?.rootMargin==='300px 0px')).toBe(true)
 await visible();expect(admitted()).toHaveLength(2)
})

it('does not introduce a rate limit or delay loaded pixels after React handles the load event',async()=>{
 vi.useFakeTimers()
 try{
  const media=Array.from({length:16},(_,index)=>({...message.media[0]!,key:`image-${index}`,ref:`image-${index}`,url:`/synthetic-${index}`,name:`${index}.png`}))
  await render({...message,media});const observerAt=Date.now();await visible()
  expect(admitted()).toHaveLength(2);expect(Date.now()-observerAt).toBe(0)
  for(let index=0;index<media.length;index++){
   const current=admitted().find(image=>image.style.visibility==='hidden')!
   expect(current).toBeDefined();const callbackAt=Date.now();await load(current)
   expect(current.style.visibility).not.toBe('hidden');expect(Date.now()-callbackAt).toBe(0)
  }
  expect(admitted()).toHaveLength(16);expect(vi.getTimerCount()).toBe(0)
 }finally{vi.useRealTimers()}
})

it('releases active reads and removes queued work when the gallery unmounts',async()=>{
 await render();await visible();expect(admitted()).toHaveLength(2)
 const old=images();await act(async()=>root.render(null))
 expect(old.every(image=>!image.hasAttribute('src'))).toBe(true)
 const work=vi.fn(async()=>{})
 await backgroundUiReads.run({scope:'test:42',lane:'image',service:'team',operation:work})
 expect(work).toHaveBeenCalledTimes(1)
 expect(host.querySelector('img')).toBeNull()
})

it('does not restart loaded URLs when equivalent authorized message refs rotate',async()=>{
 await render();await visible();const first=admitted()[0]!;await load(first)
 const remove=vi.spyOn(first,'removeAttribute')
 await render({...message,ref:'new-message-ref',media:message.media.map(media=>({...media,ref:`new-${media.ref}`,url:`/new-${media.key}`}))})
 expect(images()[0]).toBe(first);expect(first.getAttribute('src')).toBe('/authorized-a')
 expect(remove).not.toHaveBeenCalledWith('src')
 expect(admitted()).toHaveLength(3)
})

it('aborts old-account active and queued reads before a new account uses the budget',async()=>{
 await render();await visible();const old=images()
 await act(async()=>arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:7}))
 expect(old.every(image=>!image.hasAttribute('src'))).toBe(true)
 const work=vi.fn(async()=>{})
 await backgroundUiReads.run({scope:'test:7',lane:'image',service:'team',operation:work})
 expect(work).toHaveBeenCalledTimes(1)
})

it('falls back to bounded eager reads when IntersectionObserver is unavailable',async()=>{
 vi.stubGlobal('IntersectionObserver',undefined)
 await render();expect(admitted()).toHaveLength(2)
 expect(admitted().every(image=>image.getAttribute('loading')==='eager')).toBe(true)
})

it('admits ordinary conversation /arkme-self/api/media images through the shared 2-slot browser image lane and never starves sends or localFast',async()=>{
 await act(async()=>root.render(<ArkmeMessageContent item={{itemUid:'ordinary',status:1,isMe:false,senderName:'Synthetic',sendAtMillis:1,title:'',textContent:'',contentBlocks:message.media.map((media,sortOrder)=>({kind:'image',mediaRef:media.ref,fileName:media.name,mimeType:media.mimeType,size:1,sortOrder}))}}/>))
 expect(admitted()).toHaveLength(0)
 await visible()
 expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png'])
 expect(admitted().every(image=>image.getAttribute('loading')==='eager')).toBe(true)

 // Saturate the remaining 2 non-image oss slots, then verify send-text and directory.preferences.read still pass immediately.
 const readReleases:Array<()=>void>=[]
 const reads=[0,1].map(i=>runArkmeBrowserRequest('source.timeline',undefined,()=>new Promise<void>(resolve=>readReleases.push(resolve))))
 try{
  await vi.waitFor(()=>expect(readReleases).toHaveLength(2))
  await expect(runArkmeBrowserRequest('source.send-text',undefined,async()=>'sent')).resolves.toBe('sent')
  await expect(runArkmeBrowserRequest('directory.preferences.read',undefined,async()=>'prefs')).resolves.toBe('prefs')
  // Complete one image and verify the next queued image is admitted.
  await load(admitted()[0]!)
  expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png','c.png'])
  // Unmounting must release every remaining in-flight/queued slot so image.read runs immediately.
  const inFlight=admitted().filter(image=>image.style.visibility==='hidden')
  await act(async()=>root.render(null))
  expect(inFlight.every(image=>!image.hasAttribute('src'))).toBe(true)
  await expect(runArkmeBrowserRequest('image.read',undefined,async()=>'avatar-ok')).resolves.toBe('avatar-ok')
 }finally{
  readReleases.forEach(release=>release())
  await Promise.all(reads)
 }
})

it('shares the browser loopback 2-slot image budget across TeamGalleryImage, ordinary images, and image.read',async()=>{
 const avatarReleases:Array<()=>void>=[]
 const avatar=runArkmeBrowserRequest('image.read',undefined,()=>new Promise<void>(resolve=>avatarReleases.push(resolve)))
 try{
  await vi.waitFor(()=>expect(avatarReleases).toHaveLength(1))
  await render()
  await visible()
  // One slot is occupied by image.read, so TeamGalleryImage can only admit 1 image (total 2 in image lane).
  expect(admitted().map(image=>image.alt)).toEqual(['a.png'])
  await expect(runArkmeBrowserRequest('source.send-text',undefined,async()=>'sent')).resolves.toBe('sent')
  await act(async()=>{avatarReleases.shift()!();await avatar})
  await vi.waitFor(()=>expect(admitted().map(image=>image.alt)).toEqual(['a.png','b.png']))
 }finally{
  avatarReleases.forEach(release=>release())
  await avatar
 }
})

it('bounds AdmittedMediaImage grids (search image wall / stickers / articles) and AttachmentPreviewImages neighbor preload to 2 shared image slots without starving sends',async()=>{
 const {AdmittedMediaImage}=await import('../src/client/admitted-media-image.js')
 const {AttachmentPreviewImages}=await import('../src/client/attachment-preview-window.js')
 const items=Array.from({length:6},(_,i)=>({ref:`wall-${String(i)}`,alt:`wall-${String(i)}.png`}))
 await act(async()=>root.render(<div>{items.map(item=><AdmittedMediaImage key={item.ref} src={`/arkme-self/api/media?ref=${item.ref}`} alt={item.alt}/>)}</div>))
 expect(admitted()).toHaveLength(0)
 await visible()
 expect(admitted().map(image=>image.alt)).toEqual(['wall-0.png','wall-1.png'])

 // Neighbor preload on same-origin /arkme-self/api/media must also queue behind the 2 active image slots.
 const previewImages=new AttachmentPreviewImages()
 const doc=document.implementation.createHTMLDocument('preload')
 const created:HTMLImageElement[]=[]
 const origCreate=doc.createElement.bind(doc)
 vi.spyOn(doc,'createElement').mockImplementation(((tag:string,options?:ElementCreationOptions)=>{const el=origCreate(tag,options);if(tag==='img')created.push(el as HTMLImageElement);return el}) as typeof doc.createElement)
 previewImages.select('current',['n1'])
 previewImages.prepare(doc,[{key:'n1',url:'/arkme-self/api/media?ref=neighbor-1',size:1024,current:()=>true,subscribeInvalidation:()=>()=>{}}])
 expect(created.filter(img=>img.hasAttribute('src'))).toHaveLength(0)

 // Explicit full-size preview uses the shared oss interactive-read lane so saturated thumbnails do not block lightbox opening,
 // while still leaving slot 5 free for sends and localFast.
 const previewHost=document.createElement('div');document.body.append(previewHost)
 const previewRoot=createRoot(previewHost)
 try{
  await act(async()=>previewRoot.render(<AdmittedMediaImage eagerVisibility admissionLane="preview" src="/arkme-self/api/media?ref=opened-preview" alt="opened-preview.png"/>))
  expect(previewHost.querySelector('img[alt="opened-preview.png"]')?.getAttribute('src')).toBe('/arkme-self/api/media?ref=opened-preview')
  await expect(runArkmeBrowserRequest('source.send-text',undefined,async()=>'sent')).resolves.toBe('sent')
  await expect(runArkmeBrowserRequest('directory.preferences.read',undefined,async()=>'prefs')).resolves.toBe('prefs')
 }finally{
  await act(async()=>previewRoot.unmount())
  previewHost.remove()
 }

 // Unmounting the grid and disposing preload releases all slots cleanly.
 await act(async()=>root.render(null))
 previewImages.dispose()
 await expect(runArkmeBrowserRequest('image.read',undefined,async()=>'avatar-free')).resolves.toBe('avatar-free')
})

it('keeps pending images visually hidden with an explicit loading state and unchanged tile geometry',async()=>{
 await render()
 const tile=host.querySelector<HTMLButtonElement>('button[aria-label="预览图片 a.png"]')!,geometry=tile.getAttribute('style')
 expect(images()).toHaveLength(0)
 expect(host.querySelectorAll('[data-arkme-image-loading]')).toHaveLength(4)
 await visible();const first=admitted()[0]!;expect(first.style.visibility).toBe('hidden')
 await load(first);expect(first.style.visibility).not.toBe('hidden')
 expect(first.closest('button')!.getAttribute('style')).toBe(geometry)
 expect(host.querySelectorAll('[data-arkme-image-loading]')).toHaveLength(3)
})

it('cancels a queued image outside the observed near-viewport window so current images get the next permit',async()=>{
 const releases:Array<()=>void>=[]
 const jobs=[0,1].map(()=>backgroundUiReads.run({scope:'test:42',lane:'image',service:'team',operation:()=>new Promise<void>(resolve=>releases.push(resolve))}))
 try{
  await act(async()=>Promise.resolve());await render()
  const tracked=[...observers];await visible()
  await act(async()=>{for(const observer of tracked.slice(0,2))observer.callback([{target:observer.element,isIntersecting:false}] as IntersectionObserverEntry[],{} as IntersectionObserver)})
  await act(async()=>releases[0]!())
  expect(admitted().map(image=>image.alt)).toEqual(['c.png'])
 }finally{await act(async()=>{releases.forEach(release=>release());await Promise.all(jobs)})}
})

it('releases offscreen in-flight images, lets current images start, and re-admits only when visible again',async()=>{
 await render();const tracked=[...observers];await visible();const first=images()[0]!
 await act(async()=>tracked[0]!.callback([{target:first,isIntersecting:false}] as IntersectionObserverEntry[],{} as IntersectionObserver))
 expect(first.hasAttribute('src')).toBe(false);expect(admitted().map(image=>image.alt)).toEqual(['b.png','c.png'])
 expect(host.textContent).not.toContain('重试')
 await act(async()=>first.dispatchEvent(new Event('error')))
 expect(host.textContent).not.toContain('重试')
 await act(async()=>tracked[0]!.callback([{target:first,isIntersecting:true}] as IntersectionObserverEntry[],{} as IntersectionObserver))
 await load(admitted().find(image=>image.alt==='b.png')!);await load(admitted().find(image=>image.alt==='c.png')!)
 const replacement=admitted().find(image=>image.alt==='a.png')!
 expect(replacement).not.toBe(first);expect(replacement.getAttribute('src')).toBe('/authorized-a')
 await act(async()=>{first.dispatchEvent(new Event('load'));first.dispatchEvent(new Event('error'))})
 expect(replacement.style.visibility).toBe('hidden');expect(host.textContent).not.toContain('重试')
 await load(replacement)
 await act(async()=>tracked[0]!.callback([{target:replacement,isIntersecting:false}] as IntersectionObserverEntry[],{} as IntersectionObserver))
 expect(replacement.getAttribute('src')).toBe('/authorized-a');expect(replacement.style.visibility).not.toBe('hidden')
})

it('recovers a failed request only after explicit retry and settles the same shared permit',async()=>{
 await render({...message,media:message.media.slice(0,1)});await visible()
 await act(async()=>admitted()[0]!.dispatchEvent(new Event('error')))
 expect(admitted()).toHaveLength(0)
 const retry=host.querySelector<HTMLButtonElement>('[data-arkme-media-fallback="image"]')!
 expect(retry).not.toBeNull();await act(async()=>Promise.resolve());expect(admitted()).toHaveLength(0)
 await act(async()=>retry.click());await visible()
 const current=admitted()[0]!;expect(current.getAttribute('src')).toBe('/authorized-a?retry=1');expect(current.style.visibility).toBe('hidden')
 await load(current);expect(current.style.visibility).not.toBe('hidden');expect(host.textContent).not.toContain('重试')
 const work=vi.fn(async()=>{});await backgroundUiReads.run({scope:'test:42',lane:'image',service:'team',operation:work});expect(work).toHaveBeenCalledOnce()
})

it('rejects missing Team image URLs without issuing an empty or retry-only URL request',async()=>{
 await render({...message,media:[{...message.media[0]!,url:''}]})
 expect(admitted()).toHaveLength(0)
 const retry=host.querySelector<HTMLButtonElement>('[data-arkme-media-fallback="image"]')!
 expect(retry).not.toBeNull()
 await act(async()=>retry.click());await visible()
 expect(admitted()).toHaveLength(0);expect(host.querySelector('[data-arkme-media-fallback="image"]')).not.toBeNull()
})


it('does not let an old source load or error settle a replacement source',async()=>{
 await render({...message,media:message.media.slice(0,1)});await visible();const old=admitted()[0]!
 await render({...message,version:4,media:[{...message.media[0]!,url:'/replacement'}]});await visible();const replacement=admitted()[0]!
 expect(replacement).not.toBe(old);expect(replacement.getAttribute('src')).toBe('/replacement')
 await act(async()=>{old.dispatchEvent(new Event('load'));old.dispatchEvent(new Event('error'))})
 expect(replacement.style.visibility).toBe('hidden');expect(host.textContent).not.toContain('重试')
 await load(replacement);expect(replacement.style.visibility).not.toBe('hidden')
})

it('clears loaded Team pixels on account change without reusing them in the next scope',async()=>{
 await render({...message,media:message.media.slice(0,1)});await visible();const old=admitted()[0]!;await load(old)
 await act(async()=>arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:7}))
 expect(old.hasAttribute('src')).toBe(false);expect(images()).toHaveLength(0)
 await render({...message,media:message.media.slice(0,1)});await visible();expect(admitted()[0]).not.toBe(old)
})

it('keeps both image permits available when a third background JSON read is queued', async () => {
 let release!: () => void
 const gate = new Promise<void>(resolve => { release = resolve })
 let started = 0
 const jobs = [0, 1, 2].map(() => backgroundUiReads.run({ scope: 'test:42', lane: 'background-read', service: 'other',
  operation: async () => { started++; await gate },
 }))
 try {
  await act(async () => Promise.resolve())
  expect(started).toBe(2)
  await render(); await visible()
  expect(admitted().map(image => image.alt)).toEqual(['a.png', 'b.png'])
  expect(started).toBe(2)
 } finally { release(); await act(async () => { await Promise.all(jobs) }) }
})

it('keeps ArkmeMediaPreview same-origin images gated behind browser admission even under StrictMode and never blocks sends (R2-001)', async () => {
 const releases: Array<() => void> = []
 const hold = (op: string) => runArkmeBrowserRequest(op, undefined, () => new Promise<void>(resolve => { releases.push(resolve) }))
 // Fill all 4 shared oss read slots (2 image + 2 interactive-read).
 const held = [hold('image.read'), hold('image.read'), hold('media.preview.read'), hold('media.preview.read')]
 const setAttributeSpy = vi.spyOn(HTMLImageElement.prototype, 'setAttribute')
 const block = { kind: 'image' as const, mediaRef: 'chat-big-1', fileName: 'big.png', mimeType: 'image/png', size: 1024, sortOrder: 0 }
 try {
  await act(async () => Promise.resolve())
  await act(async () => root.render(
   <StrictMode>
    <ArkmeMediaPreview blocks={[block]} selected={block} onSelect={() => undefined} onClose={() => undefined} />
   </StrictMode>,
  ))
  const previewImg = host.querySelector<HTMLImageElement>('img[alt="big.png"]')!
  expect(previewImg).not.toBeNull()
  // Preview must stay unadmitted with no src while all 4 read slots are busy.
  expect(previewImg.hasAttribute('src')).toBe(false)
  // Slot 5 stays free for message sends and localFast SQLite reads.
  await expect(runArkmeBrowserRequest('source.send-text', undefined, async () => 'sent')).resolves.toBe('sent')
  await expect(runArkmeBrowserRequest('directory.preferences.read', undefined, async () => 'prefs')).resolves.toBe('prefs')

  // Release 1 oss read slot -> preview admits and sets src exactly once even under StrictMode.
  await act(async () => { releases.shift()!(); await Promise.resolve() })
  expect(previewImg.getAttribute('src')).toBe('/arkme-self/api/media?ref=chat-big-1')
  const previewSrcAssignments = setAttributeSpy.mock.calls.filter(([name, value]) => name === 'src' && value === '/arkme-self/api/media?ref=chat-big-1')
  expect(previewSrcAssignments.length).toBeLessThanOrEqual(1)

  await load(previewImg)
  await act(async () => root.render(null))
  expect(previewImg.hasAttribute('src')).toBe(false)
 } finally {
  setAttributeSpy.mockRestore()
  releases.forEach(release => release())
  await act(async () => { await Promise.all(held) })
 }
})

it('cancels a queued background neighbor preload on next-image navigation so ReusablePreviewImage enters the foreground preview lane immediately (R2-003)', async () => {
 const releases: Array<() => void> = []
 const holdImage = () => runArkmeBrowserRequest('image.read', undefined, () => new Promise<void>(resolve => { releases.push(resolve) }))
 const held = [holdImage(), holdImage()]
 const previewImages = new AttachmentPreviewImages()
 const preloadDoc = document.implementation.createHTMLDocument('preload')
 const createdPreloads: HTMLImageElement[] = []
 const origCreate = preloadDoc.createElement.bind(preloadDoc)
 vi.spyOn(preloadDoc, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
  const el = origCreate(tag, options)
  if (tag === 'img') createdPreloads.push(el as HTMLImageElement)
  return el
 }) as typeof preloadDoc.createElement)
 try {
  await act(async () => Promise.resolve())
  // Neighbor n1 queues behind the 2 busy background image slots (no src yet).
  previewImages.select('cur', ['n1'])
  previewImages.prepare(preloadDoc, [{ key: 'n1', url: '/arkme-self/api/media?ref=neighbor-queued', size: 1024, current: () => true, subscribeInvalidation: () => () => undefined }])
  expect(createdPreloads).toHaveLength(1)
  expect(createdPreloads[0]!.hasAttribute('src')).toBe(false)

  // User navigates to n1 while both image slots remain saturated: queued preload is cancelled and foreground preview starts immediately.
  previewImages.select('n1', ['cur'])
  const block = { kind: 'image' as const, mediaRef: 'neighbor-queued', fileName: 'n1.png', mimeType: 'image/png', size: 1024, sortOrder: 0 }
  await act(async () => root.render(
   <ArkmeMediaPreview
    blocks={[block]}
    selected={block}
    onSelect={() => undefined}
    onClose={() => undefined}
    imageReuse={{ store: previewImages, key: 'n1', current: () => true, subscribeInvalidation: () => () => undefined }}
   />,
  ))
  expect(createdPreloads[0]!.hasAttribute('src')).toBe(false)
  const activeImg = host.querySelector<HTMLImageElement>('img[alt="n1.png"]')!
  expect(activeImg).not.toBeNull()
  expect(activeImg).not.toBe(createdPreloads[0])
  expect(activeImg.getAttribute('src')).toBe('/arkme-self/api/media?ref=neighbor-queued')
  await load(activeImg)
  await act(async () => root.render(null))

  // Release image slots and verify an already in-flight preload element IS still reused without starting a second GET.
  releases.forEach(release => release())
  await act(async () => { await Promise.all(held) })
  previewImages.select('cur2', ['n2'])
  previewImages.prepare(preloadDoc, [{ key: 'n2', url: '/arkme-self/api/media?ref=neighbor-inflight', size: 1024, current: () => true, subscribeInvalidation: () => () => undefined }])
  await act(async () => Promise.resolve())
  const inflightImg = createdPreloads[1]!
  expect(inflightImg.getAttribute('src')).toBe('/arkme-self/api/media?ref=neighbor-inflight')
  previewImages.select('n2', ['cur2'])
  const block2 = { kind: 'image' as const, mediaRef: 'neighbor-inflight', fileName: 'n2.png', mimeType: 'image/png', size: 1024, sortOrder: 0 }
  await act(async () => root.render(
   <ArkmeMediaPreview
    blocks={[block2]}
    selected={block2}
    onSelect={() => undefined}
    onClose={() => undefined}
    imageReuse={{ store: previewImages, key: 'n2', current: () => true, subscribeInvalidation: () => () => undefined }}
   />,
  ))
  expect(host.querySelector<HTMLImageElement>('img[alt="n2.png"]')).toBe(inflightImg)
 } finally {
  previewImages.dispose()
  releases.forEach(release => release())
  await act(async () => { await Promise.all(held) })
 }
})

it('resumes animated same-origin GIF without thumbnail after scrolling out of viewport and back in (R2-004)', async () => {
 const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
 const toDataUrlSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,Zmlyc3Q=')
 try {
  await act(async () => root.render(
   <ArkmeStickerMedia
    isAnimated
    playAnimation
    previewUrl="/arkme-self/api/media?ref=chat-gif-1"
    alt="chat-gif"
   />,
  ))
  // Make AdmittedMediaImage visible so the GIF loads and captures its paused first frame.
  await visible()
  const playingImg = host.querySelector<HTMLImageElement>('img[alt="chat-gif"]')!
  expect(playingImg.getAttribute('src')).toBe('/arkme-self/api/media?ref=chat-gif-1')
  expect(playingImg.getAttribute('data-arkme-sticker-playback')).toBe('playing')
  Object.defineProperty(playingImg, 'complete', { configurable: true, value: true })
  await load(playingImg)

  // Scroll out of viewport -> switches to paused data: URL frame (different React element type).
  const triggerStickerViewport = async (target: Element, isIntersecting: boolean) => {
   await act(async () => {
    for (const observer of [...observers]) {
     if (observer.elements.has(target)) {
      observer.callback([{ target, isIntersecting }] as IntersectionObserverEntry[], {} as IntersectionObserver)
     }
    }
   })
  }
  await triggerStickerViewport(playingImg, false)
  const pausedImg = host.querySelector<HTMLImageElement>('img[alt="chat-gif"]')!
  expect(pausedImg.getAttribute('data-arkme-sticker-playback')).toBe('paused')
  expect(pausedImg.getAttribute('src')).toBe('data:image/png;base64,Zmlyc3Q=')

  // Scroll back into viewport -> observer must have rebound to pausedImg and resume animated playback!
  await triggerStickerViewport(pausedImg, true)
  await visible()
  const resumedImg = host.querySelector<HTMLImageElement>('img[alt="chat-gif"]')!
  expect(resumedImg.getAttribute('data-arkme-sticker-playback')).toBe('playing')
  expect(resumedImg.getAttribute('src')).toBe('/arkme-self/api/media?ref=chat-gif-1')
 } finally {
  getContextSpy.mockRestore()
  toDataUrlSpy.mockRestore()
 }
})
