// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ARKO_HOME_VISIT_IDLE_MILLIS,
  ArkoHomeVisitClock,
  arkoHomeGreeting,
  arkoHomeShowsMessage,
  arkoHomeSuggestions,
  formatArkoHomeRelativeTime,
  shouldStartNewArkoHomeVisit,
} from '../src/client/arko-home-visit.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeHarnessHeaderBar } from '../src/client/ArkmeHarnessHeaderBar.js'
import { handleWorkspaceEscapeToArkoHome } from '../src/client/ArkmePersistentShell.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { ArkmeNavigation } from '../src/client/ArkmeVirtualWorkspace.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { ArkmeUiController, arkmeUi } from '../src/client/ui-controller.js'

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

describe('Arko Home visit clock and presentation helpers', () => {
  it('starts a new visit after idle threshold or across local calendar day boundaries', () => {
    const base = new Date(2026, 10, 24, 10, 0, 0).getTime()
    expect(shouldStartNewArkoHomeVisit(base, base + ARKO_HOME_VISIT_IDLE_MILLIS - 1000)).toBe(false)
    expect(shouldStartNewArkoHomeVisit(base, base + ARKO_HOME_VISIT_IDLE_MILLIS)).toBe(true)

    const lateNight = new Date(2026, 10, 24, 23, 55, 0).getTime()
    const nextMorning = new Date(2026, 10, 25, 0, 5, 0).getTime()
    expect(shouldStartNewArkoHomeVisit(lateNight, nextMorning)).toBe(true)
  })

  it('shows only current-visit or local-pending messages in fresh Home visit mode', () => {
    expect(arkoHomeShowsMessage(1000, false, 2000)).toBe(false)
    expect(arkoHomeShowsMessage(2000, false, 2000)).toBe(true)
    expect(arkoHomeShowsMessage(2500, false, 2000)).toBe(true)
    expect(arkoHomeShowsMessage(undefined, true, 2000)).toBe(true)
    expect(arkoHomeShowsMessage(undefined, false, 2000)).toBe(false)
  })

  it('returns time-of-day greetings, cloud/local suggestions, and relative labels', () => {
    expect(arkoHomeGreeting(8)).toBe('早上好')
    expect(arkoHomeGreeting(12)).toBe('中午好')
    expect(arkoHomeGreeting(15)).toBe('下午好')
    expect(arkoHomeGreeting(21)).toBe('晚上好')

    for (const hour of [8, 14, 21]) {
      const suggestions = arkoHomeSuggestions(hour)
      expect(suggestions.some(item => item.destination === 'cloud')).toBe(true)
      expect(suggestions.some(item => item.destination === 'local')).toBe(true)
    }

    const now = 1_786_000_000_000
    expect(formatArkoHomeRelativeTime(now - 20_000, now)).toBe('刚刚')
    expect(formatArkoHomeRelativeTime(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(formatArkoHomeRelativeTime(now - 2 * 3600_000, now)).toBe('2 小时前')
  })

  it('tracks per-account visit starts and resets cleanly on explicit return or long idle', () => {
    const clock = new ArkoHomeVisitClock()
    expect(clock.start('prod:1', 1000)).toBe(1000)
    expect(clock.start('prod:1', 2000)).toBe(1000)

    clock.markHidden('prod:1', 5000)
    expect(clock.returnedToForeground('prod:1', 5000 + 60_000)).toEqual({ visitStartMillis: 1000, changed: false })

    clock.markHidden('prod:1', 5000)
    expect(clock.returnedToForeground('prod:1', 5000 + ARKO_HOME_VISIT_IDLE_MILLIS)).toEqual({
      visitStartMillis: 5000 + ARKO_HOME_VISIT_IDLE_MILLIS,
      changed: true,
    })

    expect(clock.reset('prod:1', 9_999_999)).toBe(9_999_999)
  })
})

describe('ArkmeUiController Arko Home state transitions', () => {
  it('lands on arko-home on cold login and toggles back cleanly from external chats', () => {
    const controller = new ArkmeUiController()
    controller.authChanged(true)
    expect(controller.getViewSnapshot().mode).toBe('arko-home')
    expect(controller.isEscapableToArkoHome()).toBe(false)

    const chat = { sourceRef: 'group-1', kind: 'group_chat' as const, displayName: '产品共创群', activeAtMillis: 10, unreadCount: 0 }
    controller.selectSource(chat)
    expect(controller.getViewSnapshot().mode).toBe('source')
    expect(controller.isEscapableToArkoHome()).toBe(true)

    // Leaving to another tab and coming back restores the active external chat first.
    controller.showRecordings()
    expect(controller.getViewSnapshot().mode).toBe('recordings')
    controller.activateConversationsTab()
    expect(controller.getViewSnapshot()).toMatchObject({ mode: 'source', selectedSource: chat })

    // Clicking the top-left tab while already on Conversations returns cleanly to Arko Home.
    const beforeRevision = controller.getViewSnapshot().arkoHomeVisitRevision ?? 0
    controller.activateConversationsTab()
    expect(controller.getViewSnapshot().mode).toBe('arko-home')
    expect(controller.getViewSnapshot().selectedSource).toBeUndefined()
    expect(controller.getViewSnapshot().arkoHomeVisitRevision).toBe(beforeRevision + 1)
  })
})

describe('Desktop Phase 1 safe-escape and unified Arko UI', () => {
  beforeEach(() => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 10001 })
    arkmeChatDirectory.activateAccount('prod:10001')
  })

  afterEach(() => {
    document.body.replaceChildren()
    arkmeUi.showArkoHome()
  })

  it('escapes from an external conversation to Arko Home on Escape while protecting non-empty inputs and open modals', () => {
    const chat = { sourceRef: 'private-9', kind: 'private_chat' as const, displayName: '张三', activeAtMillis: 1, unreadCount: 0 }
    arkmeUi.selectSource(chat)

    // Blocked when a dialog is open.
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    const blockedEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    expect(handleWorkspaceEscapeToArkoHome(blockedEvent, document)).toBe(false)
    expect(arkmeUi.getViewSnapshot().mode).toBe('source')
    dialog.remove()

    // Non-empty textarea blurs on first Escape without leaving immediately.
    const textarea = document.createElement('textarea')
    textarea.value = '还没发完的草稿'
    document.body.append(textarea)
    textarea.focus()
    const firstEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    expect(handleWorkspaceEscapeToArkoHome(firstEsc, document)).toBe(false)
    expect(document.activeElement).not.toBe(textarea)
    expect(arkmeUi.getViewSnapshot().mode).toBe('source')

    // Second Escape returns cleanly to Arko Home.
    const secondEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    expect(handleWorkspaceEscapeToArkoHome(secondEsc, document)).toBe(true)
    expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
  })

  it('returns to Arko Home on single click of Conversations rail button and jumps to unread on badge click', () => {
    const chat = { sourceRef: 'group-2', kind: 'group_chat' as const, displayName: '测试群', activeAtMillis: 2, unreadCount: 3 }
    arkmeChatDirectory.publish([chat])
    arkmeUi.selectSource(chat)
    let renderer!: ReactTestRenderer
    act(() => { renderer = create(<ArkmeProductNavigation compact={false} />) })
    try {
      const convButton = renderer.root.findByProps({ 'data-arkme-home-tour-target': 'conversations' })
      // Clicking the unread badge itself locates next unread instead of resetting to Arko Home.
      const beforeJump = arkmeUi.getViewSnapshot().conversationUnreadJumpRevision ?? 0
      const fakeBadge = document.createElement('span')
      fakeBadge.setAttribute('data-arkme-unread-indicator', '')
      act(() => { convButton.props.onClick({ target: fakeBadge }) })
      expect(arkmeUi.getViewSnapshot().conversationUnreadJumpRevision).toBe(beforeJump + 1)

      // Clicking the button body returns to Arko Home.
      act(() => { convButton.props.onClick({ target: document.createElement('span') }) })
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
    } finally {
      act(() => renderer.unmount())
    }
  })

  it('pins unified Arko card at top of embedded directory (unfocused on arko-home, focused in arko/thread/harness) without flat DSH row', () => {
    arkmeUi.showArkoHome()
    const homeMarkup = renderToStaticMarkup(<ArkmeNavigation embeddedProductShell showHarnessEntry />)
    expect(homeMarkup).toContain('data-arkme-directory-unfocused="true"')
    expect(homeMarkup).toContain('data-arkme-builtin-entry="self"')
    expect(homeMarkup).toContain('data-arkme-builtin-entry="arko"')
    expect(homeMarkup).toMatch(/data-arkme-builtin-entry="arko"[^>]*aria-selected="false"/)
    expect(homeMarkup).not.toContain('data-arkme-builtin-entry="harness"')

    arkmeUi.showArko()
    const arkoMarkup = renderToStaticMarkup(<ArkmeNavigation embeddedProductShell showHarnessEntry />)
    expect(arkoMarkup).not.toContain('data-arkme-directory-unfocused="true"')
    expect(arkoMarkup).toMatch(/data-arkme-builtin-entry="arko"[^>]*aria-selected="true"/)
  })

  it('keeps home mode controls inside the single-line composer and exposes conversation switching only inside a conversation', () => {
    arkmeUi.showArkoHome()
    arkmeUi.setArkoSwitcherPinned(true)
    const homeMarkup = renderToStaticMarkup(<ArkmeArkoSurface homeMode visitRevision={1} />)
    expect(homeMarkup).toContain('data-arkme-arko-stage="home"')
    expect(homeMarkup).toContain('data-arkme-arko-home-hero="true"')
    expect(homeMarkup).toContain('data-arkme-arko-telemetry="true"')
    expect(homeMarkup).not.toContain('data-arkme-arko-destination=')
    expect(homeMarkup).toContain('data-arkme-arko-home-deck="true"')
    expect(homeMarkup).toContain('本机 dsh')
    // Home retires top-level [云端 | 本机] tabs in favor of 4-state execution & 3-state thinking pills inside the single-line composer.
    expect(homeMarkup).toContain('data-arkme-home-inline-composer="true"')
    expect(homeMarkup).toContain('data-arkme-arko-execution-pill="auto"')
    expect(homeMarkup).toContain('data-arkme-arko-thinking-pill="auto"')
    expect(homeMarkup).not.toContain('data-arkme-arko-mode-tab=')
    expect(homeMarkup).not.toContain('data-arkme-arko-home-mode-tabs')
    expect(homeMarkup).not.toContain('data-arkme-home-arko-modal=')
    expect(homeMarkup).not.toContain('data-arkme-arko-session-dropdown')
    expect(homeMarkup).not.toContain('data-arkme-owned="arko-unified-switcher"')

    // Full conversation mode also retires top-level [云端 | 本机] tabs, exposing session dropdown + composer pills.
    arkmeUi.showArko()
    const chatMarkup = renderToStaticMarkup(<ArkmeArkoSurface homeMode={false} visitRevision={1} />)
    expect(chatMarkup).not.toContain('data-arkme-arko-mode-tab=')
    expect(chatMarkup).toContain('data-arkme-arko-execution-pill="auto"')
    expect(chatMarkup).toContain('data-arkme-arko-thinking-pill="auto"')
    expect(chatMarkup).toContain('data-arkme-arko-session-dropdown="true"')
    expect(chatMarkup).not.toContain('data-arkme-return-arko-home="true"')
    expect(chatMarkup).not.toContain('data-arkme-arko-destination=')
    arkmeUi.setArkoSwitcherPinned(false)
  })

  it('renders the unified local header with return-home action and native sidebar control in the top row without mode tabs', () => {
    const onReturnHome = vi.fn()
    const markup = renderToStaticMarkup(<ArkmeHarnessHeaderBar
      accountScope="prod:10001"
      onReturnHome={onReturnHome}
      onOpenFullArko={vi.fn()}
      onOpenDshSession={vi.fn()}
      onNewDshSession={vi.fn()}
    />)
    expect(markup).toContain('data-arkme-owned="arko-harness-header"')
    expect(markup).toContain('data-arkme-harness-return-home="true"')
    expect(markup).toContain('回到首页')
    expect(markup).toContain('data-arkme-native-sidebar-toggle-seat')
    expect(markup).not.toContain('data-arkme-arko-mode-tab=')
    expect(markup).toContain('本机工作台')
  })
})
