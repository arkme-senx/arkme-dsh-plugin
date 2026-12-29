import { describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { BotService } from '../../src/services/bot-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { SourceService } from '../../src/services/source-service.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

describe('BotService', () => {
  it('keeps valid avatar handles on account mismatch and clears both indices on expiry', async () => {
    let now = 1_000
    const service = new BotService({} as never, {} as never, { now: () => now, ttlMillis: 10 })
    const { avatarRef } = service.botAvatarProjection({ avatar_url: 'https://images.test/bot.png' }, 42, 'bot')
    await expect(service.openBotImageRef(avatarRef!, 99)).rejects.toMatchObject({ code: 'bot-image-ref-invalid' })
    await expect(service.openBotImageRef(avatarRef!, 42)).resolves.toMatchObject({ viewerUserId: 42 })
    now += 11
    await expect(service.openBotImageRef(avatarRef!, 42)).rejects.toMatchObject({ code: 'bot-image-ref-invalid' })
    const indices = service as unknown as { botImageRefs: Map<string, unknown>; botImageRefByKey: Map<string, string> }
    expect(indices.botImageRefs.size).toBe(0)
    expect(indices.botImageRefByKey.size).toBe(0)
  })

  it('keeps direct Bot and Chat-backed Bot preference identities semantically separate', async () => {
    const { service, source } = createBotPreferenceFixture([
      {
        bot_id: 'same', name: 'Direct Bot', provider: 'openclaw', status: 'online',
        subject_uid: 'subject-1', created_at: 100,
      },
      {
        bot_id: 'chat-bot', name: 'Chat Bot', provider: 'webhook', status: 'online',
        chat_session_uid: 'same', created_at: 200,
      },
    ])
    const bots = (await service.listBots()).items
    source.setChatSource(42, 'same', {
      sourceRef: 'chat-source-ref',
      kind: 'private_chat',
      displayName: 'Chat Bot',
      activeAtMillis: 333_000,
      unreadCount: 0,
      latestSequence: 9,
    })

    await expect(service.botConversationListPreferenceEntry(bots[0]!.botRef)).resolves.toEqual({
      ownerUserId: 42,
      ref: { entityKind: 2, entityUid: 'same' },
      evidence: { sequence: 0, activityAtMillis: 100_000 },
    })
    await expect(service.botConversationListPreferenceEntry(bots[1]!.botRef)).resolves.toEqual({
      ownerUserId: 42,
      ref: { entityKind: 1, entityUid: 'same' },
      evidence: { sequence: 9, activityAtMillis: 333_000 },
    })
  })

  it('uses the Bot owner latest activity field as direct-conversation evidence', async () => {
    const { service } = createBotPreferenceFixture([{
      bot_id: 'bot-activity', name: 'Active Bot', provider: 'openclaw', status: 'online',
      subject_uid: 'subject-activity', created_at: 1_788_000_000_000_000,
      latest_activity_at: 1_788_100_000_000,
    }])
    const bot = (await service.listBots()).items[0]!

    await expect(service.botConversationListPreferenceEntry(bot.botRef)).resolves.toMatchObject({
      ref: { entityKind: 2, entityUid: 'bot-activity' },
      evidence: { sequence: 0, activityAtMillis: 1_788_100_000_000 },
    })
    expect(bot.conversationListActivityAtMillis).toBe(1_788_100_000_000)
    expect(bot.latestMessageAtMillis).toBeUndefined()
  })

  it('does not guess a direct preference identity when Bot owners conflict', async () => {
    const { service } = createBotPreferenceFixture([{
      bot_id: 'ambiguous', name: 'Ambiguous Bot', provider: 'openclaw', status: 'online',
      subject_uid: 'subject-1', chat_session_uid: 'chat-1', created_at: 100,
    }])
    const botRef = (await service.listBots()).items[0]!.botRef

    await expect(service.botConversationListPreferenceEntry(botRef))
      .rejects.toMatchObject({ code: 'bot-conversation-preference-identity-unavailable' })
  })

  it('projects an owned Bot without exposing its raw id', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const stateStore = { async uniqueCode() { return 'device-secret' } } as StateStore
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 200, data: { bots: [
      { bot_id: 'bot-raw-1', name: '测试 Bot', provider: 'webhook', status: 'default', direct_chat_available: true },
    ] } }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, stateStore, fetchImpl)
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const service = new BotService(runtime, source)

    const result = await service.listBots()
    expect(result.items).toEqual([expect.objectContaining({ name: '测试 Bot', provider: 'webhook' })])
    expect(JSON.stringify(result)).not.toContain('bot-raw-1')
  })

  it('issues random registry handles whose bytes cannot disclose owner IDs', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42_424_242, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const rawBotId = 'bot-owner-secret-42424242'
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'unused-secret' } } as StateStore,
      vi.fn(async () => new Response(JSON.stringify({ code: 200, data: { bots: [{
        bot_id: rawBotId, name: '安全 Bot', provider: 'webhook', status: 'online',
      }] } }), { status: 200 })) as typeof fetch)
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const service = new BotService(runtime, source)

    const ref = (await service.listBots()).items[0]!.botRef
    expect(ref).toMatch(/^arkme-bot-v2\.[0-9a-f-]{36}$/i)
    for (const privateValue of ['42424242', rawBotId]) {
      expect(ref).not.toBe(privateValue)
      expect(ref).not.toContain(privateValue)
      for (const part of ref.split('.')) {
        expect(Buffer.from(part, 'base64url').toString('utf8')).not.toContain(privateValue)
      }
    }
    expect(() => JSON.parse(Buffer.from(ref.split('.')[1]!, 'base64url').toString('utf8'))).toThrow()
  })

  it('rejects tampered, cross-account, expired, evicted, and disposed Bot handles', async () => {
    let currentUserId = 7
    let now = 1_000
    let sequence = 0
    const handles = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000004',
      '00000000-0000-4000-8000-000000000005',
    ]
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'unused-secret' } } as StateStore,
      vi.fn(async () => new Response(JSON.stringify({ code: 200, data: { bots: [{
        bot_id: `bot-${String(sequence)}`, name: `Bot ${String(sequence)}`, provider: 'webhook', status: 'online',
      }] } }), { status: 200 })) as typeof fetch)
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const service = new BotService(runtime, source, {
      now: () => now, randomId: () => handles[sequence++]!, ttlMillis: 100, maxEntries: 2,
    })

    const first = (await service.listBots()).items[0]!.botRef
    await expect(service.openBotRef(first, 7)).resolves.toMatchObject({ version: 2, provider: 'webhook' })
    await expect(service.openBotRef(first.replace('arkme-bot-v2', 'arkme-contact-v1'), 7))
      .rejects.toMatchObject({ code: 'bot-ref-invalid' })
    await expect(service.openBotRef(`${first.slice(0, -1)}9`, 7)).rejects.toMatchObject({ code: 'bot-ref-expired' })
    currentUserId = 8
    await expect(service.openBotRef(first, 8)).rejects.toMatchObject({ code: 'bot-ref-account-mismatch' })
    currentUserId = 7
    now += 101
    await expect(service.openBotRef(first, 7)).rejects.toMatchObject({ code: 'bot-ref-expired' })

    const oldest = (await service.listBots()).items[0]!.botRef
    await service.listBots()
    await service.listBots()
    await expect(service.openBotRef(oldest, 7)).rejects.toMatchObject({ code: 'bot-ref-expired' })
    const retained = (await service.listBots()).items[0]!.botRef
    service.dispose()
    await expect(service.openBotRef(retained, 7)).rejects.toMatchObject({ code: 'bot-ref-expired' })
  })

  it('clears account handles without detaching the device OpenClaw provisioner', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'unused-secret' } } as StateStore,
      vi.fn(async () => new Response(JSON.stringify({ code: 200, data: { bots: [{
        bot_id: 'bot-clear', name: '清理 Bot', provider: 'openclaw', status: 'online',
      }] } }), { status: 200 })) as typeof fetch)
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const service = new BotService(runtime, source)
    const botRef = (await service.listBots()).items[0]!.botRef
    service.attachOpenClawProvisioner({} as never)

    service.clearAccountRefs()

    await expect(service.openBotRef(botRef, 42)).rejects.toMatchObject({ code: 'bot-ref-expired' })
    expect(() => { service.attachOpenClawProvisioner({} as never) }).toThrow('already attached')
  })
})

