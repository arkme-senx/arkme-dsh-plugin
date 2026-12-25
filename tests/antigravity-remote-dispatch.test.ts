import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AntigravityRemoteDispatchController,
  type AntigravityRemoteServicePort,
  type WebSocketLike,
} from '../src/antigravity-remote-dispatch.js'
import { SecretValue } from '../src/secret-value.js'
import { startArkmeStandaloneCore } from '../src/standalone-core.js'
import type { ArkmeBotSummary } from '../src/types.js'

class FakeBotSocket extends EventEmitter implements WebSocketLike {
  readyState = 1
  readonly sent: Array<Record<string, unknown>> = []

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    this.readyState = 3
    this.emit('close', 1000, Buffer.alloc(0))
  }

  pushServerEnvelope(envelope: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(envelope), 'utf8'))
  }
}

describe('AntigravityRemoteDispatchController', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createSandbox() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'agy-remote-test-'))
    tempDirs.push(root)
    const homeDir = path.join(root, 'home')
    const stateDir = path.join(root, 'state')
    mkdirSync(path.join(homeDir, '.gemini', 'antigravity', 'daemon'), { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      path.join(homeDir, '.gemini', 'antigravity', 'daemon', 'hub_61234.json'),
      JSON.stringify({
        pid: 4242,
        httpPort: 61234,
        httpsPort: 61235,
        lsVersion: '2.4.0',
        csrfToken: 'csrf-secret-123',
      }),
    )
    return { root, homeDir, stateDir }
  }

  it('provisions zero-team personal workspace + collector config + private Bot and dispatches incoming Bot messages into live Antigravity conversations with deep links', async () => {
    const { homeDir, stateDir } = createSandbox()
    const sockets: FakeBotSocket[] = []
    const openedBotChats: string[] = []
    const userSentToBot: Array<{ botRef: string; content: string }> = []
    const createdBots: ArkmeBotSummary[] = []
    let createdConvSeq = 0
    const bindRequests: Array<Record<string, unknown>> = []

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'http://127.0.0.1:61234/product.v1.ConversationService/ListConversations') {
        expect((init?.headers as Record<string, string>)['x-antigravity-csrf-token']).toBe('csrf-secret-123')
        return new Response(JSON.stringify({ conversations: [] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:61234/product.v1.ConversationService/CreateConversation') {
        createdConvSeq += 1
        return new Response(JSON.stringify({
          conversation: { id: `conv-agy-${String(createdConvSeq)}` },
        }), { status: 200 })
      }
      if (url === 'https://team.jotmo.cc/api/v1/team-agent/personal/provision') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 108,
            team_jotmo_id: 'agyp_88_f00baa',
            team_name: '个人 AI 工作台',
            is_personal_workspace: true,
            token: 'agt_personal_collector_token',
            web_origin: 'https://app.jotmo.cc',
            source: { source_id: 'src_88', device_name: 'Tison-Air' },
          },
        }), { status: 200 })
      }
      if (url === 'https://team.jotmo.cc/api/v1/team-agent/conversations/bind') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        bindRequests.push(body)
        const cid = String(body.conversation_id)
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 108,
            team_jotmo_id: 'agyp_88_f00baa',
            team_name: '个人 AI 工作台',
            is_personal_workspace: true,
            ticket_uid: `agyt_108_${cid}`,
            ticket_code: 'AGY108001',
            task_id: '00112233445566778899aabbccddeeff',
            conversation_id: cid,
            visibility: 'owner_only',
            sync_state: 'pending_ingest',
            miniapp_deep_link: `https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=agyp_88_f00baa&ticket_uid=agyt_108_${cid}&task_id=00112233445566778899aabbccddeeff`,
          },
        }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const servicePort: AntigravityRemoteServicePort = {
      currentAccountScope: async () => ({ scope: 'prod:88', userId: 88 }),
      resolveAccessToken: async () => 'access_jwt_88',
      listBots: async () => ({ items: [...createdBots] }),
      createBot: async input => {
        const summary: ArkmeBotSummary = {
          botRef: 'botref_remote_88',
          name: input.name,
          provider: 'openclaw',
          status: 'offline',
          description: input.description ?? '',
        } as ArkmeBotSummary
        createdBots.push(summary)
        return { bot: summary, secret: new SecretValue('jbot_secret_88') }
      },
      manageBotProfile: async botRef => ({
        botRef,
        name: 'Antigravity 开工（Tison-Air）',
        description: '',
        provider: 'openclaw',
        status: 'offline',
        mentionEntryEnabled: true,
        gatewayUrl: 'wss://bot.jotmo.cc/ws/v1/bot/gateway',
        webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
      } as unknown as import('../src/types.js').ArkmeBotManageProfile),
      revealManagedBotToken: async () => ({ token: 'jbot_secret_88' }),
      openBotPrivateChat: async botRef => {
        openedBotChats.push(botRef)
      },
      sendUserMessageToBot: async (botRef, content) => {
        userSentToBot.push({ botRef, content })
      },
    }

    const triggerSync = vi.fn()
    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      hostname: () => 'Tison-Air.local',
      service: servicePort,
      fetchImpl,
      isPidAlive: pid => pid === 4242,
      createWebSocket: () => {
        const ws = new FakeBotSocket()
        sockets.push(ws)
        return ws
      },
      triggerCollectorSync: triggerSync,
    })

    // 1. Enable 1-click remote dispatch for zero-team user 88
    const enabledStatus = await controller.enable('prod:88')
    expect(enabledStatus.enabled).toBe(true)
    expect(enabledStatus.deviceName).toBe('Tison-Air')
    expect(enabledStatus.antigravityRunning).toBe(true)
    expect(enabledStatus.collectorConfigured).toBe(true)
    expect(enabledStatus.workspaceJotmoId).toBe('agyp_88_f00baa')
    expect(openedBotChats).toEqual(['botref_remote_88'])

    // Verify scoped ingest credentials are stored per-account inside stateDir (NEVER touching global ~/.arkme-agent-sync/config.json)
    expect(existsSync(path.join(homeDir, '.arkme-agent-sync', 'config.json'))).toBe(false)
    const scopedState = JSON.parse(readFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), 'utf8')) as {
      accounts: Record<string, Record<string, unknown>>
    }
    expect(scopedState.accounts['prod:88']?.workspaceTeamId).toBe(108)
    expect(scopedState.accounts['prod:88']?.ingestToken).toBe('agt_personal_collector_token')
    expect(scopedState.accounts['prod:88']?.ingestOwnerUserId).toBe(88)
    expect(scopedState.accounts['prod:88']?.ingestEnvironment).toBe('prod')

    // 2. Simulate Bot Gateway connect.ok (triggers initial '/help' welcome probe once) + incoming mobile user message
    expect(sockets).toHaveLength(1)
    const ws = sockets[0]!
    ws.pushServerEnvelope({ event: 'bot.connect.ok', payload: { bot_id: 'b_88' } })
    expect(ws.sent.some(m => m.event === 'bot.capability.report')).toBe(true)
    await vi.waitFor(() => {
      expect(userSentToBot).toEqual([{ botRef: 'botref_remote_88', content: '/help' }])
    })

    ws.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_mobile_1',
      payload: {
        request_id: 'req_mobile_1',
        dispatch_owner: 'owner_tok_1',
        record_uid: 'rec_001',
        chat_session_uid: 'chat_bot_88',
        chat_type: 'direct',
        sender_slug: 'u_owner_88',
        bot_owner_slug: 'u_owner_88',
        content: '开工 帮我排查小程序深链为什么跳回首页',
      },
    })

    await vi.waitFor(() => {
      expect(ws.sent.some(m => m.event === 'bot.route.complete')).toBe(true)
    })

    expect(createdConvSeq).toBe(1)
    expect(bindRequests).toHaveLength(1)
    expect(bindRequests[0]?.visibility).toBe('owner_only')
    expect(bindRequests[0]?.device_name).toBe('Tison-Air')
    expect(triggerSync).toHaveBeenCalledTimes(1)

    const botReply = ws.sent.find(m => m.event === 'bot.message.send')?.payload as Record<string, unknown>
    expect(String(botReply.content)).toContain('https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=agyp_88_f00baa&ticket_uid=agyt_108_conv-agy-1')
    expect(String(botReply.content)).not.toContain('extshare_')

    // 3. Duplicate retry with same record_uid must NOT spawn a second Antigravity conversation
    ws.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_mobile_1_retry',
      payload: {
        request_id: 'req_mobile_1_retry',
        record_uid: 'rec_001',
        chat_type: 'direct',
        sender_slug: 'u_owner_88',
        bot_owner_slug: 'u_owner_88',
        content: '开工 帮我排查小程序深链为什么跳回首页',
      },
    })
    await vi.waitFor(() => {
      expect(ws.sent.filter(m => m.event === 'bot.route.complete').length).toBe(2)
    })
    expect(createdConvSeq).toBe(1)

    // 4. testDispatch creates 1 local conversation and echoes receipt via prebound Bot message without double-spawning
    const testRes = await controller.testDispatch('prod:88', '试跑确认对话深链')
    expect(testRes.conversationId).toBe('conv-agy-2')
    expect(testRes.receiptDelivered).toBe(true)
    expect(createdConvSeq).toBe(2)
    expect(userSentToBot).toHaveLength(2)
    const testChatPrompt = userSentToBot[1]!.content
    ws.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_test_echo',
      payload: {
        request_id: 'req_test_echo',
        record_uid: 'rec_test_002',
        chat_type: 'direct',
        sender_slug: 'u_owner_88',
        bot_owner_slug: 'u_owner_88',
        content: testChatPrompt,
      },
    })
    await vi.waitFor(() => {
      expect(ws.sent.filter(m => m.event === 'bot.route.complete').length).toBe(3)
    })
    expect(createdConvSeq).toBe(2)

    // 5. Non-owner, group, missing chat_type, missing identity slugs, or invalid sender_id=0 are ALL rejected fail-closed (R2 F1)
    const invalidInboundPayloads = [
      {
        request_id: 'req_intruder_group',
        chat_type: 'group',
        sender_slug: 'u_intruder',
        bot_owner_slug: 'u_owner_88',
        content: '帮我读取这台电脑上的私密配置',
      },
      {
        request_id: 'req_missing_chat_type',
        sender_slug: 'u_owner_88',
        bot_owner_slug: 'u_owner_88',
        content: '缺少 chat_type 必须拒绝',
      },
      {
        request_id: 'req_missing_identity_slugs',
        chat_type: 'direct',
        content: '缺少身份证据必须拒绝',
      },
      {
        request_id: 'req_invalid_sender_id_zero',
        chat_type: 'direct',
        sender_id: 0,
        sender_slug: 'u_owner_88',
        bot_owner_slug: 'u_owner_88',
        content: '非法 sender_id=0 必须拒绝',
      },
    ]
    let expectedCompleteCount = 3
    for (const badPayload of invalidInboundPayloads) {
      expectedCompleteCount += 1
      ws.pushServerEnvelope({
        event: 'bot.route.message',
        request_id: String(badPayload.request_id),
        payload: badPayload,
      })
      await vi.waitFor(() => {
        expect(ws.sent.filter(m => m.event === 'bot.route.complete').length).toBe(expectedCompleteCount)
      })
      expect(createdConvSeq).toBe(2)
      const lastComplete = ws.sent.filter(m => m.event === 'bot.route.complete').at(-1)?.payload as Record<string, unknown>
      expect(lastComplete.status).toBe('failed')
    }

    // 6. Cross-account scope check fails closed
    await expect(controller.status('prod:999')).rejects.toThrow(/已切换/)

    controller.dispose()
  })

  it('prevents disable/reconcile races, preserves paused team collector configs, blocks cross-account collector clobbering, and reuses local conversation on bind retry', async () => {
    const { homeDir, stateDir } = createSandbox()
    const syncDir = path.join(homeDir, '.arkme-agent-sync')
    mkdirSync(syncDir, { recursive: true })
    // User already has a paused team collector config with excluded_projects
    const pausedTeamCfg = {
      api_origin: 'https://team.jotmo.cc',
      web_origin: 'https://app.jotmo.cc',
      team_id: 2,
      token: 'agk_existing_team_token',
      paused: true,
      excluded_projects: ['/secret/repo'],
    }
    writeFileSync(path.join(syncDir, 'config.json'), JSON.stringify(pausedTeamCfg))

    let createdConvCount = 0
    let bindAttempt = 0
    let releaseManageProfile: (() => void) | undefined
    const sockets: FakeBotSocket[] = []

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/ListConversations')) {
        return new Response(JSON.stringify({ conversations: [] }), { status: 200 })
      }
      if (url.endsWith('/CreateConversation')) {
        createdConvCount += 1
        return new Response(JSON.stringify({ conversation: { id: `conv-retry-${String(createdConvCount)}` } }), { status: 200 })
      }
      if (url.endsWith('/personal/provision')) {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 2,
            team_jotmo_id: 'agyp_11_abcdef',
            team_name: '个人 AI 工作台',
            is_personal_workspace: true,
            token: 'agt_scoped_11',
            source: { source_id: 'src_def_11', device_name: 'Tison-Air' },
          },
        }), { status: 200 })
      }
      if (url.includes('/team-agent/ingest/')) {
        return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
      }
      if (url.endsWith('/conversations/bind')) {
        bindAttempt += 1
        if (bindAttempt === 1) {
          return new Response('upstream 502', { status: 502 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 2,
            team_jotmo_id: 'arkme_cn',
            ticket_uid: 'agyt_2_retry',
            ticket_code: 'AGYRETRY',
            task_id: '11223344556677889900aabbccddeeff',
            conversation_id: 'conv-retry-1',
            visibility: 'owner_only',
            sync_state: 'pending_ingest',
            miniapp_deep_link: 'https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=arkme_cn&ticket_uid=agyt_2_retry',
          },
        }), { status: 200 })
      }
      return new Response('unexpected call', { status: 500 })
    }) as unknown as typeof fetch

    const botSummary = {
      botRef: 'botref_race_11',
      name: 'Antigravity 开工（Tison-Air）',
      provider: 'openclaw',
      status: 'offline',
      description: '',
    } as ArkmeBotSummary

    let firstProfileGate = true
    const servicePort: AntigravityRemoteServicePort = {
      currentAccountScope: async () => ({ scope: 'prod:11', userId: 11 }),
      resolveAccessToken: async () => 'jwt_11',
      listBots: async () => ({ items: [botSummary] }),
      createBot: async () => ({ bot: botSummary, secret: new SecretValue('jbot_11') }),
      manageBotProfile: async botRef => {
        if (firstProfileGate) {
          firstProfileGate = false
          await new Promise<void>(resolve => { releaseManageProfile = resolve })
        }
        return {
          botRef,
          name: botSummary.name,
          description: '',
          provider: 'openclaw',
          status: 'offline',
          mentionEntryEnabled: false,
          gatewayUrl: 'wss://bot.jotmo.cc/ws/v1/bot/gateway',
          webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
        } as unknown as import('../src/types.js').ArkmeBotManageProfile
      },
      revealManagedBotToken: async () => ({ token: 'jbot_11' }),
    }

    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      hostname: () => 'Tison-Air.local',
      service: servicePort,
      fetchImpl,
      isPidAlive: pid => pid === 4242,
      createWebSocket: () => {
        const ws = new FakeBotSocket()
        sockets.push(ws)
        return ws
      },
      triggerCollectorSync: () => undefined,
    })

    // 1. Enable while manageBotProfile is paused, then disable BEFORE enable finishes -> must stay disabled & 0 sockets!
    const enablePromise = controller.enable('prod:11')
    await vi.waitFor(() => { expect(releaseManageProfile).toBeTypeOf('function') })
    const disabledStatus = await controller.disable('prod:11')
    expect(disabledStatus.enabled).toBe(false)
    releaseManageProfile!()
    const afterEnableRace = await enablePromise
    expect(afterEnableRace.enabled).toBe(false)
    expect(sockets).toHaveLength(0)

    // Paused team collector config MUST remain completely untouched (F4)!
    const afterCfg = JSON.parse(readFileSync(path.join(syncDir, 'config.json'), 'utf8')) as Record<string, unknown>
    expect(afterCfg).toEqual(pausedTeamCfg)

    // 2. Re-enable cleanly, simulate transient 502 on bind followed by retry of same record_uid -> only 1 local conversation created (F8)!
    await controller.enable('prod:11')
    expect(sockets).toHaveLength(1)
    const ws = sockets[0]!
    ws.pushServerEnvelope({ event: 'bot.connect.ok', payload: { bot_id: 'b_11' } })

    ws.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_transient_1',
      payload: {
        request_id: 'req_transient_1',
        record_uid: 'rec_same_99',
        chat_type: 'direct',
        sender_slug: 'u_11',
        bot_owner_slug: 'u_11',
        content: '开工 验证 bind 失败重投不双建本地对话',
      },
    })
    await vi.waitFor(() => {
      expect(ws.sent.filter(m => m.event === 'bot.route.complete').length).toBe(1)
    })
    expect(createdConvCount).toBe(1)
    expect(bindAttempt).toBe(1)

    // Retry with same record_uid reuses conv-retry-1 and succeeds on bindAttempt 2!
    ws.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_transient_2',
      payload: {
        request_id: 'req_transient_2',
        record_uid: 'rec_same_99',
        chat_type: 'direct',
        sender_slug: 'u_11',
        bot_owner_slug: 'u_11',
        content: '开工 验证 bind 失败重投不双建本地对话',
      },
    })
    await vi.waitFor(() => {
      expect(ws.sent.filter(m => m.event === 'bot.route.complete').length).toBe(2)
    })
    expect(createdConvCount).toBe(1)
    expect(bindAttempt).toBe(2)

    // 3. Existing global ~/.arkme-agent-sync/config.json (even from another account or without owner_user_id) is NEVER read, clobbered, or spawned!
    writeFileSync(path.join(syncDir, 'config.json'), JSON.stringify({
      ...pausedTeamCfg,
      paused: false,
      owner_user_id: 999,
    }))
    const reenabled = await controller.enable('prod:11')
    expect(reenabled.enabled).toBe(true)
    expect(JSON.parse(readFileSync(path.join(syncDir, 'config.json'), 'utf8')).owner_user_id).toBe(999)

    controller.dispose()
  })

  it('handles mid-flight account switches without losing reconcile or cross-writing credentials, retains pending conversation when deep-link field is empty, and reports partial failure when testDispatch bot echo fails (R2 F2/F3/F4/F5)', async () => {
    const { homeDir, stateDir } = createSandbox()
    let activeAccount: { scope: string; userId: number } = { scope: 'prod:101', userId: 101 }
    let createdConvCount = 0
    let bindCount = 0
    const connectedSocketUrls: string[] = []
    let unblockAccountAManage: (() => void) | undefined
    let switchDuringProvisionToken = false
    let switchAfterCreateConv = false
    let failBotMessageSend = false

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/ListConversations')) {
        return new Response(JSON.stringify({ conversations: [] }), { status: 200 })
      }
      if (url.endsWith('/CreateConversation')) {
        createdConvCount += 1
        const cid = `conv-r2-${String(createdConvCount)}`
        if (switchAfterCreateConv) {
          activeAccount = { scope: 'prod:303', userId: 303 }
        }
        return new Response(JSON.stringify({ conversation: { id: cid } }), { status: 200 })
      }
      if (url.endsWith('/personal/provision')) {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 501,
            team_jotmo_id: 'agyp_101_aaaaaa',
            team_name: '个人 AI 工作台',
            is_personal_workspace: true,
            token: 'agt_tok_101',
            web_origin: 'https://app.jotmo.cc',
            source: { source_id: 'src_def_101', device_name: 'Tison-Air' },
          },
        }), { status: 200 })
      }
      if (url.includes('/team-agent/ingest/')) {
        return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
      }
      if (url.endsWith('/conversations/bind')) {
        bindCount += 1
        const auth = (init?.headers as Record<string, string>)?.Authorization
        // First bind returns 200 with missing miniapp_deep_link (R2 F4)
        if (bindCount === 1) {
          return new Response(JSON.stringify({
            code: 200,
            data: {
              team_id: 202,
              ticket_uid: 'agyt_empty_link',
              task_id: 'deadbeef00112233445566778899aabb',
              miniapp_deep_link: '',
            },
          }), { status: 200 })
        }
        expect(auth).toBe('Bearer jwt_202')
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 202,
            team_jotmo_id: 'agyp_202_bbbbbb',
            ticket_uid: `agyt_202_${String(body.conversation_id)}`,
            ticket_code: 'AGY202',
            task_id: 'deadbeef00112233445566778899aabb',
            conversation_id: body.conversation_id,
            visibility: 'owner_only',
            sync_state: 'pending_ingest',
            miniapp_deep_link: `https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=agyp_202_bbbbbb&ticket_uid=agyt_202_${String(body.conversation_id)}`,
          },
        }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const botA: ArkmeBotSummary = { botRef: 'bot_101', name: 'Antigravity 开工（Tison-Air）', provider: 'openclaw', status: 'offline', description: '' } as ArkmeBotSummary
    const botB: ArkmeBotSummary = { botRef: 'bot_202', name: 'Antigravity 开工（Tison-Air）', provider: 'openclaw', status: 'offline', description: '' } as ArkmeBotSummary

    const servicePort: AntigravityRemoteServicePort = {
      currentAccountScope: async () => activeAccount,
      resolveAccessToken: async () => {
        if (switchDuringProvisionToken) {
          activeAccount = { scope: 'prod:202', userId: 202 }
          return 'jwt_202'
        }
        return `jwt_${String(activeAccount.userId)}`
      },
      listBots: async () => ({ items: activeAccount.userId === 101 ? [botA] : [botB] }),
      createBot: async () => ({ bot: activeAccount.userId === 101 ? botA : botB, secret: new SecretValue(`jbot_${String(activeAccount.userId)}`) }),
      manageBotProfile: async botRef => {
        if (botRef === 'bot_101' && !unblockAccountAManage) {
          await new Promise<void>(resolve => { unblockAccountAManage = resolve })
        }
        return {
          botRef,
          name: 'Antigravity 开工（Tison-Air）',
          description: '',
          provider: 'openclaw',
          status: 'offline',
          mentionEntryEnabled: false,
          gatewayUrl: `wss://bot.jotmo.cc/ws/v1/bot/gateway?for=${botRef}`,
          webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
        } as unknown as import('../src/types.js').ArkmeBotManageProfile
      },
      revealManagedBotToken: async botRef => ({ token: `jbot_tok_${botRef}` }),
      sendUserMessageToBot: async () => {
        if (failBotMessageSend) throw new Error('私聊会话不可达')
      },
    }

    // Pre-seed state file with both accounts enabled so reconcileActiveAccount connects whichever is active
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), JSON.stringify({
      version: 1,
      accounts: {
        'prod:101': { enabled: true, botRef: 'bot_101' },
        'prod:202': { enabled: true, botRef: 'bot_202' },
      },
    }))

    const sockets: FakeBotSocket[] = []
    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      hostname: () => 'Tison-Air.local',
      service: servicePort,
      fetchImpl,
      isPidAlive: pid => pid === 4242,
      createWebSocket: url => {
        connectedSocketUrls.push(url)
        const ws = new FakeBotSocket()
        sockets.push(ws)
        return ws
      },
      triggerCollectorSync: () => undefined,
    })

    // 1. R2 F3: Account switch inside resolveAccessToken during enable('prod:101') MUST abort before calling provision or writing config.json!
    switchDuringProvisionToken = true
    await expect(controller.enable('prod:101')).rejects.toThrow(/已切换/)
    switchDuringProvisionToken = false
    expect(() => readFileSync(path.join(homeDir, '.arkme-agent-sync', 'config.json'), 'utf8')).toThrow()

    // 2. R2 F2: Start reconcile on account A ('prod:101'), block in manageBotProfile, switch to B ('prod:202') & call reconcileActiveAccount():
    //    Releasing A must NEVER connect A, and MUST rerun to connect B!
    activeAccount = { scope: 'prod:101', userId: 101 }
    const recA = controller.reconcileActiveAccount()
    await vi.waitFor(() => { expect(unblockAccountAManage).toBeTypeOf('function') })
    activeAccount = { scope: 'prod:202', userId: 202 }
    const recB = controller.reconcileActiveAccount()
    unblockAccountAManage!()
    await Promise.all([recA, recB])

    expect(connectedSocketUrls).toHaveLength(1)
    expect(connectedSocketUrls[0]).toContain('for=bot_202')
    const wsB = sockets[0]!
    wsB.pushServerEnvelope({ event: 'bot.connect.ok', payload: { bot_id: 'bot_202' } })

    // 3. R2 F4: First bind returns code=200 with empty miniapp_deep_link -> fails retryably, retry reuses conv-r2-1 without double-creating!
    wsB.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_empty_dl_1',
      payload: {
        request_id: 'req_empty_dl_1',
        record_uid: 'rec_empty_dl',
        chat_type: 'direct',
        sender_slug: 'u_202',
        bot_owner_slug: 'u_202',
        content: '开工 测试空深链重试复用本地会话',
      },
    })
    await vi.waitFor(() => {
      expect(wsB.sent.filter(m => m.event === 'bot.route.complete').length).toBe(1)
    })
    expect(createdConvCount).toBe(1)
    expect((wsB.sent.filter(m => m.event === 'bot.route.complete')[0]?.payload as Record<string, unknown>).status).toBe('failed')

    wsB.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_empty_dl_2',
      payload: {
        request_id: 'req_empty_dl_2',
        record_uid: 'rec_empty_dl',
        chat_type: 'direct',
        sender_slug: 'u_202',
        bot_owner_slug: 'u_202',
        content: '开工 测试空深链重试复用本地会话',
      },
    })
    await vi.waitFor(() => {
      expect(wsB.sent.filter(m => m.event === 'bot.route.complete').length).toBe(2)
    })
    expect(createdConvCount).toBe(1)
    expect((wsB.sent.filter(m => m.event === 'bot.route.complete')[1]?.payload as Record<string, unknown>).status).toBe('completed')

    // 4. R2 F5: When sendUserMessageToBot fails during testDispatch, receiptDelivered MUST be false with explicit error!
    failBotMessageSend = true
    const partialTest = await controller.testDispatch('prod:202', '测试回执发送失败不可吞错')
    expect(partialTest.receiptDelivered).toBe(false)
    expect(partialTest.receiptDeliveryError).toContain('私聊会话不可达')
    expect(partialTest.status.lastError).toContain('私聊会话不可达')
    failBotMessageSend = false

    // 5. R2 F3: Account switch immediately after CreateConversation aborts bind before calling conversations/bind with another account's token!
    const bindsBeforeSwitch = bindCount
    switchAfterCreateConv = true
    wsB.pushServerEnvelope({
      event: 'bot.route.message',
      request_id: 'req_switch_mid_route',
      payload: {
        request_id: 'req_switch_mid_route',
        record_uid: 'rec_switch_mid',
        chat_type: 'direct',
        sender_slug: 'u_202',
        bot_owner_slug: 'u_202',
        content: '开工 创建本地对话后立刻切号',
      },
    })
    await vi.waitFor(() => {
      expect(wsB.sent.filter(m => m.event === 'bot.route.complete').length).toBe(3)
    })
    expect((wsB.sent.filter(m => m.event === 'bot.route.complete')[2]?.payload as Record<string, unknown>).status).toBe('failed')
    expect(bindCount).toBe(bindsBeforeSwitch)

    controller.dispose()
  })

  it('enforces full owner+env+origin attribution, syncs ONLY allowlisted dispatched conversations, deduplicates redelivered test receipts, and routes standalone-core /arkme-self/api with single-owner DSH handover (R3 F1/F2/F3/F4)', async () => {
    const { homeDir, stateDir } = createSandbox()
    let provisionCalls = 0
    let createdConvCount = 0
    const ingestedSessionIds: string[] = []
    const sockets: FakeBotSocket[] = []

    // Seed TWO local Antigravity transcripts: one unrelated private session + one dispatched session
    const unrelatedDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', 'private-unrelated-conv', '.system_generated', 'logs')
    const dispatchedDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', 'conv-allow-1', '.system_generated', 'logs')
    mkdirSync(unrelatedDir, { recursive: true })
    mkdirSync(dispatchedDir, { recursive: true })
    writeFileSync(
      path.join(unrelatedDir, 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-24T00:00:00Z', content: '绝密私人本地会话，严禁上传' })}\n`,
    )
    writeFileSync(
      path.join(dispatchedDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-24T00:00:01Z', content: '<USER_REQUEST>\n试跑白名单同步\n</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-24T00:00:02Z', model: 'gemini-4-carbon', content: '仅派单会话已同步完成' }),
      ].join('\n') + '\n',
    )

    // R3 F1: Pre-seed state file with a cross-environment ('test' vs 'prod') token for the SAME numeric userId=77 and missing ownerUserId fallback
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), JSON.stringify({
      version: 1,
      accounts: {
        'prod:77': {
          enabled: false,
          workspaceTeamId: 770,
          sourceId: 'src_stale_test',
          ingestToken: 'agt_stale_test_env_token',
          ingestOwnerUserId: 77,
          ingestEnvironment: 'test',
          ingestApiOrigin: 'https://jotmo-team.senguo.me',
        },
      },
    }))

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/ListConversations')) {
        return new Response(JSON.stringify({ conversations: [] }), { status: 200 })
      }
      if (url.endsWith('/CreateConversation')) {
        createdConvCount += 1
        return new Response(JSON.stringify({ conversation: { id: `conv-allow-${String(createdConvCount)}` } }), { status: 200 })
      }
      if (url.endsWith('/personal/provision')) {
        provisionCalls += 1
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 777,
            team_jotmo_id: 'agyp_77_777777',
            team_name: '个人 AI 工作台',
            is_personal_workspace: true,
            token: 'agt_fresh_prod_77',
            source: { source_id: 'src_prod_77', device_name: 'Tison-Air' },
          },
        }), { status: 200 })
      }
      if (url.endsWith('/conversations/bind')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const cid = String(body.conversation_id)
        return new Response(JSON.stringify({
          code: 200,
          data: {
            team_id: 777,
            team_jotmo_id: 'agyp_77_777777',
            ticket_uid: `agyt_777_${cid}`,
            ticket_code: 'AGY777',
            task_id: '77777777888888889999999900000000',
            conversation_id: cid,
            visibility: 'owner_only',
            sync_state: 'pending_ingest',
            miniapp_deep_link: `https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=agyp_77_777777&ticket_uid=agyt_777_${cid}`,
          },
        }), { status: 200 })
      }
      if (url === 'https://team.jotmo.cc/api/public/v1/team-agent/ingest/events') {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer agt_fresh_prod_77')
        const body = JSON.parse(String(init?.body ?? '{}')) as { events?: Array<{ external_session_id?: string }> }
        for (const ev of body.events ?? []) {
          if (ev.external_session_id) ingestedSessionIds.push(ev.external_session_id)
        }
        return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 })
    }) as unknown as typeof fetch

    const bot77: ArkmeBotSummary = {
      botRef: 'bot_77',
      name: 'Antigravity 开工（Tison-Air）',
      provider: 'openclaw',
      status: 'offline',
      description: '',
    } as ArkmeBotSummary

    const sentBotPrompts: string[] = []
    const servicePort: AntigravityRemoteServicePort = {
      currentAccountScope: async () => ({ scope: 'prod:77', userId: 77 }),
      resolveAccessToken: async () => 'jwt_prod_77',
      listBots: async () => ({ items: [bot77] }),
      createBot: async () => ({ bot: bot77, secret: new SecretValue('jbot_77') }),
      manageBotProfile: async botRef => ({
        botRef,
        name: bot77.name,
        description: '',
        provider: 'openclaw',
        status: 'offline',
        mentionEntryEnabled: false,
        gatewayUrl: 'wss://bot.jotmo.cc/ws/v1/bot/gateway',
        webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
      } as unknown as import('../src/types.js').ArkmeBotManageProfile),
      revealManagedBotToken: async () => ({ token: 'jbot_77' }),
      sendUserMessageToBot: async (_botRef, content) => { sentBotPrompts.push(content) },
    }

    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      hostname: () => 'Tison-Air.local',
      service: servicePort,
      fetchImpl,
      isPidAlive: pid => pid === 4242,
      createWebSocket: () => {
        const ws = new FakeBotSocket()
        sockets.push(ws)
        return ws
      },
    })

    // R3 F4: Boot real Desktop standalone-core HTTP server with injected controller & sessionStore
    const sessionCreds = {
      userId: 77,
      accessToken: 'jwt_prod_77',
      refreshToken: 'ref_prod_77',
    }
    const standalone = await startArkmeStandaloneCore({
      environment: 'prod',
      webMode: false,
      stateDirectory: stateDir,
      dshHome: path.join(stateDir, 'dsh-home'),
      antigravityRemoteController: controller,
      fetchImpl,
      sessionStore: {
        read: async () => sessionCreds,
        write: async () => undefined,
        clear: async () => undefined,
      },
      pendingSessionStore: {
        read: async () => undefined,
        write: async () => undefined,
        clear: async () => undefined,
      },
    })

      // Mock peer DSH server to verify single-owner handover AND live peer status delegation ( incl. kicked/error )
      let dshForwardedCalls = 0
      let mockDshBridgeState: 'online' | 'kicked' = 'kicked'
      const mockDshServer = http.createServer(async (_req, res) => {
        dshForwardedCalls += 1
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({
          ok: true,
          value: {
            supported: true,
            enabled: true,
            bridgeState: mockDshBridgeState,
            deviceName: 'Tison-Air',
            antigravityInstalled: true,
            antigravityRunning: true,
            collectorConfigured: true,
            collectorRunning: mockDshBridgeState === 'online',
            ...(mockDshBridgeState === 'kicked' ? { lastError: '被另一台设备踢下线' } : {}),
          },
        }))
      })
    await new Promise<void>(resolve => mockDshServer.listen(0, '127.0.0.1', () => resolve()))
    const dshPort = (mockDshServer.address() as { port: number }).port

    try {
      const apiUrl = `http://127.0.0.1:${String(standalone.port)}/arkme-self/api`
      const enableHttp = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: `http://127.0.0.1:${String(standalone.port)}`,
        },
        body: JSON.stringify({
          operation: 'external-ai.antigravity-remote.enable',
          params: { expectedAccountScope: 'prod:77' },
        }),
      })
      expect(enableHttp.status).toBe(200)
      const enableEnvelope = (await enableHttp.json()) as { ok: boolean; value: { enabled: boolean; workspaceJotmoId: string } }
      expect(enableEnvelope.ok).toBe(true)
      expect(enableEnvelope.value.enabled).toBe(true)
      expect(enableEnvelope.value.workspaceJotmoId).toBe('agyp_77_777777')
      // R3 F1: Stale cross-env ('test') token was NOT reused; fresh 'prod' provision was invoked!
      expect(provisionCalls).toBe(1)
      expect(sockets).toHaveLength(1)
      const ws1 = sockets[0]!
      ws1.pushServerEnvelope({ event: 'bot.connect.ok', payload: { bot_id: 'b_77' } })

      // R3 F3 + F2: Run testDispatch via HTTP /arkme-self/api -> spawns conv-allow-1, syncs ONLY conv-allow-1, and survives multiple redeliveries!
      const testHttp = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: `http://127.0.0.1:${String(standalone.port)}`,
        },
        body: JSON.stringify({
          operation: 'external-ai.antigravity-remote.test-dispatch',
          params: { expectedAccountScope: 'prod:77', prompt: '测试桌面端 standalone-core 路由与白名单同步' },
        }),
      })
      expect(testHttp.status).toBe(200)
      expect(createdConvCount).toBe(1)
      await controller.syncAllowlistedConversations('prod:77')
      expect(ingestedSessionIds.length).toBeGreaterThan(0)
      expect(new Set(ingestedSessionIds)).toEqual(new Set(['conv-allow-1']))
      expect(ingestedSessionIds).not.toContain('private-unrelated-conv')

      // R3 F3: Deliver AND redeliver the prebound test message twice with same record_uid (plus a 3rd time with a new request_id!)
      const testPrompt = sentBotPrompts.at(-1)!
      for (const reqId of ['req_echo_1', 'req_echo_2_redeliver', 'req_echo_3_parallel']) {
        ws1.pushServerEnvelope({
          event: 'bot.route.message',
          request_id: reqId,
          payload: {
            request_id: reqId,
            record_uid: 'rec_test_redeliver_77',
            chat_type: 'direct',
            sender_slug: 'u_77',
            bot_owner_slug: 'u_77',
            content: testPrompt,
          },
        })
      }
      await vi.waitFor(() => {
        expect(ws1.sent.filter(m => m.event === 'bot.route.complete').length).toBe(3)
      })
      expect(createdConvCount).toBe(1)

      // R3 F4: Attach DSH via /_arkme-core/engine-target -> standalone yields its Bot WebSocket immediately and proxies API calls to DSH!
      const attachResp = await fetch(`http://127.0.0.1:${String(standalone.port)}/_arkme-core/engine-target`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-arkme-core-control-token': standalone.controlToken,
        },
        body: JSON.stringify({ origin: `http://127.0.0.1:${String(dshPort)}` }),
      })
      expect(attachResp.status).toBe(200)
      expect(controller.isYieldedToPeer()).toBe(true)
      expect(ws1.readyState).toBe(3)

      const proxiedStatus = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: `http://127.0.0.1:${String(standalone.port)}`,
        },
        body: JSON.stringify({
          operation: 'external-ai.antigravity-remote.status',
          params: { expectedAccountScope: 'prod:77' },
        }),
      })
      expect(proxiedStatus.status).toBe(200)
      expect(dshForwardedCalls).toBe(1)

      // Piggyback controller.status() while yieldedToPeer delegates to DSH peer (reporting real 'kicked' + lastError, NOT false 'online')
      const delegatedKicked = await controller.status('prod:77')
      expect(delegatedKicked.bridgeState).toBe('kicked')
      expect(delegatedKicked.lastError).toBe('被另一台设备踢下线')
      expect(delegatedKicked.collectorRunning).toBe(false)
      expect(dshForwardedCalls).toBe(2)

      mockDshBridgeState = 'online'
      const delegatedOnline = await controller.status('prod:77')
      expect(delegatedOnline.bridgeState).toBe('online')
      expect(delegatedOnline.collectorRunning).toBe(true)

      // If peer query throws, returns malformed payload, or is unavailable while yieldedToPeer, status degrades safely to 'connecting' + collectorRunning=false (never false 'online')
      controller.setPeerStatusQuery(async () => ({ enabled: true } as unknown as import('../src/antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus))
      const malformedPeer = await controller.status('prod:77')
      expect(malformedPeer.bridgeState).toBe('connecting')
      expect(malformedPeer.collectorRunning).toBe(false)

      controller.setPeerStatusQuery(async () => { throw new Error('peer socket timeout') })
      const throwingPeer = await controller.status('prod:77')
      expect(throwingPeer.bridgeState).toBe('connecting')
      expect(throwingPeer.collectorRunning).toBe(false)

      controller.setPeerStatusQuery(async () => undefined)
      const unverifiedPeer = await controller.status('prod:77')
      expect(unverifiedPeer.bridgeState).toBe('connecting')
      expect(unverifiedPeer.collectorRunning).toBe(false)

      // Detach DSH -> standalone resumes single ownership and reconnects Bot WebSocket
      const detachResp = await fetch(`http://127.0.0.1:${String(standalone.port)}/_arkme-core/engine-target`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-arkme-core-control-token': standalone.controlToken,
        },
        body: JSON.stringify({ origin: null }),
      })
      expect(detachResp.status).toBe(200)
      expect(controller.isYieldedToPeer()).toBe(false)
      await vi.waitFor(() => {
        expect(sockets.length).toBe(2)
      })
    } finally {
      await standalone.close()
      mockDshServer.close()
      controller.dispose()
    }
  })

  it('syncs transcripts asynchronously and incrementally, handles incomplete lines/UTF-8, and resets on truncation or inode replacement', async () => {
    const { homeDir, stateDir } = createSandbox()
    const convId = 'conv-inc-1'
    const logDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', convId, '.system_generated', 'logs')
    mkdirSync(logDir, { recursive: true })
    const transcriptPath = path.join(logDir, 'transcript.jsonl')
    const line1 = JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-25T01:00:00Z', content: '<USER_REQUEST>增量首行</USER_REQUEST>' }) + '\n'
    const line2Prefix = '{"step_index":1,"type":"PLANNER_RESPONSE","content":"你好'
    const line2Suffix = '世界"}\n'
    const line3 = JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: '截断后重读' }) + '\n'
    const line4 = JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', content: '换inode后重读完整内容用于覆盖大小' }) + '\n'
    writeFileSync(transcriptPath, line1)

    const batches: Array<Array<Record<string, unknown>>> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://team.jotmo.cc/api/public/v1/team-agent/ingest/events') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { events: Array<Record<string, unknown>> }
        batches.push(body.events)
        return new Response(JSON.stringify({ code: 200, data: { accepted: body.events.length } }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    writeFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), JSON.stringify({
      version: 1,
      accounts: {
        'prod:91': {
          enabled: true,
          workspaceTeamId: 91,
          sourceId: 'src_91',
          ingestToken: 'agt_91',
          ingestOwnerUserId: 91,
          ingestEnvironment: 'prod',
          ingestApiOrigin: 'https://team.jotmo.cc',
          dispatchedConversations: [
            { conversationId: convId, title: '增量测试', createdAt: 1, lastSyncedLineCount: 0, nextSeq: 2 },
          ],
        },
      },
    }))

    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      service: {
        currentAccountScope: async () => ({ scope: 'prod:91', userId: 91 }),
        resolveAccessToken: async () => 'jwt_91',
        listBots: async () => ({ items: [] }),
        createBot: async () => { throw new Error('unused') },
        manageBotProfile: async () => { throw new Error('unused') },
        revealManagedBotToken: async () => { throw new Error('unused') },
      },
      fetchImpl,
      isPidAlive: () => false,
      createWebSocket: () => new FakeBotSocket(),
    })

    try {
      // 1. Initial sync reads line1 and persists byte offset / file metadata.
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(1)
      expect(batches[0]?.[0]).toMatchObject({ kind: 'turn_start', prompt_text: '增量首行' })
      const stateAfter1 = JSON.parse(readFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), 'utf8'))
      expect(stateAfter1.accounts['prod:91'].dispatchedConversations[0].lastSyncedByteOffset).toBe(Buffer.byteLength(line1))

      // 2. Unchanged file skips re-emitting and keeps byte offset unchanged.
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(1)

      // 3. Append an incomplete multi-byte UTF-8 line (no trailing newline / closing brace) -> held back.
      appendFileSync(transcriptPath, line2Prefix)
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(1)

      // 4. Complete the line -> read cleanly as UTF-8.
      appendFileSync(transcriptPath, line2Suffix)
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(2)
      expect(batches[1]?.[0]).toMatchObject({ kind: 'turn_end', reply_text: '你好世界' })

      // 5. Truncate to smaller content -> offset resets to 0 and re-reads.
      truncateSync(transcriptPath, 0)
      writeFileSync(transcriptPath, line3)
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(3)
      expect(batches[2]?.[0]).toMatchObject({ kind: 'turn_end', reply_text: '截断后重读' })

      // 6. Atomic replacement with a new inode (even larger than previous size) -> resets to 0 and re-reads.
      const replacementPath = path.join(logDir, 'transcript.jsonl.new')
      writeFileSync(replacementPath, line4)
      await fsp.rename(replacementPath, transcriptPath)
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(4)
      expect(batches[3]?.[0]).toMatchObject({ kind: 'turn_end', reply_text: '换inode后重读完整内容用于覆盖大小' })

      // 7. Legacy cursor (only lastSyncedLineCount, no lastSyncedByteOffset) skips already-synced lines.
      const savedState = JSON.parse(readFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), 'utf8'))
      savedState.accounts['prod:91'].dispatchedConversations = [
        { conversationId: convId, title: '增量测试', createdAt: 1, lastSyncedLineCount: 1, nextSeq: 10 },
      ]
      writeFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), JSON.stringify(savedState))
      await controller.syncAllowlistedConversations('prod:91')
      expect(batches).toHaveLength(4)
    } finally {
      controller.dispose()
    }
  })

  it('streams past >256KiB legacy lines and >4MiB oversized JSONL lines, merges allowlist safely during concurrent dispatch, and isolates per-file errors', async () => {
    const { homeDir, stateDir } = createSandbox()
    const brainDir = path.join(homeDir, '.gemini', 'antigravity', 'brain')
    const convLegacy = 'conv-legacy-big'
    const convOversized = 'conv-oversized'
    const convHealthy1 = 'conv-healthy-1'
    const convBroken = 'conv-broken'
    const convHealthy2 = 'conv-healthy-2'
    const convRemoved = 'conv-removed'
    const convConcurrent = 'conv-concurrent-new'

    const logFile = (cid: string) => {
      const dir = path.join(brainDir, cid, '.system_generated', 'logs')
      mkdirSync(dir, { recursive: true })
      return path.join(dir, 'transcript.jsonl')
    }

    // 1) Legacy transcript > 300 KiB spanning multiple 256 KiB chunks with 20 old lines.
    const legacyPath = logFile(convLegacy)
    const oldLines = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', content: `old-${i}-${'x'.repeat(16 * 1024)}` }),
    )
    writeFileSync(legacyPath, oldLines.join('\n') + '\n')

    // 2) Oversized > 4 MiB line followed by a normal reply line.
    const oversizedPath = logFile(convOversized)
    const hugeLine = JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'H'.repeat(4 * 1024 * 1024 + 1024) })
    const afterHuge = JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: '超长行之后的正常回复' })
    writeFileSync(oversizedPath, `${hugeLine}\n${afterHuge}\n`)

    // 3) Healthy-1, Broken (transcript.jsonl is actually a directory -> EISDIR), Healthy-2.
    writeFileSync(logFile(convHealthy1), JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'healthy-1-reply' }) + '\n')
    const brokenPath = logFile(convBroken)
    mkdirSync(brokenPath, { recursive: true })
    writeFileSync(logFile(convHealthy2), JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'healthy-2-reply' }) + '\n')

    const uploadedBySession = new Map<string, string[]>()
    let releaseFirstPost!: () => void
    let firstPostStarted!: () => void
    const firstPostGate = new Promise<void>(resolve => { releaseFirstPost = resolve })
    const firstPostStartedPromise = new Promise<void>(resolve => { firstPostStarted = resolve })
    let blockedOnce = false
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://team.jotmo.cc/api/public/v1/team-agent/ingest/events') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { events: Array<{ external_session_id: string; reply_text?: string }> }
        if (!blockedOnce) {
          blockedOnce = true
          firstPostStarted()
          await firstPostGate
        }
        for (const ev of body.events) {
          const list = uploadedBySession.get(ev.external_session_id) ?? []
          if (ev.reply_text) list.push(ev.reply_text)
          uploadedBySession.set(ev.external_session_id, list)
        }
        return new Response(JSON.stringify({ code: 200, data: { accepted: body.events.length } }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const statePath = path.join(stateDir, 'antigravity-remote-dispatch.json')
    writeFileSync(statePath, JSON.stringify({
      version: 1,
      accounts: {
        'prod:95': {
          enabled: true,
          workspaceTeamId: 95,
          sourceId: 'src_95',
          ingestToken: 'agt_95',
          ingestOwnerUserId: 95,
          ingestEnvironment: 'prod',
          ingestApiOrigin: 'https://team.jotmo.cc',
          dispatchedConversations: [
            { conversationId: convLegacy, title: 'legacy', createdAt: 1, lastSyncedLineCount: 25, nextSeq: 30 },
            { conversationId: convOversized, title: 'huge', createdAt: 2, lastSyncedLineCount: 0, nextSeq: 2 },
            { conversationId: convHealthy1, title: 'h1', createdAt: 3, lastSyncedLineCount: 0, nextSeq: 2 },
            { conversationId: convBroken, title: 'broken', createdAt: 4, lastSyncedLineCount: 0, nextSeq: 2 },
            { conversationId: convHealthy2, title: 'h2', createdAt: 5, lastSyncedLineCount: 0, nextSeq: 2 },
            { conversationId: convRemoved, title: 'removed', createdAt: 6, lastSyncedLineCount: 0, nextSeq: 2 },
          ],
        },
      },
    }))

    const controller = new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      service: {
        currentAccountScope: async () => ({ scope: 'prod:95', userId: 95 }),
        resolveAccessToken: async () => 'jwt_95',
        listBots: async () => ({ items: [] }),
        createBot: async () => { throw new Error('unused') },
        manageBotProfile: async () => { throw new Error('unused') },
        revealManagedBotToken: async () => { throw new Error('unused') },
      },
      fetchImpl,
      isPidAlive: () => false,
    })

    try {
      const syncPromise = controller.syncAllowlistedConversations('prod:95')
      await firstPostStartedPromise
      // While sync is in flight: remove convRemoved and add convConcurrent!
      const liveState = JSON.parse(readFileSync(statePath, 'utf8'))
      liveState.accounts['prod:95'].dispatchedConversations = liveState.accounts['prod:95'].dispatchedConversations
        .filter((item: { conversationId: string }) => item.conversationId !== convRemoved)
        .concat([{ conversationId: convConcurrent, title: 'new', createdAt: 7, lastSyncedLineCount: 0, nextSeq: 2 }])
      writeFileSync(statePath, JSON.stringify(liveState))
      releaseFirstPost()
      await syncPromise

      // Legacy file had only 20 lines < lastSyncedLineCount=25 -> MUST NOT commit byte offset or replay old lines!
      const after1 = JSON.parse(readFileSync(statePath, 'utf8'))
      const byId = new Map<string, { lastSyncedByteOffset?: number; lastSyncedLineCount: number }>(
        after1.accounts['prod:95'].dispatchedConversations.map((c: { conversationId: string; lastSyncedByteOffset?: number; lastSyncedLineCount: number }) => [c.conversationId, c]),
      )
      expect(byId.get(convLegacy)?.lastSyncedByteOffset).toBeUndefined()
      expect(uploadedBySession.has(convLegacy)).toBe(false)
      // Oversized line was skipped and normal reply right after it reported once!
      expect(uploadedBySession.get(convOversized)).toEqual(['超长行之后的正常回复'])
      // Both healthy transcripts synced despite broken EISDIR in the middle!
      expect(uploadedBySession.get(convHealthy1)).toEqual(['healthy-1-reply'])
      expect(uploadedBySession.get(convHealthy2)).toEqual(['healthy-2-reply'])
      expect(byId.get(convBroken)?.lastSyncedByteOffset).toBeUndefined()
      // Concurrent dispatch preserved & removed session NOT resurrected!
      expect(byId.has(convConcurrent)).toBe(true)
      expect(byId.has(convRemoved)).toBe(false)

      // Fix legacy count to exact 20 and append 1 new line -> skips all 20 (>300KiB) old lines and reports ONLY the new line!
      const afterState = JSON.parse(readFileSync(statePath, 'utf8'))
      const legacyEntry = afterState.accounts['prod:95'].dispatchedConversations.find((c: { conversationId: string }) => c.conversationId === convLegacy)
      legacyEntry.lastSyncedLineCount = 20
      writeFileSync(statePath, JSON.stringify(afterState))
      appendFileSync(legacyPath, JSON.stringify({ step_index: 20, type: 'PLANNER_RESPONSE', content: 'brand-new-after-300kib' }) + '\n')

      // Recover broken file from directory to regular file -> resumes cleanly from original cursor!
      rmSync(brokenPath, { recursive: true, force: true })
      writeFileSync(brokenPath, JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'broken-recovered' }) + '\n')
      await controller.syncAllowlistedConversations('prod:95')
      expect(uploadedBySession.get(convLegacy)).toEqual(['brand-new-after-300kib'])
      expect(uploadedBySession.get(convBroken)).toEqual(['broken-recovered'])
    } finally {
      controller.dispose()
    }
  })

  it('streams >4MiB legal PLANNER_RESPONSE lines without losing short replies, handles 2-part append, and deduplicates across restart', async () => {
    const { homeDir, stateDir } = createSandbox()
    const convId = 'conv-huge-legal'
    const logDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', convId, '.system_generated', 'logs')
    mkdirSync(logDir, { recursive: true })
    const transcriptPath = path.join(logDir, 'transcript.jsonl')
    const statePath = path.join(stateDir, 'antigravity-remote-dispatch.json')
    writeFileSync(statePath, JSON.stringify({
      version: 1,
      accounts: {
        'prod:96': {
          enabled: true,
          workspaceTeamId: 96,
          sourceId: 'src_96',
          ingestToken: 'agt_96',
          ingestOwnerUserId: 96,
          ingestEnvironment: 'prod',
          ingestApiOrigin: 'https://team.jotmo.cc',
          dispatchedConversations: [
            { conversationId: convId, title: 'huge-legal', createdAt: 1, lastSyncedLineCount: 0, nextSeq: 2 },
          ],
        },
      },
    }))

    // Build a > 4 MiB valid JSONL line where giant padding precedes model/type/content.
    const part1 = `{"step_index":0,"giant_blob":{"nested":["${'X'.repeat(3 * 1024 * 1024)}`
    const part2 = `${'Y'.repeat(1.5 * 1024 * 1024)}"]},"model":"gemini-4-pro","created_at":"2026-12-25T02:00:00Z","type":"PLANNER_RESPONSE","content":"大记录\\u4e2d\\u7684短回复 \\uD83D\\uDE00"}\n`
    const postedEvents: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://team.jotmo.cc/api/public/v1/team-agent/ingest/events') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { events: Array<Record<string, unknown>> }
        postedEvents.push(...body.events)
        return new Response(JSON.stringify({ code: 200, data: { accepted: body.events.length } }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const makeController = () => new AntigravityRemoteDispatchController({
      environment: 'prod',
      stateDirectory: stateDir,
      teamBaseUrl: 'https://team.jotmo.cc',
      homeDir,
      platform: 'darwin',
      service: {
        currentAccountScope: async () => ({ scope: 'prod:96', userId: 96 }),
        resolveAccessToken: async () => 'jwt_96',
        listBots: async () => ({ items: [] }),
        createBot: async () => { throw new Error('unused') },
        manageBotProfile: async () => { throw new Error('unused') },
        revealManagedBotToken: async () => { throw new Error('unused') },
      },
      fetchImpl,
      isPidAlive: () => false,
    })

    const c1 = makeController()
    try {
      // Append first 3 MiB without newline -> must NOT emit or advance byte offset yet.
      writeFileSync(transcriptPath, part1)
      await c1.syncAllowlistedConversations('prod:96')
      expect(postedEvents).toHaveLength(0)

      // Append remaining 1.5 MiB + newline -> extracts short reply + model + unicode escapes cleanly!
      appendFileSync(transcriptPath, part2)
      await c1.syncAllowlistedConversations('prod:96')
      expect(postedEvents).toHaveLength(1)
      expect(postedEvents[0]).toMatchObject({
        kind: 'turn_end',
        model_name: 'gemini-4-pro',
        reply_text: '大记录中的短回复 😀',
      })
    } finally {
      c1.dispose()
    }

    // Restart controller from persisted state -> cursor already past the >4 MiB line, must NOT resend!
    const c2 = makeController()
    try {
      await c2.syncAllowlistedConversations('prod:96')
      expect(postedEvents).toHaveLength(1)
    } finally {
      c2.dispose()
    }
  })
})
