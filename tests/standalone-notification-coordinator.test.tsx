// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StandaloneChunkErrorBoundary } from '../src/client/StandaloneChunkErrorBoundary.js'
import { ArkmeDesktopNotificationRuntime } from '../src/client/desktop-notification-runtime.js'
import { ArkmeNotificationActivationStore } from '../src/client/notification-activation-store.js'
import { createStandaloneNotificationCoordinator } from '../src/client/standalone-notification-coordinator.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeSourceItem } from '../src/types.js'

type HostChatActivation = {
  kind: 'chat-source'
  activationId: string
  sourceRef: string
  sourceKey?: string
}

type HostWorkBuddyActivation = {
  kind: 'workbuddy-grant'
  activationId: string
  accountScope: string
  grantId: string
}

type HostActivation = HostChatActivation | HostWorkBuddyActivation

/** Mirrors arkme-dsh-client's DesktopNotificationCoordinator V2 consumer semantics. */
function createHostV2Harness(initialPending: HostActivation[]) {
  let activeConsumerId: string | undefined
  let nextConsumerSeq = 0
  let listener: ((activation: HostActivation) => void) | undefined
  const pending = [...initialPending]
  const rejectedCompletions: string[] = []
  const acceptedCompletions: Array<{ id: string; outcome: string }> = []
  const replayedIds: string[] = []

  const replay = () => {
    if (!activeConsumerId || !listener) return
    for (const item of [...pending]) {
      replayedIds.push(item.activationId)
      listener(item)
    }
  }

  const push = (activation: HostActivation) => {
    pending.push(activation)
    if (activeConsumerId && listener) {
      replayedIds.push(activation.activationId)
      listener(activation)
    }
  }

  const bridge = {
    version: 2 as const,
    onActivationV2(cb: (activation: HostActivation) => void) {
      const consumerId = `consumer-${++nextConsumerSeq}`
      activeConsumerId = consumerId
      listener = cb
      replay()
      return () => {
        if (activeConsumerId === consumerId) {
          activeConsumerId = undefined
          listener = undefined
        }
      }
    },
    async completeActivationV2(activationId: string, outcome: string) {
      if (!activeConsumerId) {
        rejectedCompletions.push(activationId)
        return false
      }
      const idx = pending.findIndex(item => item.activationId === activationId)
      if (idx < 0) return false
      pending.splice(idx, 1)
      acceptedCompletions.push({ id: activationId, outcome })
      return true
    },
  }

  return { bridge, pending, rejectedCompletions, acceptedCompletions, replayedIds, push, getActiveConsumerId: () => activeConsumerId }
}

const poisonedSource: ArkmeSourceItem = {
  sourceRef: 'src-poison',
  sourceKey: 'chat:poison',
  kind: 'group_chat',
  displayName: '崩溃会话',
  activeAtMillis: 1,
  unreadCount: 0,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sessionStorage.clear()
  localStorage.clear()
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 77 })
  arkmeUi.showArkoHome()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('completes host V2 notification while consumer stays registered outside the error boundary, preventing replay after reload', async () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const harness = createHostV2Harness([{
    kind: 'chat-source',
    activationId: 'act-v2-crash',
    sourceRef: poisonedSource.sourceRef,
    sourceKey: poisonedSource.sourceKey,
  }])
  const runtime = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never)
  const activationStore = new ArkmeNotificationActivationStore()
  const commitSpy = vi.fn((source: ArkmeSourceItem) => { arkmeUi.activateNotificationSource(source) })
  const coordinator = createStandaloneNotificationCoordinator({
    loadWorkspace: async () => ({
      resolveStandaloneNotificationSource: async () => ({ source: poisonedSource, lookup: 'cache' }),
      commitResolvedNotificationSource: commitSpy,
    }),
    notifications: runtime,
    activationStore,
    ui: arkmeUi,
  })

  const stop = coordinator.start()
  const stopReady = coordinator.markWorkspaceReady()
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(activationStore.getSnapshot().activationId).toBe('act-v2-crash')
  expect(harness.pending).toHaveLength(1)

  function CrashingWorkspace() {
    throw new Error('render crash after notification open')
  }

  // Error boundary unmounts the workspace child, but coordinator stays active outside it.
  stopReady()
  await act(async () => {
    root.render(
      <StandaloneChunkErrorBoundary
        locale="zh"
        enableHomeRecovery
        onRecoverHomeAction={coordinator.enterCrashRecovery}
        onRecoverHome={() => undefined}
      >
        <CrashingWorkspace />
      </StandaloneChunkErrorBoundary>,
    )
  })
  expect(harness.getActiveConsumerId()).toBe('consumer-1')

  const recoverBtn = host.querySelector<HTMLButtonElement>('[data-arkme-workspace-recover-home="true"]')!
  await act(async () => {
    recoverBtn.click()
    await Promise.resolve()
    await Promise.resolve()
  })

  expect(harness.rejectedCompletions).toEqual([])
  expect(harness.acceptedCompletions).toEqual([{ id: 'act-v2-crash', outcome: 'failed' }])
  expect(harness.pending).toHaveLength(0)
  expect(arkmeUi.getSnapshot().mode).toBe('arko-home')

  // Simulate full reload registering a brand-new host V2 consumer: old notification must NOT replay.
  stop()
  const reloadedRuntime = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never)
  const reloadedHandler = vi.fn()
  const stopReloaded = reloadedRuntime.onActivated(reloadedHandler)
  try {
    expect(reloadedHandler).not.toHaveBeenCalled()
    expect(harness.replayedIds).toEqual(['act-v2-crash'])
  } finally {
    stopReloaded()
    consoleErrorSpy.mockRestore()
  }
})

