// PARITY_SPEC: docs/feature-parity/on-demand-harness-install.md
import { arkmeAuthStore } from './auth-store.js'
import {
  getDesktopDshEngineState,
  startDesktopDshEngine,
  subscribeDesktopDshEngineState,
  type DesktopDshEngineState,
} from './desktop-engine-store.js'
import { HARNESS_ATTACHMENT_DRAFT_KEY, type HarnessDraftWindow } from './harness-attachment-draft.js'
import { HARNESS_NATIVE_OPEN, type NativeSessionRequest } from './harness-native-navigation.js'
import { tr } from './locale.js'
import { decodeScreenshotBase64, nativeScreenshotBridge, type ScreenshotAskRequest } from './native-screenshot.js'
import { arkmeUi } from './ui-controller.js'

export interface PendingScreenshotAskDsh {
  readonly operationId: string
  readonly file: File
  readonly fileName: string
  readonly userId: number
  readonly environment: string
}

class PendingScreenshotAskDshStore {
  private current: PendingScreenshotAskDsh | undefined
  private readonly listeners = new Set<() => void>()

  getSnapshot = (): PendingScreenshotAskDsh | undefined => this.current

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  set(next: PendingScreenshotAskDsh): void {
    this.current = next
    for (const listener of this.listeners) listener()
  }

  clear(): void {
    if (this.current === undefined) return
    this.current = undefined
    for (const listener of this.listeners) listener()
  }
}

export const pendingScreenshotAskDshStore = new PendingScreenshotAskDshStore()

function findActiveHarnessDraftBridge(userId: number): {
  surface: HTMLElement
  frame: HTMLIFrameElement
  bridge: NonNullable<HarnessDraftWindow[typeof HARNESS_ATTACHMENT_DRAFT_KEY]>
} | undefined {
  const surface = [...document.querySelectorAll<HTMLElement>('[data-arkme-owned="deepseek-harness-surface"]:not([data-arkme-active="false"])')]
    .find(element => element.getAttribute('data-arkme-account-id') === String(userId))
  const frame = surface?.querySelector('iframe') ?? undefined
  const bridge = (frame?.contentWindow as HarnessDraftWindow | null)?.[HARNESS_ATTACHMENT_DRAFT_KEY]
  if (!surface || !frame || !bridge) return undefined
  return { surface, frame, bridge }
}

function focusHarnessComposer(frame: HTMLIFrameElement): void {
  arkmeUi.showHarness()
  requestAnimationFrame(() => {
    frame.contentWindow?.focus()
    frame.contentDocument?.querySelector<HTMLElement>('[data-composer-card] [contenteditable="true"][role="textbox"], [data-composer-card] textarea:not(:disabled)')?.focus({ preventScroll: true })
  })
}

function clearActiveRemoteSession(userId: number, environment: string): void {
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  const detail: NativeSessionRequest = {
    runtimeRef: '',
    sessionRef: '',
    accountId: String(userId),
    accountScope: `${environment}:${String(userId)}`,
  }
  document.dispatchEvent(new CustomEvent(HARNESS_NATIVE_OPEN, { detail }))
}

function isEngineWaitingForAction(engine: DesktopDshEngineState): boolean {
  return engine.upright && (
    engine.status === 'not-installed'
    || engine.status === 'downloading'
    || engine.status === 'installing'
    || engine.status === 'failed'
  )
}

async function waitForHarnessDraftBridge(options: {
  userId: number
  signal: AbortSignal
  sameAccount: () => boolean
  timeoutMs: number
  abortOnEngineActionRequired: boolean
}): Promise<
  | { kind: 'ready'; surface: HTMLElement; frame: HTMLIFrameElement; bridge: NonNullable<HarnessDraftWindow[typeof HARNESS_ATTACHMENT_DRAFT_KEY]> }
  | { kind: 'action-required'; engine: DesktopDshEngineState }
  | { kind: 'timeout' }
