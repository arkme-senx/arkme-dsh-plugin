import { readUiSource } from './helpers/ui-source.js'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { ArkmeCallSurface } from '../src/client/ArkmeCallSurface.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { ArkmeSurface } from '../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeAttentionSummary } from '../src/client/attention-summary-store.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeTheme } from '../src/client/arkme-theme.js'

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

// These orchestration tests have no DOM; real underline portals are covered by arko-message-marks and message-underlines.
vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

const productNavigationSource = readUiSource(
  new URL('../src/client/ArkmeProductNavigation.tsx', import.meta.url),
  'utf8',
)
const persistentShellSource = readUiSource(
  new URL('../src/client/ArkmePersistentShell.tsx', import.meta.url),
  'utf8',
)
const realtimeClientEventsSource = readUiSource(
  new URL('../src/client/realtime-client-events.ts', import.meta.url),
  'utf8',
)
const footerDropdownSource = readUiSource(
  new URL('../src/client/ArkmeFooterDropdown.tsx', import.meta.url),
  'utf8',
)
const redesignCss = readUiSource(
  new URL('../src/client/redesign/arkme-redesign.css', import.meta.url),
  'utf8',
)

describe('Arkme product navigation', () => {
  it('converges low-frequency modules into the More menu while clearing the calendar overlay when opening arrangements', () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 10001 })
    arkmeUi.showConversations()
    let renderer!: ReactTestRenderer
    act(() => { renderer = create(<ArkmeProductNavigation compact={false} />) })
    try {
      const openMore = () => {
        const trigger = renderer.root.findByProps({ 'data-arkme-nav-more': 'true' })
        if (!trigger.props['aria-expanded']) act(() => trigger.props.onClick())
      }
      act(() => arkmeUi.showCalendar())
      openMore()
      const popover = renderer.root.findByProps({ 'data-arkme-nav-more-popover': 'true' })
      const moreLabels = popover.findAllByType('button').map(button => button.props['aria-label']).filter(Boolean)
      expect(moreLabels.indexOf('安排')).toBeGreaterThanOrEqual(0)
      expect(moreLabels.indexOf('探索')).toBeGreaterThan(moreLabels.indexOf('世界'))
      act(() => renderer.root.findByProps({ 'aria-label': '安排' }).props.onClick())
      expect(arkmeUi.getViewSnapshot().mode).toBe('arrangements')
      expect(arkmeUi.getViewSnapshot().calendarOpen).toBeUndefined()
      openMore()
      expect(renderer.root.findByProps({ 'aria-current': 'page' }).props['aria-label']).toBe('安排')
      act(() => renderer.root.findByProps({ 'aria-label': '世界' }).props.onClick())
      expect(arkmeUi.getViewSnapshot().mode).toBe('world')
      openMore()
      expect(renderer.root.findByProps({ 'aria-current': 'page' }).props['aria-label']).toBe('世界')
      act(() => renderer.root.findByProps({ 'aria-label': '录音' }).props.onClick())
      expect(arkmeUi.getViewSnapshot().mode).toBe('recordings')
    } finally {
      act(() => renderer.unmount())
      arkmeUi.showConversations()
    }
  })

  it('uses a 60px icon rail with square 36px controls and a permanent membership label above the 36px footer avatar', () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 10001 })
    arkmeUi.showConversations()
    let renderer!: ReactTestRenderer
    act(() => { renderer = create(<ArkmeProductNavigation compact={false} hosted taskExpanded />) })
    try {
      const nav = renderer.root.findByType('nav')
      expect(nav.props.style.width).toBe(60)
      expect(nav.props.style.minWidth).toBe(60)
      const brand = renderer.root.findByProps({ 'data-arkme-owned': 'product-brand' })
      const version = brand.findByType('span')
      expect(version.children).toEqual([`v3.${version.props['data-arkme-plugin-version'].split('.')[2]}`])
      expect(version.props.style).toMatchObject({ fontSize: 10, lineHeight: '13px', color: arkmeTheme.tertiary })
      const profile = renderer.root.findByProps({ 'aria-label': '个人资料' })
      const avatar = profile.findByProps({ 'data-arkme-avatar': true })
      expect(profile.findAllByProps({ className: 'arkme-member-label' })).toHaveLength(1)
      expect(avatar.props.style.width).toBe(36)
      expect(avatar.props.style.height).toBe(36)
      const active = renderer.root.findByProps({ 'aria-current': 'page' })
      expect(active.props.style).toMatchObject({ width: 36, minHeight: 36, height: 36, padding: 0, borderRadius: 10 })
    } finally {
      act(() => renderer.unmount())
    }
  })

  it('publishes drag mode from the active tab and clears it for hidden or locked navigation', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      arkmeUi.showConversations()
      renderer = create(<ArkmeProductNavigation compact={false} />)
    })
    const mode = () => renderer.root.findByType('nav').props['data-arkme-window-drag-mode']
    try {
      expect(mode()).toBe('conversation')
      for (const activate of [() => arkmeUi.showContacts(), () => arkmeUi.showCalls(),
        () => arkmeUi.showRecordings(), () => arkmeUi.showArrangements(), () => arkmeUi.showWorld(),
        () => arkmeUi.showCalendar(),
        () => arkmeUi.showSearch(), () => arkmeUi.showVoiceprint(), () => arkmeUi.showRecognizedSpeakers(), () => arkmeUi.showContactAdd()]) {
        act(activate)
        expect(mode()).toBe('fallback')
        act(() => arkmeUi.showConversations())
        expect(mode()).toBe('conversation')
      }
      act(() => arkmeUi.showHarness())
      expect(mode()).toBe('conversation')
      act(() => arkmeUi.showArko())
      expect(mode()).toBe('conversation')
      act(() => arkmeUi.showExtensions())
      expect(mode()).toBe('marketplace')
      act(() => arkmeUi.showConversations())
      expect(mode()).toBe('conversation')
      act(() => renderer.update(<ArkmeProductNavigation compact={false} hidden />))
      expect(mode()).toBe('fallback')
      act(() => renderer.update(<ArkmeProductNavigation compact={false} locked />))
      expect(mode()).toBe('fallback')
    } finally {
      act(() => renderer.unmount())
    }
  })

  it('uses the same conversation directory total for product navigation and the legacy footer seat', () => {
    expect(productNavigationSource).toContain('arkmeChatDirectory.subscribe')
    expect(footerDropdownSource).toContain('arkmeChatDirectory.subscribe')
    expect(productNavigationSource).toContain('arkmeChatDirectory.getConversationSnapshot')
    expect(footerDropdownSource).toContain('arkmeChatDirectory.getConversationSnapshot')
    expect(productNavigationSource).toContain('? directory.badgeCount')
    expect(footerDropdownSource).toContain('? directory.badgeCount')
    expect(productNavigationSource).not.toContain('totalUnreadCount')
    expect(footerDropdownSource).not.toContain('totalUnreadCount')
  })

  it('keeps existing profile rows and inserts lock immediately above data management', () => {
    const lockIconIndex = productNavigationSource.indexOf('<ArkmeDeviceLockIcon size={19}')
    expect(lockIconIndex).toBeGreaterThanOrEqual(0)
    expect(lockIconIndex).toBeLessThan(productNavigationSource.indexOf('<Database size={19}'))
    expect(productNavigationSource).not.toContain('arkmeUi.showVoiceprint()')
    expect(productNavigationSource).not.toContain('<strong>声纹管理</strong>')
    expect(productNavigationSource).toContain('<strong>数据管理</strong>')
    expect(productNavigationSource).toContain("arkmeUi.showWorld('mine')")
    expect(productNavigationSource).toContain("arkmeUi.openDshSettings('arkme-usage')")
    expect(productNavigationSource).not.toContain('<strong>我的账户</strong>')
    expect(productNavigationSource).toContain('arkmeUi.openDshSettings()')
    expect(productNavigationSource).not.toContain('tr("AI 自动分析")')
  })

  it('dismisses the profile menu when pressing Escape or clicking outside it in every desktop layout', () => {
    expect(productNavigationSource).toContain("document.addEventListener('pointerdown', dismiss, true)")
    expect(productNavigationSource).toContain("document.addEventListener('keydown', dismissOnEscape)")
    expect(productNavigationSource).toContain('profileTriggerRef.current?.contains(event.target)')
    expect(productNavigationSource).toContain('profilePopoverRef.current?.contains(event.target)')
  })

  it('keeps the persistent client runtime subscribed to record projection invalidations', () => {
    expect(persistentShellSource).toContain('useArkmeRealtimeClientEvents(auth, ui.authRevision, true, { ownsMessagePreparing: true })')
    expect(realtimeClientEventsSource).toContain("if (update.type === 'projection-invalidated')")
    expect(realtimeClientEventsSource).toContain('arkmeUi.recordChanged()')
    expect(realtimeClientEventsSource).toContain("if (update.projection !== 'record') return")
    expect(realtimeClientEventsSource).toContain('arkmeUi.chatChanged()')
  })

  it('does not imply an account presence state without real presence data', () => {
    expect(redesignCss).not.toContain('.arkme-redesign-profile::after')
  })

  it('renders only inside an explicitly Arkme-owned boundary', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmeProductNavigation compact={false} currentSessionId="session-1" />)

    expect(markup).toContain('data-arkme-owned="product-navigation"')
    expect(markup).toContain('data-arkme-owned="product-brand"')
    expect(markup).toContain('alt="即我"')
    expect(markup).toContain('data-arkme-theme-image="light"')
    expect(markup).toContain('data-arkme-theme-image="dark"')
    expect(markup).toContain('width:48px;height:28px;object-fit:cover')
    expect(markup).toContain('min-height:44px')
    expect(markup.indexOf('data-arkme-owned="product-brand"')).toBeLessThan(markup.indexOf('aria-label="对话"'))
    expect(markup).not.toContain('data-arkme-selection-marker="true"')
    expect(markup).toContain('aria-label="即我 功能导航"')
    expect(markup).toContain('aria-label="对话"')
    expect(markup).toContain('aria-label="联系人"')
    expect(markup).toContain('aria-label="录音"')
    expect(markup).not.toContain('>搜索<')
    expect(markup).toContain('aria-label="日历"')
    expect(markup).toContain('aria-label="文档"')
    expect(markup).toContain('data-arkme-nav-more="true"')
    expect(markup).toContain('data-arkme-nav-zone="team"')
    expect(markup).toContain('data-arkme-nav-team="true"')
    expect(markup).toContain('aria-current="page"')
    expect(markup).toContain(`background:${arkmeTheme.active}`)
    expect(markup).not.toContain('outline:0')
    expect(redesignCss).toContain('[data-arkme-selection-marker],')
    expect(markup).not.toContain('data-slot="conversation"')
    expect(markup).not.toContain('data-slot="sidebar.footer.action"')
  })

  it('keeps every product entry visible in the locked Web workspace and routes restricted entries to login', () => {
    const markup = renderToStaticMarkup(<ArkmeProductNavigation compact={false} hosted locked />)
    for (const label of ['对话', '联系人', '通话', '录音', '日历', '探索', '市集']) {
      expect(markup).toContain(`aria-label="${label}"`)
    }
    expect(markup).toContain('aria-current="page"')
    expect(productNavigationSource).toContain("if (locked) {")
    expect(productNavigationSource).toContain("if (id === 'conversations') arkmeUi.showHarness()")
    expect(productNavigationSource).toContain('else arkmeUi.openWebLoginDialog()')
  })

  it('opens login from locked utility entries while conversations stays on Harness', () => {
    let renderer: ReactTestRenderer
    act(() => { renderer = create(<ArkmeProductNavigation compact={false} hosted locked />) })
    const buttonFor = (label: string) => renderer!.root.findAllByType('button').find(button => button.props['aria-label'] === label)

    arkmeUi.showLogin()
    act(() => { buttonFor('录音')!.props.onClick() })
    expect(arkmeUi.getSnapshot()).toMatchObject({ mode: 'login', webLoginDialogOpen: true })

    arkmeUi.closeWebLoginDialog()
    act(() => { buttonFor('对话')!.props.onClick() })
    expect(arkmeUi.getSnapshot()).toMatchObject({ mode: 'harness' })
    expect(arkmeUi.getSnapshot().webLoginDialogOpen).toBeUndefined()
    act(() => { renderer!.unmount() })
    arkmeUi.authChanged(false)
  })

  it('removes the standalone Search tab from product navigation', () => {
    expect(productNavigationSource).not.toContain("{ id: 'search', label: '搜索'")
    expect(productNavigationSource).not.toContain("else if (id === 'search')")
  })

  it('uses a horizontal layout contract for compact surfaces', () => {
    const markup = renderToStaticMarkup(<ArkmeProductNavigation compact currentSessionId={undefined} />)
    expect(markup).toContain('flex-direction:row')
    expect(markup).toContain('>录音<')
    expect(markup).toContain(`border-bottom:1px solid ${arkmeTheme.borderSoft}`)
    expect(markup).not.toContain('data-arkme-owned="product-brand"')
  })

  it('sums row badges even when an independent attention summary disagrees', () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 901 })
    arkmeChatDirectory.activateAccount('test:901')
    arkmeAttentionSummary.activateAccount(901)
    arkmeChatDirectory.publish([{
      sourceRef: 'private-chat-1', kind: 'private_chat', displayName: '小林',
      activeAtMillis: 1, unreadCount: 60,
    }, {
      sourceRef: 'group-chat-1', kind: 'group_chat', displayName: '产品群',
      activeAtMillis: 2, unreadCount: 50,
    }, {
      sourceRef: 'muted-group-chat-1', kind: 'group_chat', displayName: '免打扰群',
      activeAtMillis: 3, unreadCount: 80, isMuted: true,
    }])
    arkmeChatDirectory.hydrateVisibility(arkmeChatDirectory.getSnapshot().sources.map(source => ({ entryKind: 'source', entryRef: source.sourceRef, hidden: false })))
    arkmeAttentionSummary.apply({
      badgeCount: 999, mutedUnreadCount: 80, sessionCountWithUnread: 3,
      hasAttention: false, summaryVersion: 1, updatedAtMillis: 1,
    })

    const unreadMarkup = renderToStaticMarkup(<ArkmeProductNavigation compact={false} />)
    expect(unreadMarkup).toContain('aria-label="对话，110 条未读"')
    expect(unreadMarkup).toContain('data-arkme-conversation-unread="110"')
    expect(unreadMarkup.match(/data-arkme-unread-indicator/g)).toHaveLength(1)
    expect(unreadMarkup).toContain('data-arkme-unread-count="110"')
    expect(unreadMarkup).toMatch(/data-arkme-unread-count="110"[^>]*>99\+<\/span>/)
    expect(unreadMarkup).toContain(`background:${arkmeTheme.danger}`)

    arkmeChatDirectory.publish([])
    arkmeAttentionSummary.apply({
      badgeCount: 0, mutedUnreadCount: 0, sessionCountWithUnread: 0,
      hasAttention: false, summaryVersion: 2, updatedAtMillis: 2,
    })
    const readMarkup = renderToStaticMarkup(<ArkmeProductNavigation compact={false} />)
    expect(readMarkup).not.toContain('data-arkme-unread-indicator')

    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 1 })
    arkmeChatDirectory.activateAccount(1)
  })

  it('fits the permanent DSH sidebar seat without rendering official sidebar chrome', () => {
    const markup = renderToStaticMarkup(<ArkmeProductNavigation hosted compact={false} currentSessionId="session-1" />)
    expect(markup).toContain('width:100%')
    expect(markup).toContain('padding:28px 8px 12px')
    expect(markup).toContain('width:36px;min-width:36px;min-height:36px')
    expect(markup).toContain('aria-label="即我 功能导航"')
    expect(markup).not.toContain('DSH')
  })

  it('composes the desktop client as navigation, directory, and main content inside one plugin surface', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmeSurface
      floating
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
      currentSessionId="session-1"
    />)

    const productNavigation = markup.indexOf('data-arkme-owned="product-navigation"')
    const directoryPane = markup.indexOf('data-arkme-owned="directory-pane"')
    const mainRegion = markup.indexOf('role="region"')
    expect(productNavigation).toBeGreaterThanOrEqual(0)
    expect(directoryPane).toBeGreaterThan(productNavigation)
    expect(mainRegion).toBeGreaterThan(directoryPane)
    expect(markup).toContain('data-arkme-layout="product-directory"')
    expect(markup).not.toContain('id="arkme-footer-directory"')

    arkmeUi.showArko()
    const arkoMarkup = renderToStaticMarkup(<ArkmeSurface
      floating
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
      currentSessionId="session-1"
    />)
    expect(arkoMarkup).toContain('data-arkme-owned="directory-pane"')
    expect(arkoMarkup).toContain('aria-label="Arkme 会话列表"')
  })

  it('lets the permanent conversation owner render directory and content without duplicating the product rail', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmeSurface
      productNavigation={false}
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
      currentSessionId="session-1"
    />)
    expect(markup).not.toContain('data-arkme-owned="product-navigation"')
    expect(markup).toContain('data-arkme-owned="directory-pane"')
    expect(markup).toContain('role="region"')
  })

  it('keeps the conversation visible under the calendar overlay and removes it from standalone utility pages', () => {
    arkmeUi.focusSendToSelf()
    arkmeUi.showSearch()
    const searchMarkup = renderToStaticMarkup(<ArkmeSurface
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
    />)
    expect(searchMarkup).not.toContain('data-arkme-owned="directory-pane"')
    expect(searchMarkup).toContain('>一句话，找到所有内容<')

    arkmeUi.showConversations()
    arkmeUi.showCalendar()
    const calendarMarkup = renderToStaticMarkup(<ArkmeSurface
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
    />)
    expect(calendarMarkup).toContain('data-arkme-owned="directory-pane"')
    expect(arkmeUi.getSnapshot()).toMatchObject({ mode: 'source', calendarOpen: true })

    arkmeUi.showExtensions()
    const pluginMarkup = renderToStaticMarkup(<ArkmeSurface
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
    />)
    expect(pluginMarkup).not.toContain('data-arkme-owned="directory-pane"')
    expect(pluginMarkup).toContain('aria-label="Arkme 市集"')
    expect(pluginMarkup).toContain('aria-label="市集"')

    arkmeUi.showWorld()
    const worldMarkup = renderToStaticMarkup(<ArkmeSurface
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
    />)
    expect(worldMarkup).toContain('data-arkme-owned="world-surface"')
    expect(worldMarkup).not.toContain('data-arkme-owned="directory-pane"')
    expect(worldMarkup).not.toContain('aria-label="发送消息"')

    arkmeUi.showVoiceprint()
    const voiceprintMarkup = renderToStaticMarkup(<ArkmeSurface
      initialAuth={{ status: 'authenticated', environment: 'prod', userId: 1 }}
    />)
    expect(voiceprintMarkup).toContain('data-arkme-owned="voiceprint-surface"')
    expect(voiceprintMarkup).not.toContain('data-arkme-owned="directory-pane"')
  })

  it('renders the call surface empty state and call browser controls', () => {
    const markup = renderToStaticMarkup(<ArkmeCallSurface />)

    expect(markup).toContain('aria-label="通话"')
    expect(markup).toContain('aria-label="通话"')
    expect(markup).toContain('让每一次重要的声音与相见，都能被好好记住。')
    expect(markup).toContain('placeholder="搜索通话记录"')
    expect(markup).toContain('>最近联系人<')
    expect(markup).toContain('>从一次问候开始<')
    expect(markup).toContain('找一位想联系的人，聊过的声音和画面会留在这里。')
    expect(markup).toContain('>发起通话<')
  })

  it('renders the call contact picker as the start-call recovery path', () => {
    const markup = renderToStaticMarkup(<ArkmeCallSurface initialPickerOpen />)

    expect(markup).toContain('aria-label="选择通话联系人"')
    expect(markup).toContain('aria-label="搜索私聊联系人"')
    expect(markup).toContain('placeholder="输入即我号或昵称"')
    expect(markup).toContain('>最近联系人<')
    expect(markup).toContain('没有可呼叫联系人')
    expect(markup).toContain('先在对话里建立私聊后，就可以从这里发起通话。')
    expect(markup).not.toContain('和阿森语音通话')
    expect(markup).not.toContain('和阿森视频通话')
  })
})
