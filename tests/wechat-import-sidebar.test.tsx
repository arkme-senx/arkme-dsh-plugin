// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaService, normalizeWechatAvatarUrl, normalizeWechatImportOssKey } from '../src/services/media-service.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import type { ArkmeService } from '../src/arkme-service.js'
import { ArkmeUiController } from '../src/client/ui-controller.js'
import { normalizeLocalDirectoryPreferences, validDirectoryPreferenceKey } from '../src/local-directory-preferences.js'
import { WechatService, normalizeWechatTimestampMillis, resolveWechatDisplayName } from '../src/services/wechat-service.js'
import { createArkmeWechatToolDefinitions } from '../src/tools/business/wechat/index.js'
import type { ServiceRuntime } from '../src/services/service.js'
import { formatWechatImportMessage } from '../src/client/wechat-import-text.js'
import {
  WechatImportDirectoryStore,
  wechatImportSidebarSubtitle,
  wechatImportDirectoryStore,
} from '../src/client/wechat-import-store.js'
import { ArkmeWechatImportDirectory } from '../src/client/ArkmeWechatImportDirectory.js'
import { ArkmeWechatImportSurface } from '../src/client/ArkmeWechatImportSurface.js'
import type { ArkmeWechatUiConversation } from '../src/wechat-import-contract.js'

const callArkmeMock = vi.fn()

