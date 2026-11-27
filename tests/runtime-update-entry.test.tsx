import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { ArkmeAppUpdateStore, arkmeAppUpdateStore } from '../src/client/app-update-store.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'

const current = { status: 'current', currentVersion: '3.0.36', currentVersionCode: 314, canAutoInstall: true }
const runtime = (kind = 'installing', visible = true) => ({ schemaVersion: 1, messageId: `attempt:${kind}`, kind, visible })
let stop: (() => void) | undefined
let renderer: ReactTestRenderer | undefined
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; stop?.(); stop = undefined; vi.unstubAllGlobals() })
function bridge(initial: unknown = runtime()) {
  let emit!: (value: unknown) => void
  const open = vi.fn(async () => true)
  const appOpen = vi.fn(async () => true)
  const unsubscribe = vi.fn()
  vi.stubGlobal('arkmeDesktop', { appUpdateUi: true,
    update: { status: async () => current, onChanged: () => () => undefined, open: appOpen },
    runtimeUpdate: { snapshot: async () => initial, onChanged: (listener: typeof emit) => { emit = listener; return unsubscribe }, open },
  })
  return { emit: (value: unknown) => emit(value), open, appOpen, unsubscribe }
}

describe('runtime update sidebar entry', () => {
  it.each(['installing', 'installed', 'failed'])('keeps %s accessible after dismissal when the client package is current', async kind => {
    const b = bridge(runtime(kind))
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    await act(async () => { stop = arkmeAppUpdateStore.start(); renderer = create(<ArkmeProductNavigation compact={false} hosted />) })
    const entry = () => renderer!.root.findByProps({ 'aria-label': '版本更新' })
    expect(entry()).toBeDefined()
    await act(async () => { b.emit(runtime(kind, false)) })
    await act(async () => { entry().props.onClick() })
    expect(b.open).toHaveBeenCalledWith(`attempt:${kind}`)
    expect(b.appOpen).not.toHaveBeenCalled()
    act(() => b.emit(null))
    expect(renderer!.root.findAllByProps({ 'aria-label': '版本更新' })).toHaveLength(0)
  })

  it('does not let an initial snapshot overwrite newer events, and stops both subscriptions', async () => {
    const b = bridge()
    const desktop = (globalThis as any).arkmeDesktop
    let resolve!: (value: unknown) => void
    desktop.runtimeUpdate.snapshot = () => new Promise(r => { resolve = r })
    const store = new ArkmeAppUpdateStore()
    stop = store.start()
    b.emit(runtime('installed', false))
    resolve(runtime('installing'))
    await Promise.resolve()
    await store.open()
    expect(b.open).toHaveBeenCalledWith('attempt:installed')
    stop()
    expect(b.unsubscribe).toHaveBeenCalledOnce()
    b.emit(null)
    expect(store.getSnapshot()).toHaveProperty('runtime.messageId', 'attempt:installed')
  })

  it('prioritizes pending app updates that suppress runtime notices', async () => {
    const b = bridge(runtime('installed', false))
    ;(globalThis as any).arkmeDesktop.update.status = async () => ({ ...current, status: 'downloaded', latestVersion: '3.0.37', latestVersionCode: 315 })
    const store = new ArkmeAppUpdateStore()
    stop = store.start()
    await Promise.resolve()
    await store.open()
    expect(b.appOpen).toHaveBeenCalledOnce()
    expect(b.open).not.toHaveBeenCalled()
  })
})
