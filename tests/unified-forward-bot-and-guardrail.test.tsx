// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../src/types.js'
import { projectBotChatDirectory } from '../src/bot-chat-directory-projection.js'
import { BotService, arkmeNormalizeBotProvider } from '../src/services/bot-service.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { UnifiedForwardDialog } from '../src/client/UnifiedForwardDialog.js'
import { TeamForwardDialog } from '../src/client/TeamForwardDialog.js'
import { TeamForwardAttempt } from '../src/client/team-forward-attempt.js'
import { SourceForwardAttempt } from '../src/client/source-forward-attempt.js'
import { RecordingTranscriptForward } from '../src/client/recordings/RecordingTranscriptForward.js'
import { createRecordingForwardAttempt } from '../src/client/recordings/recording-forward-client.js'
import { recordingForwardTargetKey } from '../src/client/recordings/recording-forward-attempt.js'
import {
  arkmeBotAllowsForward,
  forwardTargetKey,
  forwardTargetSubtitle,
  projectUnifiedForwardTargets,
  searchForwardRows,
} from '../src/client/unified-forward-targets.js'
import { openResolvedForwardTarget } from '../src/client/UnifiedForwardDialog.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { subscribeTeamMessageOpen } from '../src/client/team-messaging-events.js'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  phone: vi.fn(),
  auth: { status: 'authenticated' as const, environment: 'prod' as const, userId: 11 },
}))

vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
vi.mock('../src/client/social-action-guard.js', () => ({ requirePhoneForSocialAction: mocks.phone }))
vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => ({ auth: mocks.auth }),
    subscribe: () => () => {},
  },
}))
vi.mock('../src/client/ArkmeAvatar.js', () => ({
  ArkmeDirectorySourceAvatar: ({ source }: { source: { displayName?: string } }) => <span data-avatar-kind="source">{source.displayName ?? ''}</span>,
  ArkmeUserAvatar: ({ label, senderKind }: { label?: string; senderKind?: string }) => <span data-avatar-kind={senderKind ?? 'user'}>{label ?? ''}</span>,
}))
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamChannelAvatar: () => null }))
vi.mock('../src/client/team-avatar-image-runtime.js', () => ({ teamAvatarImages: {} }))

const makeChatBot = (id: string, name: string, overrides: Partial<ArkmeBotSummary> = {}): ArkmeBotSummary => ({
  botRef: `bot-ref-${id}`,
  directoryKey: `bot-dir-${id}`,
  name,
  provider: 'openclaw',
  status: 'online',
  description: '',
  directChatAvailable: true,
  privateChatOutboundEnabled: true,
  conversationProjection: 'chat',
  chatSourceKey: `11:chat-${id}`,
  createdAtMillis: 1_000,
  latestMessageAtMillis: 1_000,
  conversationListActivityAtMillis: 1_000,
  latestMessagePreview: '',
  unreadCount: 0,
  ...overrides,
})

const makeLegacyBot = (id: string, name: string, provider: 'webhook' | 'openclaw' = 'webhook'): ArkmeBotSummary => ({
  botRef: `legacy-bot-${id}`,
  directoryKey: `legacy-dir-${id}`,
  name,
  provider,
  status: provider === 'webhook' ? 'unknown' : 'offline',
  description: '',
  directChatAvailable: true,
  conversationProjection: 'record',
  createdAtMillis: 500,
  latestMessageAtMillis: 500,
  conversationListActivityAtMillis: 500,
  latestMessagePreview: '',
  unreadCount: 0,
})

