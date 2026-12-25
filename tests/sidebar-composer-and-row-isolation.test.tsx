// @vitest-environment jsdom
import { Profiler, createRef, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
const apiMock = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/api.js')>()
  return {
    ...actual,
    callArkme: (...args: Parameters<typeof actual.callArkme>) => apiMock.callArkme(...args),
  }
})
import type { ArkmeAuthSnapshot, ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'
import { ArkmeConversationComposer, type ArkmeComposerAsyncScope, type ArkmeConversationComposerHandle } from '../src/client/ArkmeConversationComposer.js'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import {
  ConversationMessageRow,
  type ArkmeConversationDisplayRow,
  type ConversationRowActions,
} from '../src/client/ConversationMessageRow.js'
import { ConversationRowOverlayStore, type ConversationRowOverlaySnapshot } from '../src/client/conversation-row-overlay-store.js'
import { arkmeComposerDraftStore } from '../src/client/composer-draft-store.js'
import { conversationDraftPresence } from '../src/client/conversation-draft-presence.js'
import { connectArkmeLocale } from '../src/client/locale.js'
import { setArkmeDisplayTimeZone } from '../src/client/display-time-zone.js'
import { ArkmeRecordInputCaptureOwner } from '../src/client/record-input-capture.js'
import type { ArkmeRecordReeditComposerState } from '../src/client/record-reedit-editors.js'
import { arkmeAuthenticatedAccountChanged } from '../src/client/use-arkme-auth-flow.js'
import { useConversationRecognition } from '../src/client/use-conversation-recognition.js'
import { clearClientAccountState } from '../src/client/client-account-reset.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import type { ArkmeRichComposerHandle } from '../src/client/ArkmeRichComposerInput.js'

const TEST_SOURCE: ArkmeSourceItem = {
  sourceRef: 'src-chat-1',
  sourceKey: 'private_chat:101',
  kind: 'private_chat',
  displayName: 'Alice',
  activeAtMillis: 1_700_000_000_000,
  unreadCount: 0,
}

function makeMessageItem(id: string, text: string, sendAtMillis: number): ArkmeTimelineItem {
  return {
    itemUid: id,
    senderName: 'Alice',
    isMe: false,
    sendAtMillis,
    title: '',
    textContent: text,
    textFormat: 'plain',
    status: 1,
    displayKind: 0,
  }
}

function baseOverlaySnapshot(): ConversationRowOverlaySnapshot {
  return {
    highlightedTargetUid: '',
    recordReeditHighlightUid: '',
    highlightBackdropKey: 0,
    transientReactionHighlight: false,
    reactionMenuRequest: undefined,
    worldDetailTimelineRecordRef: undefined,
    retryingFileTasks: new Set(),
    uncertainSendSnapshotUids: new Set(),
    reconcilingUncertainUids: new Set(),
  }
}

function stubRowActions(): ConversationRowActions {
  const noop = () => undefined
  const noopAsync = async () => undefined
  return {
    activateSelfSource: noop,
    openChatMessage: noop,
    openMemberEventProfile: noop,
    openMemberHover: noop,
    openMemberMenu: noop,
    openMemberProfile: noop,
    openBotHover: noop,
    openBotMenu: noop,
    openBotProfile: noop,
    openMentionMemberProfile: noop,
    openMessageCopyLinkDetail: noop,
    openMessageMenu: noop,
    openFileRecoveryMenu: noop,
    openMomentDetail: noop,
    openNoteDetail: noop,
    openWorldDetail: noop,
    openRecordReedit: noopAsync,
    reconcileUncertainSend: noopAsync,
    recoverUncertainSend: noop,
    retryAiPolish: noopAsync,
    retryMessageMedia: noop,
    toggleSelectedMessage: noop,
    updateComposerText: noop,
    openTimelineExtensionParent: noop,
    refreshReedits: noopAsync,
    openForwardTargetPicker: noop,
    refreshTimelineAfterOfflineContext: noop,
    retryTimelineNotice: noop,
    openRecallDetail: noop,
    setReactionMenuRequest: noop,
    onLongArticleUpdated: noop,
    setError: noop,
  }
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  if (renderer !== undefined) {
    act(() => { renderer?.unmount() })
    renderer = undefined
  }
  arkmeComposerDraftStore.clear('prod:1:private_chat:101')
  clearClientAccountState('prod:999')
  vi.restoreAllMocks()
})

