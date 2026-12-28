import { createRoot } from 'react-dom/client'
import { ArkmeMessageContent, openSessionAttachmentPreview } from '../../src/client/ArkmeRichContent.js'
import { ArkmeAttachmentNavigationProvider, type ArkmeAttachmentNavigationEntry } from '../../src/client/attachment-preview-navigation.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { bindAttachmentPreviewAccount } from '../../src/client/attachment-preview-auth-binding.js'

const file = { kind: 'file' as const, mediaRef: 'file', fileName: '方案.pdf', mimeType: 'application/pdf', size: 3600, sortOrder: 0, localFileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001' }
const image = { kind: 'image' as const, mediaRef: 'photo', fileName: '图片.png', mimeType: 'image/png', size: 300, sortOrder: 1 }
const video = { kind: 'video' as const, mediaRef: 'video', fileName: '视频.mp4', mimeType: 'video/mp4', size: 300, sortOrder: 2 }
const blocks = [file, image, video]

const narrowPortrait = {
  kind: 'image' as const,
  mediaRef: 'narrow-portrait',
  fileName: '手机长截图.png',
  mimeType: 'image/png',
  size: 512,
  sortOrder: 0,
  imageDimensions: { width: 360, height: 1280 },
}
const wideLandscape = {
  kind: 'image' as const,
  mediaRef: 'wide-landscape',
  fileName: '横屏看板.png',
  mimeType: 'image/png',
  size: 512,
  sortOrder: 0,
  imageDimensions: { width: 1200, height: 480 },
}

const locatedIds: string[] = []
const longCaption = '这是手机长截图附言第一行，用来验证移动端一致的附言展示。\n第二行：说明接口排障关键结论。\n第三行：展示三行折叠效果。\n第四行：点击展开后可滚动查看完整附言并一键复制。'
const navEntries: ArkmeAttachmentNavigationEntry[] = [
  {
    key: 'msg-portrait',
    source: 'chat-gallery:msg-portrait',
    version: '1',
    blocks: [narrowPortrait],
    meta: {
      senderName: '林小满',
      sendAtMillis: 1735344000000,
      caption: longCaption,
      locate: () => { locatedIds.push('msg-portrait'); return true },
    },
  },
  {
    key: 'msg-landscape',
    source: 'chat-gallery:msg-landscape',
    version: '1',
    blocks: [wideLandscape],
    meta: {
      senderName: '陈明',
      sourceLabel: '产品评审群',
      sendAtMillis: 1735347600000,
      caption: '横屏看板最新进度，点上方定位可回到原消息。',
      locate: () => { locatedIds.push('msg-landscape'); return true },
    },
  },
]

arkmeAuthStore.setAuth({ status: 'authenticated', userId: 7, environment: 'prod' })
bindAttachmentPreviewAccount()
Object.assign(window, {
  smokeOpen: (index = 0) => openSessionAttachmentPreview(blocks, blocks[index]!, 'chat-A'),
  smokeSingle: () => openSessionAttachmentPreview([file], file, 'single'),
  smokeLogout: () => arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' }),
  smokeLocatedIds: () => [...locatedIds],
})

createRoot(document.getElementById('root')!).render(
  <main>
    <h1>Arkme 会话 A</h1>
    <input aria-label="聊天输入" placeholder="预览时仍可聊天" />
    <ArkmeMessageContent
      sessionAttachmentPreview
      sourceRef="source-A"
      item={{ itemUid: 'record', status: 1, isMe: true, senderName: '我', sendAtMillis: 1, title: '', textContent: '附件', contentBlocks: blocks }}
    />
    <ArkmeAttachmentNavigationProvider scopeKey="prod:7:chat-gallery" entries={navEntries}>
      <ArkmeMessageContent
        sessionAttachmentPreview
        attachmentNavigationKey="msg-portrait"
        sourceRef="source-gallery"
        item={{ itemUid: 'msg-portrait', status: 1, isMe: false, senderName: '林小满', sendAtMillis: 1735344000000, title: '', textContent: longCaption, contentBlocks: [narrowPortrait] }}
      />
      <ArkmeMessageContent
        sessionAttachmentPreview
        attachmentNavigationKey="msg-landscape"
        sourceRef="source-gallery"
        item={{ itemUid: 'msg-landscape', status: 1, isMe: false, senderName: '陈明', sendAtMillis: 1735347600000, title: '', textContent: '横屏看板最新进度，点上方定位可回到原消息。', contentBlocks: [wideLandscape] }}
      />
    </ArkmeAttachmentNavigationProvider>
  </main>,
)
