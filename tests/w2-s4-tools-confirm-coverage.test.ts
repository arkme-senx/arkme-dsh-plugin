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
import { ArkmeConversationalConfirmation } from '../src/tools/shared/conversational-confirmation.js'
import { MusicWorkService } from '../src/services/music-work-service.js'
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

      // 7. R2-001: music work publish preserves existing team publisher identity for already-public team works
      //    and defaults private works to person, matching prompt & submitted payload 1:1.
      mockPorts.getMusicWorkDetail.mockResolvedValueOnce({
        work_id: 'mw-team-pub',
        title: '团队专辑曲',
        visibility: 'public',
        status: 'active',
        publisher_type: 'team',
        publisher_team_id: 77,
        publisher_team_name: '星火乐队',
        duration_ms: 120_000,
        author: { author_type: 'team', team_id: 77, nick_name: '星火乐队' },
        listener_count: 1, play_count: 1, comment_count: 0, derivatives_count: 0, created_at: 1, updated_at: 1,
      })
      const teamMusicEvents = sessionEvents()
      const teamMusicAgent = { id: SessionId('music-team-pub'), session: { events: teamMusicEvents } } as unknown as Agent
      const teamMusicPrep = await ctx.tools.execute({
        callId: CallId('music-team-prep'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'publish', work_id: 'mw-team-pub', description: '新版简介' },
        agent: teamMusicAgent, signal,
      })
      const teamMusicQuestion = String(teamMusicPrep.isError ? '' : teamMusicPrep.value)
      expect(teamMusicQuestion).toContain('团队身份')
      expect(teamMusicQuestion).toContain('星火乐队')
      expect(teamMusicQuestion).toContain('team_id=77')
      expect(teamMusicQuestion).not.toContain('个人身份')
      appendAssistantQuestion(teamMusicEvents, teamMusicPrep)
      teamMusicEvents.push({ seq: teamMusicEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } })
      const teamMusicCommit = await ctx.tools.execute({
        callId: CallId('music-team-conf'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'publish', work_id: 'mw-team-pub', description: '新版简介' },
        agent: teamMusicAgent, signal,
      })
      expect(teamMusicCommit.isError).toBe(false)
      expect(mockPorts.publishMusicWork).toHaveBeenCalledWith(
        expect.objectContaining({ work_id: 'mw-team-pub', description: '新版简介', publisher_type: 'team', team_id: 77 }),
        expect.any(AbortSignal),
        'test:1001',
      )

      mockPorts.getMusicWorkDetail.mockResolvedValueOnce({
        work_id: 'mw-private',
        title: '个人小样',
        visibility: 'private',
        status: 'active',
        duration_ms: 90_000,
        author: { author_type: 'person', user_id: 1001, nick_name: '我' },
        listener_count: 0, play_count: 0, comment_count: 0, derivatives_count: 0, created_at: 1, updated_at: 1,
      })
      const privateMusicEvents = sessionEvents()
      const privateMusicAgent = { id: SessionId('music-private-pub'), session: { events: privateMusicEvents } } as unknown as Agent
      const privateMusicPrep = await ctx.tools.execute({
        callId: CallId('music-priv-prep'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'publish', work_id: 'mw-private', description: '个人首发布' },
        agent: privateMusicAgent, signal,
      })
      expect(String(privateMusicPrep.isError ? '' : privateMusicPrep.value)).toContain('个人身份')
      appendAssistantQuestion(privateMusicEvents, privateMusicPrep)
      privateMusicEvents.push({ seq: privateMusicEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } })
      const privateMusicCommit = await ctx.tools.execute({
        callId: CallId('music-priv-conf'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'publish', work_id: 'mw-private', description: '个人首发布' },
        agent: privateMusicAgent, signal,
      })
      expect(privateMusicCommit.isError).toBe(false)
      expect(mockPorts.publishMusicWork).toHaveBeenCalledWith(
        expect.objectContaining({ work_id: 'mw-private', description: '个人首发布', publisher_type: 'person' }),
        expect.any(AbortSignal),
        'test:1001',
      )

      // 7b. R3-003: strict music work publish identity validation rejects invalid combinations in prepare with zero writes
      mockPorts.publishMusicWork.mockClear()
      const invalidCases: Array<{ label: string; detail: Record<string, unknown>; args: Record<string, unknown> }> = [
        {
          label: 'private-only-team-id',
          detail: { work_id: 'mw-priv-teamid', title: '私有曲', visibility: 'private', status: 'active', duration_ms: 60_000, author: { author_type: 'person', user_id: 1001 } },
          args: { action: 'publish', work_id: 'mw-priv-teamid', team_id: 42 },
        },
        {
          label: 'public-team-only-other-team-id',
          detail: { work_id: 'mw-pub-other', title: '团队曲', visibility: 'public', status: 'active', publisher_type: 'team', publisher_team_id: 77, publisher_team_name: '原团队', duration_ms: 60_000, author: { author_type: 'team', team_id: 77 } },
          args: { action: 'publish', work_id: 'mw-pub-other', team_id: 99 },
        },
        {
          label: 'explicit-team-missing-team-id',
          detail: { work_id: 'mw-team-missing', title: '团队曲', visibility: 'public', status: 'active', publisher_type: 'team', publisher_team_id: 77, publisher_team_name: '原团队', duration_ms: 60_000, author: { author_type: 'team', team_id: 77 } },
          args: { action: 'publish', work_id: 'mw-team-missing', publisher_type: 'team' },
        },
        {
          label: 'explicit-person-with-team-id',
          detail: { work_id: 'mw-person-teamid', title: '个人曲', visibility: 'private', status: 'active', duration_ms: 60_000, author: { author_type: 'person', user_id: 1001 } },
          args: { action: 'publish', work_id: 'mw-person-teamid', publisher_type: 'person', team_id: 42 },
        },
        {
          label: 'explicit-team-invalid-team-id',
          detail: { work_id: 'mw-team-zero', title: '团队曲', visibility: 'private', status: 'active', duration_ms: 60_000, author: { author_type: 'person', user_id: 1001 } },
          args: { action: 'publish', work_id: 'mw-team-zero', publisher_type: 'team', team_id: 0 },
        },
      ]
      for (const item of invalidCases) {
        mockPorts.getMusicWorkDetail.mockResolvedValueOnce(item.detail)
        const invAgent = { id: SessionId(`music-inv-${item.label}`), session: { events: sessionEvents() } } as unknown as Agent
        const invRes = await ctx.tools.execute({
          callId: CallId(`music-inv-${item.label}`),
          name: 'arkme_music_work_publish_change',
          arguments: item.args,
          agent: invAgent,
          signal,
        })
        expect(invRes.isError, item.label).toBe(true)
      }
      expect(mockPorts.publishMusicWork).not.toHaveBeenCalled()

      // 7c. R3-001: unpublish & publish wire confirmedAccountScope into music ports and block account switch
      mockPorts.unpublishMusicWork.mockClear()
      mockPorts.getMusicWorkDetail.mockResolvedValueOnce({
        work_id: 'mw-team-unpub', title: '共享团队曲', visibility: 'public', status: 'active',
        publisher_type: 'team', publisher_team_id: 77, publisher_team_name: '星火乐队',
        duration_ms: 100_000, author: { author_type: 'team', team_id: 77, nick_name: '星火乐队' },
        listener_count: 1, play_count: 1, comment_count: 0, derivatives_count: 0, created_at: 1, updated_at: 1,
      })
      const unpubEvents = sessionEvents()
      const unpubAgent = { id: SessionId('music-unpub-scope'), session: { events: unpubEvents } } as unknown as Agent
      const unpubPrep = await ctx.tools.execute({
        callId: CallId('music-unpub-prep'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'unpublish', work_id: 'mw-team-unpub' }, agent: unpubAgent, signal,
      })
      appendAssistantQuestion(unpubEvents, unpubPrep)
      unpubEvents.push({ seq: unpubEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认下架' }] } })
      const unpubOk = await ctx.tools.execute({
        callId: CallId('music-unpub-conf'), name: 'arkme_music_work_publish_change',
        arguments: { action: 'unpublish', work_id: 'mw-team-unpub' }, agent: unpubAgent, signal,
      })
      expect(unpubOk.isError).toBe(false)
      expect(mockPorts.unpublishMusicWork).toHaveBeenCalledWith('mw-team-unpub', expect.any(AbortSignal), 'test:1001')

      // 8. R2-005: root topic create & mark-all arrangement reminders pass confirmed expectedAccountScope to services
      mockPorts.createTopic.mockClear()
      mockPorts.markAllArrangementRemindersRead.mockClear()
      const topicEvents = sessionEvents()
      const topicAgent = { id: SessionId('topic-scope-ok'), session: { events: topicEvents } } as unknown as Agent
      const topicPrep = await ctx.tools.execute({
        callId: CallId('topic-scope-prep'), name: 'arkme_topic_create',
        arguments: { title: '带作用域根主题' }, agent: topicAgent, signal,
      })
      appendAssistantQuestion(topicEvents, topicPrep)
      topicEvents.push({ seq: topicEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认创建' }] } })
      const topicCommit = await ctx.tools.execute({
        callId: CallId('topic-scope-conf'), name: 'arkme_topic_create',
        arguments: { title: '带作用域根主题' }, agent: topicAgent, signal,
      })
      expect(topicCommit.isError).toBe(false)
      expect(mockPorts.createTopic).toHaveBeenCalledWith(
        '带作用域根主题',
        undefined,
        expect.objectContaining({ expectedAccountScope: 'test:1001' }),
      )

      const remEvents = sessionEvents()
      const remAgent = { id: SessionId('rem-scope-ok'), session: { events: remEvents } } as unknown as Agent
      const remPrep = await ctx.tools.execute({
        callId: CallId('rem-scope-prep'), name: 'arkme_arrangement_reminders_mark_read',
        arguments: { all: true }, agent: remAgent, signal,
      })
      appendAssistantQuestion(remEvents, remPrep)
      remEvents.push({ seq: remEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认已读' }] } })
      const remCommit = await ctx.tools.execute({
        callId: CallId('rem-scope-conf'), name: 'arkme_arrangement_reminders_mark_read',
        arguments: { all: true }, agent: remAgent, signal,
      })
      expect(remCommit.isError).toBe(false)
      expect(mockPorts.markAllArrangementRemindersRead).toHaveBeenCalledWith(
        expect.any(AbortSignal),
        'test:1001',
      )

      // 9. R2-008: merged historical arrangement ref is rejected during prepare instead of prompting B and mutating A
      mockPorts.arrangementDetail.mockResolvedValueOnce({
        arrangementRef: 'arr-ref-merged-B',
        resolvedFromRef: 'arr-ref-old-A',
        title: '归并后的目标安排 B',
      })
      const mergedEvents = sessionEvents()
      const mergedAgent = { id: SessionId('arr-merged-ref'), session: { events: mergedEvents } } as unknown as Agent
      const mergedPrep = await ctx.tools.execute({
        callId: CallId('arr-merged-prep'), name: 'arkme_arrangement_mutate',
        arguments: { arrangement_ref: 'arr-ref-old-A', intent: 'delete' }, agent: mergedAgent, signal,
      })
      expect(mergedPrep.isError).toBe(true)
      expect(JSON.stringify(mergedPrep)).toContain('已归并')
      expect(mockPorts.mutateArrangement).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('blocks writes when cancel, disposal, or duplicate confirm arrives while awaiting account scope (R2-002/R2-004)', async () => {
    let releaseScope!: () => void
    let scopeGate: Promise<void> | undefined
    const scopeReader = vi.fn(async () => {
      if (scopeGate !== undefined) await scopeGate
      return 'prod:1001'
    })
    const conversation = new ArkmeConversationalConfirmation({ currentAccountScope: scopeReader })
    const execute = vi.fn(async () => ({ ok: true }))

    // Case A: user sends "取消" into session while readAccountScope() is pending
    const cancelEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '删除 Bot' }] } },
    ]
    const cancelAgent = { id: SessionId('await-cancel'), session: { get events() { return cancelEvents } } } as unknown as Agent
    const prepCall = CallId('cancel-prep')
    const prep = await conversation.prepareOrExecute({
      agent: cancelAgent, callId: prepCall, rootCallId: prepCall,
      operationKey: 'arkme_bot_manage_delete', arguments: { bot_ref: 'b1' },
      question: '是否确认永久删除 Bot？', execute,
    })
    expect((prep as { status: string }).status).toBe('confirmation_required')
    cancelEvents.push(
      { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: prepCall, source: { kind: 'tool', callId: prepCall }, content: [{ type: 'text', text: JSON.stringify(prep) }], isError: false } } },
      { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '是否确认永久删除 Bot？' }] } } },
      { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } },
    )
    scopeGate = new Promise<void>(resolve => { releaseScope = resolve })
    const firstCommit = conversation.prepareOrExecute({
      agent: cancelAgent, callId: CallId('cancel-conf-1'), rootCallId: CallId('cancel-conf-1'),
      operationKey: 'arkme_bot_manage_delete', arguments: { bot_ref: 'b1' },
      question: '是否确认永久删除 Bot？', execute,
    })
    // Concurrent duplicate confirm must be rejected immediately by running mutex
    await expect(conversation.prepareOrExecute({
      agent: cancelAgent, callId: CallId('cancel-conf-dup'), rootCallId: CallId('cancel-conf-dup'),
      operationKey: 'arkme_bot_manage_delete', arguments: { bot_ref: 'b1' },
      question: '是否确认永久删除 Bot？', execute,
    })).rejects.toThrow('操作正在执行或准备')
    // User sends "取消" into inbox before scope lookup finishes
    cancelEvents.push({
      seq: 4,
      type: 'agent/inbox/spliced',
      data: {
        target: 'next-step',
        start: 0,
        outcome: 'spliced',
        inserted: [{ id: 'cancel-msg', source: { kind: 'user' }, content: [{ type: 'text', text: '取消' }] }],
      },
    })
    releaseScope()
    await expect(firstCommit).rejects.toThrow(/拒绝或取消/)
    expect(execute).not.toHaveBeenCalled()

    // Case B: agent disposed while readAccountScope() is pending
    scopeGate = undefined
    const disposeEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '公开发布' }] } },
    ]
    const disposeAgent = { id: SessionId('await-dispose'), session: { get events() { return disposeEvents } } } as unknown as Agent
    const prepCall2 = CallId('dispose-prep')
    const prep2 = await conversation.prepareOrExecute({
      agent: disposeAgent, callId: prepCall2, rootCallId: prepCall2,
      operationKey: 'arkme_world_publish_text', arguments: { text: 'hello' },
      question: '是否公开发布？', execute,
    })
    disposeEvents.push(
      { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: prepCall2, source: { kind: 'tool', callId: prepCall2 }, content: [{ type: 'text', text: JSON.stringify(prep2) }], isError: false } } },
      { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '是否公开发布？' }] } } },
      { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } },
    )
    scopeGate = new Promise<void>(resolve => { releaseScope = resolve })
    const secondCommit = conversation.prepareOrExecute({
      agent: disposeAgent, callId: CallId('dispose-conf'), rootCallId: CallId('dispose-conf'),
      operationKey: 'arkme_world_publish_text', arguments: { text: 'hello' },
      question: '是否公开发布？', execute,
    })
    conversation.discardAgent('await-dispose')
    releaseScope()
    await expect(secondCommit).rejects.toThrow(/会话已失效/)
    expect(execute).not.toHaveBeenCalled()
  })

  it('blocks music work publish and unpublish in MusicWorkService when session switches between confirm and write (R3-001)', async () => {
    const ownerSession = { userId: 1001, accessToken: 'tok-owner', refreshToken: 'ref-owner', updatedAt: 1 }
    const teamAdminSession = { userId: 2002, accessToken: 'tok-admin', refreshToken: 'ref-admin', updatedAt: 1 }
    let activeSession = ownerSession
    const authenticatedWorldPost = vi.fn(async () => ({
      published: true,
      audit_status: 'approved',
      work: { work_id: 'mw-team-1', title: '团队歌', visibility: 'private', status: 'active', duration_ms: 1000, author: {}, listener_count: 0, play_count: 0, comment_count: 0, derivatives_count: 0, created_at: 1, updated_at: 1 },
    }))
    const service = new MusicWorkService({
      config: { environment: 'test' },
      requireSession: vi.fn(async () => activeSession),
      authenticatedWorldPost,
    } as never)

    // Switch from owner A (1001) to fellow team admin B (2002) between confirm returning A and service capturing session
    activeSession = teamAdminSession
    await expect(service.unpublish('mw-team-1', undefined, 'test:1001'))
      .rejects.toMatchObject({ code: 'music-work-account-changed', httpStatus: 409 })
    await expect(service.publish({ work_id: 'mw-team-1', publisher_type: 'team', team_id: 77 }, undefined, 'test:1001'))
      .rejects.toMatchObject({ code: 'music-work-account-changed', httpStatus: 409 })
    await expect(service.unpublish('mw-team-1', undefined, '   '))
      .rejects.toMatchObject({ code: 'music-work-account-changed', httpStatus: 409 })
    expect(authenticatedWorldPost).not.toHaveBeenCalled()

    // Same account succeeds and forwards the exact captured session object (never undefined)
    activeSession = ownerSession
    await service.unpublish('mw-team-1', undefined, 'test:1001')
    await service.publish({ work_id: 'mw-team-1', publisher_type: 'team', team_id: 77 }, undefined, 'test:1001')
    expect(authenticatedWorldPost).toHaveBeenNthCalledWith(
      1, '/api/v1/music-works/unpublish', { work_id: 'mw-team-1' }, ownerSession, undefined,
    )
    expect(authenticatedWorldPost).toHaveBeenNthCalledWith(
      2, '/api/v1/music-works/publish', { work_id: 'mw-team-1', publisher_type: 'team', team_id: 77 }, ownerSession, undefined,
    )
  })

  it('invokes confirmPending execute synchronously with zero microtask gap after final event check (R3-005)', async () => {
    // 1. Without currentAccountScope: no await between snapshotEvents() and execute()
    const noScopeConv = new ArkmeConversationalConfirmation()
    const noScopeEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    let scheduleCancelOnRead = false
    let cancelMicrotaskRan = false
    const noScopeAgent = {
      id: SessionId('sync-confirm-no-scope'),
      session: {
        snapshotEvents: () => {
          if (scheduleCancelOnRead) {
            scheduleCancelOnRead = false
            queueMicrotask(() => {
              cancelMicrotaskRan = true
              noScopeEvents.push({
                seq: 99,
                type: 'agent/inbox/spliced',
                data: { target: 'next-step', start: 0, outcome: 'spliced', inserted: [{ id: 'late-cancel', source: { kind: 'user' }, content: [{ type: 'text', text: '取消' }] }] },
              })
            })
          }
          return [...noScopeEvents]
        },
      },
    } as unknown as Agent
    const prep1 = await noScopeConv.preparePending({
      agent: noScopeAgent, callId: CallId('sync-p1'), rootCallId: CallId('sync-p1'),
      operationKey: 'op_sync', arguments: { id: 1 }, question: '确认发布？',
    })
    noScopeEvents.push(
      { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: CallId('sync-p1'), source: { kind: 'tool', callId: CallId('sync-p1') }, content: [{ type: 'text', text: JSON.stringify(prep1) }], isError: false } } },
      { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prep1.question }] } } },
      { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } },
    )
    scheduleCancelOnRead = true
    let ranBeforeMicrotaskNoScope = false
    await noScopeConv.confirmPending({
      agent: noScopeAgent, callId: CallId('sync-c1'), rootCallId: CallId('sync-c1'),
      operationKey: 'op_sync',
      execute: async () => {
        ranBeforeMicrotaskNoScope = !cancelMicrotaskRan
        return 'ok'
      },
    })
    expect(ranBeforeMicrotaskNoScope).toBe(true)

    // 2. With currentAccountScope:
    //    (a) cancel queued during readAccountScope() aborts with zero write;
    //    (b) cancel queued via microtask during final snapshotEvents() cannot slip in before execute().
    let releaseScope!: () => void
    let scopeGate: Promise<void> | undefined
    let onScopeResolved: (() => void) | undefined
    const scopedConv = new ArkmeConversationalConfirmation({
      currentAccountScope: async () => {
        if (scopeGate !== undefined) await scopeGate
        onScopeResolved?.()
        return 'test:1001'
      },
    })
    const scopedEventsA: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    const scopedAgentA = { id: SessionId('sync-confirm-scoped-cancel'), session: { snapshotEvents: () => [...scopedEventsA] } } as unknown as Agent
    const prepA = await scopedConv.preparePending({
      agent: scopedAgentA, callId: CallId('sync-pa'), rootCallId: CallId('sync-pa'),
      operationKey: 'op_sync', arguments: { id: 2 }, question: '确认发布？',
    })
    scopedEventsA.push(
      { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: CallId('sync-pa'), source: { kind: 'tool', callId: CallId('sync-pa') }, content: [{ type: 'text', text: JSON.stringify(prepA) }], isError: false } } },
      { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prepA.question }] } } },
      { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } },
    )
    scopeGate = new Promise<void>(resolve => { releaseScope = resolve })
    const executeA = vi.fn(async () => 'should-not-run')
    const commitA = scopedConv.confirmPending({
      agent: scopedAgentA, callId: CallId('sync-ca'), rootCallId: CallId('sync-ca'),
      operationKey: 'op_sync', execute: executeA,
    })
    scopedEventsA.push({
      seq: 4, type: 'agent/inbox/spliced',
      data: { target: 'next-step', start: 0, outcome: 'spliced', inserted: [{ id: 'cancel-a', source: { kind: 'user' }, content: [{ type: 'text', text: '取消' }] }] },
    })
    releaseScope()
    await expect(commitA).rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(executeA).not.toHaveBeenCalled()

    scopeGate = undefined
    const scopedEventsB: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    let armCancelOnNextReadB = false
    let cancelMicrotaskRanB = false
    const scopedAgentB = {
      id: SessionId('sync-confirm-scoped-final'),
      session: {
        snapshotEvents: () => {
          if (armCancelOnNextReadB) {
            armCancelOnNextReadB = false
            queueMicrotask(() => {
              cancelMicrotaskRanB = true
              scopedEventsB.push({
                seq: 99, type: 'agent/inbox/spliced',
                data: { target: 'next-step', start: 0, outcome: 'spliced', inserted: [{ id: 'late-cancel-b', source: { kind: 'user' }, content: [{ type: 'text', text: '取消' }] }] },
              })
            })
          }
          return [...scopedEventsB]
        },
      },
    } as unknown as Agent
    const prepB = await scopedConv.preparePending({
      agent: scopedAgentB, callId: CallId('sync-pb'), rootCallId: CallId('sync-pb'),
      operationKey: 'op_sync', arguments: { id: 3 }, question: '确认发布？',
    })
    scopedEventsB.push(
      { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: CallId('sync-pb'), source: { kind: 'tool', callId: CallId('sync-pb') }, content: [{ type: 'text', text: JSON.stringify(prepB) }], isError: false } } },
      { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prepB.question }] } } },
      { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } },
    )
    onScopeResolved = () => { armCancelOnNextReadB = true }
    let ranBeforeMicrotaskScoped = false
    await scopedConv.confirmPending({
      agent: scopedAgentB, callId: CallId('sync-cb'), rootCallId: CallId('sync-cb'),
      operationKey: 'op_sync',
      execute: async () => {
        ranBeforeMicrotaskScoped = !cancelMicrotaskRanB
        return 'ok'
      },
    })
    onScopeResolved = undefined
    expect(ranBeforeMicrotaskScoped).toBe(true)
  })
})
