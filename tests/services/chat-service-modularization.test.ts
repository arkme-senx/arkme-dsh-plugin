import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ChatReadRecovery } from '../../src/chat-read-recovery.js'
import {
  ChatService,
  arkmeReconcileCreationBackgroundPayload,
  arkmeRichContentPayload,
  arkmeSnapshotBackgroundSoundState,
  favoriteStickerPersistenceItem,
  projectArkmeConversationMemberJoinEvents,
} from '../../src/services/chat-service.js'
import { MediaService } from '../../src/services/media-service.js'
import type { ArkmeServiceConfig } from '../../src/services/service.js'

const root = fileURLToPath(new URL('../..', import.meta.url))

const config: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api',
  audioBaseUrl: 'https://audio.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test-id-1234567890',
  interwovenMomentsEnabled: true,
}

function createChatFixture(overrides: {
  publicProfilesByUserIds?: ReturnType<typeof vi.fn>
  sealProfileImageRef?: ReturnType<typeof vi.fn>
  selfNoteQuotesProject?: ReturnType<typeof vi.fn>
} = {}) {
  const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
  const selfNoteQuotesProject = overrides.selfNoteQuotesProject ?? vi.fn(() => undefined)
  const runtime = {
    config,
    stateStore: {
      uniqueCode: vi.fn(async () => 'modularization-signing-key'),
      selfNoteQuotes: { project: selfNoteQuotesProject },
    },
    requireSession: vi.fn(async () => session),
    accountScopedSession: vi.fn(async () => session),
    authenticatedChatPost: vi.fn(async () => ({ items: [] })),
  }
  const source = {
    chatTimelineItemKey: vi.fn(async (userId: number, chatSessionUid: string, relationUid: string) =>
      `item:${userId}:${chatSessionUid}:${relationUid}`),
    sourceScopeKey: vi.fn(async () => 'scope-key'),
  }
  const profile = {
    sealProfileImageRef: overrides.sealProfileImageRef ?? vi.fn(async (_viewer: number, sender: number, url?: string) =>
      `avatar:${sender}:${url ?? 'fallback'}`),
    publicProfilesByUserIds: overrides.publicProfilesByUserIds ?? vi.fn(async () => new Map()),
    prefetchTimelineAvatars: vi.fn(),
  }
  const media = new MediaService(runtime as never, {} as never, {} as never, { recordUid: () => 'r-1' })
  const arko = { currentUserAgentSourceFallback: vi.fn((_u: number, agentSource: unknown) => agentSource) }
  const aiPolish = { timelineAiPolish: vi.fn(() => undefined) }
  const callHistory = { timelineCallRecord: vi.fn(async () => undefined) }
  const senderProfiles = { read: vi.fn(async () => new Map()) }
  const chat = new ChatService(
    runtime as never,
    source as never,
    profile as never,
    media,
    {} as never,
    {} as never,
    arko as never,
    aiPolish as never,
    {} as never,
    undefined,
    undefined,
    callHistory as never,
    senderProfiles as never,
  )
  return { chat, session, runtime, source, profile, selfNoteQuotesProject }
}

