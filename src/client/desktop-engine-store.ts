import { useEffect, useState } from 'react'

export type DesktopDshEngineStatus = 'idle' | 'starting' | 'ready' | 'failed'

export interface DesktopDshEngineState {
  readonly upright: boolean
  readonly status: DesktopDshEngineStatus
  readonly lazy: boolean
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

interface EngineWindow extends Window {
  arkmeDesktopEngine?: ArkmeDesktopEngineBridge
}

const LEGACY_READY_STATE: DesktopDshEngineState = Object.freeze({
  upright: false,
  status: 'ready',
  lazy: false,
})

function readBridge(): ArkmeDesktopEngineBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as EngineWindow).arkmeDesktopEngine
}

export function getDesktopDshEngineState(): DesktopDshEngineState {
  try {
    return readBridge()?.getState() ?? LEGACY_READY_STATE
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
    setState(bridge.getState())
    return bridge.onState(next => { setState(next) })
  }, [])

  return {
    ...state,
    start: startDesktopDshEngine,
    restart: restartDesktopDshEngine,
    repairSafeMode: repairDesktopDshEngineSafeMode,
  }
}
