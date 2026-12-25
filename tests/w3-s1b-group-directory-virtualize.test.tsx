// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mocks.callArkme,
}))

import { AddMembersDrawer } from '../src/client/ArkmeAddMembersDrawer.js'
import { ArkmeBotSettingsPanel } from '../src/client/ArkmeBotSettingsPanel.js'
import { ArkmeDingTalkBindNoticeCard, clearDingTalkBoundNegativeCacheForSession } from '../src/client/ArkmeDingTalkBoundViews.js'
import { ArkmeBotConversationSurface } from '../src/client/ArkmeBotConversationSurface.js'
import { ArkmeNotificationCenter } from '../src/client/ArkmeNotificationCenter.js'
import { ArkmeMessageTextSelectionToolbar, ArkmeSelectableMessageText } from '../src/client/ArkmeMessageTextSelection.js'
import { MessageQuoteThreadsProvider, MessageQuoteThreadBadge } from '../src/client/MessageQuoteThreads.js'
import { clearClientAccountState } from '../src/client/client-account-reset.js'
import { localDirectoryPreferences } from '../src/client/local-directory-preferences.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { AlphabeticalContactList } from '../src/client/redesign/contacts/AlphabeticalContactList.js'
import {
  arkmeChatDirectory as reexportedDir,
  arkmeChatTimelineDelta as reexportedDelta,
  arkmeInterwovenInvalidation as reexportedInterwoven,
} from '../src/client/chat-directory-store.js'
import { arkmeChatTimelineDelta } from '../src/client/chat-timeline-delta-store.js'
import { arkmeInterwovenInvalidation } from '../src/client/interwoven-invalidation-store.js'
import type { ArkmeBotSummary, ArkmeDirectoryItem, ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'

const groupSource: ArkmeSourceItem = {
  kind: 'group_chat',
  sourceRef: 'grp-1',
  sourceKey: 'chat:grp-1',
  displayName: '测试群',
  activeAtMillis: 1,
  unreadCount: 0,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.callArkme.mockReset()
  clearDingTalkBoundNegativeCacheForSession()
  localDirectoryPreferences.clearAccount('prod:11')
  localDirectoryPreferences.clearAccount('prod:22')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  document.getSelection()?.removeAllRanges()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
})

