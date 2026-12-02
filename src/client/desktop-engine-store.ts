// PARITY_SPEC: docs/feature-parity/on-demand-harness-install.md
import { useEffect, useState } from 'react'
import { tr } from './locale.js'

export type DesktopDshEngineStatus =
  | 'not-installed'
  | 'downloading'
  | 'installing'
  | 'idle'
  | 'starting'
  | 'ready'
  | 'failed'
export type ArkmeClientRuntimeMode = 'desktop-upright' | 'desktop-legacy' | 'web'

export interface DesktopDshEngineState {
  readonly upright: boolean
  readonly status: DesktopDshEngineStatus
  readonly installed?: boolean
  readonly lazy: boolean
  readonly warmupScheduled?: boolean
  readonly canConfigureLazy?: boolean
  readonly runtimeMode?: ArkmeClientRuntimeMode
  readonly localDshSupported?: boolean
  readonly installPercent?: number
  readonly installPhase?: 'download' | 'verify' | 'install'
  readonly downloadSizeBytes?: number
  readonly failureStage?: 'install' | 'start'
  readonly url?: string
  readonly error?: string
  readonly quarantinedPackages?: readonly string[]
}

export interface DesktopDshEngineNavigateIntent {
  readonly target: 'harness'
  readonly pendingAction?: 'choose-workspace'
}

export interface ArkmeDesktopEngineBridge {
  getState(): DesktopDshEngineState
  onState(listener: (state: DesktopDshEngineState) => void): () => void
  onNavigate?(listener: (intent: DesktopDshEngineNavigateIntent) => void): () => void
  start(): Promise<void>
  installAndStart?(): Promise<void>
  cancelInstall?(): Promise<void>
  restart(): Promise<void>
  repairSafeMode(): Promise<void>
  setLazy?(lazy: boolean): Promise<DesktopDshEngineState | void>
}

type EngineWindow = Window & {
  arkmeDesktopEngine?: ArkmeDesktopEngineBridge
  __ARKME_WEB_MODE__?: boolean
}

const LEGACY_READY_STATE: DesktopDshEngineState = Object.freeze({
  upright: false,
  status: 'ready',
  installed: true,
  lazy: false,
  runtimeMode: 'desktop-legacy',
  localDshSupported: true,
})

const WEB_MODE_STATE: DesktopDshEngineState = Object.freeze({
  upright: true,
  status: 'idle',
  installed: false,
  lazy: true,
  runtimeMode: 'web',
  localDshSupported: false,
})

export function isArkmeWebRuntimeMode(win: EngineWindow | undefined = typeof window === 'undefined' ? undefined : (window as EngineWindow)): boolean {
  if (!win) return false
  if (win.arkmeDesktopEngine !== undefined) return false
  try {
    if (new URLSearchParams(win.location?.search ?? '').get('arkme-web-mode') === '1') return true
  } catch { /* ignore */ }
  return win.__ARKME_WEB_MODE__ === true && win.arkmeDesktop === undefined
}

export function isDesktopDshEngineInstalled(state: DesktopDshEngineState): boolean {
  if (state.runtimeMode === 'web') return false
  if (typeof state.installed === 'boolean') return state.installed
  if (state.status === 'not-installed' || state.status === 'downloading' || state.status === 'installing') return false
  if (state.status === 'failed' && state.failureStage === 'install') return false
  return true
}

export function formatDshDownloadSize(bytes?: number): string | undefined {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return undefined
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return `${Math.max(1, Math.round(mb))} MB`
}

function normalizeEngineState(
  raw: DesktopDshEngineState,
  bridge?: ArkmeDesktopEngineBridge,
): DesktopDshEngineState {
  const runtimeMode: ArkmeClientRuntimeMode = raw.runtimeMode
    ?? (raw.upright ? 'desktop-upright' : 'desktop-legacy')
  const installed = isDesktopDshEngineInstalled({ ...raw, runtimeMode })
  return {
    ...raw,
    installed,
    runtimeMode,
    localDshSupported: raw.localDshSupported ?? (runtimeMode !== 'web'),
    canConfigureLazy: raw.canConfigureLazy ?? (typeof bridge?.setLazy === 'function'),
  }
}

function readBridge(): ArkmeDesktopEngineBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as EngineWindow).arkmeDesktopEngine
}

export function getDesktopDshEngineState(): DesktopDshEngineState {
  try {
    const bridge = readBridge()
    if (bridge) return normalizeEngineState(bridge.getState(), bridge)
    if (isArkmeWebRuntimeMode()) return WEB_MODE_STATE
    return LEGACY_READY_STATE
  } catch {
    return LEGACY_READY_STATE
  }
}

export function subscribeDesktopDshEngineState(
  listener: (state: DesktopDshEngineState) => void,
): () => void {
  const bridge = readBridge()
  if (!bridge) return () => {}
  return bridge.onState(next => { listener(normalizeEngineState(next, bridge)) })
}

export function subscribeDesktopDshEngineNavigate(
  listener: (intent: DesktopDshEngineNavigateIntent) => void,
): () => void {
  const bridge = readBridge()
  if (typeof bridge?.onNavigate !== 'function') return () => {}
  return bridge.onNavigate(raw => {
    if (raw && typeof raw === 'object' && raw.target === 'harness') {
      listener(raw.pendingAction === 'choose-workspace'
        ? { target: 'harness', pendingAction: 'choose-workspace' }
        : { target: 'harness' })
    }
  })
}

export async function startDesktopDshEngine(): Promise<void> {
  await readBridge()?.start()
}

export async function installAndStartDesktopDshEngine(): Promise<void> {
  const bridge = readBridge()
  if (typeof bridge?.installAndStart === 'function') {
    await bridge.installAndStart()
    return
  }
  await bridge?.start()
}

export async function cancelDesktopDshEngineInstall(): Promise<void> {
  await readBridge()?.cancelInstall?.()
}

export async function restartDesktopDshEngine(): Promise<void> {
  await readBridge()?.restart()
}

export async function repairDesktopDshEngineSafeMode(): Promise<void> {
  await readBridge()?.repairSafeMode()
}

export async function setDesktopDshEngineLazy(lazy: boolean): Promise<void> {
  const bridge = readBridge()
  if (typeof bridge?.setLazy !== 'function') {
    throw new Error(tr('当前桌面端版本暂不支持修改本机引擎预热设置，请更新客户端后重试'))
  }
  await bridge.setLazy(lazy)
}

export function useDesktopDshEngine(): DesktopDshEngineState & {
  start(): Promise<void>
  installAndStart(): Promise<void>
  cancelInstall(): Promise<void>
  restart(): Promise<void>
  repairSafeMode(): Promise<void>
  setLazy(lazy: boolean): Promise<void>
} {
  const [state, setState] = useState<DesktopDshEngineState>(() => getDesktopDshEngineState())

  useEffect(() => {
    const bridge = readBridge()
    if (!bridge) return
    setState(normalizeEngineState(bridge.getState(), bridge))
    return bridge.onState(next => { setState(normalizeEngineState(next, bridge)) })
  }, [])

  return {
    ...state,
    start: startDesktopDshEngine,
    installAndStart: installAndStartDesktopDshEngine,
    cancelInstall: cancelDesktopDshEngineInstall,
    restart: restartDesktopDshEngine,
    repairSafeMode: repairDesktopDshEngineSafeMode,
    setLazy: setDesktopDshEngineLazy,
  }
}