describe('ChatService modularization', () => {
  it('keeps the facade compact, submodules cohesive, and the internal dependency graph strictly acyclic', () => {
    const facadePath = join(root, 'src/services/chat-service.ts')
    const subDir = join(root, 'src/services/chat-service')
    expect(existsSync(subDir)).toBe(true)

    const facadeLines = readFileSync(facadePath, 'utf8').split('\n').length
    expect(facadeLines).toBeLessThanOrEqual(1_500)

    const subFiles = readdirSync(subDir).filter(name => name.endsWith('.ts')).sort()
    expect(subFiles.length).toBeGreaterThanOrEqual(5)
    expect(subFiles.length).toBeLessThanOrEqual(6)

    const allFiles = [facadePath, ...subFiles.map(name => join(subDir, name))]
    const graph = new Map<string, string[]>()
    for (const file of allFiles) {
      const content = readFileSync(file, 'utf8')
      const lineCount = content.split('\n').length
      if (file !== facadePath) {
        expect(lineCount, file).toBeGreaterThan(50)
        expect(lineCount, file).toBeLessThanOrEqual(1_800)
      }
      const edges: string[] = []
      for (const match of content.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
        const spec = match[1]!.endsWith('.js') ? `${match[1]!.slice(0, -3)}.ts` : match[1]!
        const target = resolve(file, '..', spec)
        if (allFiles.includes(target)) edges.push(target)
      }
      graph.set(file, [...new Set(edges)])
      if (file !== facadePath) {
        const siblingEdges = edges.filter(edge => edge !== join(subDir, 'shared.ts'))
        expect(siblingEdges, `unexpected cross-sibling or back edge in ${file}`).toEqual([])
      }
    }

    const visiting = new Set<string>()
    const visited = new Set<string>()
    const check = (node: string) => {
      if (visiting.has(node)) throw new Error(`Circular dependency detected involving ${node}`)
      if (visited.has(node)) return
      visiting.add(node)
      for (const next of graph.get(node) ?? []) check(next)
      visiting.delete(node)
      visited.add(node)
    }
    for (const file of allFiles) check(file)
  })

  it('preserves all public module exports from chat-service.ts', () => {
    expect(typeof ChatService).toBe('function')
    expect(typeof arkmeRichContentPayload).toBe('function')
    expect(typeof arkmeReconcileCreationBackgroundPayload).toBe('function')
    expect(typeof arkmeSnapshotBackgroundSoundState).toBe('function')
    expect(typeof favoriteStickerPersistenceItem).toBe('function')
    expect(typeof projectArkmeConversationMemberJoinEvents).toBe('function')
  })

  it('produces identical core fields through chatTimelineItems and projectChatTimelineItems', async () => {
    const { chat, session } = createChatFixture()
    const rawItem = {
      relation: {
        rel_uid: 'rel-unified-1',
        record_uid: 'record-unified-1',
        record_owner_user_id: 42,
        sender_user_id: 7,
        display_name_snapshot: '群成员',
        seq: 21,
        attach_at: 1_786_000_005_000,
        audit_status: 2,
      },
      record: {
        status: 1,
        version: 3,
        update_at: 1_786_000_006_000,
        payload: {
          record_uid: 'record-unified-1',
          owner_user_id: 42,
          version: 3,
          update_at: 1_786_000_006_000,
          title: '标题',
          text_content: '@你 你好世界',
          template_kind: 1,
          display_kind: 0,
          record_duration_millis: 1_234,
          edit_duration_millis: 456,
          capture_context: { source: 'desktop' },
          mention_metadata: {
            human_mentions: [{ user_id: 42, start_index: 0, length: 2, display_name_snapshot: '你' }],
          },
        },
      },
    }

    const [realtime] = await chat.chatTimelineItems(
      { items: [rawItem] }, session, 'chat-unified', 'group_chat',
    )
    const [projected] = await chat.projectChatTimelineItems(
      [rawItem], { kind: 'group_chat', ownerRef: 'chat-unified' } as never, session,
    )
    expect(realtime).toBeDefined()
    expect(projected).toBeDefined()

    // Explicit mode-only fields differ by design; every core projection field must match 100%.
    const {
      timelineEventId,
      timelineOrderTie,
      recordOwnerUserId: realtimeOwnerId,
      avatarRef: realtimeAvatarRef,
      ...realtimeCore
    } = realtime!
    const {
      avatarRef: projectedAvatarRef,
      ...projectedCore
    } = projected!

    expect(timelineEventId).toBeTruthy()
    expect(timelineOrderTie).toBe('rel-unified-1')
    expect(realtimeOwnerId).toBe(42)
    expect(realtimeAvatarRef).toBe('avatar:7:fallback')
    expect(projectedAvatarRef).toBeUndefined()
    expect(realtimeCore).toEqual(projectedCore)
  })

  it('honors AbortSignal and status filtering consistently in the unified timeline projector', async () => {
    const { chat, session } = createChatFixture()
    const hidden = { relation: { rel_uid: 'rel-h', record_uid: 'rec-h', sender_user_id: 7 }, record: { status: 0, payload: {} } }
    const active = { relation: { rel_uid: 'rel-a', record_uid: 'rec-a', sender_user_id: 7 }, record: { status: 1, payload: { text_content: 'ok' } } }

    expect((await chat.projectChatTimelineItems([hidden, active], { kind: 'private_chat', ownerRef: 'c' } as never, session)).map(i => i.itemUid)).toEqual(['rec-a'])
    expect((await chat.chatTimelineItems({ items: [hidden, active] }, session, 'c', 'private_chat')).map(i => i.itemUid)).toEqual(['rec-h', 'rec-a'])

    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(
      chat.projectChatTimelineItems([active], { kind: 'private_chat', ownerRef: 'c' } as never, session, controller.signal),
    ).rejects.toThrow('cancelled')
  })

  it('reuses a single WeakMap-cached host adapter across 100 multi-mention messages', async () => {
    const { chat, session } = createChatFixture()
    const { chat: otherChat } = createChatFixture()
    const getHost = (ChatService as unknown as { hostOf(self: ChatService): object }).hostOf
    const initialHost = getHost(chat)
    expect(getHost(otherChat)).not.toBe(initialHost)

    const rawItems = Array.from({ length: 100 }, (_, index) => ({
      relation: {
        rel_uid: `rel-hot-${index}`,
        record_uid: `rec-hot-${index}`,
        sender_user_id: (index % 5) + 1,
        display_name_snapshot: `成员${index}`,
        seq: index + 1,
        attach_at: 1_786_000_000_000 + index,
      },
      record: {
        status: 1,
        payload: {
          text_content: '@甲 @乙 批量压测',
          mention_metadata: {
            human_mentions: [
              { user_id: 11, start_index: 0, length: 2, display_name_snapshot: '甲' },
              { user_id: 12, start_index: 3, length: 2, display_name_snapshot: '乙' },
            ],
          },
        },
      },
    }))

    const paged = await chat.projectChatTimelineItems(rawItems, { kind: 'group_chat', ownerRef: 'chat-hot' } as never, session)
    const background = await chat.chatTimelineItems(
      { items: rawItems }, session, 'chat-hot', 'group_chat', undefined, undefined, { backgroundMediaProjection: true },
    )
    expect(paged).toHaveLength(100)
    expect(background).toHaveLength(100)
    expect(getHost(chat)).toBe(initialHost)
  })

  it('isolates incomplete team snapshots and self-note quote SQLite failures from timeline batches', async () => {
    const selfNoteQuotesProject = vi.fn(() => { throw new Error('sqlite busy') })
    const { chat, session } = createChatFixture({ selfNoteQuotesProject })
    const rawItems = [
      {
        relation: {
          rel_uid: 'rel-bad-rep',
          record_uid: 'rec-bad-rep',
          sender_user_id: 7,
          seq: 1,
          // Missing membership_kind / group_join_at
          representation: { team_id: '1001', name: '残留团队', jotmo_id: 'team_1' },
        },
        record: { status: 1, payload: { text_content: '不完整团队快照' } },
      },
      {
        relation: { rel_uid: 'rel-self-plain', record_uid: 'rec-self-plain', sender_user_id: 42, seq: 2 },
        record: { status: 1, payload: { text_content: '普通本人消息' } },
      },
      {
        relation: { rel_uid: 'rel-self-quote', record_uid: 'rec-self-quote', sender_user_id: 42, seq: 3 },
        record: { status: 1, payload: { text_content: '引用 · 私聊\n张三 · 2026\n原文\n\n我的笔记\n批注' } },
      },
    ]

    const realtime = await chat.chatTimelineItems(
      { items: rawItems }, session, 'chat-resilience', 'group_chat', undefined, undefined, { backgroundMediaProjection: true },
    )
    expect(realtime.map(item => item.itemUid)).toEqual(['rec-bad-rep', 'rec-self-plain', 'rec-self-quote'])
    expect(realtime[0]?.representation).toBeUndefined()
    expect(selfNoteQuotesProject).not.toHaveBeenCalled()

    const foreground = await chat.projectChatTimelineItems(
      rawItems.slice(1), { kind: 'private_chat', ownerRef: 'chat-resilience' } as never, session,
    )
    expect(foreground.map(item => item.itemUid)).toEqual(['rec-self-plain', 'rec-self-quote'])
    expect(foreground[1]?.localSelfQuote).toBeUndefined()
    expect(selfNoteQuotesProject).toHaveBeenCalledTimes(1)
    expect(selfNoteQuotesProject).toHaveBeenCalledWith('test:42', 'rec-self-quote', rawItems[2]!.record.payload.text_content)
  })

  it('preserves 64-bit sender_user_id precision across both foreground and realtime timeline paths', async () => {
    const sealProfileImageRef = vi.fn(async (_viewer: number, sender: number) => `avatar:${sender}`)
    const { chat, session } = createChatFixture({ sealProfileImageRef })
    const exactId = '9007199254740993'
    const rawItem = {
      relation: { rel_uid: 'rel-64', record_uid: 'rec-64', sender_user_id: exactId, seq: 5 },
      record: { status: 1, payload: { text_content: '大整型发送者' } },
    }
    const openMember = (chat as unknown as {
      openChatMemberRef(ref: string, viewer: number, chatUid: string): Promise<{ targetUserId: number | string }>
    }).openChatMemberRef.bind(chat)

    const [realtime] = await chat.chatTimelineItems({ items: [rawItem] }, session, 'chat-64', 'group_chat')
    const [paged] = await chat.projectChatTimelineItems(
      [rawItem], { kind: 'group_chat', ownerRef: 'chat-64' } as never, session,
    )
    expect(realtime?.memberRef).toBeTruthy()
    expect(paged?.memberRef).toBeTruthy()
    expect((await openMember(realtime!.memberRef!, 42, 'chat-64')).targetUserId).toBe(exactId)
    expect((await openMember(paged!.memberRef!, 42, 'chat-64')).targetUserId).toBe(exactId)
    expect(realtime?.avatarRef).toBeUndefined()
    expect(paged?.avatarRef).toBeUndefined()
    expect(sealProfileImageRef).not.toHaveBeenCalled()
  })

  it('relies on readRecovery lifecycle without adding dead clearAccountState or dispose methods to ChatService', async () => {
    expect('clearAccountState' in ChatService.prototype).toBe(false)
    expect('dispose' in ChatService.prototype).toBe(false)

    let activeScope: string | undefined = 'test:42'
    const intents = new Map<string, { scope: string; kind: 'private_chat'; chatUid: string; readSequence: number; readAt: number; ackId: string }>()
    const store = {
      list: (scope?: string) => [...intents.values()].filter(item => scope === undefined || item.scope === scope),
      put: (intent: { scope: string; kind: 'private_chat'; chatUid: string; readSequence: number; readAt: number; ackId: string }) => {
        intents.set(`${intent.scope}:${intent.chatUid}`, intent)
      },
      remove: (scope: string, chatUid: string, ackId: string) => {
        const key = `${scope}:${chatUid}`
        if (intents.get(key)?.ackId === ackId) intents.delete(key)
      },
      clear: (scopes: readonly string[]) => {
        for (const [key, item] of intents) {
          if (scopes.includes(item.scope)) intents.delete(key)
        }
      },
    }
    const deliver = vi.fn(async () => ({ source: { sourceRef: 's', sourceKey: 'k', kind: 'private_chat' as const, displayName: 'd' }, items: [], hasMore: false }))
    const recovery = new ChatReadRecovery(store as never, async () => activeScope, deliver)
    const { chat } = createChatFixture()
    Object.assign(chat, { readRecovery: recovery })

    store.put({ scope: 'test:42', kind: 'private_chat', chatUid: 'c-1', readSequence: 10, readAt: 1, ackId: 'a-1' })
    activeScope = 'test:99'
    chat.readRecovery!.reset(['test:42'])
    expect(store.list('test:42')).toEqual([])
    chat.readRecovery!.dispose()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('remains compatible with prototype-only test mocks created via Object.create(ChatService.prototype)', async () => {
    const mock = Object.create(ChatService.prototype) as ChatService
    Object.assign(mock, {
      runtime: { stateStore: { uniqueCode: async () => 'proto-key' } },
    })
    const ref = await mock.timelineMemberRef(42, 'chat-1', 7)
    expect(ref).toMatch(/^arkme-chat-member-v1\./)
  })
})
