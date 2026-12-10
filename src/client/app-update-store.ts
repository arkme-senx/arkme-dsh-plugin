// PARITY_SPEC: docs/feature-parity/runtime-inplace-refresh.md
export type ArkmeAppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'failed'

export interface ArkmeAppUpdateSnapshot {
  status: ArkmeAppUpdateStatus
  currentVersion: string
  currentVersionCode: number
  canAutoInstall: boolean
  latestVersion?: string
  latestVersionCode?: number
  releaseNotes?: string
  checkedAtMillis?: number
  noUpdateAvailable?: boolean
  error?: string
  failureStage?: 'check' | 'download' | 'install'
  downloadedBytes?: number
  totalBytes?: number
}

export interface ArkmeAppUpdateStoreSnapshot {
  status?: ArkmeAppUpdateSnapshot
  runtime?: ArkmeRuntimeUpdateSnapshot
  error: string
}

export interface ArkmeRuntimeUpdateSnapshot {
  schemaVersion: 1
  messageId: string
  kind: 'installing' | 'installed' | 'refreshing' | 'failed'
  visible: boolean
  activationMode?: 'restart' | 'refresh'
  detail?: string
}

export function hasPendingDesktopUpdate(snapshot: ArkmeAppUpdateStoreSnapshot): boolean {
  // Dismissal hides the notice, not the pending runtime update.
  return hasPendingAppUpdate(snapshot.status) || snapshot.runtime !== undefined
}

// Match the desktop notice eligibility; closing it only changes expanded,
// so the sidebar entry remains available throughout the pending update.
export function hasPendingAppUpdate(state: ArkmeAppUpdateSnapshot | undefined): boolean {
  return state !== undefined && !!state.latestVersion?.trim()
    && typeof state.latestVersionCode === 'number' && state.latestVersionCode > state.currentVersionCode
    && ['available', 'downloading', 'downloaded', 'installing', 'failed'].includes(state.status)
}

interface ArkmeDesktopUpdateBridge {
  status: () => Promise<ArkmeAppUpdateSnapshot | null>
  onChanged: (listener: (state: ArkmeAppUpdateSnapshot | null) => void) => () => void
  open: () => Promise<boolean>
}

export type ArkmeRuntimePageStateStatus = 'ready' | 'loading' | 'error'

export interface ArkmeRuntimePageState {
  status: ArkmeRuntimePageStateStatus
  directRecordingBusy: boolean
  pendingLocalRecordings: boolean
}

export type ArkmeRuntimeRefreshGuardReason =
  | 'recording-busy'
  | 'pending-recordings'
  | 'journal-loading'
  | 'journal-error'

export type ArkmeRuntimeRefreshGuardResult =
  | { ok: true }
  | { ok: false; reason: ArkmeRuntimeRefreshGuardReason }

export type ArkmeRuntimeRefreshGuardHandler = (
  action: 'acquire' | 'release',
) => ArkmeRuntimeRefreshGuardResult

interface ArkmeDesktopScope {
  arkmeDesktop?: {
    appUpdateUi?: boolean
    update?: ArkmeDesktopUpdateBridge
    runtimeUpdate?: {
      snapshot: () => Promise<ArkmeRuntimeUpdateSnapshot | null>
      onChanged: (listener: (state: ArkmeRuntimeUpdateSnapshot | null) => void) => () => void
      open: (messageId: string) => Promise<boolean>
      reportPageState?: (state: ArkmeRuntimePageState) => void
      onRefreshGuard?: (handler: ArkmeRuntimeRefreshGuardHandler) => () => void
    }
  }
}

export type ArkmeRuntimeUnauthenticatedState = 'loading' | 'ready' | 'pending' | 'error'

let activeRefreshGuardHandler: ArkmeRuntimeRefreshGuardHandler | undefined
let unauthenticatedShellState: ArkmeRuntimeUnauthenticatedState = 'loading'
let desktopRuntimeRefreshGuardHeld = false
let desktopRuntimeRefreshing = false
let installedRefreshGuardBridge: (() => void) | undefined

export function isDesktopRuntimeRefreshFrozen(): boolean {
  return desktopRuntimeRefreshGuardHeld || desktopRuntimeRefreshing
}

