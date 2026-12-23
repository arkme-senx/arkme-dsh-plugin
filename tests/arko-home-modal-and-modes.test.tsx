// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeArkoAskResult, ArkmeArkoModelCatalog, ArkmeArkoProfile, ArkmeArkoRunStatus } from '../src/types.js'
import { callArkme } from '../src/client/api.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import {
  arkoExecutionPreferencesStore,
  arkoThinkingModeController,
  resolveEffectiveArkoExecutionMode,
} from '../src/client/arko-execution-preferences.js'
import {
  createHomeArkoSheetWindow,
  evaluateHomeArkoRoundPhase,
  extendHomeArkoSheetWindow,
  homeArkoSheetWindowContainsMessage,
  startRecoveringCurrentTurnWindow,
} from '../src/client/arko-home-sheet-window.js'
import { arkoModelCache } from '../src/client/arko-model-cache.js'
import { arkmeArkoProfileStore } from '../src/client/arko-profile-store.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from '../src/client/composer-draft-store.js'
import { ArkoWorkroomReportCardView, extractAssistantMarkdownForReportFromDshNodes } from '../src/client/ArkmeArkoWorkroomUI.js'
import { arkoService, ArkoService, arkoModelCatalogFromData, arkoProfileFromData } from '../src/services/arko-service.js'
import { publishThoughtInvalidation } from '../src/client/thought-invalidations.js'
import { arkmeUi } from '../src/client/ui-controller.js'

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

describe('HomeArkoSheetWindow baseline & clock-skew immunity (iOS v20 parity)', () => {
  it('excludes pre-send baseline history even under severe clock skew and retains new turns across local -> server ID transitions', () => {
    const baselineHistory = [
      { id: 'history:101', messageId: 101, role: 'user' as const, status: 'done' as const },
      { id: 'history:102', messageId: 102, role: 'assistant' as const, status: 'done' as const },
    ]
    const win = createHomeArkoSheetWindow(baselineHistory, {
      clientTurnUid: 'turn-1',
      localUserMessageId: 'local-u-1',
      localAssistantMessageId: 'local-a-1',
    })

    // Pre-send messages stay excluded.
    expect(homeArkoSheetWindowContainsMessage(win, baselineHistory[0]!)).toBe(false)
    expect(homeArkoSheetWindowContainsMessage(win, baselineHistory[1]!)).toBe(false)

    // Optimistic local IDs are included before server ID assignment.
    expect(homeArkoSheetWindowContainsMessage(win, { id: 'local-u-1', role: 'user', status: 'done' })).toBe(true)
    expect(homeArkoSheetWindowContainsMessage(win, { id: 'local-a-1', role: 'assistant', status: 'sending' })).toBe(true)

    // Server-assigned message IDs > baselineMaxServerMessageId (102) stay included regardless of timestamps.
    expect(homeArkoSheetWindowContainsMessage(win, { id: 'history:103', messageId: 103, role: 'user', status: 'done' })).toBe(true)
    expect(homeArkoSheetWindowContainsMessage(win, { id: 'history:104', messageId: 104, role: 'assistant', status: 'done' })).toBe(true)

    // Follow-up turn inside the open modal extends local IDs without resetting baseline.
    const extended = extendHomeArkoSheetWindow(win, [], {
      clientTurnUid: 'turn-2',
      localUserMessageId: 'local-u-2',
      localAssistantMessageId: 'local-a-2',
    })
    expect(homeArkoSheetWindowContainsMessage(extended, { id: 'history:102', messageId: 102, role: 'assistant', status: 'done' })).toBe(false)
    expect(homeArkoSheetWindowContainsMessage(extended, { id: 'history:104', messageId: 104, role: 'assistant', status: 'done' })).toBe(true)
    expect(homeArkoSheetWindowContainsMessage(extended, { id: 'local-u-2', role: 'user', status: 'done' })).toBe(true)
  })

  it('startRecoveringCurrentTurnWindow excludes the active assistant turn and preceding user question from baseline', () => {
    const messages = [
      { id: 'history:10', messageId: 10, role: 'user' as const, status: 'done' as const },
      { id: 'history:11', messageId: 11, role: 'assistant' as const, status: 'done' as const },
      { id: 'history:12', messageId: 12, role: 'user' as const, status: 'done' as const },
      { id: 'history:13', messageId: 13, role: 'assistant' as const, status: 'sending' as const, runUid: 'run-active' },
    ]
    const recovered = startRecoveringCurrentTurnWindow(messages, 13, 'run-active')
    expect(homeArkoSheetWindowContainsMessage(recovered, messages[0]!)).toBe(false)
    expect(homeArkoSheetWindowContainsMessage(recovered, messages[1]!)).toBe(false)
    expect(homeArkoSheetWindowContainsMessage(recovered, messages[2]!)).toBe(true)
    expect(homeArkoSheetWindowContainsMessage(recovered, messages[3]!)).toBe(true)
  })

  it('evaluates round phases accurately across in_flight, awaiting_confirmation, interrupted, and completed', () => {
    expect(evaluateHomeArkoRoundPhase({
      windowMessages: [],
      sending: false,
      activeRun: false,
      hasPendingTurn: false,
      awaitingClientConfirmation: false,
    })).toBe('idle')

    expect(evaluateHomeArkoRoundPhase({
      windowMessages: [{ id: 'a1', role: 'assistant', status: 'sending' }],
      sending: true,
      activeRun: true,
      hasPendingTurn: false,
      awaitingClientConfirmation: false,
    })).toBe('in_flight')

    expect(evaluateHomeArkoRoundPhase({
      windowMessages: [{ id: 'a1', role: 'assistant', status: 'sending' }],
      sending: true,
      activeRun: true,
      hasPendingTurn: false,
      awaitingClientConfirmation: true,
    })).toBe('awaiting_confirmation')

    expect(evaluateHomeArkoRoundPhase({
      windowMessages: [{ id: 'a1', role: 'assistant', status: 'error', runStatus: 'failed' }],
      sending: false,
      activeRun: false,
      hasPendingTurn: false,
      awaitingClientConfirmation: false,
    })).toBe('interrupted')

    expect(evaluateHomeArkoRoundPhase({
      windowMessages: [{ id: 'a1', role: 'assistant', status: 'done', runStatus: 'completed' }],
      sending: false,
      activeRun: false,
      hasPendingTurn: false,
      awaitingClientConfirmation: false,
    })).toBe('completed')
  })
})