function createBotPreferenceFixture(rawBots: Array<Record<string, unknown>>) {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const runtime = new ServiceRuntime(
    config,
    sessions,
    { async uniqueCode() { return 'device-secret' } } as StateStore,
    vi.fn(async () => new Response(JSON.stringify({ code: 200, data: { bots: rawBots } }), { status: 200 })) as typeof fetch,
  )
  const source = new SourceService(runtime, new ProfileService(runtime), {
    async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
    recordItem() { return undefined },
  })
  return { service: new BotService(runtime, source), source }
}


it('restores a cached directory lookup after restart without resurrecting a live Bot handle or its old target', async () => {
  const oldOwner = createBotPreferenceFixture([{ bot_id: 'private-owner-id', name: 'Bot', provider: 'openclaw', status: 'online', subject_uid: 'old-subject' }]).service
  const original = (await oldOwner.listBots()).items[0]!
  const currentOwner = createBotPreferenceFixture([{ bot_id: 'private-owner-id', name: 'Bot', provider: 'openclaw', status: 'online', chat_session_uid: 'current-chat' }]).service
  const restored = (await currentOwner.restoreDirectoryBots([original], 42))[0]!
  await expect(currentOwner.openBotRef(original.botRef, 42)).rejects.toMatchObject({ code: 'bot-ref-expired' })
  expect(restored.botRef).toMatch(/^arkme-bot-directory-entry-v1\./)
  for (const part of restored.botRef.split('.')) expect(Buffer.from(part, 'base64url').toString()).not.toContain('private-owner-id')
  await expect(currentOwner.openBotRef(restored.botRef, 42)).resolves.toMatchObject({ botId: 'private-owner-id', target: { kind: 'chat', chatSessionUid: 'current-chat' } })
  await expect(currentOwner.openBotRef(restored.botRef + 'x', 42)).rejects.toMatchObject({ code: 'bot-ref-invalid' })
  await expect(currentOwner.openBotRef(restored.botRef, 43)).rejects.toMatchObject({ code: 'bot-ref-invalid' })
  const removedOwner = createBotPreferenceFixture([]).service
  await expect(removedOwner.openBotRef(restored.botRef, 42)).rejects.toMatchObject({ code: 'bot-ref-expired' })
})