export function setDesktopRuntimeUnauthenticatedState(state: ArkmeRuntimeUnauthenticatedState): void {
  unauthenticatedShellState = state
}

export function setDesktopRuntimeUnauthenticatedReady(ready: boolean): void {
  unauthenticatedShellState = ready ? 'ready' : 'loading'
}

export function reportDesktopRuntimePageState(state: ArkmeRuntimePageState): void {
  const report = (globalThis as unknown as ArkmeDesktopScope).arkmeDesktop?.runtimeUpdate?.reportPageState
  if (typeof report !== 'function') return
  try {
    const status: ArkmeRuntimePageStateStatus = state.status === 'error'
      ? 'error'
      : state.status === 'loading'
        ? 'loading'
        : 'ready'
    report({
      status,
      directRecordingBusy: state.directRecordingBusy === true,
      pendingLocalRecordings: state.pendingLocalRecordings === true,
    })
  } catch { /* Ignore optional host bridge errors during teardown. */ }
}

export function registerDesktopRuntimeRefreshGuardHandler(
  handler: ArkmeRuntimeRefreshGuardHandler,
): () => void {
  activeRefreshGuardHandler = handler
  // Preserve transaction-level freeze (desktopRuntimeRefreshGuardHeld) across
  // login-to-workspace handoffs even while the newly mounted store is still loading
  // IndexedDB; only an explicit 'release' from main process clears the freeze (F3).
  if (desktopRuntimeRefreshGuardHeld) {
    try { handler('acquire') } catch { /* ignore */ }
  }
  return () => {
    if (activeRefreshGuardHandler === handler) {
      activeRefreshGuardHandler = undefined
    }
  }
}

export function installDesktopRuntimeRefreshBridge(): () => void {
  if (installedRefreshGuardBridge !== undefined) return installedRefreshGuardBridge
  const runtimeUpdate = (globalThis as unknown as ArkmeDesktopScope).arkmeDesktop?.runtimeUpdate
  const onRefreshGuard = runtimeUpdate?.onRefreshGuard
  let unsubscribe: (() => void) | undefined
  let unsubscribeRuntime: (() => void) | undefined
  if (typeof onRefreshGuard === 'function') {
    try {
      unsubscribe = onRefreshGuard(action => {
        if (action === 'release') {
          desktopRuntimeRefreshGuardHeld = false
          if (activeRefreshGuardHandler !== undefined) {
            try { return activeRefreshGuardHandler('release') } catch { return { ok: true } }
          }
          return { ok: true }
        }
        if (activeRefreshGuardHandler !== undefined) {
          const result = activeRefreshGuardHandler('acquire')
          if (result.ok) desktopRuntimeRefreshGuardHeld = true
          return result
        }
        // Fail closed while workspace is hydrating or when cross-account IndexedDB
        // check found pending recordings or failed to open IndexedDB.
        if (unauthenticatedShellState === 'ready') {
          desktopRuntimeRefreshGuardHeld = true
          return { ok: true }
        }
        if (unauthenticatedShellState === 'pending') {
          return { ok: false, reason: 'pending-recordings' }
        }
        if (unauthenticatedShellState === 'error') {
          return { ok: false, reason: 'journal-error' }
        }
        return { ok: false, reason: 'journal-loading' }
      })
    } catch { /* ignore */ }
  }
  const runtimeBridge = runtimeUpdateBridge()
  let runtimeRevision = 0
  if (runtimeBridge !== undefined) {
    try {
      unsubscribeRuntime = runtimeBridge.onChanged(runtime => {
        runtimeRevision += 1
        desktopRuntimeRefreshing = runtime?.kind === 'refreshing'
      })
      const initialRevision = runtimeRevision
      void runtimeBridge.snapshot().then(runtime => {
        if (installedRefreshGuardBridge === teardown && runtimeRevision === initialRevision) {
          desktopRuntimeRefreshing = runtime?.kind === 'refreshing'
        }
      }).catch(() => undefined)
    } catch { /* ignore */ }
  }
  const teardown = () => {
    unsubscribe?.()
    unsubscribe = undefined
    unsubscribeRuntime?.()
    unsubscribeRuntime = undefined
    unauthenticatedShellState = 'loading'
    desktopRuntimeRefreshGuardHeld = false
    desktopRuntimeRefreshing = false
    if (installedRefreshGuardBridge === teardown) {
      installedRefreshGuardBridge = undefined
    }
  }
  installedRefreshGuardBridge = teardown
  return teardown
}

