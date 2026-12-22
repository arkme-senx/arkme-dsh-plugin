import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeSourceAvatar } from '../../src/client/ArkmeAvatar.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeAvatarImages } from '../../src/client/avatar-image-runtime.js'
import { InMemoryArkmeAvatarImageStore } from '../../src/client/avatar-image-store.js'
import { arkmeChatDirectory } from '../../src/client/chat-directory-store.js'
import { reconcileArkmeProviderInstance } from '../../src/client/provider-instance-runtime.js'
import { applyDesktopStandaloneBootstrap } from '../../src/client/standalone-bootstrap.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.js')>()
  return { ...actual, callArkme: mocks.callArkme }
})

describe('Desktop instant restart restore — Browser hydration & micro-batch avatar probes', () => {
  let scopeIndex = 0

  beforeEach(() => {
    scopeIndex += 1
    mocks.callArkme.mockReset()
    arkmeAvatarImages.activateScope(`test:${String(scopeIndex)}`)
  })

  afterEach(() => {
    reconcileArkmeProviderInstance.clearBootSeed()
    arkmeAvatarImages.activateScope(undefined)
    arkmeChatDirectory.activateAccount(undefined)
    vi.unstubAllGlobals()
  })

  it('micro-batches simultaneous profile and bot avatar cache probes into one image.cache.batch RPC', async () => {
    const refs = [
      ...Array.from({ length: 12 }, (_, idx) => `arkme-profile-image-v1.p${String(idx)}.sig`),
      'arkme-bot-image-v1.bot-0',
      'arkme-bot-image-v1.bot-1',
    ]
    mocks.callArkme.mockImplementation(async (operation: string, params: { imageRefs?: string[] }) => {
      expect(operation).toBe('image.cache.batch')
      return (params.imageRefs ?? []).map(ref => ({
        mediaType: 'image/webp',
        bytes: 4,
        dataBase64: Buffer.from(ref).toString('base64'),
      }))
    })

    const resolved = await Promise.all(refs.map(ref => arkmeAvatarImages.load(ref)))
    expect(resolved).toHaveLength(refs.length)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('image.cache.batch', {
      imageRefs: refs,
      thumbnail: true,
    })
  })

  it('syncActiveFromCache updates subscribed avatars from local cache without passing refresh=true upstream', async () => {
    let diskValue = 'v1'
    const cachedReader = vi.fn(async () => ({ mediaType: 'image/webp', dataBase64: Buffer.from(diskValue).toString('base64') }))
    const reader = vi.fn(async () => ({ mediaType: 'image/png', dataBase64: Buffer.from('remote').toString('base64') }))
    const store = new InMemoryArkmeAvatarImageStore({
      reader,
      cachedReader,
      canProbeCache: () => true,
      cacheProbeConcurrency: 8,
    })
    store.activateScope('prod:11')
    await store.load('arkme-profile-image-v1.u1.s')
    const listener = vi.fn()
    const stop = store.subscribe('arkme-profile-image-v1.u1.s', listener)
    diskValue = 'v2'
    await store.syncActiveFromCache(['arkme-profile-image-v1.u1.s'])
    expect(reader).not.toHaveBeenCalled()
    expect(cachedReader).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenCalledWith(`data:image/webp;base64,${Buffer.from('v2').toString('base64')}`)
    stop()
  })

  it('hydrates auth, provider instance, directory, and 5-slot group avatars synchronously for Frame-1 paint with 0 extra RPCs', async () => {
    // Stub IntersectionObserver that never fires to prove hydrated avatars render on Frame 1 without waiting 250ms.
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    })

    const slots = Array.from({ length: 5 }, (_, idx) => `arkme-profile-image-v1.slot${String(idx)}.sig`)
    const avatars: Record<string, { mediaType: string; bytes: number; dataBase64: string }> = {}
    for (const ref of slots) {
      avatars[ref] = { mediaType: 'image/webp', bytes: 4, dataBase64: Buffer.from(ref).toString('base64') }
    }

    const metrics = applyDesktopStandaloneBootstrap({
      ok: true,
      result: {
        schemaVersion: 1,
        providerInstanceId: 'boot-instance-1',
        auth: { status: 'authenticated', environment: 'prod', userId: 11, providerInstanceId: 'boot-instance-1' },
        config: { environment: 'prod' },
        directory: {
          directory: 'root',
          hasMore: false,
          items: [
            {
              sourceRef: 'src-group-1',
              sourceKey: 'chat:group-1',
              kind: 'group_chat',
              displayName: '秒开测试群',
              activeAtMillis: 9999,
              unreadCount: 0,
              avatarRefs: slots,
              groupAvatar: {
                memberCount: 5,
                strategy: 'members',
                computedAtMillis: 9999,
                slots: slots.map(avatarRef => ({ avatarRef })),
              },
            },
          ],
          projection: {
            revision: 12,
            phase: 'cached',
            cachedAtMillis: 9999,
            bots: [],
            visibility: [],
          },
        },
        avatars,
        timings: { prewarmed: true, buildMs: 4 },
      },
    })

    expect(metrics).toMatchObject({
      hydratedAuth: true,
      directoryRowCount: 1,
      hydratedAvatarCount: 5,
      hostPrewarmed: true,
      hostBuildMs: 4,
    })
    expect(arkmeAuthStore.getSnapshot().auth).toMatchObject({ status: 'authenticated', userId: 11 })
    expect(arkmeChatDirectory.getSnapshot().sources).toHaveLength(1)

    // Boot-seeded prepareLoad skips redundant provider.instance RPC, while explicit reconcile still checks live Host!
    await reconcileArkmeProviderInstance({ allowSeeded: true })
    expect(mocks.callArkme).not.toHaveBeenCalled()

    // Mounting the 5-slot group avatar paints all 5 images immediately on Frame 1 even without IntersectionObserver firing.
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        <ArkmeSourceAvatar
          kind="group"
          avatarRefs={slots}
          groupAvatar={{
            memberCount: 5,
            strategy: 'members',
            computedAtMillis: 9999,
            slots: slots.map(avatarRef => ({ avatarRef })),
          }}
        />,
        { createNodeMock: () => ({}) },
      )
    })
    expect(renderer.root.findAllByType('img')).toHaveLength(5)
    expect(mocks.callArkme).not.toHaveBeenCalled()
    act(() => { renderer.unmount() })
  })
})
