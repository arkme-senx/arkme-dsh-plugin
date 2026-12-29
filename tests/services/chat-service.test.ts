import { RuntimeBotDisplayProfilesReader } from '../../src/services/chat-sender-display-reader.js'
import { describe, expect, it, vi } from 'vitest'
import { createHash, createHmac } from 'node:crypto'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { ArkmeRequestQueueOverflowError, ArkmeStaleRequestError } from '../../src/request-coordinator.js'
import { EncryptedReferenceCodec } from '../../src/encrypted-reference.js'
import { ArkoService } from '../../src/services/arko-service.js'
import { BotService } from '../../src/services/bot-service.js'
import { ChatService, projectArkmeConversationMemberJoinEvents } from '../../src/services/chat-service.js'
import { GroupAiPolishService } from '../../src/services/group-ai-polish-service.js'
import { MediaService } from '../../src/services/media-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { RecordService } from '../../src/services/record-service.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { SourceService } from '../../src/services/source-service.js'
import { dispatchArkmeHostOperation } from '../../src/host-api.js'
import { createArkmeSdk } from '../../src/sdk/index.js'
import { createArkmeCoreToolDefinitions } from '../../src/tools/index.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

function snapshotActionRef(input: Partial<Record<string, unknown>> = {}): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    sourceKind: 'chat_relation',
    userId: 42,
    sourceOwnerRef: 'chat-1',
    chatSessionUid: 'chat-1',
    relationUid: 'rel-snapshot-1',
    recordOwnerUserId: 42,
    recordUid: 'record-snapshot-1',
    senderUserId: 42,
    senderName: '测试用户',
    title: '',
    textContent: '',
    sendAtMillis: 1_786_000_003_000,
    sourceSequence: 9,
    templateKind: 1,
    displayKind: 0,
    imageCount: 0,
    voiceCount: 0,
    fileCount: 0,
    fileNames: [],
    ...input,
  })).toString('base64url')
  const signature = createHmac('sha256', 'snapshot-test-signing-key').update(payload).digest('base64url')
  return `arkme-message-action-v1.${payload}.${signature}`
}

function messageActionPayload(actionRef: string): Record<string, unknown> {
  const [, payload = ''] = actionRef.split('.')
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
}

function chatMemberRef(
  viewerUserId: number,
  chatSessionUid: string,
  targetUserId: number | string,
  signingKey = 'member-signing-key',
): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    viewerUserId,
    chatSessionUid,
    targetUserId,
  }), 'utf8').toString('base64url')
  const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
  return `arkme-chat-member-v1.${payload}.${signature}`
}

async function chatTimelineItemKeyForTest(
  userId: number,
  chatSessionUid: string,
  relationUid: string,
): Promise<string> {
  return `timeline:${String(userId)}:${chatSessionUid}:${relationUid}`
}