it('aborts in-flight resolution on recoverToHome and drops late results even if AbortSignal is ignored', async () => {
  const harness = createHostV2Harness([{
    kind: 'chat-source',
    activationId: 'act-inflight',
    sourceRef: poisonedSource.sourceRef,
    sourceKey: poisonedSource.sourceKey,
  }])
  const runtime = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never)
  const activationStore = new ArkmeNotificationActivationStore()
  const commitSpy = vi.fn((source: ArkmeSourceItem) => { arkmeUi.activateNotificationSource(source) })
  let capturedSignal: AbortSignal | undefined
  let resolveLate!: (value: { source?: ArkmeSourceItem; lookup: 'page' }) => void

  const coordinator = createStandaloneNotificationCoordinator({
    loadWorkspace: async () => ({
      resolveStandaloneNotificationSource: (_activation, signal) => {
        capturedSignal = signal
        return new Promise(resolve => { resolveLate = resolve })
      },
      commitResolvedNotificationSource: commitSpy,
    }),
    notifications: runtime,
    activationStore,
    ui: arkmeUi,
  })

  const stop = coordinator.start()
  const stopReady = coordinator.markWorkspaceReady()
  try {
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(capturedSignal?.aborted).toBe(false)

    // Sidebar triggers recoverToHome while source lookup is still in flight.
    await coordinator.recoverToHome()
    expect(capturedSignal?.aborted).toBe(true)
    expect(harness.acceptedCompletions).toEqual([{ id: 'act-inflight', outcome: 'failed' }])
    expect(harness.pending).toHaveLength(0)

    // Late resolution ignoring AbortSignal must NOT re-open the crashed conversation.
    resolveLate({ source: poisonedSource, lookup: 'page' })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(commitSpy).not.toHaveBeenCalled()
    expect(activationStore.getSnapshot().source).toBeUndefined()
    expect(arkmeUi.getSnapshot().mode).toBe('arko-home')
  } finally {
    stopReady()
    stop()
  }
})

