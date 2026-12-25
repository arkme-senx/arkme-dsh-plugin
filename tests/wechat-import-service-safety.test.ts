import { describe, expect, it, vi } from 'vitest'
import { MediaService, normalizeWechatAvatarUrl, normalizeWechatImportOssKey } from '../src/services/media-service.js'
import { normalizeLocalDirectoryPreferences, validDirectoryPreferenceKey } from '../src/local-directory-preferences.js'
import { WechatService, normalizeWechatTimestampMillis, resolveWechatDisplayName } from '../src/services/wechat-service.js'
import { createArkmeWechatToolDefinitions } from '../src/tools/business/wechat/index.js'
import type { ServiceRuntime } from '../src/services/service.js'
import type { ArkmeWechatUiConversation } from '../src/wechat-import-contract.js'

describe('WeChat import media, service & SSRF safety guards', () => {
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

  it('reuses cached OSS client across requests and signs HEAD requests with HEAD method (R2 F6/F7)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-25T00:00:00.000Z'))
    let authGetCalls = 0
    const fetched: Array<{ url: string; method?: string | undefined }> = []
    const runtime = {
      config: { environment: 'test' as const },
      requireSession: async () => ({ userId: 11, refreshToken: 'rt-reuse', accessToken: 'at' }),
      authenticatedAuthGet: async () => {
        authGetCalls += 1
        return {
          access_key_id: 'STS.REUSE',
          access_key_secret: 'reuse-secret',
          security_token: 'sts-reuse-token',
          expiration: new Date(Date.now() + 30 * 60_000).toISOString(),
        }
      },
      fetchImpl: async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = input instanceof URL ? input.toString() : String(input)
        fetched.push({ url, method: init?.method })
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
      },
    } as unknown as ServiceRuntime

    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    try {
      const ref = media.issueWechatImportMediaRef(11, { ossKey: '11/media/clip.mp4', mimeType: 'video/mp4' })!
      const getRes = await media.fetchMedia(ref, undefined, undefined, false, 'GET')
      const cache = (media as unknown as {
        ossCredentialCache: Map<string, { wechatImportClient?: { signatureUrl: (name: string, options?: Record<string, unknown>) => string } }>
      }).ossCredentialCache
      const cachedClientAfterGet = cache.get('11:rt-reuse')?.wechatImportClient
      expect(cachedClientAfterGet).toBeDefined()
      const sigSpy = vi.spyOn(cachedClientAfterGet!, 'signatureUrl')

      const headRes = await media.fetchMedia(ref, undefined, undefined, false, 'HEAD')
      expect(getRes.response.status).toBe(200)
      expect(headRes.response.status).toBe(200)
      expect(authGetCalls).toBe(1)
      expect(cache.get('11:rt-reuse')?.wechatImportClient).toBe(cachedClientAfterGet)
      expect(sigSpy).toHaveBeenCalledTimes(1)
      expect(sigSpy).toHaveBeenCalledWith('11/media/clip.mp4', expect.objectContaining({ method: 'HEAD' }))
      expect(fetched).toHaveLength(2)
      expect(fetched[0]?.method).toBeUndefined()
      expect(fetched[1]?.method).toBe('HEAD')
      const urlGet = new URL(fetched[0]!.url)
      const urlHead = new URL(fetched[1]!.url)
      expect(urlGet.searchParams.get('Expires')).toBe(urlHead.searchParams.get('Expires'))
      const sigGet = urlGet.searchParams.get('Signature')
      const sigHead = urlHead.searchParams.get('Signature')
      expect(sigGet).toBeTruthy()
      expect(sigHead).toBeTruthy()
      expect(sigGet).not.toBe(sigHead)
    } finally {
      media.dispose()
      vi.useRealTimers()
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

  it('silently drops retired wechat_import and dingtalk_archive directory preference keys', () => {
    expect(validDirectoryPreferenceKey('wechat_import')).toBe(false)
    expect(validDirectoryPreferenceKey('dingtalk_archive')).toBe(false)
    const normalized = normalizeLocalDirectoryPreferences({
      'builtin:arko': { pinned: true, pinnedAt: 1_760_000_000_000 },
      wechat_import: { pinned: true, pinnedAt: 1_760_000_000_000 },
      dingtalk_archive: { pinned: true, pinnedAt: 1_760_000_001_000 },
    })
    expect(normalized['builtin:arko']?.pinned).toBe(true)
    expect(normalized.wechat_import).toBeUndefined()
    expect(normalized.dingtalk_archive).toBeUndefined()
  })
})
