import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import {
  ARKME_SDK_MIN_PUBLISHED_VERSION,
  ARKME_SDK_PUBLIC_METHODS,
  ARKME_SDK_UNPUBLISHED_METHODS,
  createArkmeSdk,
  filterAvailableSdkMethods,
} from '../src/sdk/index.js'
import {
  ARKME_TOOL_SEARCH_NAME,
  ArkmeToolSurface,
  registerArkmeTools,
  type ArkmeToolPorts,
} from '../src/tools/index.js'
import { registerArkmeMiniAppTools } from '../src/tools/miniapps/index.js'
import { registerArkmeExtensionTools } from '../src/tools/extensions/index.js'
import { appendAssistantQuestion, recordToolResults, sessionEvents } from './helpers/tool-session.js'

const BLOCKED_OR_WITHDRAWN_SDK = [
  'revealManagedBotToken',
  'prepareDocsOpen',
  'completeDocsSsoHandoff',
  'dingTalkBoundUpgrade',
  'dingTalkBoundStatus',
  'dingTalkBoundListBySession',
  'dingTalkBoundListBySpeaker',
  'dingTalkBoundMessages',
  'dingTalkBoundPeerAction',
  'dingTalkBoundUnbind',
  'renameTopic',
  'dissolveTopic',
  'topicDissolveStatus',
  'activeTopicDissolve',
] as const

const RETAINED_NEW_SDK_METHODS = [
  'createTopic',
  'moveTopicHierarchy',
  'listTopicCandidates',
  'hiddenTopicSource',
  'listPublicMusicWorks',
  'listMyMusicWorks',
  'musicWorkDetail',
  'publishMusicWork',
  'unpublishMusicWork',
  'previewDocsLink',
  'docsNotificationSummary',
  'listDocsNotifications',
  'markDocsNotificationsRead',
  'renameGroup',
  'manageBotProfile',
  'updateManagedBot',
  'deleteManagedBot',
] as const