it('rejects late chat notifications arriving during crash-loop fallback on both Reload and Recover Home', async () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const loadWorkspace = vi.fn(async () => ({
    resolveStandaloneNotificationSource: async () => ({ source: poisonedSource, lookup: 'cache' as const }),
    commitResolvedNotificationSource: vi.fn(),
  }))
  for (const buttonSelector of ['button', '[data-arkme-workspace-recover-home="true"]'] as const) {
    sessionStorage.clear()
    loadWorkspace.mockClear()
    const harness = createHostV2Harness([])
    const runtime = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never)
    const activationStore = new ArkmeNotificationActivationStore()
    const coordinator = createStandaloneNotificationCoordinator({
      loadWorkspace,
      notifications: runtime,
      activationStore,
      ui: arkmeUi,
    })
    const stop = coordinator.start()
    function CrashingWorkspace() { throw new Error('repeat crash') }

    // First crash sets attempt count = 1, second crash enters crash-loop and calls enterCrashRecovery().
    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary key={`first-${buttonSelector}`} locale="zh" enableHomeRecovery onRecoverHomeAction={coordinator.enterCrashRecovery} onReload={() => undefined}>
          <CrashingWorkspace />
        </StandaloneChunkErrorBoundary>,
      )
    })
    await act(async () => {
      root.render(
        <StandaloneChunkErrorBoundary key={`second-${buttonSelector}`} locale="zh" enableHomeRecovery onRecoverHomeAction={coordinator.enterCrashRecovery} onReload={() => undefined}>
          <CrashingWorkspace />
        </StandaloneChunkErrorBoundary>,
      )
    })
    expect(host.querySelector('[data-arkme-crash-loop="true"]')).not.toBeNull()

    // Late notification arrives while the user sits on the crash-loop fallback screen.
    harness.push({
      kind: 'chat-source',
      activationId: `act-late-${buttonSelector}`,
      sourceRef: poisonedSource.sourceRef,
      sourceKey: poisonedSource.sourceKey,
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(loadWorkspace).not.toHaveBeenCalled()
    expect(activationStore.getSnapshot().source).toBeUndefined()

    const btn = host.querySelector<HTMLButtonElement>(buttonSelector)!
    await act(async () => { btn.click(); await Promise.resolve(); await Promise.resolve() })
    expect(harness.acceptedCompletions).toEqual([{ id: `act-late-${buttonSelector}`, outcome: 'failed' }])
    expect(harness.pending).toHaveLength(0)

    stop()
    const reloaded = vi.fn()
    const stopReloaded = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never).onActivated(reloaded)
    stopReloaded()
    expect(reloaded).not.toHaveBeenCalled()
  }
  consoleErrorSpy.mockRestore()
})

it('buffers WorkBuddy and chat notifications until workspace is ready and validates account scope on flush', async () => {
  const harness = createHostV2Harness([
    { kind: 'chat-source', activationId: 'act-chat-boot', sourceRef: poisonedSource.sourceRef, sourceKey: poisonedSource.sourceKey },
    { kind: 'workbuddy-grant', activationId: 'act-wb-boot', accountScope: 'prod:77', grantId: 'grant-1' },
  ])
  const runtime = new ArkmeDesktopNotificationRuntime(() => harness.bridge as never)
  const loadWorkspace = vi.fn(async () => ({
    resolveStandaloneNotificationSource: async () => ({ source: poisonedSource, lookup: 'cache' as const }),
    commitResolvedNotificationSource: vi.fn(),
  }))
  const dispatched: Array<{ accountScope: string; grantId: string }> = []
  const coordinator = createStandaloneNotificationCoordinator({
    loadWorkspace,
    notifications: runtime,
    activationStore: new ArkmeNotificationActivationStore(),
    ui: arkmeUi,
    dispatchEvent: event => {
      dispatched.push((event as CustomEvent<{ accountScope: string; grantId: string }>).detail)
      return true
    },
  })

  const stop = coordinator.start()
  try {
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(loadWorkspace).not.toHaveBeenCalled()
    expect(dispatched).toEqual([])
    expect(harness.acceptedCompletions).toEqual([])
    expect(harness.pending).toHaveLength(2)

    const stopReady = coordinator.markWorkspaceReady()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(loadWorkspace).toHaveBeenCalledTimes(1)
    expect(dispatched).toEqual([{ accountScope: 'prod:77', grantId: 'grant-1' }])
    expect(harness.acceptedCompletions).toEqual([{ id: 'act-wb-boot', outcome: 'resolved' }])
    stopReady()
  } finally {
    stop()
  }

  // Account switch while waiting for workspace mount must NOT open old account's grant.
  const switchHarness = createHostV2Harness([
    { kind: 'workbuddy-grant', activationId: 'act-wb-stale', accountScope: 'prod:77', grantId: 'grant-old' },
  ])
  const switchDispatched: unknown[] = []
  const switchCoordinator = createStandaloneNotificationCoordinator({
    loadWorkspace,
    notifications: new ArkmeDesktopNotificationRuntime(() => switchHarness.bridge as never),
    activationStore: new ArkmeNotificationActivationStore(),
    ui: arkmeUi,
    dispatchEvent: event => { switchDispatched.push(event); return true },
  })
  const stopSwitch = switchCoordinator.start()
  try {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 88 })
    const stopSwitchReady = switchCoordinator.markWorkspaceReady()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(switchDispatched).toEqual([])
    expect(switchHarness.acceptedCompletions).toEqual([{ id: 'act-wb-stale', outcome: 'not-found' }])
    stopSwitchReady()
  } finally {
    stopSwitch()
  }
})