describe('4-Mode Execution Preferences & 3-Tier Thinking Controller + Service Wire Contract', () => {
  beforeEach(() => {
    window.localStorage.clear()
    arkoExecutionPreferencesStore.clearMemoryForTests()
    arkoThinkingModeController.resetForTests()
    arkmeArkoProfileStore.activateUser(undefined)
    arkmeArkoProfileStore.activateUser(10001)
  })

  it('persists execution mode per account on device and safely clamps unsupported local/cloud_workspace modes to auto', () => {
    expect(arkoExecutionPreferencesStore.getMode('test:10001')).toBe('auto')
    arkoExecutionPreferencesStore.setMode('test:10001', 'local')
    expect(arkoExecutionPreferencesStore.getMode('test:10001')).toBe('local')
    expect(arkoExecutionPreferencesStore.getMode('test:10002')).toBe('auto')

    expect(resolveEffectiveArkoExecutionMode('local', { isWebMode: true })).toBe('auto')
    expect(resolveEffectiveArkoExecutionMode('local', { isWebMode: false })).toBe('local')
    expect(resolveEffectiveArkoExecutionMode('cloud_workspace', { cloudWorkspaceSupported: false })).toBe('auto')
    expect(resolveEffectiveArkoExecutionMode('cloud_workspace', { cloudWorkspaceSupported: true })).toBe('cloud_workspace')
  })

  it('protects thinking_mode optimistic updates with monotonic sequence against stale responses and rolls back on latest failure', async () => {
    arkmeArkoProfileStore.setProfile(10001, { displayName: 'Arko', version: 1, thinkingMode: 'auto' })

    let resolveFirst!: (value: ArkmeArkoProfile) => void
    let rejectSecond!: (reason: unknown) => void
    const firstPromise = new Promise<ArkmeArkoProfile>(resolve => { resolveFirst = resolve })
    const secondPromise = new Promise<ArkmeArkoProfile>((_, reject) => { rejectSecond = reject })

    const p1 = arkoThinkingModeController.selectMode('test:10001', 10001, 'fast', () => firstPromise)
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('fast')

    const p2 = arkoThinkingModeController.selectMode('test:10001', 10001, 'deep', () => secondPromise)
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('deep')

    // Stale first mutation resolves AFTER user already picked 'deep' — must not overwrite 'deep',
    // AND records 'fast' (v2) as the server-committed floor so if 'deep' subsequently fails, rollback lands on 'fast'!
    resolveFirst({ displayName: 'Arko', version: 2, thinkingMode: 'fast' })
    await p1
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('deep')

    // Latest mutation ('deep') fails — controller rolls back optimistic override to the committed floor ('fast', v2) and surfaces error.
    rejectSecond(new Error('网络波动保存失败'))
    const ok2 = await p2
    expect(ok2).toBe(false)
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('fast')
    expect(arkoThinkingModeController.getEntry('test:10001')?.error).toContain('网络波动保存失败')

    // Furthermore, a stale same-version background profile refresh carrying 'auto' (v2) cannot bounce the confirmed 'fast' (v2)!
    arkmeArkoProfileStore.setProfile(10001, { displayName: 'Arko', version: 2, thinkingMode: 'auto' })
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('fast')
    // A newer version (v3) from another device takes over cleanly.
    arkmeArkoProfileStore.setProfile(10001, { displayName: 'Arko', version: 3, thinkingMode: 'deep' })
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('deep')

    // Out-of-order late arrival AFTER a newer selection already succeeded must NEVER overwrite the newer confirmed choice!
    let resolveSlowOlder!: (value: ArkmeArkoProfile) => void
    const slowOlderPromise = new Promise<ArkmeArkoProfile>(resolve => { resolveSlowOlder = resolve })
    const p3 = arkoThinkingModeController.selectMode('test:10001', 10001, 'fast', () => slowOlderPromise)
    const p4 = arkoThinkingModeController.selectMode('test:10001', 10001, 'auto', async () => ({
      displayName: 'Arko',
      version: 4,
      thinkingMode: 'auto',
    }))
    await p4
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('auto')
    resolveSlowOlder({ displayName: 'Arko', version: 4, thinkingMode: 'fast' })
    await p3
    expect(arkoThinkingModeController.resolveEffectiveMode('test:10001', arkmeArkoProfileStore.getSnapshot().profile)).toBe('auto')
  })

  it('parses catalog capability flags and gates execution_mode + client_context.{self_runtime_ref,local_engine_state} strictly on executionModesSupported', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
    const profile = arkoProfileFromData({ display_name: '小即', version: 3, thinking_mode: 'deep' })
    expect(profile.thinkingMode).toBe('deep')

    const modernCatalog = arkoModelCatalogFromData({
      selection_source: 'default',
      default_route_key: 'managed-ai/qwen-max',
      effective_route_key: 'managed-ai/qwen-max',
      cloud_workspace_supported: true,
      execution_modes_supported: true,
      items: [{
        route_key: 'managed-ai/qwen-max',
        display_name: 'Qwen Max',
        provider: 'managed-ai',
        description: '通用旗舰模型',
        selected: true,
        recommended: true,
      }],
    })
    expect(modernCatalog.cloudWorkspaceSupported).toBe(true)
    expect(modernCatalog.executionModesSupported).toBe(true)

    const seenCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const fakeSession = { userId: 10001, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 60_000 }
    const fakeRuntime = {
      config: { environment: 'test', fileStateDirectory: '/tmp/arkme-test-arko-modes' },
      stateStore: {
        uniqueCode: async () => 'test-secret-code-1234567890',
        arkoTurn: async () => undefined,
        prepareArkoTurn: async () => undefined,
        acknowledgeArkoTurn: async () => undefined,
        arkoPendingTurns: async () => [],
      },
      requireSession: async () => fakeSession,
      authenticatedIntelligentPost: vi.fn(async (path: string, body: unknown) => {
        seenCalls.push({ path, body: (body ?? {}) as Record<string, unknown> })
        if (path === '/api/v1/agent/profile/query') {
          return {
            display_name: '小即',
            version: 3,
            tone: 'warm',
            tone_note: '简洁',
            call_me: '铁森',
            about_me: '工程师',
            thinking_mode: 'auto',
          }
        }
        if (path === '/api/v1/agent/profile/update') {
          const req = (body ?? {}) as Record<string, unknown>
          if (req.expected_version === 9) {
            return {
              outcome: 'version_conflict',
              profile: {
                display_name: '小即V2',
                version: 10,
                tone: 'calm',
                tone_note: '清晰',
                call_me: 'Tison',
                about_me: '架构师',
                thinking_mode: 'auto',
              },
            }
          }
          return {
            outcome: 'updated',
            profile: {
              display_name: String(req.display_name ?? '小即'),
              version: Number(req.expected_version ?? 3) + 1,
              tone: String(req.tone ?? 'warm'),
              tone_note: String(req.tone_note ?? '简洁'),
              call_me: String(req.call_me ?? '铁森'),
              about_me: String(req.about_me ?? '工程师'),
              thinking_mode: req.thinking_mode,
            },
          }
        }
        return {
          session_id: 88,
          user_msg_id: 501,
          assistant_msg_id: 502,
          run_uid: 'run-wire-1',
        }
      }),
    }
    const arkoService = new ArkoService(fakeRuntime as never, {} as never)
    ;(arkoService as unknown as {
      authenticatedIntelligentSseEvents: () => Promise<{ events: string[]; timedOut: boolean }>
    }).authenticatedIntelligentSseEvents = async () => ({
      events: ['data: {"status":"completed","reply":"收到"}'],
      timedOut: false,
    })

    const updated = await arkoService.arkoUpdateThinkingMode('fast')
    expect(updated.thinkingMode).toBe('fast')
    expect(updated.version).toBe(4)
    expect(seenCalls[0]).toEqual({
      path: '/api/v1/agent/profile/query',
      body: {},
    })
    expect(seenCalls[1]).toEqual({
      path: '/api/v1/agent/profile/update',
      body: {
        expected_version: 3,
        display_name: '小即',
        tone: 'warm',
        tone_note: '简洁',
        call_me: '铁森',
        about_me: '工程师',
        thinking_mode: 'fast',
      },
    })

    // Version conflict on first attempt automatically retries once with the conflict response's validated profile!
    fakeRuntime.authenticatedIntelligentPost.mockImplementationOnce(async (path: string, body: unknown) => {
      seenCalls.push({ path, body: (body ?? {}) as Record<string, unknown> })
      return { display_name: '旧名', version: 9, tone: 'warm', tone_note: '', call_me: '旧称呼', about_me: '' }
    })
    const retried = await arkoService.arkoUpdateThinkingMode('deep')
    expect(retried.version).toBe(11)
    expect(retried.displayName).toBe('小即V2')
    expect(retried.thinkingMode).toBe('deep')
    expect(seenCalls.at(-1)).toEqual({
      path: '/api/v1/agent/profile/update',
      body: {
        expected_version: 10,
        display_name: '小即V2',
        tone: 'calm',
        tone_note: '清晰',
        call_me: 'Tison',
        about_me: '架构师',
        thinking_mode: 'deep',
      },
    })

    // Legacy server (executionModesSupported !== true): sends thinking_mode, omits execution_mode and new client_context fields!
    await arkoService.arkoAsk('测试旧服务端兼容', {
      sessionId: 88,
      thinkingMode: 'fast',
      executionMode: 'cloud',
      selfRuntimeRef: 'rt_mac_studio',
      localEngineState: 'ready',
      executionModesSupported: false,
    })
    const legacyCall = seenCalls.find(c => c.path === '/api/v1/qa/new-msg-v2')!
    expect(legacyCall).toBeDefined()
    const legacyBody = legacyCall.body
    expect(legacyBody.thinking_mode).toBe('fast')
    expect(legacyBody).not.toHaveProperty('execution_mode')
    expect(legacyBody.client_context).toMatchObject({
      runtime_flavor: 'desktop_dsh',
      form_factor: 'desktop',
    })
    expect(legacyBody.client_context).not.toHaveProperty('self_runtime_ref')
    expect(legacyBody.client_context).not.toHaveProperty('local_engine_state')

    // Modern server (executionModesSupported === true): transmits execution_mode and self_runtime_ref + local_engine_state!
    await arkoService.arkoAsk('帮我看看当前电脑桌面目录', {
      sessionId: 88,
      thinkingMode: 'deep',
      executionMode: 'auto',
      selfRuntimeRef: 'rt_mac_studio',
      localEngineState: 'ready',
      executionModesSupported: true,
    })
    const modernBody = seenCalls.filter(c => c.path === '/api/v1/qa/new-msg-v2').at(-1)!.body
    expect(modernBody.thinking_mode).toBe('deep')
    expect(modernBody.execution_mode).toBe('auto')
    expect(modernBody.client_context).toMatchObject({
      runtime_flavor: 'desktop_dsh',
      form_factor: 'desktop',
      self_runtime_ref: 'rt_mac_studio',
      local_engine_state: 'ready',
    })
    } finally {
      platformSpy.mockRestore()
    }
  })
})

