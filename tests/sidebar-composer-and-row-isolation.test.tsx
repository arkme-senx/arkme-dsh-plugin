// @vitest-environment jsdom
import { Profiler, createRef, useMemo, useRef, useState } from 'react'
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
import { ArkmeRecordInputCaptureOwner } from '../src/client/record-input-capture.js'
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
})
