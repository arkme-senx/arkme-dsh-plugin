// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: unknown) => children,
}))
import { ArkmeSettingsSurface } from '../src/client/ArkmeSettingsSurface.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { socialAccessStore, loadSocialAccess } from '../src/client/social-access-store.js'

const api = vi.hoisted(() => ({ phone: '138****0000' as string | undefined, calls: vi.fn(), pending: undefined as Promise<unknown> | undefined, fail: false, stale: false, bindOnRefresh: false }))
vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(),
  callArkme: async (operation: string) => {
    api.calls(operation)
    if (operation.startsWith('user.profile')) {
      if (api.fail) throw new Error('offline')
      if (api.bindOnRefresh && operation === 'user.profile.refresh') api.phone = '138****0000'
      return api.pending ?? { profile: api.stale && operation === 'user.profile' ? null : { userId: 42, displayName: '用户', nickname: '用户', avatarRef: '', arkmeId: 'user42', accountType: 0, createdAt: 0, bindings: { apple: false, wechat: false, google: false }, contact: { phoneMasked: api.phone } }, cachedAtMillis: Date.now() }
    }
    return { features: { backgroundSound: false } }
  },
}))
let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount()); renderer = undefined
  socialAccessStore.activate(undefined)
  localStorage.clear()
  api.calls.mockClear(); api.pending = undefined; api.fail = false; api.stale = false; api.bindOnRefresh = false; api.phone = '138****0000'
})
const labels = () => renderer!.root.findAllByType('button').map(button => button.props['data-arkme-home-tour-target']).filter(Boolean)
const expectSocial = (visible: boolean) => {
  expect(labels().includes('contacts')).toBe(visible)
  const moreTrigger = renderer!.root.findByProps({ 'data-arkme-nav-more': 'true' })
  const wasExpanded = Boolean(moreTrigger.props['aria-expanded'])
  if (!wasExpanded) act(() => { moreTrigger.props.onClick() })
  expect(labels().includes('calls')).toBe(visible)
  expect(renderer!.root.findAllByType('button').some(button => button.props['aria-label'] === '探索')).toBe(visible)
  if (!wasExpanded) act(() => { renderer!.root.findByProps({ 'data-arkme-nav-more': 'true' }).props.onClick() })
}
const mount = async () => {
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
  await act(async () => { renderer = create(<main><ArkmeProductNavigation compact={false} /><input defaultValue="保留草稿" /></main>) })
}
describe('social UI without service restrictions', () => {
  it('shows complete bound navigation immediately while the profile is pending', async () => {
    let finish!: (value: unknown) => void
    api.pending = new Promise(resolve => { finish = resolve })
    await mount()
    expectSocial(true)
    const input = renderer!.root.findByType('input')
    await act(async () => { finish({ profile: { userId: 42, contact: { phoneMasked: '138****0000' } }, cachedAtMillis: Date.now() }); await api.pending })
    expectSocial(true)
    expect(renderer!.root.findByType('input')).toBe(input)
    expect(api.calls.mock.calls.every(([name]) => name !== 'social.access')).toBe(true)
  })
  it('keeps every navigation entry for unbound accounts and after binding without remounting personal UI', async () => {
    api.phone = undefined
    await mount(); expectSocial(true)
    const input = renderer!.root.findByType('input')
    api.phone = '138****0000'
    await act(async () => { await socialAccessStore.refresh() })
    expectSocial(true)
    expect(renderer!.root.findByType('input')).toBe(input)
  })
  it.each([true, false])('failed refresh preserves previously confirmed bound=%s', async bound => {
    api.phone = bound ? '138****0000' : undefined
    await mount(); expectSocial(true)
    api.fail = true
    await act(async () => { await socialAccessStore.refresh() })
    expectSocial(true)
  })
  it('first profile failure keeps normal navigation available', async () => {
    api.fail = true
    await mount(); expectSocial(true)
  })
  it('does not reuse another account restriction', async () => {
    api.phone = undefined
    await mount(); expectSocial(true)
    api.fail = true
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 43 }) })
    expectSocial(true)
  })
  it('restores navigation when the existing account settings refresh discovers binding from another device', async () => {
    api.phone = undefined
    await mount(); expectSocial(true)
    const input = renderer!.root.findByType('input')
    api.bindOnRefresh = true
    await act(async () => {
      renderer!.update(<main><ArkmeProductNavigation compact={false} /><input defaultValue="保留草稿" /><ArkmeSettingsSurface view="account" /></main>)
    })
    expect(api.calls).toHaveBeenCalledWith('user.profile.refresh')
    expectSocial(true)
    expect(socialAccessStore.getSnapshot().allowed).toBe(true)
    expect(renderer!.root.findAllByType('input')[0]).toBe(input)
  })
  it('uses the existing cache and fetches only when no profile exists', async () => {
    await loadSocialAccess(new AbortController().signal)
    expect(api.calls.mock.calls.map(([name]) => name)).toEqual(['user.profile'])
    api.calls.mockClear(); api.stale = true
    await loadSocialAccess(new AbortController().signal)
    expect(api.calls.mock.calls.map(([name]) => name)).toEqual(['user.profile', 'user.profile.refresh'])
    api.calls.mockClear()
    await loadSocialAccess(new AbortController().signal, true)
    expect(api.calls.mock.calls.map(([name]) => name)).toEqual(['user.profile.refresh'])
  })
})