describe('Desktop Home Modal Conversation Flow (ArkmeArkoSurface homeMode)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    arkoTimelineMemory.clear()
    arkoWorkroomsStore.reset('')
    arkoModelCache.clear()
    arkoExecutionPreferencesStore.clearMemoryForTests()
    arkoThinkingModeController.resetForTests()
    arkmeArkoProfileStore.activateUser(undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0 })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 10001 })
    arkmeUi.authChanged(true)
    arkmeUi.showArkoHome()
  })

  afterEach(() => {
    arkoTimelineMemory.clear()
    arkoModelCache.clear()
    arkmeComposerDraftStore.clear(arkmeArkoComposerDraftKey(10001))
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('stays on arko-home when sending, opens Home Modal over Home, minimizes to live task strip while in_flight, and closes cleanly with 0 residue once completed', async () => {
    vi.useFakeTimers()
    let currentRunStatus: ArkmeArkoRunStatus = {
      sessionId: 88,
      runUid: 'run-modal-1',
      status: 'running',
      surfaceAssistantMsgId: 902,
    }
    const askCalls: Array<Record<string, unknown>> = []

    vi.mocked(callArkme).mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.models') {
        return {
          selectionSource: 'system_default',
          effectiveRouteKey: 'qwen-max',
          cloudWorkspaceSupported: true,
          executionModesSupported: true,
          options: [{ routeKey: 'qwen-max', displayName: 'Qwen Max', available: true }],
        } satisfies ArkmeArkoModelCatalog as never
      }
      if (method === 'arko.messages') {
        const isDone = currentRunStatus.status === 'completed'
        return {
          items: [
            { messageId: 100, sessionId: 88, role: 'assistant', text: '昨天的旧历史消息', reasoning: '', createdAtMillis: 1000, orderAtMillis: 1000, status: 1, createdRecordUids: [] },
            ...(askCalls.length > 0 ? [
              { messageId: 901, sessionId: 88, role: 'user', text: '今天帮我总结一下重点', reasoning: '', createdAtMillis: 5000, orderAtMillis: 5000, status: 1, createdRecordUids: [] },
              {
                messageId: 902,
                sessionId: 88,
                role: 'assistant',
                text: isDone ? '这是弹窗内的即时总结回复' : '',
                reasoning: '',
                createdAtMillis: 5001,
                orderAtMillis: 5001,
                status: isDone ? 1 : 2,
                runUid: 'run-modal-1',
                runStatus: currentRunStatus.status,
                createdRecordUids: [],
              },
            ] : []),
          ],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as never
      }
      if (method === 'arko.interactions') return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2, thinkingMode: 'auto' } as never
      if (method === 'arko.profile.thinking-mode') {
        return { displayName: 'Arko', version: 3, thinkingMode: p.thinkingMode } as never
      }
      if (method === 'user.profile') return { profile: { userId: 10001, nickname: '铁森' } } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      if (method === 'arko.ask') {
        askCalls.push(p)
        return {
          sessionId: 88,
          userMsgId: 901,
          assistantMsgId: 902,
          text: '',
          reasoning: '',
          createdRecordUids: [],
          status: 'running',
          runUid: 'run-modal-1',
          run: { runUid: 'run-modal-1', status: 'running' },
        } satisfies ArkmeArkoAskResult as never
      }
      if (method === 'arko.run.status') {
        return currentRunStatus as never
      }
      return undefined as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface homeMode visitRevision={1} />) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      // 1. Default Home state: single-line inline composer, no modal open, Home Hero & Deck present.
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      expect(host.querySelector('[data-arkme-arko-home-hero="true"]')).not.toBeNull()
      expect(host.querySelector('[data-arkme-arko-home-deck="true"]')).not.toBeNull()
      expect(host.querySelector('[data-arkme-home-inline-composer="true"]')).not.toBeNull()
      expect(host.querySelector('[data-arkme-home-arko-modal="true"]')).toBeNull()

      // Switch execution mode to 'cloud_workspace' and thinking mode to 'deep' via pills.
      const execPill = host.querySelector<HTMLButtonElement>('[data-arkme-arko-execution-pill="auto"]')!
      await act(async () => { execPill.click() })
      const cloudPcOption = document.querySelector<HTMLButtonElement>('[data-arkme-arko-execution-option="cloud_workspace"]')!
      await act(async () => { cloudPcOption.click() })
      expect(host.querySelector('[data-arkme-arko-execution-pill="cloud_workspace"]')).not.toBeNull()

      const thinkPill = host.querySelector<HTMLButtonElement>('[data-arkme-arko-thinking-pill="auto"]')!
      await act(async () => { thinkPill.click() })
      const deepOption = document.querySelector<HTMLButtonElement>('[data-arkme-arko-thinking-option="deep"]')!
      await act(async () => { deepOption.click() })
      expect(host.querySelector('[data-arkme-arko-thinking-pill="deep"]')).not.toBeNull()

      // 2. Populate draft and send from Home.
      const draftKey = arkmeArkoComposerDraftKey(10001)
      await act(async () => {
        arkmeComposerDraftStore.setRichText(draftKey, '今天帮我总结一下重点', [])
      })
      // Merely having draft text before sending still keeps the user on Home without opening an empty modal.
      expect(host.querySelector('[data-arkme-home-arko-modal="true"]')).toBeNull()

      const sendBtn = host.querySelector<HTMLButtonElement>('[data-arkme-composer-send]')
        ?? [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送')!
      await act(async () => { sendBtn.click() })

      // Verify: still on 'arko-home', Home Hero & Deck STILL rendered underneath, and Home Modal is open!
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      expect(host.querySelector('[data-arkme-arko-home-hero="true"]')).not.toBeNull()
      expect(host.querySelector('[data-arkme-arko-home-deck="true"]')).not.toBeNull()
      const modal = host.querySelector<HTMLElement>('[data-arkme-home-arko-modal="true"]')
      expect(modal).not.toBeNull()
      expect(modal!.getAttribute('role')).toBe('dialog')
      expect(modal!.getAttribute('aria-modal')).toBe('true')
      expect(modal!.hasAttribute('data-arkme-drag-safe-floating')).toBe(false)

      // Baseline history ('昨天的旧历史消息') is excluded from the Home Modal; current turn is displayed!
      expect(modal!.textContent).toContain('今天帮我总结一下重点')
      expect(modal!.textContent).not.toContain('昨天的旧历史消息')

      // Verify ask payload carried executionMode='cloud_workspace', thinkingMode='deep', executionModesSupported=true!
      expect(askCalls[0]).toMatchObject({
        text: '今天帮我总结一下重点',
        sessionId: 88,
        executionMode: 'cloud_workspace',
        thinkingMode: 'deep',
        executionModesSupported: true,
      })

      // 3. Close modal while turn is still in_flight via Escape -> stays on Home and shows live task strip!
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      expect(host.querySelector('[data-arkme-home-arko-modal="true"]')).toBeNull()
      const stripInFlight = host.querySelector<HTMLElement>('[data-arkme-home-arko-task-strip="true"]')
      expect(stripInFlight).not.toBeNull()
      expect(stripInFlight!.getAttribute('data-arkme-home-round-phase')).toBe('in_flight')

      // 4. Advance background polling to terminal completion while minimized -> strip updates to completed, then reopens cleanly!
      currentRunStatus = {
        sessionId: 88,
        runUid: 'run-modal-1',
        status: 'completed',
        surfaceAssistantMsgId: 902,
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500)
      })

      const stripCompleted = host.querySelector<HTMLElement>('[data-arkme-home-arko-task-strip="true"]')
      expect(stripCompleted).not.toBeNull()
      expect(stripCompleted!.getAttribute('data-arkme-home-round-phase')).toBe('completed')
      expect(stripCompleted!.textContent).toContain('已回复')

      // Click strip to reopen modal and view completed reply.
      const reopenBtn = host.querySelector<HTMLButtonElement>('[data-arkme-home-task-strip-reopen="true"]')!
      await act(async () => { reopenBtn.click() })
      const reopenedModal = host.querySelector<HTMLElement>('[data-arkme-home-arko-modal="true"]')
      expect(reopenedModal).not.toBeNull()
      expect(reopenedModal!.textContent).toContain('这是弹窗内的即时总结回复')

      // 5. Close modal AFTER completion -> returns to 100% clean Home with ZERO residual task strip!
      const closeBtn = host.querySelector<HTMLButtonElement>('[data-arkme-home-modal-close="true"]')!
      await act(async () => { closeBtn.click() })
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      expect(host.querySelector('[data-arkme-home-arko-modal="true"]')).toBeNull()
      expect(host.querySelector('[data-arkme-home-arko-task-strip="true"]')).toBeNull()
    } finally {
      vi.useRealTimers()
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('wakes an installed idle local engine in auto mode, sends verified selfRuntimeRef, and renders full ~/Downloads listing inline inside Home Modal on biz_type=9 notification without leaving Home', async () => {
    let engineState = {
      upright: true,
      status: 'idle' as 'idle' | 'ready' | 'not-installed',
      installed: true,
      lazy: true,
    }
    const engineListeners = new Set<(s: typeof engineState) => void>()
    const startSpy = vi.fn(async () => {
      engineState = { ...engineState, status: 'ready' }
      for (const fn of engineListeners) fn(engineState)
    })
    const installAndStartSpy = vi.fn(async () => undefined)
    ;(window as unknown as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine = {
      getState: () => engineState,
      onState: (fn: (s: typeof engineState) => void) => {
        engineListeners.add(fn)
        return () => { engineListeners.delete(fn) }
      },
      start: startSpy,
      installAndStart: installAndStartSpy,
      restart: async () => undefined,
      repairSafeMode: async () => undefined,
    }

    const askCalls: Array<Record<string, unknown>> = []
    let desktopReportArrived = false

    vi.mocked(callArkme).mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 18968, name: 'Arko', created: false } as never
      if (method === 'arko.models') {
        return {
          selectionSource: 'system_default',
          effectiveRouteKey: 'deepseek-v4.1-flash',
          cloudWorkspaceSupported: true,
          executionModesSupported: true,
          options: [{ routeKey: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash', available: true }],
        } satisfies ArkmeArkoModelCatalog as never
      }
      if (method === 'arko.messages') {
        return {
          items: [
            ...(askCalls.length > 0 ? [
              { messageId: 1001, sessionId: 18968, role: 'user', text: '帮我看看我的下载文件夹中有哪些文件', reasoning: '', createdAtMillis: 10_000, orderAtMillis: 10_000, status: 1, createdRecordUids: [] },
              { messageId: 1002, sessionId: 18968, role: 'assistant', text: '正在帮你查看这台 Mac 的「下载」文件夹…', reasoning: '', createdAtMillis: 10_001, orderAtMillis: 10_001, status: 1, runUid: 'run-dl-1', runStatus: 'completed', createdRecordUids: [] },
            ] : []),
            ...(desktopReportArrived ? [
              {
                messageId: 1003,
                sessionId: 18968,
                role: 'assistant',
                text: '【电脑端 · 查看下载文件夹】共发现 3 个文件...',
                reasoning: '',
                createdAtMillis: 12_000,
                orderAtMillis: 12_000,
                status: 1,
                createdRecordUids: [],
                workroomReport: {
                  sourceKind: 'workroom',
                  executorKind: 'desktop_dsh',
                  workroomId: 'dsh:runtime_mac_self_123:sess_dl_99',
                  runtimeRef: 'runtime_mac_self_123',
                  sessionRef: 'sess_dl_99',
                  desktopName: 'Tison 的 MacBook Pro',
                  title: '查看下载文件夹',
                  status: 'completed',
                  summary: '共发现 3 个文件...',
                  completedAtMillis: 12_000,
                  targetDeleted: false,
                },
              },
            ] : []),
          ],
          hasMore: false,
          scanned: 3,
          consistency: 'live',
        } as never
      }
      if (method === 'arko.interactions') return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: { userId: 10001, nickname: '铁森' } } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') {
        return engineState.status === 'ready'
          ? { contractVersion: 1, items: [], localRuntimeRef: 'runtime_mac_self_123', localRuntime: { desktopName: 'Tison 的 MacBook Pro', runtimeName: 'local' } } as never
          : { contractVersion: 1, items: [] } as never
      }
      if (method === 'remote.desktops.list') {
        return engineState.status === 'ready'
          ? { items: [{ runtimeRef: 'runtime_mac_self_123', desktopName: 'Tison 的 MacBook Pro', local: true, online: true, presence: 'online', workspaces: [] }], localRuntimeRef: 'runtime_mac_self_123', localDesktopName: 'Tison 的 MacBook Pro' } as never
          : { items: [] } as never
      }
      if (method === 'remote.session.read') {
        return {
          online: true,
          complete: true,
          nodes: [
            {
              node_ref: 'n-user',
              kind: 'user',
              anchor_seq: 1,
              ordinal: 0,
              time: 10_500,
              data: { text: '列出 ~/Downloads 文件' },
              presentation: { title: '', summary: '' },
            },
            {
              node_ref: 'n-assistant',
              kind: 'assistant',
              anchor_seq: 2,
              ordinal: 0,
              time: 11_900,
              data: {
                blocks: [
                  { kind: 'reasoning', text: '内部思考：先执行 ls ~/Downloads，不应暴露给用户' },
                  {
                    kind: 'text',
                    text: '你的「下载」（`~/Downloads`）文件夹当前共有 3 个文件：\n- `Arkme-3.0.142-arm64.dmg`（168 MB）\n- `2026产品路线图.pdf`（5.4 MB）\n- `发票报销单.xlsx`（420 KB）',
                  },
                ],
              },
              presentation: { version: 1, format: 'content', tone: 'neutral' } as never,
            },
          ],
        } as never
      }
      if (method === 'arko.ask') {
        askCalls.push(p)
        return {
          sessionId: 18968,
          userMsgId: 1001,
          assistantMsgId: 1002,
          text: '正在帮你查看这台 Mac 的「下载」文件夹…',
          reasoning: '',
          createdRecordUids: [],
          status: 'completed',
          runUid: 'run-dl-1',
          run: { runUid: 'run-dl-1', status: 'completed' },
        } satisfies ArkmeArkoAskResult as never
      }
      return undefined as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface homeMode visitRevision={1} />) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      const draftKey = arkmeArkoComposerDraftKey(10001)
      await act(async () => {
        arkmeComposerDraftStore.setRichText(draftKey, '帮我看看我的下载文件夹中有哪些文件', [])
      })
      const sendBtn = host.querySelector<HTMLButtonElement>('[data-arkme-composer-send]')
        ?? [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送')!
      await act(async () => { sendBtn.click() })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

      // 1. Woke installed idle engine (0 silent install!) and attached verified selfRuntimeRef + localEngineState='ready' in auto mode.
      expect(startSpy).toHaveBeenCalled()
      expect(installAndStartSpy).not.toHaveBeenCalled()
      expect(askCalls[0]).toMatchObject({
        text: '帮我看看我的下载文件夹中有哪些文件',
        executionMode: 'auto',
        selfRuntimeRef: 'runtime_mac_self_123',
        localEngineState: 'ready',
      })
      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      const modal = host.querySelector<HTMLElement>('[data-arkme-home-arko-modal="true"]')!
      expect(modal).not.toBeNull()

      // 2. Async desktop workroom finishes and pushes biz_type=9 WorkroomEvent -> Home Modal refreshes and renders full ~/Downloads filenames inline!
      desktopReportArrived = true
      await act(async () => {
        publishThoughtInvalidation({
          accountScope: 'test:10001',
          workroom: { sessionId: 18968, status: 'completed' },
        })
        await new Promise(resolve => setTimeout(resolve, 260))
      })

      expect(arkmeUi.getViewSnapshot().mode).toBe('arko-home')
      expect(modal.querySelector('[data-arkme-workroom-report-inline-full="true"]')).not.toBeNull()
      expect(modal.textContent).toContain('Arkme-3.0.142-arm64.dmg')
      expect(modal.textContent).toContain('2026产品路线图.pdf')
      expect(modal.textContent).toContain('发票报销单.xlsx')
      expect(modal.textContent).not.toContain('内部思考：先执行 ls ~/Downloads')
    } finally {
      delete (window as unknown as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine
      void arkoService
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('isolates multi-turn DSH nodes by report completedAtMillis and excludes reasoning blocks', () => {
    const nodes = [
      {
        node_ref: 'u1',
        kind: 'user' as const,
        anchor_seq: 1,
        ordinal: 0,
        time: 1_000,
        data: {},
        presentation: { version: 1, format: 'message', tone: 'neutral' } as never,
      },
      {
        node_ref: 'a1',
        kind: 'assistant' as const,
        anchor_seq: 2,
        ordinal: 0,
        time: 5_000,
        data: {
          blocks: [
            { kind: 'reasoning', text: 'hidden-r1' },
            { kind: 'text', text: '第一轮：下载文件夹包含 `file1.dmg`' },
          ],
        },
        presentation: { version: 1, format: 'content', tone: 'neutral' } as never,
      },
      {
        node_ref: 'u2',
        kind: 'user' as const,
        anchor_seq: 3,
        ordinal: 0,
        time: 60_000,
        data: {},
        presentation: { version: 1, format: 'message', tone: 'neutral' } as never,
      },
      {
        node_ref: 'a2',
        kind: 'assistant' as const,
        anchor_seq: 4,
        ordinal: 0,
        time: 65_000,
        data: {
          blocks: [{ kind: 'text', text: '第二轮：桌面文件夹包含 `other_turn_very_long_result.pdf`' }],
        },
        presentation: { version: 1, format: 'content', tone: 'neutral' } as never,
      },
    ]
    expect(extractAssistantMarkdownForReportFromDshNodes(nodes, 6_000)).toBe('第一轮：下载文件夹包含 `file1.dmg`')
    expect(extractAssistantMarkdownForReportFromDshNodes(nodes, 66_000)).toBe('第二轮：桌面文件夹包含 `other_turn_very_long_result.pdf`')
  })

  it('does not reuse cached first-turn remote.session.read nodes when a second report card arrives on the same sessionRef, and ignores stale out-of-order workrooms refreshes', async () => {
    let currentNodes = [
      {
        node_ref: 'u1',
        kind: 'user',
        anchor_seq: 1,
        ordinal: 0,
        time: 10_000,
        data: {},
        presentation: { version: 1, format: 'message', tone: 'neutral' },
      },
      {
        node_ref: 'a1',
        kind: 'assistant',
        anchor_seq: 2,
        ordinal: 0,
        time: 11_000,
        data: { blocks: [{ kind: 'text', text: '第一轮下载目录结果：\n- `first_turn_only.dmg`' }] },
        presentation: { version: 1, format: 'content', tone: 'neutral' },
      },
    ]
    let sessionReadCalls = 0
    let resolveSlowRefresh: ((v: unknown) => void) | undefined
    let refreshAttempt = 0

    vi.mocked(callArkme).mockImplementation((method: string) => {
      if (method === 'remote.session.read') {
        sessionReadCalls += 1
        return Promise.resolve({ online: true, complete: true, nodes: currentNodes } as never)
      }
      if (method === 'arko.conversations.list') {
        refreshAttempt += 1
        if (refreshAttempt === 1) {
          return new Promise(resolve => { resolveSlowRefresh = resolve }) as never
        }
        return Promise.resolve({
          items: [{ sessionId: 901, title: '已完成任务', status: 'completed', origin: 'main_spawned', updatedAtMillis: 2_000 }],
          summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 1, unreadFailedCount: 0 },
          hasMore: false,
        } as never)
      }
      if (method === 'remote.sessions.list') return Promise.resolve({ contractVersion: 1, items: [], localRuntimeRef: 'rt_mac_1' } as never)
      if (method === 'remote.desktops.list') return Promise.resolve({ items: [], localRuntimeRef: 'rt_mac_1' } as never)
      return Promise.resolve(undefined as never)
    })

    // 1. Out-of-order refresh protection (`refreshSeq`).
    const pSlow = arkoWorkroomsStore.refresh('test:10001', { silent: true })
    const pFast = arkoWorkroomsStore.refresh('test:10001', { silent: true })
    await pFast
    expect(arkoWorkroomsStore.getSnapshot().cloudItems[0]?.status).toBe('completed')
    resolveSlowRefresh?.({
      items: [{ sessionId: 901, title: '旧运行中快照', status: 'running', origin: 'main_spawned', updatedAtMillis: 1_000 }],
      summary: { runningCount: 1, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 },
      hasMore: false,
    })
    await pSlow
    expect(arkoWorkroomsStore.getSnapshot().cloudItems[0]?.status).toBe('completed')

    // 2. Two report cards on the SAME sessionRef with different completedAtMillis fetch fresh second-turn nodes.
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <ArkoWorkroomReportCardView
            accountScope="test:10001"
            fullMessageText="【电脑端 · 任务】第一轮摘要..."
            card={{
              sourceKind: 'workroom',
              executorKind: 'desktop_dsh',
              workroomId: 'dsh:rt_mac_1:sess_multi_1',
              runtimeRef: 'rt_mac_1',
              sessionRef: 'sess_multi_1',
              desktopName: 'MacBook Pro',
              title: '任务',
              status: 'completed',
              summary: '第一轮摘要...',
              completedAtMillis: 12_000,
              targetDeleted: false,
            }}
          />,
        )
      })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(host.textContent).toContain('first_turn_only.dmg')
      expect(sessionReadCalls).toBe(1)

      currentNodes = [
        ...currentNodes,
        {
          node_ref: 'u2',
          kind: 'user',
          anchor_seq: 3,
          ordinal: 0,
          time: 70_000,
          data: {},
          presentation: { version: 1, format: 'message', tone: 'neutral' },
        },
        {
          node_ref: 'a2',
          kind: 'assistant',
          anchor_seq: 4,
          ordinal: 0,
          time: 72_000,
          data: { blocks: [{ kind: 'text', text: '第二轮桌面目录结果：\n- `second_turn_fresh.pdf`' }] },
          presentation: { version: 1, format: 'content', tone: 'neutral' },
        },
      ]
      await act(async () => {
        root.render(
          <ArkoWorkroomReportCardView
            accountScope="test:10001"
            fullMessageText="【电脑端 · 任务】第二轮摘要..."
            card={{
              sourceKind: 'workroom',
              executorKind: 'desktop_dsh',
              workroomId: 'dsh:rt_mac_1:sess_multi_1',
              runtimeRef: 'rt_mac_1',
              sessionRef: 'sess_multi_1',
              desktopName: 'MacBook Pro',
              title: '任务',
              status: 'completed',
              summary: '第二轮摘要...',
              completedAtMillis: 73_000,
              targetDeleted: false,
            }}
          />,
        )
      })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(sessionReadCalls).toBe(2)
      expect(host.textContent).toContain('second_turn_fresh.pdf')
      expect(host.textContent).not.toContain('first_turn_only.dmg')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