describe('ChatService', () => {
  it.each(['private_chat', 'group_chat'] as const)('keeps %s preview reads separate from read cursor mutation', async kind => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const authenticatedChatPost = vi.fn().mockResolvedValue({ items: [], has_more: false })
    const openSourceRef = vi.fn(async () => ({ kind, ownerRef: 'owner-session' }))
    const runtime = { config, stateStore: { uniqueCode: async () => 'fixture-key' }, requireSession: async () => session, authenticatedChatPost }
    const chat = new ChatService(runtime as never,
      { openSourceRef, sourceItem: async () => ({ kind }) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { queryGroupAiPolishConfig: async () => { throw new Error('optional decoration unavailable') },
        queryGroupAiPolishNotices: async () => { throw new Error('optional decoration unavailable') } } as never, {} as never)
    const signal = new AbortController().signal
    await chat.readSource('signed-access-reference', { limit: 40, signal })
    await chat.readSource('signed-access-reference', { limit: 40, cursor: { beforeSequence: 12 }, signal })
    expect(openSourceRef.mock.calls).toEqual([['signed-access-reference', 42], ['signed-access-reference', 42]])
    expect(authenticatedChatPost.mock.calls.map(call => call.slice(0, 4))).toEqual([
      ['/api/v1/chat/timeline/page', { chat_session_uid: 'owner-session', before_seq: 0, limit: 40 }, session, signal],
      ['/api/v1/chat/timeline/page', { chat_session_uid: 'owner-session', before_seq: 12, limit: 40 }, session, signal],
    ])
  })

  it.each(['hidden', 'parent-only'] as const)('loads Bot details only for renderable content: %s', async scenario => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const botItem = { relation: { record_uid: 'bot', sender_actor_kind: 2, sender_bot_uid: 'bot', sender_user_id: 9001 },
      record: { status: 1, payload: { text_content: 'Bot text' } } }
    const item = scenario === 'hidden' ? { ...botItem, record: { status: 0, payload: {} } }
      : { relation: { record_uid: 'child', sender_user_id: 7 }, record: { status: 1, payload: {} }, extension_parent_preview: botItem }
    const read = vi.fn(async (path: string) => path === '/api/v1/chats/display-snapshots' ? { items: [{
      session: { chat_session_uid: 'chat' }, bot_participants: [{ chat_session_uid: 'chat', bot_uid: 'bot', display_name_snapshot: '父消息机器人' }],
    }] } : { items: [item] })
    const runtime = { config, stateStore: { uniqueCode: async () => 'key' }, requireSession: async () => session, authenticatedChatPost: read }
    const chat = new ChatService(runtime as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { publicProfilesByUserIds: async () => new Map() } as never,
      new MediaService(runtime as never, {} as never, {} as never, { recordUid: () => 'record' }),
      {} as never, {} as never, {} as never, { timelineAiPolish: () => undefined } as never, {} as never)
    const result = await chat.readSource('source')
    if (scenario === 'hidden') {
      expect(result.items).toEqual([])
      expect(read).toHaveBeenCalledTimes(1)
    } else {
      expect(result.items[0]?.extensionParent?.senderName).toBe('父消息机器人')
      expect(read).toHaveBeenCalledTimes(2)
    }
  })

  it.each(['page', 'tail', 'around', 'realtime'] as const)('projects Flutter Bot participant identity on the %s path', async path => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const makeItem = (uid: string, relation: Record<string, unknown>) => ({
      relation: { record_uid: uid, ...relation }, record: { status: 1, payload: { text_content: uid } },
    })
    const rawItems = [
      makeItem('bot-a', { sender_actor_kind: 2, sender_bot_uid: 'a', sender_user_id: 42, display_name_snapshot: 'wrong human' }),
      makeItem('bot-b', { sender_actor_kind: 2, sender_bot_uid: 'b', sender_user_id: 9002 }),
      makeItem('removed-bot', { sender_actor_kind: 2, sender_bot_uid: 'removed', sender_user_id: 9003, display_name_snapshot: '历史机器人' }),
      { ...makeItem('human', { sender_actor_kind: 1, sender_user_id: 7, sender_bot_uid: 'a', display_name_snapshot: '群内昵称' }),
        record: { status: 1, payload: { text_content: '@助手甲 hi', mention_metadata: { bot_mentions: [
          { bot_uid: 'a', start_index: 0, length: 4, display_name_snapshot: '助手甲' },
        ] } } },
        extension_parent_preview: makeItem('parent-outside-page', { sender_actor_kind: 2, sender_bot_uid: 'b', sender_user_id: 9002 }) },
      makeItem('incomplete-bot', { sender_actor_kind: 2, sender_user_id: 42 }),
      ...['bot_outbound_253_legacy_outbound-a', 'bot_reply_253_legacy_source__grp_group',
        'bot_reply_legacy_source', '253_botabc~42_1_2~3', 'bot_outbound_253_groupbot_delivery'].map(uid =>
        makeItem(uid, { sender_actor_kind: 1, sender_user_id: 9003 })),
    ]
    const bundle = { session: { chat_session_uid: 'chat' }, bot_participants: [
      { chat_session_uid: 'chat', bot_uid: 'a', display_name_snapshot: '助手甲', extra: { avatar_url: 'https://images.test/a.png' } },
      { chat_session_uid: 'chat', bot_uid: 'b', display_name_snapshot: '', extra: { bot_name: '助手乙' } },
    ] }
    const authenticatedChatPost = vi.fn(async (url: string) => url === '/api/v1/chats/display-snapshots'
      ? { items: [bundle] } : { items: rawItems })
    const runtime = { config, stateStore: { uniqueCode: async () => 'fixture-signing-key' },
      requireSession: async () => session, authenticatedChatPost }
    const media = new MediaService(runtime as never, {} as never, {} as never, { recordUid() { return 'r' } })
    const profile = { sealProfileImageRef: vi.fn(async (_viewer: number, _sender: number) => 'human-avatar'),
      publicProfilesByUserIds: vi.fn(async () => new Map([[7, {}]])) }
    const bot = new BotService(runtime as never, {} as never)
    vi.spyOn(bot, 'senderDisplayProfiles').mockResolvedValue(new Map([['legacy', { displayName: '历史助手' }], ['botabc', { displayName: '旧助手' }]]))
    const displayReader = new RuntimeBotDisplayProfilesReader(runtime as never, bot)
    vi.spyOn(displayReader, 'groupSenderDisplayProfiles').mockResolvedValue(new Map([['groupbot', { displayName: '群内助手' }]]))
    const chat = new ChatService(runtime as never,
      { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
      profile as never, media, {} as never, bot as never,
      { currentUserAgentSourceFallback: () => undefined } as never,
      { timelineAiPolish: () => undefined } as never, {} as never, undefined, undefined, undefined, displayReader)
    const items = path === 'realtime'
      ? await chat.chatTimelineItems({ items: rawItems }, session, 'chat', 'group_chat', bundle)
      : path === 'around'
        ? (await chat.readSourceAround('source', 'bot-a', 42)).items
        : (await chat.readSource('source', { cursor: path === 'tail' ? { afterSequence: 1 } : { beforeSequence: 1 } })).items
    expect(items.map(item => item.senderName)).toEqual(['助手甲', '助手乙', 'Bot', '群内昵称', 'Bot', '历史助手', '历史助手', '历史助手', '旧助手', '群内助手'])
    expect(items[0]).toMatchObject({ isMe: false, avatarRef: expect.stringMatching(/^arkme-bot-image-v1\./) })
    const botKey = (botId: string) => `arkme-bot-directory-v1.${createHmac('sha256', 'fixture-signing-key')
      .update(`arkme-bot-directory-v1:42:${botId}`).digest('base64url')}`
    expect(items[0]?.senderBotDirectoryKey).toBe(botKey('a'))
    expect(items[1]?.senderBotDirectoryKey).toBe(botKey('b'))
    expect(items[3]?.senderBotDirectoryKey).toBeUndefined()
    expect(items[3]?.mentions?.[0]).toMatchObject({ kind: 'bot', botDirectoryKey: botKey('a') })
    expect(items[4]?.senderBotDirectoryKey).toBeUndefined()
    expect(await bot.openBotImageRef(items[0]!.avatarRef!, session.userId)).toMatchObject({ sourceUrl: 'https://images.test/a.png' })
    await expect(bot.openBotImageRef(items[0]!.avatarRef!, 99)).rejects.toThrow('Bot 头像引用无效或已过期')
    await expect(bot.openBotImageRef(items[0]!.avatarRef!, session.userId)).resolves.toMatchObject({ sourceUrl: 'https://images.test/a.png' })
    expect(items.slice(0, 3).every(item => item.memberRef === undefined)).toBe(true)
    expect(items[3]?.memberRef).toMatch(/^arkme-chat-member-v1\./)
    expect(items[3]?.extensionParent?.senderName).toBe('助手乙')
    expect(items[4]?.isMe).toBe(false)
    expect(items[4]?.memberRef).toBeUndefined()
    expect(items.slice(5).every(item => item.memberRef === undefined && !item.isMe)).toBe(true)
    expect(profile.sealProfileImageRef.mock.calls.every(call => call[1] === 7)).toBe(true)
    expect(authenticatedChatPost.mock.calls.filter(([url]) => url === '/api/v1/chats/display-snapshots')).toHaveLength(path === 'realtime' ? 0 : 1)
  })

  it.each(['unavailable', 'wrong-session', 'wrong-participant', 'cancelled', 'stale'] as const)('keeps Bot identity without human lookup when participant data is %s', async scenario => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const controller = new AbortController()
    const raw = { relation: { record_uid: 'bot-message', sender_actor_kind: 2, sender_bot_uid: 'bot', sender_user_id: 9001 },
      record: { status: 1, payload: { text_content: 'Bot reply' } } }
    const runtime = { config, stateStore: { uniqueCode: async () => 'fixture-signing-key' }, requireSession: async () => session,
      authenticatedChatPost: vi.fn(async (url: string) => {
        if (url !== '/api/v1/chats/display-snapshots') return { items: [raw] }
        if (scenario === 'wrong-session') return { items: [{ session: { chat_session_uid: 'other-chat' },
          bot_participants: [{ bot_uid: 'bot', display_name_snapshot: 'Other chat Bot' }] }] }
        if (scenario === 'wrong-participant') return { items: [{ session: { chat_session_uid: 'chat' },
          bot_participants: [{ chat_session_uid: 'other-chat', bot_uid: 'bot', display_name_snapshot: 'Other chat Bot' }] }] }
        if (scenario === 'stale') throw new ArkmeStaleRequestError()
        if (scenario === 'cancelled') controller.abort()
        throw new Error('participant read failed')
      }) }
    const profile = { publicProfilesByUserIds: vi.fn(async () => new Map()), sealProfileImageRef: vi.fn() }
    const chat = new ChatService(runtime as never,
      { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
      profile as never, new MediaService(runtime as never, {} as never, {} as never, { recordUid: () => 'bot-message' }),
      {} as never, {} as never, {} as never, { timelineAiPolish: () => undefined } as never, {} as never)
    const read = () => chat.readSource('source', { cursor: { beforeSequence: 1 }, signal: controller.signal })
    if (scenario === 'cancelled') await expect(read()).rejects.toMatchObject({ name: 'AbortError' })
    else if (scenario === 'stale') await expect(read()).rejects.toBeInstanceOf(ArkmeStaleRequestError)
    else {
      expect((await read()).items[0]).toMatchObject({ senderName: 'Bot', textContent: 'Bot reply', isMe: false })
      expect(profile.sealProfileImageRef).not.toHaveBeenCalled()
      expect(profile.publicProfilesByUserIds).toHaveBeenCalledWith([], session, controller.signal)
    }
  })

  it.each([
    ['', '', '群内昵称'],
    ['', '成员接口备注', '成员接口备注'],
    ['私人备注', '', '私人备注'],
    ['用户昵称', '', '用户昵称'],
  ])('projects only exact remarks ahead of group names (%j, %j)', async (privateRemark, memberRemark, displayName) => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const runtime = { config, stateStore: { uniqueCode: async () => 'member-signing-key' },
      requireSession: async () => session,
      authenticatedChatPost: async () => ({ items: [{ user_id: 7, status: 1, role: 3,
        remark: memberRemark, display_name_snapshot: '群内昵称', display_name: '用户昵称' }] }),
    }
    const source = {
      openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'group' }),
      sourceItem: async () => ({ kind: 'group_chat' }),
      privateChatViewerLabelsByUserIds: async () => new Map([[7, { displayName: privateRemark || '私聊旧快照', remark: privateRemark }]]),
    }
    const profile = { publicProfileSummariesByUserIds: async () => new Map([[7, { displayName: '用户昵称' }]]) }
    const chat = new ChatService(runtime as never, source as never, profile as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const result = await chat.listSourceMembers('source')
    expect(result.items[0]).toMatchObject({ displayName, memberName: '群内昵称', mentionDisplayName: '群内昵称' })
    expect(result.items[0]?.mentionSecondaryName).toBe(privateRemark || memberRemark || undefined)
  })

  it.each(['private_chat', 'group_chat'] as const)('carries partial media evidence through %s page and realtime projections', async kind => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const raw = { relation: { record_uid: 'r', sender_user_id: 42 }, record: { version: 8, status: 1,
      payload: { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a' }, { file_asset_uid: 'b' }] },
        media_display_items: [{ file_asset_uid: 'a', file_name: 'a.png', file_kind: 1, preview_url: 'https://example.test/a' }],
      } } }
    const runtime = { config, stateStore: { uniqueCode: async () => 'fixture-signing-key' },
      requireSession: async () => session, authenticatedChatPost: async () => ({ items: [raw] }) }
    const media = new MediaService(runtime as never, {} as never, {} as never, { recordUid() { return 'r' } })
    const profile = { sealProfileImageRef: async () => 'avatar', publicProfilesByUserIds: async () => new Map() }
    const chat = new ChatService(runtime as never,
      { openSourceRef: async () => ({ kind, ownerRef: 'chat' }), sourceItem: async () => ({ kind }) } as never,
      profile as never, media, {} as never, {} as never,
      { currentUserAgentSourceFallback: () => undefined } as never,
      { timelineAiPolish: () => undefined } as never, {} as never)
    const expected = { templateKind: 2, recordVersion: 8, mediaUnavailable: true, contentBlocks: [{ fileAssetUid: 'a' }] }
    expect((await chat.readSource('source', { cursor: { beforeSequence: 1 } })).items[0]).toMatchObject(expected)
    expect((await chat.chatTimelineItems({ items: [raw] }, session, 'chat', kind))[0]).toMatchObject(expected)
  })

  it.each(['Audio', 'Video'])('projects cancelled and answered %s summaries on both page and realtime paths', async mediaType => {
    const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
    const raw = { relation: { record_uid: 'r', sender_user_id: 42 }, record: { status: 1,
      payload: { template_kind: 5, content_payload: { call_record: { room_id: 'private-call-room', media_type: mediaType, call_result: 'Cancel', caller_id: 42 } } } } }
    const runtime = { config, stateStore: { uniqueCode: async () => 'fixture-signing-key' },
      requireSession: async () => session, authenticatedChatPost: async () => ({ items: [raw] }) }
    const media = new MediaService(runtime as never, {} as never, {} as never, { recordUid() { return 'r' } })
    const chat = new ChatService(runtime as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { sealProfileImageRef: async () => 'avatar', publicProfilesByUserIds: async () => new Map() } as never,
      media, {} as never, {} as never, { currentUserAgentSourceFallback: () => undefined } as never,
      { timelineAiPolish: () => undefined } as never, {} as never)
    const expected = { conversationPreview: `${mediaType === 'Video' ? '视频' : '语音'}通话 已取消`,
      callRecord: { mediaType: mediaType.toLowerCase(), text: '已取消', callRef: expect.stringMatching(/^arkme-call-v1\./), direction: 'outgoing' } }
    expect((await chat.readSource('source', { cursor: { beforeSequence: 1 } })).items[0]).toMatchObject(expected)
    expect((await chat.chatTimelineItems({ items: [raw] }, session, 'chat', 'private_chat'))[0]).toMatchObject(expected)
    Object.assign(raw.record.payload.content_payload.call_record, {
      call_result: 'NormalEnd', duration_sec: mediaType === 'Video' ? 59 : 12,
    })
    const answered = mediaType === 'Video' ? '视频通话 已接听 00:59' : '语音通话 已接听 00:12'
    expect((await chat.readSource('source', { cursor: { beforeSequence: 1 } })).items[0]?.conversationPreview).toBe(answered)
    expect((await chat.chatTimelineItems({ items: [raw] }, session, 'chat', 'private_chat'))[0]?.conversationPreview).toBe(answered)
  })

  it.each(['send_to_self', 'default_category', 'topic'] as const)('submits only authoritative source selectors when forwarding to %s', async targetKind => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => session),
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      authenticatedPost: vi.fn(async (_path: string, body: Record<string, unknown>) => {
        expect(body).not.toHaveProperty('content_payload')
        return { accepted:true,record_uid:body.record_uid,status:1 }
      }),
    }
    const source = { openSourceRef: vi.fn(async (ref: string) => ({
      version: 1, userId: 42, kind: ref === 'source' ? 'private_chat' : targetKind,
      ownerRef: ref === 'source' ? 'chat-1' : 'target', displayName: '测试',
    })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never,
      { createPersonalRecord: runtime.authenticatedPost } as never, {} as never, {} as never, {} as never,
      { invalidateRecordProjection: vi.fn(async () => {}) } as never)
    const actionRef = snapshotActionRef({ textContent: '    code\n', textFormat: 'markdown' })
    await chat.forwardSourceMessages('source', [actionRef], { targetSourceRef: 'target' })
    expect(runtime.authenticatedPost).toHaveBeenCalledWith(
      targetKind === 'topic' ? '/api/v1/topics/records/source-forward/create' : '/api/v1/records/source-forward/create',
      expect.objectContaining({sources:[{record_uid:'record-snapshot-1',chat_session_uid:'chat-1',relation_uid:'rel-snapshot-1'}]}), session, undefined,
    )
  })

  it('retries a personal forward comment with the original identity and account',async()=>{
    const session={userId:42};
    const runtime={config:{maxTextLength:20000},requireSession:async()=>session,stateStore:{uniqueCode:async()=> 'snapshot-test-signing-key'}};
    const source={openSourceRef:async(ref:string)=>({kind:ref==='source'?'private_chat':'send_to_self',ownerRef:ref==='source'?'chat-1':'self'})};
    const record={createPersonalRecord:vi.fn(async()=>({accepted:true,record_uid:'stable-copy',status:1}))};
    const chat=new ChatService(runtime as never,source as never,{} as never,{} as never,record as never,{} as never,{} as never,{} as never,{invalidateRecordProjection:async()=>{}} as never);
    const comment=vi.spyOn(chat,'sendSourceText').mockResolvedValue({sourceRef:'target',itemUid:'comment',status:1,localState:'synced'});
    const options={targetSourceRef:'target',recordUid:'stable-copy',commentText:'固定附言'};
    await chat.forwardSourceMessages('source',[snapshotActionRef()],options);
    await chat.forwardSourceMessages('source',[snapshotActionRef()],options);
    expect(comment.mock.calls[0]?.[2]?.recordUid).toBe(comment.mock.calls[1]?.[2]?.recordUid);
    expect(comment.mock.calls[0]?.[2]?.recordUid).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(comment.mock.calls[0]?.[2]?.expectedUserId).toBe(42);
  });

  it('does not open a departed member private chat under an account changed after event authorization', async () => {
    const runtime = {
      requireSession: vi.fn()
        .mockResolvedValueOnce({ userId: 42 })
        .mockResolvedValueOnce({ userId: 99 }),
      authenticatedChatPost: vi.fn(async () => ({
        event_id: 'leave-1', chat_session_uid: 'group-1', event_type: 'left',
        occurred_at: 100, member_user_id: 88, display_name_snapshot: '李四',
      })),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'group-1' })) }
    const profile = { publicProfileSummariesByUserIds: vi.fn(async () => new Map()) }
    const chat = new ChatService(runtime as never, source as never, profile as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    await expect(chat.memberEvents.openPrivateChat('group-ref', 'leave-1')).rejects.toMatchObject({ code: 'member-events-unavailable' })
    expect(runtime.authenticatedChatPost).toHaveBeenCalledTimes(1)
    expect(profile.publicProfileSummariesByUserIds).not.toHaveBeenCalled()
  })

  it('projects a private-chat extension child with the desktop parent preview contract', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const sourceItem = {
      sourceRef: 'source-private', sourceKey: 'chat:private', kind: 'private_chat' as const,
      displayName: '同事', activeAtMillis: 0, unreadCount: 0,
    }
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => session),
      stateStore: { uniqueCode: vi.fn(async () => 'timeline-extension-signing-key') },
      authenticatedChatPost: vi.fn(async () => ({
        items: [{
          relation: {
            chat_session_uid: 'chat-private', rel_uid: 'relation-child', record_uid: 'record-child',
            record_owner_user_id: 42, sender_user_id: 42, display_name_snapshot: '我', seq: 12,
            attach_at: 1_786_000_010_000,
          },
          record: { status: 1, payload: {
            record_uid: 'record-child', title: '', text_content: '延展正文', template_kind: 1, display_kind: 0,
          } },
          extension_edge: {
            parent_record_uid: 'record-parent', parent_record_owner_user_id: 7,
            root_record_uid: 'record-parent', root_record_owner_user_id: 7,
          },
          extension_parent_preview: {
            relation: {
              chat_session_uid: 'chat-private', rel_uid: 'relation-parent', record_uid: 'record-parent',
              record_owner_user_id: 7, sender_user_id: 7, display_name_snapshot: '同事', seq: 11,
              attach_at: 1_786_000_000_000,
            },
            record: { status: 1, payload: {
              record_uid: 'record-parent', title: '', text_content: '原消息内容', template_kind: 2, display_kind: 0,
            } },
          },
        }],
        has_more: false,
      })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-private', displayName: '同事',
      })),
      sourceItem: vi.fn(async () => sourceItem),
      chatTimelineItemKey: chatTimelineItemKeyForTest,
    }
    const media = {
      recordContentPayload: vi.fn(() => ({})),
      recordMediaUnavailable: () => false, richContentBlocks: vi.fn((raw: unknown) => {
        const relation = (raw as { relation?: { record_uid?: string } }).relation
        return relation?.record_uid === 'record-parent' ? [{
          kind: 'image', mediaRef: 'parent-image-ref', fileName: 'parent.png', mimeType: 'image/png', size: 12, sortOrder: 0,
        }] : []
      }),
    }
    const chat = new ChatService(
      runtime as never, source as never, { publicProfilesByUserIds: vi.fn(async () => new Map()) } as never,
      media as never, {} as never, {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
    )

    const page = await chat.readSource('source-private')

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      itemUid: 'record-child', textContent: '延展正文', extensionParentRecordUid: 'record-parent',
      extensionParent: {
        itemUid: 'record-parent', senderName: '同事', textContent: '原消息内容',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 1_786_000_000_000,
        contentBlocks: [{ kind: 'image', mediaRef: 'parent-image-ref', fileName: 'parent.png' }],
      },
    })
  })

  it('separates preview and location windows and cancels only the last reader without blocking writes', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const requests: Array<{ body: Record<string, unknown>; signal: AbortSignal }> = []
    const runtime = new ServiceRuntime(config, { async read() { return session }, async write() {}, async delete() {} }, {} as StateStore,
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        if (body.writeFixture) return new Response(JSON.stringify({ code: 200, data: { sent: true } }))
        const signal = init!.signal as AbortSignal
        requests.push({ body, signal })
        return await new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      }) as typeof fetch)
    const source = { openSourceRef: async () => ({ version: 1, userId: 42, kind: 'private_chat', ownerRef: 'session', displayName: '会话' }) }
    const chat = new ChatService(runtime, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const a = new AbortController(), b = new AbortController(), c = new AbortController()
    const previewA = chat.readSourceAround('source', 'record', 77, { beforeLimit: 1, afterLimit: 1, signal: a.signal })
    const previewB = chat.readSourceAround('source', 'record', 77, { beforeLimit: 1, afterLimit: 1, signal: b.signal })
    const location = chat.readSourceAround('source', 'record', 77, { beforeLimit: 20, afterLimit: 20, signal: c.signal })
    const checks = [previewA, previewB, location].map(promise => expect(promise).rejects.toMatchObject({ name: 'AbortError' }))
    try {
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      expect(requests.map(request => request.body.before_limit).sort((a, b) => Number(a) - Number(b))).toEqual([1, 20])
      expect(requests.every(request => request.body.record_owner_user_id === 77)).toBe(true)
      await expect(runtime.authenticatedChatPost('/write-fixture', { writeFixture: true }, session)).resolves.toEqual({ sent: true })
      a.abort(); await checks[0]
      expect(requests.find(request => request.body.before_limit === 1)!.signal.aborted).toBe(false)
      b.abort(); await checks[1]
      await vi.waitFor(() => expect(requests.find(request => request.body.before_limit === 1)!.signal.aborted).toBe(true))
      expect(requests.find(request => request.body.before_limit === 20)!.signal.aborted).toBe(false)
      c.abort(); await checks[2]
    } finally { a.abort(); b.abort(); c.abort(); await Promise.all(checks); runtime.dispose() }
  })

  it.each([7, '6690025278483443577'])('loads a continuous chat window around an extension parent owned by %s', async (ownerId) => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const sourceItem = {
      sourceRef: 'source-private', sourceKey: 'chat:private', kind: 'private_chat' as const,
      displayName: '同事', activeAtMillis: 0, unreadCount: 0,
    }
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => session),
      stateStore: { uniqueCode: vi.fn(async () => 'timeline-around-signing-key') },
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        expect(path).toBe('/api/v1/chat/timeline/around')
        expect(body).toEqual({
          chat_session_uid: 'chat-private', record_uid: 'record-parent', record_owner_user_id: ownerId,
          before_limit: 20, after_limit: 20,
        })
        return {
          chat_session_uid: 'chat-private', anchor_seq: 11, anchor_index: 1,
          items: [
            { relation: { rel_uid: 'rel-10', record_uid: 'record-10', record_owner_user_id: ownerId, sender_user_id: 7, display_name_snapshot: '同事', seq: 10, attach_at: 1000 }, record: { status: 1, payload: { record_uid: 'record-10', text_content: 'before' } } },
            { relation: { rel_uid: 'rel-parent', record_uid: 'record-parent', record_owner_user_id: ownerId, sender_user_id: 7, display_name_snapshot: '同事', seq: 11, attach_at: 1100 }, record: { status: 1, payload: { record_uid: 'record-parent', text_content: 'anchor' } } },
            { relation: { rel_uid: 'rel-12', record_uid: 'record-12', record_owner_user_id: 42, sender_user_id: 42, display_name_snapshot: '我', seq: 12, attach_at: 1200 }, record: { status: 1, payload: { record_uid: 'record-12', text_content: 'after' } } },
          ],
          older_has_more: true, older_cursor_seq: 10,
          newer_has_more: true, newer_cursor_seq: 12, latest_known_seq: 30,
        }
      }),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-private', displayName: '同事' })),
      sourceItem: vi.fn(async () => sourceItem),
      chatTimelineItemKey: chatTimelineItemKeyForTest,
    }
    const chat = new ChatService(
      runtime as never, source as never,
      { publicProfilesByUserIds: vi.fn(async () => new Map()), sealProfileImageRef: vi.fn(async () => 'avatar-ref') } as never,
      { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []), recordContentPayload: vi.fn(() => ({})) } as never, {} as never, {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
    )

    const page = await chat.readSourceAround('source-private', 'record-parent', ownerId, { beforeLimit: 20, afterLimit: 20 })

    expect(page).toMatchObject({
      source: sourceItem, anchorItemUid: 'record-parent', anchorSequence: 11, anchorIndex: 1,
      olderHasMore: true, olderCursor: { beforeSequence: 10 },
      newerHasMore: true, newerCursor: { afterSequence: 12 }, latestKnownSequence: 30,
    })
    expect(page.items.map(item => item.itemUid)).toEqual(['record-10', 'record-parent', 'record-12'])
  })

  it('continues an around window until the tail cursor stops advancing without a has_more field', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      stateStore: { uniqueCode: vi.fn(async () => 'timeline-tail-signing-key') },
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        expect(path).toBe('/api/v1/chat/timeline/tail')
        expect(body).toMatchObject({ chat_session_uid: 'chat-private', limit: 20 })
        if (body.after_seq === 13) return { items: [], next_after_seq: 13 }
        expect(body.after_seq).toBe(0)
        return {
          items: [{
            relation: { rel_uid: 'rel-13', record_uid: 'record-13', record_owner_user_id: 42, sender_user_id: 42, display_name_snapshot: '我', seq: 13, attach_at: 1300 },
            record: { status: 1, payload: { record_uid: 'record-13', text_content: 'newer' } },
          }],
          next_after_seq: 13,
        }
      }),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-private', displayName: '同事' })),
      sourceItem: vi.fn(async () => ({ sourceRef: 'source-private', kind: 'private_chat', displayName: '同事', activeAtMillis: 0, unreadCount: 0 })),
      chatTimelineItemKey: chatTimelineItemKeyForTest,
    }
    const chat = new ChatService(
      runtime as never, source as never,
      { publicProfilesByUserIds: vi.fn(async () => new Map()), sealProfileImageRef: vi.fn(async () => 'avatar-ref') } as never,
      { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []), recordContentPayload: vi.fn(() => ({})) } as never,
      {} as never, {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
    )

    const firstPage = await chat.readSource('source-private', { cursor: { afterSequence: 0 }, limit: 20 })
    const exhaustedPage = await chat.readSource('source-private', { cursor: { afterSequence: 13 }, limit: 20 })

    expect(firstPage).toMatchObject({ hasMore: true, nextCursor: { afterSequence: 13 } })
    expect(firstPage.items).toMatchObject([{ itemUid: 'record-13', recordOwnerUserId: 42, sequence: 13 }])
    expect(exhaustedPage).toMatchObject({ hasMore: false })
    expect(exhaustedPage.nextCursor).toBeUndefined()
  })

  it.each([52, 1700, 17000])('seeks the oldest unread in one request for a backlog of %s', async unreadCount => {
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      expect(path).toBe('/api/v1/chat/timeline/tail')
      expect(body).toEqual({ chat_session_uid: 'chat-private', after_seq: 834, limit: 1, first_unread: true })
      return { first_unread: true, next_after_seq: 5010, items: [{
        relation: { rel_uid: 'first-unread', record_uid: 'record-5010', record_owner_user_id: 7, sender_user_id: 7, seq: 5010, attach_at: 50100 },
        record: { status: 1, payload: { record_uid: 'record-5010', text_content: '第一条未读' } },
      }] }
    })
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      stateStore: { uniqueCode: vi.fn(async () => 'timeline-unread-signing-key') },
      authenticatedChatPost: post,
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-private', displayName: '同事' })),
      sourceItem: vi.fn(async () => ({ sourceRef: 'source-private', kind: 'private_chat', displayName: '同事', activeAtMillis: 0, unreadCount })),
      chatTimelineItemKey: chatTimelineItemKeyForTest,
    }
    const chat = new ChatService(runtime as never, source as never, {} as never,
      { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []), recordContentPayload: vi.fn(() => ({})) } as never,
      {} as never, {} as never, {} as never, { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never)
    const page = await chat.readSource('source-private', { cursor: { afterSequence: 834, firstUnread: true }, limit: 1 })
    expect(page).toMatchObject({ hasMore: false, items: [{ itemUid: 'record-5010', sequence: 5010, recordOwnerUserId: 7 }] })
    expect(post.mock.calls.map(([path]) => path)).toEqual(['/api/v1/chat/timeline/tail'])
  })

  it.each([false, true].flatMap(firstUnread => [false, true].map(deferBotProfiles => ({ firstUnread, deferBotProfiles }))))(
    'defers optional bot profiles only when requested on forward reads (seek=$firstUnread defer=$deferBotProfiles)', async ({ firstUnread, deferBotProfiles }) => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const profiles = { cached: vi.fn(async () => new Map()), read: vi.fn(async () => {
      await gate
      return new Map([['bot', { displayName: '完整机器人昵称' }]])
    }) }
    const post = vi.fn(async (path: string) => {
      if (path === '/api/v1/chat/sync/session') return { checkpoint: 'complete', has_more: false, retry: false, manifest_only: true, sessions: [{
        chat_session_uid: 'chat', accessible: true, session_kind: 1, membership_version: 1, complete: true,
        position: { initialized: true, cursor: 0 }, manifest: [{ rel_uid: 'unread', state: 'available', unread: true, revision: 1, record_version: 1, seq: 1 }],
      }] }
      expect(path).toBe('/api/v1/chat/timeline/tail')
      return { first_unread: true, next_after_seq: 1, items: [{ relation: { rel_uid: 'unread', record_uid: 'record', record_owner_user_id: 7,
        sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'bot', seq: 1, attach_at: 1 },
        record: { status: 1, payload: { record_uid: 'record', text_content: '第一条机器人未读' } } }] }
    })
    const runtime = { config, requireSession: async () => session, stateStore: { uniqueCode: async () => 'fixture-key' }, authenticatedChatPost: post }
    const source = { openSourceRef: async () => ({ version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat' }),
      sourceItem: async () => ({ sourceRef: 'source', kind: 'private_chat', unreadCount: 1 }), chatTimelineItemKey: chatTimelineItemKeyForTest }
    const chat = new ChatService(runtime as never, source as never, {} as never,
      { recordMediaUnavailable: () => false, richContentBlocks: () => [], recordContentPayload: () => ({}) } as never,
      {} as never, {} as never, {} as never, { timelineAiPolish: () => undefined } as never, {} as never,
      undefined, undefined, undefined, profiles)
    const pending = chat.readSource('source', { cursor: { afterSequence: 0, ...(firstUnread ? { firstUnread: true } : {}) },
      ...(deferBotProfiles ? { deferBotProfiles: true } : {}) })
    try {
      await vi.waitFor(() => expect(deferBotProfiles ? profiles.cached : profiles.read).toHaveBeenCalledOnce())
      if (deferBotProfiles) {
        expect(profiles.read).not.toHaveBeenCalled()
        expect((await pending).items[0]).toMatchObject({ textContent: '第一条机器人未读', senderName: 'Bot', senderBotPresentationRef: expect.any(String) })
      }
    } finally { release(); await pending }
    if (!deferBotProfiles) {
      expect(profiles.cached).not.toHaveBeenCalled()
      expect((await pending).items[0]).toMatchObject({ senderName: '完整机器人昵称' })
    }
  })

  it('hydrates a send-to-self extension parent from the same refreshed timeline page', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'record-extension-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost: vi.fn(async () => ({
        items: [
          { record_uid: 'record-child', text_content: '延展正文', parent_record_uid: 'record-parent' },
          { record_uid: 'record-parent', text_content: '原快记内容' },
        ],
        has_more: false,
      })),
    }
    const sourceItem = {
      sourceRef: 'source-self', kind: 'send_to_self' as const, displayName: '发给自己',
      activeAtMillis: 0, unreadCount: 0,
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'send_to_self', ownerRef: 'all', displayName: '发给自己',
      })),
      sourceItem: vi.fn(async () => sourceItem),
    }
    const record = {
      recordUid: vi.fn((raw: { record_uid: string }) => raw.record_uid),
      recordTimelineItemFromRaw: vi.fn((raw: {
        record_uid: string
        text_content: string
        parent_record_uid?: string
      }) => ({
        itemUid: raw.record_uid,
        senderName: '我',
        isMe: true,
        sendAtMillis: raw.record_uid === 'record-child' ? 2 : 1,
        title: '',
        textContent: raw.text_content,
        status: 1,
        ...(raw.parent_record_uid === undefined ? {} : { extensionParentRecordUid: raw.parent_record_uid }),
      })),
    }
    const media = {
      hydrateRecordMediaPage: vi.fn(async () => ({
        displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set(),
      })),
    }
    const privacy = { lockedRecordUids: vi.fn(async () => new Set<string>()) }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, media as never, record as never,
      {} as never, {} as never, {} as never, {} as never, privacy as never,
    )

    const page = await chat.readSource('source-self')

    expect(page.items[0]).toMatchObject({
      itemUid: 'record-child',
      extensionParentRecordUid: 'record-parent',
      extensionParent: {
        itemUid: 'record-parent', senderName: '我', title: '', textContent: '原快记内容',
      },
    })
  })

  it('resolves exactly one active peer from an account-bound private-chat source', async () => {
    const session = { userId: 7, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      requireSession: vi.fn(async () => session),
      authenticatedChatPost: vi.fn(async () => ({ items: [{ user_id: 7 }, { user_id: 42 }] })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1', displayName: '何' })),
    }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )
    const signal = new AbortController().signal

    await expect(chat.resolvePrivateChatPeer('source-ref', signal))
      .resolves.toEqual({ userId: 42, displayName: '何' })
    expect(source.openSourceRef).toHaveBeenCalledWith('source-ref', 7)
    expect(runtime.authenticatedChatPost).toHaveBeenCalledWith(
      '/api/v1/chats/members/list', { chat_session_uid: 'chat-1', active_only: true }, session, signal,
    )
  })

  it('rejects non-private or ambiguous sources before a user-ban target can be chosen', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 7, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ items: [{ user_id: 42 }, { user_id: 43 }] })),
    }
    const source = { openSourceRef: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    source.openSourceRef.mockResolvedValueOnce({ kind: 'group_chat', ownerRef: 'group-1', displayName: '群聊' })
    await expect(chat.resolvePrivateChatPeer('group-ref')).rejects.toMatchObject({ code: 'user-ban-private-chat-required' })
    expect(runtime.authenticatedChatPost).not.toHaveBeenCalled()

    source.openSourceRef.mockResolvedValueOnce({ kind: 'private_chat', ownerRef: 'chat-1', displayName: '异常私聊' })
    await expect(chat.resolvePrivateChatPeer('ambiguous-ref')).rejects.toMatchObject({ code: 'user-ban-peer-invalid' })
  })

  it('returns a source-bound signed action reference immediately for every text and rich send source', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const sourceKinds = ['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic'] as const
    const sourcePayloads = new Map<string, { version: 1; userId: number; kind: typeof sourceKinds[number]; ownerRef: string; displayName: string }>()
    for (const kind of sourceKinds) {
      sourcePayloads.set(`source-${kind}`, { version: 1, userId: 42, kind, ownerRef: `owner-${kind}`, displayName: kind })
      sourcePayloads.set(`wrong-${kind}`, { version: 1, userId: 42, kind, ownerRef: `wrong-owner-${kind}`, displayName: kind })
    }
    const source = {
      openSourceRef: vi.fn(async (sourceRef: string) => sourcePayloads.get(sourceRef)),
      invalidateSourceListCache: vi.fn(),
    }
    const runtime = {
      config: { richMediaSendEnabled: true, maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'send-action-signing-key') },
      requireSession: vi.fn(async () => session),
      authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/records/detail') {
          return { record_core: { record_uid: body.record_uid, text_content: '权威快记详情', status: 1 } }
        }
        if (path === '/api/v1/records/location/context/get') return { record_uid: body.record_uid }
        return { record_uid: body.record_uid, status: 1 }
      }),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/chats/records/detail') {
          return { item: {
            relation: {
              record_uid: body.record_uid,
              rel_uid: body.rel_uid,
              record_owner_user_id: 42,
              sender_user_id: 42,
              seq: body.seq ?? 17,
            },
            record: { status: 1, payload: { record_uid: body.record_uid, text_content: '权威聊天详情' } },
          } }
        }
        return { record_uid: body.record_uid, rel_uid: body.rel_uid, audit_status: 1, seq: 17 }
      }),
    }
    const record = {
      createPersonalRecord: runtime.authenticatedPost,
      createTextForConversation: vi.fn(async (recordUid: string) => ({ recordUid, status: 1, localState: 'synced' })),
    }
    const realtime = {
      emitChatClientEvent: vi.fn(), nextChatClientRevision: vi.fn(() => 1),
      scheduleChatSessionProjection: vi.fn(),
      invalidateRecordProjection: vi.fn(async () => {}),
    }
    let chat!: ChatService
    const aiPolish = {
      sendGroupSourceTextWithAiPolish: vi.fn(async (
        ...args: Parameters<GroupAiPolishService['sendGroupSourceTextWithAiPolish']>
      ) => {
        const [sourceRef, chatSessionUid, text, recordUid, relationUid, currentSession, options = {}] = args
        return await chat.sendChatSourceTextRaw(
          sourceRef, chatSessionUid, text, recordUid, relationUid, currentSession,
          undefined, undefined, options.signal, options,
        )
      }),
    }
    const senderSnapshot = { avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' }
    const profile = { recordSenderSnapshot: vi.fn(async () => senderSnapshot) }
    chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, record as never,
      {} as never, {} as never, aiPolish as never, realtime,
    )

    for (const mode of ['text', 'rich'] as const) {
      for (const kind of sourceKinds) {
        const sourceRef = `source-${kind}`
        const recordUid = `record-${mode}-${kind}`
        const relationUid = `relation-${mode}-${kind}`
        const result = mode === 'text'
          ? await chat.sendSourceText(sourceRef, `正文-${kind}`, { recordUid, relationUid })
          : await chat.sendSourceRich(sourceRef, {
              title: `标题-${kind}`,
              textContent: `正文-${kind}`,
              assets: [
                { fileAssetUid: 'asset-file-12345', fileName: 'report.pdf', mimeType: 'application/pdf', size: 12, fileKind: 4 },
                { fileAssetUid: 'asset-image-1234', fileName: 'photo.png', mimeType: 'image/png', size: 34, fileKind: 1 },
              ],
            }, { recordUid, relationUid })
        expect(result).toMatchObject({ itemUid: recordUid, localState: 'synced' })
        expect(result.messageActionRef).toMatch(/^arkme-message-action-v1\./u)

        const payload = messageActionPayload(result.messageActionRef ?? '')
        expect(payload).toMatchObject({
          userId: 42,
          sourceOwnerRef: `owner-${kind}`,
          recordOwnerUserId: 42,
          recordUid,
          senderUserId: 42,
          sourceKind: kind === 'private_chat' || kind === 'group_chat' ? 'chat_relation' : 'record',
          relationUid: kind === 'private_chat' || kind === 'group_chat' ? relationUid : '',
          chatSessionUid: kind === 'private_chat' || kind === 'group_chat' ? `owner-${kind}` : '',
          textContent: `正文-${kind}`,
          templateKind: mode === 'rich' ? 2 : 1,
          imageCount: mode === 'rich' ? 1 : 0,
          fileCount: mode === 'rich' ? 1 : 0,
          fileNames: mode === 'rich' ? ['report.pdf'] : [],
        })
        await expect(chat.relatedQuickNoteLocator(sourceRef, result.messageActionRef ?? ''))
          .resolves.toMatchObject({ recordUid, recordOwnerUserId: 42 })
        await expect(chat.messageSnapshotDetail(sourceRef, result.messageActionRef ?? ''))
          .resolves.toMatchObject({ itemUid: recordUid, syncState: 'synced' })
        await expect(chat.relatedQuickNoteLocator(`wrong-${kind}`, result.messageActionRef ?? ''))
          .rejects.toMatchObject({ code: 'message-action-ref-invalid' })
      }
    }
    const personalCreates = runtime.authenticatedPost.mock.calls.filter(([path]) =>
      path === '/api/v1/records/create' || path === '/api/v1/topics/records/create')
    expect(personalCreates).toHaveLength(4)
    for (const [, body] of personalCreates) {
      expect(body).toMatchObject({ sender_snapshot: senderSnapshot })
    }
  })

  it('never turns a confirmed send into a failed promise when action-ref signing fails', async () => {
    const uniqueCode = vi.fn(async () => { throw new Error('local key store unavailable') })
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self-owner' })),
      invalidateSourceListCache: vi.fn(),
    }
    const record = {
      createPersonalRecord: runtime.authenticatedPost,
      createTextForConversation: vi.fn(async () => ({ recordUid: 'record-confirmed', status: 1, localState: 'synced' })),
    }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, record as never,
      {} as never, {} as never, {} as never,
      { invalidateRecordProjection: vi.fn(async () => {}) } as never,
    )

    await expect(chat.sendSourceText('source-self', '已经写入', { recordUid: 'record-confirmed' }))
      .resolves.toEqual({ sourceRef: 'source-self', itemUid: 'record-confirmed', status: 1, localState: 'synced' })
    expect(record.createTextForConversation).toHaveBeenCalledOnce()
    expect(uniqueCode).toHaveBeenCalledOnce()
  })

  it('does not sign or expose message actions for a failed local record send', async () => {
    const uniqueCode = vi.fn(async () => 'unused-key')
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self-owner' })),
      invalidateSourceListCache: vi.fn(),
    }
    const record = {
      createPersonalRecord: runtime.authenticatedPost,
      createTextForConversation: vi.fn(async () => ({
        recordUid: 'record-failed', status: 0, localState: 'failed', error: '未写入',
      })),
    }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, record as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.sendSourceText('source-self', '未写入', { recordUid: 'record-failed' })).resolves.toEqual({
      sourceRef: 'source-self', itemUid: 'record-failed', status: 0, localState: 'failed', error: '未写入',
    })
    expect(uniqueCode).not.toHaveBeenCalled()
  })

  it.each(['plain', 'markdown'] as const)('propagates rich-send cancellation and source mention ranges (%s)', async textFormat => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const authenticatedChatPost = vi.fn(async (path: string) => path === '/api/v1/chats/members/list'
      ? { items: [{ user_id: 7, status: 1 }] }
      : { record_uid: 'record-mention', rel_uid: 'relation-mention', seq: 9, audit_status: 1 })
    const runtime = {
      config: { richMediaSendEnabled: true, markdownQuickNotesEnabled: true, maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'mention-signing-key') },
      requireSession: vi.fn(async () => session),
      authenticatedChatPost,
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'group_chat', ownerRef: 'group-1', displayName: '群聊',
      })),
    }
    const realtime = {
      emitChatClientEvent: vi.fn(), nextChatClientRevision: vi.fn(() => 1),
      scheduleChatSessionProjection: vi.fn(),
    }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, realtime,
    )
    const payload = Buffer.from(JSON.stringify({
      version: 1, viewerUserId: 42, chatSessionUid: 'group-1', targetUserId: 7,
      displayNameSnapshot: '小林',
    }), 'utf8').toString('base64url')
    const mentionRef = `arkme-chat-human-mention-v1.${payload}.${createHmac('sha256', 'mention-signing-key')
      .update(`arkme-chat-human-mention-v1.${payload}`).digest('base64url')}`
    const signal = new AbortController().signal

    const textContent = textFormat === 'markdown' ? '## 😀 @小林 附件\n' : '@小林 附件'
    const startIndex = textContent.indexOf('@')
    await expect(chat.sendSourceRich('source-ref', {
      textContent, textFormat,
      humanMentions: [{ mentionRef, startIndex, length: 3 }],
    }, { recordUid: 'record-mention', relationUid: 'relation-mention', signal }))
      .resolves.toMatchObject({ itemUid: 'record-mention', sequence: 9 })

    expect(authenticatedChatPost).toHaveBeenNthCalledWith(
      1,
      '/api/v1/chats/members/list',
      { chat_session_uid: 'group-1', active_only: true },
      session,
      signal,
    )
    expect(authenticatedChatPost).toHaveBeenLastCalledWith(
      '/api/v1/chats/records/send',
      expect.objectContaining({ text_content: textContent, content_payload: expect.objectContaining({
        text_format: textFormat,
        mention_metadata: expect.objectContaining({ human_mentions: [expect.objectContaining({ start_index: startIndex, length: 3 })],
          source_checksum: createHash('sha256').update(JSON.stringify({ text_content: textContent, human_mentions: [{ user_id: 7, start_index: startIndex, length: 3 }], bot_mentions: [] })).digest('hex'),
        }),
      }) }), session, signal, { trackWriteOutcome: true },
    )
  })

  it('projects group timeline human mention metadata into member card targets', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'timeline-mention-signing-key') },
    }
    const source = {
      chatTimelineItemKey: vi.fn(async () => 'timeline-key'),
    }
    const profile = {
      sealProfileImageRef: vi.fn(async () => 'arkme-profile-image-v1.sender'),
    }
    const media = {
      recordContentPayload: vi.fn(() => ({})),
      richContentBlocks: vi.fn(() => []),
      recordMediaUnavailable: vi.fn(() => false),
    }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, media as never, {} as never,
      {} as never, { currentUserAgentSourceFallback: vi.fn() } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
      undefined as never, undefined, { timelineCallRecord: vi.fn(async () => undefined) } as never,
    )

    await expect(chat.chatTimelineItems({
      items: [{
        relation: {
          rel_uid: 'relation-1',
          record_uid: 'record-1',
          sender_user_id: 7,
          display_name_snapshot: '发送者',
          attach_at: 1_710_000_000_000,
          seq: 11,
        },
        record: {
          status: 1,
          payload: {
            record_uid: 'record-1',
            title: '',
            text_content: '前缀@历史昵称 收到',
            mention_metadata: {
              schema_version: 1,
              human_mentions: [{
                user_id: 9,
                display_name_snapshot: '历史昵称',
                start_index: 2,
                length: 5,
              }],
            },
          },
        },
      }],
    }, session, 'chat-1', 'group_chat')).resolves.toMatchObject([{
      itemUid: 'record-1',
      textContent: '前缀@历史昵称 收到',
      mentions: [{
        kind: 'member',
        displayName: '历史昵称',
        startIndex: 2,
        length: 5,
        memberRef: expect.stringMatching(/^arkme-chat-member-v1\./),
      }],
    }])
  })

  it('blocks a Markdown writer before any service call until rollout is enabled', async () => {
    const requireSession = vi.fn()
    const chat = new ChatService({ config: { maxTextLength: 20_000 }, requireSession } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    await expect(chat.sendSourceRich('source-ref', { textContent: '# 标题', textFormat: 'markdown' })).rejects.toMatchObject({ code: 'markdown-send-disabled' })
    expect(requireSession).not.toHaveBeenCalled()
  })

  it('delegates rich write outcome tracking to the transport and leaves preflight failures unmarked', async () => {
    const attemptedFailure = new ArkmePluginError('arkme-network-error', '发送结果未知', true, 502, {
      writeOutcomeUnknown: true,
    })
    const knownFailure = new ArkmePluginError('arkme-code-1001', '载荷不合法', false, 502)
    const runtime = {
      config: { richMediaSendEnabled: true, maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn()
        .mockRejectedValueOnce(attemptedFailure)
        .mockRejectedValueOnce(knownFailure),
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-1', displayName: '同事',
    })) }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.sendSourceRich('source-ref', { textContent: '发送图片' }, {
      recordUid: 'record-1', relationUid: 'relation-1',
    })).rejects.toMatchObject({ code: 'arkme-network-error', writeOutcomeUnknown: true })
    await expect(chat.sendSourceRich('source-ref', { textContent: '发送图片' }, {
      recordUid: 'record-2', relationUid: 'relation-2',
    })).rejects.toHaveProperty('writeOutcomeUnknown', undefined)
    await expect(chat.sendSourceRich('source-ref', {
      textContent: '@成员', humanMentions: [{ mentionRef: 'mention-ref', startIndex: 0, length: 3 }],
    })).rejects.toHaveProperty('writeOutcomeUnknown', undefined)
    expect(runtime.authenticatedChatPost).toHaveBeenCalledTimes(2)
    expect(runtime.authenticatedChatPost).toHaveBeenCalledWith(
      '/api/v1/chats/records/send', expect.anything(), expect.anything(), undefined,
      { trackWriteOutcome: true },
    )
  })

  it('passes browser capture metadata into send-to-self and default-category text writes', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
    }
    const source = {
      openSourceRef: vi.fn(),
      invalidateSourceListCache: vi.fn(),
    }
    const record = {
      createPersonalRecord: runtime.authenticatedPost,
      createTextForConversation: vi.fn(async (recordUid: string) => ({ recordUid, status: 1, localState: 'synced' })),
    }
    const realtime = { invalidateRecordProjection: vi.fn(async () => undefined) }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, record as never,
      {} as never, {} as never, {} as never, realtime as never,
    )
    const captureContext = {
      clientName: 'Google Chrome（DeepSeek Harness）', networkName: '网络已连接', electric: 100, charge: 1,
    }

    for (const kind of ['send_to_self', 'default_category'] as const) {
      source.openSourceRef.mockResolvedValueOnce({ kind, ownerRef: kind })
      await expect(chat.sendSourceText(`opaque-${kind}`, '浏览器纯文字', {
        recordUid: `record-${kind}`,
        recordDurationMillis: 2_700,
        captureContext,
      })).resolves.toMatchObject({ localState: 'synced' })
    }
    expect(record.createTextForConversation).toHaveBeenNthCalledWith(
      1, 'record-send_to_self', '浏览器纯文字', { expectedUserId: 42, recordDurationMillis: 2_700, captureContext },
    )
    expect(record.createTextForConversation).toHaveBeenNthCalledWith(
      2, 'record-default_category', '浏览器纯文字', { expectedUserId: 42, recordDurationMillis: 2_700, captureContext },
    )
    expect(realtime.invalidateRecordProjection).toHaveBeenCalledTimes(2)
  })

  it('rejects a composer send after its captured account has changed', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 43, accessToken: 'access', refreshToken: 'refresh' })),
    }
    const source = { openSourceRef: vi.fn() }
    const record = { createTextForConversation: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, record as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.sendSourceText('source-a', '发送内容', { expectedUserId: 42 }))
      .rejects.toMatchObject({ code: 'file-account-changed' })
    expect(source.openSourceRef).not.toHaveBeenCalled()
    expect(record.createTextForConversation).not.toHaveBeenCalled()
  })

  it('writes an explicitly captured location for every supported conversation source', async () => {
    const authenticatedPost = vi.fn(async () => ({}))
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost,
    }
    const source = { openSourceRef: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )
    const location = {
      latitude: 30.52, longitude: 114.31, accuracyMeters: 18, altitudeMeters: 42,
      speedMetersPerSecond: 0, capturedAtMillis: 1_786_000_000_000,
    }

    for (const kind of ['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic'] as const) {
      source.openSourceRef.mockResolvedValueOnce({ kind, ownerRef: kind })
      await expect(chat.saveMessageLocation(`opaque-${kind}`, `record-${kind}`, location, undefined)).resolves.toBeUndefined()
    }
    expect(authenticatedPost).toHaveBeenCalledTimes(5)
    expect(authenticatedPost).toHaveBeenLastCalledWith(
      '/api/v1/records/location/set',
      {
        record_uid: 'record-topic',
        location: {
          // Accuracy remains browser/UI metadata. The strict record owner does
          // not accept an `accuracy` field on its location fact write.
          source_kind: 1, lat: 30.52, lon: 114.31, alt: 42, speed: 0,
          captured_at: 1_786_000_000_000,
        },
      },
      expect.anything(),
      undefined,
    )
  })

  it.each([
    [{ city: '杭州市', county: '西湖区', road: '文一西路', poi: '某某大厦' }, {}, '杭州·西湖文一西路某某大厦'],
    [{ city: ' 杭州市 ', county: '西湖区', road: ' ', poi_name: '某某大厦' }, {}, '杭州·西湖某某大厦'],
    [{ road: '文一西路', poiName: '某某大厦' }, {}, '文一西路某某大厦'],
    [{ city: '杭州市', county: '西湖区' }, {}, '杭州·西湖'],
    [{ city: '杭州市', county: '桐庐县' }, {}, '杭州·桐庐'],
    [{ city: '杭州市', county: '建德市' }, {}, '杭州·建德'],
    [{ city: '北京市' }, {}, '北京'],
    [{ county: '西湖区', road: '文一西路' }, {}, '西湖文一西路'],
    [{ city: 'Hong Kong', county: 'Central' }, {}, 'Hong Kong·Central'],
    [{ address: '完整地址' }, {}, '完整地址'],
    [{ city: ' ', poi: '' }, { name: '记录位置' }, '记录位置'],
    [{}, {}, undefined],
  ])('preserves Flutter location detail and legacy fallbacks: %j', async (position, location, expected) => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { record_uid: 'record-snapshot-1' }, record: { record_uid: 'record-snapshot-1' },
      } })),
      authenticatedPost: vi.fn(async (path: string) => path.endsWith('/context/get')
        ? { position_detail: position }
        : { record_core: { record_uid: 'record-snapshot-1', text_content: '快记' }, location }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const detail = await chat.messageSnapshotDetail('opaque-source', snapshotActionRef())
    expect(detail.locationLabel).toBe(expected)
  })

  it('uses the signed chat relation to load the complete mounted record snapshot', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, seq: 9, attach_at: 1_786_000_003_000 },
        record: { record_uid: 'record-snapshot-1', status: 1, payload: {
          text_content: '来自聊天投影的文本', location: { lat: 1, lon: 2, altitude: 99 }, position_detail: { address: '过期聊天地址' },
        } },
      } })),
      authenticatedPost: vi.fn(async () => ({
        record_core: {
          record_uid: 'record-snapshot-1', text_content: '完整快记文本', record_duration_millis: 2_400,
          // The user's day boundary can assign an after-midnight record to the previous day.
          belong_date: '2026-08-30',
          create_at: 1_786_000_000_000, send_at: 1_786_000_003_000, upload_at: 1_786_000_004_000, status: 1,
          content_payload: JSON.stringify({
            network: 'WiFi（senguoyun_5G）',
            media_refs: [
              { file_asset_uid: 'asset-background-b', content_file_role: 4, sort_order: 2 },
              { file_asset_uid: 'asset-ordinary-voice', content_file_role: 1, sort_order: 0 },
              { file_asset_uid: 'asset-background-a', binding_type: 4, sort_order: 1 },
            ],
          }),
        },
        // The real detail contract keeps these outside record_core. They must
        // survive the hydration merge just as they do in the Flutter parser.
        location: { lat: 30.1, lon: 120.2, altitude: 12, speed: 0 },
        position_detail: { address: '武汉市洪山区高新大道', weather: { temp: 30, condition_ch: 'Windy' } },
        record_extra: JSON.stringify({ capture_context: { client_name: 'ts\'s MacBook Pro', electric: 81, charge: 1 }, background_sound_amplitudes: [1, 2, 3] }),
      })),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1' })) }
    const media = { issueSearchAudioMedia: vi.fn(async () => new Map([
      ['record-snapshot-1\0asset-background-a', { mediaRef: 'arkme-media-v1.background-a', durationSeconds: 1.25 }],
      ['record-snapshot-1\0asset-background-b', { mediaRef: 'arkme-media-v1.background-b' }],
    ])) }
    const chat = new ChatService(runtime as never, source as never, {} as never, media as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef())).resolves.toMatchObject({
      itemUid: 'record-snapshot-1', textContent: '完整快记文本', recordDurationMillis: 2_400,
      weather: '30° Windy', altitudeMeters: 12, movement: '静止', locationLabel: '武汉市洪山区高新大道',
      captureContext: { clientName: 'ts\'s MacBook Pro', networkName: 'WiFi（senguoyun_5G）', electric: 81, charge: 1 },
      backgroundSound: 'available', syncState: 'synced',
      backgroundSoundPlayback: {
        mediaRefs: ['arkme-media-v1.background-a', 'arkme-media-v1.background-b'],
        amplitudes: [1, 1, 1],
        durationSeconds: 2.4,
      },
    })
    expect(media.issueSearchAudioMedia).toHaveBeenCalledWith([
      { recordUid: 'record-snapshot-1', fileAssetUid: 'asset-background-a' },
      { recordUid: 'record-snapshot-1', fileAssetUid: 'asset-background-b' },
    ], undefined)
    expect(runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/records/detail', {
      chat_session_uid: 'chat-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, rel_uid: 'rel-snapshot-1', seq: 9,
    }, expect.anything(), undefined, expect.anything())
    expect(runtime.authenticatedPost).toHaveBeenCalledWith('/api/v1/records/detail', {
      record_uid: 'record-snapshot-1',
    }, expect.anything(), undefined, expect.anything())
  })

  it('does not expose a truncated background player when any recorded segment is unavailable', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, seq: 9 },
        record: { record_uid: 'record-snapshot-1', payload: { text_content: '消息' } },
      } })),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/records/detail'
        ? { record_core: {
            record_uid: 'record-snapshot-1', text_content: '消息', status: 1,
            content_payload: JSON.stringify({ media_refs: [
              { file_asset_uid: 'background-a', content_file_role: 4, sort_order: 1 },
              { file_asset_uid: 'background-b', content_file_role: 4, sort_order: 2 },
            ] }),
          } }
        : { record_uid: 'record-snapshot-1' }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1' })) }
    const media = { issueSearchAudioMedia: vi.fn(async () => new Map([
      ['record-snapshot-1\0background-a', { mediaRef: 'arkme-media-v1.background-a' }],
    ])) }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, media as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    const detail = await chat.messageSnapshotDetail('opaque-source', snapshotActionRef())

    expect(detail.backgroundSound).toBe('available')
    expect(detail.backgroundSoundPlayback).toBeUndefined()
    expect(media.issueSearchAudioMedia).toHaveBeenCalledWith([
      { recordUid: 'record-snapshot-1', fileAssetUid: 'background-a' },
      { recordUid: 'record-snapshot-1', fileAssetUid: 'background-b' },
    ], undefined)
  })

  it('uses Flutter record timestamps and location context when the detail core has no weather', async () => {
    const legacyBelongDateMillis = Date.UTC(2026, 7, 29, 12)
    const sendBelongDateLabel = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(1_786_000_000_000))
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-flutter', record_uid: 'record-snapshot-flutter', record_owner_user_id: 42, seq: 1, attach_at: 1_786_000_000_000 },
        record: { record_uid: 'record-snapshot-flutter', status: 1, payload: { text_content: '聊天消息' } },
      } })),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/records/detail'
        ? { record_core: {
            record_uid: 'record-snapshot-flutter', text_content: 'Flutter 发送的快记', status: 1,
            // Older records can expose only send_at. Flutter uses it as the
            // creation-time fallback, so the plugin must do the same.
            belong_date: legacyBelongDateMillis,
            send_at: 1_786_000_000_000,
            update_time_stamp: 1_786_000_004_000,
            // A stale payload timestamp must never hide the record-core one.
            payload: { create_time_stamp: 0, location: { lat: 30.1, lon: 120.2, altitude: 0 } },
          } }
        : {
            record_uid: 'record-snapshot-flutter',
            position_detail: { address: '武汉市洪山区九峰街道', weather: { temp: 30, condition_ch: 'Windy' } },
          }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef({
      relationUid: 'rel-snapshot-flutter', recordUid: 'record-snapshot-flutter', sourceSequence: 1, sendAtMillis: 1_786_000_000_000,
    }))).resolves.toMatchObject({
      itemUid: 'record-snapshot-flutter',
      startAtMillis: 1_786_000_000_000,
      completeAtMillis: 1_786_000_004_000,
      syncState: 'synced',
      weather: '30° Windy',
      altitudeMeters: 0,
      belongDate: sendBelongDateLabel,
      locationCapture: { latitude: 30.1, longitude: 120.2, altitudeMeters: 0 },
    })
    expect(runtime.authenticatedPost).toHaveBeenCalledWith('/api/v1/records/location/context/get', {
      record_uid: 'record-snapshot-flutter',
    }, expect.anything(), undefined, expect.anything())
  })

  it('refuses another sender’s signed snapshot before any remote detail request', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(),
      authenticatedPost: vi.fn(),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef({
      senderUserId: 7,
      recordOwnerUserId: 7,
    }))).rejects.toMatchObject({ code: 'message-snapshot-not-owned' })
    expect(runtime.authenticatedChatPost).not.toHaveBeenCalled()
    expect(runtime.authenticatedPost).not.toHaveBeenCalled()
  })

  it('rejects an empty record-detail response instead of rendering sparse chat fields as a complete snapshot', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, seq: 9 },
        record: { record_uid: 'record-snapshot-1', payload: { text_content: '仅聊天气泡里的文本' } },
      } })),
      authenticatedPost: vi.fn(async () => ({})),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef()))
      .rejects.toMatchObject({ code: 'message-snapshot-detail-unavailable' })
  })

  it('loads a send-to-self record snapshot directly from its signed record reference', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/records/detail'
        ? { record_core: {
            record_uid: 'record-self-1', text_content: '发给自己的完整快记', status: 1,
            createdAt: 1_786_000_000_000, send_at: 1_786_000_003_000, upload_at: 1_786_000_004_000,
            payload: { createdAt: 0, capture_context: { client_name: 'Arkme Desktop', network_name: 'WiFi', electric: 100, charge: 2 } },
          } }
        : { record_uid: 'record-self-1', weather: { temp: 30, condition_ch: 'Windy' } }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef({
      sourceKind: 'record', sourceOwnerRef: 'self', chatSessionUid: '', relationUid: '',
      recordUid: 'record-self-1', recordOwnerUserId: 42, senderUserId: 42, sourceSequence: 0,
    }))).resolves.toMatchObject({
      itemUid: 'record-self-1', textContent: '发给自己的完整快记',
      captureContext: { clientName: 'Arkme Desktop', networkName: 'WiFi', electric: 100, charge: 2 },
      startAtMillis: 1_786_000_000_000, weather: '30° Windy',
      syncState: 'synced',
    })
    expect(runtime.authenticatedChatPost).not.toHaveBeenCalled()
    expect(runtime.authenticatedPost).toHaveBeenCalledWith('/api/v1/records/detail', { record_uid: 'record-self-1' }, expect.anything(), undefined, expect.anything())
    expect(runtime.authenticatedPost).toHaveBeenCalledWith('/api/v1/records/location/context/get', { record_uid: 'record-self-1' }, expect.anything(), undefined, expect.anything())
  })

  it('rejects a location-context response belonging to a different quick-memory record', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, seq: 9 },
        record: { record_uid: 'record-snapshot-1', payload: { text_content: '消息' } },
      } })),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/records/detail'
        ? { record_core: { record_uid: 'record-snapshot-1', text_content: '消息', send_at: 1_786_000_000_000, status: 1 } }
        : { record_uid: 'another-record', weather: { temp: 30, condition_ch: 'Windy' } }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef()))
      .rejects.toMatchObject({ code: 'message-snapshot-detail-mismatch' })
  })

  it('keeps the location-context envelope identity when context fields are nested', async () => {
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ item: {
        relation: { rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1', record_owner_user_id: 42, seq: 9 },
        record: { record_uid: 'record-snapshot-1', payload: { text_content: '消息' } },
      } })),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/records/detail'
        ? { record_core: { record_uid: 'record-snapshot-1', text_content: '消息', send_at: 1_786_000_000_000, status: 1 } }
        : { record_uid: 'another-record', data: { weather: { temp: 30, condition_ch: 'Windy' } } }),
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(chat.messageSnapshotDetail('opaque-source', snapshotActionRef()))
      .rejects.toMatchObject({ code: 'message-snapshot-detail-mismatch' })
  })

  it('attaches a usable snapshot reference to records shown in the send-to-self timeline', async () => {
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost: vi.fn(async (path: string) => path === '/api/v1/home/feed/query'
        ? { items: [{ record_uid: 'record-self-timeline', text_content: '发给自己的消息' }], has_more: false }
        : { record_core: { record_uid: 'record-self-timeline', text_content: '发给自己的消息', status: 1 } }),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })),
      sourceItem: vi.fn(async () => ({ sourceRef: 'opaque-source', kind: 'send_to_self', displayName: '发给自己', activeAtMillis: 0, unreadCount: 0 })),
    }
    const record = {
      recordUid: vi.fn((raw: { record_uid: string }) => raw.record_uid),
      recordTimelineItemFromRaw: vi.fn((raw: { record_uid: string; text_content: string }) => ({
        itemUid: raw.record_uid, senderName: '我', isMe: true, sendAtMillis: 1_786_000_003_000,
        title: '', textContent: raw.text_content, status: 1,
      })),
    }
    const media = { hydrateRecordMediaPage: vi.fn(async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() })) }
    const privacy = { lockedRecordUids: vi.fn(async () => new Set<string>()) }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, media as never, record as never, {} as never, {} as never, {} as never, {} as never, privacy as never,
    )

    const page = await chat.readSource('opaque-source')
    const item = page.items[0]!
    expect(item.messageActionRef).toMatch(/^arkme-message-action-v1\./u)
    await expect(chat.messageSnapshotDetail('opaque-source', item.messageActionRef ?? '')).resolves.toMatchObject({ itemUid: 'record-self-timeline' })
  })

  it('keeps the authoritative relation owner and detail reference on realtime timeline items', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        requests.push({ path, body })
        return { item: {
          relation: { rel_uid: 'rel-realtime-1', record_uid: 'record-realtime-1', record_owner_user_id: 42, seq: 18, attach_at: 1_786_000_003_000 },
          record: { record_uid: 'record-realtime-1', status: 1, create_time_stamp: 1_786_000_000_000, send_time_stamp: 1_786_000_003_000, payload: { text_content: '实时消息' } },
        } }
      }),
      authenticatedPost: vi.fn(async () => ({ record_core: {
        record_uid: 'record-realtime-1', status: 1, create_time_stamp: 1_786_000_000_000,
        send_time_stamp: 1_786_000_003_000, payload: { text_content: '实时消息' },
      } })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1' })),
      chatTimelineItemKey: vi.fn(async () => 'timeline-item-key'),
    }
    const profile = { sealProfileImageRef: vi.fn(async () => 'avatar-ref') }
    const media = { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []), recordContentPayload: vi.fn(() => ({})) }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, media as never, {} as never, {} as never,
      { currentUserAgentSourceFallback: vi.fn((_userId: number, agentSource: unknown) => agentSource) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
    )

    const [item] = await chat.chatTimelineItems({ items: [{
      relation: {
        rel_uid: 'rel-realtime-1', record_uid: 'record-realtime-1', record_owner_user_id: 42,
        sender_user_id: 42, display_name_snapshot: '测试用户', seq: 18, attach_at: 1_786_000_003_000,
      },
      // A copied payload may claim another user. The relation owner must win.
      record: { status: 1, user_id: 999, payload: { record_uid: 'record-realtime-1', text_content: '实时消息' } },
    }] }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, 'chat-1')

    expect(item).toMatchObject({
      timelineEventId: `chat-event:${createHmac('sha256', 'snapshot-test-signing-key')
        .update(JSON.stringify([42, undefined, 'chat-1', 'message:chat-1:rel-realtime-1'])).digest('base64url')}`,
      timelineOrderTie: 'rel-realtime-1', recordOwnerUserId: 42,
    })
    expect(item?.messageActionRef).toMatch(/^arkme-message-action-v1\./u)
    await expect(chat.messageSnapshotDetail('opaque-source', item?.messageActionRef ?? '')).resolves.toMatchObject({
      itemUid: 'record-realtime-1', startAtMillis: 1_786_000_000_000,
    })
    expect(requests).toEqual([{
      path: '/api/v1/chats/records/detail',
      body: {
        chat_session_uid: 'chat-1', record_uid: 'record-realtime-1', record_owner_user_id: 42,
        rel_uid: 'rel-realtime-1', seq: 18,
      },
    }])
  })

  it('projects a direct Bot timeline by canonical actor and sequence without human hydration', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        expect(path).toBe('/api/v1/chat/timeline/page')
        expect(body).toEqual({ chat_session_uid: 'chat-bot-1', before_seq: 0, limit: 100 })
        return {
          chat_session_uid: 'chat-bot-1',
          items: [
            {
              relation: { rel_uid: 'rel-2', record_uid: 'record-2', seq: 2, sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'bot-1', attach_at: 200 },
              record: { status: 1, payload: { record_uid: 'record-2', text_content: '回复', send_at: 200 } },
            },
            {
              relation: { rel_uid: 'rel-1', record_uid: 'record-1', seq: 1, sender_user_id: 42, sender_actor_kind: 1, attach_at: 100 },
              record: { status: 1, payload: { record_uid: 'record-1', text_content: '提问', send_at: 100 } },
            },
            {
              relation: { rel_uid: 'rel-2', record_uid: 'record-2', seq: 2, sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'bot-1', attach_at: 201 },
              record: { status: 1, payload: { record_uid: 'record-2', text_content: '重复投影', send_at: 201 } },
            },
            {
              relation: { rel_uid: 'rel-3', record_uid: 'record-3', seq: 3, sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'bot-1', attach_at: 300 },
              record: { status: 2, payload: { record_uid: 'record-3', text_content: '不可展示的 Record', send_at: 300 } },
            },
          ],
        }
      }),
    }
    const profile = { publicProfilesByUserIds: vi.fn(), sealProfileImageRef: vi.fn() }
    const media = { recordMediaUnavailable: () => false, richContentBlocks: vi.fn((item: unknown) => {
      const recordUid = String(((item as { relation?: { record_uid?: string } }).relation?.record_uid ?? ''))
      return recordUid === 'record-2' ? [{
        kind: 'file', mediaRef: 'secret-media-ref', fileName: 'report.pdf', mimeType: 'application/pdf', size: 10, sortOrder: 0,
      }] : []
    }) }
    const chat = new ChatService(
      runtime as never, {} as never, profile as never, media as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.readDirectBotConversation('bot-1', 'chat-bot-1')).resolves.toEqual({
      messages: [
        {
          messageId: 'rel-1', recordUid: 'record-1', role: 'user', content: '提问', status: 'sent',
          createdAtMillis: 100, attachments: [],
        },
        {
          messageId: 'rel-2', recordUid: 'record-2', role: 'assistant', content: '回复', status: 'sent',
          createdAtMillis: 200,
          attachments: [{
            kind: 'file', fileName: 'report.pdf', mimeType: 'application/pdf', size: 10,
            durationMillis: 0, width: 0, height: 0, sortOrder: 0,
          }],
        },
      ],
      latestSequence: 3,
    })
    expect(profile.publicProfilesByUserIds).not.toHaveBeenCalled()
    expect(profile.sealProfileImageRef).not.toHaveBeenCalled()
  })

  it('keeps relation identity separate from owner-scoped Record identity', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({
        chat_session_uid: 'chat-bot-1',
        items: [
          {
            relation: {
              rel_uid: 'rel-user', record_uid: 'shared-record', record_owner_user_id: 42,
              seq: 1, sender_user_id: 42, sender_actor_kind: 1, attach_at: 100,
            },
            record: { status: 1, payload: { record_uid: 'shared-record', text_content: '用户消息' } },
          },
          {
            relation: {
              rel_uid: 'rel-bot', record_uid: 'shared-record', record_owner_user_id: 9001,
              seq: 2, sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'bot-1', attach_at: 200,
            },
            record: { status: 1, payload: { record_uid: 'shared-record', text_content: 'Bot 消息' } },
          },
        ],
      })),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []) } as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.readDirectBotConversation('bot-1', 'chat-bot-1')).resolves.toMatchObject({
      messages: [
        { messageId: 'rel-user', recordUid: 'shared-record', role: 'user' },
        { messageId: 'rel-bot', recordUid: 'shared-record', role: 'assistant' },
      ],
    })
  })

  it('fails closed when relation and hydrated Record identities disagree', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ chat_session_uid: 'chat-bot-1', items: [{
        relation: {
          rel_uid: 'rel-1', record_uid: 'record-1', record_owner_user_id: 42,
          seq: 1, sender_user_id: 42, sender_actor_kind: 1, attach_at: 100,
        },
        record: { status: 1, payload: { record_uid: 'other-record', text_content: '错位消息' } },
      }] })),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []) } as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.readDirectBotConversation('bot-1', 'chat-bot-1'))
      .rejects.toMatchObject({ code: 'bot-chat-timeline-contract-invalid' })
  })

  it('fails closed when a direct Bot timeline contains another actor', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({ chat_session_uid: 'chat-bot-1', items: [{
        relation: { rel_uid: 'rel-1', record_uid: 'record-1', seq: 1, sender_user_id: 9002, sender_actor_kind: 2, sender_bot_uid: 'other-bot', attach_at: 100 },
        record: { status: 1, payload: { record_uid: 'record-1', text_content: '错误 actor' } },
      }] })),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []) } as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.readDirectBotConversation('bot-1', 'chat-bot-1'))
      .rejects.toMatchObject({ code: 'bot-chat-timeline-contract-invalid' })
  })

  it('keeps a safe rich preview when timeline attachments have no delivery URL', async () => {
    const runtime = {
      stateStore: { async uniqueCode() { return 'device-secret' } },
      config: { maxTextLength: 20_000 },
    }
    const media = {
      recordContentPayload: vi.fn(() => ({
        media_refs: [{ file_asset_uid: 'file-without-url' }],
      })),
      richContentBlocks: vi.fn(() => []),
      recordMediaUnavailable: vi.fn(() => true),
    }
    const chat = new ChatService(
      runtime as never, {} as never,
      { sealProfileImageRef: vi.fn(async () => 'avatar-ref') } as never,
      media as never, {} as never, {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never, {} as never,
    )

    const [item] = await chat.chatTimelineItems({ items: [{
      media_display_items: [{ file_asset_uid: 'file-without-url', file_type: 6, file_name: '方案.pdf' }],
      relation: {
        record_uid: 'record-without-url', sender_user_id: 13,
        display_name_snapshot: '发送者', attach_at: 1_710_000_000_000, seq: 8,
      },
      record: { status: 1, payload: {
        record_uid: 'record-without-url', text_content: '说明[jm_emoji:heart_eyes]',
        content_payload: {
          media_refs: [{ file_asset_uid: 'file-without-url' }],
        },
      } },
    }] }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, 'chat-1')

    expect(item).toMatchObject({
      contentBlocks: [],
      conversationPreview: '[文件] 说明[jm_emoji:heart_eyes]',
    })
  })

  it.each([13, '6690025278483443577'])('preserves owner %s through realtime refs, related notes and extensions', async owner => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      requireSession: vi.fn(async () => session),
      stateStore: { async uniqueCode() { return 'device-secret' } },
      config: { maxTextLength: 20_000 },
      authenticatedChatPost: vi.fn(async () => ({ children: [] })),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-1', displayName: '同事',
      })),
      chatTimelineItemKey: vi.fn(async () => 'timeline-item-key'),
    }
    const profile = { sealProfileImageRef: vi.fn(async () => 'opaque-avatar') }
    const media = {
      recordContentPayload: vi.fn(() => ({})),
      recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []),
    }
    const arko = { currentUserAgentSourceFallback: vi.fn(() => undefined) }
    const aiPolish = { timelineAiPolish: vi.fn(() => undefined) }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, media as never, {} as never,
      {} as never, arko as never, aiPolish as never, {} as never,
    )
    const items = await chat.chatTimelineItems({ items: [{
      relation: {
        record_uid: 'record-b', rel_uid: 'relation-b', sender_user_id: 13,
        record_owner_user_id: owner, display_name_snapshot: 'B 用户', attach_at: 1_710_000_000_000, seq: 8,
      },
      record: { status: 1, payload: { title: '', text_content: '问题不大', template_kind: 1, display_kind: 0 } },
    }] }, session, 'chat-1', 'group_chat')

    expect(items[0]?.messageActionRef).toMatch(/^arkme-message-action-v1\./u)
    expect(items[0]?.messageRef).toMatch(/^arkme-message-v1\./u)
    expect(items[0]?.messageWithdrawalRef).toMatch(/^arkme-message-withdrawal-v1\./u)
    expect(items[0]?.timelineItemKey).toBe('timeline-item-key')
    await expect(chat.relatedQuickNoteLocator('source-ref', items[0]?.messageActionRef ?? ''))
      .resolves.toEqual({
        viewerUserId: 42,
        sourceRef: 'source-ref',
        sourceOwnerRef: 'chat-1',
        contextType: 'chat',
        recordUid: 'record-b',
        recordOwnerUserId: owner,
        chatSessionUid: 'chat-1',
    })
    await chat.sourceMessageExtensionContext('source-ref', items[0]!.messageActionRef!)
    expect(runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/extensions/subtree/page', {
      chat_session_uid: 'chat-1', anchor_record_owner_user_id: owner, anchor_record_uid: 'record-b', limit: 100,
    }, session, undefined)

  })

  it('marks Bot and ownerless generic chat messages as unsupported quick-note detail sources', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'bot-detail-signing-key') },
    }
    const media = {
      recordContentPayload: vi.fn(() => ({})),
      recordMediaUnavailable: vi.fn(() => false),
      richContentBlocks: vi.fn(() => []),
    }
    const chat = new ChatService(
      runtime as never,
      { chatTimelineItemKey: vi.fn(async () => 'timeline-item-key') } as never,
      { sealProfileImageRef: vi.fn(async () => 'opaque-avatar') } as never,
      media as never,
      {} as never,
      {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      { timelineAiPolish: vi.fn(() => undefined) } as never,
      {} as never,
    )

    const items = await chat.chatTimelineItems({ items: [{
      relation: {
        rel_uid: 'relation-bot', record_uid: 'record-bot', record_owner_user_id: 9001,
        sender_user_id: 9001, sender_actor_kind: 2, sender_bot_uid: 'daily-statistics-bot', seq: 1, attach_at: 100,
      },
      record: { status: 1, payload: { record_uid: 'record-bot', text_content: '每日统计' } },
    }, {
      relation: {
        rel_uid: 'relation-ownerless', record_uid: 'record-ownerless', sender_user_id: 0, seq: 2, attach_at: 200,
      },
      record: { status: 1, payload: { record_uid: 'record-ownerless', text_content: '无作者定位的系统消息' } },
    }] }, session, 'chat-1', 'group_chat')

    expect(items).toMatchObject([
      { itemUid: 'record-bot', quickNoteDetailsSupported: false },
      { itemUid: 'record-ownerless', quickNoteDetailsSupported: false },
    ])
  })

  it.each([
    { label: 'explicit Bot', owner: 9001, actorKind: 2, botUid: 'daily-statistics-bot', supported: false },
    { label: 'legacy Bot with unsafe numeric owner', owner: 6349264209489892000, actorKind: 1, botUid: '', supported: false },
    { label: 'legacy Bot with unsafe string owner', owner: '6349264209489892000', actorKind: 1, botUid: '', supported: false },
    { label: 'human', owner: 9001, actorKind: 1, botUid: '', supported: true },
  ])('preserves quick-note eligibility for $label in paged and pushed messages', async ({ owner, actorKind, botUid, supported }) => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'bot-page-signing-key') },
      requireSession: vi.fn(async () => session),
      authenticatedChatPost: vi.fn(async () => ({
        items: [{
          relation: {
            rel_uid: 'relation-bot-page', record_uid: 'record-bot-page', record_owner_user_id: owner,
            sender_user_id: owner, sender_actor_kind: actorKind, sender_bot_uid: botUid, seq: 1, attach_at: 100,
          },
          record: { status: 1, payload: { record_uid: 'record-bot-page', text_content: '每日统计' } },
        }],
        has_more: false,
      })),
    }
    const chat = new ChatService(
      runtime as never,
      {
        openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'chat-1', displayName: '测试群' })),
        sourceItem: vi.fn(async () => ({ kind: 'group_chat' })),
        chatTimelineItemKey: vi.fn(async () => 'timeline-item-key'),
      } as never,
      {
        publicProfilesByUserIds: vi.fn(async () => new Map()),
        sealProfileImageRef: vi.fn(async () => 'opaque-avatar'),
      } as never,
      {
        recordContentPayload: vi.fn(() => ({})),
        recordMediaUnavailable: vi.fn(() => false),
        richContentBlocks: vi.fn(() => []),
      } as never,
      {} as never,
      {} as never,
      { currentUserAgentSourceFallback: vi.fn(() => undefined) } as never,
      {
        timelineAiPolish: vi.fn(() => undefined),
        queryGroupAiPolishConfig: vi.fn(async () => { throw new Error('optional decoration unavailable') }),
        queryGroupAiPolishNotices: vi.fn(async () => { throw new Error('optional decoration unavailable') }),
      } as never,
      {} as never,
    )

    const page = await chat.readSource('source', { limit: 30 })

    const pushed = await chat.chatTimelineItems(await runtime.authenticatedChatPost(), session, 'chat-1', 'group_chat')
    for (const items of [page.items, pushed]) {
      expect(items).toHaveLength(1)
      expect(items[0]?.quickNoteDetailsSupported !== false).toBe(supported)
    }
  })

  it('loads quick-note extensions from the durable chat tree identity without creating a copy link', async () => {
    const quote = { version: 1, projection: 'arkme-text-v1', sourceDigest: 'a'.repeat(64), start: 0, end: 3,
      text: '原快记', prefix: '', suffix: '' }
    const worldPost = vi.fn(async () => { throw new Error('chat detail must not use the public-record extension list') })
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== '/api/v1/chats/extensions/subtree/page') throw new Error(`unexpected chat path: ${path}`)
      return {
        chat_session_uid: 'chat-1',
        parent: {
          relation: {
            chat_session_uid: 'chat-1', rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1',
            record_owner_user_id: 42, sender_user_id: 42, display_name_snapshot: '测试用户', seq: 9,
            attach_at: 1_787_735_000_000,
          },
          record: { status: 1, payload: { record_uid: 'record-snapshot-1', text_content: '原快记' } },
        },
        children: [{
          edge: {
            chat_session_uid: 'chat-1', parent_record_owner_user_id: 42, parent_record_uid: 'record-snapshot-1',
            child_record_owner_user_id: 17, child_record_uid: 'extension-record-1',
            root_record_owner_user_id: 42, root_record_uid: 'record-snapshot-1', source_mode: 1,
            quote_reply: quote, quote_reply_state: 'available',
            created_at: 1_787_735_200_000, updated_at: 1_787_735_200_000,
          },
          item: {
            relation: {
              chat_session_uid: 'chat-1', rel_uid: 'rel-extension-1', record_uid: 'extension-record-1',
              record_owner_user_id: 7, sender_user_id: 7, display_name_snapshot: '延展者', seq: 10,
              attach_at: 1_787_735_200_000,
            },
            record: { status: 1, payload: {
              record_uid: 'extension-record-1', text_content: '补充信息', template_kind: 2, display_kind: 0,
              content_payload: { media_refs: [
                { file_asset_uid: 'asset-image-1234', file_name: '补充截图.png', file_kind: 1, mime_type: 'image/png', size: 12, sort_order: 0 },
                { file_asset_uid: 'asset-file-12345', file_name: '补充方案.pdf', file_kind: 4, mime_type: 'application/pdf', size: 34, sort_order: 1 },
              ] },
            } },
          },
        }],
        has_more: false,
        next_after_cursor: null,
      }
    })
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedWorldPost: worldPost,
      authenticatedChatPost: chatPost,
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-1', displayName: '同事',
    })) }
    const contentBlocks = [
      { kind: 'image', mediaRef: 'extension-image-ref', originalRef: 'extension-image-original-ref', fileAssetUid: 'asset-image-1234', fileName: '补充截图.png', mimeType: 'image/png', size: 12, sortOrder: 0 },
      { kind: 'file', mediaRef: 'extension-file-ref', originalRef: 'extension-file-original-ref', fileAssetUid: 'asset-file-12345', fileName: '补充方案.pdf', mimeType: 'application/pdf', size: 34, sortOrder: 1 },
    ]
    const media = {
      hydrateRecordMediaPage: vi.fn(async () => ({
        displayItemsByRecordUid: new Map([['extension-record-1', [
          { file_asset_uid: 'asset-image-1234', preview_url: 'https://record.test/preview.png', download_url: 'https://record.test/image.png' },
          { file_asset_uid: 'asset-file-12345', download_url: 'https://record.test/brief.pdf' },
        ]]]),
        unavailableRecordUids: new Set<string>(),
      })),
      recordMediaUnavailable: () => false, richContentBlocks: vi.fn((_raw: unknown, _viewerUserId: number, displayItems: unknown[] = []) => displayItems.length === 0 ? [] : contentBlocks),
    }
    const profile = { sealProfileImageRef: vi.fn(async () => 'current-extension-avatar') }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, media as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect((chat as unknown as {
      sourceMessageExtensionContext(sourceRef: string, actionRef: string): Promise<unknown>
    }).sourceMessageExtensionContext('opaque-source', snapshotActionRef())).resolves.toEqual({
      parentRecordUid: 'record-snapshot-1',
      extensionCount: 1,
      extensions: [expect.objectContaining({
        recordUid: 'extension-record-1', textContent: '补充信息',
        parentRecordUid: 'record-snapshot-1', recordOwnerUserId: 17, level: 2,
        contentBlocks, senderMemberRef: expect.any(String), senderIsMe: false,
        senderAvatarUrl: 'current-extension-avatar',
        quote, quoteState: 'available', relationUid: 'rel-extension-1', sequence: 10,
      })],
    })
    expect(profile.sealProfileImageRef).toHaveBeenCalledWith(42, 7)
    expect(media.hydrateRecordMediaPage).toHaveBeenCalledOnce()
    expect(media.richContentBlocks).toHaveBeenCalledWith(
      expect.objectContaining({ record_uid: 'extension-record-1' }),
      42,
      expect.any(Array),
    )
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/extensions/subtree/page',
      {
        chat_session_uid: 'chat-1', anchor_record_owner_user_id: 42,
        anchor_record_uid: 'record-snapshot-1', limit: 100,
      },
      expect.anything(), undefined,
    )
    expect(worldPost).not.toHaveBeenCalled()
  })

  it('creates a private-chat extension child through the desktop chat contract', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const worldPost = vi.fn(async () => { throw new Error('private chat extension must not use the public-record API') })
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== '/api/v1/chats/extensions/children/create') throw new Error(`unexpected chat path: ${path}`)
      return {
        chat_session_uid: body.chat_session_uid,
        parent_record_owner_user_id: body.parent_record_owner_user_id,
        parent_record_uid: body.parent_record_uid,
        child_record_uid: body.child_record_uid,
        child_rel_uid: body.child_rel_uid,
        root_record_owner_user_id: 42,
        root_record_uid: 'record-snapshot-1',
        seq: 10,
      }
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedWorldPost: worldPost,
      authenticatedChatPost: chatPost,
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-1', displayName: '同事',
      })),
      invalidateSourceListCache: vi.fn(),
    }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: 'profile-avatar-42',
      arkmeId: 'doge', accountType: 1, createdAt: 1,
      bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    }, cachedAtMillis: 1, revision: 1 })) }
    const assets = [
      { fileAssetUid: 'asset-image-1234', fileName: 'photo.png', mimeType: 'image/png', size: 12, fileKind: 1 as const },
      { fileAssetUid: 'asset-file-12345', fileName: 'brief.pdf', mimeType: 'application/pdf', size: 34, fileKind: 4 as const },
    ]
    const record = { createFileAssetsForConversation: vi.fn(), createTextForConversation: vi.fn() }
    const contentBlocks = [
      { kind: 'image', mediaRef: 'sent-image-ref', originalRef: 'sent-image-original-ref', fileAssetUid: 'asset-image-1234', fileName: 'photo.png', mimeType: 'image/png', size: 12, sortOrder: 0 },
      { kind: 'file', mediaRef: 'sent-file-ref', originalRef: 'sent-file-original-ref', fileAssetUid: 'asset-file-12345', fileName: 'brief.pdf', mimeType: 'application/pdf', size: 34, sortOrder: 1 },
    ]
    const media = { recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => contentBlocks) }
    const realtime = {
      nextChatClientRevision: vi.fn(() => 6),
      emitChatClientEvent: vi.fn(),
      scheduleChatSessionProjection: vi.fn(),
    }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, media as never, record as never,
      {} as never, {} as never, {} as never, realtime as never,
    )

    await expect((chat as unknown as {
      extendSourceMessage(
        sourceRef: string,
        actionRef: string,
        text: string,
        recordUid: string,
        assets: typeof assets,
        options: { relationUid: string },
      ): Promise<unknown>
    }).extendSourceMessage(
      'opaque-source', snapshotActionRef(), ' 附件延展 ',
      childRecordUid, assets, { relationUid: childRelationUid },
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      status: 1,
      localState: 'synced',
      extension: { textContent: '附件延展', templateKind: 2, contentBlocks },
    })
    expect(media.richContentBlocks).toHaveBeenCalledWith(
      expect.objectContaining({ record_uid: childRecordUid }),
      42,
    )
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/extensions/children/create',
      {
        chat_session_uid: 'chat-1',
        parent_record_owner_user_id: 42,
        parent_record_uid: 'record-snapshot-1',
        child_record_uid: childRecordUid,
        child_rel_uid: childRelationUid,
        template_kind: 2,
        sender_avatar_url: 'profile-avatar-42',
        text_content: '附件延展',
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 1,
          media_refs: [
            {
              file_asset_uid: 'asset-image-1234', content_file_role: 1, render_role: 1, sort_order: 0,
              file_name: 'photo.png', file_kind: 1, mime_type: 'image/png', size: 12,
            },
            {
              file_asset_uid: 'asset-file-12345', content_file_role: 1, render_role: 1, sort_order: 1,
              file_name: 'brief.pdf', file_kind: 4, mime_type: 'application/pdf', size: 34,
            },
          ],
        },
        create_at: expect.any(Number),
      },
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
    expect(worldPost).not.toHaveBeenCalled()
    expect(record.createTextForConversation).not.toHaveBeenCalled()
    expect(record.createFileAssetsForConversation).not.toHaveBeenCalled()
    expect(realtime.scheduleChatSessionProjection).toHaveBeenCalledWith('chat-1', 10)
  })

  it.each([17, '6690025278483443577'])('validates and extends a selected descendant owned by %s in the current chat', async (ownerId) => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const worldPost = vi.fn(async () => { throw new Error('chat descendant must not use the public-record extension list') })
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/chats/extensions/subtree/page') return {
        chat_session_uid: 'chat-1',
        parent: {
          relation: {
            chat_session_uid: 'chat-1', rel_uid: 'rel-snapshot-1', record_uid: 'record-snapshot-1',
            record_owner_user_id: 42, sender_user_id: 42, display_name_snapshot: '测试用户', seq: 9,
            attach_at: 1_787_735_000_000,
          },
          record: { status: 1, payload: { record_uid: 'record-snapshot-1', text_content: '原快记' } },
        },
        children: [{
          edge: {
            chat_session_uid: 'chat-1', parent_record_owner_user_id: 42, parent_record_uid: 'record-snapshot-1',
            child_record_owner_user_id: ownerId, child_record_uid: 'extension-level-two',
            root_record_owner_user_id: 42, root_record_uid: 'record-snapshot-1', source_mode: 1,
            created_at: 1_787_735_200_000, updated_at: 1_787_735_200_000,
          },
          item: {
            relation: {
              chat_session_uid: 'chat-1', rel_uid: 'rel-extension-1', record_uid: 'extension-level-two',
              record_owner_user_id: 7, sender_user_id: 7, display_name_snapshot: '延展者', seq: 10,
              attach_at: 1_787_735_200_000,
            },
            record: { status: 1, payload: {
              record_uid: 'extension-level-two', text_content: '二级延展', template_kind: 1, display_kind: 0,
            } },
          },
        }],
        has_more: false,
        next_after_cursor: null,
      }
      if (path === '/api/v1/chats/extensions/children/create') return {
        child_record_uid: body.child_record_uid,
        child_rel_uid: body.child_rel_uid,
        seq: 20,
      }
      throw new Error(`unexpected chat path: ${path}`)
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedWorldPost: worldPost,
      authenticatedChatPost: chatPost,
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-1', displayName: '同事',
    })) }
    const profile = { sealProfileImageRef: vi.fn(async () => 'current-extension-avatar'), refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
      createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: {},
    } })) }
    const realtime = { scheduleChatSessionProjection: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, realtime as never,
    )

    await expect(chat.extendSourceMessage(
      'opaque-source', snapshotActionRef(), '三级延展', childRecordUid, [],
      { relationUid: childRelationUid, parentRecordUid: 'extension-level-two' },
    )).resolves.toMatchObject({
      parentRecordUid: 'extension-level-two',
      extension: { parentRecordUid: 'extension-level-two', level: 3, textContent: '三级延展' },
    })
    expect(worldPost).not.toHaveBeenCalled()
    expect(chatPost).toHaveBeenCalledWith('/api/v1/chats/extensions/subtree/page', {
      chat_session_uid: 'chat-1', anchor_record_owner_user_id: 42,
      anchor_record_uid: 'record-snapshot-1', limit: 100,
    }, expect.anything(), undefined)
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/extensions/children/create',
      expect.objectContaining({
        chat_session_uid: 'chat-1',
        parent_record_owner_user_id: ownerId,
        parent_record_uid: 'extension-level-two',
        child_record_uid: childRecordUid,
        child_rel_uid: childRelationUid,
      }),
      expect.anything(), undefined, { trackWriteOutcome: true },
    )
  })

  it('creates a group-chat extension child through the same durable desktop chat contract', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== '/api/v1/chats/extensions/children/create') throw new Error(`unexpected chat path: ${path}`)
      return { child_record_uid: body.child_record_uid, child_rel_uid: body.child_rel_uid, seq: 18 }
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: chatPost,
      authenticatedWorldPost: vi.fn(async () => { throw new Error('group chat extension must not use the public-record API') }),
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-1', displayName: '512',
    })) }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
      createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    } })) }
    const realtime = { scheduleChatSessionProjection: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, realtime as never,
    )

    await expect(chat.extendSourceMessage(
      'opaque-source', snapshotActionRef(), '群聊延展', childRecordUid, [], { relationUid: childRelationUid },
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      relationUid: childRelationUid,
      sequence: 18,
      localState: 'synced',
      extension: { textContent: '群聊延展' },
    })
    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(runtime.authenticatedWorldPost).not.toHaveBeenCalled()
    expect(realtime.scheduleChatSessionProjection).toHaveBeenCalledWith('chat-1', 18)
  })

  it('creates group-chat extensions with reserved Asen mention ranges adjusted from raw input', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== '/api/v1/chats/extensions/children/create') throw new Error(`unexpected chat path: ${path}`)
      return { child_record_uid: body.child_record_uid, child_rel_uid: body.child_rel_uid, seq: 19 }
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: chatPost,
      authenticatedWorldPost: vi.fn(async () => { throw new Error('group chat extension must not use the public-record API') }),
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-1', displayName: '512',
    })) }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
      createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    } })) }
    const realtime = { scheduleChatSessionProjection: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, realtime as never,
    )

    await expect(chat.extendSourceMessage(
      'opaque-source', snapshotActionRef(), '  @阿森 看看 ', childRecordUid, [], {
        relationUid: childRelationUid,
        botMentions: [{ botRef: 'asen', startIndex: 2, length: 3 }],
      },
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      relationUid: childRelationUid,
      sequence: 19,
      localState: 'synced',
      extension: { textContent: '@阿森 看看' },
    })
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/extensions/children/create',
      expect.objectContaining({
        chat_session_uid: 'chat-1',
        parent_record_owner_user_id: 42,
        parent_record_uid: 'record-snapshot-1',
        child_record_uid: childRecordUid,
        child_rel_uid: childRelationUid,
        text_content: '@阿森 看看',
        content_payload: expect.objectContaining({
          mention_metadata: expect.objectContaining({
            bot_mentions: [expect.objectContaining({
              bot_uid: 'asen',
              display_name_snapshot: '阿森',
              start_index: 0,
              length: 3,
            })],
          }),
        }),
      }),
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
    expect(runtime.authenticatedWorldPost).not.toHaveBeenCalled()
    expect(realtime.scheduleChatSessionProjection).toHaveBeenCalledWith('chat-1', 19)
  })

  it('creates group-chat extensions with human mention ranges adjusted from raw input', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/chats/members/list') return { items: [{ user_id: 7, status: 1 }] }
      if (path === '/api/v1/chats/extensions/children/create') return {
        child_record_uid: body.child_record_uid,
        child_rel_uid: body.child_rel_uid,
        seq: 20,
      }
      throw new Error(`unexpected chat path: ${path}`)
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: chatPost,
      authenticatedWorldPost: vi.fn(async () => { throw new Error('group chat extension must not use the public-record API') }),
    }
    const source = { openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-1', displayName: '512',
    })) }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
      createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    } })) }
    const realtime = { scheduleChatSessionProjection: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, realtime as never,
    )
    const payload = Buffer.from(JSON.stringify({
      version: 1, viewerUserId: 42, chatSessionUid: 'chat-1', targetUserId: 7, displayNameSnapshot: '小林',
    }), 'utf8').toString('base64url')
    const mentionRef = `arkme-chat-human-mention-v1.${payload}.${createHmac('sha256', 'snapshot-test-signing-key')
      .update(`arkme-chat-human-mention-v1.${payload}`).digest('base64url')}`

    await expect(chat.extendSourceMessage(
      'opaque-source', snapshotActionRef(), '  前缀@小林 收到 ', childRecordUid, [], {
        relationUid: childRelationUid,
        humanMentions: [{ mentionRef, startIndex: 4, length: 3 }],
      },
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      relationUid: childRelationUid,
      sequence: 20,
      localState: 'synced',
      extension: { textContent: '前缀@小林 收到' },
    })
    expect(chatPost).toHaveBeenNthCalledWith(
      1,
      '/api/v1/chats/members/list',
      { chat_session_uid: 'chat-1', active_only: true },
      expect.anything(),
      undefined,
    )
    expect(chatPost).toHaveBeenLastCalledWith(
      '/api/v1/chats/extensions/children/create',
      expect.objectContaining({
        chat_session_uid: 'chat-1',
        parent_record_owner_user_id: 42,
        parent_record_uid: 'record-snapshot-1',
        child_record_uid: childRecordUid,
        child_rel_uid: childRelationUid,
        text_content: '前缀@小林 收到',
        content_payload: expect.objectContaining({
          mention_metadata: expect.objectContaining({
            human_mentions: [expect.objectContaining({
              user_id: 7,
              display_name_snapshot: '小林',
              start_index: 2,
              length: 3,
            })],
            source_checksum: createHash('sha256').update(JSON.stringify({
              text_content: '前缀@小林 收到',
              human_mentions: [{ user_id: 7, start_index: 2, length: 3 }],
              bot_mentions: [],
            })).digest('hex'),
          }),
        }),
      }),
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
    expect(runtime.authenticatedWorldPost).not.toHaveBeenCalled()
    expect(realtime.scheduleChatSessionProjection).toHaveBeenCalledWith('chat-1', 20)
  })

  it('creates a send-to-self extension through the durable desktop record-extension contract', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const assets = [{
      fileAssetUid: 'asset-image-1234', fileName: 'photo.png', mimeType: 'image/png', size: 12, fileKind: 1 as const,
    }]
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedWorldPost: vi.fn(async () => { throw new Error('record extension must not use the public-record API') }),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'send_to_self', ownerRef: 'all', displayName: '发给自己',
      })),
      invalidateSourceListCache: vi.fn(),
    }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: 'profile-avatar-42',
      arkmeId: 'doge', accountType: 1, createdAt: 1,
      bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    }, cachedAtMillis: 1, revision: 1 })) }
    const record = {
      createExtensionForConversation: vi.fn(async () => ({ recordUid: childRecordUid, status: 1, localState: 'synced' })),
      createTextForConversation: vi.fn(),
      createFileAssetsForConversation: vi.fn(),
    }
    const realtime = { nextChatClientRevision: vi.fn(() => 7), emitChatClientEvent: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, record as never,
      {} as never, {} as never, {} as never, realtime as never,
    )
    const recordActionRef = snapshotActionRef({
      sourceKind: 'record', sourceOwnerRef: 'all', chatSessionUid: '', relationUid: '',
      recordOwnerUserId: 42, recordUid: 'record-snapshot-1', senderUserId: 42,
    })

    await expect(chat.extendSourceMessage(
      'opaque-source', recordActionRef, ' 附件延展 ', childRecordUid, assets,
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      status: 1,
      localState: 'synced',
      extension: { textContent: '附件延展', templateKind: 2 },
    })
    expect(record.createExtensionForConversation).toHaveBeenCalledWith(
      'record-snapshot-1', childRecordUid, '附件延展', assets, undefined, undefined,
    )
    expect(record.createTextForConversation).not.toHaveBeenCalled()
    expect(record.createFileAssetsForConversation).not.toHaveBeenCalled()
    expect(runtime.authenticatedWorldPost).not.toHaveBeenCalled()
    expect(source.invalidateSourceListCache).toHaveBeenCalledWith(42, 'send_to_self')
    expect(realtime.emitChatClientEvent).toHaveBeenCalledWith({ type: 'projection-invalidated', revision: 7, projection: 'record' })
  })

  it('creates a topic extension through the desktop topic-extension endpoint', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const assets = [{
      fileAssetUid: 'asset-image-1234', fileName: 'photo.png', mimeType: 'image/png', size: 12, fileKind: 1 as const,
    }]
    const authenticatedPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== '/api/v1/topics/records/extensions/create') throw new Error(`unexpected record path: ${path}`)
      return {
        record_uid: body.record_uid,
        record_status: 1,
        topic_uid: body.topic_uid,
        rel_uid: 'rel-topic-child-1',
        relation_status: 1,
        edge_uid: 'edge-topic-child-1',
        parent_record_uid: body.parent_record_uid,
        root_record_uid: body.parent_record_uid,
        edge_status: 1,
      }
    })
    const runtime = {
      config,
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost,
      authenticatedWorldPost: vi.fn(async () => { throw new Error('topic extension must not use the public-record API') }),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({
        version: 1, userId: 42, kind: 'topic', ownerRef: 'topic-1', displayName: '实习性',
      })),
      invalidateSourceListCache: vi.fn(),
    }
    const profile = { refreshProfile: vi.fn(async () => ({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: 'profile-avatar-42',
      arkmeId: 'doge', accountType: 1, createdAt: 1,
      bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
    } })) }
    const record = { createExtensionForConversation: vi.fn(), createPersonalRecord: runtime.authenticatedPost }
    const realtime = { nextChatClientRevision: vi.fn(() => 8), emitChatClientEvent: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, record as never,
      {} as never, {} as never, {} as never, realtime as never,
    )
    const topicActionRef = snapshotActionRef({
      sourceKind: 'record', sourceOwnerRef: 'topic-1', chatSessionUid: '', relationUid: '',
      recordOwnerUserId: 42, recordUid: 'record-snapshot-1', senderUserId: 42,
    })

    await expect(chat.extendSourceMessage(
      'opaque-topic-source', topicActionRef, ' 主题延展 ', childRecordUid, assets,
    )).resolves.toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-snapshot-1',
      relationUid: 'rel-topic-child-1',
      status: 1,
      localState: 'synced',
      extension: { textContent: '主题延展', templateKind: 2 },
    })
    expect(authenticatedPost).toHaveBeenCalledWith(
      '/api/v1/topics/records/extensions/create',
      {
        topic_uid: 'topic-1',
        parent_record_uid: 'record-snapshot-1',
        record_uid: childRecordUid,
        template_kind: 2,
        title: '',
        text_content: '主题延展',
        sender_snapshot: { avatar: 'profile-avatar-42', nickname: '狗才' },
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 1,
          media_refs: [{
            file_asset_uid: 'asset-image-1234', content_file_role: 1, render_role: 1, sort_order: 0,
            file_name: 'photo.png', file_kind: 1, mime_type: 'image/png', size: 12,
          }],
        },
        send_at: expect.any(Number),
      },
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
    expect(record.createExtensionForConversation).not.toHaveBeenCalled()
    expect(runtime.authenticatedWorldPost).not.toHaveBeenCalled()
    expect(source.invalidateSourceListCache).toHaveBeenCalledWith(42, 'send_to_self')
    expect(realtime.emitChatClientEvent).toHaveBeenCalledWith({ type: 'projection-invalidated', revision: 8, projection: 'record' })
  })

  it('resolves normal message copy links using the Flutter source anchor field names', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        expect(path).toBe('/api/v1/chats/messages/copy-link/resolve')
        expect(body).toEqual({ sid: 'U2HQgn1RhPJZaFmx' })
        return {
          sid: 'U2HQgn1RhPJZaFmx',
          display_title: '实习性的快记',
          generated_at: 1_787_733_600_000,
          access_mode: 'normal',
          source_context: {
            chat_session_uid: 'chat-session-1',
            anchors: [{
              rel_uid: 'rel-1',
              record_uid: 'record-1',
              record_owner_user_id: 42,
              seq: 18,
            }],
          },
          items: [{
            source_kind: 'record',
            sender_display_name: '实习性',
            title: '快记标题',
            text_content: '快记正文',
            send_at: 1_787_733_600_000,
            template_kind: 1,
            display_kind: 0,
            official_mark: 0,
            media_items: [],
          }],
          presentation: [{ kind: 'item', item_index: 0 }],
        }
      }),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.resolveMessageCopyLink(' U2HQgn1RhPJZaFmx ')).resolves.toMatchObject({
      sid: 'U2HQgn1RhPJZaFmx',
      displayTitle: '实习性的快记',
      accessMode: 'normal',
      sourceSessionUid: 'chat-session-1',
      sourceAnchors: [{ relationUid: 'rel-1', recordUid: 'record-1', recordOwnerUserId: 42, sequence: 18 }],
    })
  })

  it('loads existing quick-note extensions through the Flutter public-record extend-list service contract', async () => {
    const worldPostBodies: Record<string, unknown>[] = []
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({
        sid: 'U2HQgn1RhPJZaFmx',
        display_title: '1D3E的快记',
        generated_at: 1_787_733_600_000,
        access_mode: 'normal',
        source_context: {
          chat_session_uid: 'chat-session-1',
          anchors: [{
            rel_uid: 'rel-1',
            record_uid: 'parent-record-1',
            record_owner_user_id: 42,
            seq: 18,
          }],
        },
        items: [{
          record_uid: 'public-parent-record-1',
          source_kind: 'record',
          sender_display_name: '1D3E',
          title: '',
          text_content: 'OK',
          send_at: 1_787_733_600,
          template_kind: 1,
          display_kind: 0,
          official_mark: 0,
          media_items: [],
        }],
        presentation: [{ kind: 'item', item_index: 0 }],
      })),
      authenticatedWorldPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        worldPostBodies.push({ path, body })
        return {
          list: [{
            record_uid: 'extension-record-1',
            user_id: 42,
            nick_name: '睡觉',
            avatar: 'avatar-ref-42',
            content: '1',
            parent_record_uid: 'public-parent-record-1',
            created_at: 1_787_735_200,
            published_at: 1_787_735_200,
          }],
          total: 1,
          has_more: false,
        }
      }),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.resolveMessageCopyLink('U2HQgn1RhPJZaFmx')).resolves.toMatchObject({
      recordContext: {
        extensionCount: 1,
        extensions: [{
          recordUid: 'extension-record-1',
          senderDisplayName: '睡觉',
          senderAvatarUrl: 'avatar-ref-42',
          textContent: '1',
          sendAtMillis: 1_787_735_200_000,
        }],
      },
    })
    expect(worldPostBodies).toEqual([{
      path: '/api/v1/public-record/extend-list',
      body: { record_uid: 'public-parent-record-1', limit: 50, offset: 0 },
    }])
  })

  it.each(['send_to_self', 'topic'] as const)('loads %s note replies from the record-owned tree, not world comments', async kind => {
    const ownerRef = kind === 'topic' ? 'topic-a' : 'self-a'
    const authenticatedPost = vi.fn(async () => ({
      record_uid: 'opened-note', root_record_uid: 'root-note',
      tree: { record_uid: 'root-note', children: [
        { record_uid: 'opened-note', children: [
          { record_uid: 'reply-1', children: [{ record_uid: 'reply-2', children: [] }] },
        ] },
        { record_uid: 'other-note', children: [] },
      ] },
      edges: [
        { parent_record_uid: 'opened-note', child_record_uid: 'reply-1', status: 1, create_at: 1_787_735_200_000 },
        { parent_record_uid: 'reply-1', child_record_uid: 'reply-2', status: 1, create_at: 1_787_735_300_000 },
      ],
      records: [
        { record_uid: 'reply-1', owner_user_id: 42, content_access_state: 1, status: 1,
          nickname: '写作者', text_content: '第一条回复', send_at: 1_787_735_200_000 },
        { record_uid: 'reply-2', content_access_state: 2, status: 1 },
        { record_uid: 'other-note', content_access_state: 1, status: 1, text_content: '无关内容' },
      ],
    }))
    const authenticatedWorldPost = vi.fn(async () => { throw new Error('personal replies must not use public comments') })
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      authenticatedPost, authenticatedWorldPost,
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind, ownerRef })) }
    const media = { hydrateRecordMediaPage: vi.fn(async () => ({
      displayItemsByRecordUid: new Map<string, unknown[]>(), unavailableRecordUids: new Set<string>(),
    })) }
    const record = { recordTimelineItemFromRaw: vi.fn((raw: { record_uid: string; nickname: string; text_content: string; send_at: number }) => ({
      itemUid: raw.record_uid, senderName: raw.nickname, title: '', textContent: raw.text_content,
      senderNameSnapshot: true, avatarRef: 'file_asset://historical_avatar_42',
      sendAtMillis: raw.send_at, templateKind: 1, displayKind: 0, contentBlocks: [],
    })) }
    const chat = new ChatService(runtime as never, source as never, {} as never, media as never,
      record as never, {} as never, {} as never, {} as never, {} as never)

    const result = await chat.sourceMessageExtensionContext('opaque-source', snapshotActionRef({
      sourceKind: 'record', sourceOwnerRef: ownerRef, chatSessionUid: '', relationUid: '',
      recordUid: 'opened-note',
    }))
    expect(authenticatedPost).toHaveBeenCalledWith('/api/v1/records/extensions/tree',
      { record_uid: 'opened-note' }, expect.any(Object), undefined, { lane: 'interactive-read', bypassCache: true })
    expect(authenticatedWorldPost).not.toHaveBeenCalled()
    expect(result).toMatchObject({ parentRecordUid: 'opened-note', extensionCount: 2,
      extensions: [
        { recordUid: 'reply-2', parentRecordUid: 'reply-1', level: 3, textContent: '该延展内容受隐私保护' },
        { recordUid: 'reply-1', parentRecordUid: 'opened-note', level: 2, textContent: '第一条回复',
          senderNameSnapshot: true, senderAvatarUrl: 'file_asset://historical_avatar_42' },
      ],
    })
    expect(JSON.stringify(result)).not.toContain('无关内容')
    expect(media.hydrateRecordMediaPage).toHaveBeenCalledOnce()
    expect(record.recordTimelineItemFromRaw).toHaveBeenCalledOnce()
  })

  it.each(['send_to_self', 'default_category', 'topic'] as const)('hydrates the same cross-topic source and related locator from %s', async kind => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const ownerRef = kind === 'topic' ? 'topic-new' : 'self'
    const parent = { record_uid: 'original', owner_user_id: 42, status: 1, content_access_state: 1,
      nickname: '作者', text_content: '未分类中的原消息', send_at: 1000 }
    const runtime = { requireSession: vi.fn(async () => session),
      stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
      authenticatedPost: vi.fn(async () => ({ record_uid: 'moved', parent_record_uid: 'original', root_record_uid: 'original',
        edges: [], tree: { record_uid: 'moved', children: [] }, records: [parent] })) }
    const source = { openSourceRef: vi.fn(async () => ({ kind, ownerRef })) }
    const media = { hydrateRecordMediaPage: vi.fn(async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() })) }
    const record = { recordTimelineItemFromRaw: vi.fn(() => ({ itemUid: 'original', senderName: '作者', selfRole: { roleId: 'parent-role', name: '角色作者' }, title: '',
      textContent: '未分类中的原消息', sendAtMillis: 1000, contentBlocks: [] })) }
    const privacy = { lockedRecordUids: vi.fn(async () => new Set()) }
    const chat = new ChatService(runtime as never, source as never, {} as never, media as never, record as never,
      {} as never, {} as never, {} as never, {} as never, privacy as never)
    const ref = snapshotActionRef({ sourceKind: 'record', sourceOwnerRef: ownerRef, recordUid: 'moved', chatSessionUid: '', relationUid: '' })
    const detail = await chat.sourceMessageExtensionContext('source', ref)
    const preview = await chat.sourceMessageExtensionParent('source', ref)
    expect(detail).toMatchObject({ parentRecordUid: 'moved', extensionCount: 0, extensions: [],
      extensionParent: { itemUid: 'original', senderName: '角色作者', textContent: '未分类中的原消息', sendAtMillis: 1000, recordOwnerUserId: 42 } })
    expect(preview.extensionParent).toEqual(detail.extensionParent)
    expect(await chat.relatedQuickNoteLocator('source', ref)).toMatchObject({ contextType: 'record', recordUid: 'moved', recordOwnerUserId: 42, chatSessionUid: '' })
    privacy.lockedRecordUids.mockResolvedValue(new Set(['original']))
    const locked = await chat.sourceMessageExtensionParent('source', ref)
    expect(locked.extensionParent?.textContent).toBe('该延展源暂不可用')
    expect(JSON.stringify(locked)).not.toContain('未分类中的原消息')
  })

  it('falls back to the copy-link source anchor when the resolve item does not expose a public record uid', async () => {
    const worldPostBodies: Record<string, unknown>[] = []
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({
        sid: 'U2HQgn1RhPJZaFmx',
        display_title: '1D3E的快记',
        generated_at: 1_787_733_600_000,
        access_mode: 'normal',
        source_context: {
          chat_session_uid: 'chat-session-1',
          anchors: [{
            rel_uid: 'rel-1',
            record_uid: 'anchor-record-1',
            record_owner_user_id: 42,
            seq: 18,
          }],
        },
        items: [{
          source_kind: 'record',
          sender_display_name: '1D3E',
          title: '',
          text_content: 'OK',
          send_at: 1_787_733_600_000,
          template_kind: 1,
          display_kind: 0,
          official_mark: 0,
          media_items: [],
        }],
        presentation: [{ kind: 'item', item_index: 0 }],
      })),
      authenticatedWorldPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        worldPostBodies.push({ path, body })
        return {
          list: [{
            record_uid: 'extension-record-1',
            nick_name: '睡觉',
            content: '1',
            parent_record_uid: 'anchor-record-1',
            created_at: 1_787_735_200,
          }],
          total: 1,
          has_more: false,
        }
      }),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.resolveMessageCopyLink('U2HQgn1RhPJZaFmx')).resolves.toMatchObject({
      recordContext: {
        extensionCount: 1,
        extensions: [{ recordUid: 'extension-record-1', textContent: '1' }],
      },
    })
    expect(worldPostBodies).toEqual([{
      path: '/api/v1/public-record/extend-list',
      body: { record_uid: 'anchor-record-1', limit: 50, offset: 0 },
    }])
  })

  it('keeps the copied quick-note detail usable when the public extension list is unavailable', async () => {
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async () => ({
        sid: 'U2HQgn1RhPJZaFmx',
        display_title: '1D3E的快记',
        generated_at: 1_787_733_600_000,
        access_mode: 'normal',
        source_context: {
          chat_session_uid: 'chat-session-1',
          anchors: [{
            rel_uid: 'rel-1',
            record_uid: 'parent-record-1',
            record_owner_user_id: 42,
            seq: 18,
          }],
        },
        items: [{
          source_kind: 'record',
          sender_display_name: '1D3E',
          title: '',
          text_content: 'OK',
          send_at: 1_787_733_600_000,
          template_kind: 1,
          display_kind: 0,
          official_mark: 0,
          media_items: [],
        }],
        presentation: [{ kind: 'item', item_index: 0 }],
      })),
      authenticatedWorldPost: vi.fn(async () => { throw new Error('world unavailable') }),
    }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.resolveMessageCopyLink('U2HQgn1RhPJZaFmx')).resolves.toMatchObject({
      displayTitle: '1D3E的快记',
      items: [{ textContent: 'OK' }],
    })
  })

  it('extends a normal message copy link through the Flutter public-record publish owner', async () => {
    const chatPostBodies: Record<string, unknown>[] = []
    const worldPostBodies: Record<string, unknown>[] = []
    const runtime = {
      config,
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        chatPostBodies.push({ path, body })
        return {
          sid: 'U2HQgn1RhPJZaFmx',
          display_title: '1D3E的快记',
          generated_at: 1_787_733_600_000,
          access_mode: 'normal',
          source_context: {
            chat_session_uid: 'chat-session-1',
            anchors: [{
              rel_uid: 'rel-1',
              record_uid: 'parent-record-1',
              record_owner_user_id: 42,
              seq: 18,
            }],
          },
          items: [{
            record_uid: 'public-parent-record-1',
            source_kind: 'record',
            sender_display_name: '1D3E',
            title: '',
            text_content: 'bot相关接口有点问题，会优化下',
            send_at: 1_787_733_600_000,
            template_kind: 1,
            display_kind: 0,
            official_mark: 0,
            media_items: [],
          }],
          presentation: [{ kind: 'item', item_index: 0 }],
        }
      }),
      authenticatedWorldPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        worldPostBodies.push({ path, body })
        if (path === '/api/v1/public-record/extend-list') return { list: [], total: 0, has_more: false }
        return { record_uid: body.record_uid, check_status: 1 }
      }),
    }
    const source = { invalidateSourceListCache: vi.fn() }
    const profile = {
      refreshProfile: vi.fn(async () => ({
        profile: {
          userId: 42,
          displayName: '狗才',
          nickname: '狗才',
          avatarRef: 'profile-avatar-42',
          arkmeId: 'doge',
          accountType: 1,
          createdAt: 1,
          bindings: { apple: false, wechat: true, google: false },
          contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      })),
    }
    const record = {
      createPersonalRecord: runtime.authenticatedPost,
      createTextForConversation: vi.fn(async (recordUid: string) => ({ recordUid, status: 1, localState: 'synced' })),
    }
    const realtime = {
      nextChatClientRevision: vi.fn(() => 5),
      emitChatClientEvent: vi.fn(),
      scheduleChatSessionProjection: vi.fn(),
      invalidateRecordProjection: vi.fn(async () => undefined),
    }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, record as never,
      {} as never, {} as never, {} as never, realtime as never,
    )

    await expect(chat.extendMessageCopyLink(
      ' U2HQgn1RhPJZaFmx ',
      0,
      ' 延展内容 ',
      '11111111-1111-4111-8111-111111111111',
    )).resolves.toMatchObject({
      sid: 'U2HQgn1RhPJZaFmx',
      recordUid: '11111111-1111-4111-8111-111111111111',
      parentRecordUid: 'public-parent-record-1',
      status: 1,
      localState: 'synced',
      extension: {
        recordUid: '11111111-1111-4111-8111-111111111111',
        senderDisplayName: '狗才',
        senderAvatarUrl: 'profile-avatar-42',
        textContent: '延展内容',
        templateKind: 1,
      },
    })
    expect(chatPostBodies).toEqual([{ path: '/api/v1/chats/messages/copy-link/resolve', body: { sid: 'U2HQgn1RhPJZaFmx' } }])
    expect(record.createTextForConversation).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', '延展内容')
    expect(worldPostBodies).toEqual([
      {
        path: '/api/v1/public-record/extend-list',
        body: { record_uid: 'public-parent-record-1', limit: 50, offset: 0 },
      },
      {
        path: '/api/v1/public-record/extend-list',
        body: { record_uid: 'parent-record-1', limit: 50, offset: 0 },
      },
      {
        path: '/api/v1/public-record/publish',
        body: {
          record_uid: '11111111-1111-4111-8111-111111111111',
          content: '延展内容',
          text_content: '延展内容',
          tags: [],
          original_topic_id: 0,
          created_at: expect.any(Number),
          nick_name: '狗才',
          avatar: 'profile-avatar-42',
          template_kind: 1,
          parent_record_uid: 'public-parent-record-1',
        },
      },
    ])
    expect(JSON.stringify(worldPostBodies)).not.toContain('parent_extend_record_uid')
    expect(realtime.invalidateRecordProjection).toHaveBeenCalledOnce()
  })

  it('moves and deletes favorite stickers while preserving only stable server fields', async () => {
    let items: Record<string, unknown>[] = [
      { file_asset_uid: 'asset-first-1234', file_name: 'first.png', mime_type: 'image/png', file_kind: 1, file_size: 10, signed_url: 'drop-me' },
      { file_asset_uid: 'asset-second-123', file_name: 'second.gif', mime_type: 'image/gif', file_kind: 1, file_size: 20, is_animated: true, signed_url: 'drop-me' },
    ]
    const setBodies: Record<string, unknown>[] = []
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path.endsWith('/get')) return { items, updated_at_millis: 1 }
        setBodies.push(body)
        items = body.items as Record<string, unknown>[]
        return {}
      }),
    }
    const media = { favoriteStickerMediaRef: (raw: Record<string, unknown>) => `favorite:${String(raw.file_asset_uid)}` }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, media as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    const added = await chat.addFavoriteSticker({
      fileAssetUid: 'asset-new-12345', fileName: 'new.gif', mimeType: 'image/gif', fileKind: 1, size: 30,
    })
    expect(added.items.map(item => item.fileAssetUid)).toEqual(['asset-new-12345', 'asset-first-1234', 'asset-second-123'])
    expect(setBodies[0]).toMatchObject({ items: [
      { file_asset_uid: 'asset-new-12345', file_name: 'new.gif', mime_type: 'image/gif', file_kind: 1, file_size: 30, is_animated: true },
      { file_asset_uid: 'asset-first-1234' },
      { file_asset_uid: 'asset-second-123' },
    ] })
    expect(JSON.stringify(setBodies[0])).not.toContain('signed_url')

    const moved = await chat.manageFavoriteSticker('asset-second-123', 'move-to-front')
    expect(moved.items.map(item => item.fileAssetUid)).toEqual(['asset-second-123', 'asset-new-12345', 'asset-first-1234'])
    expect(setBodies[1]).toMatchObject({ items: [
      { file_asset_uid: 'asset-second-123', file_name: 'second.gif', mime_type: 'image/gif', file_kind: 1, file_size: 20, is_animated: true },
      { file_asset_uid: 'asset-new-12345', file_name: 'new.gif', mime_type: 'image/gif', file_kind: 1, file_size: 30, is_animated: true },
      { file_asset_uid: 'asset-first-1234', file_name: 'first.png', mime_type: 'image/png', file_kind: 1, file_size: 10 },
    ] })
    expect(JSON.stringify(setBodies[1])).not.toContain('signed_url')

    const deleted = await chat.manageFavoriteSticker('asset-first-1234', 'delete')
    expect(deleted.items.map(item => item.fileAssetUid)).toEqual(['asset-second-123', 'asset-new-12345'])
  })

  it('serializes concurrent favorite sticker mutations so additions cannot overwrite each other', async () => {
    let items: Record<string, unknown>[] = [
      { file_asset_uid: 'asset-existing-1', file_name: 'existing.png', mime_type: 'image/png', file_kind: 1, file_size: 10 },
    ]
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path.endsWith('/get')) {
          await Promise.resolve()
          return { items, updated_at_millis: 1 }
        }
        await Promise.resolve()
        items = body.items as Record<string, unknown>[]
        return {}
      }),
    }
    const media = { favoriteStickerMediaRef: (raw: Record<string, unknown>) => `favorite:${String(raw.file_asset_uid)}` }
    const chat = new ChatService(
      runtime as never, {} as never, {} as never, media as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await Promise.all([
      chat.addFavoriteSticker({ fileAssetUid: 'asset-added-one', fileName: 'one.png', mimeType: 'image/png', fileKind: 1, size: 11 }),
      chat.addFavoriteSticker({ fileAssetUid: 'asset-added-two', fileName: 'two.png', mimeType: 'image/png', fileKind: 1, size: 12 }),
    ])

    expect(items.map(item => item.file_asset_uid)).toEqual(['asset-added-two', 'asset-added-one', 'asset-existing-1'])
  })

  it('preserves forwarded recording segments and safe media without leaking source identities', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, { recordUid() { return '' } })
    // This projection must not query the private source, even for playable attachments.
    const chat = new ChatService(runtime, {} as SourceService, profile, media, {} as RecordService, {} as BotService, {} as ArkoService, {} as GroupAiPolishService, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {},
    })
    const result = await chat.chatForwardRecordsPreview({ content_payload: {
      render_kind: 'forward_records', title: '会议快记', created_at: 1700000000,
      items: [{
        source_type: 'long_recording_segments', source_chat_session_uid: 'private-source', record_uid: 'private-record',
        owner_name: '小林', send_at: 1700000000000, text: '完整内容',
        long_recording_segments: [{ speaker_number: 0, speaker_label: '同事', text: '讨论内容', start_millis: 1230, end_millis: 4560 }],
        files: [{ type: 2, name: '会议.m4a', mime_type: 'audio/mp4', download_url: 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/a.m4a?Signature=private-signature' }],
      }, {
        source_type: 'chat_record', owner_name: '小乙',
        call_record_snapshot: { transcript_segments: [{ speaker_name: '小乙', text: '通话内容', start_ms: 0, end_ms: 1500, audio_url: 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/b.wav' }] },
      }],
    } }, 42, 1)
    expect(result).toMatchObject({ title: '会议快记', createdAtMillis: 1700000000000, items: [{
      sourceType: 'long_recording_segments', sendAtMillis: 1700000000000,
      segments: [{ speakerNumber: 0, speakerName: '同事', textContent: '讨论内容', startMillis: 1230, endMillis: 4560 }],
      contentBlocks: [{ kind: 'audio', fileName: '会议.m4a', mediaRef: expect.any(String) }],
    }, { segments: [{ speakerName: '小乙', textContent: '通话内容', contentBlocks: [{ kind: 'audio', mediaRef: expect.any(String) }] }] }] })
    expect(JSON.stringify(result)).not.toMatch(/private-source|private-record|private-signature|https:/)
    expect(result?.items[1]?.segments?.[0]).not.toHaveProperty('speakerNumber')
    const callWithoutSpeakerLabel = await chat.chatForwardRecordsPreview({ content_payload: {
      render_kind: 'forward_records', items: [{
        source_type: 'chat_record', owner_name: '通话发送者',
        call_record_snapshot: { transcript_segments: [{ speaker_number: 0, text: '原有通话内容', start_ms: 0, end_ms: 1500 }] },
      }],
    } }, 42, 1)
    expect(callWithoutSpeakerLabel?.items[0]?.segments?.[0]).toEqual({
      speakerName: '通话发送者', textContent: '原有通话内容', startMillis: 0, endMillis: 1500,
    })
    const readSource = vi.fn(async () => ({ source: { sourceRef: 'received-source' }, items: [{ forwardRecords: result }], hasMore: false }))
    const owner = { readSource }
    const hostResult = await dispatchArkmeHostOperation(owner as never, 'source.timeline', { sourceRef: 'received-source' })
    const sdk = createArkmeSdk({ fetchImpl: async (_url, init) => {
      const { operation, params } = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ ok: true, value: await dispatchArkmeHostOperation(owner as never, operation, params) }))
    } })
    expect(await sdk.readSource('received-source')).toEqual(hostResult)
    const tool = createArkmeCoreToolDefinitions(owner as never).find(tool => tool.name === 'arkme_source_read')!
    const toolResult = await tool.execute({ source_ref: 'received-source' }, { signal: new AbortController().signal } as never)
    expect(toolResult).toContain('讨论内容')
    expect(toolResult).toContain('"startMillis": 1230')
    expect(toolResult).not.toMatch(/private-source|private-record|private-signature|https:/)
    const legacy = await chat.chatForwardRecordsPreview({ content_payload: {
      renderKind: 'forward_records', title: '', summaryLines: ['原作者：旧快照'], items: [],
    } }, 42, 0)
    expect(legacy).toEqual({ title: '转发快记', createdAtMillis: 0, summaryLines: ['原作者：旧快照'], items: [] })
    const many = await chat.chatForwardRecordsPreview({ content_payload: {
      render_kind: 'forward_records', items: Array.from({ length: 101 }, (_, i) => ({
        owner_name: '作者', text: `条目${i}`, long_recording_segments: i === 0 ? Array.from({ length: 501 }, () => ({ text: '片段' })) : [],
      })),
    } }, 42, 0)
    expect(many?.items).toHaveLength(100)
    expect(many?.truncated).toBe(true)
    expect(many?.items[0]?.segments).toHaveLength(500)
    expect(many?.items[0]?.truncated).toBe(true)
    expect(many?.items[0]?.segments?.[0]?.contentBlocks).toBeUndefined()
  })

  it('projects shared recording memory cards from flat and split chat payloads', () => {
    const media = {
      recordContentPayload(raw: unknown): Record<string, unknown> {
        const root = raw as Record<string, unknown>
        const record = (root.record ?? {}) as Record<string, unknown>
        const rawRecordPayload = record.payload
        const recordPayload = typeof rawRecordPayload === 'string'
          ? JSON.parse(rawRecordPayload) as Record<string, unknown>
          : (rawRecordPayload ?? {}) as Record<string, unknown>
        const payload = root.content_payload ?? root.contentPayload
          ?? recordPayload.content_payload ?? recordPayload.contentPayload
          ?? record.content_payload ?? record.contentPayload
        return (payload !== null && typeof payload === 'object') ? payload as Record<string, unknown> : {}
      },
    }
    const chat = new ChatService(
      {} as ServiceRuntime, {} as SourceService, {} as ProfileService, media as MediaService,
      {} as RecordService, {} as BotService, {} as ArkoService, {} as GroupAiPolishService,
      { emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {} },
    )

    const flat = chat.chatSharedRecordingPreview({ content_payload: {
      render_kind: 'shared_recording_memory',
      source_digest: 'digest-flat',
      shared_by_user_id: 42,
      shared_at: 1_782_299_000_000,
      display_at: 1_782_300_000_000,
      end_at: 1_782_303_000_000,
      time_range_text: '21:00 - 22:00',
      title: '产品复盘',
      summary: '讨论了共享方案，并明确了后续任务和风险控制。',
      transcript: '录音原文',
      participants: [
        { ref_user_id: 42, display_name: '小杨', role: 1 },
        { ref_user_id: 43, display_name: '老黄', role: 1 },
      ],
    } })
    expect(flat).toMatchObject({
      sourceDigest: 'digest-flat',
      sharedByUserId: 42,
      displayAtMillis: 1_782_300_000_000,
      endAtMillis: 1_782_303_000_000,
      timeRangeText: '21:00 - 22:00',
      title: '产品复盘',
      summary: '讨论了共享方案，并明确了后续任务和风险控制。',
      transcript: '录音原文',
      transcriptAvailable: true,
      participants: [
        { refUserId: 42, displayName: '小杨', role: 1 },
        { refUserId: 43, displayName: '老黄', role: 1 },
      ],
    })

    const split = chat.chatSharedRecordingPreview({
      relation: {
        render_content_payload: JSON.stringify({
          render_kind: 'shared_recording_memory',
          source_digest: 'digest-split',
          shared_by_user_id: 42,
          shared_at: 1_782_299_000_000,
          display_at: 1_782_300_000_000,
          end_at: 1_782_303_000_000,
        }),
      },
      record: {
        payload: JSON.stringify({
          content_payload: {
            shared_recording: {
              source_digest: 'digest-split',
              title: '线下同步',
              summary: '明确了下一步。',
              participants: [{ display_name: '小杨', role: 1 }],
            },
          },
        }),
      },
    })
    expect(split).toMatchObject({
      sourceDigest: 'digest-split',
      sharedByUserId: 42,
      displayAtMillis: 1_782_300_000_000,
      title: '线下同步',
      summary: '明确了下一步。',
      transcriptAvailable: false,
      participants: [{ displayName: '小杨' }],
    })

    const mobileShape = chat.chatSharedRecordingPreview({ content_payload: {
      render_kind: 'shared_recording_memory',
      source_digest: 'digest-mobile',
      display_at: '1782300000000',
      end_at: '1782300300000',
      title: '路线讨论',
      summary_text: '讨论回家路线。',
      participant_ls: [
        { ref_usr_id: '42', display_name: '我', role: 1 },
        { nick_name: '其他说话人', role: 1 },
      ],
      transcript_ls: [
        { speaker_name: '我', text: '光谷4日到the光。' },
        { speaker_name: '其他说话人', text_content: '嗯。' },
      ],
    } })
    expect(mobileShape).toMatchObject({
      sourceDigest: 'digest-mobile',
      displayAtMillis: 1_782_300_000_000,
      title: '路线讨论',
      summary: '讨论回家路线。',
      transcript: '我：光谷4日到the光。\n其他说话人：嗯。',
      transcriptAvailable: true,
      participants: [
        { refUserId: 42, displayName: '我', role: 1 },
        { displayName: '其他说话人', role: 1 },
      ],
    })

    expect(chat.chatSharedRecordingPreview({
      relation: {
        render_content_payload: { render_kind: 'shared_recording_memory', source_digest: 'digest-a', display_at: 1 },
      },
      record: {
        payload: { content_payload: { shared_recording: { source_digest: 'digest-b', title: '不匹配', summary: '不应展示' } } },
      },
    })).toBeUndefined()
  })

  it('opens shared recording details from an opaque chat-card reference', async () => {
    const detailRequests: { path: string; body: Record<string, unknown> }[] = []
    const runtime = {
      config: { maxTextLength: 20_000 },
      stateStore: { uniqueCode: vi.fn(async () => 'test-signing-key') },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        detailRequests.push({ path, body })
        return { item: { content_payload: {
          render_kind: 'shared_recording_memory',
          source_digest: 'digest-detail',
          display_at: 1_782_300_000_000,
          end_at: 1_782_303_000_000,
          time_range_text: '22:48 - 23:01',
          title: '抵达光谷四路与回家路线讨论',
          summary: '详情摘要',
          transcript: '完整录音原文',
          participant_ls: [{ ref_usr_id: 7, display_name: '落日', role: 1 }],
        } } }
      }),
    }
    const media = {
      recordContentPayload(raw: unknown): Record<string, unknown> {
        const root = raw as Record<string, unknown>
        const direct = root.content_payload ?? root.contentPayload
        if (direct !== null && typeof direct === 'object') return direct as Record<string, unknown>
        const record = (root.record ?? {}) as Record<string, unknown>
        const payload = (record.payload ?? {}) as Record<string, unknown>
        const nested = payload.content_payload ?? payload.contentPayload
        return nested !== null && typeof nested === 'object' ? nested as Record<string, unknown> : {}
      },
      recordMediaUnavailable: () => false, richContentBlocks: vi.fn(() => []),
    }
    const profile = { sealProfileImageRef: vi.fn(async () => 'avatar-ref') }
    const chat = new ChatService(
      runtime as never, { chatTimelineItemKey: async () => 'timeline-item-key' } as SourceService, profile as never, media as never,
      {} as RecordService, {} as BotService, {} as ArkoService,
      { timelineAiPolish: vi.fn(() => undefined) } as never,
      { emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {} },
    )
    const items = await chat.chatTimelineItems({ items: [{
      relation: {
        rel_uid: 'rel-1',
        record_uid: 'record-1',
        sender_user_id: 7,
        display_name_snapshot: '落日',
        attach_at: 1_782_300_000_000,
        seq: 23,
      },
      record: {
        status: 1,
        record_owner_user_id: 7,
        payload: { content_payload: {
          render_kind: 'shared_recording_memory',
          source_digest: 'digest-detail',
          display_at: 1_782_300_000_000,
          end_at: 1_782_303_000_000,
          title: '抵达光谷四路与回家路线讨论',
          summary: '预览摘要',
        } },
      },
    }] }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, 'chat-session-1')
    const detailRef = items[0]?.sharedRecording?.detailRef
    expect(detailRef).toMatch(/^arkme-shared-recording-detail-v1\./u)
    await expect(chat.sharedRecordingDetail(detailRef ?? '')).resolves.toMatchObject({
      sourceDigest: 'digest-detail',
      detailRef,
      summary: '详情摘要',
      transcript: '完整录音原文',
      transcriptAvailable: true,
      participants: [{ refUserId: 7, displayName: '落日' }],
    })
    expect(detailRequests).toEqual([{
      path: '/api/v1/chats/records/detail',
      body: {
        chat_session_uid: 'chat-session-1',
        record_uid: 'record-1',
        record_owner_user_id: 7,
        rel_uid: 'rel-1',
        seq: 23,
      },
    }])
  })
  it('projects, groups, and redacts group member join metadata', async () => {
    const events = await projectArkmeConversationMemberJoinEvents([
      {
        user_id: 2, status: 1, display_name_snapshot: '小乙', join_at: 1_700_000_000_000,
        extra: JSON.stringify({ inviter_user_id: 1, inviter_display_name: '群主', join_batch_at: 1_700_000_001_000 }),
      },
      {
        user_id: 3, status: 1, display_name_snapshot: '小丙', join_at: 1_700_000_000_000,
        extra: { inviter_user_id: 1, inviter_display_name: '群主', join_batch_at: 1_700_000_001_000 },
      },
      {
        user_id: 1, status: 1, display_name_snapshot: '群主', join_at: 1_600_000_000_000,
        extra: {},
      },
    ], {
      viewerUserId: 3,
      async memberRefForUserId(userId) { return `sealed-${String(userId)}` },
      async eventIdForStableKey(stableKey) { return `event-${stableKey.length}` },
    })

    expect(events).toEqual([{
      eventId: expect.stringMatching(/^event-/), action: 'invite', occurredAtMillis: 1_700_000_001_000,
      inviter: { memberRef: 'sealed-1', displayName: '群主', isSelf: false },
      invitees: [
        { memberRef: 'sealed-3', displayName: '小丙', isSelf: true },
        { memberRef: 'sealed-2', displayName: '小乙', isSelf: false },
      ],
    }])
    expect(JSON.stringify(events)).not.toContain('user_id')
    expect(JSON.stringify(events)).not.toContain('join_batch_at')
  })

  it('maps direct additions and normalizes second timestamps', async () => {
    const events = await projectArkmeConversationMemberJoinEvents([{
      user_id: 8,
      display_name_snapshot: '新成员',
      join_at: 1_700_000_000,
      extra: {
        join_source_type: 'direct_add',
        inviter: { user_id: 7, display_name: '管理员' },
      },
    }], {
      viewerUserId: 7,
      async memberRefForUserId(userId) { return `member-${String(userId)}` },
      async eventIdForStableKey() { return 'join-event' },
    })

    expect(events).toMatchObject([{
      eventId: 'join-event', action: 'direct_add', occurredAtMillis: 1_700_000_000_000,
      inviter: { displayName: '管理员', isSelf: true },
    }])
  })

  it('omits malformed join metadata without inventing an inviter', async () => {
    const events = await projectArkmeConversationMemberJoinEvents([
      { user_id: 2, display_name_snapshot: '成员', join_at: 1_700_000_000_000, extra: {} },
      { user_id: 3, display_name_snapshot: '成员三', join_at: 1_700_000_000_000, extra: { inviter_user_id: 0 } },
      { user_id: 4, join_at: 1_700_000_000_000, extra: { inviter_display_name: '群主' } },
    ], {
      viewerUserId: 1,
      async memberRefForUserId(userId) { return `member-${String(userId)}` },
      async eventIdForStableKey() { return 'unused' },
    })
    expect(events).toEqual([])
  })

  it('rejects opening a private chat with the current user', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore)
    const profile = new ProfileService(runtime)
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, {
      recordUid() { return '' },
    })
    const record = new RecordService(runtime, media, source)
    const bot = new BotService(runtime, source)
    const arko = new ArkoService(runtime, profile)
    let chat!: ChatService
    const polish = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(...args) { return await chat.sendChatSourceTextRaw(...args) },
    })
    chat = new ChatService(runtime, source, profile, media, record, bot, arko, polish, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {},
    })

    await expect(chat.openPrivateChatFromUser(42)).rejects.toMatchObject({ code: 'private-chat-self-invalid' })
  })

  it.each(['', '群成员', '群内昵称'])(
    'uses the public profile identity instead of the group member name %j when opening a private chat',
    async groupMemberName => {
      const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
      const authenticatedChatPost = vi.fn(async (path: string) => path === '/api/v1/chats/members/by-user-ids'
        ? { chat_session_uid: 'group-1', items: [{ user_id: 7, status: 1, remark: '', display_name_snapshot: groupMemberName }] }
        : {
            session: { chat_session_uid: 'private-1', last_active_at: 1_700_000_000_000, last_seq: 0 },
            unread_snapshot: { unread_count: 0, session_last_seq: 0 },
          })
      const runtime = {
        stateStore: {
          uniqueCode: vi.fn(async () => 'member-signing-key'),
        },
        requireSession: vi.fn(async () => session),
        authenticatedChatPost,
      }
      const source = {
        openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'group-1' })),
        cachedChatSource: vi.fn(() => undefined),
        sealSourceRef: vi.fn(async () => 'private-source-ref'),
        chatDirectorySourceKey: vi.fn(async () => 'chat:private-1'),
        setChatSourceByKey: vi.fn(),
      }
      const profile = {
        publicProfileSummariesByUserIds: vi.fn(async () => new Map([[7, { displayName: '公开昵称' }]])),
      }
      const chat = new ChatService(
        runtime as never, source as never, profile as never, {} as never, {} as never,
        {} as never, {} as never, {} as never, {} as never,
      )

      await expect(chat.openPrivateChatFromMember(
        'group-source-ref', chatMemberRef(42, 'group-1', 7),
      )).resolves.toMatchObject({ source: { displayName: '公开昵称', peerUserId: 7 } })
      expect(authenticatedChatPost).toHaveBeenLastCalledWith(
        '/api/v1/chats/create-private',
        expect.objectContaining({
          peer_user_id: 7,
        }),
        session,
        undefined,
      )
      const createBody = authenticatedChatPost.mock.calls[1]?.[1] as Record<string, unknown>
      expect(createBody).not.toHaveProperty('title')
      expect(createBody).not.toHaveProperty('owner_display_name_snapshot')
      expect(createBody).not.toHaveProperty('peer_display_name_snapshot')
      expect(createBody).not.toHaveProperty('extra')
    },
  )

  it('keeps private-chat creation usable without persisting a placeholder identity', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const authenticatedChatPost = vi.fn(async () => ({
      session: { chat_session_uid: 'private-2', last_active_at: 1_700_000_000_000, last_seq: 0 },
      unread_snapshot: { unread_count: 0, session_last_seq: 0 },
    }))
    const runtime = {
      stateStore: {},
      requireSession: vi.fn(async () => session),
      authenticatedChatPost,
    }
    const source = {
      cachedChatSource: vi.fn(() => undefined),
      sealSourceRef: vi.fn(async () => 'private-source-ref'),
      chatDirectorySourceKey: vi.fn(async () => 'chat:private-2'),
      setChatSourceByKey: vi.fn(),
    }
    const profile = {
      publicProfileSummariesByUserIds: vi.fn(async () => { throw new Error('profile unavailable') }),
    }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.openPrivateChatFromUser(7)).resolves.toMatchObject({
      source: { displayName: '群成员', peerUserId: 7 },
    })
    const createBody = authenticatedChatPost.mock.calls[0]?.[1] as Record<string, unknown>
    expect(createBody).not.toHaveProperty('title')
    expect(createBody).not.toHaveProperty('owner_display_name_snapshot')
    expect(createBody).not.toHaveProperty('peer_display_name_snapshot')
    expect(createBody).not.toHaveProperty('extra')
  })

  it('keeps an authorized large person ID exact through the actual create-private wire adapter',async()=>{
    const {stringifyOwnerJson}=await import('../../src/record-owner-id.js')
    let wire=''
    const runtime={stateStore:{},requireSession:vi.fn(async()=>({userId:42,accessToken:'access',refreshToken:'refresh'})),authenticatedChatPost:vi.fn(async(_path:string,body:Record<string,unknown>)=>{wire=stringifyOwnerJson(body);return {session:{chat_session_uid:'large-person',last_seq:0},unread_snapshot:{unread_count:0}}})}
    const source={cachedChatSource:vi.fn(),sealSourceRef:vi.fn(async()=> 'large-source'),chatDirectorySourceKey:vi.fn(async()=> 'large-key'),setChatSourceByKey:vi.fn()}
    const profile={publicProfileSummariesByUserIds:vi.fn()}
    const chat=new ChatService(runtime as never,source as never,profile as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
    expect(await chat.openPrivateChatFromUser('9007199254740993',{presentationDisplayName:'客户'})).toMatchObject({source:{sourceRef:'large-source',displayName:'客户'}})
    expect(wire).toContain('"peer_user_id":9007199254740993');expect(wire).not.toContain('9007199254740992');expect(profile.publicProfileSummariesByUserIds).not.toHaveBeenCalled()
  })

  it('keeps the existing viewer-bound private-chat projection when create-private reuses a session', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const existingSource = {
      sourceRef: 'existing-private-source-ref',
      sourceKey: 'chat:private-existing',
      peerUserId: 7,
      kind: 'private_chat',
      displayName: '我的备注',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 3,
      latestSequence: 9,
    }
    const authenticatedChatPost = vi.fn(async (path: string) => path === '/api/v1/chats/members/by-user-ids'
      ? { chat_session_uid: 'group-1', items: [{ user_id: 7, status: 1, remark: '我的备注', display_name_snapshot: '群内昵称' }] }
      : {
          session: { chat_session_uid: 'private-existing', last_active_at: 1_700_000_000_500, last_seq: 9 },
          unread_snapshot: { unread_count: 3, session_last_seq: 9 },
        })
    const runtime = {
      stateStore: {
        uniqueCode: vi.fn(async () => 'member-signing-key'),
      },
      requireSession: vi.fn(async () => session),
      authenticatedChatPost,
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'group-1' })),
      cachedChatSource: vi.fn(() => existingSource),
      sealSourceRef: vi.fn(async () => 'new-private-source-ref'),
      chatDirectorySourceKey: vi.fn(async () => 'chat:private-existing'),
      setChatSourceByKey: vi.fn(),
    }
    const profile = {
      publicProfileSummariesByUserIds: vi.fn(async () => new Map([[7, { displayName: '公开昵称' }]])),
    }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    const opened = await chat.openPrivateChatFromMember(
      'group-source-ref', chatMemberRef(42, 'group-1', 7),
    )
    expect(opened.source).toMatchObject({
      sourceRef: existingSource.sourceRef,
      sourceKey: existingSource.sourceKey,
      displayName: '我的备注',
      activeAtMillis: 1_700_000_000_500,
      unreadCount: 3,
      latestSequence: 9,
    })
    expect(source.setChatSourceByKey).toHaveBeenCalledWith('42:private-existing', opened.source)
    const createBody = authenticatedChatPost.mock.calls[1]?.[1] as Record<string, unknown>
    expect(createBody).not.toHaveProperty('title')
    expect(createBody).not.toHaveProperty('owner_display_name_snapshot')
    expect(createBody).not.toHaveProperty('peer_display_name_snapshot')
  })

  it.each([
    { name: 'self member', targetUserId: 42, memberChatSessionUid: 'group-1', members: [{ user_id: 42 }], code: 'private-chat-self-invalid' },
    { name: 'stale member', targetUserId: 7, memberChatSessionUid: 'group-1', members: [], code: 'chat-member-ref-stale' },
    { name: 'member from another chat', targetUserId: 7, memberChatSessionUid: 'group-2', members: [{ user_id: 7 }], code: 'chat-member-ref-invalid' },
  ])('rejects $name before creating a private chat', async ({ targetUserId, memberChatSessionUid, members, code }) => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const authenticatedChatPost = vi.fn(async () => ({ chat_session_uid: 'group-1', items: members }))
    const runtime = {
      stateStore: { uniqueCode: vi.fn(async () => 'member-signing-key') },
      requireSession: vi.fn(async () => session),
      authenticatedChatPost,
    }
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'group-1' })) }
    const profile = { publicProfileSummariesByUserIds: vi.fn() }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.openPrivateChatFromMember(
      'group-source-ref', chatMemberRef(42, memberChatSessionUid, targetUserId),
    )).rejects.toMatchObject({ code })
    expect(authenticatedChatPost.mock.calls.some(call => call[0] === '/api/v1/chats/create-private')).toBe(false)
    expect(profile.publicProfileSummariesByUserIds).not.toHaveBeenCalled()
  })

  it('does not cache or activate an incomplete create-private response', async () => {
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = {
      stateStore: {},
      requireSession: vi.fn(async () => session),
      authenticatedChatPost: vi.fn(async () => ({ session: {}, unread_snapshot: {} })),
    }
    const source = {
      cachedChatSource: vi.fn(),
      sealSourceRef: vi.fn(),
      chatDirectorySourceKey: vi.fn(),
      setChatSourceByKey: vi.fn(),
    }
    const profile = { publicProfileSummariesByUserIds: vi.fn(async () => new Map()) }
    const chat = new ChatService(
      runtime as never, source as never, profile as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    )

    await expect(chat.openPrivateChatFromUser(7)).rejects.toMatchObject({ code: 'private-chat-contract-invalid' })
    expect(source.cachedChatSource).not.toHaveBeenCalled()
    expect(source.sealSourceRef).not.toHaveBeenCalled()
    expect(source.setChatSourceByKey).not.toHaveBeenCalled()
  })

  it('schedules the authoritative chat projection after sending text', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(
      config,
      sessions,
      { async uniqueCode() { return 'device-secret' } } as StateStore,
      async () => new Response(JSON.stringify({
        code: 200,
        data: { record_uid: 'record-1', audit_status: 1, seq: 12 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    const profile = new ProfileService(runtime)
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, {
      recordUid() { return '' },
    })
    const record = new RecordService(runtime, media, source)
    const bot = new BotService(runtime, source)
    const arko = new ArkoService(runtime, profile)
    const scheduleChatSessionProjection = vi.fn()
    let chat!: ChatService
    const polish = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(...args) { return await chat.sendChatSourceTextRaw(...args) },
    })
    chat = new ChatService(runtime, source, profile, media, record, bot, arko, polish, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection,
    })
    const sourceRef = await source.sealSourceRef(42, 'private_chat', 'chat-1', '同事')

    await expect(chat.sendSourceText(sourceRef, '测试', {
      recordUid: 'record-1', relationUid: 'relation-1',
    })).resolves.toMatchObject({ sequence: 12, localState: 'synced' })
    expect(scheduleChatSessionProjection).toHaveBeenCalledOnce()
    expect(scheduleChatSessionProjection).toHaveBeenCalledWith('chat-1', 12)
  })

  it('schedules the authoritative chat projection after sending rich content', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(
      config,
      sessions,
      { async uniqueCode() { return 'device-secret' } } as StateStore,
      async () => new Response(JSON.stringify({
        code: 200,
        data: { record_uid: 'record-2', audit_status: 1, seq: 18 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    const profile = new ProfileService(runtime)
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, {
      recordUid() { return '' },
    })
    const record = new RecordService(runtime, media, source)
    const bot = new BotService(runtime, source)
    const arko = new ArkoService(runtime, profile)
    const scheduleChatSessionProjection = vi.fn()
    let chat!: ChatService
    const polish = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(...args) { return await chat.sendChatSourceTextRaw(...args) },
    })
    chat = new ChatService(runtime, source, profile, media, record, bot, arko, polish, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection,
    })
    const sourceRef = await source.sealSourceRef(42, 'private_chat', 'chat-2', '同事')

    await expect(chat.sendSourceRich(sourceRef, {
      textContent: '带附件的消息',
      assets: [{ fileAssetUid: 'asset-12345678', fileName: 'report.pdf', fileKind: 4, size: 128 }],
    }, { recordUid: 'record-2', relationUid: 'relation-2' }))
      .resolves.toMatchObject({ sequence: 18, localState: 'synced' })
    expect(scheduleChatSessionProjection).toHaveBeenCalledOnce()
    expect(scheduleChatSessionProjection).toHaveBeenCalledWith('chat-2', 18)
  })

  it('keeps the group nickname when contact remark enrichment fails', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(
      config,
      sessions,
      { async uniqueCode() { return 'device-secret' } } as StateStore,
      async input => {
        const path = new URL(String(input)).pathname
        if (path === '/api/v1/chats/read-receipts/detail') {
          return new Response(JSON.stringify({ code: 200, data: {
            chat_session_uid: 'group-1', record_uid: 'record-1', seq: 9,
            items: [{
              user_id: 7, member_name: '群昵称', display_name: '用户昵称',
              read_status: 'unread', read_at: 0,
            }],
          } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (path === '/api/v1/auth/get-public-users-by-ids') {
          return new Response(JSON.stringify({ code: 200, data: {
            items: [{ user_id: 7, nick_name: '用户昵称' }],
          } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        throw new Error(`unexpected path: ${path}`)
      },
    )
    const profile = new ProfileService(runtime)
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const remarkLookup = vi.spyOn(source, 'privateRemarksByUserIds')
      .mockRejectedValue(new Error('contacts unavailable'))
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, {
      recordUid() { return '' },
    })
    const record = new RecordService(runtime, media, source)
    const bot = new BotService(runtime, source)
    const arko = new ArkoService(runtime, profile)
    let chat!: ChatService
    const polish = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(...args) { return await chat.sendChatSourceTextRaw(...args) },
    })
    chat = new ChatService(runtime, source, profile, media, record, bot, arko, polish, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {},
    })
    const sourceRef = await source.sealSourceRef(42, 'group_chat', 'group-1', '项目群')

    await expect(chat.messageReadReceiptDetail(sourceRef, 'record-1', 9)).resolves.toMatchObject({
      items: [{ displayName: '群昵称', readStatus: 'unread' }],
    })
    expect(remarkLookup).toHaveBeenCalledWith([7], {})
  })

  it('forwards phone_avatar fallback and seals versioned profile avatars in basicOnly read receipt detail', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(
      config,
      sessions,
      { async uniqueCode() { return 'device-secret' } } as StateStore,
      async input => {
        const path = new URL(String(input)).pathname
        if (path === '/api/v1/chats/read-receipts/detail') {
          return new Response(JSON.stringify({ code: 200, data: {
            chat_session_uid: 'group-1', record_uid: 'record-2', seq: 10,
            items: [
              { user_id: 7, display_name: '有图成员', read_status: 'read', read_at: 1000 },
              { user_id: 8, display_name: '手机兜底成员', read_status: 'unread', read_at: 0 },
            ],
          } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (path === '/api/v1/auth/get-public-users-by-ids') {
          return new Response(JSON.stringify({ code: 200, data: {
            items: [
              { user_id: 7, nick_name: '有图成员', head_img: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/u7.png?x-oss-signature=sig' },
              { user_id: 8, nick_name: '手机兜底成员', head_img: 'phone_avatar://v1/4/99' },
            ],
          } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        throw new Error(`unexpected path: ${path}`)
      },
    )
    const profile = new ProfileService(runtime)
    const sealSpy = vi.spyOn(profile, 'sealProfileImageRef')
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const media = new MediaService(runtime, profile, { async openWorldImageRef() { throw new Error('unused') } }, {
      recordUid() { return '' },
    })
    const record = new RecordService(runtime, media, source)
    const bot = new BotService(runtime, source)
    const arko = new ArkoService(runtime, profile)
    let chat!: ChatService
    const polish = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(...args) { return await chat.sendChatSourceTextRaw(...args) },
    })
    chat = new ChatService(runtime, source, profile, media, record, bot, arko, polish, {
      emitChatClientEvent() {}, nextChatClientRevision() { return 1 }, scheduleChatSessionProjection() {},
    })
    const sourceRef = await source.sealSourceRef(42, 'group_chat', 'group-1', '团队群')
    const detail = await chat.messageReadReceiptDetail(sourceRef, 'record-2', 10, { basicOnly: true })
    expect(detail.items[0]?.avatarRef).toMatch(/^arkme-profile-image-v1\./)
    expect(sealSpy).toHaveBeenCalledWith(42, 7, 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/u7.png?x-oss-signature=sig')
    expect(detail.items[1]?.avatarRef).toBeUndefined()
    expect(detail.items[1]?.avatarFallback).toEqual({ kind: 'phone_default', label: '99', colorIndex: 4 })
  })
})

it('preserves long article identity and remaps all forwarded image nodes to snapshot-local aliases', async () => {
  const runtime = {config} as ServiceRuntime
  const media = new MediaService(runtime, {} as never, {} as never, {} as never)
  const chat = new ChatService(runtime, {} as never, {} as never, media, {} as never, {} as never, {} as never, {} as never, {} as never)
  const files = Array.from({length:100}, (_, i) => ({file_asset_uid:`secret-${i}`,type:1,name:`${i}.png`,mime_type:'image/png',preview_url:`https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/${i}.png`}))
  const result = await chat.chatForwardRecordsPreview({content_payload:{render_kind:'forward_records',items:[{display_kind:1,text_format:'markdown',title:'article',text:files.map(f => `![x](arkme-asset:${f.file_asset_uid})`).join('\n'),files}]}},42,1)
  const item = result!.items[0]!
  expect(item.displayKind).toBe(1)
  expect(item.contentBlocks).toHaveLength(100)
  expect(item.textContent).toContain('![x](arkme-asset:media-99)')
  expect(item.contentBlocks![99]!.fileAssetUid).toBe('media-99')
  expect(item.truncated).toBeUndefined()
  expect(JSON.stringify(item)).not.toContain('secret-')
})

it('confirms long article with the sender-only exact receipt after group read access is lost', async () => {
  let accepted = false
  const runtime = {
    requireSession: async () => ({userId:42}),
    stateStore: {uniqueCode:async()=> 'receipt-test-key'},
    authenticatedChatPost: vi.fn(async (path:string, body:unknown) => {
      expect(path).toBe('/api/v1/chats/records/receipt/get')
      expect(body).toEqual({chat_session_uid:'chat',record_uid:'article',rel_uid:'expected-relation'})
      return {accepted,seq:9,audit_status:1}
    }),
  }
  const chat = new ChatService(runtime as never,{openSourceRef:async()=>({kind:'group_chat',ownerRef:'chat'})} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
  const input={title:'article',textContent:'text',recordUid:'article',relationUid:'expected-relation'}
  await expect(chat.confirmLongArticlePublication('source',input,42)).rejects.toMatchObject({code:'long-article-outcome-unknown'})
  accepted=true
  await expect(chat.confirmLongArticlePublication('source',input,42)).resolves.toMatchObject({itemUid:'article',sequence:9,localState:'synced'})
})

it('projects the accepted Team snapshot on a native send receipt without trusting the selection label', async () => {
  const { GroupRepresentationCodec } = await import('../../src/services/group-representation.js')
  const raw = { team_id: '7', membership_kind: 'member', membership_revision: 3, group_join_at: 9, name: '服务端团队', jotmo_id: 'team' }
  const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
  const runtime = { config, stateStore: { uniqueCode: async () => 'accepted-team-key' },
    authenticatedChatPost: vi.fn(async () => ({ record_uid: 'record', rel_uid: 'rel', audit_status: 1, seq: 7, representation: raw })) }
  const codec = new GroupRepresentationCodec(runtime as never)
  const { name: _name, jotmoId: _id, ...selection } = (await codec.snapshot({ ...raw, name: '点击时的旧团队名' }, 42))!
  const chat = new ChatService(runtime as never, {openSourceRef:async()=>({kind:'group_chat',ownerRef:'group'})} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    { scheduleChatSessionProjection: vi.fn() } as never)
  const result = await chat.sendChatSourceTextRaw('source', 'group', '正文', 'record', 'rel', session,
    undefined, undefined, undefined, { representation: selection, sendAtMillis: 123 })
  expect(result.representation).toMatchObject({ name: '服务端团队', jotmoId: 'team', membershipRevision: 3 })
  expect(await codec.selection(result.representation && { teamRef: result.representation.teamRef, membershipKind: result.representation.membershipKind,
    membershipRevision: result.representation.membershipRevision, groupJoinAt: result.representation.groupJoinAt }, 42)).toMatchObject({ team_id: '7' })
  expect(JSON.stringify(result)).not.toContain('team_id')
})

it('checks the frozen team identity when confirming a long article receipt', async () => {
 const {GroupRepresentationCodec}=await import('../../src/services/group-representation.js')
 const raw={team_id:'9223372036854775807',membership_kind:'member',membership_revision:3,group_join_at:9,name:'团队',jotmo_id:'team'}
 let acceptedRepresentation={...raw}
 const runtime={config,requireSession:async()=>({userId:42}),stateStore:{uniqueCode:async()=> 'team-article-receipt'},authenticatedChatPost:async()=>({accepted:true,seq:9,representation:acceptedRepresentation})}
 const codec=new GroupRepresentationCodec(runtime as never),snapshot=(await codec.snapshot(raw,42))!
 const {name:_name,jotmoId:_jotmo,...representation}=snapshot
 const chat=new ChatService(runtime as never,{openSourceRef:async()=>({kind:'group_chat',ownerRef:'chat'})} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
 const input={title:'article',textContent:'text',recordUid:'article',relationUid:'relation',representation}
 await expect(chat.confirmLongArticlePublication('source',input,42)).resolves.toMatchObject({itemUid:'article',sequence:9,representation:{name:'团队',jotmoId:'team'}})
 acceptedRepresentation={...raw,membership_revision:4}
 await expect(chat.confirmLongArticlePublication('source',input,42)).rejects.toMatchObject({code:'team-identity-receipt-conflict'})
})


describe('received Markdown long article detail', () => {
  function fixture(kind = 'private_chat',proxy=false) {
    const raw = { relation: { rel_uid: 'rel-snapshot-1',chat_session_uid:'chat-1',record_uid:'record-snapshot-1',record_owner_user_id:99,sender_user_id:99,seq:9 }, record: { status:1,payload: {
      record_uid: 'record-snapshot-1', owner_user_id: 99, creator_user_id: 99,
      template_kind: 2, display_kind: 1, title: '对方长文',
      text_content: '# 标题\n![图片](arkme-asset:image-1)',
      content_payload: { text_format: 'markdown', media_refs: [{ file_asset_uid: 'image-1' }] },
      version: 3, record_duration_millis: 100, edit_duration_millis: 20,
    } } }
    const runtime = {
      config,
      stateStore: { uniqueCode: async () => 'snapshot-test-signing-key' },
      requireSession: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }),
      authenticatedChatPost: vi.fn(async () => ({ item: raw })),
      authenticatedPost: vi.fn(),
    }
    const media = { richContentBlocks: vi.fn(() => [{ kind: 'image', fileAssetUid: 'image-1', mediaRef: 'controlled' }]), recordMediaUnavailable: () => false }
    const frame={accessRef:'private-frame',teamId:'42',membershipKind:'member' as const,membershipRevision:7,groupMembershipUid:'admission',groupMembershipRevision:1,visibleFromSeq:9}
    const source = { openSourceRef: async () => ({ kind, ownerRef: 'chat-1',...(proxy?{groupDelegation:frame}:{}) }),sourceScopeKey:async()=> 'team-source-scope' }
    const record = new RecordService(runtime as never, media as never, source as never)
    const chat = new ChatService(runtime as never, source as never, {} as never, media as never, record, {} as never, {} as never, {} as never, {} as never)
    const actionRef = snapshotActionRef({ senderUserId: 99, recordOwnerUserId: 99, displayKind: 1,...(proxy?{audienceKey:'team-source-scope'}:{}) })
    return { chat, runtime, raw, actionRef, media }
  }
  it('keeps delegated Markdown images on exact approved source media and carries its frame',async()=>{
    const x=fixture('group_chat',true)
    await x.chat.longArticleDetail('source','record-snapshot-1',undefined,x.actionRef)
    expect(x.media.richContentBlocks).toHaveBeenCalledWith(x.raw,42,[],expect.objectContaining({accessRef:'private-frame',chatSessionUid:'chat-1',relationUid:'rel-snapshot-1',recordOwnerUserId:99,recordUid:'record-snapshot-1',version:3,audienceKey:'team-source-scope'}))
    expect(x.runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/records/detail',expect.anything(),expect.anything(),undefined,expect.objectContaining({chatAccessRef:'private-frame'}))
    expect(x.runtime.authenticatedPost).not.toHaveBeenCalled()
  })
  it('reads an authors own delegated article through the mounted source even without a preexisting action ref',async()=>{
    const x=fixture('group_chat',true)
    x.raw.record.payload.owner_user_id=42;x.raw.record.payload.creator_user_id=42;x.raw.relation.record_owner_user_id=42;x.raw.relation.sender_user_id=42
    const detail=await x.chat.longArticleDetail('source','record-snapshot-1')
    expect(detail.actionItem?.messageActionRef).toBeTruthy()
    expect(x.runtime.authenticatedPost).not.toHaveBeenCalled()
    expect(x.runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/records/detail',expect.objectContaining({record_owner_user_id:42}),expect.anything(),undefined,expect.objectContaining({chatAccessRef:'private-frame'}))
  })
  it('never reads private capture context or owner media for a delegated authors own snapshot',async()=>{
    const x=fixture('group_chat',true)
    x.raw.record.payload.owner_user_id=42;x.raw.record.payload.creator_user_id=42;x.raw.relation.record_owner_user_id=42;x.raw.relation.sender_user_id=42
    const action=snapshotActionRef({audienceKey:'team-source-scope',displayKind:1})
    await x.chat.messageSnapshotDetail('source',action,{includeAttachments:true})
    await x.chat.messageSnapshotDetail('source',action)
    expect(x.runtime.authenticatedPost).not.toHaveBeenCalled()
    expect(x.media.richContentBlocks).toHaveBeenCalledWith(x.raw,42,[],expect.objectContaining({accessRef:'private-frame',recordOwnerUserId:42,version:3}))
  })
  it.each(['private_chat', 'group_chat'])('reads other authors through the authorized %s relation', async kind => {
    const x = fixture(kind)
    await expect(x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)).resolves.toMatchObject({
      title: '对方长文', textFormat: 'markdown', editable: false, version: 3, thinkingDurationMillis: 120,
      contentBlocks: [{ fileAssetUid: 'image-1', mediaRef: 'controlled' }],
    })
    expect(x.runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/records/detail', {
      chat_session_uid: 'chat-1', record_uid: 'record-snapshot-1', record_owner_user_id: 99, rel_uid: 'rel-snapshot-1', seq: 9,
    }, expect.anything(), undefined, { lane: 'interactive-read', bypassCache: true })
    expect(x.runtime.authenticatedPost).not.toHaveBeenCalled()
    expect(x.media.richContentBlocks).toHaveBeenCalledWith(x.raw, 42)
  })
  it('keeps only this relation attribution in the received article action item', async () => {
    const x = fixture('group_chat')
    const accepted = { team_id: '7', membership_kind: 'member', membership_revision: 3, group_join_at: 9, name: '发送团队', jotmo_id: 'team_7' }
    Object.assign(x.raw.relation, { representation: accepted })
    Object.assign(x.raw.record.payload, { origin_representation: { ...accepted, name: '内容来源团队', team_id: '8', jotmo_id: 'team_8' } })
    const value = await x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)
    expect(value.actionItem?.representation).toMatchObject({ name: '发送团队', jotmoId: 'team_7', membershipRevision: 3 })
    delete (x.raw.relation as Record<string, unknown>).representation
    const personal = await x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)
    expect(personal.actionItem?.representation).toBeUndefined()
  })
  it('rejects a different record before requesting the backend', async () => {
    const x = fixture()
    await expect(x.chat.longArticleDetail('source', 'other', undefined, x.actionRef)).rejects.toMatchObject({ code: 'long-article-target-invalid' })
    expect(x.runtime.authenticatedChatPost).not.toHaveBeenCalled()
  })
  it('rejects a response belonging to a different record', async () => {
    const x = fixture(); x.raw.record.payload.record_uid = 'other'
    await expect(x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)).rejects.toMatchObject({ code: 'long-article-detail-unavailable' })
  })
  it.each([2, 4])('does not label owner status %s as a temporary failure', async status => {
    const x = fixture(); Object.assign(x.raw.record, {status, payload: undefined});
    await expect(x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)).rejects.toMatchObject({code:'long-article-access-revoked',retryable:false});
  })
  it('preserves server denial and never falls back to an owner read', async () => {
    const x = fixture(); x.runtime.authenticatedChatPost.mockRejectedValueOnce(new Error('not authorized'))
    await expect(x.chat.longArticleDetail('source', 'record-snapshot-1', undefined, x.actionRef)).rejects.toThrow('not authorized')
    expect(x.runtime.authenticatedPost).not.toHaveBeenCalled()
  })
})


it('returns the hydrated original attachment snapshot only when requested for Ask DSH', async () => {
  const raw = { record_uid: 'record-snapshot-1', title: '完整标题', text_content: '完整正文', media_refs: [{ file_asset_uid: 'file-1' }] }
  const runtime = {
    stateStore: { uniqueCode: async () => 'snapshot-test-signing-key' },
    requireSession: async () => ({ userId: 42 }),
    authenticatedChatPost: async () => ({ item: { record: raw } }),
    authenticatedPost: vi.fn(async (path: string) => {
      if (path.endsWith('/context/get')) throw new Error('Ask DSH must not query location')
      return { record_core: raw }
    }),
  }
  const block = { kind: 'file', originalRef: 'original', fileName: '报告.pdf' }
  const media = {
    hydrateRecordSnapshotMediaPage: async () => [[{ file_asset_uid: 'file-1' }]],
    richContentBlocks: () => [block], recordMediaUnavailable: () => false,
  }
  const chat = new ChatService(runtime as never, { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat-1' }) } as never,
    { publicProfileSummariesByUserIds: async () => new Map([[42, { displayName: '本人昵称' }]]) } as never, media as never, {} as never, {} as never, {} as never, {} as never, {} as never)
  const result = await chat.messageSnapshotDetail('source', snapshotActionRef(), { includeAttachments: true })
  expect(runtime.authenticatedPost).toHaveBeenCalledTimes(1)
  expect(runtime.authenticatedPost.mock.calls[0]![0]).toBe('/api/v1/records/detail')
  expect(result).toMatchObject({ title: '完整标题', textContent: '完整正文', contentBlocks: [block], mediaUnavailable: false })
})


it.each(['private_chat', 'group_chat'])('exports received notes through authorized %s detail only', async kind => {
  const raw = { relation: { rel_uid: 'rel-snapshot-1' }, record: { payload: {
    record_uid: 'record-snapshot-1', owner_user_id: 99, text_content: '# 完整正文',
    title: '他人快记', content_payload: { text_format: 'markdown' },
  } } }
  const runtime = {
    stateStore: { uniqueCode: async () => 'snapshot-test-signing-key' }, requireSession: async () => ({ userId: 42 }),
    authenticatedChatPost: vi.fn(async () => ({ item: raw })), authenticatedPost: vi.fn(),
  }
  const media = { hydrateRecordSnapshotMediaPage: vi.fn(async () => [[]]), richContentBlocks: () => [], recordMediaUnavailable: () => false }
  const remarks = vi.fn(async () => { throw new Error('must reuse local names') })
  const profiles = vi.fn(async () => { throw new Error('must reuse local names') })
  const chat = new ChatService(runtime as never, { openSourceRef: async () => ({ kind, ownerRef: 'chat-1' }), privateRemarksByUserIds: remarks } as never,
    { publicProfileSummariesByUserIds: profiles } as never, media as never, {} as never, {} as never, {} as never, {} as never, {} as never)
  const ref = snapshotActionRef({ senderUserId: 99, recordOwnerUserId: 99 })
  await expect(chat.messageSnapshotDetail('source', ref, { includeAttachments: true })).resolves.toMatchObject({
    itemUid: 'record-snapshot-1', title: '他人快记', textContent: '# 完整正文', textFormat: 'markdown', contentBlocks: [],
  })
  expect(runtime.authenticatedPost).not.toHaveBeenCalled()
  expect(media.hydrateRecordSnapshotMediaPage).toHaveBeenCalledWith([raw], expect.anything(), {
    chatSessionUid: 'chat-1', recordUid: 'record-snapshot-1', recordOwnerUserId: 99, relationUid: 'rel-snapshot-1',
  }, undefined)
  expect(remarks).not.toHaveBeenCalled()
  expect(profiles).not.toHaveBeenCalled()
  raw.record.payload.owner_user_id = 7
  await expect(chat.messageSnapshotDetail('source', ref, { includeAttachments: true })).rejects.toMatchObject({ code: 'message-snapshot-detail-unavailable' })
})

describe('chat member world target', () => {
  function fixture(kind='group_chat', userId=42, members:unknown[]=[{user_id:7,status:1}]) {
    const session={userId,accessToken:'fixture',refreshToken:'fixture'}
    const read=vi.fn(async()=>({chat_session_uid:'chat',items:members}))
    const runtime={stateStore:{uniqueCode:async()=> 'member-signing-key'},requireSession:async()=>session,authenticatedChatPost:read}
    const source={openSourceRef:vi.fn(async()=>({kind,ownerRef:'chat'}))}
    const chat=new ChatService(runtime as never,source as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
    return {chat,read,session}
  }
  it.each(['group_chat','private_chat'])('resolves %s member by viewer/session-bound reference only after a fresh membership check', async kind=>{
    const {chat,read,session}=fixture(kind), signal=new AbortController().signal
    await expect(chat.memberWorldTarget('source',chatMemberRef(42,'chat',7),signal)).resolves.toEqual({userId:7})
    expect(read).toHaveBeenCalledWith('/api/v1/chats/members/by-user-ids',{chat_session_uid:'chat',user_ids:[7],active_only:true,include_stats:false},session,signal,{lane:'interactive-read',bypassCache:true})
    expect(read).toHaveBeenCalledOnce()
  })
  it('rejects cross-account, cross-conversation, tampered, removed and unsupported members', async()=>{
    const {chat,read}=fixture()
    for (const ref of [chatMemberRef(43,'chat',7),chatMemberRef(42,'other',7),chatMemberRef(42,'chat',7)+'tampered']) {
      await expect(chat.memberWorldTarget('source',ref)).rejects.toMatchObject({code:'chat-member-ref-invalid'})
    }
    expect(read).not.toHaveBeenCalled()
    await expect(fixture('private_chat',42,[]).chat.memberWorldTarget('source',chatMemberRef(42,'chat',7))).rejects.toMatchObject({code:'chat-member-ref-stale'})
    await expect(fixture('send_to_self').chat.memberWorldTarget('source',chatMemberRef(42,'chat',7))).rejects.toMatchObject({code:'chat-members-source-invalid'})
  })
  it('does not resolve after cancellation',async()=>{
    const {chat,read}=fixture()
    await expect(chat.memberWorldTarget('source',chatMemberRef(42,'chat',7),AbortSignal.abort())).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
  })
})

it('returns the fast member-record body without waiting for entire-member profiles or avatar presentation',async()=>{
 const session={userId:42,accessToken:'fixture',refreshToken:'fixture'}
 const profile={publicProfileSummariesByUserIds:vi.fn(()=>new Promise(()=>{})),publicProfilesByUserIds:vi.fn(()=>new Promise(()=>{}))}
 const read=vi.fn(async(path:string)=>path==='/api/v1/chats/members/list'?{items:[{user_id:7,status:1,display_name_snapshot:'成员'},...Array.from({length:50},(_,n)=>({user_id:n+100,status:1}))]}:{items:[],has_more:false})
 const runtime={config,stateStore:{uniqueCode:async()=> 'member-signing-key'},requireSession:async()=>session,authenticatedChatPost:read}
 const source={openSourceRef:async()=>({kind:'group_chat',ownerRef:'chat'}),sourceItem:async()=>({sourceRef:'ref'})}
 const chat=new ChatService(runtime as never,source as never,profile as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
 const signal=new AbortController().signal
 const page=await chat.sourceMemberRecords('ref',chatMemberRef(42,'chat',7),'owner',{limit:12,basicPresentation:true,signal})
 expect(page.items).toEqual([]);expect(page.member.memberRef).toBe(chatMemberRef(42,'chat',7))
 expect(profile.publicProfileSummariesByUserIds).not.toHaveBeenCalled();expect(profile.publicProfilesByUserIds).not.toHaveBeenCalled()
 expect(read.mock.calls[1]).toEqual(['/api/v1/chats/members/records/page',expect.objectContaining({member_user_id:7,limit:12}),session,signal,expect.any(Object)])
})

it.each([99, '9223372036854775806'])('keeps the original record owner %s for locating another person’s record',async owner=>{
 const runtime={config,stateStore:{uniqueCode:async()=> 'sign'},requireSession:async()=>({userId:42})}
 const source={chatTimelineItemKey:async()=> 'timeline-key'}
 const profile={publicProfilesByUserIds:vi.fn(()=>new Promise(()=>{}))}
 const media={recordContentPayload:()=>({}),richContentBlocks:()=>[],recordMediaUnavailable:()=>false}
 const polish={timelineAiPolish:()=>undefined}
 const chat=new ChatService(runtime as never,source as never,profile as never,media as never,{} as never,{} as never,{} as never,polish as never,{} as never)
 const items=await chat.projectChatTimelineItems([{relation:{rel_uid:'relation',record_uid:'record',record_owner_user_id:owner,sender_user_id:7,seq:10},record:{status:1,payload:{text_content:'原文'}}}],{kind:'private_chat',ownerRef:'chat'} as never,{userId:42} as never,undefined,{basicPresentation:true})
 expect(items[0]).toMatchObject({itemUid:'record',recordOwnerUserId:owner,textContent:'原文'})
 expect(profile.publicProfilesByUserIds).not.toHaveBeenCalled()
})

it.each(['send_to_self','default_category','topic'] as const)('forwards articles to %s with negotiated owner snapshots',async kind=>{
 const session={userId:42,refreshToken:'refresh'}
 const authenticatedPost=vi.fn(async()=>({protocol_version:1,nested_display_kind:true,article_snapshot:true}))
 const createPersonalRecord=vi.fn(async()=>({accepted:true,record_uid:'article-copy',status:1}))
 const runtime={config,requireSession:async()=>session,stateStore:{uniqueCode:async()=> 'snapshot-test-signing-key'},authenticatedPost}
 const source={openSourceRef:async(ref:string)=>({version:1,userId:42,kind:ref==='source'?'private_chat':kind,ownerRef:ref==='source'?'chat-1':'target'})}
 const service=new ChatService(runtime as never,source as never,{} as never,{} as never,{createPersonalRecord} as never,{} as never,{} as never,{} as never,{invalidateRecordProjection:async()=>{}} as never)
 const action=snapshotActionRef({displayKind:1,templateKind:2,textContent:'old truncated preview',imageCount:1})
 const result=await service.forwardSourceMessages('source',[action],{targetSourceRef:'target',recordUid:'article-copy',sendAtMillis:123})
 expect(result.itemUid).toBe('article-copy')
 expect(createPersonalRecord).toHaveBeenCalledWith(kind==='topic'?'/api/v1/topics/records/article-forward/create':'/api/v1/records/article-forward/create',expect.objectContaining({record_uid:'article-copy',send_at:123,sources:[{record_uid:'record-snapshot-1',chat_session_uid:'chat-1',relation_uid:'rel-snapshot-1'}]}),session,undefined)
 expect(JSON.stringify(createPersonalRecord.mock.calls)).not.toContain('old truncated preview')
 authenticatedPost.mockResolvedValueOnce({protocol_version:0} as never)
 await expect(service.forwardSourceMessages('source',[action],{targetSourceRef:'target',recordUid:'another'})).rejects.toMatchObject({code:'article-forward-unavailable'})
 expect(createPersonalRecord).toHaveBeenCalledTimes(1)
})


it('preserves global person order when two sessions reuse the same relation uid', async () => {
 const session={userId:42,accessToken:'fixture',refreshToken:'fixture'};
 const rows=[['a','same',300,1],['b','other',200,2],['b','same',100,1]].map(([sid,uid,at,seq])=>({source:{chat_session_uid:sid,kind:2,title:sid},relation:{chat_session_uid:sid,rel_uid:uid,record_uid:'same-record',sender_user_id:7,seq},event_at:at}));
 const runtime={config,stateStore:{uniqueCode:async()=>'member-signing-key'},requireSession:async()=>session,authenticatedChatPost:vi.fn().mockResolvedValue({protocol_version:1,applied_scope:'shared',items:rows,has_more:false})};
 const chat=new ChatService(runtime as never,{openSourceRef:async()=>({kind:'group_chat',ownerRef:'a'}),sourceItem:async(source:unknown)=>source} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never);
 Object.assign(chat,{projectChatTimelineItems:async(group:typeof rows)=>group.map(row=>({itemUid:row.relation.record_uid,sequence:row.relation.seq}))});
 const result=await chat.personRecordsPage('source',chatMemberRef(42,'a',7));
 expect(result.items.map(item=>item.sendAtMillis)).toEqual([300,200,100]);
 expect(new Set(result.items.map(item=>item.eventRef)).size).toBe(3);
});

it.each([true,false])('ordinary details keep version-1 environment after editing, original=%s',async found=>{
 const authenticatedPost=vi.fn(async(path:string)=>{
  if(path.endsWith('/revisions/query'))return {record_uid:'record-snapshot-1',items:found?[{record_uid:'record-snapshot-1',version:1,revision_uid:'creation',edit_capture_context:{schema_version:1,captured_at:1000,client_name:'original device',network_name:'original network',electric:0,charge:0},content_payload:{},template_extra:{}}]:[],has_more:false};
  if(path.endsWith('/context/get'))return {};
  return {record_core:{record_uid:'record-snapshot-1',version:2,has_manual_edit:true,text_content:'latest text',capture_context:{schema_version:1,captured_at:3000,client_name:'later edit device',electric:100}}};
 });
 const runtime={stateStore:{uniqueCode:async()=> 'snapshot-test-signing-key'},requireSession:async()=>({userId:42,accessToken:'access',refreshToken:'refresh'}),authenticatedPost,authenticatedChatPost:async()=>({item:{relation:{record_uid:'record-snapshot-1'},record:{record_uid:'record-snapshot-1'}}})};
 const source={openSourceRef:async()=>({kind:'group_chat',ownerRef:'chat-1'})};
 const chat=new ChatService(runtime as never,source as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never);
 const detail=await chat.messageSnapshotDetail('opaque-source',snapshotActionRef());
 expect(detail.textContent).toBe('latest text');
 expect(detail.captureContext?.clientName).toBe(found?'original device':undefined);
 expect(JSON.stringify(detail)).not.toContain('later edit device');
 if(found)expect(detail.captureContext?.electric).toBe(0);
 expect(authenticatedPost.mock.calls.some(([path])=>path.endsWith('/context/get'))).toBe(found);
});


it('preserves adjacent int64 member refs through paging, presentation and live target resolution',async()=>{
 const ids=['9007199254740992','9007199254740993'],session={userId:42,accessToken:'fixture',refreshToken:'fixture'}
 const rows=ids.map((user_id,i)=>({user_id,role:3,status:1,display_name_snapshot:`客户${i}`}))
 const read=vi.fn(async(path:string,body:Record<string,unknown>)=>path.endsWith('/members/page')?{chat_session_uid:'chat',items:body.after_user_id?rows.slice(1):rows.slice(0,1),has_more:!body.after_user_id,next_user_id:body.after_user_id?ids[1]:ids[0],self_role:3}:{chat_session_uid:'chat',items:path.endsWith('/by-user-ids')?rows.filter(v=>(body.user_ids as string[]).includes(v.user_id)):rows})
 const runtime={config:{chatMemberJoinEventsEnabled:false},stateStore:{uniqueCode:async()=> 'member-signing-key'},requireSession:async()=>session,authenticatedChatPost:read}
 const source={openSourceRef:async()=>({kind:'group_chat',ownerRef:'chat'}),sourceItem:async()=>({sourceRef:'source',kind:'group_chat'})}
 const profile={publicProfileSummariesByUserIds:vi.fn(async()=>new Map())}
 const chat=new ChatService(runtime as never,source as never,profile as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never)
 const first=await chat.pageSourceMembers('source',{limit:1}),second=await chat.pageSourceMembers('source',{limit:1,cursor:first.nextCursor!})
 expect(read.mock.calls[1]![1].after_user_id).toBe(ids[0])
 const ref=second.items[0]!.memberRef
 expect((await chat.sourceMembersPresentation('source',[ref])).items[0]!.displayName).toBe('客户1')
 expect(await chat.memberWorldTarget('source',ref)).toEqual({userId:ids[1]})
 expect(ref).not.toBe(first.items[0]!.memberRef)
})

it.each(['send_to_self', 'default_category', 'topic'])('sends structured @Asen metadata through the existing %s record contract', async kind => {
  const session = { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' }
  const createPersonalRecord = vi.fn(async (_path: string, body: Record<string, unknown>) => ({ record_uid: body.record_uid, status: 1, record_status: 1 }))
  const runtime = { config, requireSession: async () => session, stateStore: { uniqueCode: async () => 'signing-key' } }
  const source = { openSourceRef: async () => ({ kind, ownerRef: 'owned-source' }) }
  const record = { createPersonalRecord, syncCreatedRecordTags: vi.fn() }
  const chat = new ChatService(runtime as never, source as never, {} as never, {} as never, record as never, {} as never, {} as never, {} as never,
    { invalidateRecordProjection: vi.fn() } as never)
  await chat.sendSourceRich('signed-source', { textContent: '  @阿森 看看 ', botMentions: [{ botRef: 'asen', startIndex: 2, length: 3 }] }, { recordUid: 'note' })
  expect(createPersonalRecord).toHaveBeenCalledOnce()
  expect(createPersonalRecord.mock.calls[0]?.[0]).toBe(kind === 'topic' ? '/api/v1/topics/records/create' : '/api/v1/records/create')
  expect(createPersonalRecord.mock.calls[0]?.[1]).toMatchObject({ text_content: '@阿森 看看', content_payload: { mention_metadata: { bot_mentions: [
    { bot_uid: 'asen', display_name_snapshot: '阿森', start_index: 0, length: 3 },
  ] } } })
  await expect(chat.sendSourceRich('signed-source', { textContent: '@别的机器人 看看', botMentions: [{ botRef: 'other', startIndex: 0, length: 6 }] })).rejects.toThrow('当前会话仅支持 @阿森')
  expect(createPersonalRecord).toHaveBeenCalledOnce()
})

describe('owner-backed Arko reply contracts', () => {
  it('fails before a Record write when the target owner has no Arko reply capability', async () => {
    const write = vi.fn()
    const runtime = { config, stateStore:{ uniqueCode:async ()=>'snapshot-test-signing-key' }, requireSession:async()=>({userId:42}), authenticatedPost:vi.fn(async()=>({quote_reply:{enabled:true}})) }
    const source={openSourceRef:async()=>({version:1,userId:42,kind:'send_to_self',ownerRef:'all'})}
    const chat=new ChatService(runtime as never,source as never,{} as never,{} as never,{createExtensionForConversation:write} as never,{} as never,{} as never,{} as never,{} as never)
    const ref=snapshotActionRef({sourceKind:'record',sourceOwnerRef:'all',chatSessionUid:'',relationUid:''})
    await expect(chat.extendSourceMessage('source',ref,'回复','11111111-1111-4111-8111-111111111111',[],{thoughtReplyRef:'owner-signed-ref'})).rejects.toMatchObject({code:'thought-reply-unavailable'})
    expect(write).not.toHaveBeenCalled()
    await expect(chat.extendSourceMessage('source',ref,'回复','11111111-1111-4111-8111-111111111111',[],{privateThoughtReplyRef:'private-chat-ref'})).rejects.toMatchObject({code:'thought-reply-target-invalid'})
    expect(write).not.toHaveBeenCalled()
  })

  it('pages private replies independently and never restarts completed public/private lanes', async()=>{
    const target={version:1,kind:'chat',thought_id:'thought',record_uid:'record-snapshot-1',generation:2,visibility:'user',content:'私密 Arko 原文'}
    const post=vi.fn(async(path:string,body:Record<string,unknown>)=>{
      if(path==='/api/v1/chats/extensions/subtree/page') return {private_thought_reply_protocol:1,total_visible_count:0,children:[],has_more:false}
      if(path==='/api/v1/chats/extensions/private-thought-replies/page'){
        const index=body.after ? 2 : 1
        if(index===2) expect(body.version).toBe('snapshot-v1')
        return {total:2,version:'snapshot-v1',next_after:index===1?'position-one':'',items:[{
          record_uid:`private-${index}`,record_owner_user_id:42,rel_uid:`private-rel-${index}`,private_reply_ref:`private-ref-${index}`,thought_reply:target,
          record:{status:1,payload:{record_uid:`private-${index}`,text_content:`私密回复 ${index}`,template_kind:1,send_at:100+index,content_access_state:1}},
        }]}
      }
      throw Error(`unexpected ${path}`)
    })
    const runtime={config,stateStore:{uniqueCode:async()=> 'snapshot-test-signing-key'},requireSession:async()=>({userId:42}),authenticatedChatPost:post}
    const source={openSourceRef:async()=>({version:1,userId:42,kind:'group_chat',ownerRef:'chat-1'})}
    const profile={sealProfileImageRef:async()=> 'own-avatar'}
    const media={hydrateRecordMediaPage:async()=>({displayItemsByRecordUid:new Map(),unavailableRecordUids:new Set()}),recordMediaUnavailable:()=>false,richContentBlocks:()=>[]}
    const chat=new ChatService(runtime as never,source as never,profile as never,media as never,{} as never,{} as never,{} as never,{} as never,{} as never)
    const first=await chat.sourceMessageExtensionContext('source',snapshotActionRef(),{paginated:true})
    expect(first.extensionCount).toBe(2)
    expect(first.extensions[0]).toMatchObject({recordUid:'private-1',privateThoughtReply:true,privateThoughtReplyRef:'private-ref-1',thoughtReply:{content:'私密 Arko 原文'}})
    expect(first.nextCursor).toBeTruthy()
    const second=await chat.sourceMessageExtensionContext('source',snapshotActionRef(),{paginated:true,pageCursor:first.nextCursor!})
    expect(second.extensions[0]?.recordUid).toBe('private-2')
    expect(second.nextCursor).toBeUndefined()
    expect(post.mock.calls.filter(([path])=>path==='/api/v1/chats/extensions/subtree/page')).toHaveLength(1)
    expect(post.mock.calls.filter(([path])=>path==='/api/v1/chats/extensions/private-thought-replies/page')).toHaveLength(2)
  })
})


it.each(['ignored', 'old-parameter', 'forbidden', 'network'] as const)('keeps unread seek compatibility distinct from authorization and network failures: %s', async scenario => {
 const error = new ArkmePluginError(scenario === 'old-parameter' ? 'arkme-code-1001' : scenario, 'fixture', scenario === 'network', 502,
  scenario === 'forbidden' ? { upstreamStatus: 403 } : undefined)
 const post = vi.fn(async () => { if (scenario === 'ignored') return { items: [] }; throw error })
 const chat = new ChatService({ config: {maxTextLength:20000}, requireSession: async () => ({ userId: 42 }), authenticatedChatPost: post } as never,
  { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }) } as never, {} as never, {} as never,
  {} as never, {} as never, {} as never, {} as never, {} as never)
 const pending = chat.readSource('source', { cursor: { afterSequence: 0, firstUnread: true } })
 if (scenario === 'ignored' || scenario === 'old-parameter') await expect(pending).rejects.toMatchObject({code:'chat-unread-locate-unsupported'})
 else await expect(pending).rejects.toBe(error)
 expect(post).toHaveBeenCalledOnce()
})


it('does not skip the first unread when its body is temporarily unavailable', async () => {
 const post = vi.fn(async () => ({ first_unread: true, next_after_seq: 2, items: [{record:{status:3}}] }))
 const chat = new ChatService({ config: {maxTextLength:20000}, requireSession: async () => ({ userId: 42 }), authenticatedChatPost: post } as never,
  { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }) } as never, {} as never, {} as never,
  {} as never, {} as never, {} as never, {} as never, {} as never)
 await expect(chat.readSource('source', { cursor: { afterSequence: 0, firstUnread: true } }))
  .rejects.toMatchObject({code:'chat-timeline-content-pending',retryable:true})
 expect(post).toHaveBeenCalledOnce()
})

describe('ChatService extension hot-path and uncertain receipt reconciliation', () => {
  const hotPathConfig = { environment: 'test' as const, maxTextLength: 20_000, richMediaSendEnabled: true }
  const makeActionRef = (extra: Partial<Record<string, unknown>> = {}) => snapshotActionRef({
    sourceOwnerRef: 'chat-team-1',
    chatSessionUid: 'chat-team-1',
    relationUid: 'rel-parent-1',
    recordOwnerUserId: 7,
    recordUid: 'record-parent-1',
    senderUserId: 7,
    senderName: 'RinKu',
    textContent: '原消息',
    ...extra,
  })

  it('uses local-only cachedProfileForSend without calling refreshProfile on the extension hot path', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111191'
    const childRelationUid = '22222222-2222-4222-8222-222222222291'
    const chatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/chats/extensions/children/create') {
        return { child_record_uid: body.child_record_uid, child_rel_uid: body.child_rel_uid, seq: 88 }
      }
      throw new Error(`unexpected chat path: ${path}`)
    })
    const refreshProfile = vi.fn(async () => { throw new Error('refreshProfile must not be called on send hot path') })
    const cachedProfileForSend = vi.fn(() => ({
      userId: 42, displayName: '缓存昵称', nickname: '缓存昵称', avatarRef: 'cached-avatar-42',
      arkmeId: 'cached', accountType: 1, createdAt: 1,
      bindings: { apple: false, wechat: true, google: false }, contact: {},
    }))
    const realtime = { scheduleChatSessionProjection: vi.fn() }
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend, refreshProfile } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, realtime as never,
    )

    const result = await chat.extendSourceMessage(
      'opaque-team-group', makeActionRef(), '回复消息', childRecordUid, [], { relationUid: childRelationUid },
    )
    expect(result).toMatchObject({
      recordUid: childRecordUid,
      parentRecordUid: 'record-parent-1',
      sequence: 88,
      localState: 'synced',
      extension: { senderDisplayName: '缓存昵称', senderAvatarUrl: 'cached-avatar-42' },
    })
    expect(cachedProfileForSend).toHaveBeenCalledWith(42)
    expect(refreshProfile).not.toHaveBeenCalled()
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/extensions/children/create',
      expect.objectContaining({ sender_avatar_url: 'cached-avatar-42' }),
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
  })

  it('tags pre-write mention resolution failures with writeOutcome=not_written before any write POST', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111192'
    const chatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/members/list') {
        throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504)
      }
      throw new Error(`unexpected chat path: ${path}`)
    })
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend: vi.fn(() => undefined) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    )
    const mentionPayload = Buffer.from(JSON.stringify({
      version: 1, viewerUserId: 42, chatSessionUid: 'chat-team-1', targetUserId: 7, displayNameSnapshot: 'RinKu',
    }), 'utf8').toString('base64url')
    const mentionRef = `arkme-chat-human-mention-v1.${mentionPayload}.${createHmac('sha256', 'snapshot-test-signing-key')
      .update(`arkme-chat-human-mention-v1.${mentionPayload}`).digest('base64url')}`

    await expect(chat.extendSourceMessage(
      'opaque-team-group', makeActionRef(), '@RinKu 你好', childRecordUid, [], {
        humanMentions: [{ mentionRef, startIndex: 0, length: 6 }],
      },
    )).rejects.toMatchObject({
      code: 'arkme-timeout',
      writeOutcome: 'not_written',
      writeOutcomeUnknown: undefined,
    })
    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(chatPost.mock.calls[0]?.[0]).toBe('/api/v1/chats/members/list')
  })

  it.each(['confirmed', 'not_written', 'receipt_timeout', 'edge_mismatch', 'rel_mismatch', 'session_mismatch', 'zero_seq', 'not_written_rel_mismatch'] as const)(
    'reconciles writeOutcomeUnknown via a single 5s receipt/get check (%s)',
    async scenario => {
      const childRecordUid = '11111111-1111-4111-8111-111111111193'
      const childRelationUid = '22222222-2222-4222-8222-222222222293'
      const timeoutError = new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504, {
        writeOutcomeUnknown: true,
        writeOutcome: 'unknown',
      })
      const validRepresentation = {
        team_id: '9001',
        membership_kind: 'owner',
        membership_revision: 0,
        group_join_at: 0,
        group_membership_uid: 'gm-1',
        group_membership_revision: 1,
        name: '即我团队',
        jotmo_id: 'jiwo_team',
      }
      const chatPost = vi.fn(async (path: string, _body: unknown, _session: unknown, _signal?: AbortSignal, opts?: Record<string, unknown>) => {
        if (path === '/api/v1/chats/extensions/children/create') throw timeoutError
        if (path === '/api/v1/chats/records/receipt/get') {
          if (scenario === 'receipt_timeout') throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504)
          if (scenario === 'not_written') {
            return { chat_session_uid: 'chat-team-1', record_uid: childRecordUid, rel_uid: childRelationUid, accepted: false }
          }
          if (scenario === 'not_written_rel_mismatch') {
            return { chat_session_uid: 'chat-team-1', record_uid: childRecordUid, rel_uid: 'other-rel-uid', accepted: false }
          }
          if (scenario === 'edge_mismatch') {
            return {
              chat_session_uid: 'chat-team-1',
              accepted: true,
              record_uid: childRecordUid,
              rel_uid: childRelationUid,
              seq: 101,
              extension_edge: { parent_record_uid: 'different-parent' },
              representation: validRepresentation,
            }
          }
          if (scenario === 'rel_mismatch') {
            return {
              chat_session_uid: 'chat-team-1',
              accepted: true,
              record_uid: childRecordUid,
              rel_uid: 'other-rel-uid',
              seq: 101,
              extension_edge: { parent_record_uid: 'record-parent-1' },
              representation: validRepresentation,
            }
          }
          if (scenario === 'session_mismatch') {
            return {
              chat_session_uid: 'other-session',
              accepted: true,
              record_uid: childRecordUid,
              rel_uid: childRelationUid,
              seq: 101,
              extension_edge: { parent_record_uid: 'record-parent-1' },
              representation: validRepresentation,
            }
          }
          if (scenario === 'zero_seq') {
            return {
              chat_session_uid: 'chat-team-1',
              accepted: true,
              record_uid: childRecordUid,
              rel_uid: childRelationUid,
              seq: 0,
              extension_edge: { parent_record_uid: 'record-parent-1' },
              representation: validRepresentation,
            }
          }
          return {
            chat_session_uid: 'chat-team-1',
            accepted: true,
            record_uid: childRecordUid,
            rel_uid: childRelationUid,
            seq: 101,
            extension_edge: { parent_record_uid: 'record-parent-1' },
            representation: validRepresentation,
          }
        }
        throw new Error(`unexpected chat path: ${path}`)
      })
      const realtime = { scheduleChatSessionProjection: vi.fn() }
      const chat = new ChatService(
        {
          config: hotPathConfig,
          stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
          requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
          authenticatedChatPost: chatPost,
        } as never,
        {
          openSourceRef: vi.fn(async () => ({
            version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
            groupDelegation: {
              teamId: '9001',
              accessRef: 'delegated-ref',
              membershipKind: 'owner',
              membershipRevision: 0,
              groupMembershipUid: 'gm-1',
              groupMembershipRevision: 1,
            },
          })),
          sourceScopeKey: vi.fn(async () => 'team-scope-9001'),
        } as never,
        { cachedProfileForSend: vi.fn(() => undefined) } as never,
        {} as never, {} as never, {} as never, {} as never, {} as never, realtime as never,
      )

      const pending = chat.extendSourceMessage(
        'opaque-team-group', makeActionRef({ audienceKey: 'team-scope-9001' }), '超时回执验证', childRecordUid, [], { relationUid: childRelationUid },
      )
      if (scenario === 'confirmed') {
        await expect(pending).resolves.toMatchObject({
          recordUid: childRecordUid,
          parentRecordUid: 'record-parent-1',
          relationUid: childRelationUid,
          sequence: 101,
          status: 1,
          localState: 'synced',
          representation: { name: '即我团队', jotmoId: 'jiwo_team' },
        })
      } else if (scenario === 'not_written') {
        await expect(pending).rejects.toMatchObject({
          code: 'arkme-timeout',
          writeOutcome: 'not_written',
          writeOutcomeUnknown: undefined,
        })
      } else {
        await expect(pending).rejects.toBe(timeoutError)
      }
      const receiptCalls = chatPost.mock.calls.filter(([p]) => p === '/api/v1/chats/records/receipt/get')
      expect(receiptCalls).toHaveLength(1)
      expect(receiptCalls[0]?.[4]).toMatchObject({
        lane: 'interactive-read',
        requestTimeoutMs: 5_000,
        refreshOnUnauthorized: false,
        chatAccessRef: 'delegated-ref',
      })
    },
  )

  it('keeps topic and personal extensions zero-network on sender profile lookup even when cache is empty', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111194'
    const recordSenderSnapshot = vi.fn(async () => { throw new Error('must not call network recordSenderSnapshot on topic extension') })
    const refreshProfile = vi.fn(async () => { throw new Error('must not call network refreshProfile on topic extension') })
    const cachedProfileForSend = vi.fn(async () => null)
    const createPersonalRecord = vi.fn(async () => ({
      record_uid: childRecordUid,
      record_status: 1,
      topic_uid: 'topic-1',
      rel_uid: 'rel-topic-1',
      relation_status: 1,
      edge_uid: 'edge-topic-1',
      parent_record_uid: 'record-parent-1',
      root_record_uid: 'record-parent-1',
      edge_status: 1,
    }))
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'topic', ownerRef: 'topic-1', displayName: '主题',
        })),
        invalidateSourceListCache: vi.fn(),
      } as never,
      { cachedProfileForSend, recordSenderSnapshot, refreshProfile } as never,
      {} as never,
      { createPersonalRecord } as never,
      {} as never, {} as never, {} as never,
      { nextChatClientRevision: vi.fn(() => 1), emitChatClientEvent: vi.fn() } as never,
    )
    const topicActionRef = snapshotActionRef({
      sourceKind: 'record', sourceOwnerRef: 'topic-1', chatSessionUid: '', relationUid: '',
      recordOwnerUserId: 42, recordUid: 'record-parent-1', senderUserId: 42,
    })
    await expect(chat.extendSourceMessage('opaque-topic', topicActionRef, '离线缓存空主题延展', childRecordUid, []))
      .resolves.toMatchObject({ recordUid: childRecordUid, localState: 'synced' })
    expect(cachedProfileForSend).toHaveBeenCalledWith(42)
    expect(recordSenderSnapshot).not.toHaveBeenCalled()
    expect(refreshProfile).not.toHaveBeenCalled()
  })

  it('tags pre-write mention and bot lookup timeouts in sendSourceText as writeOutcome=not_written', async () => {
    const chatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/members/list') {
        throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504)
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      {} as never, {} as never, {} as never,
      {
        openBotRef: vi.fn(async () => ({ botId: 'bot-1' })),
        listMentionableGroupBots: vi.fn(async () => {
          throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504)
        }),
      } as never,
      {} as never, {} as never, {} as never,
    )
    const mentionPayload = Buffer.from(JSON.stringify({
      version: 1, viewerUserId: 42, chatSessionUid: 'chat-team-1', targetUserId: 7, displayNameSnapshot: 'RinKu',
    }), 'utf8').toString('base64url')
    const mentionRef = `arkme-chat-human-mention-v1.${mentionPayload}.${createHmac('sha256', 'snapshot-test-signing-key')
      .update(`arkme-chat-human-mention-v1.${mentionPayload}`).digest('base64url')}`

    await expect(chat.sendSourceText('opaque-team-group', '@RinKu 看看', {
      humanMentions: [{ mentionRef, startIndex: 0, length: 6 }],
    })).rejects.toMatchObject({ code: 'arkme-timeout', writeOutcome: 'not_written', writeOutcomeUnknown: undefined })

    await expect(chat.sendSourceText('opaque-team-group', '问一下', {
      botRefs: ['bot-ref-1'],
    })).rejects.toMatchObject({ code: 'arkme-timeout', writeOutcome: 'not_written', writeOutcomeUnknown: undefined })
  })

  it('passes trackWriteOutcome=true for postChatTextRecord on /api/v1/chats/records/send', async () => {
    const chatPost = vi.fn(async () => ({
      record_uid: 'text-rec-1',
      rel_uid: 'text-rel-1',
      seq: 55,
    }))
    const chat = new ChatService(
      {
        config: hotPathConfig,
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'private_chat', ownerRef: 'chat-private-1', displayName: '同事',
        })),
      } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection: vi.fn() } as never,
    )
    await expect(chat.sendSourceText('opaque-team-group', '普通群消息', {
      recordUid: 'text-rec-1',
      relationUid: 'text-rel-1',
    })).resolves.toMatchObject({ itemUid: 'text-rec-1', sequence: 55, localState: 'synced' })
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/records/send',
      expect.objectContaining({ record_uid: 'text-rec-1', rel_uid: 'text-rel-1' }),
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
  })

  it('never refreshes tokens or issues a second receipt/get when receipt/get returns 401 on a real ServiceRuntime', async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/extensions/children/create')) {
        throw new TypeError('socket hang up')
      }
      if (url.endsWith('/api/v1/chats/records/receipt/get')) {
        return new Response(JSON.stringify({ code: 401, message: 'unauthorized' }), { status: 401 })
      }
      throw new Error(`unexpected fetch url: ${url}`)
    })
    const runtime = new ServiceRuntime(
      config,
      { read: async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' }), write: async () => undefined, delete: async () => undefined } as ArkmeSessionStore,
      { uniqueCode: async () => 'snapshot-test-signing-key' } as unknown as StateStore,
      fetchMock as unknown as typeof fetch,
    )
    const chat = new ChatService(
      runtime,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend: vi.fn(async () => null) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection: vi.fn() } as never,
    )
    const childRecordUid = '11111111-1111-4111-8111-111111111195'
    const childRelationUid = '22222222-2222-4222-8222-222222222295'
    await expect(chat.extendSourceMessage(
      'opaque-team-group', makeActionRef(), '401单次核对', childRecordUid, [], { relationUid: childRelationUid },
    )).rejects.toMatchObject({ writeOutcomeUnknown: true, writeOutcome: 'unknown' })
    const urls = fetchMock.mock.calls.map(([u]) => String(u))
    expect(urls.filter(u => u.endsWith('/api/v1/chats/records/receipt/get'))).toHaveLength(1)
    expect(urls.some(u => u.includes('/refresh'))).toBe(false)
    runtime.dispose()
  })

  it('uses local-only cachedProfileForSend in RecordService.createExtensionForConversation without network snapshot fallback', async () => {
    const childRecordUid = '11111111-1111-4111-8111-111111111196'
    const authenticatedPost = vi.fn(async () => ({
      record_uid: childRecordUid,
      parent_record_uid: 'record-parent-1',
      edge_uid: 'edge-local-1',
      record_status: 1,
    }))
    const currentSenderSnapshot = vi.fn(async () => { throw new Error('must not hit network currentSenderSnapshot') })
    const cachedProfileForSend = vi.fn(async () => null)
    const record = new RecordService(
      {
        config,
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedPost,
      } as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      currentSenderSnapshot,
      { sealProfileImageRef: vi.fn(), cachedProfileForSend } as never,
    )
    await expect(record.createExtensionForConversation('record-parent-1', childRecordUid, '个人快记延展', []))
      .resolves.toMatchObject({ recordUid: childRecordUid, localState: 'synced' })
    expect(cachedProfileForSend).toHaveBeenCalledWith(42)
    expect(currentSenderSnapshot).not.toHaveBeenCalled()
  })

  it('converts Host pre-write read queue overflow into writeOutcome=not_written without issuing a write', async () => {
    const chatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/members/list') {
        throw new ArkmeRequestQueueOverflowError('interactive-read', 'chat')
      }
      throw new Error(`unexpected write path: ${path}`)
    })
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend: vi.fn(async () => null) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    )
    const mentionPayload = Buffer.from(JSON.stringify({
      version: 1, viewerUserId: 42, chatSessionUid: 'chat-team-1', targetUserId: 7, displayNameSnapshot: 'RinKu',
    }), 'utf8').toString('base64url')
    const mentionRef = `arkme-chat-human-mention-v1.${mentionPayload}.${createHmac('sha256', 'snapshot-test-signing-key')
      .update(`arkme-chat-human-mention-v1.${mentionPayload}`).digest('base64url')}`

    await expect(chat.sendSourceText('opaque-team-group', '@RinKu 看看', {
      humanMentions: [{ mentionRef, startIndex: 0, length: 6 }],
    })).rejects.toMatchObject({
      code: 'arkme-request-queue-full',
      retryable: true,
      httpStatus: 503,
      writeOutcome: 'not_written',
      writeOutcomeUnknown: undefined,
    })

    await expect(chat.extendSourceMessage(
      'opaque-team-group',
      makeActionRef(),
      '@RinKu 队列满测试',
      '11111111-1111-4111-8111-111111111197',
      [],
      { relationUid: '22222222-2222-4222-8222-222222222297', humanMentions: [{ mentionRef, startIndex: 0, length: 6 }] },
    )).rejects.toMatchObject({
      code: 'arkme-request-queue-full',
      retryable: true,
      httpStatus: 503,
      writeOutcome: 'not_written',
      writeOutcomeUnknown: undefined,
    })
    expect(chatPost.mock.calls.every(([path]) => path === '/api/v1/chats/members/list')).toBe(true)
  })

  it.each([
    ['missing display name', { team_id: '7', membership_kind: 'member', membership_revision: 1, group_join_at: 9, jotmo_id: 'team_7' }],
    ['missing jotmo_id', { team_id: '7', membership_kind: 'member', membership_revision: 1, group_join_at: 9, name: '接待' }],
    ['malformed representation fields', { team_id: '7', membership_kind: 'member', membership_revision: 1, group_join_at: 9, name: '', jotmo_id: '' }],
  ])('keeps original writeOutcomeUnknown when reconciled team receipt has %s', async (_label, badReceiptRep) => {
    const codec = new EncryptedReferenceCodec(async () => 'snapshot-test-signing-key', () => new Error('invalid'))
    const teamRef = await codec.seal('team-app-team', { team_id: '7', viewer: 42, environment: 'test' })
    const childRecordUid = '11111111-1111-4111-8111-111111111198'
    const childRelationUid = '22222222-2222-4222-8222-222222222298'
    const chatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/extensions/children/create') {
        throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504, { writeOutcomeUnknown: true })
      }
      if (path === '/api/v1/chats/records/receipt/get') {
        return {
          accepted: true,
          chat_session_uid: 'chat-team-1',
          record_uid: childRecordUid,
          rel_uid: childRelationUid,
          seq: 108,
          extension_edge: { parent_record_uid: 'record-parent-1' },
          representation: badReceiptRep,
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend: vi.fn(async () => null) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection: vi.fn() } as never,
    )
    await expect(chat.extendSourceMessage(
      'opaque-team-group',
      makeActionRef(),
      '团队回执缺字段测试',
      childRecordUid,
      [],
      {
        relationUid: childRelationUid,
        sendAtMillis: 1_797_934_000_000,
        representation: { teamRef, membershipKind: 'member', membershipRevision: 1, groupJoinAt: 9 },
      },
    )).rejects.toMatchObject({
      code: 'arkme-timeout',
      retryable: true,
      writeOutcomeUnknown: true,
      writeOutcome: 'unknown',
    })
  })

  it('keeps writeOutcomeUnknown when direct children/create response returns malformed representation display fields', async () => {
    const codec = new EncryptedReferenceCodec(async () => 'snapshot-test-signing-key', () => new Error('invalid'))
    const teamRef = await codec.seal('team-app-team', { team_id: '7', viewer: 42, environment: 'test' })
    const childRecordUid = '11111111-1111-4111-8111-111111111199'
    const childRelationUid = '22222222-2222-4222-8222-222222222299'
    const chatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/extensions/children/create') {
        return {
          child_record_uid: childRecordUid,
          seq: 109,
          accepted: true,
          representation: { team_id: '7', membership_kind: 'member', membership_revision: 1, group_join_at: 9 },
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const chat = new ChatService(
      {
        config: hotPathConfig,
        stateStore: { uniqueCode: vi.fn(async () => 'snapshot-test-signing-key') },
        requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'acc', refreshToken: 'ref' })),
        authenticatedChatPost: chatPost,
      } as never,
      {
        openSourceRef: vi.fn(async () => ({
          version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-team-1', displayName: '即我会员1群',
        })),
      } as never,
      { cachedProfileForSend: vi.fn(async () => null) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection: vi.fn() } as never,
    )
    await expect(chat.extendSourceMessage(
      'opaque-team-group',
      makeActionRef(),
      '直返畸形团队回执',
      childRecordUid,
      [],
      {
        relationUid: childRelationUid,
        sendAtMillis: 1_797_934_001_000,
        representation: { teamRef, membershipKind: 'member', membershipRevision: 1, groupJoinAt: 9 },
      },
    )).rejects.toMatchObject({
      code: 'message-representation-receipt-invalid',
      retryable: true,
      writeOutcomeUnknown: true,
      writeOutcome: 'unknown',
    })
  })
})