describe('W3-S1a composer & virtual row isolation', () => {
  it('isolates keystroke draft updates inside ArkmeConversationComposer without re-rendering outer surface or timeline', async () => {
    const draftKey = 'prod:1:private_chat:101'
    arkmeComposerDraftStore.clear(draftKey)
    let parentRenders = 0
    let timelineRenders = 0

    function FakeTimeline() {
      timelineRenders += 1
      return <div data-testid="timeline-shell">timeline</div>
    }

    const captureOwner = new ArkmeRecordInputCaptureOwner({
      accountId: 'prod:1',
      recorder: {
        async start() {},
        async stop() { return undefined },
        async cancel() {},
        async dispose() {},
        subscribeAmplitude() { return () => undefined },
      },
      backgroundSoundEnabled: () => false,
    })

    function Harness() {
      parentRenders += 1
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef(undefined)
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: 'private_chat:101',
        draftKey,
        generation: 1,
      }), [])

      return (
        <div>
          <FakeTimeline />
          <ArkmeConversationComposer
            ref={composerHandleRef}
            active
            activeConversation
            activeSelectMode={undefined}
            archiveReadOnly={false}
            authenticatedAccountKey="prod:1"
            authenticatedUserId={1}
            source={TEST_SOURCE}
            selectedSource={TEST_SOURCE}
            sourceIsChat
            conversationKey="private_chat:101"
            conversationOverlayKey="active:private_chat:101:notification-0"
            composerDraftKey={draftKey}
            recordInputCaptureDraftKey={draftKey}
            recordInputCaptureOwner={captureOwner}
            backgroundSoundSupported={false}
            backgroundSoundEligibilityReason="unsupported"
            markdownQuickNotesEnabled={false}
            directAdmission={directAdmission}
            activeRecordReeditComposer={undefined}
            recordReeditComposerRef={recordReeditRef}
            setRecordReeditComposer={() => {}}
            preparingKeys={emptySet}
            preparationJobsRef={preparationJobsRef}
            busy={false}
            selectedSelfRole={undefined}
            onSelectSelfRole={() => {}}
            selectedTeamIdentity={undefined}
            onSelectTeamIdentity={() => {}}
            onTeamGroupContextChange={() => {}}
            speakAsPersonalInDelegatedGroup={false}
            selectedTeamComposition={undefined}
            selfProfile={undefined}
            conversationMembers={emptyMembers}
            conversationMemberByRef={emptyMemberMap}
            conversationMemberComplete
            conversationMemberError={undefined}
            conversationMemberRefreshing={false}
            conversationMemberReady
            conversationArrangementRevision={0}
            conversationMiniAppEligible={false}
            activeSidebarMiniAppExtensionId={undefined}
            onOpenConversationSheetApp={() => {}}
            quoteNavigation={quoteNav}
            onJumpToQuoteBack={() => {}}
            subscribedStickerPacks={emptyPacks}
            stickerPackItemsById={emptyPackItems}
            itemsRef={itemsRef}
            bodyRef={bodyRef}
            composerRef={composerRef}
            textareaRef={textareaRef}
            fileInputRef={fileInputRef}
            composerAsyncScope={scope}
            captureComposerAsyncScope={() => scope}
            sameComposerAsyncScope={() => true}
            onSelectFiles={async () => {}}
            onSend={async () => {}}
            onCloseRecordReedit={() => {}}
            onRecoverRecordReedit={async () => {}}
            onReturnToLatestTimeline={async () => {}}
            onCloseMemberMenu={() => {}}
            onCloseBotMenu={() => {}}
            onCloseDrawerForThoughtSuggestion={() => {}}
            onError={() => {}}
            onBlockingOverlayChange={() => {}}
          />
        </div>
      )
    }

    await act(async () => {
      renderer = create(<Harness />)
    })
    const parentAfterMount = parentRenders
    const timelineAfterMount = timelineRenders

    act(() => {
      arkmeComposerDraftStore.setText(draftKey, 'h')
      arkmeComposerDraftStore.setText(draftKey, 'he')
      arkmeComposerDraftStore.setText(draftKey, 'hel')
      arkmeComposerDraftStore.setText(draftKey, 'hello')
    })

    // Keystrokes only re-render the isolated composer, never the parent surface or timeline.
    expect(parentRenders).toBe(parentAfterMount)
    expect(timelineRenders).toBe(timelineAfterMount)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('hello')
  })

  it('re-renders only the targeted ConversationMessageRow when ConversationRowOverlayStore highlights a message', async () => {
    const overlayStore = new ConversationRowOverlayStore()
    const item1 = makeMessageItem('m1', 'first', 1_700_000_001_000)
    const item2 = makeMessageItem('m2', 'second', 1_700_000_002_000)
    const item3 = makeMessageItem('m3', 'third', 1_700_000_003_000)
    const rows: ArkmeConversationDisplayRow[] = [
      { kind: 'message', id: 'message:m1', occurredAtMillis: item1.sendAtMillis, item: item1 },
      { kind: 'message', id: 'message:m2', occurredAtMillis: item2.sendAtMillis, item: item2 },
      { kind: 'message', id: 'message:m3', occurredAtMillis: item3.sendAtMillis, item: item3 },
    ]
    const renderCounts = { m1: 0, m2: 0, m3: 0 }
    const actionsRef = { current: stubRowActions() }
    const displayItemsRef = { current: [item1, item2, item3] }
    const textareaRef = createRef<ArkmeRichComposerHandle>()
    const welcomeSuggestionRef = { current: undefined }
    const emptySources: ArkmeSourceItem[] = []
    const emptyMembers = new Map()
    const emptyTasks = new Map()
    const emptyPlaceholders = new Map()
    const emptyReedits = new Set<ArkmeTimelineItem>()
    const emptyOffline = new Map()
    const emptyParents = new Map()
    const emptyBots = new Map()
    const resolveActor = () => undefined
    const mentionClickable = () => false

    const sharedProps = {
      source: TEST_SOURCE,
      sourceIsChat: true,
      selfSources: emptySources,
      selfProfile: undefined,
      conversationBootstrap: undefined,
      selfConversationMember: undefined,
      conversationMemberByRef: emptyMembers,
      resolveReactionActor: resolveActor,
      activeSelectMode: undefined,
      archiveReadOnly: false,
      authenticatedAccountKey: 'prod:1',
      composerDraftKey: 'prod:1:private_chat:101',
      composerFilesDisabled: false,
      directAdmissionBlocked: false,
      timelineReediting: false,
      conversationKey: 'private_chat:101',
      conversationOverlayKey: 'active:private_chat:101:notification-0',
      timelineFileTasksByItem: emptyTasks,
      sendPlaceholders: emptyPlaceholders,
      mentionOpensMemberProfile: mentionClickable,
      messageActionBusy: undefined,
      reeditItems: emptyReedits,
      timelineReeditJobs: [],
      shareWebsite: 'https://jiwo.cc',
      showMessageAvatars: false,
      extensionSendTasks: [],
      timelineBotPresentations: emptyBots,
      offlineMessageLinks: emptyOffline,
      personalExtensionParents: emptyParents,
      displayItemsRef,
      textareaRef,
      welcomeSuggestionRef,
      timelineActions: actionsRef,
      overlayStore,
    }

    await act(async () => {
      renderer = create(
        <ul>
          {rows.map((row, index) => (
            <Profiler
              key={row.id}
              id={row.id}
              onRender={id => {
                if (id === 'message:m1') renderCounts.m1 += 1
                if (id === 'message:m2') renderCounts.m2 += 1
                if (id === 'message:m3') renderCounts.m3 += 1
              }}
            >
              <ConversationMessageRow
                row={row}
                previous={index === 0 ? undefined : rows[index - 1]}
                next={rows[index + 1]}
                {...sharedProps}
              />
            </Profiler>
          ))}
        </ul>,
      )
    })

    const baseline = { ...renderCounts }

    // Highlight only row m2: m1 and m3 must NOT re-render.
    act(() => {
      overlayStore.update({
        ...baseOverlaySnapshot(),
        highlightedTargetUid: 'message:m2',
        highlightBackdropKey: 1,
      })
    })
    expect(renderCounts.m1).toBe(baseline.m1)
    expect(renderCounts.m2).toBe(baseline.m2 + 1)
    expect(renderCounts.m3).toBe(baseline.m3)

    // Updating with identical snapshot triggers 0 renders across all rows.
    act(() => {
      overlayStore.update({
        ...baseOverlaySnapshot(),
        highlightedTargetUid: 'message:m2',
        highlightBackdropKey: 1,
      })
    })
    expect(renderCounts.m1).toBe(baseline.m1)
    expect(renderCounts.m2).toBe(baseline.m2 + 1)
    expect(renderCounts.m3).toBe(baseline.m3)

    // Clear highlight on m2: only m2 updates again.
    act(() => {
      overlayStore.update(baseOverlaySnapshot())
    })
    expect(renderCounts.m1).toBe(baseline.m1)
    expect(renderCounts.m2).toBe(baseline.m2 + 2)
    expect(renderCounts.m3).toBe(baseline.m3)
  })

  it('does not recompute geometry in ArkmeEmojiPicker when closed across unrelated parent re-renders', async () => {
    const getCaretGeometry = vi.fn(() => ({ left: 10, top: 10, bottom: 30, height: 20 }))
    const getEditorGeometry = vi.fn(() => ({ left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100 }))
    let triggerRerender: (() => void) | undefined

    function Host() {
      const [tick, setTick] = useState(0)
      triggerRerender = () => setTick(value => value + 1)
      return (
        <div data-tick={tick}>
          <ArkmeEmojiPicker
            accountKey="prod:1"
            scopeKey="prod:1:private_chat:101"
            getCaretGeometry={() => getCaretGeometry()}
            getEditorGeometry={() => getEditorGeometry()}
            onSelect={() => {}}
          />
        </div>
      )
    }

    await act(async () => {
      renderer = create(<Host />)
    })
    for (let i = 0; i < 5; i += 1) {
      act(() => { triggerRerender?.() })
    }
    expect(getCaretGeometry).not.toHaveBeenCalled()
    expect(getEditorGeometry).not.toHaveBeenCalled()
  })

  it('keeps useConversationRecognition pure during render and clears entries on account reset', async () => {
    apiMock.callArkme.mockReset()
    apiMock.callArkme.mockResolvedValue({
      accountScope: 'prod:999',
      enabled: true,
      version: 1,
      enabledAt: 0,
      effectiveEnabled: true,
      blockedReason: '',
    })

    let latestEnabled: boolean | undefined
    function Probe({ refId, active }: { refId: string; active: boolean }) {
      const state = useConversationRecognition('prod:999', refId, 'chat', active)
      latestEnabled = state.value?.enabled
      return <span data-enabled={String(state.value?.enabled)} />
    }

    await act(async () => {
      renderer = create(<Probe refId="conv-rec-1" active />)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(apiMock.callArkme).toHaveBeenCalledWith(
      'arrangements.conversation.recognition.get',
      { expectedAccountScope: 'prod:999', sourceRef: 'conv-rec-1' },
      expect.any(AbortSignal),
      { priority: 'background' },
    )
    expect(latestEnabled).toBe(true)

    // Account reset must wipe the in-memory recognition cache for prod:999.
    act(() => {
      clearClientAccountState('prod:999')
    })
    expect(latestEnabled).toBeUndefined()
  })

  it('preserves exact arkmeAuthenticatedAccountChanged semantics across login and account switches', () => {
    const loggedOut: ArkmeAuthSnapshot = { status: 'logged-out', environment: 'prod' }
    const user1Prod: ArkmeAuthSnapshot = { status: 'authenticated', environment: 'prod', userId: 1 }
    const user2Prod: ArkmeAuthSnapshot = { status: 'authenticated', environment: 'prod', userId: 2 }
    const user1Test: ArkmeAuthSnapshot = { status: 'authenticated', environment: 'test', userId: 1 }

    expect(arkmeAuthenticatedAccountChanged(undefined, user1Prod)).toBe(true)
    expect(arkmeAuthenticatedAccountChanged(loggedOut, user1Prod)).toBe(true)
    expect(arkmeAuthenticatedAccountChanged(user1Prod, user1Prod)).toBe(false)
    expect(arkmeAuthenticatedAccountChanged(user1Prod, user2Prod)).toBe(true)
    expect(arkmeAuthenticatedAccountChanged(user1Prod, user1Test)).toBe(true)
    expect(arkmeAuthenticatedAccountChanged(user1Prod, loggedOut)).toBe(false)
    // Smoke-check singletons stay importable.
    expect(arkmeUi).toBeDefined()
    expect(arkmeAuthStore).toBeDefined()
  })

  it('uses focusArkmeComposerFromClick on footer clicks while ignoring controls and portals (R1-001)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const draftKey = 'prod:1:private_chat:201'
    arkmeComposerDraftStore.clear(draftKey)
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)
    const captureOwner = new ArkmeRecordInputCaptureOwner({
      accountId: 'prod:1',
      recorder: {
        async start() {},
        async stop() { return undefined },
        async cancel() {},
        async dispose() {},
        subscribeAmplitude() { return () => undefined },
      },
      backgroundSoundEnabled: () => false,
    })

    function Host() {
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef(undefined)
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: 'private_chat:201',
        draftKey,
        generation: 1,
      }), [])
      return (
        <div>
          <ArkmeConversationComposer
            ref={composerHandleRef}
            active
            activeConversation
            activeSelectMode={undefined}
            archiveReadOnly={false}
            authenticatedAccountKey="prod:1"
            authenticatedUserId={1}
            source={{ ...TEST_SOURCE, sourceKey: 'private_chat:201', sourceRef: 'src-chat-201' }}
            selectedSource={{ ...TEST_SOURCE, sourceKey: 'private_chat:201', sourceRef: 'src-chat-201' }}
            sourceIsChat
            conversationKey="private_chat:201"
            conversationOverlayKey="active:private_chat:201:notification-0"
            composerDraftKey={draftKey}
            recordInputCaptureDraftKey={draftKey}
            recordInputCaptureOwner={captureOwner}
            backgroundSoundSupported={false}
            backgroundSoundEligibilityReason="unsupported"
            markdownQuickNotesEnabled={false}
            directAdmission={directAdmission}
            activeRecordReeditComposer={undefined}
            recordReeditComposerRef={recordReeditRef}
            setRecordReeditComposer={() => {}}
            preparingKeys={emptySet}
            preparationJobsRef={preparationJobsRef}
            busy={false}
            selectedSelfRole={undefined}
            onSelectSelfRole={() => {}}
            selectedTeamIdentity={undefined}
            onSelectTeamIdentity={() => {}}
            onTeamGroupContextChange={() => {}}
            speakAsPersonalInDelegatedGroup={false}
            selectedTeamComposition={undefined}
            selfProfile={undefined}
            conversationMembers={emptyMembers}
            conversationMemberByRef={emptyMemberMap}
            conversationMemberComplete
            conversationMemberError={undefined}
            conversationMemberRefreshing={false}
            conversationMemberReady
            conversationArrangementRevision={0}
            conversationMiniAppEligible={false}
            activeSidebarMiniAppExtensionId={undefined}
            onOpenConversationSheetApp={() => {}}
            quoteNavigation={quoteNav}
            onJumpToQuoteBack={() => {}}
            subscribedStickerPacks={emptyPacks}
            stickerPackItemsById={emptyPackItems}
            itemsRef={itemsRef}
            bodyRef={bodyRef}
            composerRef={composerRef}
            textareaRef={textareaRef}
            fileInputRef={fileInputRef}
            composerAsyncScope={scope}
            captureComposerAsyncScope={() => scope}
            sameComposerAsyncScope={() => true}
            onSelectFiles={async () => {}}
            onSend={async () => {}}
            onCloseRecordReedit={() => {}}
            onRecoverRecordReedit={async () => {}}
            onReturnToLatestTimeline={async () => {}}
            onCloseMemberMenu={() => {}}
            onCloseBotMenu={() => {}}
            onCloseDrawerForThoughtSuggestion={() => {}}
            onError={() => {}}
            onBlockingOverlayChange={() => {}}
          />
          {createPortal(<div data-testid="outside-portal">portal</div>, document.body)}
        </div>
      )
    }

    try {
      await act(async () => { root.render(<Host />) })
      const footer = host.querySelector('footer.arkme-conversation-composer')!
      const editor = host.querySelector<HTMLElement>('[contenteditable]')!
      const addButton = host.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]')!

      // Draft presence lease must NOT be owned by ArkmeConversationComposer (R1-007).
      expect(conversationDraftPresence.isActive(draftKey)).toBe(false)

      // Clicking footer whitespace focuses editor.
      act(() => { footer.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) })
      expect(document.activeElement).toBe(editor)

      // Clicking control button must NOT refocus editor.
      act(() => { editor.blur(); addButton.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) })
      expect(document.activeElement).not.toBe(editor)

      // Clicking a portal outside footer DOM must NOT focus editor.
      const portalEl = document.body.querySelector('[data-testid="outside-portal"]')!
      act(() => { editor.blur(); portalEl.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) })
      expect(document.activeElement).not.toBe(editor)

      // Non-collapsed selection outside the composer must NOT block clicking footer whitespace.
      const outside = document.createElement('p')
      outside.textContent = 'outside text'
      document.body.prepend(outside)
      const selection = document.getSelection()!
      const range = document.createRange()
      range.setStart(outside.firstChild!, 0)
      range.setEnd(outside.firstChild!, 7)
      selection.removeAllRanges()
      selection.addRange(range)
      act(() => { editor.blur(); footer.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) })
      expect(document.activeElement).toBe(editor)
      selection.removeAllRanges()
      outside.remove()
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      arkmeComposerDraftStore.clear(draftKey)
      vi.unstubAllGlobals()
    }
  })

  it('deactivates background sound capture on unmount or draftKey switch without losing draft timing (R1-002)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    apiMock.callArkme.mockReset()
    apiMock.callArkme.mockImplementation(async (op: string) => op === 'self-roles.list' ? [] : { items: [], hasMore: false })
    const draftKeyA = 'arkme-composer:1:source:send_to_self:self-1'
    const draftKeyB = 'arkme-composer:1:source:topic:topic-2'
    arkmeComposerDraftStore.clear(draftKeyA)
    arkmeComposerDraftStore.clear(draftKeyB)
    arkmeComposerDraftStore.setText(draftKeyA, 'draft voice note')

    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => undefined)
    const captureOwner = new ArkmeRecordInputCaptureOwner({
      accountId: 'prod:1',
      startDelayMillis: 0,
      recorder: {
        start,
        stop,
        async cancel() {},
        async dispose() {},
        subscribeAmplitude() { return () => undefined },
      },
      backgroundSoundEnabled: () => true,
    })

    const selfSource: ArkmeSourceItem = {
      sourceRef: 'self-1',
      sourceKey: 'send_to_self:self-1',
      kind: 'send_to_self',
      displayName: '发给自己',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
    }

    function Harness({ draftKey, mounted }: { draftKey: string; mounted: boolean }) {
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef(undefined)
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: selfSource.sourceKey!,
        draftKey,
        generation: 1,
      }), [draftKey])
      if (!mounted) return <div data-readonly="true" />
      return (
        <ArkmeConversationComposer
          ref={composerHandleRef}
          active
          activeConversation
          activeSelectMode={undefined}
          archiveReadOnly={false}
          authenticatedAccountKey="prod:1"
          authenticatedUserId={1}
          source={selfSource}
          selectedSource={selfSource}
          sourceIsChat={false}
          conversationKey={selfSource.sourceKey!}
          conversationOverlayKey={`active:${selfSource.sourceKey}:notification-0`}
          composerDraftKey={draftKey}
          recordInputCaptureDraftKey={draftKey}
          recordInputCaptureOwner={captureOwner}
          backgroundSoundSupported
          backgroundSoundEligibilityReason="eligible"
          markdownQuickNotesEnabled={false}
          directAdmission={directAdmission}
          activeRecordReeditComposer={undefined}
          recordReeditComposerRef={recordReeditRef}
          setRecordReeditComposer={() => {}}
          preparingKeys={emptySet}
          preparationJobsRef={preparationJobsRef}
          busy={false}
          selectedSelfRole={undefined}
          onSelectSelfRole={() => {}}
          selectedTeamIdentity={undefined}
          onSelectTeamIdentity={() => {}}
          onTeamGroupContextChange={() => {}}
          speakAsPersonalInDelegatedGroup={false}
          selectedTeamComposition={undefined}
          selfProfile={undefined}
          conversationMembers={emptyMembers}
          conversationMemberByRef={emptyMemberMap}
          conversationMemberComplete
          conversationMemberError={undefined}
          conversationMemberRefreshing={false}
          conversationMemberReady
          conversationArrangementRevision={0}
          conversationMiniAppEligible={false}
          activeSidebarMiniAppExtensionId={undefined}
          onOpenConversationSheetApp={() => {}}
          quoteNavigation={quoteNav}
          onJumpToQuoteBack={() => {}}
          subscribedStickerPacks={emptyPacks}
          stickerPackItemsById={emptyPackItems}
          itemsRef={itemsRef}
          bodyRef={bodyRef}
          composerRef={composerRef}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          composerAsyncScope={scope}
          captureComposerAsyncScope={() => scope}
          sameComposerAsyncScope={() => true}
          onSelectFiles={async () => {}}
          onSend={async () => {}}
          onCloseRecordReedit={() => {}}
          onRecoverRecordReedit={async () => {}}
          onReturnToLatestTimeline={async () => {}}
          onCloseMemberMenu={() => {}}
          onCloseBotMenu={() => {}}
          onCloseDrawerForThoughtSuggestion={() => {}}
          onError={() => {}}
          onBlockingOverlayChange={() => {}}
        />
      )
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<Harness draftKey={draftKeyA} mounted />) })
      const editor = host.querySelector<HTMLElement>('[contenteditable]')!
      await act(async () => { editor.focus() })
      expect(host.querySelector('[data-arkme-primary-composer="true"]')?.getAttribute('data-arkme-composer-focused')).toBe('true')
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      const startedAt = captureOwner.getStartedAtMillis(draftKeyA)
      expect(startedAt).toBeDefined()
      expect(start).toHaveBeenCalledTimes(1)

      // Switching draftKey without blurring must stop old draft capture and preserve startedAtMillis.
      await act(async () => { root.render(<Harness draftKey={draftKeyB} mounted />) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      expect(stop).toHaveBeenCalledTimes(1)
      expect(captureOwner.getStartedAtMillis(draftKeyA)).toBe(startedAt)

      // Re-focusing on draftKeyB and unmounting (read-only topic) must stop recording too.
      arkmeComposerDraftStore.setText(draftKeyB, 'second draft')
      await act(async () => { root.render(<Harness draftKey={draftKeyB} mounted />) })
      const editorB = host.querySelector<HTMLElement>('[contenteditable]')!
      await act(async () => { editorB.focus() })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      const startedAtB = captureOwner.getStartedAtMillis(draftKeyB)
      expect(startedAtB).toBeDefined()
      expect(start).toHaveBeenCalledTimes(2)
      await act(async () => { root.render(<Harness draftKey={draftKeyB} mounted={false} />) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      expect(stop).toHaveBeenCalledTimes(2)
      expect(captureOwner.getStartedAtMillis(draftKeyB)).toBe(startedAtB)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      await captureOwner.dispose()
      arkmeComposerDraftStore.clear(draftKeyA)
      arkmeComposerDraftStore.clear(draftKeyB)
      vi.unstubAllGlobals()
    }
  })

  it('auto-focuses to end on initial mount of record reedit composer (R1-004) and hides pickers when rendered scope changes (R1-003)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    apiMock.callArkme.mockReset()
    apiMock.callArkme.mockResolvedValue({ items: [], hasMore: false })
    const draftKey = 'prod:1:group_chat:301'
    const nextDraftKey = 'prod:1:group_chat:301:team:team-1'
    arkmeComposerDraftStore.clear(draftKey)
    arkmeComposerDraftStore.clear(nextDraftKey)

    const reeditTarget: ArkmeRecordReeditComposerState = {
      generation: 7,
      accountKey: 'prod:1',
      sourceKey: 'topic:readonly-3',
      sourceRef: 'topic-ro-3',
      item: makeMessageItem('r-1', 'hello world', 1_700_000_000_000),
      snapshot: {
        sourceRef: 'topic-ro-3',
        itemUid: 'r-1',
        version: 1,
        title: '',
        textContent: 'hello world',
        textFormat: 'plain',
        attachments: [],
        maxAttachments: 9,
        maxTextLength: 20000,
        hasVoice: false,
      },
      title: '',
      textContent: 'hello world',
      mentions: [],
      attachments: [],
      persisted: { candidateKey: 'k', draftRevision: 0, saveTail: Promise.resolve() },
      loading: false,
      busy: false,
      error: '',
    }

    function Host({
      reedit,
      scopeKey,
      generation,
    }: {
      reedit: ArkmeRecordReeditComposerState | undefined
      scopeKey: string
      generation: number
    }) {
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef(reedit)
      recordReeditRef.current = reedit
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: 'group_chat:301',
        draftKey: scopeKey,
        generation,
      }), [scopeKey, generation])
      return (
        <ArkmeConversationComposer
          ref={composerHandleRef}
          active
          activeConversation
          activeSelectMode={undefined}
          archiveReadOnly={false}
          authenticatedAccountKey="prod:1"
          authenticatedUserId={1}
          source={{ ...TEST_SOURCE, kind: 'group_chat', sourceKey: 'group_chat:301', sourceRef: 'grp-301' }}
          selectedSource={{ ...TEST_SOURCE, kind: 'group_chat', sourceKey: 'group_chat:301', sourceRef: 'grp-301' }}
          sourceIsChat
          conversationKey="group_chat:301"
          conversationOverlayKey="active:group_chat:301:notification-0"
          composerDraftKey={scopeKey}
          recordInputCaptureDraftKey={scopeKey}
          recordInputCaptureOwner={new ArkmeRecordInputCaptureOwner({
            accountId: 'prod:1',
            recorder: { async start() {}, async stop() { return undefined }, async cancel() {}, async dispose() {}, subscribeAmplitude() { return () => undefined } },
            backgroundSoundEnabled: () => false,
          })}
          backgroundSoundSupported={false}
          backgroundSoundEligibilityReason="unsupported"
          markdownQuickNotesEnabled={false}
          directAdmission={directAdmission}
          activeRecordReeditComposer={reedit}
          recordReeditComposerRef={recordReeditRef}
          setRecordReeditComposer={() => {}}
          preparingKeys={emptySet}
          preparationJobsRef={preparationJobsRef}
          busy={false}
          selectedSelfRole={undefined}
          onSelectSelfRole={() => {}}
          selectedTeamIdentity={undefined}
          onSelectTeamIdentity={() => {}}
          onTeamGroupContextChange={() => {}}
          speakAsPersonalInDelegatedGroup={false}
          selectedTeamComposition={undefined}
          selfProfile={undefined}
          conversationMembers={emptyMembers}
          conversationMemberByRef={emptyMemberMap}
          conversationMemberComplete
          conversationMemberError={undefined}
          conversationMemberRefreshing={false}
          conversationMemberReady
          conversationArrangementRevision={0}
          conversationMiniAppEligible={false}
          activeSidebarMiniAppExtensionId={undefined}
          onOpenConversationSheetApp={() => {}}
          quoteNavigation={quoteNav}
          onJumpToQuoteBack={() => {}}
          subscribedStickerPacks={emptyPacks}
          stickerPackItemsById={emptyPackItems}
          itemsRef={itemsRef}
          bodyRef={bodyRef}
          composerRef={composerRef}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          composerAsyncScope={scope}
          captureComposerAsyncScope={() => scope}
          // Deliberately simulate stale committed ref returning true while rendered scope already changed.
          sameComposerAsyncScope={() => true}
          onSelectFiles={async () => {}}
          onSend={async () => {}}
          onCloseRecordReedit={() => {}}
          onRecoverRecordReedit={async () => {}}
          onReturnToLatestTimeline={async () => {}}
          onCloseMemberMenu={() => {}}
          onCloseBotMenu={() => {}}
          onCloseDrawerForThoughtSuggestion={() => {}}
          onError={() => {}}
          onBlockingOverlayChange={() => {}}
        />
      )
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      // R1-004: first mount with activeRecordReeditComposer must focus at end automatically.
      await act(async () => { root.render(<Host reedit={reeditTarget} scopeKey={draftKey} generation={1} />) })
      const reeditEditor = host.querySelector<HTMLElement>('[contenteditable]')!
      expect(document.activeElement).toBe(reeditEditor)
      const sel = document.getSelection()!
      expect(sel.isCollapsed).toBe(true)
      expect(sel.focusOffset).toBe('hello world'.length)

      // R1-003: open cloud file picker and verify changing rendered composerAsyncScope hides it immediately even when sameComposerAsyncScope returns true.
      await act(async () => { root.render(<Host reedit={undefined} scopeKey={draftKey} generation={1} />) })
      const addButton = host.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]')!
      await act(async () => { addButton.click() })
      const cloudMenuItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find(btn => btn.textContent?.includes('云端文件'))!
      await act(async () => { cloudMenuItem.click(); await Promise.resolve() })
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

      await act(async () => { root.render(<Host reedit={undefined} scopeKey={nextDraftKey} generation={2} />) })
      expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      arkmeComposerDraftStore.clear(draftKey)
      arkmeComposerDraftStore.clear(nextDraftKey)
      vi.unstubAllGlobals()
    }
  })

  it('refreshes mounted memoized ConversationMessageRow copy and day separators when locale or timeZone changes (R1-005/006/008)', async () => {
    let activeLocale = 'zh-CN'
    const localeListeners = new Set<() => void>()
    const stopLocale = connectArkmeLocale({
      getLocale: () => ({ active: activeLocale }),
      subscribe: listener => {
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      },
    })
    const setLocale = (next: string) => {
      activeLocale = next
      for (const listener of localeListeners) listener()
    }

    const actionsRef = { current: stubRowActions() }
    const displayItemsRef = { current: [] as ArkmeTimelineItem[] }
    const textareaRef = createRef<ArkmeRichComposerHandle>()
    const welcomeSuggestionRef = { current: undefined }
    const emptySources: ArkmeSourceItem[] = []
    const emptyMembers = new Map()
    const emptyTasks = new Map()
    const emptyPlaceholders = new Map()
    const emptyReedits = new Set<ArkmeTimelineItem>()
    const emptyOffline = new Map()
    const emptyParents = new Map()
    const emptyBots = new Map()
    const resolveActor = () => undefined
    const mentionClickable = () => false

    // 15:30Z and 16:30Z are the same day in UTC, different days in Asia/Shanghai.
    const t1 = Date.parse('2026-01-01T15:30:00Z')
    const t2 = Date.parse('2026-01-01T16:30:00Z')
    const m1 = makeMessageItem('tz-1', 'before midnight', t1)
    const m2 = makeMessageItem('tz-2', 'after midnight', t2)
    const row1: ArkmeConversationDisplayRow = { kind: 'message', id: 'message:tz-1', occurredAtMillis: t1, item: m1 }
    const row2: ArkmeConversationDisplayRow = { kind: 'message', id: 'message:tz-2', occurredAtMillis: t2, item: m2 }
    const recallRow: ArkmeConversationDisplayRow = {
      kind: 'notice',
      id: 'notice:recall-1',
      occurredAtMillis: t2 + 1000,
      item: { message: 'recalled' } as never,
      recallSender: { senderName: 'Alice', isMe: true },
    }

    const sharedProps = {
      source: TEST_SOURCE,
      sourceIsChat: true,
      selfSources: emptySources,
      selfProfile: undefined,
      conversationBootstrap: undefined,
      selfConversationMember: undefined,
      conversationMemberByRef: emptyMembers,
      resolveReactionActor: resolveActor,
      activeSelectMode: undefined,
      archiveReadOnly: false,
      authenticatedAccountKey: 'prod:1',
      composerDraftKey: 'prod:1:private_chat:101',
      composerFilesDisabled: false,
      directAdmissionBlocked: false,
      timelineReediting: false,
      conversationKey: 'private_chat:101',
      conversationOverlayKey: 'active:private_chat:101:notification-0',
      timelineFileTasksByItem: emptyTasks,
      sendPlaceholders: emptyPlaceholders,
      mentionOpensMemberProfile: mentionClickable,
      messageActionBusy: undefined,
      reeditItems: emptyReedits,
      timelineReeditJobs: [],
      shareWebsite: 'https://jiwo.cc',
      showMessageAvatars: false,
      extensionSendTasks: [],
      timelineBotPresentations: emptyBots,
      offlineMessageLinks: emptyOffline,
      personalExtensionParents: emptyParents,
      displayItemsRef,
      textareaRef,
      welcomeSuggestionRef,
      timelineActions: actionsRef,
      overlayStore: new ConversationRowOverlayStore(),
    }

    const renderList = (locale: string, timeZone: string) => (
      <ul>
        <ConversationMessageRow row={row1} previous={undefined} next={row2} locale={locale} timeZone={timeZone} {...sharedProps} />
        <ConversationMessageRow row={row2} previous={row1} next={recallRow} locale={locale} timeZone={timeZone} {...sharedProps} />
        <ConversationMessageRow row={recallRow} previous={row2} next={undefined} locale={locale} timeZone={timeZone} {...sharedProps} />
      </ul>
    )

    const daySeparators = () => renderer!.root.findAll(
      node => node.type === 'time' && typeof node.props.dateTime === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(node.props.dateTime),
    )

    try {
      setArkmeDisplayTimeZone('UTC')
      await act(async () => { renderer = create(renderList('zh', 'UTC')) })
      expect(daySeparators().map(node => node.props.dateTime)).toEqual(['2026-01-01'])
      expect(JSON.stringify(renderer!.toJSON())).toContain('打开快记详情')

      // Switching timezone from UTC to Asia/Shanghai must insert a second date separator on row2.
      act(() => {
        setArkmeDisplayTimeZone('Asia/Shanghai')
        renderer!.update(renderList('zh', 'Asia/Shanghai'))
      })
      expect(daySeparators().map(node => node.props.dateTime)).toEqual(['2026-01-01', '2026-01-02'])

      // Switching locale from zh to en must update memoized message row aria-label immediately.
      act(() => {
        setLocale('en-US')
        renderer!.update(renderList('en', 'Asia/Shanghai'))
      })
      expect(JSON.stringify(renderer!.toJSON())).not.toContain('打开快记详情')
      expect(JSON.stringify(renderer!.toJSON())).toContain('Open note details')
    } finally {
      setArkmeDisplayTimeZone('system')
      setLocale('zh-CN')
      stopLocale()
    }
  })

  it('recomputes ArkmeEmojiPicker geometry when its anchor element resizes and disconnects on close (R1-009)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const observe = vi.fn()
    const disconnect = vi.fn()
    let resizeCallback: (() => void) | undefined
    class MockResizeObserver {
      constructor(callback: () => void) { resizeCallback = callback }
      observe = observe
      unobserve = vi.fn()
      disconnect = disconnect
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    let editorTop = 500
    const getEditorGeometry = vi.fn(() => ({ left: 10, top: editorTop, right: 310, bottom: editorTop + 80, width: 300, height: 80 }))
    const getCaretGeometry = vi.fn(() => ({ left: 30, top: editorTop + 10, right: 32, bottom: editorTop + 30, width: 2, height: 20 }))

    const host = document.createElement('div')
    const anchor = document.createElement('div')
    anchor.setAttribute('data-arkme-primary-composer', 'true')
    host.append(anchor)
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <ArkmeEmojiPicker
            disabled={false}
            mode="text"
            scopeKey="resize-test"
            getAnchorElement={() => anchor}
            getCaretGeometry={getCaretGeometry}
            getEditorGeometry={getEditorGeometry}
            onSelect={() => {}}
          />,
        )
      })
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择表情"]')!
      await act(async () => { trigger.click() })
      expect(observe).toHaveBeenCalledWith(anchor)
      const callsAfterOpen = getEditorGeometry.mock.calls.length

      // Resize anchor without window resize event: picker must reposition immediately.
      editorTop = 360
      await act(async () => { resizeCallback?.() })
      expect(getEditorGeometry.mock.calls.length).toBeGreaterThan(callsAfterOpen)

      // Closing the picker must disconnect ResizeObserver.
      await act(async () => { trigger.click() })
      expect(disconnect).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('preserves submitted background sound for restoreForRetry after composer unmount (R2-001)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    apiMock.callArkme.mockReset()
    apiMock.callArkme.mockImplementation(async (op: string) => op === 'self-roles.list' ? [] : { items: [], hasMore: false })
    const draftKey = 'record-reedit:prod:1:topic:readonly-3:item-1'
    const selfSource: ArkmeSourceItem = {
      sourceRef: 'topic-ro-3',
      sourceKey: 'topic:readonly-3',
      kind: 'topic',
      topicKind: 3,
      displayName: '只读主题',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
    }
    const reeditTarget: ArkmeRecordReeditComposerState = {
      generation: 11,
      accountKey: 'prod:1',
      sourceKey: 'topic:readonly-3',
      sourceRef: 'topic-ro-3',
      item: makeMessageItem('item-1', 'reedit with audio', 1_700_000_000_000),
      snapshot: {
        sourceRef: 'topic-ro-3',
        itemUid: 'item-1',
        version: 1,
        title: '',
        textContent: 'reedit with audio',
        textFormat: 'plain',
        attachments: [],
        maxAttachments: 9,
        maxTextLength: 20000,
        hasVoice: false,
      },
      title: '',
      textContent: 'reedit with audio',
      mentions: [],
      attachments: [],
      persisted: { candidateKey: 'k', draftRevision: 0, saveTail: Promise.resolve() },
      loading: false,
      busy: false,
      error: '',
    }

    const capturedBlob = new Blob(['audio-bytes'], { type: 'audio/webm' })
    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => ({
      blob: capturedBlob,
      fileName: 'bg.webm',
      mimeType: 'audio/webm',
      durationMillis: 1200,
    }))
    const captureOwner = new ArkmeRecordInputCaptureOwner({
      accountId: 'prod:1',
      startDelayMillis: 0,
      recorder: {
        start,
        stop,
        async cancel() {},
        async dispose() {},
        subscribeAmplitude() { return () => undefined },
      },
      backgroundSoundEnabled: () => true,
    })

    function Harness({ mounted }: { mounted: boolean }) {
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef<ArkmeRecordReeditComposerState | undefined>(reeditTarget)
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: 'topic:readonly-3',
        draftKey,
        generation: 1,
      }), [])
      if (!mounted) return <div data-submitted="true" />
      return (
        <ArkmeConversationComposer
          ref={composerHandleRef}
          active
          activeConversation
          activeSelectMode={undefined}
          archiveReadOnly
          authenticatedAccountKey="prod:1"
          authenticatedUserId={1}
          source={selfSource}
          selectedSource={selfSource}
          sourceIsChat={false}
          conversationKey="topic:readonly-3"
          conversationOverlayKey="active:topic:readonly-3:notification-0"
          composerDraftKey="arkme-composer:1:source:topic:topic-ro-3"
          recordInputCaptureDraftKey={draftKey}
          recordInputCaptureOwner={captureOwner}
          backgroundSoundSupported
          backgroundSoundEligibilityReason="eligible"
          markdownQuickNotesEnabled={false}
          directAdmission={directAdmission}
          activeRecordReeditComposer={reeditTarget}
          recordReeditComposerRef={recordReeditRef}
          setRecordReeditComposer={() => {}}
          preparingKeys={emptySet}
          preparationJobsRef={preparationJobsRef}
          busy={false}
          selectedSelfRole={undefined}
          onSelectSelfRole={() => {}}
          selectedTeamIdentity={undefined}
          onSelectTeamIdentity={() => {}}
          onTeamGroupContextChange={() => {}}
          speakAsPersonalInDelegatedGroup={false}
          selectedTeamComposition={undefined}
          selfProfile={undefined}
          conversationMembers={emptyMembers}
          conversationMemberByRef={emptyMemberMap}
          conversationMemberComplete
          conversationMemberError={undefined}
          conversationMemberRefreshing={false}
          conversationMemberReady
          conversationArrangementRevision={0}
          conversationMiniAppEligible={false}
          activeSidebarMiniAppExtensionId={undefined}
          onOpenConversationSheetApp={() => {}}
          quoteNavigation={quoteNav}
          onJumpToQuoteBack={() => {}}
          subscribedStickerPacks={emptyPacks}
          stickerPackItemsById={emptyPackItems}
          itemsRef={itemsRef}
          bodyRef={bodyRef}
          composerRef={composerRef}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          composerAsyncScope={scope}
          captureComposerAsyncScope={() => scope}
          sameComposerAsyncScope={() => true}
          onSelectFiles={async () => {}}
          onSend={async () => {}}
          onCloseRecordReedit={() => {}}
          onRecoverRecordReedit={async () => {}}
          onReturnToLatestTimeline={async () => {}}
          onCloseMemberMenu={() => {}}
          onCloseBotMenu={() => {}}
          onCloseDrawerForThoughtSuggestion={() => {}}
          onError={() => {}}
          onBlockingOverlayChange={() => {}}
        />
      )
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<Harness mounted />) })
      const editor = host.querySelector<HTMLElement>('[contenteditable]')!
      await act(async () => { editor.focus() })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      expect(start).toHaveBeenCalledTimes(1)
      const originalStartedAt = captureOwner.getStartedAtMillis(draftKey)
      expect(originalStartedAt).toBeDefined()

      // Simulate Enter submit: finishForSubmit detaches session and captures background audio segment.
      const submittedCapture = await captureOwner.finishForSubmit(draftKey)
      expect(submittedCapture.backgroundSound.segments).toHaveLength(1)
      expect(submittedCapture.startedAtMillis).toBe(originalStartedAt)

      // Unmounting composer after submit calls pauseDraft(); it MUST NOT recreate an empty session.
      await act(async () => { root.render(<Harness mounted={false} />) })
      expect(captureOwner.getStartedAtMillis(draftKey)).toBeUndefined()

      // On background save failure, restoreForRetry() must restore the original audio segment and start time.
      captureOwner.restoreForRetry(draftKey, submittedCapture)
      expect(captureOwner.getStartedAtMillis(draftKey)).toBe(originalStartedAt)
      const retriedCapture = await captureOwner.finishForSubmit(draftKey)
      expect(retriedCapture.backgroundSound.segments).toHaveLength(1)
      expect(retriedCapture.backgroundSound.segments[0]!.durationMillis).toBe(1200)
      expect(retriedCapture.startedAtMillis).toBe(originalStartedAt)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      await captureOwner.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('does not reactivate or cancel owner.dispose() when parent deactivates before composer unmount (R2-001)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    apiMock.callArkme.mockReset()
    apiMock.callArkme.mockImplementation(async (op: string) => op === 'self-roles.list' ? [] : { items: [], hasMore: false })
    const draftKey = 'arkme-composer:1:source:send_to_self:self-dispose'
    arkmeComposerDraftStore.clear(draftKey)
    arkmeComposerDraftStore.setText(draftKey, 'draft before unmount')
    const selfSource: ArkmeSourceItem = {
      sourceRef: 'self-dispose',
      sourceKey: 'send_to_self:self-dispose',
      kind: 'send_to_self',
      displayName: '发给自己',
      activeAtMillis: 1_700_000_000_000,
      unreadCount: 0,
    }
    const disposeRecorder = vi.fn(async () => {})
    const unsubscribePreference = vi.fn()
    const captureOwner = new ArkmeRecordInputCaptureOwner({
      accountId: 'prod:1',
      startDelayMillis: 0,
      recorder: {
        async start() {},
        async stop() { return undefined },
        async cancel() {},
        dispose: disposeRecorder,
        subscribeAmplitude() { return () => undefined },
      },
      backgroundSoundEnabled: () => true,
      subscribeBackgroundSoundPreference: () => unsubscribePreference,
    })

    function Harness() {
      const composerHandleRef = useRef<ArkmeConversationComposerHandle>(null)
      const itemsRef = useRef<ArkmeTimelineItem[]>([])
      const bodyRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<HTMLDivElement>(null)
      const textareaRef = useRef<ArkmeRichComposerHandle>(null)
      const fileInputRef = useRef<HTMLInputElement>(null)
      const recordReeditRef = useRef(undefined)
      const preparationJobsRef = useRef(new Map<string, Promise<boolean>>())
      const emptySet = useMemo(() => new Set<string>(), [])
      const emptyMembers = useMemo(() => [], [])
      const emptyMemberMap = useMemo(() => new Map(), [])
      const emptyPacks = useMemo(() => ({ accountKey: 'prod:1', items: [] }), [])
      const emptyPackItems = useMemo(() => ({ accountKey: 'prod:1', itemsById: {} }), [])
      const directAdmission = useMemo(() => ({ blocked: false, message: '' }), [])
      const quoteNav = useMemo(() => ({ back: undefined, notice: '', clear: () => {} }), [])
      const scope = useMemo<ArkmeComposerAsyncScope>(() => ({
        accountKey: 'prod:1',
        sourceKey: selfSource.sourceKey!,
        draftKey,
        generation: 1,
      }), [])
      return (
        <ArkmeConversationComposer
          ref={composerHandleRef}
          active
          activeConversation
          activeSelectMode={undefined}
          archiveReadOnly={false}
          authenticatedAccountKey="prod:1"
          authenticatedUserId={1}
          source={selfSource}
          selectedSource={selfSource}
          sourceIsChat={false}
          conversationKey={selfSource.sourceKey!}
          conversationOverlayKey={`active:${selfSource.sourceKey}:notification-0`}
          composerDraftKey={draftKey}
          recordInputCaptureDraftKey={draftKey}
          recordInputCaptureOwner={captureOwner}
          backgroundSoundSupported
          backgroundSoundEligibilityReason="eligible"
          markdownQuickNotesEnabled={false}
          directAdmission={directAdmission}
          activeRecordReeditComposer={undefined}
          recordReeditComposerRef={recordReeditRef}
          setRecordReeditComposer={() => {}}
          preparingKeys={emptySet}
          preparationJobsRef={preparationJobsRef}
          busy={false}
          selectedSelfRole={undefined}
          onSelectSelfRole={() => {}}
          selectedTeamIdentity={undefined}
          onSelectTeamIdentity={() => {}}
          onTeamGroupContextChange={() => {}}
          speakAsPersonalInDelegatedGroup={false}
          selectedTeamComposition={undefined}
          selfProfile={undefined}
          conversationMembers={emptyMembers}
          conversationMemberByRef={emptyMemberMap}
          conversationMemberComplete
          conversationMemberError={undefined}
          conversationMemberRefreshing={false}
          conversationMemberReady
          conversationArrangementRevision={0}
          conversationMiniAppEligible={false}
          activeSidebarMiniAppExtensionId={undefined}
          onOpenConversationSheetApp={() => {}}
          quoteNavigation={quoteNav}
          onJumpToQuoteBack={() => {}}
          subscribedStickerPacks={emptyPacks}
          stickerPackItemsById={emptyPackItems}
          itemsRef={itemsRef}
          bodyRef={bodyRef}
          composerRef={composerRef}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          composerAsyncScope={scope}
          captureComposerAsyncScope={() => scope}
          sameComposerAsyncScope={() => true}
          onSelectFiles={async () => {}}
          onSend={async () => {}}
          onCloseRecordReedit={() => {}}
          onRecoverRecordReedit={async () => {}}
          onReturnToLatestTimeline={async () => {}}
          onCloseMemberMenu={() => {}}
          onCloseBotMenu={() => {}}
          onCloseDrawerForThoughtSuggestion={() => {}}
          onError={() => {}}
          onBlockingOverlayChange={() => {}}
        />
      )
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<Harness />) })
      const editor = host.querySelector<HTMLElement>('[contenteditable]')!
      await act(async () => { editor.focus() })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })

      // Parent deactivates BEFORE composer unmount cleanup runs, matching ArkmeSurface unmount order.
      captureOwner.deactivate()
      expect(unsubscribePreference).toHaveBeenCalledTimes(1)
      await act(async () => { root.unmount() })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Microtask dispose() must NOT have been cancelled by pauseDraft().
      expect(disposeRecorder).toHaveBeenCalledTimes(1)
      expect(unsubscribePreference).toHaveBeenCalledTimes(1)
    } finally {
      host.remove()
      await captureOwner.dispose()
      arkmeComposerDraftStore.clear(draftKey)
      vi.unstubAllGlobals()
    }
  })
})