> {
  const existing = findActiveHarnessDraftBridge(options.userId)
  if (existing) return { kind: 'ready', ...existing }
  return await new Promise(resolve => {
    let settled = false
    const finish = (result:
      | { kind: 'ready'; surface: HTMLElement; frame: HTMLIFrameElement; bridge: NonNullable<HarnessDraftWindow[typeof HARNESS_ATTACHMENT_DRAFT_KEY]> }
      | { kind: 'action-required'; engine: DesktopDshEngineState }
      | { kind: 'timeout' }) => {
      if (settled) return
      settled = true
      clearInterval(poll)
      clearTimeout(timer)
      stopEngine()
      options.signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const check = () => {
      if (options.signal.aborted || !options.sameAccount()) {
        finish({ kind: 'timeout' })
        return
      }
      const found = findActiveHarnessDraftBridge(options.userId)
      if (found) {
        finish({ kind: 'ready', ...found })
        return
      }
      if (options.abortOnEngineActionRequired) {
        const engine = getDesktopDshEngineState()
        if (isEngineWaitingForAction(engine)) {
          finish({ kind: 'action-required', engine })
        }
      }
    }
    const onAbort = () => { finish({ kind: 'timeout' }) }
    options.signal.addEventListener('abort', onAbort, { once: true })
    const stopEngine = subscribeDesktopDshEngineState(() => { check() })
    const poll = setInterval(check, 120)
    const timer = setTimeout(() => { finish({ kind: 'timeout' }) }, options.timeoutMs)
    check()
  })
}

/** Runs only in the main window, where the existing DSH attachment draft bridge lives. */
export function bindScreenshotAskDsh(): () => void {
  const native = nativeScreenshotBridge()
  if (!native?.onAskDsh || !native.askDshResult || !native.onAskDshCancel || !native.onAskDshActivate) return () => {}
  const pending = new Map<string, { controller: AbortController; dispose(): void; activate?: () => void }>()
  let resumeController: AbortController | undefined

  const cancelResume = () => {
    resumeController?.abort()
    resumeController = undefined
  }

  const tryDeliverPendingScreenshot = async () => {
    const saved = pendingScreenshotAskDshStore.getSnapshot()
    if (!saved) return
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated' || auth.userId !== saved.userId || auth.environment !== saved.environment) {
      pendingScreenshotAskDshStore.clear()
      return
    }
    const engine = getDesktopDshEngineState()
    if (engine.upright && engine.status !== 'ready') return
    cancelResume()
    const controller = new AbortController()
    resumeController = controller
    const sameSavedAccount = () => {
      const current = arkmeAuthStore.getSnapshot().auth
      return current?.status === 'authenticated'
        && current.userId === saved.userId
        && current.environment === saved.environment
        && pendingScreenshotAskDshStore.getSnapshot() === saved
    }
    try {
      const awaited = await waitForHarnessDraftBridge({
        userId: saved.userId,
        signal: controller.signal,
        sameAccount: sameSavedAccount,
        timeoutMs: 20_000,
        abortOnEngineActionRequired: true,
      })
      if (awaited.kind !== 'ready' || controller.signal.aborted || !sameSavedAccount()) return
      await awaited.bridge.prepare({
        operationId: saved.operationId,
        files: [saved.file],
        signal: controller.signal,
        progress: () => {},
      })
      if (controller.signal.aborted || !sameSavedAccount()) return
      pendingScreenshotAskDshStore.clear()
      clearActiveRemoteSession(saved.userId, saved.environment)
      focusHarnessComposer(awaited.frame)
    } catch {
      // Keep the saved screenshot if the engine restarted before draft handoff completed.
    } finally {
      if (resumeController === controller) resumeController = undefined
    }
  }

  let stopPendingAuth: (() => void) | undefined
  let stopPendingEngine: (() => void) | undefined

  const detachPendingWatchers = () => {
    stopPendingAuth?.()
    stopPendingAuth = undefined
    stopPendingEngine?.()
    stopPendingEngine = undefined
  }

  const ensurePendingWatchers = () => {
    if (!stopPendingAuth) {
      stopPendingAuth = arkmeAuthStore.subscribe(() => {
        const saved = pendingScreenshotAskDshStore.getSnapshot()
        if (!saved) {
          detachPendingWatchers()
          return
        }
        const current = arkmeAuthStore.getSnapshot().auth
        if (current?.status !== 'authenticated' || current.userId !== saved.userId || current.environment !== saved.environment) {
          cancelResume()
          pendingScreenshotAskDshStore.clear()
        }
      })
    }
    if (!stopPendingEngine) {
      stopPendingEngine = subscribeDesktopDshEngineState(next => {
        if (!next.upright || next.status === 'ready') {
          void tryDeliverPendingScreenshot()
        }
      })
    }
  }

  const stopPendingStore = pendingScreenshotAskDshStore.subscribe(() => {
    if (pendingScreenshotAskDshStore.getSnapshot() !== undefined) {
      ensurePendingWatchers()
      void tryDeliverPendingScreenshot()
    } else {
      cancelResume()
      detachPendingWatchers()
    }
  })
  if (pendingScreenshotAskDshStore.getSnapshot() !== undefined) {
    ensurePendingWatchers()
  }

  const cancel = ({ requestId }: { requestId: string }) => {
    const entry = pending.get(requestId)
    entry?.controller.abort(); entry?.dispose()
  }
  const run = async (request: ScreenshotAskRequest) => {
    if (pending.has(request.requestId)) return
    const controller = new AbortController()
    const signal = controller.signal
    let stopAuth = () => {}
    const timer = setTimeout(() => cancel(request), 180_000)
    const entry: { controller: AbortController; dispose(): void; activate?: () => void } = {
      controller,
      dispose() { clearTimeout(timer); stopAuth(); pending.delete(request.requestId) },
    }
    pending.set(request.requestId, entry)
    try {
      const auth = { ...arkmeAuthStore.getSnapshot().auth }
      if (auth?.status !== 'authenticated' || !auth.userId || !auth.environment) throw new Error(tr('请先登录'))
      const userId = auth.userId
      const environment = auth.environment
      const file = new File([decodeScreenshotBase64(request.contentBase64)], request.fileName, { type: 'image/png' })
      const sameAuthAccount = () => {
        const current = arkmeAuthStore.getSnapshot().auth
        return current?.status === auth.status && current?.userId === userId && current?.environment === environment
      }
      stopAuth = arkmeAuthStore.subscribe(() => { if (!sameAuthAccount()) cancel(request) })

      let resolved = findActiveHarnessDraftBridge(userId)
      if (!resolved) {
        const engine = getDesktopDshEngineState()
        if (engine.runtimeMode === 'web') {
          throw new Error(tr('桌面截图问 DSH 需要使用即我桌面端'))
        }
        if (engine.upright && (engine.status === 'idle' || engine.status === 'starting')) {
          if (engine.status === 'idle') {
            void startDesktopDshEngine()
          }
          const awaited = await waitForHarnessDraftBridge({
            userId,
            signal,
            sameAccount: sameAuthAccount,
            timeoutMs: 90_000,
            abortOnEngineActionRequired: true,
          })
          signal.throwIfAborted()
          if (!sameAuthAccount()) throw new Error(tr('账号已切换，请重试'))
          if (awaited.kind === 'ready') {
            resolved = awaited
          } else if (awaited.kind === 'timeout') {
            throw new Error(tr('本机电脑引擎（DeepSeek Harness）启动超时，请切换到工作台查看状态后重试'))
          }
        }
      }

      if (!resolved) {
        const engine = getDesktopDshEngineState()
        if (!engine.upright) {
          throw new Error(tr('DSH 对话界面尚未就绪，请稍后重试'))
        }
        if (isEngineWaitingForAction(engine)) {
          // Preserve the captured screenshot and guide the user directly to the
          // unified Harness panel (intro card / progress / install retry / safe-mode repair).
          pendingScreenshotAskDshStore.set({
            operationId: request.operationId,
            file,
            fileName: request.fileName,
            userId,
            environment,
          })
          entry.activate = () => {
            if (signal.aborted || !sameAuthAccount()) return
            clearActiveRemoteSession(userId, environment)
            arkmeUi.showHarness()
          }
          if (!await native.askDshResult!({ requestId: request.requestId, ok: true })) {
            pendingScreenshotAskDshStore.clear()
            cancel(request)
          }
          return
        }
        const awaited = await waitForHarnessDraftBridge({
          userId,
          signal,
          sameAccount: sameAuthAccount,
          timeoutMs: 5_000,
          abortOnEngineActionRequired: true,
        })
        signal.throwIfAborted()
        if (!sameAuthAccount()) throw new Error(tr('账号已切换，请重试'))
        if (awaited.kind === 'ready') {
          resolved = awaited
        } else if (awaited.kind === 'action-required') {
          pendingScreenshotAskDshStore.set({
            operationId: request.operationId,
            file,
            fileName: request.fileName,
            userId,
            environment,
          })
          entry.activate = () => {
            if (signal.aborted || !sameAuthAccount()) return
            clearActiveRemoteSession(userId, environment)
            arkmeUi.showHarness()
          }
          if (!await native.askDshResult!({ requestId: request.requestId, ok: true })) {
            pendingScreenshotAskDshStore.clear()
            cancel(request)
          }
          return
        } else {
          throw new Error(tr('本机电脑引擎（DSH）界面尚未挂载完成，请稍后重试'))
        }
      }

      const { surface, frame, bridge } = resolved
      const scope = surface.getAttribute('data-arkme-account-scope')
      const sameSurface = () => (
        sameAuthAccount()
        && surface.isConnected
        && surface.getAttribute('data-arkme-account-scope') === scope
      )
      await bridge.prepare({ operationId: request.operationId, files: [file], signal, progress: () => {} })
      signal.throwIfAborted()
      if (!sameSurface()) throw new Error(tr('账号已切换，请重试'))
      pendingScreenshotAskDshStore.clear()
      // Native closes the screenshot editor before allowing the main window to navigate.
      entry.activate = () => {
        if (signal.aborted || !sameSurface()) return
        clearActiveRemoteSession(userId, environment)
        focusHarnessComposer(frame)
      }
      if (!await native.askDshResult!({ requestId: request.requestId, ok: true })) cancel(request)
    } catch (error) {
      if (!signal.aborted) await native.askDshResult!({ requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : tr('附件准备失败，请重试') }).catch(() => {})
      entry.dispose()
    }
  }
  const offRequest = native.onAskDsh(request => { void run(request) })
  const offCancel = native.onAskDshCancel(cancel)
  const offActivate = native.onAskDshActivate(({ requestId }) => {
    const entry = pending.get(requestId)
    try { entry?.activate?.() } finally { entry?.dispose() }
  })
  return () => {
    offRequest()
    offCancel()
    offActivate()
    detachPendingWatchers()
    stopPendingStore()
    cancelResume()
    for (const requestId of pending.keys()) cancel({ requestId })
  }
}