vi.mock('../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/api.js')>('../src/client/api.js')
  return {
    ...actual,
    callArkme: (...args: unknown[]) => callArkmeMock(...args),
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeConversation(index: number, overrides: Partial<ArkmeWechatUiConversation> = {}): ArkmeWechatUiConversation {
  return {
    conversationRef: `arkme-wechat-conversation-v1.conv-${String(index)}.sig`,
    name: `联系人 ${String(index)}`,
    isGroup: index % 3 === 0,
    messageCount: 10 + index,
    lastSendAtMillis: 1_760_000_000_000 + index * 1000,
    isBound: index === 1,
    hasBoundChat: index === 1,
    ...overrides,
  }
}

describe('WeChat import media & SSRF safety guards', () => {
  it('upgrades allowlisted WeChat avatar http URLs to https and blocks SSRF targets', () => {
    expect(normalizeWechatAvatarUrl('http://wx.qlogo.cn/mmhead/ver_1/abc/132'))
      .toBe('https://wx.qlogo.cn/mmhead/ver_1/abc/132')
    expect(normalizeWechatAvatarUrl('//thirdwx.qlogo.cn/mmopen/vi_32/xyz/0'))
      .toBe('https://thirdwx.qlogo.cn/mmopen/vi_32/xyz/0')
    expect(normalizeWechatAvatarUrl('http://127.0.0.1/secret.png')).toBeUndefined()
    expect(normalizeWechatAvatarUrl('http://169.254.169.254/latest/meta-data')).toBeUndefined()
    expect(normalizeWechatAvatarUrl('https://evil.example.com/a.png')).toBeUndefined()
    expect(normalizeWechatAvatarUrl('file:///etc/passwd')).toBeUndefined()
    expect(normalizeWechatAvatarUrl('https://wx.qlogo.cn:8443/mmhead/a.png')).toBeUndefined()
    expect(normalizeWechatAvatarUrl('https://user:pass@wx.qlogo.cn/mmhead/a.png')).toBeUndefined()
  })

  it('enforces user prefix, bucket environment, and blocks path traversal for OSS keys', () => {
    expect(normalizeWechatImportOssKey(11, '11/avatars/wxid_a/hash.png', 'test'))
      .toBe('11/avatars/wxid_a/hash.png')
    expect(normalizeWechatImportOssKey(11, 'https://jotmo-import-test.oss-cn-hangzhou.aliyuncs.com/11/media/photo.jpg', 'test'))
      .toBe('11/media/photo.jpg')
    expect(normalizeWechatImportOssKey(11, 'https://jotmo-import.oss-cn-hangzhou.aliyuncs.com/11/media/photo.jpg', 'test'))
      .toBeUndefined()
    expect(normalizeWechatImportOssKey(11, 'https://jotmo-import.oss-cn-hangzhou.aliyuncs.com/11/media/photo.jpg', 'prod'))
      .toBe('11/media/photo.jpg')
    expect(normalizeWechatImportOssKey(11, '12/avatars/victim.png', 'test')).toBeUndefined()
    expect(normalizeWechatImportOssKey(11, '11/../12/avatars/victim.png', 'test')).toBeUndefined()
    expect(normalizeWechatImportOssKey(11, '11/avatars/%2e%2e/12/a.png', 'test')).toBeUndefined()
    expect(normalizeWechatImportOssKey(11, '11\\avatars\\a.png', 'test')).toBeUndefined()
    expect(normalizeWechatImportOssKey(11, 'file:///etc/passwd', 'test')).toBeUndefined()
  })

  it('normalizes second and millisecond timestamps and prefers non-wxid display names', () => {
    expect(normalizeWechatTimestampMillis(1_700_000_000)).toBe(1_700_000_000_000)
    expect(normalizeWechatTimestampMillis(1_700_000_000_123)).toBe(1_700_000_000_123)
    expect(normalizeWechatTimestampMillis(0)).toBe(0)
    expect(resolveWechatDisplayName(['wxid_abc123', '张三', 'wxid_abc123'], '未命名私聊')).toBe('张三')
    expect(resolveWechatDisplayName(['12345@chatroom', '产品研发群'], '未命名群聊')).toBe('产品研发群')
    expect(resolveWechatDisplayName([undefined, ''], '未命名私聊')).toBe('未命名私聊')
  })

  it('keeps WechatService.queryUi opaque refs isolated from AI Tools and rejects cross-account refs', async () => {
    let activeUserId = 11
    const runtime = {
      requireSession: async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref' }),
      stateStore: { uniqueCode: async () => 'test-secret-code-123456' },
      authenticatedRelationPost: async (path: string) => {
        if (path === '/api/v1/entity/wechat-import-conversations/list') {
          return {
            conversations: [{
              import_session_key: 'wxid_peer_1',
              name: 'wxid_peer_1',
              remark: '产品老张',
              nickname: '张工',
              avatar: 'http://wx.qlogo.cn/mmhead/ver_1/abc/132',
              ext_is_group: false,
              message_count: 42,
              last_send_at: 1_760_000_000,
              bound_rm_subject_id: 99,
              bound_chat_session_uid: 'chat-secret-uid-1',
            }],
            total: 1,
            has_more: false,
            next_offset: 1,
          }
        }
        if (path === '/api/v1/entity/wechat-import-conversation-records/list') {
          return {
            records: [{
              import_record_id: 'imp-1',
              record_uid: 'rec-1',
              import_session_key: 'wxid_peer_1',
              content: '',
              sender_id: 'wxid_peer_1',
              sender_display_name: '产品老张',
              sender_is_self: false,
              send_at: 1_760_000_010,
              msg_type: 1,
              oss_key: '11/media/photo.jpg',
              mime_type: 'image/jpeg',
            }],
            avatar_map: { wxid_peer_1: '11/avatars/peer.png' },
            total: 1,
            has_more: false,
            next_offset: 1,
          }
        }
        if (path === '/api/v1/entity/wechat-private-chat-bind-status') {
          return { status: 'success', bound_chat_session_uid: 'chat-secret-uid-1' }
        }
        return {}
      },
    } as unknown as ServiceRuntime

    const issuedMediaRefs: string[] = []
    const service = new WechatService(
      runtime,
      () => ({
        issueWechatImportAvatarRef: (_uid, raw) => {
          const ref = `arkme-media-v1.avatar-${String(issuedMediaRefs.length + 1)}`
          issuedMediaRefs.push(raw)
          return ref
        },
        issueWechatImportMediaRef: (_uid, input) => {
          const ref = `arkme-media-v1.media-${String(issuedMediaRefs.length + 1)}`
          issuedMediaRefs.push(input.ossKey)
          return ref
        },
      }),
      () => ({
        resolveBoundChatSource: async uid => uid === 'chat-secret-uid-1'
          ? { sourceRef: 'source-ref-1', sourceKey: 'chat:chat-secret-uid-1', kind: 'private_chat', displayName: '产品老张', unreadCount: 0, activeAtMillis: 0, latestPreview: '' } as never
          : undefined,
      }),
    )

    const uiPage = await service.queryUi({ op: 'conversations', limit: 200, includeBound: true }) as {
      conversations: ArkmeWechatUiConversation[]
      total: number
    }
    const serializedUi = JSON.stringify(uiPage)
    expect(uiPage.conversations[0]?.name).toBe('产品老张')
    expect(uiPage.conversations[0]?.lastSendAtMillis).toBe(1_760_000_000_000)
    expect(uiPage.conversations[0]?.avatarRef).toMatch(/^arkme-media-v1\./)
    expect(uiPage.conversations[0]?.hasBoundChat).toBe(true)
    expect(serializedUi).not.toContain('chat-secret-uid-1')
    expect(serializedUi).not.toContain('wx.qlogo.cn')
    expect(serializedUi).not.toContain('oss_key')

    const convRef = uiPage.conversations[0]!.conversationRef
    const msgPage = await service.queryUi({ op: 'messages', conversationRef: convRef })
    const serializedMsg = JSON.stringify(msgPage)
    expect(serializedMsg).not.toContain('11/media/photo.jpg')
    expect(serializedMsg).not.toContain('11/avatars/peer.png')
    expect(serializedMsg).not.toContain('Signature=')
    expect(serializedMsg).toContain('arkme-media-v1.')

    const bound = await service.queryUi({ op: 'openBoundChat', conversationRef: convRef }) as { available: boolean; source?: { sourceRef: string } }
    expect(bound.available).toBe(true)
    expect(bound.source?.sourceRef).toBe('source-ref-1')

    // AI Tool projection must remain strictly isolated from UI media/avatar refs
    const listTool = createArkmeWechatToolDefinitions(service).find(t => t.name === 'arkme_wechat_conversations')!
    const toolOut = await listTool.execute({}, { signal: new AbortController().signal })
    expect(toolOut).not.toContain('avatarRef')
    expect(toolOut).not.toContain('mediaRef')
    expect(toolOut).not.toContain('arkme-media-v1.')
    expect(toolOut).not.toContain('chat-secret-uid-1')

    // Cross-account replay must be rejected
    activeUserId = 22
    await expect(service.queryUi({ op: 'messages', conversationRef: convRef })).rejects.toThrow('不匹配')
  })
})

describe('WeChat import XML message formatting', () => {
  it('safely formats quote replies, chat records, transfers, and strips raw HTML tags', () => {
    const quote = formatWechatImportMessage({
      content: '<msg><appmsg><title>好的收到</title><type>57</type><refermsg><displayname>老王</displayname><content>明天上午10点开会</content></refermsg></appmsg></msg>',
      msgTypeCode: 25,
      messageType: 'reply',
    })
    expect(quote.kind).toBe('quote')
    expect(quote.text).toBe('好的收到')
    expect(quote.quoteSender).toBe('老王')
    expect(quote.quoteText).toBe('明天上午10点开会')

    const transfer = formatWechatImportMessage({
      content: '<msg><appmsg><type>2000</type><wcpayinfo><feedesc>￥88.00</feedesc><pay_memo>聚餐AA</pay_memo></wcpayinfo></appmsg></msg>',
      msgTypeCode: 99,
      messageType: 'money_flow',
    })
    expect(transfer.kind).toBe('money_flow')
    expect(transfer.cardTitle).toBe('￥88.00')
    expect(transfer.cardSubtitle).toBe('聚餐AA')

    const record = formatWechatImportMessage({
      content: '<msg><appmsg><type>19</type><title>群聊的聊天记录</title><des>张三: 方案已确认</des></appmsg></msg>',
      msgTypeCode: 49,
      messageType: 'chat_record',
    })
    expect(record.kind).toBe('chat_record')
    expect(record.cardTitle).toBe('群聊的聊天记录')

    const xss = formatWechatImportMessage({
      content: '<msg><img src=x onerror=alert(1)>恶意文本</msg>',
      msgTypeCode: 0,
      messageType: 'text',
    })
    expect(xss.text).not.toContain('<img')
    expect(xss.text).toContain('恶意文本')
  })
})

describe('WechatImportDirectoryStore', () => {
  beforeEach(() => {
    callArkmeMock.mockReset()
  })

  it('computes exact private/group subtitle when complete and total subtitle when paginated', async () => {
    const store = new WechatImportDirectoryStore()
    callArkmeMock.mockResolvedValueOnce({
      conversations: [makeConversation(1, { isGroup: false }), makeConversation(2, { isGroup: true })],
      total: 2,
      hasMore: false,
    })
    await store.ensureLoaded('prod:11')
    const snap = store.snapshot('prod:11')
    expect(snap.status).toBe('ready')
    expect(snap.privateCount).toBe(1)
    expect(snap.groupCount).toBe(1)
    expect(wechatImportSidebarSubtitle(snap)).toBe('已导入1个私聊，1个群聊')

    callArkmeMock.mockResolvedValueOnce({
      conversations: [makeConversation(1, { isGroup: false })],
      total: 350,
      hasMore: true,
      nextCursor: 'cursor-2',
    })
    await store.ensureLoaded('prod:22')
    expect(wechatImportSidebarSubtitle(store.snapshot('prod:22'))).toBe('已导入 350 个会话')
    expect(store.snapshot('prod:11').total).toBe(2)
  })

  it('keeps cached positive count on transient refresh failure (fail-open)', async () => {
    const store = new WechatImportDirectoryStore()
    callArkmeMock.mockResolvedValueOnce({
      conversations: [makeConversation(1)],
      total: 1,
      hasMore: false,
    })
    await store.ensureLoaded('prod:11')
    callArkmeMock.mockRejectedValueOnce(new Error('network down'))
    await store.ensureLoaded('prod:11', { force: true })
    expect(store.snapshot('prod:11').total).toBe(1)
    expect(store.snapshot('prod:11').status).toBe('ready')
  })
})

describe('Desktop WeChat import UI components', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    callArkmeMock.mockReset()
    wechatImportDirectoryStore.invalidate()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('renders drill-down directory with filter tabs, preview collapse, quick entries, and selection', async () => {
    const conversations = Array.from({ length: 8 }, (_, idx) => makeConversation(idx + 1))
    callArkmeMock.mockResolvedValueOnce({
      conversations,
      total: 8,
      hasMore: false,
    })
    const onSelect = vi.fn()
    const onPhones = vi.fn()
    const onCommonGroups = vi.fn()
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeWechatImportDirectory
          accountKey="test:11"
          onBack={() => {}}
          onSelectConversation={onSelect}
          onOpenPhones={onPhones}
          onOpenCommonGroups={onCommonGroups}
        />,
      )
    })

    expect(container.querySelectorAll('[data-arkme-wechat-conversation]').length).toBe(6)
    const expandBtn = container.querySelector<HTMLButtonElement>('[data-arkme-wechat-expand="true"]')
    expect(expandBtn?.textContent).toContain('查看全部 8 个会话')
    await act(async () => { expandBtn?.click() })
    expect(container.querySelectorAll('[data-arkme-wechat-conversation]').length).toBe(8)

    const groupTab = container.querySelector<HTMLButtonElement>('[data-arkme-wechat-filter="group"]')
    await act(async () => { groupTab?.click() })
    expect(container.querySelectorAll('[data-arkme-wechat-conversation]').length).toBe(2)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-arkme-wechat-quick-entry="phones"]')?.click()
    })
    expect(onPhones).toHaveBeenCalledTimes(1)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-arkme-wechat-conversation]')?.click()
    })
    expect(onSelect).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('renders chronological read-only messages, prepends older pages deduplicated, and supports bound chat jump', async () => {
    const conv = makeConversation(1, { name: '张三', isGroup: false, isBound: true, hasBoundChat: true })
    callArkmeMock.mockImplementation(async (_op: string, params: Record<string, unknown>) => {
      if (params.op === 'messages' && !params.cursor) {
        return {
          conversationRef: conv.conversationRef,
          messages: [
            { recordId: 'r2', content: '较新消息', senderName: '我', isMe: true, sentAtMillis: 1_760_000_020_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
            { recordId: 'r1', content: '较早消息', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_010_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
          ],
          total: 3,
          hasMore: true,
          nextCursor: 'cursor-older',
        }
      }
      if (params.op === 'messages' && params.cursor === 'cursor-older') {
        return {
          conversationRef: conv.conversationRef,
          messages: [
            { recordId: 'r1', content: '较早消息', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_010_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
            { recordId: 'r0', content: '最早消息', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_000_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
          ],
          total: 3,
          hasMore: false,
        }
      }
      if (params.op === 'openBoundChat') {
        return { available: false, reason: '关联的即我会话已不可用' }
      }
      return {}
    })

    const onOpenBound = vi.fn()
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeWechatImportSurface
          accountScope="test:11"
          target={{ kind: 'conversation', conversation: conv }}
          onOpenBoundSource={onOpenBound}
          onSelectConversationRef={() => {}}
        />,
      )
    })

    // Strictly read-only: zero textarea inputs
    expect(container.querySelector('textarea')).toBeNull()
    const renderedIds = Array.from(container.querySelectorAll('[data-arkme-wechat-message]'))
      .map(el => el.getAttribute('data-arkme-wechat-message'))
    expect(renderedIds).toEqual(['r1', 'r2'])

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-arkme-wechat-load-older="true"]')?.click()
    })
    const afterOlderIds = Array.from(container.querySelectorAll('[data-arkme-wechat-message]'))
      .map(el => el.getAttribute('data-arkme-wechat-message'))
    expect(afterOlderIds).toEqual(['r0', 'r1', 'r2'])

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-arkme-wechat-open-bound="true"]')?.click()
    })
    expect(onOpenBound).not.toHaveBeenCalled()
    expect(container.textContent).toContain('关联的即我会话已不可用')
    await act(async () => { root.unmount() })
  })

  it('recovers loadingMore and ignores stale older pages when switching message filters mid-flight (F1)', async () => {
    const conv = makeConversation(2, { isBound: false, hasBoundChat: false })
    let resolveOlder!: (value: unknown) => void
    let olderSignal: AbortSignal | undefined
    let imageOlderCalled = false

    callArkmeMock.mockImplementation(async (_op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (params.op === 'messages' && params.messageType === 'all' && !params.cursor) {
        return {
          conversationRef: conv.conversationRef,
          messages: [
            { recordId: 'all-2', content: '全部-新', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_020_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
          ],
          total: 2,
          hasMore: true,
          nextCursor: 'cursor-all-older',
        }
      }
      if (params.op === 'messages' && params.messageType === 'all' && params.cursor === 'cursor-all-older') {
        olderSignal = signal
        return await new Promise(resolve => { resolveOlder = resolve })
      }
      if (params.op === 'messages' && params.messageType === 'image' && !params.cursor) {
        return {
          conversationRef: conv.conversationRef,
          messages: [
            { recordId: 'img-2', content: '', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_030_000, messageType: 'image', msgTypeCode: 1, hasMedia: true },
          ],
          total: 2,
          hasMore: true,
          nextCursor: 'cursor-img-older',
        }
      }
      if (params.op === 'messages' && params.messageType === 'image' && params.cursor === 'cursor-img-older') {
        imageOlderCalled = true
        return {
          conversationRef: conv.conversationRef,
          messages: [
            { recordId: 'img-1', content: '', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_010_000, messageType: 'image', msgTypeCode: 1, hasMedia: true },
          ],
          total: 2,
          hasMore: false,
        }
      }
      return {}
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeWechatImportSurface
          accountScope="test:11"
          target={{ kind: 'conversation', conversation: conv }}
          onOpenBoundSource={() => {}}
          onSelectConversationRef={() => {}}
        />,
      )
    })

    // Click "load older" on 'all' filter without resolving yet
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-arkme-wechat-load-older="true"]')?.click()
    })

    // Switch filter to 'image' while older page is still pending
    const imageChip = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent === '图片')
    expect(imageChip).toBeDefined()
    await act(async () => {
      imageChip?.click()
    })
    expect(olderSignal?.aborted).toBe(true)

    // Stale older response arrives late; must be discarded and must not keep loadingMore stuck
    await act(async () => {
      resolveOlder({
        conversationRef: conv.conversationRef,
        messages: [
          { recordId: 'all-1', content: '全部-旧', senderName: '张三', isMe: false, sentAtMillis: 1_760_000_001_000, messageType: 'text', msgTypeCode: 0, hasMedia: false },
        ],
        total: 2,
        hasMore: false,
      })
    })

    const loadOlderBtn = container.querySelector<HTMLButtonElement>('[data-arkme-wechat-load-older="true"]')
    expect(loadOlderBtn?.disabled).toBe(false)
    expect(Array.from(container.querySelectorAll('[data-arkme-wechat-message]')).map(el => el.getAttribute('data-arkme-wechat-message'))).toEqual(['img-2'])

    await act(async () => { loadOlderBtn?.click() })
    expect(imageOlderCalled).toBe(true)
    expect(Array.from(container.querySelectorAll('[data-arkme-wechat-message]')).map(el => el.getAttribute('data-arkme-wechat-message'))).toEqual(['img-1', 'img-2'])
    await act(async () => { root.unmount() })
  })
})