describe('W3-S1b group, directory, cache, observer and virtualization regressions', () => {
  it('keeps chat-directory-store re-exports identical to split store singletons', () => {
    expect(reexportedDir).toBeDefined()
    expect(reexportedDelta).toBe(arkmeChatTimelineDelta)
    expect(reexportedInterwoven).toBe(arkmeInterwovenInvalidation)
  })

  it('suppresses AbortError on AddMembersDrawer search cancellation and aborts preloaded group requests on close', async () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    const preloadSignals: AbortSignal[] = []
    let searchSignal: AbortSignal | undefined
    let rejectSearch!: (reason: unknown) => void
    const groups = ['g-a', 'g-b', 'g-c', 'g-d'].map((ref, idx): ArkmeSourceItem => ({
      kind: 'group_chat',
      sourceRef: ref,
      displayName: `Group ${idx}`,
      activeAtMillis: idx + 1,
      unreadCount: 0,
    }))
    mocks.callArkme.mockImplementation((operation: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.bots') return Promise.resolve({ items: [], canAddBots: true })
      if (operation === 'group.member-candidates') {
        const groupRefs = params.groupSourceRefs as string[] | undefined
        if (!groupRefs) {
          return Promise.resolve({ items: [], groups, groupCandidates: [], mode: 'direct_add', strangerCount: 0 })
        }
        if ((params.query as string) === 'alice') {
          searchSignal = signal
          return new Promise((_resolve, reject) => {
            rejectSearch = reject
            signal?.addEventListener('abort', () => {
              const err = new DOMException('Aborted', 'AbortError')
              reject(err)
            })
          })
        }
        if (signal) preloadSignals.push(signal)
        return new Promise(() => {})
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<AddMembersDrawer source={groupSource} accountScope="prod:11" open onClose={() => {}} onAdded={() => {}} onError={onError} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Only the first 3 groups are preloaded concurrently.
    expect(preloadSignals).toHaveLength(3)
    expect(preloadSignals.every(s => !s.aborted)).toBe(true)

    // Trigger debounced search for "alice".
    const input = host.querySelector<HTMLInputElement>('input')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'alice')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(searchSignal).toBeDefined()
    expect(searchSignal!.aborted).toBe(false)

    // Closing the drawer aborts both the search and all 3 preloaded group requests without calling onError.
    await act(async () => {
      root.render(<AddMembersDrawer source={groupSource} accountScope="prod:11" open={false} onClose={() => {}} onAdded={() => {}} onError={onError} />)
      await Promise.resolve()
    })
    expect(searchSignal!.aborted).toBe(true)
    expect(preloadSignals.every(s => s.aborted)).toBe(true)
    if (rejectSearch) {
      await act(async () => { await Promise.resolve() })
    }
    expect(onError).not.toHaveBeenCalled()
  })

  it('uses ArkmeConfirmDialog instead of window.confirm for Bot token reveal and DingTalk revoke actions', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    const bot: ArkmeBotSummary = {
      botRef: 'bot-1', name: 'Sec Bot', provider: 'webhook', description: '', status: 'online',
      directChatAvailable: true, privateChatOutboundEnabled: true, conversationProjection: 'chat',
    }
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'bots.manage.profile') return {
        ...bot, mentionEntryEnabled: true, tokenPreview: 'tok_***', canRevealToken: true,
        tokenRevealEnabled: true, gatewayUrl: '', webhookUrl: 'https://example.com',
        recordCount: 0, webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
        joinedGroups: [],
      }
      if (op === 'bots.private-chat.notification.status') return { muted: false }
      if (op === 'bots.manage.reveal-token') return { token: 'secret-token-value' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBotSettingsPanel bot={bot} onClose={() => {}} onUpdated={() => {}} onDeleted={() => {}} />)
      await Promise.resolve()
    })
    const connectionBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('连接信息'))!
    await act(async () => { connectionBtn.click() })
    const revealBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('显示完整凭据'))!
    await act(async () => { revealBtn.click() })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'bots.manage.reveal-token')).toHaveLength(0)

    const cancelBtn = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '取消') as HTMLButtonElement
    await act(async () => { cancelBtn.click() })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'bots.manage.reveal-token')).toHaveLength(0)

    await act(async () => { revealBtn.click() })
    const okBtn = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '确认显示') as HTMLButtonElement
    await act(async () => { okBtn.click(); await Promise.resolve() })
    expect(mocks.callArkme).toHaveBeenCalledWith('bots.manage.reveal-token', { botRef: 'bot-1' }, expect.any(AbortSignal))
    expect(host.textContent).toContain('secret-token-value')

    // Now verify DingTalkBindNoticeCard uses ArkmeConfirmDialog for report_wrong_person.
    mocks.callArkme.mockReset()
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'dingtalk.bound.status') return [{
        bindingId: 'bind-9', targetKind: 'private_chat', dingtalkChatName: 'Old Chat',
        messageCount: 3, earliestAt: 1, latestAt: 2, isActive: true, canView: true,
        isOwner: false, ownerUserId: 2, peerHidden: false, upgradeReady: false, upgradeCounterpartUserId: 0,
      }]
      if (op === 'dingtalk.bound.peer-action') return {
        bindingId: 'bind-9', targetKind: 'private_chat', dingtalkChatName: 'Old Chat',
        messageCount: 3, earliestAt: 1, latestAt: 2, isActive: false, canView: false,
        isOwner: false, ownerUserId: 2, peerHidden: false, upgradeReady: false, upgradeCounterpartUserId: 0,
      }
      return []
    })
    await act(async () => {
      root.render(<ArkmeDingTalkBindNoticeCard own={false} notice={{ kind: 'bound', bindingId: 'bind-9', messageCount: 3, earliestAt: 1, latestAt: 2 }} />)
      await Promise.resolve()
    })
    const revokeBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('不是我'))!
    await act(async () => { revokeBtn.click() })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'dingtalk.bound.peer-action')).toHaveLength(0)
    const confirmRevoke = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '确认撤销') as HTMLButtonElement
    await act(async () => { confirmRevoke.click(); await Promise.resolve() })
    expect(mocks.callArkme).toHaveBeenCalledWith('dingtalk.bound.peer-action', { bindingId: 'bind-9', action: 'report_wrong_person' })
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('clears localDirectoryPreferences state and errors on clearClientAccountState', async () => {
    const listener = vi.fn()
    const unsubscribe = localDirectoryPreferences.subscribe(listener)
    try {
      mocks.callArkme.mockResolvedValue({ notification: { pinned: true, pinnedAt: 100 } })
      await localDirectoryPreferences.hydrate('prod:11', true)
      expect(localDirectoryPreferences.isLoaded('prod:11')).toBe(true)
      expect(localDirectoryPreferences.read('prod:11').notification?.pinned).toBe(true)
      listener.mockClear()

      clearClientAccountState('prod:11')
      expect(listener).toHaveBeenCalledTimes(1)
      expect(localDirectoryPreferences.isLoaded('prod:11')).toBe(false)
      expect(localDirectoryPreferences.read('prod:11')).toEqual({})
    } finally {
      unsubscribe()
    }
  })

  it('clears DingTalk negative cache on clearClientAccountState so account switch never hits stale empty entry', async () => {
    const { ArkmeSpeakerDingTalkBoundSection } = await import('../src/client/ArkmeDingTalkBoundViews.js')
    mocks.callArkme.mockResolvedValue([])
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef="spk_reset" speakerName="Alice" />)
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)

    clearClientAccountState('prod:11')
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection key="after-reset" accountKey="prod:11" speakerRef="spk_reset" speakerName="Alice" />)
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(2)
  })

  it('keeps MessageQuoteUnderlines and ArkmeMessageTextSelection observers off document.body subtree', async () => {
    const observedCalls: Array<{ target: Node; options?: MutationObserverInit | undefined }> = []
    class SpyMutationObserver {
      callback: MutationCallback
      constructor(cb: MutationCallback) { this.callback = cb }
      observe(target: Node, options?: MutationObserverInit) {
        observedCalls.push({ target, options })
      }
      disconnect() {}
      takeRecords() { return [] }
    }
    vi.stubGlobal('MutationObserver', SpyMutationObserver)
    vi.stubGlobal('CSS', { highlights: new Map() })
    vi.stubGlobal('Highlight', class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    Range.prototype.getBoundingClientRect = () => new DOMRect(50, 100, 180, 20)
    Range.prototype.getClientRects = () => [new DOMRect(50, 100, 180, 20)] as unknown as DOMRectList
    mocks.callArkme.mockResolvedValue([])

    const item: ArkmeTimelineItem = {
      itemUid: 'm-1', messageActionRef: 'act-1', recordOwnerUserId: 1, sequence: 1,
      senderName: 'Alice', title: '', textContent: 'hello world', isMe: false, status: 1, sendAtMillis: 1,
    }
    await act(async () => {
      root.render(
        <div data-arkme-message-selection-scope>
          <MessageQuoteThreadsProvider scope="obs:1" sourceRef="src-1" chat items={[item]} onOpenComments={() => {}}>
            <ArkmeSelectableMessageText text="hello world" target={{ item, sourceRef: 'src-1' }}>
              <p id="sel-p">hello world</p>
            </ArkmeSelectableMessageText>
            <MessageQuoteThreadBadge item={item} />
          </MessageQuoteThreadsProvider>
          <ArkmeMessageTextSelectionToolbar replySourceRef="src-1" />
        </div>,
      )
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // MessageQuoteUnderlines must never observe document.body.
    expect(observedCalls.some(c => c.target === document.body)).toBe(false)

    observedCalls.length = 0
    const p = host.querySelector('#sel-p')!
    const range = document.createRange()
    range.setStart(p.firstChild!, 0)
    range.setEnd(p.firstChild!, 5)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    await act(async () => {
      p.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }))
    })
    expect(observedCalls.length).toBeGreaterThan(0)
    // With a scoped container present, ArkmeMessageTextSelection must never observe document.body with subtree: true.
    expect(observedCalls.some(c => c.target === document.body && c.options?.subtree === true)).toBe(false)
  })

  it('windows AlphabeticalContactList with >200 items while keeping letter index jump working', async () => {
    const items: Array<Extract<ArkmeDirectoryItem, { kind: 'contact' }>> = Array.from({ length: 240 }, (_, i) => {
      const code = 65 + (i % 26)
      const letter = String.fromCharCode(code)
      return {
        kind: 'contact',
        contactRef: `c-${i}`,
        displayName: `${letter} Contact ${String(i).padStart(3, '0')}`,
        nickname: `${letter}${String(i).padStart(3, '0')}`,
        remark: '',
      }
    })
    const scrollBox = document.createElement('div')
    scrollBox.style.overflowY = 'auto'
    Object.defineProperty(scrollBox, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(scrollBox, 'scrollTop', { value: 0, writable: true, configurable: true })
    host.append(scrollBox)
    const listRoot = createRoot(scrollBox)
    try {
      await act(async () => {
        listRoot.render(
          <AlphabeticalContactList
            items={items}
            selection={{ kind: 'none' }}
            onSelect={() => {}}
            onOpenGroup={() => {}}
            onOpenBot={() => {}}
          />,
        )
      })
      const initialRows = scrollBox.querySelectorAll('[data-directory-row-kind="contact"]').length
      expect(initialRows).toBeGreaterThan(0)
      expect(initialRows).toBeLessThan(60)

      // Jump to letter Z and verify rows shift to Z items.
      const jumpZ = scrollBox.querySelector<HTMLButtonElement>('[data-directory-letter-jump="Z"]')!
      expect(jumpZ).not.toBeNull()
      await act(async () => { jumpZ.click() })
      expect(scrollBox.querySelector('[data-directory-letter="Z"]')).not.toBeNull()
      const afterJumpRows = scrollBox.querySelectorAll('[data-directory-row-kind="contact"]').length
      expect(afterJumpRows).toBeLessThan(60)
    } finally {
      await act(async () => { listRoot.unmount() })
      scrollBox.remove()
    }
  })

  it('windows ArkmeBotConversationSurface and ArkmeNotificationCenter for >200 items', async () => {
    vi.stubGlobal('HTMLElement', HTMLElement)
    const origScrollTo = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.scrollTo = function (arg1?: ScrollToOptions | number, arg2?: number) {
      if (typeof arg1 === 'object' && arg1 !== null && typeof arg1.top === 'number') this.scrollTop = arg1.top
      else if (typeof arg2 === 'number') this.scrollTop = arg2
    }
    try {
    const bot: ArkmeBotSummary = {
      botRef: 'bot-big', name: 'Big Bot', provider: 'openclaw', description: '', status: 'online',
      directChatAvailable: true, privateChatOutboundEnabled: true, conversationProjection: 'chat',
    }
    const messages = Array.from({ length: 220 }, (_, i) => ({
      messageId: `msg-${i}`,
      messageActionRef: `act-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `message ${i}`,
      createdAtMillis: 1_700_000_000_000 + i * 1000,
      attachments: [],
    }))
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'bots.private-chat.open' || op === 'bots.private-chat.refresh') return { bot, messages }
      return {}
    })
    await act(async () => {
      root.render(<ArkmeBotConversationSurface bot={bot} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const renderedBubbles = host.querySelectorAll('[data-arkme-message-content="message"]')
    expect(renderedBubbles.length).toBeGreaterThan(0)
    expect(renderedBubbles.length).toBeLessThan(60)

    // Verify notification center also mounts cleanly when signed in with >200 arrangements.
    arkmeAuthStore.setAuth({ status: 'authenticated', userId: 11, environment: 'prod' })
    const arrangements = Array.from({ length: 220 }, (_, i) => ({
      eventRef: `ev-${i}`,
      title: `Notice ${i}`,
      description: `desc ${i}`,
      read: true,
      eventAtMillis: 1_700_000_000_000 + i * 60_000,
      remindAtMillis: 1_700_000_000_000 + i * 60_000,
      createdAtMillis: 1_700_000_000_000 + i * 60_000,
      updatedAtMillis: 1_700_000_000_000 + i * 60_000,
    }))
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'arrangements.reminders.list') return { items: arrangements }
      if (op === 'world.interactions.summary') return { unreadCount: 0, seenThroughSequence: 0 }
      if (op === 'ai-letter.unread') return { unreadCount: 0 }
      if (op === 'ai-letter.list') return { items: [] }
      if (op === 'world.subscriptions') return { items: [], unreadCount: 0 }
      return { items: [] }
    })
    await act(async () => {
      root.render(<ArkmeNotificationCenter />)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const renderedNotices = host.querySelectorAll('[data-notification-id]')
    expect(renderedNotices.length).toBeGreaterThan(0)
    expect(renderedNotices.length).toBeLessThan(60)
    } finally {
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })
})