it.each(['subject', 'chat'] as const)('recomputes cached %s Webhook send capability instead of restoring an old writable projection', async owner => {
  const service = createBotPreferenceFixture([{
    bot_id: 'webhook', name: 'Webhook', provider: 'webhook',
    ...(owner === 'subject' ? { subject_uid: 'subject-1' } : { chat_session_uid: 'chat-1' }),
  }]).service
  const bot = (await service.listBots()).items[0]!
  const cached = { ...bot, privateChatOutboundEnabled: true }
  const restored = (await service.restoreDirectoryBots([cached], 42))[0]!
  expect(restored.privateChatOutboundEnabled).toBe(false)
  expect(restored.directChatAvailable).toBe(true)
  expect(restored.conversationProjection).toBe(bot.conversationProjection)
  expect(cached.privateChatOutboundEnabled).toBe(true)
})


it.each(['subject', 'chat'] as const)('keeps cached %s OpenClaw writable and preserves its owner projection', async owner => {
  const service = createBotPreferenceFixture([{
    bot_id: 'openclaw', name: 'OpenClaw', provider: 'openclaw',
    ...(owner === 'subject' ? { subject_uid: 'subject-1' } : { chat_session_uid: 'chat-1' }),
  }]).service
  const bot = (await service.listBots()).items[0]!
  const restored = (await service.restoreDirectoryBots([bot], 42))[0]!
  expect(restored).toMatchObject({
    directChatAvailable: true, privateChatOutboundEnabled: true,
    conversationProjection: bot.conversationProjection,
  })
})

it.each(['openclaw', 'webhook'] as const)('does not enable a cached %s Bot with unavailable owner evidence', async provider => {
  const service = createBotPreferenceFixture([{ bot_id: 'unavailable', name: 'Bot', provider }]).service
  const bot = (await service.listBots()).items[0]!
  const restored = (await service.restoreDirectoryBots([{ ...bot, privateChatOutboundEnabled: true }], 42))[0]!
  expect(restored).toMatchObject({ directChatAvailable: false, privateChatOutboundEnabled: false, conversationProjection: 'none' })
})

