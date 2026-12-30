// @vitest-environment jsdom
import { act, Profiler, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeReactionPreview } from '../src/client/ArkmeReactionPreview.js'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import { ArkmeReadReceiptControl } from '../src/client/ArkmeReadReceiptControl.js'
import { ArkmeReadReceiptPanel } from '../src/client/ArkmeReadReceiptPanel.js'
import { StandaloneChunkErrorBoundary, isDynamicChunkLoadError } from '../src/client/StandaloneChunkErrorBoundary.js'
import { readLastNavigationCache, readNavigationCache, writeNavigationCache } from '../src/client/navigation-cache.js'
import { TeamConversationMessage } from '../src/client/TeamConversationMessage.js'
import { WorkspaceCrashDiagnostics, WorkspaceNavigationTrace } from '../src/client/workspace-crash-diagnostics.js'
import { ArkmeSurface } from '../src/client/ArkmeSidebar.js'
import { WindowedTimelineRows } from '../src/client/WindowedTimelineRows.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta } from '../src/client/chat-directory-store.js'
import { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../src/client/composer-draft-store.js'
import { socialAccessStore } from '../src/client/social-access-store.js'
import { emptyTeamReceipt, type TeamReceiptState, type TeamReceiptStore } from '../src/client/team-read-receipts.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeNotificationActivation } from '../src/client/notification-activation-store.js'
import { arkmeDesktopNotifications } from '../src/client/desktop-notification-runtime.js'
import { reactionPreview } from '../src/client/reaction-preview-store.js'
import { callArkme } from '../src/client/api.js'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import type { TeamMessage } from '../src/team-app-contract.js'
import type { ArkmeSourceItem, ArkmeTimelineItem, ArkmeUserProfileSnapshot } from '../src/types.js'

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

function rect(left: number, right: number, top: number, bottom: number): DOMRect {
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON() { return {} },
  } as DOMRect
}

function buildUnifiedWindow(items: ArkmeTimelineItem[]): ArkmeUnifiedTimelineWindow {
  return {
    protocolVersion: 2,
    events: items.map(item => ({
      kind: 'message' as const,
      eventId: item.timelineEventId ?? item.itemUid,
      source: 'messages' as const,
      occurredAtMillis: item.sendAtMillis,
      orderTie: item.timelineOrderTie ?? String(item.sequence ?? 0).padStart(12, '0'),
      contentStatus: 'available' as const,
      item,
    })),
    sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready' as const, itemCount: 0 })),
    complete: true,
    windowTokens: ['crash-185-window'],
    hasMore: false,
    olderHasMore: false,
    newerHasMore: false,
  }
}

