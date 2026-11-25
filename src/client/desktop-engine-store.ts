import { useEffect, useState } from 'react'

export type DesktopDshEngineStatus = 'idle' | 'starting' | 'ready' | 'failed'
export type ArkmeClientRuntimeMode = 'desktop-upright' | 'desktop-legacy' | 'web'

export interface DesktopDshEngineState {
  readonly upright: boolean
  readonly status: DesktopDshEngineStatus
  readonly lazy: boolean
  readonly runtimeMode?: ArkmeClientRuntimeMode
  readonly localDshSupported?: boolean
  readonly url?: string
  readonly error?: string
  readonly quarantinedPackages?: readonly string[]
}

export interface ArkmeDesktopEngineBridge {
  getState(): DesktopDshEngineState
  onState(listener: (state: DesktopDshEngineState) => void): () => void
  start(): Promise<void>
  restart(): Promise<void>
  repairSafeMode(): Promise<void>
}

type EngineWindow = Window & {
  arkmeDesktopEngine?: ArkmeDesktopEngineBridge
  __ARKME_WEB_MODE__?: boolean
}

const LEGACY_READY_STATE: DesktopDshEngineState = Object.freeze({
  upright: false,
  status: 'ready',
  lazy: false,
  runtimeMode: 'desktop-legacy',
  localDshSupported: true,
})

const WEB_MODE_STATE: DesktopDshEngineState = Object.freeze({
  upright: true,
  status: 'idle',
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

function normalizeEngineState(raw: DesktopDshEngineState): DesktopDshEngineState {
  const runtimeMode: ArkmeClientRuntimeMode = raw.runtimeMode
    ?? (raw.upright ? 'desktop-upright' : 'desktop-legacy')
  return {
    ...raw,
    runtimeMode,
    localDshSupported: raw.localDshSupported ?? (runtimeMode !== 'web'),
  }
}

function readBridge(): ArkmeDesktopEngineBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as EngineWindow).arkmeDesktopEngine
}

export function getDesktopDshEngineState(): DesktopDshEngineState {
  try {
    const bridge = readBridge()
    if (bridge) return normalizeEngineState(bridge.getState())
    if (isArkmeWebRuntimeMode()) return WEB_MODE_STATE
    return LEGACY_READY_STATE
  } catch {
    return LEGACY_READY_STATE
  }
}

export async function startDesktopDshEngine(): Promise<void> {
  await readBridge()?.start()
}

export async function restartDesktopDshEngine(): Promise<void> {
  await readBridge()?.restart()
}

export async function repairDesktopDshEngineSafeMode(): Promise<void> {
  await readBridge()?.repairSafeMode()
}

export function useDesktopDshEngine(): DesktopDshEngineState & {
  start(): Promise<void>
  restart(): Promise<void>
  repairSafeMode(): Promise<void>
} {
  const [state, setState] = useState<DesktopDshEngineState>(() => getDesktopDshEngineState())

  useEffect(() => {
    const bridge = readBridge()
    if (!bridge) return
    setState(normalizeEngineState(bridge.getState()))
    return bridge.onState(next => { setState(normalizeEngineState(next)) })
  }, [])

  return {
    ...state,
    start: startDesktopDshEngine,
    restart: restartDesktopDshEngine,
    repairSafeMode: repairDesktopDshEngineSafeMode,
  }
}
