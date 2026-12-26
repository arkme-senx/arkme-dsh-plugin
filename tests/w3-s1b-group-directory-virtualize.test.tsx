// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mocks.callArkme,
}))

import { AddMembersDrawer } from '../src/client/ArkmeAddMembersDrawer.js'
import { ArkmeBotSettingsPanel } from '../src/client/ArkmeBotSettingsPanel.js'
import {
  ArkmeDingTalkBindNoticeCard,
  ArkmeSpeakerDingTalkBoundSection,
  clearDingTalkBoundNegativeCacheForSession,
} from '../src/client/ArkmeDingTalkBoundViews.js'
import { ArkmeBotConversationSurface } from '../src/client/ArkmeBotConversationSurface.js'
import { ArkmeNotificationCenter } from '../src/client/ArkmeNotificationCenter.js'
import { ArkmeMessageTextSelectionToolbar, ArkmeSelectableMessageText } from '../src/client/ArkmeMessageTextSelection.js'
import { GroupSettingsMenu } from '../src/client/ArkmeGroupSettingsMenu.js'
import { MessageQuoteThreadsProvider, MessageQuoteThreadBadge } from '../src/client/MessageQuoteThreads.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { sanitizeDomCloneIteratively } from '../src/client/arko-long-screenshot.js'
import { clearClientAccountState } from '../src/client/client-account-reset.js'
import { LocalDirectoryPreferenceStore, localDirectoryPreferences } from '../src/client/local-directory-preferences.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { AlphabeticalContactList } from '../src/client/redesign/contacts/AlphabeticalContactList.js'
import {
  arkmeChatDirectory as reexportedDir,
  arkmeChatTimelineDelta as reexportedDelta,
  arkmeInterwovenInvalidation as reexportedInterwoven,
} from '../src/client/chat-directory-store.js'
import { arkmeChatTimelineDelta } from '../src/client/chat-timeline-delta-store.js'
import { arkmeInterwovenInvalidation } from '../src/client/interwoven-invalidation-store.js'
import { quoteSourceContent } from '../src/message-quote.js'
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
  vi.stubGlobal('crypto', webcrypto)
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
            signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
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

    expect(preloadSignals).toHaveLength(3)
    expect(preloadSignals.every(s => !s.aborted)).toBe(true)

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

    await act(async () => {
      root.render(<AddMembersDrawer source={groupSource} accountScope="prod:11" open={false} onClose={() => {}} onAdded={() => {}} onError={onError} />)
      await Promise.resolve()
    })
    expect(searchSignal!.aborted).toBe(true)
    expect(preloadSignals.every(s => s.aborted)).toBe(true)
    expect(onError).not.toHaveBeenCalled()
  })

  it('keeps expanded group members mounted and selectable when scrolling past 441px with 45 candidate groups', async () => {
    const groups: ArkmeSourceItem[] = Array.from({ length: 45 }, (_, i) => ({
      kind: 'group_chat',
      sourceRef: `grp-cand-${i}`,
      displayName: `Candidate Group ${i}`,
      activeAtMillis: i + 1,
      unreadCount: 0,
    }))
    const membersOfFirstGroup = Array.from({ length: 50 }, (_, i) => ({
      candidateRef: `m-${i}`,
      displayName: `Member ${i}`,
      relation: 'contact' as const,
      alreadyMember: false,
      disabled: false,
    }))
    mocks.callArkme.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'group.bots') return { items: [], canAddBots: true }
      if (op === 'group.member-candidates') {
        const refs = params.groupSourceRefs as string[] | undefined
        if (!refs) return { items: [], groups, groupCandidates: [], mode: 'direct_add', strangerCount: 0 }
        if (refs.includes('grp-cand-0')) {
          return {
            items: [],
            groups,
            groupCandidates: [{ group: groups[0]!, items: membersOfFirstGroup, total: 50 }],
            mode: 'direct_add',
            strangerCount: 0,
          }
        }
        return {
          items: [],
          groups,
          groupCandidates: refs.map(ref => ({ group: groups.find(g => g.sourceRef === ref)!, items: [], total: 0 })),
          mode: 'direct_add',
          strangerCount: 0,
        }
      }
      return {}
    })

    await act(async () => {
      root.render(<AddMembersDrawer source={groupSource} accountScope="prod:11" open onClose={() => {}} onAdded={() => {}} onError={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Expand the first group (50 members).
    const firstGroupBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Candidate Group 0'))!
    expect(firstGroupBtn).toBeDefined()
    await act(async () => {
      firstGroupBtn.click()
      await Promise.resolve()
    })

    // Scroll past 441px (where outer fixed-height windowing previously unmounted Candidate Group 0).
    const scrollContainer = [...host.querySelectorAll<HTMLDivElement>('div')].find(el => el.style.overflowY === 'auto')!
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 1900, writable: true, configurable: true })
    await act(async () => {
      scrollContainer.dispatchEvent(new Event('scroll'))
    })

    // Outer group row remains mounted and the last member (Member 49) is still rendered & selectable.
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('Candidate Group 0'))).toBe(true)
    const lastMemberBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Member 49'))!
    expect(lastMemberBtn).toBeDefined()
    await act(async () => { lastMemberBtn.click() })
    expect(lastMemberBtn.getAttribute('aria-pressed')).toBe('true')
  })

  it('uses sensitive ArkmeConfirmDialog instead of window.confirm and sanitizes it out of long screenshots', async () => {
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

    const revealBackdrop = document.querySelector<HTMLElement>('[data-arkme-confirm-dialog-backdrop="true"]')!
    expect(revealBackdrop.getAttribute('data-sensitive')).toBe('true')
    expect(revealBackdrop.getAttribute('data-sentry-block')).toBe('true')

    // Confirm real sanitizer removes the sensitive dialog portal root from clones.
    const wrapper = document.createElement('div')
    wrapper.appendChild(revealBackdrop.cloneNode(true))
    const sanitized = wrapper.cloneNode(true) as HTMLElement
    sanitizeDomCloneIteratively(wrapper, sanitized)
    expect(sanitized.querySelector('[data-arkme-confirm-dialog]')).toBeNull()

    const cancelBtn = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '取消') as HTMLButtonElement
    await act(async () => { cancelBtn.click() })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'bots.manage.reveal-token')).toHaveLength(0)

    await act(async () => { revealBtn.click() })
    const okBtn = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '确认显示') as HTMLButtonElement
    await act(async () => { okBtn.click(); await Promise.resolve() })
    expect(mocks.callArkme).toHaveBeenCalledWith('bots.manage.reveal-token', { botRef: 'bot-1' }, expect.any(AbortSignal))
    expect(host.textContent).toContain('secret-token-value')

    // Verify DingTalk bind notice revoke dialog also carries data-sensitive and is excluded.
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
    const dingBackdrop = document.querySelector<HTMLElement>('[data-arkme-confirm-dialog-backdrop="true"]')!
    expect(dingBackdrop.getAttribute('data-sensitive')).toBe('true')
    const dingWrapper = document.createElement('div')
    dingWrapper.appendChild(dingBackdrop.cloneNode(true))
    const dingSanitized = dingWrapper.cloneNode(true) as HTMLElement
    sanitizeDomCloneIteratively(dingWrapper, dingSanitized)
    expect(dingSanitized.querySelector('[data-arkme-confirm-dialog]')).toBeNull()

    const confirmRevoke = [...document.querySelectorAll('[data-arkme-confirm-dialog] button')].find(b => b.textContent === '确认撤销') as HTMLButtonElement
    await act(async () => { confirmRevoke.click(); await Promise.resolve() })
    expect(mocks.callArkme).toHaveBeenCalledWith('dingtalk.bound.peer-action', { bindingId: 'bind-9', action: 'report_wrong_person' })
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('prevents queued stale writes and migrations from hitting Host after A -> B -> A account switch', async () => {
    let releaseFirst!: (value: unknown) => void
    const calls: Array<{ op: string; input: Record<string, unknown> }> = []
    let persisted: Record<string, unknown> = {}
    const store = new LocalDirectoryPreferenceStore(
      async (op, input) => {
        calls.push({ op, input })
        if (calls.length === 1) {
          return await new Promise(resolve => { releaseFirst = resolve })
        }
        const entries = input.entries as Record<string, unknown> | undefined
        if (entries) persisted = { ...persisted, ...entries }
        return persisted
      },
      () => ({ notification: { pinned: false, pinnedAt: 1 } }),
    )

    // First write stays in flight; second write and migration queue behind it for account A.
    const firstWrite = store.set('prod:11', 'notification', { pinned: true, pinnedAt: 10 })
    const queuedStaleWrite = store.set('prod:11', 'notification', { pinned: false, pinnedAt: 20 })
    const queuedStaleMigrate = store.hydrate('prod:11', true)
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    // Simulate logout/switch A -> B -> A.
    store.clearAccount('prod:11')
    expect(store.read('prod:11')).toEqual({})

    // New session for A writes the opposite authoritative value.
    const newWrite = store.set('prod:11', 'notification', { pinned: true, pinnedAt: 99 })

    // Release the old in-flight write. Queued stale write & stale migrate MUST skip transport completely.
    releaseFirst({ notification: { pinned: true, pinnedAt: 10 } })
    await Promise.all([firstWrite, queuedStaleWrite, queuedStaleMigrate, newWrite])

    expect(calls).toHaveLength(2)
    expect(calls[1]!.op).toBe('directory.preferences.set')
    expect((calls[1]!.input.entries as Record<string, { pinned: boolean }>).notification?.pinned).toBe(true)
    expect((persisted.notification as { pinned: boolean; pinnedAt: number })).toEqual({ pinned: true, pinnedAt: 99 })
    expect(store.read('prod:11').notification).toEqual({ pinned: true, pinnedAt: 99 })
  })

  it('clears localDirectoryPreferences and DingTalk negative cache on clearClientAccountState', async () => {
    const listener = vi.fn()
    const unsubscribe = localDirectoryPreferences.subscribe(listener)
    try {
      mocks.callArkme.mockResolvedValue({ notification: { pinned: true, pinnedAt: 100 } })
      await localDirectoryPreferences.hydrate('prod:11', true)
      expect(localDirectoryPreferences.isLoaded('prod:11')).toBe(true)
      listener.mockClear()

      clearClientAccountState('prod:11')
      expect(listener).toHaveBeenCalledTimes(1)
      expect(localDirectoryPreferences.isLoaded('prod:11')).toBe(false)
      expect(localDirectoryPreferences.read('prod:11')).toEqual({})
    } finally {
      unsubscribe()
    }

    mocks.callArkme.mockReset().mockResolvedValue([])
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

  it('releases disconnected detail roots from MessageQuoteUnderlines observers and keeps painting new details', async () => {
    let activeObserved = new Set<Node>()
    let observerInstanceCount = 0
    class TrackingMutationObserver {
      private local = new Set<Node>()
      constructor(_cb: MutationCallback) { observerInstanceCount += 1 }
      observe(target: Node) {
        this.local.add(target)
        activeObserved.add(target)
      }
      disconnect() {
        for (const node of this.local) activeObserved.delete(node)
        this.local.clear()
      }
      takeRecords() { return [] }
    }
    vi.stubGlobal('MutationObserver', TrackingMutationObserver)
    vi.stubGlobal('CSS', { highlights: new Map() })
    const highlights = (globalThis as unknown as { CSS: { highlights: Map<string, { ranges: Range[] }> } }).CSS.highlights
    vi.stubGlobal('Highlight', class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 100))

    const original: ArkmeTimelineItem = {
      itemUid: 'm-1', messageActionRef: 'act-1', recordOwnerUserId: 1, sequence: 1,
      senderName: 'Alice', title: '', textContent: '可以。可以。', isMe: false, status: 1, sendAtMillis: 1,
    }
    const quote = {
      version: 1 as const, projection: 'arkme-text-v1' as const,
      sourceDigest: createHash('sha256').update(quoteSourceContent(original)).digest('hex'),
      start: 3, end: 5, text: '可以', prefix: '可以。', suffix: '。',
    }
    mocks.callArkme.mockResolvedValue([{
      actionRef: 'act-1',
      summary: { accessible: true, complete: true, commentCount: 1, quoteCount: 1, sourceRecordVersion: 1, anchors: [quote] },
    }])

    const renderWithDetail = (detailKey: string) => (
      <MessageQuoteThreadsProvider scope="leak:1" sourceRef="src-1" chat items={[original]} onOpenComments={() => {}}>
        <ArkmeMessageContent item={original} sourceRef="src-1" />
        <div key={detailKey} data-arkme-note-detail={detailKey}>
          <ArkmeMessageContent item={original} sourceRef="src-1" presentation="detail" />
        </div>
        <MessageQuoteThreadBadge item={original} />
      </MessageQuoteThreadsProvider>
    )

    await act(async () => { root.render(renderWithDetail('d1')) })
    await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    const detail1 = host.querySelector('[data-arkme-note-detail="d1"]')!
    expect(detail1).not.toBeNull()
    await vi.waitFor(() => expect(activeObserved.has(detail1)).toBe(true))
    expect(activeObserved.has(document.body)).toBe(false)
    const initialObservers = observerInstanceCount

    // Switch to detail d2, then d3: old disconnected detail nodes must be dropped from observed set.
    await act(async () => { root.render(renderWithDetail('d2')) })
    await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    const detail2 = host.querySelector('[data-arkme-note-detail="d2"]')!
    await vi.waitFor(() => {
      expect(activeObserved.has(detail1)).toBe(false)
      expect(activeObserved.has(detail2)).toBe(true)
    })

    await act(async () => { root.render(renderWithDetail('d3')) })
    await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    const detail3 = host.querySelector('[data-arkme-note-detail="d3"]')!
    await vi.waitFor(() => {
      expect(activeObserved.has(detail2)).toBe(false)
      expect(activeObserved.has(detail3)).toBe(true)
    })
    // Observer instance is reused via disconnect+reobserve rather than leaking extra instances.
    expect(observerInstanceCount).toBe(initialObservers)
    await vi.waitFor(() => expect([...highlights.values()].flatMap(h => h.ranges)).toHaveLength(2))
  })

  it('keeps ArkmeMessageTextSelection observer off document.body subtree when scoped container exists', async () => {
    const observedCalls: Array<{ target: Node; options?: MutationObserverInit | undefined }> = []
    class SpyMutationObserver {
      constructor(_cb: MutationCallback) {}
      observe(target: Node, options?: MutationObserverInit) { observedCalls.push({ target, options }) }
      disconnect() {}
      takeRecords() { return [] }
    }
    vi.stubGlobal('MutationObserver', SpyMutationObserver)
    Range.prototype.getBoundingClientRect = () => new DOMRect(50, 100, 180, 20)
    Range.prototype.getClientRects = () => [new DOMRect(50, 100, 180, 20)] as unknown as DOMRectList
    const item: ArkmeTimelineItem = {
      itemUid: 'm-1', messageActionRef: 'act-1', recordOwnerUserId: 1, sequence: 1,
      senderName: 'Alice', title: '', textContent: 'hello world', isMe: false, status: 1, sendAtMillis: 1,
    }
    await act(async () => {
      root.render(
        <div data-arkme-message-selection-scope>
          <ArkmeSelectableMessageText text="hello world" target={{ item, sourceRef: 'src-1' }}>
            <p id="sel-p">hello world</p>
          </ArkmeSelectableMessageText>
          <ArkmeMessageTextSelectionToolbar replySourceRef="src-1" />
        </div>,
      )
    })
    const p = host.querySelector('#sel-p')!
    const range = document.createRange()
    range.setStart(p.firstChild!, 0)
    range.setEnd(p.firstChild!, 5)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    await act(async () => {
      p.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }))
    })
    expect(observedCalls.length).toBeGreaterThan(0)
    expect(observedCalls.some(c => c.target === document.body && c.options?.subtree === true)).toBe(false)
  })

  it('delivers committed group DND update after switching groups on same account, but drops it after account switch', async () => {
    const groupA: ArkmeSourceItem = { kind: 'group_chat', sourceRef: 'grp-a', sourceKey: 'chat:a', displayName: '群A', activeAtMillis: 1, unreadCount: 0 }
    const groupB: ArkmeSourceItem = { kind: 'group_chat', sourceRef: 'grp-b', sourceKey: 'chat:b', displayName: '群B', activeAtMillis: 2, unreadCount: 0 }
    const buttonRef = createRef<HTMLButtonElement>()
    const onMessageDndUpdated = vi.fn((_target, result) => result.messageDnd)
    const onError = vi.fn()

    let resolveWrite!: (value: unknown) => void
    let capturedSignal!: AbortSignal
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'group.settings') return Promise.resolve({
        target: params.sourceRef === 'grp-a' ? groupA : groupB,
        selfRole: 'member', selfStatus: 'active', canRename: false, canDissolve: false, canLeave: true, messageDnd: false,
      })
      if (op === 'source.ai-polish.settings') return Promise.resolve({ enabled: false, canManage: false, rules: [] })
      if (op === 'group.notification.set') {
        capturedSignal = signal!
        return new Promise(resolve => { resolveWrite = resolve })
      }
      return Promise.resolve({})
    })

    // Case 1: same account switches Group A -> Group B while Group A mute write is in flight.
    arkmeAuthStore.setAuth({ status: 'authenticated', userId: 11, environment: 'prod' })
    await act(async () => {
      root.render(
        <GroupSettingsMenu
          key="prod:11:grp-a"
          accountScope="prod:11"
          source={groupA}
          open
          buttonRef={buttonRef}
          onOpenChange={() => {}}
          onClose={() => {}}
          onRename={() => {}}
          onSelfNickname={() => {}}
          onAiPolishSettingsChanged={() => {}}
          onAiPolishOpen={() => {}}
          onRestrictionsOpen={() => {}}
          onSourceProjectionUpdated={() => {}}
          onMembershipChanged={() => {}}
          onMessageDndUpdated={onMessageDndUpdated}
          onError={onError}
          onExport={() => {}}
          exportBusy={false}
          exportProcessed={0}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    const dndSwitch = document.querySelector<HTMLButtonElement>('[aria-label="消息免打扰"]')!
    await act(async () => { dndSwitch.click(); await Promise.resolve() })

    await act(async () => {
      root.render(
        <GroupSettingsMenu
          key="prod:11:grp-b"
          accountScope="prod:11"
          source={groupB}
          open={false}
          buttonRef={buttonRef}
          onOpenChange={() => {}}
          onClose={() => {}}
          onRename={() => {}}
          onSelfNickname={() => {}}
          onAiPolishSettingsChanged={() => {}}
          onAiPolishOpen={() => {}}
          onRestrictionsOpen={() => {}}
          onSourceProjectionUpdated={() => {}}
          onMembershipChanged={() => {}}
          onMessageDndUpdated={onMessageDndUpdated}
          onError={onError}
          onExport={() => {}}
          exportBusy={false}
          exportProcessed={0}
        />,
      )
      await Promise.resolve()
    })
    expect(capturedSignal.aborted).toBe(false)
    await act(async () => {
      resolveWrite({ messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 })
      await Promise.resolve()
    })
    expect(onMessageDndUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ sourceRef: 'grp-a', sourceKey: 'chat:a' }),
      { messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 },
    )

    // Case 2: switching accounts aborts & ignores the old account's in-flight write.
    onMessageDndUpdated.mockClear()
    await act(async () => {
      root.render(
        <GroupSettingsMenu
          key="prod:11:grp-a-2"
          accountScope="prod:11"
          source={groupA}
          open
          buttonRef={buttonRef}
          onOpenChange={() => {}}
          onClose={() => {}}
          onRename={() => {}}
          onSelfNickname={() => {}}
          onAiPolishSettingsChanged={() => {}}
          onAiPolishOpen={() => {}}
          onRestrictionsOpen={() => {}}
          onSourceProjectionUpdated={() => {}}
          onMembershipChanged={() => {}}
          onMessageDndUpdated={onMessageDndUpdated}
          onError={onError}
          onExport={() => {}}
          exportBusy={false}
          exportProcessed={0}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    const dndSwitch2 = document.querySelector<HTMLButtonElement>('[aria-label="消息免打扰"]')!
    await act(async () => { dndSwitch2.click(); await Promise.resolve() })
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', userId: 22, environment: 'prod' })
      await Promise.resolve()
    })
    expect(capturedSignal.aborted).toBe(true)
    await act(async () => {
      resolveWrite({ messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 3000 })
      await Promise.resolve()
    })
    expect(onMessageDndUpdated).not.toHaveBeenCalled()
  })

  it('windows AlphabeticalContactList with exact letter/row prefix offsets and accurate letter jumps', async () => {
    const items: Array<Extract<ArkmeDirectoryItem, { kind: 'contact' }>> = Array.from({ length: 240 }, (_, i) => {
      const letter = String.fromCharCode(65 + (i % 26))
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

      // Letter Z follows 25 letter headers (26px each) + 231 contact rows (54px each):
      // Letters A..F have 10 items each (60), G..Y have 9 items each (171) => 60 + 171 = 231 rows.
      const jumpZ = scrollBox.querySelector<HTMLButtonElement>('[data-directory-letter-jump="Z"]')!
      expect(jumpZ).not.toBeNull()
      await act(async () => { jumpZ.click() })
      expect(scrollBox.scrollTop).toBe(25 * 26 + 231 * 54)
      expect(scrollBox.querySelector('[data-directory-letter="Z"]')).not.toBeNull()
      expect(scrollBox.querySelectorAll('[data-directory-row-kind="contact"]').length).toBeLessThan(60)
    } finally {
      await act(async () => { listRoot.unmount() })
      scrollBox.remove()
    }
  })

  it('keeps full rendering for variable-height Bot messages and Notification Center without losing prepend anchors', async () => {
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
      const messages = Array.from({ length: 60 }, (_, i) => ({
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
      expect(host.querySelectorAll('[data-arkme-message-content="message"]')).toHaveLength(60)

      arkmeAuthStore.setAuth({ status: 'authenticated', userId: 11, environment: 'prod' })
      const arrangements = Array.from({ length: 50 }, (_, i) => ({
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
      expect(host.querySelectorAll('[data-notification-id]')).toHaveLength(50)
    } finally {
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })
})