describe('workspace React #185 regression & error boundary classification', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    Element.prototype.scrollIntoView = () => {}
    HTMLElement.prototype.scrollTo = () => {}
    HTMLDialogElement.prototype.close = function () { this.open = false }
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    sessionStorage.clear()
    localStorage.clear()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    sessionStorage.clear()
    localStorage.clear()
    reactionPreview.setScope(undefined)
    socialAccessStore.activate(undefined)
    arkmeChatTimelineDelta.publish([])
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not re-measure or trigger #185 across 60 mounted reaction previews under rapid parent re-renders', async () => {
    reactionPreview.setScope('test:42')
    vi.spyOn(reactionPreview, 'watch').mockReturnValue(() => {})
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-arkme-width-viewport')) return rect(0, 900, 0, 700)
      if (this.hasAttribute('data-arkme-message-direction')) return rect(120, 420, 100, 160)
      return rect(120, 420, 100, 160)
    })

    const trace = new WorkspaceNavigationTrace()
    const scrollport = { current: null as HTMLDivElement | null }
    let bumpParent!: () => void

    function TimelineHarness() {
      const [tick, setTick] = useState(0)
      bumpParent = () => setTick(value => value + 1)
      const rows = Array.from({ length: 60 }, (_, index) => ({
        id: `message:m-${index}`,
        renderKey: `m-${index}`,
      }))
      return (
        <div
          data-arkme-width-viewport
          ref={node => { scrollport.current = node }}
        >
          <ul>
            <WindowedTimelineRows
              rowIds={rows}
              scrollport={scrollport}
              renderRow={index => (
                <li key={`row-${index}`}>
                  <ArkmeReactionPreview
                    scope="test:42"
                    isMe={index % 2 === 0}
                    enabled={index < 55 || tick > 5}
                    target={{
                      id: `group:m-${index}`,
                      source: '活跃群聊',
                      sourceKey: 'chat:group-1',
                      itemUid: `m-${index}`,
                      text: `消息 ${index} #${tick}`,
                      sourceRef: `ref-${tick}`,
                      messageActionRef: `act-${index}`,
                    }}
                  >
                    <div data-arkme-message-direction={index % 2 === 0 ? 'self' : 'other'}>
                      消息 {index} #{tick}
                    </div>
                  </ArkmeReactionPreview>
                </li>
              )}
            />
          </ul>
        </div>
      )
    }

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <WorkspaceCrashDiagnostics trace={trace}>
            <TimelineHarness />
          </WorkspaceCrashDiagnostics>
        </StandaloneChunkErrorBoundary>,
      )
    })

    // First 60 rows settled; subsequent parent re-renders where enabled/standalone/isMe
    // are unchanged must not trigger synchronous layout re-measures on every row.
    const callsAfterMount = rectSpy.mock.calls.length
    expect(callsAfterMount).toBeGreaterThan(0)

    for (let step = 0; step < 65; step++) {
      await act(async () => { bumpParent() })
    }

    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    // Only the 5 rows whose `enabled` flipped false -> true at tick === 6 should measure;
    // the other 55 rows must NOT re-run positionToolbar across 65 parent commits.
    const extraCalls = rectSpy.mock.calls.length - callsAfterMount
    expect(extraCalls).toBeLessThan(60)
  })

  it('quantizes subpixel jitter, ignores NaN geometry, excludes viewport scrollbar width, caps synchronous oscillation loops, and recovers on next turn', async () => {
    reactionPreview.setScope('test:42')
    vi.spyOn(reactionPreview, 'watch').mockReturnValue(() => {})
    const resizeCallbacks = new Set<() => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) { resizeCallbacks.add(callback) }
      observe() {}
      unobserve() {}
      disconnect() { resizeCallbacks.delete(this.callback) }
    })

    let mode: 'jitter' | 'nan' | 'scrollbar' | 'oscillate' | 'settled' = 'jitter'
    let jitterStep = 0
    let oscillateStep = 0
    let previewCommits = 0
    let driveSyncOscillation = false
    let syncFeedbackFires = 0

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-arkme-width-viewport')) return rect(0, 600, 0, 500)
      if (mode === 'nan') return rect(Number.NaN, 500, 100, 200)
      if (mode === 'scrollbar') {
        if (this.hasAttribute('data-arkme-message-direction')) return rect(200, 560, 100, 200)
        return rect(200, 560, 100, 200)
      }
      if (mode === 'oscillate') {
        if (this.hasAttribute('data-arkme-message-direction')) {
          const delta = (oscillateStep++ % 2) * 20
          return rect(100 + delta, 300 + delta, 100, 200)
        }
        return rect(100, 300, 100, 200)
      }
      if (mode === 'settled') {
        if (this.hasAttribute('data-arkme-message-direction')) return rect(160, 360, 100, 200)
        return rect(100, 300, 100, 200)
      }
      // Subpixel IEEE-754 noise within ±0.2px around 200 / 300.
      const eps = (jitterStep++ % 3 - 1) * 0.08
      if (this.hasAttribute('data-arkme-message-direction')) return rect(120 + eps, 420 + eps, 100 + eps, 274 + eps)
      return rect(100 + eps, 420 + eps, 100 + eps, 274 + eps)
    })

    const target = { id: 'msg-1', source: '群', text: '测试', messageActionRef: 'act-1' }

    function Probe() {
      return (
        <div
          data-arkme-width-viewport
          ref={node => {
            if (!node) return
            Object.defineProperty(node, 'clientWidth', { value: 585, configurable: true })
            Object.defineProperty(node, 'clientLeft', { value: 0, configurable: true })
          }}
        >
          <Profiler
            id="reaction-preview"
            onRender={() => {
              previewCommits += 1
              if (driveSyncOscillation && syncFeedbackFires < 80) {
                syncFeedbackFires += 1
                resizeCallbacks.forEach(callback => callback())
              }
            }}
          >
            <ArkmeReactionPreview
              scope="test:42"
              isMe={false}
              target={target}
            >
              <div data-arkme-message-direction="other">内容</div>
            </ArkmeReactionPreview>
          </Profiler>
        </div>
      )
    }

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <Probe />
        </StandaloneChunkErrorBoundary>,
      )
    })

    const toolbar = host.querySelector<HTMLElement>('.arkme-reaction-hover-toolbar')!
    expect(toolbar.style.top).toBe('148px')
    const commitsAfterMount = previewCommits

    // 1. Repeated subpixel jitter within 0.2px must produce zero extra ArkmeReactionPreview commits.
    await act(async () => {
      for (let i = 0; i < 30; i++) resizeCallbacks.forEach(callback => callback())
    })
    expect(previewCommits).toBe(commitsAfterMount)

    // 2. Non-finite DOMRect coordinates must be safely ignored without corrupting style or committing.
    mode = 'nan'
    await act(async () => {
      resizeCallbacks.forEach(callback => callback())
    })
    expect(previewCommits).toBe(commitsAfterMount)
    expect(toolbar.style.top).toBe('148px')

    // 3. Viewport with 15px scrollbar (rect.right=600, clientWidth=585 -> edges.right=577):
    // bubble.right (560) + 32 = 592 > 577 => falls below bubble (beside=false, paddingTop=4px),
    // instead of using outer rect.right (592 <= 592 -> beside=true) which oscillates on scrollbar toggle.
    mode = 'scrollbar'
    await act(async () => {
      resizeCallbacks.forEach(callback => callback())
    })
    expect(toolbar.style.paddingTop).toBe('4px')
    expect(toolbar.style.top).toBe('100px')

    // 4. Genuine alternating geometry driven synchronously inside commit feedback:
    // without the synchronous burst cap this would recurse past React's depth-50 limit (#185).
    // Note: the initial ResizeObserver trigger runs before React flushes its microtask queue,
    // so React performs 1 initial commit + at most 12 capped synchronous nested commits (<= 13).
    const commitsBeforeOscillate = previewCommits
    const seenLeftValues = new Set<string>()
    mode = 'oscillate'
    driveSyncOscillation = true
    await act(async () => {
      resizeCallbacks.forEach(callback => callback())
    })
    driveSyncOscillation = false
    const oscillationCommits = previewCommits - commitsBeforeOscillate
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(oscillateStep).toBeGreaterThanOrEqual(13)
    expect(oscillationCommits).toBeGreaterThanOrEqual(12)
    expect(oscillationCommits).toBeLessThanOrEqual(13)
    expect(syncFeedbackFires).toBeLessThanOrEqual(13)
    seenLeftValues.add(toolbar.style.left)
    expect(['200px', '220px']).toContain(toolbar.style.left)

    // 5. Once microtask resets the burst counter and geometry settles, positioning recovers cleanly.
    mode = 'settled'
    await act(async () => {
      resizeCallbacks.forEach(callback => callback())
    })
    expect(toolbar.style.left).toBe('260px')
    expect(seenLeftValues.has(toolbar.style.left)).toBe(false)
  })

  it('repositions toolbar when receipt indicator resizes, swaps DOM nodes, or unmounts while outer containers stay fixed', async () => {
    reactionPreview.setScope('test:42')
    vi.spyOn(reactionPreview, 'watch').mockReturnValue(() => {})
    const observedElements = new Set<Element>()
    const unobservedElements: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element) { observedElements.add(target) }
      unobserve(target: Element) { observedElements.delete(target); unobservedElements.push(target) }
      disconnect() { observedElements.clear() }
    })

    // Keep viewport, root, and bubble rects completely constant across every state transition
    // and NEVER manually fire ResizeObserver, proving receipt indicator changes alone reposition the toolbar.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-arkme-width-viewport')) return rect(0, 900, 0, 700)
      if (this.hasAttribute('data-arkme-message-direction')) return rect(220, 600, 100, 300)
      const receiptState = this.getAttribute('data-arkme-read-receipt-indicator')
      if (receiptState !== null) {
        const isExpanded = receiptState === 'all-read' || receiptState === 'partial-read' || receiptState === 'count'
        return isExpanded ? rect(202, 214, 288, 300) : rect(206, 212, 294, 300)
      }
      return rect(100, 600, 100, 300)
    })

    // Part A: Real TeamConversationMessage where the same indicator span transitions
    // placeholder (6px) -> all-read (12px) asynchronously via TeamReceiptStore.
    let currentReceipt: TeamReceiptState = emptyTeamReceipt
    const listeners = new Set<() => void>()
    const receiptStore = {
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      get: () => currentReceipt,
      watch: () => () => {},
    } as unknown as TeamReceiptStore
    const onReceipts = vi.fn()
    const teamMessage: TeamMessage = {
      ref: 'team-msg-ref',
      key: 'team-msg-1',
      seq: 1,
      revision: 1,
      side: 'external',
      sender: { nickname: '我' },
      own: true,
      state: 'published',
      createdAt: 1,
      canEdit: false,
      canDelete: false,
      version: 1,
      contentStatus: 'available',
      media: [],
      content: { text_content: '团队消息回执回归', template_kind: 1 },
    }

    await act(async () => {
      root.render(
        <div data-arkme-width-viewport>
          <TeamConversationMessage
            accountKey="test:42"
            conversationKey="team-conv"
            conversationRef="team-conv-ref"
            message={teamMessage}
            avatar={null}
            writable
            showReceipts
            receiptStore={receiptStore}
            busy={false}
            onEdit={() => {}}
            onReceipts={onReceipts}
            onError={() => {}}
          />
        </div>,
      )
    })

    const teamToolbar = host.querySelector<HTMLElement>('.arkme-reaction-hover-toolbar')!
    const initialIndicator = host.querySelector<HTMLElement>('[data-arkme-read-receipt-indicator]')!
    expect(initialIndicator.getAttribute('data-arkme-read-receipt-indicator')).toBe('placeholder')
    expect(observedElements.has(initialIndicator)).toBe(true)
    // 6px placeholder: receipt.top (294) - parent.top (100) - 32 = 162px.
    expect(teamToolbar.style.top).toBe('162px')
    expect(teamToolbar.style.paddingBottom).toBe('6px')

    // Async receipt arrives: indicator grows 6px -> 12px (top 294 -> 288) on the same DOM node.
    currentReceipt = {
      value: { summary: { read: 2, unread: 0, total: 2 }, visitorRead: true, members: [], hasMore: false, senderExcluded: true },
      loading: false,
      at: 2,
    }
    await act(async () => {
      listeners.forEach(listener => listener())
    })

    const updatedIndicator = host.querySelector<HTMLElement>('[data-arkme-read-receipt-indicator]')!
    expect(updatedIndicator).toBe(initialIndicator)
    expect(updatedIndicator.getAttribute('data-arkme-read-receipt-indicator')).toBe('all-read')
    // 12px icon: receipt.top (288) - parent.top (100) - 32 = 156px; bottom (156+26+6=188) === receipt.top-parent.top (188).
    expect(teamToolbar.style.top).toBe('156px')
    const receiptButton = host.querySelector<HTMLButtonElement>('[data-arkme-read-receipt] button')!
    await act(async () => { receiptButton.click() })
    expect(onReceipts).toHaveBeenCalledWith(receiptButton)

    // Part B: Group-chat receipt control swapping non-interactive <span> (unread, 6px)
    // to interactive <button> (partial-read, 12px), then unmounting receipt entirely.
    observedElements.clear()
    unobservedElements.length = 0
    const groupTarget = { id: 'group:msg-receipt', source: '群', text: '群回执', messageActionRef: 'act-receipt' }
    await act(async () => {
      root.render(
        <div data-arkme-width-viewport>
          <ArkmeReactionPreview scope="test:42" isMe target={groupTarget}>
            <ArkmeReadReceiptControl state="unread" status="provisional" label="未读" />
            <div data-arkme-message-direction="self">群消息</div>
          </ArkmeReactionPreview>
        </div>,
      )
    })

    const groupToolbar = host.querySelector<HTMLElement>('.arkme-reaction-hover-toolbar')!
    const unreadIndicator = host.querySelector<HTMLElement>('[data-arkme-read-receipt-indicator="unread"]')!
    expect(observedElements.has(unreadIndicator)).toBe(true)
    expect(groupToolbar.style.top).toBe('162px')

    // Swap wrapper <span> -> <button> with new 12px indicator node.
    await act(async () => {
      root.render(
        <div data-arkme-width-viewport>
          <ArkmeReactionPreview scope="test:42" isMe target={groupTarget}>
            <ArkmeReadReceiptControl state="partial-read" status="ready" count={1} label="已读 1 / 未读 2" onClick={() => {}} />
            <div data-arkme-message-direction="self">群消息</div>
          </ArkmeReactionPreview>
        </div>,
      )
    })

    const partialIndicator = host.querySelector<HTMLElement>('[data-arkme-read-receipt-indicator="partial-read"]')!
    expect(partialIndicator).not.toBe(unreadIndicator)
    expect(unobservedElements).toContain(unreadIndicator)
    expect(observedElements.has(partialIndicator)).toBe(true)
    expect(groupToolbar.style.top).toBe('156px')

    // Remove receipt indicator completely: toolbar must move beside bubble (top = 300 - 100 - 26 = 174px).
    await act(async () => {
      root.render(
        <div data-arkme-width-viewport>
          <ArkmeReactionPreview scope="test:42" isMe target={groupTarget}>
            <div data-arkme-message-direction="self">群消息</div>
          </ArkmeReactionPreview>
        </div>,
      )
    })

    expect(unobservedElements).toContain(partialIndicator)
    expect(groupToolbar.style.top).toBe('174px')
    expect(groupToolbar.style.paddingRight).toBe('6px')
  })

  it('skips layout measurement when disabled or standalone and positions above receipt once enabled', async () => {
    reactionPreview.setScope('test:42')
    vi.spyOn(reactionPreview, 'watch').mockReturnValue(() => {})
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-arkme-message-direction')) return rect(200, 500, 100, 300)
      if (this.hasAttribute('data-arkme-read-receipt-indicator')) return rect(182, 194, 288, 300)
      return rect(200, 500, 100, 300)
    })

    const target = { id: 'msg-opt', source: '群', text: '发送中', messageActionRef: 'act-opt' }
    await act(async () => {
      root.render(
        <ArkmeReactionPreview scope="test:42" isMe enabled={false} target={target}>
          <div data-arkme-message-direction="self">发送中</div>
        </ArkmeReactionPreview>,
      )
    })
    expect(rectSpy).not.toHaveBeenCalled()

    await act(async () => {
      root.render(
        <ArkmeReactionPreview scope="test:42" isMe standalone enabled target={target}>
          <div data-arkme-message-direction="self">独立模式</div>
        </ArkmeReactionPreview>,
      )
    })
    expect(rectSpy).not.toHaveBeenCalled()

    // Once confirmed (enabled flips false -> true with receipt indicator mounted), toolbar aligns above receipt.
    await act(async () => {
      root.render(
        <ArkmeReactionPreview scope="test:42" isMe enabled target={target}>
          <span data-arkme-read-receipt-indicator="unread" />
          <div data-arkme-message-direction="self">已确认</div>
        </ArkmeReactionPreview>,
      )
    })
    const toolbar = host.querySelector<HTMLElement>('.arkme-reaction-hover-toolbar')!
    expect(toolbar.style.top).toBe('156px')
    expect(toolbar.style.paddingBottom).toBe('6px')
  })

  it('guards sibling layout effects (ArkmeReadReceiptPanel and ArkmeEmojiPicker) against subpixel re-render loops', async () => {
    let step = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
      const eps = (step++ % 3 - 1) * 0.08
      return rect(200 + eps, 260 + eps, 300 + eps, 330 + eps)
    })
    const anchor = document.createElement('button')
    host.append(anchor)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <ArkmeReadReceiptPanel anchor={anchor} label="群消息已读详情" onClose={() => {}}>
            <div>成员 0</div>
          </ArkmeReadReceiptPanel>
        </StandaloneChunkErrorBoundary>,
      )
    })
    for (let i = 1; i <= 65; i++) {
      await act(async () => {
        root.render(
          <StandaloneChunkErrorBoundary locale="zh">
            <ArkmeReadReceiptPanel anchor={anchor} label="群消息已读详情" onClose={() => {}}>
              <div>成员 {i}</div>
            </ArkmeReadReceiptPanel>
          </StandaloneChunkErrorBoundary>,
        )
      })
    }
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()

    let caret = { left: 100, right: 102, top: 420, bottom: 440, width: 2, height: 20 }
    let editor = { left: 80, right: 560, top: 400, bottom: 480, width: 480, height: 80 }
    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <ArkmeEmojiPicker
            mode="text"
            scopeKey="stable-scope"
            onSelect={() => {}}
            getCaretGeometry={() => caret}
            getEditorGeometry={() => editor}
          />
        </StandaloneChunkErrorBoundary>,
      )
    })
    const emojiTrigger = host.querySelector<HTMLButtonElement>('button')
    expect(emojiTrigger).not.toBeNull()
    await act(async () => { emojiTrigger!.click() })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()

    for (let i = 0; i < 65; i++) {
      const eps = (i % 3 - 1) * 0.08
      caret = { left: 100 + eps, right: 102 + eps, top: 420 + eps, bottom: 440 + eps, width: 2, height: 20 }
      editor = { left: 80 + eps, right: 560 + eps, top: 400 + eps, bottom: 480 + eps, width: 480, height: 80 }
      await act(async () => {
        root.render(
          <StandaloneChunkErrorBoundary locale="zh">
            <ArkmeEmojiPicker
              mode="text"
              scopeKey="stable-scope"
              onSelect={() => {}}
              getCaretGeometry={() => caret}
              getEditorGeometry={() => editor}
            />
          </StandaloneChunkErrorBoundary>,
        )
      })
    }
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
  })

  it('survives high-frequency message sends and group-chat incoming deltas in real ArkmeSurface without #185', async () => {
    const groupSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'group-stress-ref',
      sourceKey: 'chat:group-stress',
      displayName: '高频测试群',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
      latestSequence: 50,
    }
    const baseItems: ArkmeTimelineItem[] = Array.from({ length: 50 }, (_, index) => ({
      itemUid: `seed-${index + 1}`,
      timelineEventId: `ev-seed-${index + 1}`,
      timelineOrderTie: String(index + 1).padStart(12, '0'),
      timelineItemKey: `rel-seed-${index + 1}`,
      sequence: index + 1,
      senderName: index % 2 === 0 ? '我' : '群友',
      isMe: index % 2 === 0,
      sendAtMillis: 1_700_000_000_000 + index * 1000,
      title: '',
      textContent: `历史消息 ${index + 1}`,
      status: 1,
      messageActionRef: `act-seed-${index + 1}`,
    }))
    let nextSequence = 50
    const allItems = [...baseItems]
    const sentTexts: string[] = []

    vi.mocked(callArkme).mockImplementation(async (method, params: any) => {
      if (method === 'source.timeline' && params?.cursor?.unified?.cacheOnly) throw new Error('No cache')
      if (method === 'conversation.viewport.read') return [] as never
      if (method === 'source.timeline-cache.read') return undefined as never
      if (method === 'source.timeline') {
        return {
          source: { ...groupSource, latestSequence: nextSequence },
          items: [...allItems],
          unified: buildUnifiedWindow(allItems),
          hasMore: false,
        } as never
      }
      if (method === 'source.send-text') {
        sentTexts.push(String(params.textContent ?? ''))
        nextSequence += 1
        const seq = nextSequence
        const sent: ArkmeTimelineItem = {
          itemUid: params.recordUid,
          timelineEventId: `ev-send-${seq}`,
          timelineOrderTie: String(seq).padStart(12, '0'),
          timelineItemKey: `rel-send-${seq}`,
          sequence: seq,
          senderName: '我',
          isMe: true,
          sendAtMillis: params.sendAtMillis ?? Date.now(),
          title: '',
          textContent: params.textContent,
          status: 1,
          messageActionRef: `act-send-${seq}`,
        }
        allItems.push(sent)
        return {
          sourceRef: groupSource.sourceRef,
          itemUid: sent.itemUid,
          status: 1,
          localState: 'synced',
          sequence: seq,
          sendAtMillis: sent.sendAtMillis,
          messageActionRef: sent.messageActionRef,
        } as never
      }
      if (method === 'source.members') return { items: [], total: 2, activeCount: 2 } as never
      if (method === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 } as never
      if (method === 'files.send.tasks') return [] as never
      if (method === 'files.capabilities') return { version: 1 } as never
      if (method === 'provider.capabilities') return { features: { markdownQuickNotes: true } } as never
      if (method === 'user.profile' || method === 'user.profile.refresh') {
        const snapshot: ArkmeUserProfileSnapshot = {
          profile: {
            userId: 42,
            displayName: '测试用户',
            nickname: '测试用户',
            avatarRef: '',
            arkmeId: 'test_42',
            accountType: 1,
            createdAt: 1,
            bindings: { apple: false, wechat: false, google: false },
            contact: { phoneMasked: '138****0000' },
          },
          cachedAtMillis: Date.now(),
          revision: 1,
        }
        return snapshot as never
      }
      if (method === 'source.ai-polish.settings') return { enabled: false } as never
      if (method === 'source.read-receipts.summary-list') return { sourceRef: groupSource.sourceRef, items: [] } as never
      return new Promise(() => {}) as never
    })

    const trace = new WorkspaceNavigationTrace()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupSource])
    arkmeUi.selectSource(groupSource)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <WorkspaceCrashDiagnostics trace={trace}>
            <ArkmeSurface productChrome={false} />
          </WorkspaceCrashDiagnostics>
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(host.querySelector('.arkme-conversation-body')).not.toBeNull()
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()

    // 1. Rapid incoming group chat deltas while window is hidden/unfocused.
    const prevVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    try {
      for (let i = 0; i < 20; i++) {
        nextSequence += 1
        const seq = nextSequence
        const incoming: ArkmeTimelineItem = {
          itemUid: `incoming-${seq}`,
          timelineEventId: `ev-incoming-${seq}`,
          timelineOrderTie: String(seq).padStart(12, '0'),
          timelineItemKey: `rel-incoming-${seq}`,
          sequence: seq,
          senderName: '群友',
          isMe: false,
          sendAtMillis: 1_700_000_100_000 + i * 100,
          title: '',
          textContent: `后台群消息 ${seq}`,
          status: 1,
          messageActionRef: `act-incoming-${seq}`,
        }
        allItems.push(incoming)
        await act(async () => {
          arkmeChatDirectory.upsertMany([{
            source: { ...groupSource, latestSequence: seq, latestPreview: incoming.textContent, activeAtMillis: incoming.sendAtMillis },
            sourceKey: groupSource.sourceKey,
          }])
          arkmeChatTimelineDelta.publish([{
            source: { sourceRef: groupSource.sourceRef, sourceKey: groupSource.sourceKey, latestSequence: seq },
            items: [incoming],
          }])
        })
      }
      expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
      expect(host.textContent).toContain(`后台群消息 ${nextSequence}`)
    } finally {
      if (prevVisibility) Object.defineProperty(document, 'visibilityState', prevVisibility)
      else Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    }

    // 2. Continuous high-frequency outgoing sends in foreground.
    const draftKey = arkmeSourceComposerDraftKey(42, groupSource)!
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')
    for (let i = 0; i < 15; i++) {
      await act(async () => {
        arkmeComposerDraftStore.setText(draftKey, `连续高频消息 ${i + 1}`)
      })
      const btn = sendButton()
      expect(btn).not.toBeNull()
      await act(async () => {
        btn!.click()
      })
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })

    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(sentTexts).toHaveLength(15)
    expect(sentTexts).toEqual(Array.from({ length: 15 }, (_, index) => `连续高频消息 ${index + 1}`))
    const conversationBodyText = host.querySelector('.arkme-conversation-body')?.textContent ?? ''
    for (let i = 1; i <= 15; i++) {
      expect(conversationBodyText).toContain(`连续高频消息 ${i}`)
    }
  }, 20000)

  it('projects committed sync changes without SyncLane nested write-back commits, preserves version order, and survives interleaved live deltas and refreshes', async () => {
    const groupSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'group-sync-ref',
      sourceKey: 'chat:group-sync-185',
      displayName: '同步投影回归群',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
      latestSequence: 40,
    }
    const baseItems: ArkmeTimelineItem[] = Array.from({ length: 40 }, (_, index) => ({
      itemUid: `sync-seed-${index + 1}`,
      timelineEventId: `ev-sync-seed-${index + 1}`,
      timelineOrderTie: String(index + 1).padStart(12, '0'),
      timelineItemKey: `rel-sync-seed-${index + 1}`,
      sequence: index + 1,
      recordVersion: index + 1 === 39 ? 3 : 1,
      version: index + 1 === 39 ? 3 : 1,
      senderName: index % 2 === 0 ? '我' : '群友',
      isMe: index % 2 === 0,
      sendAtMillis: 1_700_000_000_000 + index * 1000,
      title: '',
      textContent: index + 1 === 39 ? '最新版本正文 v3' : `同步基线消息 #${index + 1}#`,
      status: 1,
      messageActionRef: `act-sync-seed-${index + 1}`,
      messageActionsV2: true,
    }))
    let allItems = [...baseItems]
    let nextSequence = 40
    let holdNextNetworkTimeline = false
    let releaseNetworkTimeline: (() => void) | undefined

    vi.mocked(callArkme).mockImplementation(async (method, params: any) => {
      if (method === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return {
          source: { ...groupSource, latestSequence: nextSequence },
          items: [...allItems],
          unified: buildUnifiedWindow(allItems),
          hasMore: false,
          cache: { origin: 'local', persistence: 'durable', stale: false },
        } as never
      }
      if (method === 'source.timeline') {
        const snapshotItems = [...allItems]
        const snapshotSeq = nextSequence
        if (holdNextNetworkTimeline) {
          holdNextNetworkTimeline = false
          await new Promise<void>(resolve => { releaseNetworkTimeline = resolve })
        }
        return {
          source: { ...groupSource, latestSequence: snapshotSeq },
          items: snapshotItems,
          unified: buildUnifiedWindow(snapshotItems),
          hasMore: false,
        } as never
      }
      if (method === 'conversation.viewport.read') return [] as never
      if (method === 'source.timeline-cache.read') return undefined as never
      if (method === 'source.members') return { items: [], total: 2, activeCount: 2 } as never
      if (method === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 } as never
      if (method === 'files.send.tasks') return [] as never
      if (method === 'files.capabilities') return { version: 1 } as never
      if (method === 'provider.capabilities') return { features: { markdownQuickNotes: true } } as never
      if (method === 'user.profile' || method === 'user.profile.refresh') {
        const snapshot: ArkmeUserProfileSnapshot = {
          profile: {
            userId: 42,
            displayName: '测试用户',
            nickname: '测试用户',
            avatarRef: '',
            arkmeId: 'test_42',
            accountType: 1,
            createdAt: 1,
            bindings: { apple: false, wechat: false, google: false },
            contact: { phoneMasked: '138****0000' },
          },
          cachedAtMillis: Date.now(),
          revision: 1,
        }
        return snapshot as never
      }
      if (method === 'source.ai-polish.settings') return { enabled: false } as never
      if (method === 'source.read-receipts.summary-list') return { sourceRef: groupSource.sourceRef, items: [] } as never
      if (method === 'chat.thoughts.query') return { accountScope: 'test:42', items: [] } as never
      if (method === 'source.message-extension.summaries') return [] as never
      if (method === 'reactions') return { items: [] } as never
      return new Promise(() => {}) as never
    })

    const trace = new WorkspaceNavigationTrace()
    const surfacePhases: Array<'mount' | 'update' | 'nested-update'> = []
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupSource])
    arkmeUi.selectSource(groupSource)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <WorkspaceCrashDiagnostics trace={trace}>
            <Profiler
              id="arkme-surface-sync-185"
              onRender={(_id, phase) => { surfacePhases.push(phase) }}
            >
              <ArkmeSurface productChrome={false} />
            </Profiler>
          </WorkspaceCrashDiagnostics>
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 120))
    })

    await vi.waitFor(() => {
      expect(host.textContent).toContain('同步基线消息 #40#')
      expect(host.textContent).toContain('最新版本正文 v3')
    })
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()

    // 1a. Committed syncChanges edits (with messageActionsV2 omitted, matching wire bodies)
    // must project directly in render without any SyncLane nested-update write-back commit.
    surfacePhases.length = 0
    const { messageActionsV2: _omitted, ...wireSeed40 } = baseItems[39]!
    const { messageActionsV2: _omitted39, ...wireSeed39 } = baseItems[38]!
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [
          {
            itemKey: 'rel-sync-seed-40',
            revision: 100,
            version: 2,
            item: { ...wireSeed40, recordVersion: 2, version: 2, textContent: '同步提交后的正文 v2' },
          },
          // Zero-version stale body must NOT regress newer recordVersion=3 item.
          {
            itemKey: 'rel-sync-seed-39',
            revision: 101,
            version: 0,
            item: { ...wireSeed39, recordVersion: 1, version: 1, textContent: '不应回退的旧正文 v1' },
          },
        ],
      }])
    })

    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(surfacePhases.filter(phase => phase === 'nested-update')).toHaveLength(0)
    expect(host.textContent).toContain('同步提交后的正文 v2')
    expect(host.textContent).not.toContain('同步基线消息 #40#')
    expect(host.textContent).toContain('最新版本正文 v3')
    expect(host.textContent).not.toContain('不应回退的旧正文 v1')

    // 1b. Tombstone must immediately hide the removed row.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [{
          itemKey: 'rel-sync-seed-38',
          revision: 102,
          version: 0,
        }],
      }])
    })
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(host.textContent).not.toContain('同步基线消息 #38#')

    // 2. High-frequency burst of 60 interleaved committed syncChanges + live tail deltas +
    // localCacheUpdated notifications must never trigger React #185 or resurrect tombstoned rows.
    for (let step = 1; step <= 60; step++) {
      nextSequence += 1
      const seq = nextSequence
      const liveItem: ArkmeTimelineItem = {
        itemUid: `sync-live-${seq}`,
        timelineEventId: `ev-sync-live-${seq}`,
        timelineOrderTie: String(seq).padStart(12, '0'),
        timelineItemKey: `rel-sync-live-${seq}`,
        sequence: seq,
        recordVersion: 1,
        version: 1,
        senderName: step % 2 === 0 ? '我' : '群友',
        isMe: step % 2 === 0,
        sendAtMillis: 1_700_000_200_000 + step * 100,
        title: '',
        textContent: `实时增量消息 ${seq}`,
        status: 1,
        messageActionRef: `act-sync-live-${seq}`,
        messageActionsV2: true,
      }
      allItems = [...allItems, liveItem]
      await act(async () => {
        arkmeChatTimelineDelta.applySyncProjections([{
          sourceKey: groupSource.sourceKey!,
          changes: [{
            itemKey: 'rel-sync-seed-40',
            revision: 100 + step,
            version: 2 + step,
            item: { ...wireSeed40, recordVersion: 2 + step, version: 2 + step, textContent: `同步迭代正文 #${step}` },
          }],
        }])
        arkmeChatTimelineDelta.publish([{
          source: { sourceRef: groupSource.sourceRef, sourceKey: groupSource.sourceKey, latestSequence: seq },
          items: [liveItem],
        }])
        if (step % 10 === 0) arkmeChatTimelineDelta.localCacheUpdated([groupSource.sourceKey!])
      })
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })

    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(host.textContent).toContain('同步迭代正文 #60')
    expect(host.textContent).toContain(`实时增量消息 ${nextSequence}`)
    expect(host.textContent).not.toContain('同步基线消息 #38#')

    // 3. Stale in-flight network source.timeline resolving after committed sync edits/tombstones
    // must project syncChanges at the write boundary (no tombstone resurrection, no stale revert).
    holdNextNetworkTimeline = true
    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([groupSource.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(releaseNetworkTimeline).toBeDefined()
    await act(async () => {
      releaseNetworkTimeline!()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(host.textContent).toContain('同步迭代正文 #60')
    expect(host.textContent).not.toContain('同步基线消息 #38#')
    expect(host.textContent).toContain('最新版本正文 v3')
  }, 45000)

  it('preserves history cursors and in-flight older pagination when localCacheUpdated appends a contiguous tail alongside syncChanges', async () => {
    const groupSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'group-local-tail-ref',
      sourceKey: 'chat:group-local-tail',
      displayName: '本地连续尾翻页回归群',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
      latestSequence: 20,
    }
    const makeMsg = (seq: number, text = `历史消息 #${seq}#`): ArkmeTimelineItem => ({
      itemUid: `lt-${seq}`,
      timelineEventId: `ev-lt-${seq}`,
      timelineOrderTie: String(seq).padStart(12, '0'),
      timelineItemKey: `rel-lt-${seq}`,
      sequence: seq,
      recordVersion: 1,
      version: 1,
      senderName: seq % 2 === 0 ? '我' : '群友',
      isMe: seq % 2 === 0,
      sendAtMillis: 1_700_000_000_000 + seq * 1000,
      title: '',
      textContent: text,
      status: 1,
      messageActionRef: `act-lt-${seq}`,
      messageActionsV2: true,
    })
    const initialItems = Array.from({ length: 10 }, (_, idx) => makeMsg(idx + 11))
    const olderItems = Array.from({ length: 5 }, (_, idx) => makeMsg(idx + 6))
    let localCacheItems = [...initialItems]
    let olderSignal: AbortSignal | undefined
    let resolveOlderPage: (() => void) | undefined
    let olderRequestCursors: unknown[] = []

    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200)
    const intersectCallbacks: Array<(entries: Array<{ target: Element; isIntersecting: boolean }>) => void> = []
    const observedSentinels = new Set<Element>()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        intersectCallbacks.push(callback)
      }
      observe(target: Element) { observedSentinels.add(target) }
      unobserve(target: Element) { observedSentinels.delete(target) }
      disconnect() {}
    })

    vi.mocked(callArkme).mockImplementation(async (method, params: any, signal?: AbortSignal) => {
      if (method === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        if (params?.cursor?.unified?.cacheOnly) throw new Error('cache-miss')
        olderRequestCursors.push(params.cursor)
        olderSignal = signal
        await new Promise<void>(resolve => { resolveOlderPage = resolve })
        return {
          source: { ...groupSource, latestSequence: 21 },
          items: olderItems,
          unified: {
            ...buildUnifiedWindow(olderItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'older-cursor-page-2',
            windowTokens: ['tok-older-1'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'older-cursor-page-2' } },
        } as never
      }
      if (method === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return {
          source: { ...groupSource, latestSequence: localCacheItems.at(-1)?.sequence ?? 20 },
          items: localCacheItems,
          unified: {
            ...buildUnifiedWindow(localCacheItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'local-slice-cursor-must-not-overwrite',
            windowTokens: ['tok-local'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'local-slice-cursor-must-not-overwrite' } },
          cache: { origin: 'local', persistence: 'durable', stale: false },
        } as never
      }
      if (method === 'source.timeline') {
        return {
          source: groupSource,
          items: initialItems,
          unified: {
            ...buildUnifiedWindow(initialItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'server-history-cursor-1',
            windowTokens: ['tok-initial'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'server-history-cursor-1' } },
        } as never
      }
      if (method === 'conversation.viewport.read') return [] as never
      if (method === 'source.timeline-cache.read') return undefined as never
      if (method === 'source.members') return { items: [], total: 2, activeCount: 2 } as never
      if (method === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 } as never
      if (method === 'files.send.tasks') return [] as never
      if (method === 'files.capabilities') return { version: 1 } as never
      if (method === 'provider.capabilities') return { features: { markdownQuickNotes: true } } as never
      if (method === 'user.profile' || method === 'user.profile.refresh') {
        return {
          profile: {
            userId: 42, displayName: '测试用户', nickname: '测试用户', avatarRef: '', arkmeId: 'test_42',
            accountType: 1, createdAt: 1, bindings: { apple: false, wechat: false, google: false },
            contact: { phoneMasked: '138****0000' },
          },
          cachedAtMillis: Date.now(), revision: 1,
        } as never
      }
      if (method === 'source.ai-polish.settings') return { enabled: false } as never
      if (method === 'source.read-receipts.summary-list') return { sourceRef: groupSource.sourceRef, items: [] } as never
      return new Promise(() => {}) as never
    })

    const trace = new WorkspaceNavigationTrace()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupSource])
    arkmeUi.selectSource(groupSource)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <WorkspaceCrashDiagnostics trace={trace}>
            <ArkmeSurface productChrome={false} />
          </WorkspaceCrashDiagnostics>
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(host.textContent).toContain('历史消息 #20#')

    // Start an in-flight older history load using the server cursor.
    await act(async () => {
      for (const callback of intersectCallbacks) {
        callback([...observedSentinels].map(target => ({ target, isIntersecting: true })))
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(olderRequestCursors).toEqual([{ unified: { mode: 'older', cursor: 'server-history-cursor-1' } }])
    expect(resolveOlderPage).toBeDefined()
    expect(olderSignal?.aborted).toBe(false)

    // Deliver syncChanges (editing an existing row + removing another) together with a contiguous
    // seq=21 localCacheUpdated slice. Contiguous tail append must preserve cached.nextCursor and
    // must NOT abort the in-flight older pagination request.
    const msg21 = makeMsg(21, '连续尾新消息 #21#')
    localCacheItems = [...initialItems, msg21]
    const { messageActionsV2: _omit, ...wireMsg20 } = initialItems.at(-1)!
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [
          {
            itemKey: 'rel-lt-20',
            revision: 1,
            version: 2,
            item: { ...wireMsg20, recordVersion: 2, version: 2, textContent: '连续尾同步编辑 #20#' },
          },
          {
            itemKey: 'rel-lt-19',
            revision: 2,
            version: 0,
          },
        ],
      }])
      arkmeChatTimelineDelta.localCacheUpdated([groupSource.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(olderSignal?.aborted).toBe(false)
    expect(host.textContent).toContain('连续尾新消息 #21#')
    expect(host.textContent).toContain('连续尾同步编辑 #20#')
    expect(host.textContent).not.toContain('历史消息 #19#')

    // Resolving the in-flight older page must commit older history rows (windowRevision was NOT bumped)
    // and keep server history cursors intact instead of overwriting with local.nextCursor.
    await act(async () => {
      resolveOlderPage!()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.textContent).toContain('历史消息 #6#')
    expect(host.textContent).toContain('连续尾新消息 #21#')
    expect(host.textContent).toContain('连续尾同步编辑 #20#')
    expect(host.textContent).not.toContain('历史消息 #19#')

    // Also verify a subsequent contiguous localCacheUpdated with removedItemKeys (and empty syncChanges)
    // still preserves the multi-page history cursor ('older-cursor-page-2') rather than local-slice cursor.
    const msg22 = makeMsg(22, '连续尾新消息 #22#')
    localCacheItems = [...localCacheItems, msg22]
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({
        sourceKey: groupSource.sourceKey!,
        timelineItemKey: 'rel-lt-18',
        changeKind: 'deleted',
        changeVersion: 2,
        relationTerminal: true,
        throughSequence: 22,
      })
      arkmeChatTimelineDelta.localCacheUpdated([groupSource.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.textContent).toContain('连续尾新消息 #22#')
    expect(host.textContent).not.toContain('历史消息 #18#')

    // Triggering older pagination again must request 'older-cursor-page-2', never 'local-slice-cursor-must-not-overwrite'.
    resolveOlderPage = undefined
    await act(async () => {
      for (const callback of intersectCallbacks) {
        callback([...observedSentinels].map(target => ({ target, isIntersecting: false })))
        callback([...observedSentinels].map(target => ({ target, isIntersecting: true })))
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(olderRequestCursors).toEqual([
      { unified: { mode: 'older', cursor: 'server-history-cursor-1' } },
      { unified: { mode: 'older', cursor: 'older-cursor-page-2' } },
    ])
    resolveOlderPage?.()
  }, 20000)

  it('keeps sync-only deletions and edits committed after syncChanges overflow and source eviction (R1-001)', async () => {
    const groupSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'group-evict-ref',
      sourceKey: 'chat:group-evict-185',
      displayName: '同步淘汰回归群',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
      latestSequence: 5,
    }
    const makeMsg = (seq: number, text = `淘汰测试消息 #${seq}#`): ArkmeTimelineItem => ({
      itemUid: `ev-${seq}`,
      timelineEventId: `ev-id-${seq}`,
      timelineOrderTie: String(seq).padStart(12, '0'),
      timelineItemKey: `rel-ev-${seq}`,
      sequence: seq,
      recordVersion: 1,
      version: 1,
      senderName: seq % 2 === 0 ? '我' : '群友',
      isMe: seq % 2 === 0,
      sendAtMillis: 1_700_000_000_000 + seq * 1000,
      title: '',
      textContent: text,
      status: 1,
      messageActionRef: `act-ev-${seq}`,
      messageActionsV2: true,
    })
    let authoritativeItems = [makeMsg(1), makeMsg(2), makeMsg(3), makeMsg(4), makeMsg(5)]

    vi.mocked(callArkme).mockImplementation(async (method, params: any) => {
      if (method === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return {
          source: groupSource,
          items: authoritativeItems,
          unified: buildUnifiedWindow(authoritativeItems),
          hasMore: false,
          cache: { origin: 'local', persistence: 'durable', stale: false },
        } as never
      }
      if (method === 'source.timeline') {
        return {
          source: groupSource,
          items: authoritativeItems,
          unified: buildUnifiedWindow(authoritativeItems),
          hasMore: false,
        } as never
      }
      if (method === 'conversation.viewport.read') return [] as never
      if (method === 'source.timeline-cache.read') return undefined as never
      if (method === 'source.members') return { items: [], total: 2, activeCount: 2 } as never
      if (method === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 } as never
      if (method === 'files.send.tasks') return [] as never
      if (method === 'files.capabilities') return { version: 1 } as never
      if (method === 'provider.capabilities') return { features: { markdownQuickNotes: true } } as never
      if (method === 'user.profile' || method === 'user.profile.refresh') {
        const snapshot: ArkmeUserProfileSnapshot = {
          profile: {
            userId: 42,
            displayName: '测试用户',
            nickname: '测试用户',
            avatarRef: '',
            arkmeId: 'test_42',
            accountType: 1,
            createdAt: 1,
            bindings: { apple: false, wechat: false, google: false },
            contact: { phoneMasked: '138****0000' },
          },
          cachedAtMillis: Date.now(),
          revision: 1,
        }
        return snapshot as never
      }
      if (method === 'source.ai-polish.settings') return { enabled: false } as never
      if (method === 'source.read-receipts.summary-list') return { sourceRef: groupSource.sourceRef, items: [] } as never
      if (method === 'chat.thoughts.query') return { accountScope: 'test:42', items: [] } as never
      if (method === 'source.message-extension.summaries') return [] as never
      if (method === 'reactions') return { items: [] } as never
      return new Promise(() => {}) as never
    })

    const surfacePhases: Array<'mount' | 'update' | 'nested-update'> = []
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupSource])
    arkmeUi.selectSource(groupSource)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <Profiler id="r1-001" onRender={(_id, phase) => { surfacePhases.push(phase) }}>
            <ArkmeSurface productChrome={false} />
          </Profiler>
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await vi.waitFor(() => {
      expect(host.textContent).toContain('淘汰测试消息 #2#')
      expect(host.textContent).toContain('淘汰测试消息 #3#')
    })

    // Sync-only edit (#3) commits via passive effect with zero SyncLane nested updates.
    surfacePhases.length = 0
    const editedMsg3 = { ...makeMsg(3, '同步编辑后的正文 #3#'), recordVersion: 2, version: 2 }
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [
          { itemKey: 'rel-ev-3', revision: 11, version: 2, item: editedMsg3 },
        ],
      }])
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(surfacePhases.filter(phase => phase === 'nested-update')).toHaveLength(0)

    // Sync-only deletion (#2) hides immediately without entering workspace crash boundary.
    surfacePhases.length = 0
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [
          { itemKey: 'rel-ev-2', revision: 12, version: 0 },
        ],
      }])
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(surfacePhases.filter(phase => phase === 'nested-update').length).toBeLessThanOrEqual(1)
    expect(host.textContent).not.toContain('淘汰测试消息 #2#')
    expect(host.textContent).toContain('同步编辑后的正文 #3#')

    // Push >2048 tombstones in the same conversation + 260 other conversations (> MAX_SCOPED_REALTIME_SOURCES=256)
    // to force eviction of tombstones and body projections while authoritative refresh returns the projected window.
    authoritativeItems = [makeMsg(1), editedMsg3, makeMsg(4), makeMsg(5)]
    await act(async () => {
      const overflowChanges = Array.from({ length: 2100 }, (_, i) => ({
        itemKey: `rel-ev-overflow-${i}`,
        revision: 100 + i,
        version: 0,
      }))
      arkmeChatTimelineDelta.applySyncProjections([
        { sourceKey: groupSource.sourceKey!, changes: overflowChanges },
        ...Array.from({ length: 260 }, (_, idx) => ({
          sourceKey: `chat:other-evict-${idx}`,
          changes: [{ itemKey: `other-${idx}`, revision: 1, version: 0 }],
        })),
      ])
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.querySelector('[data-arkme-workspace-error]')).toBeNull()
    expect(host.textContent).not.toContain('淘汰测试消息 #2#')
    expect(host.textContent).not.toContain('淘汰测试消息 #3#')
    expect(host.textContent).toContain('同步编辑后的正文 #3#')
    expect(arkmeChatTimelineDelta.getSnapshotForSource(groupSource.sourceKey!).revision).toBeGreaterThan(0)
  }, 20000)

  it('bridges local contiguous tail across a syncChanges-only tombstone without aborting older pagination (R1-002)', async () => {
    const groupSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'group-gap-ref',
      sourceKey: 'chat:group-gap-185',
      displayName: '同步墓碑连续尾回归群',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
      latestSequence: 20,
    }
    const makeMsg = (seq: number, text = `历史消息 #${seq}#`): ArkmeTimelineItem => ({
      itemUid: `gp-${seq}`,
      timelineEventId: `ev-gp-${seq}`,
      timelineOrderTie: String(seq).padStart(12, '0'),
      timelineItemKey: `rel-gp-${seq}`,
      sequence: seq,
      recordVersion: 1,
      version: 1,
      senderName: seq % 2 === 0 ? '我' : '群友',
      isMe: seq % 2 === 0,
      sendAtMillis: 1_700_000_000_000 + seq * 1000,
      title: '',
      textContent: text,
      status: 1,
      messageActionRef: `act-gp-${seq}`,
      messageActionsV2: true,
    })
    const initialItems = Array.from({ length: 10 }, (_, idx) => makeMsg(idx + 11))
    const olderItems = Array.from({ length: 5 }, (_, idx) => makeMsg(idx + 6))
    let localCacheItems = [...initialItems]
    let olderSignal: AbortSignal | undefined
    let resolveOlderPage: (() => void) | undefined
    const olderCursors: unknown[] = []

    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200)
    const intersectCallbacks: Array<(entries: Array<{ target: Element; isIntersecting: boolean }>) => void> = []
    const observedSentinels = new Set<Element>()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        intersectCallbacks.push(callback)
      }
      observe(target: Element) { observedSentinels.add(target) }
      unobserve(target: Element) { observedSentinels.delete(target) }
      disconnect() {}
    })

    vi.mocked(callArkme).mockImplementation(async (method, params: any, signal?: AbortSignal) => {
      if (method === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        if (params?.cursor?.unified?.cacheOnly) throw new Error('cache-miss')
        olderCursors.push(params.cursor)
        olderSignal = signal
        await new Promise<void>(resolve => { resolveOlderPage = resolve })
        return {
          source: { ...groupSource, latestSequence: 22 },
          items: olderItems,
          unified: {
            ...buildUnifiedWindow(olderItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'gap-older-page-2',
            windowTokens: ['tok-gap-older'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'gap-older-page-2' } },
        } as never
      }
      if (method === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return {
          source: { ...groupSource, latestSequence: localCacheItems.at(-1)?.sequence ?? 20 },
          items: localCacheItems,
          unified: {
            ...buildUnifiedWindow(localCacheItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'gap-local-slice-must-not-replace',
            windowTokens: ['tok-gap-local'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'gap-local-slice-must-not-replace' } },
          cache: { origin: 'local', persistence: 'durable', stale: false },
        } as never
      }
      if (method === 'source.timeline') {
        return {
          source: groupSource,
          items: initialItems,
          unified: {
            ...buildUnifiedWindow(initialItems),
            olderHasMore: true,
            hasMore: true,
            olderCursor: 'gap-server-cursor-1',
            windowTokens: ['tok-gap-initial'],
          },
          hasMore: true,
          nextCursor: { unified: { mode: 'older', cursor: 'gap-server-cursor-1' } },
        } as never
      }
      if (method === 'conversation.viewport.read') return [] as never
      if (method === 'source.timeline-cache.read') return undefined as never
      if (method === 'source.members') return { items: [], total: 2, activeCount: 2 } as never
      if (method === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 } as never
      if (method === 'files.send.tasks') return [] as never
      if (method === 'files.capabilities') return { version: 1 } as never
      if (method === 'provider.capabilities') return { features: { markdownQuickNotes: true } } as never
      if (method === 'user.profile' || method === 'user.profile.refresh') {
        const snapshot: ArkmeUserProfileSnapshot = {
          profile: {
            userId: 42,
            displayName: '测试用户',
            nickname: '测试用户',
            avatarRef: '',
            arkmeId: 'test_42',
            accountType: 1,
            createdAt: 1,
            bindings: { apple: false, wechat: false, google: false },
            contact: { phoneMasked: '138****0000' },
          },
          cachedAtMillis: Date.now(),
          revision: 1,
        }
        return snapshot as never
      }
      if (method === 'source.ai-polish.settings') return { enabled: false } as never
      if (method === 'source.read-receipts.summary-list') return { sourceRef: groupSource.sourceRef, items: [] } as never
      if (method === 'chat.thoughts.query') return { accountScope: 'test:42', items: [] } as never
      if (method === 'source.message-extension.summaries') return [] as never
      if (method === 'reactions') return { items: [] } as never
      return new Promise(() => {}) as never
    })

    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupSource])
    arkmeUi.selectSource(groupSource)

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh">
          <ArkmeSurface productChrome={false} />
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await vi.waitFor(() => { expect(host.textContent).toContain('历史消息 #20#') })

    // Start in-flight older pagination.
    await act(async () => {
      for (const callback of intersectCallbacks) {
        callback([...observedSentinels].map(target => ({ target, isIntersecting: true })))
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(resolveOlderPage).toBeDefined()
    expect(olderSignal?.aborted).toBe(false)

    // Local SQLite page contains 21 (tombstoned via syncChanges only, NOT removedItemKeys) + 22.
    localCacheItems = [...localCacheItems, makeMsg(21, '已被墓碑删除 #21#'), makeMsg(22, '跨越墓碑的新消息 #22#')]
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: groupSource.sourceKey!,
        changes: [{ itemKey: 'rel-gp-21', revision: 50, version: 0 }],
      }])
      arkmeChatTimelineDelta.localCacheUpdated([groupSource.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 50))
    })

    expect(olderSignal?.aborted).toBe(false)
    expect(host.textContent).toContain('跨越墓碑的新消息 #22#')
    expect(host.textContent).not.toContain('已被墓碑删除 #21#')

    await act(async () => {
      resolveOlderPage!()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.textContent).toContain('历史消息 #6#')
    expect(olderCursors).toEqual([{ unified: { mode: 'older', cursor: 'gap-server-cursor-1' } }])
  }, 20000)

  it('distinguishes dynamic chunk load errors from runtime React #185 crashes in StandaloneChunkErrorBoundary', async () => {
    expect(isDynamicChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://app/x.js'))).toBe(true)
    expect(isDynamicChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isDynamicChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true)
    expect(isDynamicChunkLoadError(Object.assign(new Error('Loading chunk 42 failed.'), { name: 'ChunkLoadError' }))).toBe(true)
    expect(isDynamicChunkLoadError(new Error('Unable to preload CSS for assets/main.css'))).toBe(true)
    expect(isDynamicChunkLoadError(new Error('Minified React error #185'))).toBe(false)
    expect(isDynamicChunkLoadError(new Error('Maximum update depth exceeded.'))).toBe(false)
    expect(isDynamicChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false)
    const cyclic: { message: string; cause?: unknown } = { message: 'runtime failure' }
    cyclic.cause = cyclic
    expect(isDynamicChunkLoadError(cyclic)).toBe(false)

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onReload = vi.fn()
    const trace = new WorkspaceNavigationTrace()
    trace.record({ mode: 'source', selectedSource: { sourceRef: 'g1', kind: 'group_chat' } })

    function RunawayLayoutLoop() {
      const [n, setN] = useState(0)
      useLayoutEffect(() => { setN(value => value + 1) })
      return <span>{n}</span>
    }

    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh" onReload={onReload}>
          <WorkspaceCrashDiagnostics trace={trace}>
            <RunawayLayoutLoop />
          </WorkspaceCrashDiagnostics>
        </StandaloneChunkErrorBoundary>,
      )
    })

    const runtimeAlert = host.querySelector('[data-arkme-workspace-error="runtime"]')
    expect(runtimeAlert).not.toBeNull()
    expect(host.querySelector('[data-arkme-chunk-error="true"]')).toBeNull()
    expect(runtimeAlert?.textContent).toContain('工作台页面渲染异常')
    expect(runtimeAlert?.textContent).toContain('页面遇到临时渲染异常，请刷新页面恢复。')
    expect(runtimeAlert?.textContent).not.toContain('工作台模块加载失败')
    expect(runtimeAlert?.textContent).not.toContain('网络短暂波动')

    const records = consoleErrorSpy.mock.calls
      .filter(call => call[0] === '[ArkmeWorkspaceCrash]')
      .map(call => JSON.parse(String(call[1])))
    expect(records.find(entry => entry.event === 'crash')).toMatchObject({ maximumUpdateDepth: true })

    runtimeAlert!.querySelector<HTMLButtonElement>('button')!.click()
    expect(onReload).toHaveBeenCalledTimes(1)

    // Verify English runtime copy too.
    const enHost = document.createElement('div')
    document.body.append(enHost)
    const enRoot = createRoot(enHost)
    try {
      await act(async () => {
        enRoot.render(
          <StandaloneChunkErrorBoundary locale="en" onReload={onReload}>
            <RunawayLayoutLoop />
          </StandaloneChunkErrorBoundary>,
        )
      })
      const enAlert = enHost.querySelector('[data-arkme-workspace-error="runtime"]')
      expect(enAlert?.textContent).toContain('Arkme workspace encountered a rendering error')
      expect(enAlert?.textContent).not.toContain('Failed to load Arkme workspace')
    } finally {
      await act(async () => { enRoot.unmount() })
      enHost.remove()
    }
  })

  it('reports shell crashes, clears only active account selection & pending replay intents on home recovery, and leaves auxiliary windows/chunk errors untouched', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const completeSpy = vi.spyOn(arkmeDesktopNotifications, 'completeActivationV2').mockResolvedValue(undefined)
    const onReload = vi.fn()
    const onRecoverHome = vi.fn()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 77 })
    const poisonedSource: ArkmeSourceItem = {
      sourceRef: 'poisoned-chat',
      kind: 'group_chat',
      displayName: '崩溃群聊',
      activeAtMillis: 1,
      unreadCount: 0,
    }
    const otherSource: ArkmeSourceItem = {
      sourceRef: 'other-chat',
      kind: 'group_chat',
      displayName: '其他账号群聊',
      activeAtMillis: 2,
      unreadCount: 0,
    }
    writeNavigationCache({
      version: 1, userId: 88, directory: 'root', selectedSourceRef: 'other-chat',
      sources: { root: [otherSource] }, updatedAtMillis: 1,
    })
    writeNavigationCache({
      version: 1, userId: 77, directory: 'root', selectedSourceRef: 'poisoned-chat',
      sources: { root: [poisonedSource] }, updatedAtMillis: 2,
    })
    localStorage.setItem('dsh-arkme:team-workspace:v1:user:77', '{"keep":true}')
    arkmeUi.selectSource(poisonedSource)
    arkmeUi.openQuickLauncher('搜索残留')
    expect(arkmeUi.getSnapshot().searchTarget?.query).toBe('搜索残留')
    arkmeNotificationActivation.publish('act-crash-1', poisonedSource)

    function DirectShellBoom() {
      throw new Error('direct shell render crash')
    }
    function ChunkBoom() {
      throw new TypeError('Failed to fetch dynamically imported module: https://app/chunk.js')
    }

    // Auxiliary window (no enableHomeRecovery) must not expose "恢复到首页" or wipe caches.
    const auxHost = document.createElement('div')
    document.body.append(auxHost)
    const auxRoot = createRoot(auxHost)
    try {
      await act(async () => {
        auxRoot.render(
          <StandaloneChunkErrorBoundary locale="zh" onReload={onReload}>
            <DirectShellBoom />
          </StandaloneChunkErrorBoundary>,
        )
      })
      const auxAlert = auxHost.querySelector('[data-arkme-workspace-error="runtime"]')!
      expect(auxAlert.querySelector('[data-arkme-workspace-recover-home="true"]')).toBeNull()
      expect(auxAlert.getAttribute('data-arkme-crash-loop')).toBeNull()
      expect(readNavigationCache(77)?.selectedSourceRef).toBe('poisoned-chat')
      expect(sessionStorage.getItem('arkme:workspace-crash-recovery:v1')).toBeNull()
    } finally {
      await act(async () => { auxRoot.unmount() })
      auxHost.remove()
    }

    // Chunk load error even on main shell must not count as runtime crash loop or clear caches.
    const chunkHost = document.createElement('div')
    document.body.append(chunkHost)
    const chunkRoot = createRoot(chunkHost)
    try {
      await act(async () => {
        chunkRoot.render(
          <StandaloneChunkErrorBoundary locale="zh" enableHomeRecovery onReload={onReload}>
            <ChunkBoom />
          </StandaloneChunkErrorBoundary>,
        )
      })
      const chunkAlert = chunkHost.querySelector('[data-arkme-workspace-error="chunk"]')!
      expect(chunkAlert.querySelector('[data-arkme-workspace-recover-home="true"]')).toBeNull()
      expect(readNavigationCache(77)?.selectedSourceRef).toBe('poisoned-chat')
      expect(sessionStorage.getItem('arkme:workspace-crash-recovery:v1')).toBeNull()
    } finally {
      await act(async () => { chunkRoot.unmount() })
      chunkHost.remove()
    }

    // 1st main runtime crash reports sanitized stack and exposes "恢复到首页".
    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary locale="zh" enableHomeRecovery onReload={onReload} onRecoverHome={onRecoverHome}>
          <DirectShellBoom />
        </StandaloneChunkErrorBoundary>,
      )
    })
    const firstAlert = host.querySelector('[data-arkme-workspace-error="runtime"]')!
    expect(firstAlert.getAttribute('data-arkme-crash-loop')).toBeNull()
    const crashReports = consoleErrorSpy.mock.calls
      .filter(call => call[0] === '[ArkmeWorkspaceCrash]')
      .map(call => JSON.parse(String(call[1])))
    expect(crashReports.find(entry => entry.event === 'crash')).toMatchObject({ surface: 'shell' })

    // Manual "恢复到首页" terminates pending notification activation, consumes search target,
    // strips only account 77's selectedSourceRef, preserves account 88 & team cache, and routes home.
    const recoverBtn = firstAlert.querySelector<HTMLButtonElement>('[data-arkme-workspace-recover-home="true"]')!
    act(() => { recoverBtn.click() })
    expect(onRecoverHome).toHaveBeenCalledTimes(1)
    expect(completeSpy).toHaveBeenCalledWith('act-crash-1', 'failed')
    expect(arkmeNotificationActivation.getSnapshot().source).toBeUndefined()
    expect(arkmeUi.getSnapshot().searchTarget).toBeUndefined()
    expect(readLastNavigationCache()).toBeUndefined()
    expect(readNavigationCache(77)?.selectedSourceRef).toBeUndefined()
    expect(readNavigationCache(77)?.sources.root).toEqual([poisonedSource])
    expect(readNavigationCache(88)?.selectedSourceRef).toBe('other-chat')
    expect(localStorage.getItem('dsh-arkme:team-workspace:v1:user:77')).toBe('{"keep":true}')
    expect(arkmeUi.getSnapshot().mode).toBe('arko-home')

    // Re-seed poisoned selection; 2nd main runtime crash within 30s triggers automatic crash-loop cleanup.
    writeNavigationCache({
      version: 1, userId: 77, directory: 'root', selectedSourceRef: 'poisoned-chat',
      sources: { root: [poisonedSource] }, updatedAtMillis: 3,
    })
    arkmeNotificationActivation.publish('act-crash-2', poisonedSource)
    const secondHost = document.createElement('div')
    document.body.append(secondHost)
    const secondRoot = createRoot(secondHost)
    try {
      await act(async () => {
        secondRoot.render(
          <StandaloneChunkErrorBoundary locale="zh" enableHomeRecovery onReload={onReload}>
            <DirectShellBoom />
          </StandaloneChunkErrorBoundary>,
        )
      })
      const loopAlert = secondHost.querySelector('[data-arkme-workspace-error="runtime"]')!
      expect(loopAlert.getAttribute('data-arkme-crash-loop')).toBe('true')
      expect(loopAlert.textContent).toContain('检测到连续渲染异常')
      expect(completeSpy).toHaveBeenCalledWith('act-crash-2', 'failed')
      expect(readLastNavigationCache()).toBeUndefined()
      expect(readNavigationCache(77)?.selectedSourceRef).toBeUndefined()
      expect(readNavigationCache(88)?.selectedSourceRef).toBe('other-chat')
      expect(localStorage.getItem('dsh-arkme:team-workspace:v1:user:77')).toBe('{"keep":true}')
    } finally {
      await act(async () => { secondRoot.unmount() })
      secondHost.remove()
    }
  })
})