const makeSource = (key: string, displayName: string, overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem => ({
  kind: 'private_chat',
  sourceKey: key,
  sourceRef: `source-ref-${key}`,
  displayName,
  activeAtMillis: 2_000,
  unreadCount: 0,
  directMessageAdmissionApplicable: true,
  ...overrides,
})

/** Sanitized golden dataset modeled after prod user_id=11 (7 Chat-owned bots [1 in top chats, 6 unpaginated], 12 legacy Subject-owned bots, 1 group with bots). */
function seedId11Directory(options: { hideAntigravity?: boolean; hideTranslator?: boolean } = {}) {
  const antigravity = makeChatBot('antigravity', '开工 · Antigravity', {
    latestMessageAtMillis: 9_000,
    conversationListActivityAtMillis: 9_000,
    latestMessagePreview: '已收到反馈工单',
  })
  const personaBots = [
    makeChatBot('translator', '地道英文翻译', { provider: 'persona', status: 'unknown', latestMessageAtMillis: 800, conversationListActivityAtMillis: 800 }),
    makeChatBot('laowang', '隔壁老王', { provider: 'persona', status: 'unknown', latestMessageAtMillis: 700, conversationListActivityAtMillis: 700 }),
    makeChatBot('xiaonuan3', '小暖三', { provider: 'persona', status: 'unknown', latestMessageAtMillis: 600, conversationListActivityAtMillis: 600 }),
    makeChatBot('xiaonuan2', '小暖二', { provider: 'persona', status: 'unknown', latestMessageAtMillis: 500, conversationListActivityAtMillis: 500 }),
    makeChatBot('xiaonuan1', '小暖', { provider: 'persona', status: 'unknown', latestMessageAtMillis: 400, conversationListActivityAtMillis: 400 }),
    makeChatBot('ahuai', '阿怀', { provider: 'persona', status: 'offline', latestMessageAtMillis: 300, conversationListActivityAtMillis: 300 }),
  ]
  const legacyBots = Array.from({ length: 12 }, (_, idx) => makeLegacyBot(String(idx), `旧机器人${String(idx)}`, idx % 2 === 0 ? 'webhook' : 'openclaw'))
  const deniedBot = makeChatBot('denied', '失权Bot', { conversationAccessDenied: true })

  // Only Antigravity appears in /chats/list top 50 (raw sources); the 6 persona bots are outside pagination.
  const rawSources: ArkmeSourceItem[] = [
    makeSource('11:chat-antigravity', '未命名会话', {
      sourceRef: 'sealed-antigravity-source',
      activeAtMillis: 9_000,
      directMessageAdmissionApplicable: false,
    }),
    makeSource('11:human-colleague', '人类同事', { activeAtMillis: 5_000 }),
    makeSource('11:group-internal', '即我内部沟通', { kind: 'group_chat', activeAtMillis: 10_000, directMessageAdmissionApplicable: false }),
  ]
  const selfTarget: ArkmeSourceItem = {
    kind: 'send_to_self',
    sourceRef: 'sealed-self',
    displayName: '发给自己',
    activeAtMillis: 100,
    unreadCount: 0,
  }
  const allBots = [antigravity, ...personaBots, ...legacyBots, deniedBot]
  const visibility = [
    ...rawSources.map(s => ({ entryKind: 'source' as const, entryRef: s.sourceRef, hidden: false })),
    ...allBots.map(b => ({
      entryKind: 'bot' as const,
      entryRef: b.botRef,
      hidden: (options.hideAntigravity && b.botRef === antigravity.botRef)
        || (options.hideTranslator && b.botRef === personaBots[0]!.botRef)
        || false,
    })),
  ]

  arkmeChatDirectory.activateAccount('prod:11')
  arkmeChatDirectory.applyHostPage({
    directory: 'root',
    items: rawSources,
    hasMore: false,
    projection: {
      phase: 'complete',
      revision: 1,
      cachedAtMillis: Date.now(),
      pendingChanges: false,
      bots: allBots,
      visibility,
      sendToSelf: selfTarget,
      botPinnedKeys: [],
    },
  })
  return { antigravity, personaBots, legacyBots, deniedBot, allBots, visibility, rawSources, selfTarget }
}

describe('unified forward target directory: personal Bots & id11 golden parity', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mocks.call.mockReset()
    mocks.phone.mockReset().mockResolvedValue(undefined)
    mocks.call.mockImplementation(async (op: string, params?: { botRef?: string }) => {
      if (op === 'sources.self-target') return { kind: 'send_to_self', sourceRef: 'sealed-self', displayName: '发给自己', activeAtMillis: 100, unreadCount: 0 }
      if (op === 'sources.list') return { directory: 'root', items: [], hasMore: false }
      if (op === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (op === 'directory.bot.open-chat') {
        return {
          kind: 'private_chat',
          sourceRef: `opened-source-for-${params?.botRef ?? ''}`,
          displayName: '地道英文翻译',
          activeAtMillis: 0,
          unreadCount: 0,
        }
      }
      throw new Error(`unexpected op: ${op}`)
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    arkmeChatDirectory.activateAccount(undefined)
    vi.unstubAllGlobals()
  })

  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
  const targetButtons = () => [...dialog().querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
  const findRow = (text: string) => targetButtons().find(button => button.textContent?.includes(text))
  const searchInput = () => dialog().querySelector<HTMLInputElement>('input[aria-label="搜索转发对象"]')!
  const submitButton = (label = '发送转发') => dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  const click = async (el: HTMLElement) => { await act(async () => { el.click() }) }
  const typeSearch = async (value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(searchInput(), value)
      searchInput().dispatchEvent(new Event('input', { bubbles: true }))
      searchInput().dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('projects all 7 Chat-owned bots with zero duplicates and excludes all 12 legacy Subject-owned + access-denied bots', () => {
    const antigravity = makeChatBot('antigravity', '开工 · Antigravity', { latestMessageAtMillis: 9_000, conversationListActivityAtMillis: 9_000 })
    const legacy = makeLegacyBot('legacy', '旧Webhook通知')
    const denied = makeChatBot('denied', '失权Bot', { conversationAccessDenied: true })
    expect(arkmeBotAllowsForward(antigravity)).toBe(true)
    expect(arkmeBotAllowsForward(legacy)).toBe(false)
    expect(arkmeBotAllowsForward(denied)).toBe(false)

    // Even if raw sources accidentally still includes the bot's private_chat row, projectUnifiedForwardTargets deduplicates by chatSourceKey.
    const rows = projectUnifiedForwardTargets(
      [
        { source: makeSource('11:chat-antigravity', '未命名会话', { activeAtMillis: 9_000 }), pinned: false, activeAtMillis: 9_000 },
        { source: makeSource('11:group-internal', '即我内部沟通', { kind: 'group_chat', activeAtMillis: 10_000 }), pinned: false, activeAtMillis: 10_000 },
      ],
      [],
      {},
      true,
      [],
      [
        { bot: antigravity, pinned: false, activeAtMillis: 9_000 },
        { bot: legacy, pinned: false, activeAtMillis: 500 },
        { bot: denied, pinned: false, activeAtMillis: 400 },
      ],
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ kind: 'target', target: { kind: 'source', source: { kind: 'group_chat', displayName: '即我内部沟通' } } })
    expect(rows[1]).toMatchObject({ kind: 'target', target: { kind: 'bot', bot: { name: '开工 · Antigravity' } } })
    expect(forwardTargetKey(rows[1]!.kind === 'target' ? rows[1]!.target : { kind: 'bot', bot: antigravity })).toBe('private_chat:11:chat-antigravity')

    // Search penetrates hidden bot rows without duplicating visible ones.
    const hiddenBotRow = { kind: 'target' as const, target: { kind: 'bot' as const, bot: makeChatBot('hidden', '已隐藏助手') }, pinned: false, activeAtMillis: 100 }
    expect(searchForwardRows(rows, '', {}, undefined, [hiddenBotRow])).toHaveLength(2)
    const found = searchForwardRows(rows, '隐藏', {}, undefined, [hiddenBotRow])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'target', target: { kind: 'bot', bot: { name: '已隐藏助手' } } })
  })

  it('TeamForwardDialog and ordinary UnifiedForwardDialog expose the exact same 7 personal Bots (including 开工 · Antigravity) and deliver without phone guard', async () => {
    seedId11Directory()
    // Simulate account without phone bound: human DM guard rejects, but own personal Bot MUST succeed!
    mocks.phone.mockRejectedValue(new Error('绑定手机号后即可发送消息'))

    const teamSender = vi.fn().mockResolvedValue({ itemUid: 'team-to-bot-ok', localState: 'synced' })
    const teamAttempt = new TeamForwardAttempt('team-conv', [{ messageRef: 'ext-msg-1', version: 1 }, { messageRef: 'ext-msg-2', version: 1 }], teamSender)
    const teamComplete = vi.fn()

    await act(async () => {
      root.render(
        <TeamForwardDialog
          accountKey="prod:11"
          attempt={teamAttempt}
          previewTitle="转发 2 条消息"
          previewSubtitle="外部用户反馈"
          onClose={() => {}}
          onComplete={teamComplete}
        />,
      )
    })

    const teamVisibleNames = targetButtons().map(btn => btn.textContent ?? '')
    expect(teamVisibleNames.some(text => text.includes('开工 · Antigravity'))).toBe(true)
    expect(teamVisibleNames.some(text => text.includes('地道英文翻译'))).toBe(true)
    expect(teamVisibleNames.some(text => text.includes('阿怀') && text.includes('Bot · 离线'))).toBe(true)
    expect(teamVisibleNames.some(text => text.includes('旧机器人'))).toBe(false)
    expect(teamVisibleNames.some(text => text.includes('失权Bot'))).toBe(false)
    expect(teamVisibleNames.filter(text => text.includes('开工 · Antigravity'))).toHaveLength(1)

    // Select 开工 · Antigravity (already in raw sources -> zero open-chat RPC) and send from Team channel!
    await click(findRow('开工 · Antigravity')!)
    expect(findRow('开工 · Antigravity')!.getAttribute('aria-pressed')).toBe('true')
    await click(submitButton())
    expect(mocks.phone).not.toHaveBeenCalled()
    expect(mocks.call.mock.calls.filter(([op]) => op === 'directory.bot.open-chat')).toHaveLength(0)
    expect(teamSender).toHaveBeenCalledOnce()
    expect(teamSender.mock.calls[0]![0].target).toEqual({ kind: 'source', sourceRef: 'sealed-antigravity-source' })
    expect(teamComplete).toHaveBeenCalledOnce()

    // Compare ordinary chat forward target list -> exact same candidate names!
    const chatSender = vi.fn().mockResolvedValue({ itemUid: 'chat-to-bot-ok', localState: 'synced' })
    const chatAttempt = new SourceForwardAttempt('human-source', ['act-1'], 11, chatSender)
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="prod:11"
          attempt={chatAttempt}
          preflightSelection={false}
          previewTitle="私聊消息"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })
    expect(targetButtons().map(btn => btn.textContent ?? '')).toEqual(teamVisibleNames)
  })

  it('penetrates sidebar dismissal on search and lazily resolves unopened/unpaginated Bot via directory.bot.open-chat only on submit', async () => {
    seedId11Directory({ hideTranslator: true })
    mocks.phone.mockRejectedValue(new Error('绑定手机号后即可发送消息'))
    const sender = vi.fn().mockResolvedValue({ itemUid: 'lazy-bot-ok', localState: 'synced' })
    const attempt = new TeamForwardAttempt('team-conv', [{ messageRef: 'ext-msg-1', version: 1 }], sender)
    const complete = vi.fn()

    await act(async () => {
      root.render(
        <TeamForwardDialog
          accountKey="prod:11"
          attempt={attempt}
          previewTitle="转发反馈"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={complete}
        />,
      )
    })

    // Hidden bot is NOT in default list.
    expect(findRow('地道英文翻译')).toBeUndefined()
    // Searching penetrates hidden status!
    await typeSearch('翻译')
    const translatorBtn = findRow('地道英文翻译')
    expect(translatorBtn).toBeDefined()

    // Selecting does NOT trigger directory.bot.open-chat yet AND keeps selection retained.
    await click(translatorBtn!)
    expect(findRow('地道英文翻译')!.getAttribute('aria-pressed')).toBe('true')
    expect(mocks.call.mock.calls.filter(([op]) => op === 'directory.bot.open-chat')).toHaveLength(0)

    // Submitting lazily calls directory.bot.open-chat with restoreVisibility: false, normalizes sourceKey, skips phone guard, and sends!
    await click(submitButton())
    expect(mocks.phone).not.toHaveBeenCalled()
    expect(mocks.call).toHaveBeenCalledWith(
      'directory.bot.open-chat',
      { botRef: 'bot-ref-translator', restoreVisibility: false, expectedChatSourceKey: '11:chat-translator' },
      expect.any(AbortSignal),
    )
    expect(sender).toHaveBeenCalledOnce()
    expect(sender.mock.calls[0]![0].target).toEqual({ kind: 'source', sourceRef: 'opened-source-for-bot-ref-translator' })
    expect(complete).toHaveBeenCalledOnce()
  })

  it('normalizes persona Bots end-to-end in BotService.listBots + openBotChat, strips privacy-locked Bot previews, and normalizes recording self keys (R1 F3/F5/F6)', async () => {
    expect(arkmeNormalizeBotProvider('persona')).toBe('persona')
    expect(arkmeNormalizeBotProvider('openclaw')).toBe('openclaw')
    expect(arkmeNormalizeBotProvider('webhook')).toBe('webhook')
    expect(arkmeNormalizeBotProvider('invalid')).toBeUndefined()

    const runtime = {
      requireSession: vi.fn().mockResolvedValue({ userId: 11, environment: 'prod' }),
      authenticatedBotPost: vi.fn(async (path: string) => {
        if (path === '/api/v1/bot/private-chat/open') return { chat_session_uid: 'ef1b5689' }
        return {
          bots: [
            { bot_id: '76dd03bc', name: '开工 · Antigravity', provider: 'openclaw', status: 'online', chat_session_uid: 'd03bcecc', subject_uid: '' },
            { bot_id: 'e5b4987c', name: '地道英文翻译', provider: 'persona', status: 'default', chat_session_uid: 'ef1b5689', subject_uid: '' },
            { bot_id: 'legacy-1', name: '旧机器人', provider: 'webhook', status: 'default', chat_session_uid: '', subject_uid: '178776_botlegacy1' },
          ],
        }
      }),
      stateStore: { uniqueCode: vi.fn().mockResolvedValue('unit-secret-key') },
    }
    const sourceService = {
      chatDirectorySourceKey: vi.fn(async (_uid: number, chatUid: string) => `11:${chatUid}`),
      sealSourceRef: vi.fn(async (_uid: number, _kind: string, chatUid: string) => `sealed-for-${chatUid}`),
      setChatSourceByKey: vi.fn(),
    }
    const botService = new BotService(runtime as never, sourceService as never)
    const listed = await botService.listBots()
    expect(listed.items.map(item => [item.name, item.provider, item.conversationProjection, item.privateChatOutboundEnabled])).toEqual([
      ['开工 · Antigravity', 'openclaw', 'chat', true],
      ['地道英文翻译', 'persona', 'chat', true],
      ['旧机器人', 'webhook', 'record', false],
    ])
    const persona = listed.items.find(item => item.provider === 'persona')!
    const opened = await botService.openBotChat(persona.botRef)
    expect(opened.sourceRef).toBe('sealed-for-ef1b5689')

    // F5: privacyLocked chat source must strip Bot's cached latestMessagePreview in projection AND subtitle/search.
    const lockedSource = makeSource('11:chat-locked', '已锁定Bot', { privacyLocked: true, activeAtMillis: 1_000 })
    const botWithStalePreview = makeChatBot('locked', '隐私锁Bot', {
      chatSourceKey: '11:chat-locked',
      latestMessageAtMillis: 5_000,
      latestMessagePreview: '绝密隐私摘要',
    })
    const projected = projectBotChatDirectory([lockedSource], [botWithStalePreview])
    expect(projected.bots[0]?.latestMessagePreview).toBeUndefined()
    const subtitle = forwardTargetSubtitle({ kind: 'bot', bot: botWithStalePreview, source: lockedSource })
    expect(subtitle).toBe('Bot')
    expect(subtitle).not.toContain('绝密隐私摘要')

    // F3: recordingForwardTargetKey normalizes default_category and send_to_self to identical 'send_to_self' key.
    expect(recordingForwardTargetKey({ kind: 'send_to_self', sourceRef: 's1', displayName: '发给自己', activeAtMillis: 0, unreadCount: 0 })).toBe('send_to_self')
    expect(recordingForwardTargetKey({ kind: 'default_category', sourceRef: 's2', displayName: '默认分类', activeAtMillis: 0, unreadCount: 0 })).toBe('send_to_self')
  })

  it('excludes access-denied and allowBots=false Bots from leaking back via raw private sources (R1 F4) and preserves Bot privacy when allowBots=false', async () => {
    const { allBots, visibility } = seedId11Directory()
    // Add a raw private_chat source whose sourceKey matches the denied Bot in directory.bots
    const snap = arkmeChatDirectory.getSnapshot()
    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: [
        ...snap.sources,
        makeSource('11:chat-denied', '失权Bot原私聊', { sourceRef: 'sealed-denied', activeAtMillis: 8_500 }),
      ],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 2,
        cachedAtMillis: Date.now(),
        pendingChanges: false,
        bots: allBots,
        visibility: [...visibility, { entryKind: 'source', entryRef: 'sealed-denied', hidden: false }],
        sendToSelf: snap.sendToSelf,
        botPinnedKeys: [],
      },
    })
    const sender = vi.fn().mockResolvedValue({ itemUid: 'ok', localState: 'synced' })
    const attempt = new SourceForwardAttempt('human-source', ['act-1'], 11, sender)
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="prod:11"
          attempt={attempt}
          capabilities={{ allowBots: false }}
          preflightSelection={false}
          previewTitle="测试"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })
    const labels = targetButtons().map(btn => btn.textContent ?? '')
    expect(labels.some(t => t.includes('开工 · Antigravity'))).toBe(false)
    expect(labels.some(t => t.includes('失权Bot'))).toBe(false)
    expect(labels.some(t => t.includes('人类同事'))).toBe(true)
  })

  it('covers R2 F1/F3/F4/F5/F6: banner target navigation, revoked Bot blocked on retry, partial-success disables sent rows, cold-started directory botRef resolves in openBotChat, and keyless recording source rejected', async () => {
    // R2 F1: openResolvedForwardTarget routes bot -> openBotConversation, team -> openTeamMessages, plain source -> openSource.
    const openBotSpy = vi.spyOn(arkmeUi, 'openBotConversation').mockImplementation(() => {})
    const teamOpened: unknown[] = []
    const stopTeam = subscribeTeamMessageOpen(intent => { teamOpened.push(intent) })
    const sourceOpened: unknown[] = []
    try {
      const bot = makeChatBot('ag', '开工 · Antigravity')
      const src = makeSource('11:chat-ag', '开工 · Antigravity')
      openResolvedForwardTarget({ kind: 'source', source: src, bot }, s => sourceOpened.push(s))
      expect(openBotSpy).toHaveBeenCalledWith(bot)
      expect(sourceOpened).toHaveLength(0)

      openResolvedForwardTarget({ kind: 'source', source: src }, s => sourceOpened.push(s))
      expect(sourceOpened).toEqual([src])

      const conv = { key: 't1', ref: 'tref', side: 'team', channel: { name: '团队', enabled: true }, visitor: { nickname: '客' }, blocked: false } as never
      openResolvedForwardTarget({ kind: 'team', conversation: conv }, s => sourceOpened.push(s))
      expect(teamOpened).toHaveLength(1)
    } finally {
      openBotSpy.mockRestore()
      stopTeam()
    }

    // R2 F3 & F4: partial failure disables succeeded target (cannot re-select) and revoking failed Bot removes it & blocks retry.
    const { antigravity, allBots, visibility } = seedId11Directory()
    let failBot = true
    const sender = vi.fn().mockImplementation(async (cmd: { targetSourceRef?: string }) => {
      if (cmd.targetSourceRef === 'sealed-antigravity-source' && failBot) throw new Error('Bot 暂不可达')
      return { itemUid: `ok-${cmd.targetSourceRef}`, localState: 'synced' }
    })
    const attempt = new SourceForwardAttempt('src', ['a1'], 11, sender)
    const onComplete = vi.fn()
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="prod:11"
          attempt={attempt}
          preflightSelection={false}
          previewTitle="测试部分失败"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={onComplete}
        />,
      )
    })
    await click(findRow('人类同事')!)
    await click(findRow('开工 · Antigravity')!)
    await click(submitButton())
    // F4: succeeded row is disabled & not pressed; failed Bot stays pressed.
    expect(findRow('人类同事')!.disabled).toBe(true)
    expect(findRow('人类同事')!.getAttribute('aria-pressed')).toBe('false')
    expect(attempt.hasSent('private_chat:11:human-colleague')).toBe(true)
    expect(findRow('开工 · Antigravity')!.getAttribute('aria-pressed')).toBe('true')

    // F3: Now push conversationAccessDenied for Antigravity -> Bot disappears and selection is immediately revoked.
    const snap = arkmeChatDirectory.getSnapshot()
    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: snap.sources,
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 3,
        cachedAtMillis: Date.now(),
        pendingChanges: false,
        bots: allBots.map(b => b.botRef === antigravity.botRef ? { ...b, conversationAccessDenied: true } : b),
        visibility,
        sendToSelf: snap.sendToSelf,
        botPinnedKeys: [],
      },
    })
    await act(async () => { await Promise.resolve() })
    expect(findRow('开工 · Antigravity')).toBeUndefined()
    // When the sole remaining failed Bot is revoked while another target already succeeded,
    // clicking submit must reuse the confirmed receipt and complete without retrying the revoked Bot.
    const sendsBeforeComplete = sender.mock.calls.length
    await click(submitButton())
    expect(sender.mock.calls.length).toBe(sendsBeforeComplete)
    expect(onComplete).toHaveBeenCalledTimes(1)
    const completed = onComplete.mock.calls[0]![0]
    expect(completed).toHaveLength(1)
    expect(forwardTargetKey(completed[0])).toBe('private_chat:11:human-colleague')

    // R2 F5: cold-started restored directory botRef (different opaque token format, same botId) resolves cleanly via openBotChat.
    const runtime = {
      requireSession: vi.fn().mockResolvedValue({ userId: 11, environment: 'prod' }),
      authenticatedBotPost: vi.fn(async (path: string) => {
        if (path === '/api/v1/bot/private-chat/open') return { chat_session_uid: 'ef1b5689' }
        return {
          bots: [
            { bot_id: 'e5b4987c', name: '地道英文翻译', provider: 'persona', status: 'default', chat_session_uid: 'ef1b5689', subject_uid: '' },
          ],
        }
      }),
      stateStore: { uniqueCode: vi.fn().mockResolvedValue('unit-secret-key') },
    }
    const sourceService = {
      chatDirectorySourceKey: vi.fn(async (_uid: number, chatUid: string) => `11:${chatUid}`),
      sealSourceRef: vi.fn(async (_uid: number, _kind: string, chatUid: string) => `sealed-for-${chatUid}`),
      setChatSourceByKey: vi.fn(),
    }
    const botService = new BotService(runtime as never, sourceService as never)
    const listed = await botService.listBots()
    const coldBotService = new BotService(runtime as never, sourceService as never)
    const restored = await coldBotService.restoreDirectoryBots(listed.items, 11)
    expect(restored).toHaveLength(1)
    const openedFromRestored = await coldBotService.openBotChat(restored[0]!.botRef)
    expect(openedFromRestored.sourceRef).toBe('sealed-for-ef1b5689')

    // R2 F6: keyless recording forward source cannot collapse to empty key or be accepted as valid.
    expect(recordingForwardTargetKey({ kind: 'private_chat', sourceRef: '', displayName: '无键会话', activeAtMillis: 0, unreadCount: 0 })).toBe('')
  })

  it('covers R3 F1/F2/F3/F4: rejects session-changed and live access-denied Bot in openBotChat, evicts deleted Bot despite lingering raw source, and preserves selected self topics across folder re-entry', async () => {
    // R3 F4: BotService.openBotChat rejects live conversationAccessDenied BEFORE calling /api/v1/bot/private-chat/open.
    let liveDenied = false
    let liveChatUid = 'ef1b5689'
    const openCalls: string[] = []
    const runtime = {
      requireSession: vi.fn().mockResolvedValue({ userId: 11, environment: 'prod' }),
      authenticatedBotPost: vi.fn(async (path: string) => {
        if (path === '/api/v1/bot/private-chat/open') {
          openCalls.push(path)
          return { chat_session_uid: liveChatUid }
        }
        return {
          bots: [{
            bot_id: 'e5b4987c',
            name: '地道英文翻译',
            provider: 'persona',
            status: 'default',
            chat_session_uid: liveChatUid,
            subject_uid: '',
            ...(liveDenied ? { conversation_access_denied: true } : {}),
          }],
        }
      }),
      stateStore: { uniqueCode: vi.fn().mockResolvedValue('unit-secret-key') },
    }
    const sourceService = {
      chatDirectorySourceKey: vi.fn(async (_uid: number, chatUid: string) => `11:${chatUid}`),
      sealSourceRef: vi.fn(async (_uid: number, _kind: string, chatUid: string) => `sealed-for-${chatUid}`),
      setChatSourceByKey: vi.fn(),
    }
    const botService = new BotService(runtime as never, sourceService as never)
    const listed = await botService.listBots()
    const botRef = listed.items[0]!.botRef

    liveDenied = true
    await expect(botService.openBotChat(botRef, { expectedChatSourceKey: '11:ef1b5689' }))
      .rejects.toMatchObject({ code: 'bot-conversation-access-denied' })
    expect(openCalls).toHaveLength(0)

    // R3 F1: BotService.openBotChat rejects when chat_session_uid rotates away from expectedChatSourceKey.
    liveDenied = false
    liveChatUid = 'rotated-chat-uid'
    await expect(botService.openBotChat(botRef, { expectedChatSourceKey: '11:ef1b5689' }))
      .rejects.toMatchObject({ code: 'bot-chat-session-changed' })
    expect(openCalls).toHaveLength(0)

    // R3 F2: Deleting a Bot while its raw private_chat source lingers MUST evict the Bot selection (never silently fall back to source).
    const { antigravity, allBots, visibility } = seedId11Directory()
    const sender = vi.fn().mockRejectedValueOnce(new Error('Bot 暂不可达'))
    const attempt = new SourceForwardAttempt('src', ['a1'], 11, sender)
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="prod:11"
          attempt={attempt}
          preflightSelection={false}
          previewTitle="测试删除Bot"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })
    await click(findRow('开工 · Antigravity')!)
    await click(submitButton())
    expect(sender).toHaveBeenCalledTimes(1)
    expect(findRow('开工 · Antigravity')!.getAttribute('aria-pressed')).toBe('true')

    // Now remove Antigravity via updateBots (real deletion path) while raw private_chat source (`11:chat-antigravity`) remains in sources!
    await act(async () => {
      arkmeChatDirectory.updateBots(bots => bots.filter(b => b.botRef !== antigravity.botRef))
    })
    // Selection MUST have been evicted because target kind switched from 'bot' to plain 'source'.
    expect(submitButton()).toBeNull()

    // R3 F3: Selecting a personal topic, navigating back to root, and re-entering personal topics preserves the selected topic.
    seedId11Directory()
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'sources.list') {
        return {
          directory: 'self',
          items: [{ kind: 'topic', sourceKey: 'topic-1', sourceRef: 'ref-topic-1', displayName: '项目需求', activeAtMillis: 1000, unreadCount: 0 }],
          hasMore: false,
        }
      }
      return { kind: 'send_to_self', sourceRef: 'sealed-self', displayName: '发给自己', activeAtMillis: 100, unreadCount: 0 }
    })
    const topicSender = vi.fn().mockResolvedValue({ itemUid: 'ok', localState: 'synced' })
    const topicAttempt = new SourceForwardAttempt('src', ['a2'], 11, topicSender)
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="prod:11"
          attempt={topicAttempt}
          preflightSelection={false}
          previewTitle="测试主题重进"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="选择本人主题"]')!)
    await click(findRow('项目需求')!)
    expect(findRow('项目需求')!.getAttribute('aria-pressed')).toBe('true')
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="返回转发对象"]')!)
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="选择本人主题"]')!)
    expect(findRow('项目需求')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('exposes personal Bots in RecordingTranscriptForward via the same unified directory', async () => {
    seedId11Directory()
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'sources.self-target') return { kind: 'send_to_self', sourceRef: 'sealed-self', displayName: '发给自己', activeAtMillis: 100, unreadCount: 0 }
      if (op === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (op === 'recordings.forward') return { recordUid: 'rec-fwd-ok' }
      return { directory: 'root', items: [], hasMore: false }
    })
    const complete = vi.fn()
    const recAttempt = createRecordingForwardAttempt([{
      itemId: 'i1', itemRef: 'ref-i1', sessionKey: 's', transcriptSource: 'system', startAtMillis: 0, endAtMillis: 2000,
      speakerNumber: 1, speakerKey: 'sp', speakerColorIndex: 0, speakerLabel: '我', canBindSpeaker: true, isSelf: true, isBackground: false, text: '测试录音',
    }])

    await act(async () => {
      root.render(<RecordingTranscriptForward attempt={recAttempt} onClose={() => {}} onComplete={complete} />)
    })

    expect(findRow('开工 · Antigravity')).toBeDefined()
    await click(findRow('开工 · Antigravity')!)
    await click(submitButton('发送录音'))
    expect(mocks.call).toHaveBeenCalledWith('recordings.forward', expect.objectContaining({
      targetSourceRef: 'sealed-antigravity-source',
    }), expect.any(AbortSignal))
    expect(complete).toHaveBeenCalledWith('转发成功')
  })

  it('enforces architectural anti-drift guardrail: forward UI entries must not bypass UnifiedForwardDialog with bespoke sources.list pickers', () => {
    const unifiedEntries = [
      'src/client/ArkmeSidebar.tsx',
      'src/client/TeamForwardDialog.tsx',
      'src/client/ArkmeMessageActions.tsx',
      'src/client/recordings/RecordingTranscriptForward.tsx',
    ]
    for (const file of unifiedEntries) {
      const code = readFileSync(file, 'utf8')
      expect(code).toContain('UnifiedForwardDialog')
      expect(code).not.toContain('<ArkmeForwardTargetDialog')
    }
    expect(readFileSync('src/client/ArkmeMessageActions.tsx', 'utf8')).not.toMatch(/callArkme[^(]*\(\s*['"]sources\.list['"]/)
    expect(readFileSync('src/client/recordings/RecordingTranscriptForward.tsx', 'utf8')).not.toMatch(/callArkme[^(]*\(\s*['"]sources\.list['"]/)
    expect(readFileSync('src/client/ArkmeSidebar.tsx', 'utf8')).not.toContain('useForwardTargetDirectory')
    expect(readFileSync('src/client/ArkmeSidebar.tsx', 'utf8')).not.toContain('arkmeForwardableTargetSources')
  })
})
