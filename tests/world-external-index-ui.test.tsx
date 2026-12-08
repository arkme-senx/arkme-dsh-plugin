// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeSettingsSurface, WorldExternalIndexSettingsRow } from '../src/client/ArkmeSettingsSurface.js'
import { ArkmeWorldRecordDetail } from '../src/client/ArkmeWorldRecordDetail.js'
import { ArkmeWorldSurface, WorldCard } from '../src/client/ArkmeWorldSurface.js'
import { WorldPublishGuide } from '../src/client/WorldPublishGuide.js'
import { WorldPublishIdentityDialog } from '../src/client/WorldPublishIdentityDialog.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import type { ArkmeWorldFeedItem } from '../src/types.js'

const mock = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<object>(),
  callArkme: (...args: unknown[]) => mock.call(...args),
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mock.call.mockReset()
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }

describe('World external-index privacy controls & zero-friction publish notices', () => {
  it('renders the default-ON external-index toggle in settings Privacy section and saves updates', async () => {
    const ssrGeneral = renderToStaticMarkup(<ArkmeSettingsSurface view="general" />)
    expect(ssrGeneral).toContain('aria-label="允许公开到世界的内容被搜索引擎和 AI 检索"')
    expect(ssrGeneral).toContain('aria-checked="true"')

    mock.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'world.external-index-setting.get') return { allow_external_index: true }
      if (operation === 'world.external-index-setting.set') return { allow_external_index: params?.allowExternalIndex === true }
      throw new Error(`unexpected ${operation}`)
    })

    await act(async () => {
      root.render(<WorldExternalIndexSettingsRow scope="test:42" userId={42} />)
    })
    await flush()

    const switchButton = host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="允许公开到世界的内容被搜索引擎和 AI 检索"]')
    expect(switchButton).not.toBeNull()
    expect(switchButton?.getAttribute('aria-checked')).toBe('true')
    expect(switchButton?.disabled).toBe(false)
    expect(mock.call).toHaveBeenCalledWith('world.external-index-setting.get', { expectedUserId: 42 }, expect.any(AbortSignal))

    await act(async () => { switchButton!.click() })
    await flush()

    expect(mock.call).toHaveBeenCalledWith('world.external-index-setting.set', { allowExternalIndex: false, expectedUserId: 42 }, expect.any(AbortSignal))
    expect(switchButton?.getAttribute('aria-checked')).toBe('false')
  })

  it('keeps the previous toggle state and shows retry feedback when saving fails', async () => {
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'world.external-index-setting.get') return { allow_external_index: true }
      if (operation === 'world.external-index-setting.set') throw new Error('网络异常')
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { root.render(<WorldExternalIndexSettingsRow scope="test:42" userId={42} />) })
    await flush()

    const switchButton = host.querySelector<HTMLButtonElement>('button[role="switch"]')!
    await act(async () => { switchButton.click() })
    await flush()

    expect(switchButton.getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toContain('网络异常')
    expect(host.textContent).toContain('重试')
  })

  it('shows subtle own-post opt-out menu only on self personal posts and toggles external-index policy', async () => {
    const ownPost: ArkmeWorldFeedItem = {
      recordRef: 'own-ref-1',
      isSelf: true,
      externalIndexPolicy: 'inherit',
      authorName: '我',
      headline: '',
      textContent: '我的公开内容',
      tags: [],
      templateKind: 1,
      createdAtMillis: 1_700_000_000_000,
      publishedAtMillis: 1_700_000_000_000,
      imageRefs: [],
      imageCount: 0,
      videoCount: 0,
      voiceCount: 0,
      extendCount: 0,
    }
    const otherPost: ArkmeWorldFeedItem = {
      ...ownPost,
      recordRef: 'other-ref-1',
      isSelf: false,
      authorRef: 'other-ref-1',
      authorName: '他人',
    }
    const teamPost: ArkmeWorldFeedItem = {
      ...ownPost,
      recordRef: 'team-ref-1',
      isSelf: true,
      teamAuthor: { jotmoId: 'team_1', name: '团队' },
    }
    const onSetPolicy = vi.fn()
    const ownMarkup = renderToStaticMarkup(<WorldCard
      item={ownPost}
      playable={false}
      voiceprintActive={false}
      voiceprintLoading={false}
      interactionsOpen={false}
      onOpenInteractions={() => {}}
      onInteractionCreated={() => {}}
      onToggleVoiceprint={() => {}}
      onSetExternalIndexPolicy={onSetPolicy}
    />)
    const otherMarkup = renderToStaticMarkup(<WorldCard
      item={otherPost}
      playable={false}
      voiceprintActive={false}
      voiceprintLoading={false}
      interactionsOpen={false}
      onOpenInteractions={() => {}}
      onInteractionCreated={() => {}}
      onToggleVoiceprint={() => {}}
      onSetExternalIndexPolicy={onSetPolicy}
    />)
    const teamMarkup = renderToStaticMarkup(<WorldCard
      item={teamPost}
      playable={false}
      voiceprintActive={false}
      voiceprintLoading={false}
      interactionsOpen={false}
      onOpenInteractions={() => {}}
      onInteractionCreated={() => {}}
      onToggleVoiceprint={() => {}}
      onSetExternalIndexPolicy={onSetPolicy}
    />)
    expect(ownMarkup).toContain('data-world-own-post-menu="true"')
    expect(otherMarkup).not.toContain('data-world-own-post-menu="true"')
    expect(teamMarkup).not.toContain('data-world-own-post-menu="true"')

    mock.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'world.mine') return { items: [ownPost], hasMore: false }
      if (operation === 'world.voiceprint.availability') return { items: [] }
      if (operation === 'world.author-labels') return []
      if (operation === 'world.record.external-index-policy.set') {
        return {
          recordRef: String(params?.recordRef),
          policy: params?.policy,
          allow_external_index: params?.policy !== 'deny',
        }
      }
      return { items: [], hasMore: false }
    })

    await act(async () => { root.render(<ArkmeWorldSurface initialScope="mine" currentUserId={42} />) })
    await flush()

    const menuButton = host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')
    expect(menuButton).not.toBeNull()
    await act(async () => { menuButton!.click() })
    await flush()

    const denyItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('仅站内可见（不参与外部搜索）'))
    expect(denyItem).toBeDefined()
    await act(async () => { denyItem!.click() })
    await flush()

    expect(mock.call).toHaveBeenCalledWith(
      'world.record.external-index-policy.set',
      { recordRef: 'own-ref-1', policy: 'deny', expectedUserId: 42 },
      expect.any(AbortSignal),
    )
    expect(host.textContent).toContain('已设为仅站内可见（不参与外部搜索）')

    await act(async () => { host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')!.click() })
    await flush()
    const restoreItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('恢复允许外部搜索'))
    expect(restoreItem).toBeDefined()
    await act(async () => { restoreItem!.click() })
    await flush()

    expect(mock.call).toHaveBeenCalledWith(
      'world.record.external-index-policy.set',
      { recordRef: 'own-ref-1', policy: 'inherit', expectedUserId: 42 },
      expect.any(AbortSignal),
    )
    expect(host.textContent).toContain('已恢复允许外部搜索')
  })

  it('respects accountAllowExternalIndex=false in WorldOwnPostMenu by sending allow instead of inherit', async () => {
    const inheritedPost: ArkmeWorldFeedItem = {
      recordRef: 'own-ref-off',
      isSelf: true,
      externalIndexPolicy: 'inherit',
      accountAllowExternalIndex: false,
      authorName: '我',
      headline: '',
      textContent: '账号关闭外部检索下的继承动态',
      tags: [],
      templateKind: 1,
      createdAtMillis: 1_700_000_000_000,
      publishedAtMillis: 1_700_000_000_000,
      imageRefs: [],
      imageCount: 0,
      videoCount: 0,
      voiceCount: 0,
      extendCount: 0,
    }
    mock.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'world.feed') return { items: [inheritedPost], hasMore: false }
      if (operation === 'world.voiceprint.availability') return { items: [] }
      if (operation === 'world.author-labels') return []
      if (operation === 'world.record.external-index-policy.set') {
        return {
          recordRef: String(params?.recordRef),
          policy: params?.policy,
          allow_external_index: params?.policy === 'allow',
        }
      }
      return { items: [], hasMore: false }
    })

    await act(async () => { root.render(<ArkmeWorldSurface initialScope="all" currentUserId={42} />) })
    await flush()

    await act(async () => { host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')!.click() })
    await flush()
    const restoreItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('恢复允许外部搜索'))
    expect(restoreItem).toBeDefined()
    await act(async () => { restoreItem!.click() })
    await flush()

    expect(mock.call).toHaveBeenCalledWith(
      'world.record.external-index-policy.set',
      { recordRef: 'own-ref-off', policy: 'allow', expectedUserId: 42 },
      expect.any(AbortSignal),
    )
    expect(host.textContent).toContain('已恢复允许外部搜索')

    // After switching to explicit allow, effectiveIndexable becomes true -> next action is deny.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')!.click() })
    await flush()
    const denyItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('仅站内可见（不参与外部搜索）'))
    expect(denyItem).toBeDefined()
    await act(async () => { denyItem!.click() })
    await flush()

    expect(mock.call).toHaveBeenCalledWith(
      'world.record.external-index-policy.set',
      { recordRef: 'own-ref-off', policy: 'deny', expectedUserId: 42 },
      expect.any(AbortSignal),
    )
  })

  it('hydrates loadUser and loadNotification from knownExternalIndexPoliciesRef and tracks per-post busy/abort lifecycle', async () => {
    const postA: ArkmeWorldFeedItem = {
      recordRef: 'own-a',
      isSelf: true,
      externalIndexPolicy: 'inherit',
      accountAllowExternalIndex: true,
      authorName: '我',
      headline: '',
      textContent: '动态 A',
      tags: [],
      templateKind: 1,
      createdAtMillis: 1_700_000_000_000,
      publishedAtMillis: 1_700_000_000_000,
      imageRefs: [],
      imageCount: 0,
      videoCount: 0,
      voiceCount: 0,
      extendCount: 0,
    }
    const postB: ArkmeWorldFeedItem = { ...postA, recordRef: 'own-b', textContent: '动态 B' }
    const pendingMutations = new Map<string, {
      resolve(value: unknown): void
      signal: AbortSignal
    }>()

    mock.call.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'world.mine') {
        return { items: [{ ...postA, externalIndexPolicy: 'deny' }, postB], hasMore: false }
      }
      if (operation === 'world.user') {
        // Simulate rolling rollout omitting externalIndexPolicy on user-list
        return {
          items: [
            { ...postA, externalIndexPolicy: undefined, accountAllowExternalIndex: undefined },
            { ...postB, externalIndexPolicy: undefined, accountAllowExternalIndex: undefined },
          ],
          hasMore: false,
        }
      }
      if (operation === 'world.notification-target') {
        return {
          root: { ...postA, externalIndexPolicy: undefined, accountAllowExternalIndex: undefined },
          interactionRef: 'notif-1',
          path: [],
        }
      }
      if (operation === 'world.external-index-setting.get') return { allow_external_index: true }
      if (operation === 'world.voiceprint.availability') return { items: [] }
      if (operation === 'world.author-labels') return []
      if (operation === 'world.record.external-index-policy.set') {
        const ref = String(params?.recordRef)
        return await new Promise(resolve => {
          pendingMutations.set(ref, { resolve, signal: signal! })
        })
      }
      return { items: [], hasMore: false }
    })

    // 1. Load mine first so knownExternalIndexPoliciesRef learns own-a='deny', then switch to loadUser omitting policy
    await act(async () => { root.render(<ArkmeWorldSurface initialScope="mine" currentUserId={42} />) })
    await flush()
    await act(async () => { root.render(<ArkmeWorldSurface target={{ userId: 42, displayName: '我' }} currentUserId={42} />) })
    await flush()

    const menus = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-world-own-post-menu="true"]')]
    expect(menus()).toHaveLength(2)

    // post A in loadUser must inherit 'deny' from knownExternalIndexPoliciesRef -> shows '恢复允许外部搜索'
    await act(async () => { menus()[0]!.click() })
    await flush()
    const restoreA = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('恢复允许外部搜索'))
    expect(restoreA).toBeDefined()
    await act(async () => { restoreA!.click() })
    await flush()

    // Start concurrent mutation on post B while post A is still in flight
    await act(async () => { menus()[1]!.click() })
    await flush()
    await act(async () => {
      document.querySelector<HTMLElement>('[role="menuitem"]')!.click()
    })
    await flush()

    expect(pendingMutations.size).toBe(2)
    expect(menus()[0]!.disabled).toBe(true)
    expect(menus()[1]!.disabled).toBe(true)

    // Resolve post A -> post A is idle, post B stays busy!
    await act(async () => {
      pendingMutations.get('own-a')!.resolve({ recordRef: 'own-a', policy: 'inherit', allow_external_index: true })
    })
    await flush()
    expect(menus()[0]!.disabled).toBe(false)
    expect(menus()[1]!.disabled).toBe(true)

    // Account switch aborts remaining in-flight mutation for post B
    const signalB = pendingMutations.get('own-b')!.signal
    expect(signalB.aborted).toBe(false)
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 }) })
    await flush()
    expect(signalB.aborted).toBe(true)

    // 2. Fresh mount on notification view: mutate to deny, refresh while endpoint omits policy, and verify unmount abort
    pendingMutations.clear()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    await act(async () => { root.render(<ArkmeWorldSurface key="notif" notificationRef="notif-1" currentUserId={42} />) })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')!.click() })
    await flush()
    await act(async () => { document.querySelector<HTMLElement>('[role="menuitem"]')!.click() })
    await flush()
    await act(async () => {
      pendingMutations.get('own-a')!.resolve({ recordRef: 'own-a', policy: 'deny', allow_external_index: false })
    })
    await flush()

    // Refresh notification view where world.notification-target omits policy -> retains cached 'deny'
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click() })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[data-world-own-post-menu="true"]')!.click() })
    await flush()
    const restoreAfterRefresh = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('恢复允许外部搜索'))
    expect(restoreAfterRefresh).toBeDefined()

    // Start another mutation and unmount -> controller aborts cleanly
    pendingMutations.clear()
    await act(async () => { restoreAfterRefresh!.click() })
    await flush()
    const unmountSignal = pendingMutations.get('own-a')!.signal
    expect(unmountSignal.aborted).toBe(false)
    await act(async () => { root.render(null) })
    await flush()
    expect(unmountSignal.aborted).toBe(true)
  })

  it('preserves updated externalIndexPolicy in ArkmeWorldRecordDetail across window focus revalidation when world.record.read omits it', async () => {
    const baseItem: ArkmeWorldFeedItem = {
      recordRef: 'detail-own-1',
      isSelf: true,
      externalIndexPolicy: 'inherit',
      accountAllowExternalIndex: true,
      authorName: '我',
      headline: '',
      textContent: '详情页动态',
      tags: [],
      templateKind: 1,
      createdAtMillis: 1_700_000_000_000,
      publishedAtMillis: 1_700_000_000_000,
      imageRefs: [],
      imageCount: 0,
      videoCount: 0,
      voiceCount: 0,
      extendCount: 0,
    }
    const readResolvers: Array<(item: ArkmeWorldFeedItem) => void> = []
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'world.record.read') {
        return await new Promise<ArkmeWorldFeedItem>(resolve => { readResolvers.push(resolve) })
      }
      if (operation === 'world.author-labels') return []
      return { items: [], hasMore: false }
    })

    const renderDetail = (item: ArkmeWorldFeedItem) => <ArkmeWorldRecordDetail
      item={item}
      onClose={() => {}}
      renderAvatar={() => null}
      renderContent={current => <div data-detail-policy={current.externalIndexPolicy ?? 'none'} />}
    />

    await act(async () => { root.render(renderDetail(baseItem)) })
    await flush()
    expect(readResolvers).toHaveLength(1)
    await act(async () => { readResolvers[0]!({ ...baseItem, externalIndexPolicy: undefined }) })
    await flush()
    expect(host.querySelector('[data-detail-policy]')?.getAttribute('data-detail-policy')).toBe('inherit')

    // Parent updates seed policy to 'deny'
    await act(async () => { root.render(renderDetail({ ...baseItem, externalIndexPolicy: 'deny' })) })
    await flush()
    expect(host.querySelector('[data-detail-policy]')?.getAttribute('data-detail-policy')).toBe('deny')

    // Window regains focus -> world.record.read returns item with externalIndexPolicy: undefined
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(readResolvers).toHaveLength(2)
    await act(async () => { readResolvers[1]!({ ...baseItem, externalIndexPolicy: undefined }) })
    await flush()

    // Must preserve 'deny', NOT revert to stale mount-time 'inherit'
    expect(host.querySelector('[data-detail-policy]')?.getAttribute('data-detail-policy')).toBe('deny')
  })

  it('keeps publish dialogs zero-friction with gentle notice copy and no confirmation checkbox', async () => {
    const identityMarkup = renderToStaticMarkup(<WorldPublishIdentityDialog
      publisher={{ selected: '', team: undefined, displayTeam: undefined, teams: [], loading: false, error: undefined, select: () => {}, refresh: () => {} }}
      actorName="测试用户"
      busy={false}
      pending={false}
      loading={false}
      onRetry={() => {}}
      onSelect={() => {}}
      onClose={() => {}}
      onPublish={() => {}}
    />)
    expect(identityMarkup).toContain('公开到世界的内容可被站内外浏览和检索')
    expect(identityMarkup).toContain('随时可撤回')
    expect(identityMarkup).not.toContain('type="checkbox"')

    const guideMarkup = renderToStaticMarkup(<WorldPublishGuide onClose={() => {}} />)
    expect(guideMarkup).toContain('公开到世界的内容可被站内外浏览和检索')
    expect(guideMarkup).not.toContain('type="checkbox"')
  })
})