function runtimeUpdateBridge(): NonNullable<NonNullable<ArkmeDesktopScope['arkmeDesktop']>['runtimeUpdate']> | undefined {
  const bridge = (globalThis as unknown as ArkmeDesktopScope).arkmeDesktop?.runtimeUpdate
  return bridge !== undefined && typeof bridge.snapshot === 'function'
    && typeof bridge.onChanged === 'function' && typeof bridge.open === 'function' ? bridge : undefined
}

function updateBridge(): ArkmeDesktopUpdateBridge | undefined {
  const desktop = (globalThis as unknown as ArkmeDesktopScope).arkmeDesktop
  if (desktop?.appUpdateUi !== true) return undefined
  const update = desktop.update
  return update !== undefined
    && typeof update.status === 'function'
    && typeof update.onChanged === 'function'
    && typeof update.open === 'function'
    ? update
    : undefined
}

export class ArkmeAppUpdateStore {
  private readonly listeners = new Set<() => void>()
  private snapshot: ArkmeAppUpdateStoreSnapshot = { error: '' }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): ArkmeAppUpdateStoreSnapshot => this.snapshot

  start(): () => void {
    const bridge = updateBridge()
    if (bridge === undefined) {
      this.setSnapshot({ error: '请升级 Arkme 客户端' })
      return () => undefined
    }

    let active = true
    const runtimeBridge = runtimeUpdateBridge()
    let runtimeRevision = 0
    const acceptRuntime = (runtime: ArkmeRuntimeUpdateSnapshot | null) => {
      const { runtime: _old, ...previous } = this.snapshot
      this.setSnapshot({ ...previous, ...(runtime === null ? {} : { runtime }) })
    }
    const stopRuntime = runtimeBridge?.onChanged(runtime => {
      if (!active) return
      runtimeRevision += 1
      acceptRuntime(runtime)
    })
    const initialRuntimeRevision = runtimeRevision
    if (runtimeBridge === undefined) acceptRuntime(null)
    else void runtimeBridge.snapshot().then(runtime => {
      if (active && runtimeRevision === initialRuntimeRevision) acceptRuntime(runtime)
    }).catch(() => { /* Keep app updates and any newer runtime event usable. */ })
    let changeRevision = 0
    const initialRevision = changeRevision
    const unsubscribe = bridge.onChanged(status => {
      if (!active) return
      changeRevision += 1
      this.acceptAppStatus(status)
    })
    void bridge.status().then(status => {
      if (!active || changeRevision !== initialRevision) return
      this.acceptAppStatus(status)
    }).catch(error => {
      if (!active || changeRevision !== initialRevision) return
      this.setSnapshot({ ...this.snapshot, error: error instanceof Error ? error.message : String(error) })
    })

    return () => {
      if (!active) return
      active = false
      unsubscribe()
      stopRuntime?.()
    }
  }

  async open(): Promise<boolean> {
    const bridge = updateBridge()
    if (bridge === undefined) {
      this.setSnapshot({ ...this.snapshot, error: '请升级 Arkme 客户端' })
      return false
    }
    try {
      const runtime = this.snapshot.runtime
      const runtimeBridge = runtimeUpdateBridge()
      const opened = !hasPendingAppUpdate(this.snapshot.status) && runtime !== undefined && runtimeBridge !== undefined
        ? await runtimeBridge.open(runtime.messageId)
        : await bridge.open()
      this.setSnapshot({ ...this.snapshot, error: opened ? '' : '无法打开 APP 更新' })
      return opened
    } catch (error) {
      this.setSnapshot({ ...this.snapshot, error: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  private acceptAppStatus(status: ArkmeAppUpdateSnapshot | null): void {
    const { status: _old, ...previous } = this.snapshot
    this.setSnapshot({ ...previous, ...(status === null ? {} : { status }), error: '' })
  }

  private setSnapshot(snapshot: ArkmeAppUpdateStoreSnapshot): void {
    this.snapshot = snapshot
    for (const listener of [...this.listeners]) listener()
  }
}

export const arkmeAppUpdateStore = new ArkmeAppUpdateStore()
