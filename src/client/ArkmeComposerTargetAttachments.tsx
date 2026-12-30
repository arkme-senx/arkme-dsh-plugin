import type { ArkmeContentBlock } from '../types.js'
import { createArkmeSdk } from '../sdk/index.js'
import { renderAdmittedMediaImage } from './admitted-media-image.js'
import { ArkmeVideoThumbnail } from './ArkmeVideoThumbnail.js'
import { arkmeTheme } from './arkme-theme.js'

export function ArkmeComposerTargetAttachments({blocks,url}:{blocks:readonly ArkmeContentBlock[];url?:(block:ArkmeContentBlock)=>string}) {
 return blocks.length ? <div style={{marginTop:5,display:'flex',gap:5,overflow:'hidden',color:arkmeTheme.tertiary,fontSize:10,lineHeight:'14px'}}>
   {blocks.slice(0,3).map((block,index)=><span key={`${block.mediaRef}:${index}`} title={block.fileName||'附件'}
     style={{width:42,height:34,display:'grid',placeItems:'center',overflow:'hidden',borderRadius:5,background:arkmeTheme.elevated,textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
     {block.kind==='image'?<>{renderAdmittedMediaImage({ style: {width:'100%',height:'100%',display:'block',objectFit:'cover'}, src: url?url(block):createArkmeSdk().mediaUrl(block.mediaRef), alt: block.fileName||'图片附件' })}<span hidden>{block.fileName||'附件'}</span></>
       :block.kind==='video'?<ArkmeVideoThumbnail
         block={block}
         videoSrc={url ? undefined : block.localFileRef !== undefined
           ? createArkmeSdk().localFileUrl(block.localFileRef)
           : block.mediaRef.trim() !== '' ? createArkmeSdk().mediaUrl(block.mediaRef) : undefined}
         style={{width:42,height:34,borderRadius:5}}
         playBadgeSize={18}
       />
       :block.fileName||'附件'}
   </span>)}
 </div>:null
}