describe('WeChat import review regression guards (F4/F5/F6/F7/F8)', () => {
  it('parses msg_type=49 appmsg subtypes (transfer/file/miniapp/link/chat_record) accurately (F5)', () => {
    const transfer = formatWechatImportMessage({
      content: '<msg><appmsg><type>2000</type><wcpayinfo><feedesc>￥120.00</feedesc></wcpayinfo><des>打车报销</des></appmsg></msg>',
      msgTypeCode: 49,
    })
    expect(transfer.kind).toBe('money_flow')
    expect(transfer.cardTitle).toBe('转账 ￥120.00')

    const fileMsg = formatWechatImportMessage({
      content: '<msg><appmsg><type>6</type><title>架构设计.pdf</title></appmsg></msg>',
      msgTypeCode: 49,
    })
    expect(fileMsg.kind).toBe('card')
    expect(fileMsg.text).toBe('[文件] 架构设计.pdf')

    const linkMsg = formatWechatImportMessage({
      content: '<msg><appmsg><type>5</type><title>产品文档</title><des>摘要</des></appmsg></msg>',
      msgTypeCode: 49,
    })
    expect(linkMsg.kind).toBe('card')
    expect(linkMsg.text).toBe('[链接] 产品文档')

    const chatRecord = formatWechatImportMessage({
      content: '<msg><appmsg><type>19</type><title>产品群的聊天记录</title></appmsg></msg>',
      msgTypeCode: 49,
    })
    expect(chatRecord.kind).toBe('chat_record')
    expect(chatRecord.cardTitle).toBe('产品群的聊天记录')
  })

  it('hashes fallback recordId without leaking raw wxid and caches group member pages (F6/F7)', async () => {
    let memberFetches = 0
    const runtime = {
      requireSession: async () => ({ userId: 11, refreshToken: 'r', accessToken: 'a' }),
      stateStore: { uniqueCode: async () => 'secret-unique-code-for-f6-f7' },
      authenticatedRelationPost: async (path: string) => {
        if (path === '/api/v1/entity/wechat-import-conversations/list') {
          return {
            conversations: [{ import_session_key: 'wxid_secret_leak_999', name: '测试群', ext_is_group: true, message_count: 1, last_send_at: 1_760_000_000 }],
            total: 1,
            has_more: false,
          }
        }
        if (path === '/api/v1/entity/wechat-import-conversation-records/list') {
          return {
            records: [{ content: '无ID记录', sender_display_name: '甲', sender_is_self: false, send_at: 1_760_000_001, msg_type: 0 }],
            avatar_map: {},
            total: 1,
            has_more: false,
          }
        }
        if (path === '/api/v1/entity/wechat-import-group-members/list') {
          memberFetches += 1
          return {
            members: [
              { name: '成员1', message_count: 5 },
              { name: '成员2', message_count: 4 },
              { name: '成员3', message_count: 3 },
            ],
            inactive_speakers: [],
          }
        }
        return {}
      },
    } as unknown as ServiceRuntime

    const service = new WechatService(runtime)
    const convPage = await service.queryUi({ op: 'conversations' }) as { conversations: ArkmeWechatUiConversation[] }
    const convRef = convPage.conversations[0]!.conversationRef

    const msgPage = await service.queryUi({ op: 'messages', conversationRef: convRef })
    expect(JSON.stringify(msgPage)).not.toContain('wxid_secret_leak_999')

    const m1 = await service.queryUi({ op: 'groupMembers', conversationRef: convRef, limit: 2 }) as { members: unknown[]; nextCursor?: string }
    const m2 = await service.queryUi({ op: 'groupMembers', conversationRef: convRef, limit: 2, cursor: m1.nextCursor }) as { members: unknown[] }
    expect(m1.members).toHaveLength(2)
    expect(m2.members).toHaveLength(1)
    expect(memberFetches).toBe(1)
  })

  it('enforces MediaService wechatImport runtime avatar allowlist, OSS STS signing with Range/206, and cross-account isolation (F8)', async () => {
    let activeUserId = 11
    const fetchedRequests: Array<{ url: string; init?: RequestInit }> = []
    const runtime = {
      config: { environment: 'test' as const },
      requireSession: async () => ({ userId: activeUserId, refreshToken: `rt-${String(activeUserId)}`, accessToken: 'at' }),
      authenticatedAuthGet: async (path: string) => {
        expect(path).toContain('/api/v1/synch/get/sts-credentials?md_5_user_id=')
        return {
          access_key_id: 'STS.TESTKEY',
          access_key_secret: 'test-secret-key',
          security_token: 'sts-token-123',
          expiration: new Date(Date.now() + 30 * 60_000).toISOString(),
        }
      },
      fetchImpl: async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = input instanceof URL ? input.toString() : String(input)
        fetchedRequests.push({ url, ...(init ? { init } : {}) })
        if (url.startsWith('https://wx.qlogo.cn/')) {
          return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { 'content-type': 'audio/mpeg' } })
      },
    } as unknown as ServiceRuntime

    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    const avatarRef = media.issueWechatImportAvatarRef(11, 'http://wx.qlogo.cn/mmopen/vi_32/abc/132')!
    const avatarRes = await media.fetchMedia(avatarRef)
    expect(avatarRes.response.status).toBe(200)
    expect(fetchedRequests[0]?.url).toBe('https://wx.qlogo.cn/mmopen/vi_32/abc/132')
    expect(fetchedRequests[0]?.init?.redirect).toBe('error')

    const voiceRef = media.issueWechatImportMediaRef(11, { ossKey: '11/media/voice.mp3', mimeType: 'audio/mpeg' })!
    const voiceRes = await media.fetchMedia(voiceRef, 'bytes=0-3')
    expect(voiceRes.response.status).toBe(206)
    expect(fetchedRequests[1]?.url).toContain('https://jotmo-import-test.oss-cn-hangzhou.aliyuncs.com/11/media/voice.mp3')
    expect(fetchedRequests[1]?.url).toContain('Signature=')
    expect(fetchedRequests[1]?.init?.redirect).toBe('error')
    expect((fetchedRequests[1]?.init?.headers as Record<string, string>)?.Range).toBe('bytes=0-3')

    // Cross-account replay must be rejected
    activeUserId = 22
    await expect(media.fetchMedia(voiceRef)).rejects.toThrow()
    media.dispose()
  })

  it('validates wechat.query host-api parameters and invalidates directory cache on authChanged (F4/F8)', async () => {
    const fakeService = { wechatQuery: vi.fn() } as unknown as ArkmeService
    await expect(dispatchArkmeHostOperation(fakeService, 'wechat.query', { op: 'unknown' })).rejects.toThrow('不支持的微信导入查询操作')
    await expect(dispatchArkmeHostOperation(fakeService, 'wechat.query', { op: 'conversations', limit: 0 })).rejects.toThrow('分页条数参数无效')
    await expect(dispatchArkmeHostOperation(fakeService, 'wechat.query', { op: 'messages', conversationRef: 'x', messageType: 'bad' })).rejects.toThrow('消息类型筛选参数无效')
    await expect(dispatchArkmeHostOperation(fakeService, 'wechat.query', { op: 'messages', conversationRef: 'x', callType: 'bad' })).rejects.toThrow('通话类型筛选参数无效')

    callArkmeMock.mockResolvedValueOnce({
      conversations: [makeConversation(1)],
      total: 1,
      hasMore: false,
    })
    await wechatImportDirectoryStore.ensureLoaded('test:11', { force: true })
    expect(wechatImportDirectoryStore.snapshot('test:11').total).toBe(1)

    const controller = new ArkmeUiController()
    controller.authChanged(false)
    expect(wechatImportDirectoryStore.snapshot('test:11').total).toBe(0)
    expect(wechatImportDirectoryStore.snapshot('test:11').status).toBe('unknown')
  })

  it('publishes WeChat & DingTalk directory transitions via ArkmeUiController with mutual exclusion and pinning support (R2 F3/F4)', () => {
    expect(validDirectoryPreferenceKey('wechat_import')).toBe(true)
    expect(validDirectoryPreferenceKey('dingtalk_archive')).toBe(true)
    const normalized = normalizeLocalDirectoryPreferences({
      wechat_import: { pinned: true, pinnedAt: 1_760_000_000_000 },
      dingtalk_archive: { pinned: true, pinnedAt: 1_760_000_001_000 },
    })
    expect(normalized.wechat_import?.pinned).toBe(true)
    expect(normalized.wechat_import?.pinnedAt).toBe(1_760_000_000_000)
    expect(normalized.dingtalk_archive?.pinned).toBe(true)
    expect(normalized.dingtalk_archive?.pinnedAt).toBe(1_760_000_001_000)

    const controller = new ArkmeUiController()
    controller.authChanged(true, true)
    const snapshots: Array<{ open?: boolean | undefined; kind?: string | undefined; convRef?: string | undefined }> = []
    const unsub = controller.subscribe(() => {
      const s = controller.getSnapshot()
      snapshots.push({
        open: s.wechatImportDirectoryOpen,
        kind: s.wechatImportTarget?.kind,
        convRef: s.wechatImportTarget?.kind === 'conversation' ? s.wechatImportTarget.conversation.conversationRef : undefined,
      })
    })
    controller.openWechatImportDirectory()
    expect(controller.getSnapshot().wechatImportDirectoryOpen).toBe(true)
    expect(controller.getSnapshot().dingtalkArchiveDirectoryOpen).toBeUndefined()

    // Opening DingTalk directory closes WeChat directory cleanly
    controller.openDingTalkArchiveDirectory()
    expect(controller.getSnapshot().dingtalkArchiveDirectoryOpen).toBe(true)
    expect(controller.getSnapshot().wechatImportDirectoryOpen).toBeUndefined()
    controller.showDingTalkArchive({
      kind: 'chat',
      chat: { scope: 'a'.repeat(64), cid: 'b'.repeat(64), kind: 'group', chat: '研发群', count: 5, lastAt: 1000 },
    })
    expect(controller.getSnapshot().mode).toBe('dingtalk-archive')
    expect(controller.getSnapshot().dingtalkArchiveTarget?.kind).toBe('chat')
    controller.closeDingTalkArchiveDirectory()
    expect(controller.getSnapshot().dingtalkArchiveDirectoryOpen).toBeUndefined()

    controller.openWechatImportDirectory()
    controller.showWechatImport({ kind: 'phones' })
    expect(controller.getSnapshot().mode).toBe('wechat-import')
    expect(controller.getSnapshot().wechatImportTarget?.kind).toBe('phones')

    controller.showWechatImport({ kind: 'common-groups' })
    expect(controller.getSnapshot().wechatImportTarget?.kind).toBe('common-groups')

    const c1 = makeConversation(1)
    const c2 = makeConversation(2)
    controller.showWechatImport({ kind: 'conversation', conversation: c1 })
    expect(controller.getSnapshot().wechatImportTarget?.kind).toBe('conversation')
    controller.showWechatImport({ kind: 'conversation', conversation: c2 })
    expect(
      controller.getSnapshot().wechatImportTarget?.kind === 'conversation'
        ? (controller.getSnapshot().wechatImportTarget as { kind: 'conversation'; conversation: ArkmeWechatUiConversation }).conversation.conversationRef
        : '',
    ).toBe(c2.conversationRef)

    controller.closeWechatImportDirectory()
    expect(controller.getSnapshot().wechatImportDirectoryOpen).toBeUndefined()
    expect(snapshots.length).toBeGreaterThanOrEqual(6)
    unsub()
  })

  it('reuses cached OSS client across requests and signs HEAD requests with HEAD method (R2 F6/F7)', async () => {
    const fetched: Array<{ url: string; method?: string | undefined }> = []
    const runtime = {
      config: { environment: 'test' as const },
      requireSession: async () => ({ userId: 11, refreshToken: 'rt-reuse', accessToken: 'at' }),
      authenticatedAuthGet: async () => ({
        access_key_id: 'STS.REUSE',
        access_key_secret: 'reuse-secret',
        security_token: 'sts-reuse-token',
        expiration: new Date(Date.now() + 30 * 60_000).toISOString(),
      }),
      fetchImpl: async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = input instanceof URL ? input.toString() : String(input)
        fetched.push({ url, method: init?.method })
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
      },
    } as unknown as ServiceRuntime

    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    const ref = media.issueWechatImportMediaRef(11, { ossKey: '11/media/clip.mp4', mimeType: 'video/mp4' })!
    const getRes = await media.fetchMedia(ref, undefined, undefined, false, 'GET')
    const headRes = await media.fetchMedia(ref, undefined, undefined, false, 'HEAD')
    expect(getRes.response.status).toBe(200)
    expect(headRes.response.status).toBe(200)
    expect(fetched).toHaveLength(2)
    expect(fetched[0]?.method).toBeUndefined()
    expect(fetched[1]?.method).toBe('HEAD')
    // Signatures for GET vs HEAD must differ because OSS V1 canonicalizes HTTP verb
    const sigGet = new URL(fetched[0]!.url).searchParams.get('Signature')
    const sigHead = new URL(fetched[1]!.url).searchParams.get('Signature')
    expect(sigGet).toBeTruthy()
    expect(sigHead).toBeTruthy()
    expect(sigGet).not.toBe(sigHead)
    media.dispose()
  })

  it('decouples detail and delayed/failing groupMembers loading and handles phones/commonGroups loadMore errors (R2 F1/F2/F5/F8)', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    try {
      const groupConv = makeConversation(3, { isGroup: true, name: '研发群' })
      let memberCalls = 0
      let resolveDelayedMembers!: (value: unknown) => void
      let memberSignal: AbortSignal | undefined

      callArkmeMock.mockImplementation(async (_op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
        if (params.op === 'messages') {
          return { conversationRef: groupConv.conversationRef, messages: [], total: 0, hasMore: false }
        }
        if (params.op === 'detail') {
          return {
            conversationRef: groupConv.conversationRef,
            name: '研发群',
            isGroup: true,
            messageCount: 12,
            voiceCount: 0,
            imageCount: 1,
            emojiCount: 0,
            videoCount: 0,
            groupMemberCount: 2,
            isBound: false,
            hasBoundChat: false,
          }
        }
        if (params.op === 'groupMembers') {
          memberCalls += 1
          memberSignal = signal
          if (memberCalls === 1) {
            return await new Promise((_, reject) => {
              resolveDelayedMembers = () => reject(new Error('群成员网络超时'))
            })
          }
          return {
            conversationRef: groupConv.conversationRef,
            members: [{ name: '群主小王', messageCount: 8, isOwner: true, isFriend: true, isMe: false, isInGroup: true }],
            total: 1,
            hasMore: false,
          }
        }
        if (params.op === 'phones') {
          if (!params.cursor) {
            return {
              phones: [{ phone: '13800138000', occurrenceCount: 2, lastSeenAtMillis: 1_760_000_000_000, evidence: [], isRegistered: false }],
              total: 2,
              hasMore: true,
              nextCursor: 'phones-p2',
            }
          }
          throw new Error('手机号分页失败')
        }
        if (params.op === 'commonGroups') {
          if (!params.cursor) {
            return {
              friends: [{ name: '共同好友甲', commonGroupCount: 3, sampleGroupNames: ['研发群'], sampleConversationRefs: [groupConv.conversationRef] }],
              total: 2,
              hasMore: true,
              nextCursor: 'cg-p2',
            }
          }
          throw new Error('共同群分页失败')
        }
        return {}
      })

      const root = createRoot(container)
      await act(async () => {
        root.render(
          <ArkmeWechatImportSurface
            accountScope="test:11"
            target={{ kind: 'conversation', conversation: groupConv }}
            onOpenBoundSource={() => {}}
            onSelectConversationRef={() => {}}
          />,
        )
      })

      // Open detail drawer via top-right ··· menu: detail resolves immediately, groupMembers stays pending without being aborted by setDetail
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-more-toggle="true"]')?.click()
      })
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-menu-item="detail"]')?.click()
      })
      expect(memberSignal?.aborted).toBe(false)
      expect(container.textContent).toContain('微信群聊')

      // First groupMembers load fails -> retry button must appear and recover
      await act(async () => { resolveDelayedMembers(undefined) })
      expect(container.textContent).toContain('群成员网络超时')
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-members-retry="true"]')?.click()
      })
      expect(container.textContent).toContain('群主小王')

      // Phones loadMore failure displays error cleanly without unhandled rejection
      await act(async () => {
        root.render(
          <ArkmeWechatImportSurface
            accountScope="test:11"
            target={{ kind: 'phones' }}
            onOpenBoundSource={() => {}}
            onSelectConversationRef={() => {}}
          />,
        )
      })
      const phonesMoreBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '加载更多')
      await act(async () => { phonesMoreBtn?.click() })
      expect(container.textContent).toContain('手机号分页失败')

      // Common groups loadMore failure displays error cleanly without unhandled rejection
      await act(async () => {
        root.render(
          <ArkmeWechatImportSurface
            accountScope="test:11"
            target={{ kind: 'common-groups' }}
            onOpenBoundSource={() => {}}
            onSelectConversationRef={() => {}}
          />,
        )
      })
      const cgMoreBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '加载更多')
      await act(async () => { cgMoreBtn?.click() })
      expect(container.textContent).toContain('共同群分页失败')

      await act(async () => { root.unmount() })
    } finally {
      container.remove()
    }
  })

  it('filters per-conversation phones and resolves private-chat common groups host-side without leaking raw wxid/window_id/sample_group_keys', async () => {
    let activeUserId = 11
    const runtime = {
      requireSession: async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref' }),
      stateStore: { uniqueCode: async () => 'test-secret-code-123456' },
      authenticatedRelationPost: async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/entity/wechat-import-conversations/list') {
          return {
            conversations: [
              {
                import_session_key: 'wxid_peer_alice',
                ext_id: 'wxid_peer_alice',
                name: 'Alice',
                ext_is_group: false,
                message_count: 18,
                last_send_at: 1_760_000_000,
              },
              {
                import_session_key: '10001@chatroom',
                ext_id: '10001@chatroom',
                name: '产品攻坚群',
                ext_is_group: true,
                message_count: 200,
                last_send_at: 1_760_001_000,
              },
            ],
            total: 2,
            has_more: false,
            next_offset: 2,
          }
        }
        if (path === '/api/v1/entity/wechat-import-conversation-detail') {
          expect(body.import_session_key).toBe('wxid_peer_alice')
          return {
            import_session_key: 'wxid_peer_alice',
            wechat_id: 'wxid_peer_alice',
            name: 'Alice',
            ext_is_group: false,
            message_count: 18,
            common_group_count: 3,
          }
        }
        if (path === '/api/v1/entity/wechat-import-phones/list') {
          return {
            phones: [
              {
                phone: '13900139000',
                confidence: 0.95,
                task_status: 'verified',
                phone_province: '广东',
                phone_city: '深圳',
                occurrence_count: 2,
                last_send_at: 1_760_000_200,
                is_registered: true,
                registered_nick_name: 'Alice',
                evidence: [
                  { window_id: 'wxid_peer_alice', why: '用户自述手机号', content: '我手机 13900139000', send_at: 1_760_000_200 },
                  { window_id: 'wxid_other_bob', why: '无关', content: '无关会话', send_at: 1_760_000_300 },
                ],
              },
              {
                phone: '13800138000',
                occurrence_count: 1,
                last_seen_at: 1_760_000_100,
                evidence: [
                  { window_id: 'wxid_other_bob', sender_name: 'Bob', content_snippet: '仅在其他会话出现', send_at: 1_760_000_100 },
                ],
              },
            ],
            total: 2,
            has_more: false,
            next_offset: 2,
          }
        }
        if (path === '/api/v1/entity/wechat-import-common-groups/list') {
          return {
            friends: [
              {
                wxid: 'wxid_peer_alice',
                name: 'Alice',
                common_group_count: 3,
                sample_group_keys: ['10001@chatroom', '20002@chatroom'],
                sample_group_names: ['产品攻坚群', '未导入老群'],
                last_send_at: 1_760_000_500,
              },
            ],
            total: 1,
            has_more: false,
            next_offset: 1,
          }
        }
        return {}
      },
    } as unknown as ServiceRuntime

    const service = new WechatService(runtime)
    const listPage = await service.queryUi({ op: 'conversations', limit: 50 }) as { conversations: ArkmeWechatUiConversation[] }
    const aliceRef = listPage.conversations[0]!.conversationRef

    const detailRes = await service.queryUi({ op: 'detail', conversationRef: aliceRef }) as { commonGroupCount?: number }
    expect(detailRes.commonGroupCount).toBe(3)

    const phonesRes = await service.queryUi({ op: 'conversationPhones', conversationRef: aliceRef }) as {
      phones: Array<{ phone: string; location?: string; confidence?: number; evidence: Array<{ contentSnippet?: string }> }>
      truncated: boolean
    }
    expect(phonesRes.truncated).toBe(false)
    expect(phonesRes.phones).toHaveLength(1)
    expect(phonesRes.phones[0]!.phone).toBe('13900139000')
    expect(phonesRes.phones[0]!.location).toBe('广东 深圳')
    expect(phonesRes.phones[0]!.confidence).toBe(0.95)
    expect(phonesRes.phones[0]!.evidence).toHaveLength(1)
    expect(JSON.stringify(phonesRes)).not.toContain('wxid_peer_alice')
    expect(JSON.stringify(phonesRes)).not.toContain('wxid_other_bob')
    expect(JSON.stringify(phonesRes)).not.toContain('window_id')

    const commonRes = await service.queryUi({ op: 'conversationCommonGroups', conversationRef: aliceRef }) as {
      totalCount: number
      isPartial: boolean
      groups: Array<{ name: string; isImported: boolean; conversationRef?: string }>
    }
    expect(commonRes.totalCount).toBe(3)
    expect(commonRes.isPartial).toBe(true)
    expect(commonRes.groups).toHaveLength(2)
    expect(commonRes.groups[0]).toMatchObject({ name: '产品攻坚群', isImported: true })
    expect(commonRes.groups[0]!.conversationRef).toMatch(/^arkme-wechat-conversation-v1\./)
    expect(commonRes.groups[1]).toMatchObject({ name: '未导入老群', isImported: false })
    expect(commonRes.groups[1]!.conversationRef).toBeUndefined()
    expect(JSON.stringify(commonRes)).not.toContain('wxid_peer_alice')
    expect(JSON.stringify(commonRes)).not.toContain('10001@chatroom')
    expect(JSON.stringify(commonRes)).not.toContain('20002@chatroom')

    // Cross-account replay must fail
    activeUserId = 22
    await expect(service.queryUi({ op: 'conversationPhones', conversationRef: aliceRef })).rejects.toThrow('不匹配')
    await expect(service.queryUi({ op: 'conversationCommonGroups', conversationRef: aliceRef })).rejects.toThrow('不匹配')
  })

  it('exposes top-right ··· menu insight panels for private chats (detail/phones/common-groups jump) and group chats (active + inactive members)', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    try {
      const privateConv = makeConversation(1, { isGroup: false, name: '产品老张' })
      const groupConv = makeConversation(3, { isGroup: true, name: '产品攻坚群' })
      const onSelectConversationRef = vi.fn()

      callArkmeMock.mockImplementation(async (_op: string, params: Record<string, unknown>) => {
        if (params.op === 'messages') {
          return { conversationRef: params.conversationRef, messages: [], total: 0, hasMore: false }
        }
        if (params.op === 'detail') {
          if (params.conversationRef === privateConv.conversationRef) {
            return {
              conversationRef: privateConv.conversationRef,
              name: '产品老张',
              isGroup: false,
              messageCount: 15,
              voiceCount: 1,
              imageCount: 2,
              emojiCount: 0,
              videoCount: 0,
              commonGroupCount: 2,
              isBound: false,
              hasBoundChat: false,
            }
          }
          return {
            conversationRef: groupConv.conversationRef,
            name: '产品攻坚群',
            isGroup: true,
            messageCount: 99,
            voiceCount: 0,
            imageCount: 5,
            emojiCount: 1,
            videoCount: 0,
            groupOwnerName: '群主小王',
            groupMemberCount: 3,
            groupCommonFriendCount: 2,
            isBound: false,
            hasBoundChat: false,
          }
        }
        if (params.op === 'conversationPhones') {
          return {
            conversationRef: params.conversationRef,
            phones: [{
              phone: '13900139000',
              confidence: 0.92,
              location: '湖北武汉',
              occurrenceCount: 1,
              lastSeenAtMillis: 1_760_000_000_000,
              evidence: [{ senderName: '产品老张', contentSnippet: '联系我 13900139000', sendAtMillis: 1_760_000_000_000 }],
            }],
            truncated: false,
          }
        }
        if (params.op === 'conversationCommonGroups') {
          return {
            conversationRef: params.conversationRef,
            totalCount: 2,
            isPartial: false,
            groups: [
              { name: '产品攻坚群', conversationRef: groupConv.conversationRef, isImported: true },
              { name: '未导入历史群', isImported: false },
            ],
          }
        }
        if (params.op === 'groupMembers') {
          return {
            conversationRef: groupConv.conversationRef,
            members: [
              { name: '群主小王', messageCount: 20, isOwner: true, isFriend: true, isMe: false, isInGroup: true },
              { name: '离职同事乙', messageCount: 4, isOwner: false, isFriend: false, isMe: false, isInGroup: false },
            ],
            total: 2,
            hasMore: false,
          }
        }
        return {}
      })

      const root = createRoot(container)
      await act(async () => {
        root.render(
          <ArkmeWechatImportSurface
            accountScope="test:11"
            target={{ kind: 'conversation', conversation: privateConv }}
            onOpenBoundSource={() => {}}
            onSelectConversationRef={onSelectConversationRef}
          />,
        )
      })

      // Private chat ··· menu shows detail, phones, common-groups (not group-members)
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-more-toggle="true"]')?.click()
      })
      expect(container.querySelector('[data-arkme-wechat-menu-item="detail"]')).not.toBeNull()
      expect(container.querySelector('[data-arkme-wechat-menu-item="phones"]')).not.toBeNull()
      expect(container.querySelector('[data-arkme-wechat-menu-item="common-groups"]')).not.toBeNull()
      expect(container.querySelector('[data-arkme-wechat-menu-item="group-members"]')).toBeNull()

      // Switch to common groups and click imported group to jump
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-menu-item="common-groups"]')?.click()
      })
      expect(container.textContent).toContain('产品攻坚群')
      expect(container.textContent).toContain('未导入历史群')
      const jumpBtn = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes('产品攻坚群'))
      await act(async () => { jumpBtn?.click() })
      expect(onSelectConversationRef).toHaveBeenCalledWith(expect.objectContaining({
        conversationRef: groupConv.conversationRef,
        isGroup: true,
      }))

      // Switch to per-conversation phones
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-more-toggle="true"]')?.click()
      })
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-menu-item="phones"]')?.click()
      })
      expect(container.textContent).toContain('13900139000')
      expect(container.textContent).toContain('湖北武汉')

      // Group chat ··· menu shows group-members and splits active vs 已退群但发过言
      await act(async () => {
        root.render(
          <ArkmeWechatImportSurface
            accountScope="test:11"
            target={{ kind: 'conversation', conversation: groupConv }}
            onOpenBoundSource={() => {}}
            onSelectConversationRef={onSelectConversationRef}
          />,
        )
      })
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-more-toggle="true"]')?.click()
      })
      expect(container.querySelector('[data-arkme-wechat-menu-item="group-members"]')).not.toBeNull()
      expect(container.querySelector('[data-arkme-wechat-menu-item="common-groups"]')).toBeNull()

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-arkme-wechat-menu-item="group-members"]')?.click()
      })
      expect(container.textContent).toContain('群主小王')
      expect(container.textContent).toContain('已退群但发过言')
      expect(container.textContent).toContain('离职同事乙')

      await act(async () => { root.unmount() })
    } finally {
      container.remove()
    }
  })
})
