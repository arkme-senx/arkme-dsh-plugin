import { describe, expect, it, vi } from 'vitest'
import {
  arkoPresentationName, ArkmeArkoProfileStore, sharedArkoProfileStore,
} from '../src/client/arko-profile-store.js'

describe('Arko profile presentation', () => {
  it('maps the legacy Agent placeholder to Arko regardless of profile version (iOS parity)', () => {
    expect(arkoPresentationName({ displayName: 'Agent', version: 0 })).toBe('Arko')
    expect(arkoPresentationName({ displayName: 'Agent', version: 2 })).toBe('Arko')
    expect(arkoPresentationName({ displayName: '小可', version: 2 })).toBe('小可')
  })

  it('publishes renamed profiles to every mounted presentation surface', () => {
    const store = new ArkmeArkoProfileStore()
    const listener = vi.fn()
    store.subscribe(listener)

    store.activateUser(10001)
    store.setProfile(10001, { displayName: 'Agent', version: 0 })
    store.setProfile(10001, { displayName: '小可', version: 1 })

    expect(store.getSnapshot()).toMatchObject({
      userId: 10001,
      profile: { displayName: '小可', version: 1 },
    })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('drops the previous account profile and ignores its late response', () => {
    const store = new ArkmeArkoProfileStore()
    store.activateUser(10001)
    store.setProfile(10001, { displayName: '旧账号名称', version: 3 })
    store.activateUser(10002)
    store.setProfile(10001, { displayName: '迟到名称', version: 4 })

    expect(store.getSnapshot()).toEqual({ revision: 3, userId: 10002 })
  })

  it('does not let an older same-account response roll back a renamed profile', () => {
    const store = new ArkmeArkoProfileStore()
    store.activateUser(10001)
    store.setProfile(10001, { displayName: '小可', version: 3 })
    store.setProfile(10001, { displayName: '旧名称', version: 2 })
    store.setProfile(10001, { displayName: '冲突名称', version: 3 })

    expect(store.getSnapshot()).toMatchObject({
      userId: 10001,
      profile: { displayName: '小可', version: 3 },
    })
  })
})

describe('Arko profile store across the embedded harness frame', () => {
  function frame(parent?: object): Window {
    const win = { document: {} } as unknown as Window & { parent: Window }
    win.parent = (parent ?? win) as Window
    return win
  }

  it('gives the iframe bundles the store the outer app writes', () => {
    const top = frame()
    const outer = sharedArkoProfileStore(top)
    const embedded = sharedArkoProfileStore(frame(frame(top)))
    expect(embedded).toBe(outer)

    const label = vi.fn()
    embedded.subscribe(label)
    outer.activateUser(10001)
    outer.setProfile(10001, { displayName: '小可', version: 2 })
    expect(label).toHaveBeenCalledTimes(2)
    expect(arkoPresentationName(embedded.getSnapshot().profile)).toBe('小可')
  })

  it('stops at a cross-origin parent and keeps a store of its own', () => {
    const foreign = {} as Window
    Object.defineProperty(foreign, 'document', { get() { throw new Error('SecurityError') } })
    const child = frame(foreign)
    expect(sharedArkoProfileStore(child)).toBe(sharedArkoProfileStore(child))
    expect(Object.getOwnPropertySymbols(foreign)).toHaveLength(0)
  })

  it('keeps notifying the other labels when one listener throws', () => {
    const store = new ArkmeArkoProfileStore()
    const live = vi.fn()
    store.subscribe(() => { throw new Error('unloaded frame') })
    store.subscribe(live)
    store.activateUser(10001)
    expect(live).toHaveBeenCalledTimes(1)
  })
})