it('forwards X-Chat-Access-Ref for delegated team group bot list/add/remove/mentionable calls and omits it for personal groups', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const seen: Array<{ url: string; accessRef: string | null }> = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const headers = new Headers(init?.headers)
    seen.push({ url, accessRef: headers.get('X-Chat-Access-Ref') })
    if (url.endsWith('/api/v1/bot/list')) {
      return new Response(JSON.stringify({ code: 200, data: { bots: [
        { bot_id: 'bot-1', name: '助手', provider: 'openclaw', status: 'online', chat_session_uid: 'chat-bot-1', created_at: 100 },
      ] } }), { status: 200 })
    }
    if (url.endsWith('/api/v1/bot/group/list')) {
      const installed = !seen.some(entry => entry.url.endsWith('/api/v1/bot/group/remove'))
      return new Response(JSON.stringify({ code: 200, data: {
        subject_title: '森果云纯团队群',
        can_current_user_add_bots: true,
        bots: [{ bot_id: 'bot-1', name: '助手', provider: 'openclaw', status: 'online', installed, can_manage: true, is_creator: true }],
      } }), { status: 200 })
    }
    if (url.endsWith('/api/v1/bot/group/add') || url.endsWith('/api/v1/bot/group/remove')) {
      return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
    }
    if (url.endsWith('/api/v1/chats/team-group/access')) {
      return new Response(JSON.stringify({ code: 200, data: {
        state: 'ready', access_kind: 'team_delegation', membership_policy: 'independent',
        representation: { team_id: '50', membership_kind: 'owner', membership_revision: 0, group_membership_uid: 'gm-50', group_membership_revision: 3, name: '森果云', jotmo_id: 'senguoyun' },
        has_personal_membership: false, visible_from_seq: 1,
      } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
  }) as typeof fetch
  const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl)
  const source = new SourceService(runtime, new ProfileService(runtime), {
    async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
    recordItem() { return undefined },
  })
  const service = new BotService(runtime, source)
  const botRef = (await service.listBots()).items[0]!.botRef

  const delegated = await source.sourceItem({
    version: 1, userId: 42, kind: 'group_chat', ownerRef: 'grp-team-50', displayName: '森果云纯团队群',
    conversationListActivityAtMillis: 1, unreadCount: 0, botGroupTarget: { kind: 'chat', chatSessionUid: 'grp-team-50' },
    groupDelegation: {
      accessRef: 'signed-team-50-ref', teamId: '50', membershipKind: 'owner', membershipRevision: 0,
      groupMembershipUid: 'gm-50', groupMembershipRevision: 3, visibleFromSeq: 1,
      workspace: { ref: 'team-ref', jotmoId: 'senguoyun' },
    },
  })
  const personal = await source.sourceItem({
    version: 1, userId: 42, kind: 'group_chat', ownerRef: 'grp-personal-1', displayName: '个人群',
    conversationListActivityAtMillis: 1, unreadCount: 0, botGroupTarget: { kind: 'chat', chatSessionUid: 'grp-personal-1' },
  })

  await service.listGroupBots(delegated.sourceRef)
  await service.addGroupBot(delegated.sourceRef, botRef)
  await service.removeGroupBot(delegated.sourceRef, botRef)
  await service.listMentionableGroupBots(await source.openSourceRef(delegated.sourceRef, 42), { userId: 42, accessToken: 'access', refreshToken: 'refresh' })

  const delegatedBotCalls = seen.filter(entry => entry.url.includes('/api/v1/bot/group/'))
  expect(delegatedBotCalls.length).toBeGreaterThanOrEqual(6)
  expect(delegatedBotCalls.every(entry => entry.accessRef === 'signed-team-50-ref')).toBe(true)

  seen.length = 0
  await service.listGroupBots(personal.sourceRef)
  expect(seen.filter(entry => entry.url.endsWith('/api/v1/bot/group/list'))).toEqual([
    { url: 'https://bot.test/api/v1/bot/group/list', accessRef: null },
  ])
})

it('confirms removal when another member bot disappears from group list and projects canManage', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const seen: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    seen.push(url)
    if (url.endsWith('/api/v1/bot/group/list')) {
      const removed = seen.some(entry => entry.endsWith('/api/v1/bot/group/remove'))
      return new Response(JSON.stringify({ code: 200, data: {
        subject_title: '森果云纯团队群',
        can_current_user_add_bots: true,
        bots: removed ? [] : [
          { bot_id: 'other-bot', name: '他人助手', provider: 'webhook', status: 'online', installed: true, can_manage: true, is_creator: false },
        ],
      } }), { status: 200 })
    }
    if (url.endsWith('/api/v1/bot/group/remove')) {
      return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
    }
    if (url.endsWith('/api/v1/chats/team-group/access')) {
      return new Response(JSON.stringify({ code: 200, data: {
        state: 'ready', access_kind: 'team_delegation', membership_policy: 'independent',
        representation: { team_id: '50', membership_kind: 'owner', membership_revision: 0, group_membership_uid: 'gm-50', group_membership_revision: 3, name: '森果云', jotmo_id: 'senguoyun' },
        has_personal_membership: false, visible_from_seq: 1,
      } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
  }) as typeof fetch
  const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl)
  const source = new SourceService(runtime, new ProfileService(runtime), {
    async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
    recordItem() { return undefined },
  })
  const service = new BotService(runtime, source)
  const delegated = await source.sourceItem({
    version: 1, userId: 42, kind: 'group_chat', ownerRef: 'grp-team-50', displayName: '森果云纯团队群',
    conversationListActivityAtMillis: 1, unreadCount: 0, botGroupTarget: { kind: 'chat', chatSessionUid: 'grp-team-50' },
    groupDelegation: {
      accessRef: 'signed-team-50-ref', teamId: '50', membershipKind: 'owner', membershipRevision: 0,
      groupMembershipUid: 'gm-50', groupMembershipRevision: 3, visibleFromSeq: 1,
      workspace: { ref: 'team-ref', jotmoId: 'senguoyun' },
    },
  })
  const list = await service.listGroupBots(delegated.sourceRef)
  expect(list.items[0]?.canManage).toBe(true)
  const result = await service.removeGroupBot(delegated.sourceRef, list.items[0]!.botRef)
  expect(result.installed).toBe(false)
})
