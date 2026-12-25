import { describe, expect, it, vi } from 'vitest'
import { ArkmeUiController } from '../src/client/ui-controller.js'
import { arkmeContactsTab } from '../src/client/redesign/contacts/contacts-tab-store.js'

it('directory invalidation retains the content revision and stable view snapshot', () => {
  const controller = new ArkmeUiController()
  const view = controller.getViewSnapshot()
  controller.topicDirectoryChanged()
  expect(controller.getTopicDirectoryRevision()).toBe(1)
  expect(controller.getRecordRevision()).toBe(0)
  expect(controller.getViewSnapshot()).toBe(view)
})

describe('ArkmeUiController', () => {
  it('retains the selected team directory around an original group pane and restores ordinary navigation for a personal source',()=>{
    const controller=new ArkmeUiController()
    const channel={teamRef:'original-team-ref',jotmoId:'support',name:'Support'} as import('../src/team-app-contract.js').TeamChannel
    controller.showTeamConversation({kind:'team',teamRef:channel.teamRef,channel})
    const folder=controller.getSnapshot().teamDirectory
    const source={kind:'group_chat' as const,sourceRef:'opaque-proxy',sourceKey:'proxy-scope',displayName:'客户群',accessKind:'team_delegation' as const,teamWorkspace:{ref:'rotated-team-ref',jotmoId:'support'},activeAtMillis:1,unreadCount:0}
    controller.selectSource(source,true)
    expect(controller.getSnapshot()).toMatchObject({mode:'source',selectedSource:source,teamDirectory:folder,composerFocusRevision:1})
    expect(controller.getSnapshot().teamIntent).toBeUndefined()
    controller.selectSource({...source,sourceRef:'personal-source',sourceKey:'personal-scope',accessKind:'personal_membership'})
    expect(controller.getSnapshot().teamDirectory).toBeUndefined()
    controller.showConversationTarget(source,'message',1)
    expect(controller.getSnapshot().teamDirectory).toEqual({teamRef:'rotated-team-ref'})
    controller.resolveTeamDirectory('rotated-team-ref',channel)
    expect(controller.getSnapshot()).toMatchObject({mode:'source',teamDirectory:{channel},selectedSource:source})
    controller.closeTeamDirectory()
    expect(controller.getSnapshot().teamDirectory).toBeUndefined()
})

  it('returns from personal and team worlds without replacing the original world page', () => {
    const controller = new ArkmeUiController()
    controller.showWorld('mine')
    const revision = controller.getSnapshot().worldNavigationRevision
    controller.showUserWorld({ userId: 17, displayName: '个人' })
    controller.backFromWorld()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'world', worldInitialScope: 'mine', worldNavigationRevision: revision })
    expect(controller.getSnapshot().worldTarget).toBeUndefined()
    controller.showTeamWorld({ name: '团队', jotmoId: 'our_team' })
    controller.backFromWorld()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'world', worldInitialScope: 'mine', worldNavigationRevision: revision })
    expect(controller.getSnapshot().worldTeamTarget).toBeUndefined()
  })
  it('keeps team and personal World targets separate and restores a team detail entry', () => {
    const controller = new ArkmeUiController()
    controller.showUserWorld({ userId: 17, displayName: '个人' })
    controller.showTeamWorld({ name: '团队', jotmoId: 'our_team', returnTeamRef: 'sealed-team' })
    expect(controller.getSnapshot().worldTarget).toBeUndefined()
    expect(controller.getSnapshot().worldTeamTarget?.jotmoId).toBe('our_team')
    const select = vi.spyOn(arkmeContactsTab, 'select')
    controller.backFromWorld()
    expect(select).toHaveBeenCalledWith({ kind: 'team', teamRef: 'sealed-team' })
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', productMode: 'contacts' })
    expect(controller.getSnapshot().worldTeamTarget).toBeUndefined()
    controller.showTeamWorld({ name: '团队', jotmoId: 'our_team' })
    controller.showUserWorld({ userId: 18, displayName: '其他人' })
    expect(controller.getSnapshot().worldTeamTarget).toBeUndefined()
    expect(() => controller.showTeamWorld({ name: '团队', jotmoId: '' })).toThrow('团队世界身份无效')
    select.mockRestore()
  })
  it('publishes each Explore module change while retaining the conversation return target', () => {
    const controller = new ArkmeUiController(), listener = vi.fn()
    controller.showConversations()
    controller.subscribe(listener)
    controller.showExplore('anniversaries')
    const previous = controller.getViewSnapshot()
    controller.showExplore('goals')
    expect(controller.getViewSnapshot()).not.toBe(previous)
    expect(controller.getViewSnapshot()).toMatchObject({mode:'explore',exploreModule:'goals'})
    expect(listener).toHaveBeenCalledTimes(2)
    controller.showExplore('goals')
    expect(listener).toHaveBeenCalledTimes(2)
    controller.showConversations()
    expect(controller.getViewSnapshot().mode).not.toBe('explore')
  })
  it('opens a notification reply and clears that target on a new World navigation', () => {
    const controller = new ArkmeUiController()
    controller.showNotifications()
    controller.showWorldInteraction('reply-1')
    expect(controller.getSnapshot()).toMatchObject({ mode: 'world', worldInteractionRef: 'reply-1' })
    controller.showConversations()
    expect(controller.getSnapshot().mode).toBe('notifications')
    controller.showUserWorld({ userId: 7, displayName: '评论作者' })
    expect(controller.getSnapshot().worldInteractionRef).toBeUndefined()
    controller.showWorldInteraction('reply-2')
    controller.showWorld()
    expect(controller.getSnapshot().worldInteractionRef).toBeUndefined()
  })
  describe('restores the last conversation after visiting another product page', () => {
    const source = { sourceRef: 'retained-chat', kind: 'private_chat' as const, displayName: '保留的对话', activeAtMillis: 1, unreadCount: 0 }
    const bot = { botRef: 'retained-bot', name: '保留的 Bot', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true }
    const entries: Array<[string, (controller: ArkmeUiController) => void]> = [
      ['notifications', controller => controller.showNotifications()],
      ['arko', controller => controller.showArko()],
      ['source', controller => controller.selectSource(source)],
      ['bot', controller => controller.openBotConversation(bot)],
      ['harness', controller => controller.showHarness()],
      ['send_to_self', controller => controller.focusSendToSelf()],
    ]
    const pages: Array<[string, (controller: ArkmeUiController) => void]> = [
      ['world', controller => controller.showWorld('mine')],
      ['contacts', controller => controller.showContacts()],
      ['recordings', controller => controller.showRecordings()],
      ['arrangements', controller => controller.showArrangements()],
      ['calls', controller => controller.showCalls()],
      ['calendar', controller => controller.showCalendar()],
      ['extensions', controller => controller.showExtensions()],
    ]

    describe.each(entries)('%s', (_entry, select) => {
      it.each(pages)('returns from %s to the same selection', (_page, leave) => {
        const controller = new ArkmeUiController()
        controller.selectSource({ ...source, sourceRef: 'earlier-chat' })
        select(controller)
        const before = controller.getViewSnapshot()
        leave(controller)
        controller.showConversations()
        const after = controller.getViewSnapshot()
        expect(after.mode).toBe(before.mode)
        expect(after.selectedSource).toEqual(before.selectedSource)
        expect(after.selectedBot).toEqual(before.selectedBot)
        expect(after.calendarOpen).toBeUndefined()
        expect(after.productMode).toBeUndefined()
      })
    })

    it.each(entries.slice(0, 2))('replaces %s when the user explicitly selects another conversation', (_entry, select) => {
      const controller = new ArkmeUiController()
      select(controller)
      controller.showWorld()
      controller.showConversations()
      controller.selectSource(source)
      controller.showRecordings()
      controller.showConversations()
      expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
    })

    it.each(entries.slice(0, 2))('clears the remembered %s on account replacement and logout', (_entry, select) => {
      const controller = new ArkmeUiController()
      select(controller)
      controller.showWorld()
      controller.authChanged(true, true)
      controller.showConversations()
      expect(controller.getSnapshot()).toMatchObject({ mode: 'arko-home' })
      expect(controller.getSnapshot().selectedSource).toBeUndefined()
      select(controller)
      controller.authChanged(false)
      controller.authChanged(true)
      controller.showConversations()
      expect(controller.getSnapshot().mode).toBe('arko-home')
    })
  })

  it('returns from a contact personal World to that contact, while other personal Worlds return to World', () => {
    const controller = new ArkmeUiController()
    arkmeContactsTab.activateAccount('return-world-test')
    try {
      controller.showContacts()
      arkmeContactsTab.select({ kind: 'contact', contactRef: 'contact-a' })
      controller.showContactWorld({ userId: 88, contactRef: 'contact-a', displayName: 'Lucis' })
      controller.backFromWorld()
      expect(controller.getViewSnapshot()).toMatchObject({ mode: 'source', productMode: 'contacts' })
      expect(controller.getViewSnapshot().worldTarget).toBeUndefined()
      expect(arkmeContactsTab.getSnapshot().selection).toEqual({ kind: 'contact', contactRef: 'contact-a' })
      controller.showUserWorld({ userId: 12, displayName: 'Other' })
      controller.backFromWorld()
      expect(controller.getViewSnapshot().mode).toBe('world')
      expect(controller.getViewSnapshot().productMode).toBeUndefined()
      expect(controller.getViewSnapshot().worldTarget).toBeUndefined()
    } finally {
      arkmeContactsTab.activateAccount(undefined)
    }
  })
  it('navigates from contacts to a personal World using an opaque contact reference', () => {
    const controller = new ArkmeUiController()
    controller.showContacts()
    controller.showContactWorld({ userId: 88, contactRef: 'contact-a', displayName: 'Lucis' })
    expect(controller.getViewSnapshot()).toMatchObject({ mode: 'world', worldTarget: { contactRef: 'contact-a', displayName: 'Lucis' } })
    expect(controller.getViewSnapshot().productMode).toBeUndefined()
    controller.showContactWorld({ userId: 88, contactRef: 'contact-b', displayName: 'Lucis' })
    expect(controller.getViewSnapshot().worldTarget).toMatchObject({ contactRef: 'contact-b' })
    controller.showWorld()
    expect(controller.getViewSnapshot().worldTarget).toBeUndefined()
  })
  it('updates the private-chat header when only the peer membership changes', () => {
    const controller = new ArkmeUiController()
    const source = { sourceRef: 'private-1', kind: 'private_chat' as const, displayName: '同事', activeAtMillis: 0, unreadCount: 0, peerMemberType: 'svip' as const }
    controller.selectSource(source)
    expect(controller.updateSelectedSourceProjection({ ...source, peerMemberType: 'free' })).toBe(true)
    expect(controller.getViewSnapshot().selectedSource?.peerMemberType).toBe('free')
    expect(controller.updateSelectedSourceProjection({ ...source, sourceRef: 'other-peer', peerMemberType: 'vip' })).toBe(false)
  })

  it('keeps the view snapshot stable across projection-only invalidations', () => {
    const controller = new ArkmeUiController()
    const initial = controller.getViewSnapshot()

    controller.chatChanged()
    controller.recordChanged()

    expect(controller.getViewSnapshot()).toBe(initial)
    expect(controller.getChatRevision()).toBe(1)
    expect(controller.getRecordRevision()).toBe(1)

    controller.showWorld()
    expect(controller.getViewSnapshot()).not.toBe(initial)
    expect(controller.getViewSnapshot().mode).toBe('world')
  })

  it('publishes directory activity projection changes to the active conversation', () => {
    const controller = new ArkmeUiController()
    const listener = vi.fn()
    controller.subscribe(listener)
    const source = {
      sourceRef: 'source-1', kind: 'group_chat' as const, displayName: '项目群',
      latestPreview: '上一条', activeAtMillis: 1, unreadCount: 0, latestSequence: 8,
    }
    controller.selectSource(source)
    listener.mockClear()

    controller.selectSource({
      ...source,
      latestPreview: '刚发送的消息',
      activeAtMillis: 2,
      latestSequence: 9,
    })

    expect(listener).toHaveBeenCalledOnce()
    expect(controller.getSnapshot().selectedSource).toMatchObject({
      latestPreview: '刚发送的消息', activeAtMillis: 2, latestSequence: 9,
    })

    listener.mockClear()
    controller.selectSource({ ...source, displayName: '已重命名的项目群' })
    expect(listener).toHaveBeenCalledOnce()
    expect(controller.getSnapshot().selectedSource?.displayName).toBe('已重命名的项目群')
  })

  it('updates only the matching selected source projection without navigating back', () => {
    const controller = new ArkmeUiController()
    const first = {
      sourceRef: 'group-ref-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const,
      displayName: '项目一群', activeAtMillis: 1, unreadCount: 0,
    }
    const second = {
      sourceRef: 'group-ref-2', sourceKey: 'chat:group-2', kind: 'group_chat' as const,
      displayName: '项目二群', activeAtMillis: 2, unreadCount: 0,
    }
    controller.selectSource(first)

    expect(controller.updateSelectedSourceProjection({ ...first, sourceRef: 'group-ref-1-next', isMuted: true })).toBe(true)
    expect(controller.getSnapshot().selectedSource).toMatchObject({
      sourceKey: first.sourceKey,
      sourceRef: 'group-ref-1-next',
      isMuted: true,
    })
    expect(controller.getChatRevision()).toBe(0)

    controller.selectSource(second)
    expect(controller.updateSelectedSourceProjection({ ...first, displayName: '旧请求完成后的群名' })).toBe(false)
    expect(controller.getSnapshot().selectedSource).toEqual(second)
    expect(controller.getChatRevision()).toBe(0)
  })

  it('retains newer policy evidence when presentation is unchanged', () => {
    const controller = new ArkmeUiController()
    const source = { sourceRef: 'group-1', kind: 'group_chat' as const, displayName: '群', isMuted: false, isPinned: true }
    controller.selectSource({ ...source, chatPolicyUpdatedAtMillis: 1000, chatNotificationPolicyUpdatedAtMillis: 1000 })
    controller.updateSelectedSourceProjection({ ...source, chatPolicyUpdatedAtMillis: 3000, chatNotificationPolicyUpdatedAtMillis: 2000 })
    expect(controller.getSnapshot().selectedSource).toMatchObject({ chatPolicyUpdatedAtMillis: 3000, chatNotificationPolicyUpdatedAtMillis: 2000 })
  })

  it('clears Contacts mode on every non-Contacts route and authenticated account reset', () => {
    const controller = new ArkmeUiController()

    controller.showContacts()
    controller.showContactAdd()
    expect(controller.getSnapshot().productMode).toBeUndefined()

    controller.showContacts()
    controller.openExtensionShare('extension:share')
    expect(controller.getSnapshot().productMode).toBeUndefined()

    controller.showContacts()
    controller.authChanged(true)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source' })
    expect(controller.getSnapshot().productMode).toBeUndefined()
  })

  it('opens voiceprint management as its own utility surface', () => {
    const controller = new ArkmeUiController()
    controller.authChanged(true)

    controller.showVoiceprint()

    expect(controller.getSnapshot().mode).toBe('voiceprint')
  })
  it('isolates the recording view from message source selection and login changes', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1',
      kind: 'private_chat' as const,
      displayName: '小林',
      activeAtMillis: 1,
      unreadCount: 0,
    }

    controller.selectSource(source)
    controller.showRecordings()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'recordings',
    })

    controller.selectSource(source)
    controller.showCalendar()
    expect(controller.getSnapshot()).toMatchObject({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'source',
      selectedSource: source,
      calendarOpen: true,
    })
    controller.hideCalendar()
    expect(controller.getSnapshot().calendarOpen).toBeUndefined()

    controller.showWorld()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'world',
      worldInitialScope: 'all',
      worldNavigationRevision: 1,
    })

    controller.selectSource(source)
    controller.showArko()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'arko',
    })
    controller.authChanged(true)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'arko', authRevision: 1 })

    controller.selectSource(source)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
    controller.showRecordings()
    controller.authChanged(false)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'login' })
    expect(controller.getSnapshot().selectedSource).toBeUndefined()
  })

  it('opens DeepSeek Harness when a newly started client authenticates', () => {
    const controller = new ArkmeUiController()
    const listener = vi.fn()
    const unsubscribe = controller.subscribe(listener)
    const source = {
      sourceRef: 'source-1',
      kind: 'private_chat' as const,
      displayName: '小林',
      activeAtMillis: 1,
      unreadCount: 0,
    }

    controller.selectSource(source)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
    controller.focusSendToSelf()
    expect(controller.getSnapshot()).toEqual({ authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'source' })
    controller.showLogin()
    expect(controller.getSnapshot()).toEqual({ authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'login' })
    controller.authChanged(true)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'arko-home' })
    expect(controller.getSnapshot().selectedSource).toBeUndefined()
    expect(controller.getSnapshot().authRevision).toBe(1)
    controller.chatChanged()
    expect(controller.getSnapshot().chatRevision).toBe(1)
    expect(controller.getSnapshot().recordRevision).toBe(0)
    controller.recordChanged()
    expect(controller.getSnapshot().chatRevision).toBe(1)
    expect(controller.getSnapshot().recordRevision).toBe(1)
    expect(listener).toHaveBeenCalledTimes(6)
    unsubscribe()
  })

  it('opens and closes the Web login dialog without replacing the Harness conversation', () => {
    const controller = new ArkmeUiController()
    controller.showHarness()

    controller.openWebLoginDialog()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'harness', webLoginDialogOpen: true })

    controller.closeWebLoginDialog()
    expect(controller.getSnapshot()).toEqual({ authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'harness' })
  })

  it('opens search without retaining a conversation source', () => {
    const controller = new ArkmeUiController()
    controller.selectSource({
      sourceRef: 'source-1', kind: 'topic', displayName: '主题', activeAtMillis: 1, unreadCount: 0,
    })

    controller.showSearch()

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'search',
    })
  })

  it('requests a tag search dialog without replacing the active conversation', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人', activeAtMillis: 1, unreadCount: 0,
    }
    controller.selectSource(source)
    controller.showTagSearch('＃项目')

    expect(controller.getSnapshot()).toMatchObject({
      mode: 'source', selectedSource: source, searchTarget: { revision: 1, query: '#项目' },
    })

    controller.consumeSearchTarget(1)
    expect(controller.getSnapshot().searchTarget).toBeUndefined()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
  })

  it('opens calls without retaining a conversation source', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人', activeAtMillis: 1, unreadCount: 0,
    }
    controller.selectSource(source)

    controller.showCalls()

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'calls',
    })
    controller.showConversations()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
  })

  it('opens contact add above the current conversation and restores that conversation when closed', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1', kind: 'private_chat', displayName: '联系人', activeAtMillis: 1, unreadCount: 0,
    } as const
    controller.selectSource(source)
    controller.showContactAdd()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'contact-add',
      selectedSource: source,
    })
    controller.showConversations()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
  })

  it('opens the marketplace page without retaining a conversation or recording target', () => {
    const controller = new ArkmeUiController()
    controller.showRecordingTarget(20260821, 1000)
    controller.showExtensions()

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'extensions',
    })
  })

  it.each([undefined, 7, '6690025278483443577'])('opens and consumes an exact conversation message target for %s', (ownerId) => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-search', kind: 'group_chat', displayName: '发布会项目群', activeAtMillis: 1, unreadCount: 0,
    } as const

    controller.showConversationTarget(source, 'record-search-1', 123, ownerId)
    const target = controller.getSnapshot().conversationTarget
    expect(controller.getSnapshot()).toMatchObject({
      mode: 'source', selectedSource: source,
      conversationTarget: { itemUid: 'record-search-1', sendAtMillis: 123, ...(ownerId === undefined ? {} : { recordOwnerUserId: ownerId }) },
    })

    controller.consumeConversationTarget(target?.revision ?? 0)
    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
    expect(controller.getSnapshot().conversationTarget).toBeUndefined()
  })

  it('opens the marketplace with an exact author filter and clears it for normal marketplace navigation', () => {
    const controller = new ArkmeUiController()

    controller.showAuthorExtensions(7, '  Lucis   测试  ')

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'extensions',
      extensionAuthorFilter: { ownerUserId: 7, ownerName: 'Lucis 测试' },
    })

    controller.showExtensions()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0,
      chatRevision: 0,
      recordRevision: 0,
      topicDirectoryRevision: 0,
      mode: 'extensions',
    })
    expect(() => { controller.showAuthorExtensions(0, '无效') }).toThrow('插件作者用户 ID')
  })

  it('opens one user World homepage and clears the target when returning to the public World', () => {
    const controller = new ArkmeUiController()
    const listener = vi.fn()
    controller.subscribe(listener)

    controller.showUserWorld({
      userId: 7,
      displayName: '  Lucis   测试  ',
      avatarFallback: { kind: 'phone_default', colorIndex: 3, label: 'L' },
    })
    expect(controller.getSnapshot()).toMatchObject({
      mode: 'world',
      worldTarget: {
        userId: 7,
        displayName: 'Lucis 测试',
        avatarFallback: { kind: 'phone_default', colorIndex: 3, label: 'L' },
      },
    })

    controller.showUserWorld({
      userId: 7,
      displayName: 'Lucis 测试',
      avatarFallback: { kind: 'phone_default', colorIndex: 3, label: 'L' },
    })
    expect(listener).toHaveBeenCalledTimes(1)

    controller.showWorld()
    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'world',
      worldInitialScope: 'all', worldNavigationRevision: 1,
    })
    expect(() => { controller.showUserWorld({ userId: 0, displayName: '无效' }) }).toThrow('世界用户 ID')
  })

  it('opens calls without retaining a conversation source', () => {
    const controller = new ArkmeUiController()
    controller.selectSource({
      sourceRef: 'source-1', kind: 'private_chat', displayName: '小林', activeAtMillis: 1, unreadCount: 0,
    })

    controller.showCalls()

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'calls',
    })
  })

  it('clears the previous account selection when authentication changes accounts', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1', kind: 'topic' as const, displayName: '旧账号主题', activeAtMillis: 1, unreadCount: 0,
    }
    controller.selectSource(source)

    controller.authChanged(true, true)

    expect(controller.getSnapshot()).toMatchObject({ mode: 'source' })
    expect(controller.getSnapshot().selectedSource).toBeUndefined()
  })

  it('opens the plugin page without retaining a conversation source', () => {
    const controller = new ArkmeUiController()
    controller.selectSource({
      sourceRef: 'source-1', kind: 'topic', displayName: '主题', activeAtMillis: 1, unreadCount: 0,
    })

    controller.showExtensions()

    expect(controller.getSnapshot()).toEqual({
      authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'extensions',
    })
  })

  it('returns from a utility page to the retained conversation', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-1', kind: 'group_chat' as const, displayName: '产品群', activeAtMillis: 1, unreadCount: 0,
    }
    controller.selectSource(source)
    controller.showRecordings()

    controller.showConversations()

    expect(controller.getSnapshot()).toMatchObject({
      mode: 'source', selectedSource: source,
    })
  })

  it('keeps the native DeepSeek Harness as the current-runtime conversation', () => {
    const controller = new ArkmeUiController()
    controller.showHarness()
    expect(controller.getSnapshot().mode).toBe('harness')
    controller.showRecordings()
    controller.showConversations()
    expect(controller.getSnapshot().mode).toBe('harness')
  })

  it('opens and closes the calendar without replacing the page underneath it', () => {
    const controller = new ArkmeUiController()

    controller.showHarness()
    controller.showCalendar()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'harness', calendarOpen: true })
    controller.hideCalendar()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'harness' })
    expect(controller.getSnapshot().calendarOpen).toBeUndefined()

    controller.showSearch()
    controller.showCalendar()
    expect(controller.getSnapshot()).toMatchObject({ mode: 'search', calendarOpen: true })
  })

  it('publishes an updated selected source when its mute state changes', () => {
    const controller = new ArkmeUiController()
    const listener = vi.fn()
    controller.subscribe(listener)
    const source = {
      sourceRef: 'source-1',
      kind: 'group_chat' as const,
      displayName: '项目群',
      activeAtMillis: 1,
      unreadCount: 0,
      isMuted: false,
    }

    controller.selectSource(source)
    controller.selectSource({ ...source, isMuted: true })

    expect(controller.getSnapshot().selectedSource?.isMuted).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('commits every notification activation even when the target source is already selected', () => {
    const controller = new ArkmeUiController()
    const listener = vi.fn()
    const source = {
      sourceRef: 'source-notification', sourceKey: 'source-key-notification',
      kind: 'private_chat' as const, displayName: '林溪', activeAtMillis: 1, unreadCount: 1,
    }
    controller.selectSource(source)
    controller.subscribe(listener)

    controller.activateNotificationSource(source)
    const firstRevision = controller.getSnapshot().notificationActivationRevision
    controller.activateNotificationSource(source)

    expect(controller.getSnapshot()).toMatchObject({ mode: 'source', selectedSource: source })
    expect(firstRevision).toBe(1)
    expect(controller.getSnapshot().notificationActivationRevision).toBe(2)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('atomically clears competing overlays when a notification activates a source', () => {
    const controller = new ArkmeUiController()
    const source = {
      sourceRef: 'source-notification', kind: 'group_chat' as const,
      displayName: '项目群', activeAtMillis: 1, unreadCount: 1,
    }
    controller.openExtensionShare('share-ref', 'author-chat')
    controller.openWebLoginDialog()

    controller.activateNotificationSource(source, { focusComposer: true })

    expect(controller.getSnapshot()).toMatchObject({
      mode: 'source',
      selectedSource: source,
      notificationActivationRevision: 1,
      composerFocusRevision: 1,
    })
    expect(controller.getSnapshot()).not.toHaveProperty('extensionShareRef')
    expect(controller.getSnapshot()).not.toHaveProperty('extensionShareAction')
    expect(controller.getSnapshot()).not.toHaveProperty('webLoginDialogOpen')
    expect(controller.getSnapshot()).not.toHaveProperty('calendarOpen')
    expect(controller.getSnapshot()).not.toHaveProperty('productMode')
  })
})


it('publishes each unread-directory jump without changing the selected conversation or chat revision', () => {
  const controller = new ArkmeUiController()
  const source = { sourceRef: 'a', kind: 'private_chat' as const, displayName: 'A', activeAtMillis: 1, unreadCount: 3 }
  controller.selectSource(source)
  const before = controller.getSnapshot()
  controller.locateNextUnreadConversation()
  controller.locateNextUnreadConversation()
  expect(controller.getViewSnapshot().conversationUnreadJumpRevision).toBe(2)
  expect(controller.getSnapshot().selectedSource).toEqual(source)
  expect(controller.getSnapshot().chatRevision).toBe(before.chatRevision)
})

it('clears the previous account Bot selection before publishing an authenticated account replacement', () => {
  const controller = new ArkmeUiController()
  controller.openBotConversation({ botRef: 'old-account', directoryKey: 'old-account-bot', name: 'Old', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true })
  controller.authChanged(true, true)
  expect(controller.getSnapshot().mode).toBe('arko-home')
  expect(controller.getSnapshot().selectedBot).toBeUndefined()
})

it('team folder navigation preserves the right pane and restores a separate visitor per team', () => {
  const controller=new ArkmeUiController()
  const channel={teamRef:'a',name:'团队甲',jotmoId:'a',publicRef:'',link:'',enabled:true,revision:1,canManage:false}
  const first={key:'visitor-a',ref:'a',side:'team' as const,channel,lastSeq:0,latestTeamReplySeq:0,myReadSeq:0,unread:2,needsReply:true,blocked:false,revision:1,updatedAt:1}
  controller.showTeamConversation({kind:'team',teamRef:'a',channel})
  expect(controller.getSnapshot().teamIntent?.kind).toBe('team')
  controller.showTeamConversation({kind:'conversation',conversation:first})
  controller.rememberTeamDirectoryScroll('account:a',240)
  controller.closeTeamDirectory()
  expect(controller.getSnapshot().teamDirectory).toBeUndefined()
  expect(controller.getSnapshot().teamIntent).toEqual({kind:'conversation',conversation:first})
  const second={...first,key:'visitor-b',channel:{...channel,teamRef:'b',jotmoId:'b'}}
  controller.showTeamConversation({kind:'conversation',conversation:second})
  controller.showTeamConversation({kind:'team',teamRef:'fresh-a'})
  controller.resolveTeamDirectory('fresh-a',{...channel,teamRef:'rotated-a'})
  expect(controller.getSnapshot().teamIntent).toMatchObject({kind:'conversation',conversation:{key:'visitor-a',channel:{teamRef:'rotated-a'}}})
  expect(controller.readTeamDirectoryScroll('account:a')).toBe(240)
  controller.showTeamConversation({kind:'team',teamRef:'b',channel:second.channel})
  expect(controller.getSnapshot().teamIntent).toMatchObject({kind:'conversation',conversation:{key:'visitor-b'}})
  controller.authChanged(true,true)
  controller.resolveTeamDirectory('b',second.channel)
  expect(controller.getSnapshot().teamDirectory).toBeUndefined()
  expect(controller.readTeamDirectoryScroll('account:a')).toBe(0)
  controller.showTeamConversation({kind:'team',teamRef:'a',channel})
  expect(controller.getSnapshot().teamIntent?.kind).toBe('team')
})

it('opens locations without leaving the current page and closes the overlay across account changes', () => {
  const controller = new ArkmeUiController()
  controller.showRecordings()
  const before = controller.getViewSnapshot()
  controller.openLocation()
  expect(controller.getViewSnapshot()).toEqual({ ...before, locationOpen: true })
  controller.closeLocation()
  expect(controller.getViewSnapshot()).toEqual(before)
  controller.openLocation()
  controller.authChanged(true, true)
  expect(controller.getViewSnapshot().locationOpen).toBeUndefined()
  controller.openLocation()
  controller.authChanged(false)
  expect(controller.getViewSnapshot().locationOpen).toBeUndefined()
})

it.each(['same', 'different', 'explicit-normal'])('keeps only a confirmed same-topic read-only classification on repeated search navigation: %s', scenario => {
  const controller = new ArkmeUiController()
  const confirmed = { kind: 'topic' as const, topicKind: 3, sourceRef: 'old-reference', topicHierarchyKey: 'archive-owner', displayName: '发给 DSH 的消息' }
  controller.showConversationTarget(confirmed, 'first-record', 1)
  const previousTarget = controller.getSnapshot().conversationTarget!
  const next = { kind: 'topic' as const, sourceRef: 'new-reference', topicHierarchyKey: scenario === 'different' ? 'another-owner' : 'archive-owner',
    displayName: 'DSH Agent Input', ...(scenario === 'explicit-normal' ? { topicKind: 1 } : {}) }
  controller.showConversationTarget(next, 'second-record', 2)
  expect(controller.getSnapshot().selectedSource).toEqual(scenario === 'same' ? { ...next, topicKind: 3 } : next)
  expect(controller.getSnapshot().selectedSource?.sourceRef).toBe('new-reference')
  expect(controller.getSnapshot().conversationTarget).toMatchObject({ itemUid: 'second-record', sendAtMillis: 2 })
  expect(controller.getSnapshot().conversationTarget!.revision).toBeGreaterThan(previousTarget.revision)
})

it('publishes view updates for composerFocusRevision, teamHub, exploreTarget, recordingFavorite, recordingReturnDateStamp, arkoOriginAnchor, and recordingTarget subfields', () => {
  const controller = new ArkmeUiController()
  const listener = vi.fn()
  controller.subscribe(listener)

  const source = { kind: 'private_chat' as const, sourceRef: 'chat-focus', displayName: 'A', activeAtMillis: 1, unreadCount: 0 }
  controller.selectSource(source)
  listener.mockClear()
  controller.selectSource(source, true)
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().composerFocusRevision).toBe(1)

  listener.mockClear()
  controller.showTeamHub({ tab: 'space', teamJotmoId: 'team-a' })
  listener.mockClear()
  controller.showTeamHub({ tab: 'showcase', teamJotmoId: 'team-a' })
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().teamHub).toEqual({ tab: 'showcase', teamJotmoId: 'team-a' })

  listener.mockClear()
  controller.showExplore('anniversaries')
  listener.mockClear()
  controller.showExploreEntity({ module: 'anniversaries', entityRef: 'e1' } as never)
  expect(listener).toHaveBeenCalledOnce()
  const firstExploreRev = controller.getViewSnapshot().exploreTarget?.revision
  listener.mockClear()
  controller.showExploreEntity({ module: 'anniversaries', entityRef: 'e2' } as never)
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().exploreTarget?.revision).toBeGreaterThan(firstExploreRev!)

  listener.mockClear()
  controller.showRecordingFavorites('fav-1', false)
  listener.mockClear()
  controller.showRecordingFavorites('fav-2', true)
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().recordingFavorite).toEqual({ favoriteRef: 'fav-2', fromNotifications: true })

  listener.mockClear()
  controller.showRecordingTimelineTarget(100, 'v1')
  listener.mockClear()
  controller.showRecordingTimelineTarget(100, 'v2')
  expect(listener).toHaveBeenCalledOnce()

  listener.mockClear()
  controller.showArkoOrigin({ surface: 'source', sourceRef: 's1' } as never)
  const firstAnchorRev = controller.getViewSnapshot().arkoOriginAnchor?.revision
  expect(firstAnchorRev).toBeGreaterThan(0)
  listener.mockClear()
  controller.showArkoOrigin({ surface: 'source', sourceRef: 's2' } as never)
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().arkoOriginAnchor?.revision).toBeGreaterThan(firstAnchorRev!)
  listener.mockClear()
  controller.consumeArkoOriginAnchor(controller.getViewSnapshot().arkoOriginAnchor!.revision)
  expect(listener).toHaveBeenCalledOnce()
  expect(controller.getViewSnapshot().arkoOriginAnchor).toBeUndefined()
})