describe('W2-S4: unified confirmation lifecycle, account fence, and safe 6-domain coverage', () => {
  it('binds dispose + session/agent lifecycle listeners for miniapps and extensions', async () => {
    const disposers: Array<() => void> = []
    const makeCtx = () => ({
      tools: { register: vi.fn() },
      systemPrompt: { section: vi.fn() },
      effect: vi.fn((fn: () => () => void) => { disposers.push(fn()) }),
      on: vi.fn(),
    })

    const miniCtx = makeCtx()
    registerArkmeMiniAppTools(miniCtx as never, async () => ({}) as never, 'business')
    expect(miniCtx.effect).toHaveBeenCalledTimes(1)
    expect(miniCtx.on.mock.calls.map(c => c[0])).toEqual(['session/event', 'agent/disposed', 'session/disposed'])

    const extCtx = makeCtx()
    registerArkmeExtensionTools(extCtx as never, {} as never, {} as never, { readImage: vi.fn() }, 'business')
    expect(extCtx.effect).toHaveBeenCalledTimes(4)
    expect(extCtx.on).toHaveBeenCalledTimes(12)

    for (const dispose of disposers) dispose()
  })

  it('keeps blocked/withdrawn operations out of SDK and hides unpublished methods from ^3.0.156 contract', async () => {
    expect(ARKME_SDK_MIN_PUBLISHED_VERSION).toBe('3.0.156')
    const sdk = createArkmeSdk({ fetchImpl: async () => new Response('{"ok":true,"value":{}}') })
    try {
      for (const removed of BLOCKED_OR_WITHDRAWN_SDK) {
        expect(removed in sdk).toBe(false)
        expect(ARKME_SDK_PUBLIC_METHODS).not.toContain(removed)
      }
      const advertised = filterAvailableSdkMethods({})
      for (const method of RETAINED_NEW_SDK_METHODS) {
        expect(ARKME_SDK_PUBLIC_METHODS).toContain(method)
        expect(ARKME_SDK_UNPUBLISHED_METHODS.has(method)).toBe(true)
        expect(advertised).not.toContain(method)
        expect(typeof (sdk as unknown as Record<string, unknown>)[method]).toBe('function')
      }
    } finally {
      sdk.dispose()
    }
  })

  it('dispatches exact host-api operation names for all 17 retained new SDK methods', async () => {
    const calls: Array<{ operation: string; params: Record<string, unknown> | undefined }> = []
    const sdk = createArkmeSdk({
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { operation: string; params?: Record<string, unknown> }
        calls.push({ operation: parsed.operation, params: parsed.params })
        return new Response(JSON.stringify({ ok: true, value: {} }), {
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    try {
      await sdk.createTopic('新主题', { parentSourceRef: 'p1' })
      await sdk.moveTopicHierarchy({ sourceRef: 't1', nextParentSourceRef: 'p2' })
      await sdk.listTopicCandidates('研')
      await sdk.hiddenTopicSource('t1')
      await sdk.listPublicMusicWorks({ sort: 'hot', query: '夜曲' })
      await sdk.listMyMusicWorks({ visibility: 'private' })
      await sdk.musicWorkDetail('w1')
      await sdk.publishMusicWork({ work_id: 'w1', title: '夜曲' })
      await sdk.unpublishMusicWork('w1')
      await sdk.previewDocsLink('https://docs.jotmo.cc/?node=n1')
      await sdk.docsNotificationSummary('test:1')
      await sdk.listDocsNotifications({ unreadOnly: true, limit: 10 })
      await sdk.markDocsNotificationsRead({ markAll: true })
      await sdk.renameGroup('g1', '新群名')
      await sdk.manageBotProfile('bot-1')
      await sdk.updateManagedBot('bot-1', { name: '新 Bot', description: '说明' })
      await sdk.deleteManagedBot('bot-1', '新 Bot')

      expect(calls.map(c => c.operation)).toEqual([
        'topic.create',
        'topic.hierarchy.move',
        'topic.candidates',
        'topic.hidden-source',
        'music-works.public.list',
        'music-works.mine.list',
        'music-works.detail',
        'music-works.publish',
        'music-works.unpublish',
        'docs.link.preview',
        'docs.notifications.summary',
        'docs.notifications.list',
        'docs.notifications.mark-read',
        'group.rename',
        'bots.manage.profile',
        'bots.manage.update',
        'bots.manage.delete',
      ])
    } finally {
      sdk.dispose()
    }
  })

  it('enforces account-scope switch protection, detailed confirmation prompts, secret redaction, and ToolSurface indexing', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    recordToolResults(ctx)

    let activeUserId = 1001
    const mockPorts = {
      providerCapabilities: () => ({
        contractVersion: 1,
        provider: '@senguoyun/dsh-arkme',
        sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test',
        features: {},
        limits: {},
      }),
      providerState: vi.fn(async () => ({
        contractVersion: 1 as const,
        environment: 'test' as const,
        authStatus: 'authenticated' as const,
        userId: activeUserId,
        revision: 1,
      })),
      listArrangements: vi.fn(async () => ({ items: [{ arrangementRef: 'arr-1', title: '开会' }], total: 1, hasMore: false })),
      arrangementDetail: vi.fn(async () => ({ arrangementRef: 'arr-1', title: '周五产品评审', version: 2 })),
      editArrangement: vi.fn(async () => ({ state: 'applied', item: { arrangementRef: 'arr-1', title: '复盘' } })),
      mutateArrangement: vi.fn(async () => ({ arrangementRef: 'arr-1', intent: 'delete', outcome: 'confirmed' })),
      setArrangementReminderEnabled: vi.fn(async () => ({ arrangementRef: 'arr-1', enabled: false, outcome: 'confirmed' })),
      arrangementReminderSummary: vi.fn(async () => ({ unreadCount: 1 })),
      listArrangementReminders: vi.fn(async () => ({ items: [{ eventRef: 'ev-1' }], total: 1, hasMore: false })),
      markArrangementRemindersRead: vi.fn(async () => ({ outcome: 'confirmed', updatedCount: 1 })),
      markAllArrangementRemindersRead: vi.fn(async () => ({ outcome: 'confirmed', updatedCount: 1 })),
      listTopicCandidates: vi.fn(async () => ({ items: [], hasMore: false })),
      createTopic: vi.fn(async () => ({ source: { sourceRef: 't-new', displayName: '项目' } })),
      moveTopicHierarchy: vi.fn(async () => ({ sourceRef: 't-1', siblingOrder: 0 })),
      listPublicMusicWorks: vi.fn(async () => ({ items: [], has_more: false })),
      listMyMusicWorks: vi.fn(async () => ({ items: [], has_more: false })),
      getMusicWorkDetail: vi.fn(async () => ({ work_id: 'w1', title: '曲' })),
      publishMusicWork: vi.fn(async () => ({ published: true, audit_status: 'approved' })),
      unpublishMusicWork: vi.fn(async () => ({ work_id: 'w1', visibility: 'private' })),
      previewDocsLink: vi.fn(async () => ({ resolved: true, available: true, title: '方案文档' })),
      docsNotificationSummary: vi.fn(async () => ({ unreadCount: 2 })),
      listDocsNotifications: vi.fn(async () => ({ items: [], unreadCount: 2 })),
      markDocsNotificationsRead: vi.fn(async () => ({ updatedCount: 2 })),
      manageBotProfile: vi.fn(async () => ({
        botRef: 'bot-1', name: '助手', description: '说明', provider: 'webhook', status: 'active',
        mentionEntryEnabled: true, tokenPreview: 'jbot_***', canRevealToken: true, tokenRevealEnabled: true,
        gatewayUrl: '', webhookUrl: 'https://example.com/hook', recordCount: 0,
        webhookSecurity: { keywordEnabled: true, keyword: 'TOP_SECRET_KEYWORD', tokenEnabled: true, ipWhitelistEnabled: false, ipWhitelist: ['1.2.3.4'] },
        joinedGroups: [],
      })),
      updateManagedBot: vi.fn(async () => ({
        botRef: 'bot-1', name: '新助手', description: '新说明', provider: 'webhook', status: 'active',
        mentionEntryEnabled: false, tokenPreview: 'jbot_***', canRevealToken: true, tokenRevealEnabled: true,
        gatewayUrl: '', webhookUrl: 'https://example.com/hook', recordCount: 0,
        webhookSecurity: { keywordEnabled: true, keyword: 'TOP_SECRET_KEYWORD', tokenEnabled: true, ipWhitelistEnabled: false, ipWhitelist: ['1.2.3.4'] },
        joinedGroups: [],
      })),
      deleteManagedBot: vi.fn(async () => undefined),
    } as unknown as ArkmeToolPorts

    const surface = new ArkmeToolSurface({ ctx, mode: 'compact', profile: 'business' })
    registerArkmeTools(ctx, mockPorts, 'business', undefined, surface)
    surface.mount()

    try {
      const signal = new AbortController().signal

      // 1. Withdrawn tools must NOT exist in ToolRuntime
      for (const gone of ['arkme_topic_rename', 'arkme_topic_dissolve', 'arkme_dingtalk_bound_list', 'arkme_dingtalk_bound_messages', 'arkme_dingtalk_bound_manage']) {
        expect(ctx.tools.get(gone)).toBeUndefined()
      }

      // 2. Domain discovery
      const checkDomain = async (domain: string, expectedTool: string) => {
        const res = await ctx.tools.execute({
          callId: CallId(`search-${expectedTool}`),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { domain, query: expectedTool, limit: 20 },
          signal,
        })
        expect(res.isError).toBe(false)
        const json = JSON.parse(String(res.value)) as { tools: Array<{ name: string; domain: string }> }
        expect(json.tools.some(t => t.name === expectedTool && t.domain === domain)).toBe(true)
      }
      await checkDomain('arrangements', 'arkme_arrangements_list')
      await checkDomain('conversation', 'arkme_topic_create')
      await checkDomain('world', 'arkme_music_works_list')
      await checkDomain('openapi_mcp', 'arkme_docs_link_preview')
      await checkDomain('bots', 'arkme_bot_manage_profile')

      // 3. Bot manage profile strips secret keyword and reveal flags
      const botProfile = await ctx.tools.execute({
        callId: CallId('bot-prof'), name: 'arkme_bot_manage_profile',
        arguments: { bot_ref: 'bot-1' }, signal,
      })
      const botProfileText = botProfile.isError ? '' : String(botProfile.value)
      expect(botProfileText).not.toContain('TOP_SECRET_KEYWORD')
      expect(botProfileText).not.toContain('canRevealToken')
      expect(botProfileText).not.toContain('tokenRevealEnabled')
      expect(botProfileText).toContain('"keywordConfigured": true')

      // 4. Rich confirmation questions include critical mutation fields (R1-008)
      const qEvents = sessionEvents()
      const qAgent = { id: SessionId('w2-s4-questions'), session: { events: qEvents } } as unknown as Agent
      const musicPrep = await ctx.tools.execute({
        callId: CallId('q-music'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'publish', work_id: 'w-9', publisher_type: 'team', team_id: 77, title: '晚风', style_tags: ['爵士'] },
        agent: qAgent, signal,
      })
      const musicText = String(musicPrep.isError ? '' : musicPrep.value)
      expect(musicText).toContain('以团队身份（team_id=77）')
      expect(musicText).toContain('晚风')
      expect(musicText).toContain('爵士')

      const mutateEvents = sessionEvents()
      const mutateAgent = { id: SessionId('w2-s4-mutate-q'), session: { events: mutateEvents } } as unknown as Agent
      const mutatePrep = await ctx.tools.execute({
        callId: CallId('q-mutate'), name: 'arkme_arrangement_mutate',
        arguments: { arrangement_ref: 'arr-1', intent: 'delete' },
        agent: mutateAgent, signal,
      })
      expect(String(mutatePrep.isError ? '' : mutatePrep.value)).toContain('周五产品评审')
      expect(mockPorts.arrangementDetail).toHaveBeenCalledWith('arr-1', expect.any(AbortSignal))

      const editEvents = sessionEvents()
      const editAgent = { id: SessionId('w2-s4-edit-q'), session: { events: editEvents } } as unknown as Agent
      const editPrep = await ctx.tools.execute({
        callId: CallId('q-edit'), name: 'arkme_arrangement_edit',
        arguments: { arrangement_ref: 'arr-1', expected_version: 2, title: '新标题', remind_at_millis: Date.UTC(2026, 11, 30, 9, 0, 0) },
        agent: editAgent, signal,
      })
      const editText = String(editPrep.isError ? '' : editPrep.value)
      expect(editText).toContain('arr-1')
      expect(editText).toContain('新标题')
      expect(editText).toContain('2026-12-30T09:00:00.000Z')

      const botUpdEvents = sessionEvents()
      const botUpdAgent = { id: SessionId('w2-s4-bot-q'), session: { events: botUpdEvents } } as unknown as Agent
      const botUpdPrep = await ctx.tools.execute({
        callId: CallId('q-bot-upd'), name: 'arkme_bot_manage_update',
        arguments: { bot_ref: 'bot-1', name: '客服助手', description: '处理工单', mention_entry_enabled: false },
        agent: botUpdAgent, signal,
      })
      const botUpdText = String(botUpdPrep.isError ? '' : botUpdPrep.value)
      expect(botUpdText).toContain('bot-1')
      expect(botUpdText).toContain('处理工单')
      expect(botUpdText).toContain('@提及入口=关闭')

      const topicMoveEvents = sessionEvents()
      const topicMoveAgent = { id: SessionId('w2-s4-move-q'), session: { events: topicMoveEvents } } as unknown as Agent
      const topicMovePrep = await ctx.tools.execute({
        callId: CallId('q-topic-move'), name: 'arkme_topic_move',
        arguments: { source_ref: 't-1', next_parent_source_ref: 't-parent', insert_before_source_ref: 't-sibling' },
        agent: topicMoveAgent, signal,
      })
      const topicMoveText = String(topicMovePrep.isError ? '' : topicMovePrep.value)
      expect(topicMoveText).toContain('t-1')
      expect(topicMoveText).toContain('t-parent')
      expect(topicMoveText).toContain('t-sibling')

      // 5. Account-switch attack test across docs mark-all, arrangement mark-all, and root topic create (R1-003/R1-010)
      for (const [toolName, args, spy] of [
        ['arkme_docs_notifications_read', { mark_all: true }, mockPorts.markDocsNotificationsRead],
        ['arkme_arrangement_reminders_mark_read', { all: true }, mockPorts.markAllArrangementRemindersRead],
        ['arkme_topic_create', { title: '机密根主题' }, mockPorts.createTopic],
      ] as const) {
        activeUserId = 1001
        const ev = sessionEvents()
        const ag = { id: SessionId(`switch-${toolName}`), session: { events: ev } } as unknown as Agent
        const prep = await ctx.tools.execute({
          callId: CallId(`prep-${toolName}`), name: toolName, arguments: args, agent: ag, signal,
        })
        expect(String(prep.isError ? '' : prep.value)).toContain('confirmation_required')
        appendAssistantQuestion(ev, prep)
        ev.push({ seq: ev.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })

        // Switch account from 1001 -> 2002 before confirmation executes!
        activeUserId = 2002
        const denied = await ctx.tools.execute({
          callId: CallId(`conf-${toolName}`), name: toolName, arguments: args, agent: ag, signal,
        })
        expect(denied.isError).toBe(true)
        expect(JSON.stringify(denied)).toContain('账号已切换')
        expect(spy).not.toHaveBeenCalled()
      }

      // 6. Verify docs mark-read captures accountKey='test:1001' during prepare and passes it on same-account commit
      activeUserId = 1001
      const docsOkEvents = sessionEvents()
      const docsOkAgent = { id: SessionId('docs-ok'), session: { events: docsOkEvents } } as unknown as Agent
      const docsPrep = await ctx.tools.execute({
        callId: CallId('docs-ok-prep'), name: 'arkme_docs_notifications_read',
        arguments: { mark_all: true }, agent: docsOkAgent, signal,
      })
      appendAssistantQuestion(docsOkEvents, docsPrep)
      docsOkEvents.push({ seq: docsOkEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认已读' }] } })
      const docsOk = await ctx.tools.execute({
        callId: CallId('docs-ok-conf'), name: 'arkme_docs_notifications_read',
        arguments: { mark_all: true }, agent: docsOkAgent, signal,
      })
      expect(docsOk.isError).toBe(false)
      expect(mockPorts.markDocsNotificationsRead).toHaveBeenCalledWith(
        { markAll: true, accountKey: 'test:1001' },
        expect.any(AbortSignal),
      )
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
