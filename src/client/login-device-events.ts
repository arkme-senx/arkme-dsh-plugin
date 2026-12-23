type Listener = (connected: boolean | undefined) => void
const listeners = new Set<(accountScope: string, connected: boolean | undefined) => void>()
const surfaceRefreshListeners = new Set<(accountScope: string) => void>()
let connection: { accountScope: string; connected: boolean | undefined } | undefined

export function publishLoginDeviceChange(accountScope: string, connected: boolean | undefined): void {
  if (connected === false && connection?.accountScope === accountScope && connection.connected === false) return
  connection = { accountScope, connected }
  for (const listener of listeners) listener(accountScope, connected)
}

export function loginDeviceConnection(accountScope: string): boolean | undefined {
  return connection?.accountScope === accountScope ? connection.connected : undefined
}

export function subscribeLoginDeviceChanges(accountScope: string, listener: Listener): () => void {
  const scoped = (scope: string, connected: boolean | undefined) => {
    if (scope === accountScope) listener(connected)
  }
  listeners.add(scoped)
  return () => { listeners.delete(scoped) }
}

/**
 * Separate lightweight refresh notification for declarative Host Surfaces (e.g. avatar-menu badge).
 * Deliberately isolated from `publishLoginDeviceChange` so `mp.surface.refresh()` never echoes
 * `device_control.changed` back into the running `account-devices` MiniApp.
 */
export function publishLoginDeviceSurfaceRefresh(accountScope: string): void {
  for (const listener of surfaceRefreshListeners) listener(accountScope)
}

export function subscribeLoginDeviceSurfaceRefresh(accountScope: string, listener: () => void): () => void {
  const scoped = (scope: string) => {
    if (scope === accountScope) listener()
  }
  surfaceRefreshListeners.add(scoped)
  return () => { surfaceRefreshListeners.delete(scoped) }
}
