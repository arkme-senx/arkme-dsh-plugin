import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TEAM_OSS_AVATAR_REVALIDATE_MS,
  TEAM_WECHAT_AVATAR_REVALIDATE_MS,
  avatarBackgroundRevalidateIntervalMs,
  parseTeamPhoneAvatarFallback,
  trustedAvatarImageUrl,
} from '../src/services/avatar-url-policy.js'
import { ArkmeClientError } from '../src/sdk/index.js'
import { InMemoryArkmeAvatarImageStore } from '../src/client/avatar-image-store.js'
import { BrowserAvatarPersistentCache } from '../src/client/avatar-persistent-cache.js'
import { isPersistableTeamAvatarKey, teamAvatarImages } from '../src/client/team-avatar-image-runtime.js'
import { applyDesktopStandaloneBootstrap } from '../src/client/standalone-bootstrap.js'
import { useArkmeAvatarImage } from '../src/client/use-arkme-avatar-image.js'
import { TeamAvatar, TeamConversationRow } from '../src/client/TeamMessagingPanel.js'
import {
  mergeTeamWorkspaceGroupAvatars,
  readTeamWorkspaceCache,
  resetTeamWorkspaceCache,
  writeTeamWorkspaceCache,
} from '../src/client/team-workspace-cache.js'
import { reconcileArkmeProviderInstance } from '../src/client/provider-instance-runtime.js'
import { arkmeAvatarImages } from '../src/client/avatar-image-runtime.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import type { TeamConversation } from '../src/team-app-contract.js'
import type { TeamWorkspaceEntry, TeamWorkspacePage } from '../src/team-group-contract.js'
import { useRef } from 'react'

describe('Team channel avatar URL policy & phone_avatar fallback parsing', () => {
  it('allows OSS and WeChat avatar CDN over HTTPS while rejecting HTTP, credentials, and untrusted hosts', () => {
    expect(trustedAvatarImageUrl('prod', 'https://thirdwx.qlogo.cn/mmopen/vi_32/abc/132').href).toBe(
      'https://thirdwx.qlogo.cn/mmopen/vi_32/abc/132',
    )
    expect(trustedAvatarImageUrl('prod', 'https://wx.qlogo.cn/mmopen/vi_32/xyz/0').href).toBe(
      'https://wx.qlogo.cn/mmopen/vi_32/xyz/0',
    )
    expect(trustedAvatarImageUrl('test', 'https://thirdwx.qlogo.cn/mmopen/vi_32/abc/132').href).toBe(
      'https://thirdwx.qlogo.cn/mmopen/vi_32/abc/132',
    )
    expect(trustedAvatarImageUrl('prod', 'https://userfiles.jotmo.cc/u/11/a.jpg', { requireStorageSignature: false }).href).toBe(
      'https://userfiles.jotmo.cc/u/11/a.jpg',
    )
    expect(() => trustedAvatarImageUrl('prod', 'http://thirdwx.qlogo.cn/mmopen/a')).toThrow()
    expect(() => trustedAvatarImageUrl('prod', 'https://user:pass@thirdwx.qlogo.cn/mmopen/a')).toThrow()
    expect(() => trustedAvatarImageUrl('prod', 'https://evil.example.com/avatar.png')).toThrow()
    expect(() => trustedAvatarImageUrl('prod', 'https://127.0.0.1/avatar.png')).toThrow()
    expect(() => trustedAvatarImageUrl('prod', 'phone_avatar://v1/11/01')).toThrow()

    expect(avatarBackgroundRevalidateIntervalMs(new URL('https://thirdwx.qlogo.cn/mmopen/a'))).toBe(TEAM_WECHAT_AVATAR_REVALIDATE_MS)
    expect(avatarBackgroundRevalidateIntervalMs(new URL('https://wx.qlogo.cn/mmopen/a'))).toBe(TEAM_WECHAT_AVATAR_REVALIDATE_MS)
    expect(avatarBackgroundRevalidateIntervalMs(new URL('https://userfiles.jotmo.cc/u/11/a.jpg'))).toBe(TEAM_OSS_AVATAR_REVALIDATE_MS)
  })

  it('parses valid phone_avatar://v1/<color>/<label> strictly and rejects default/malformed values', () => {
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/11/01')).toEqual({
      kind: 'phone_default',
      colorIndex: 11,
      label: '01',
    })
    expect(parseTeamPhoneAvatarFallback(' phone_avatar://v1/0/-- ')).toEqual({
      kind: 'phone_default',
      colorIndex: 0,
      label: '--',
    })
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/12/01')).toEqual({
      kind: 'phone_default',
      colorIndex: 0,
      label: '01',
    })
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/default')).toBeUndefined()
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/-1/01')).toBeUndefined()
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/1/')).toBeUndefined()
    expect(parseTeamPhoneAvatarFallback('phone_avatar://v1/1/01/extra')).toBeUndefined()
    expect(parseTeamPhoneAvatarFallback('https://example.test/a.jpg')).toBeUndefined()
  })
})

describe('Team workspace group avatar anti-overwrite preservation', () => {
  beforeEach(() => {
    resetTeamWorkspaceCache({ clearPersisted: true })
  })

  afterEach(() => {
    resetTeamWorkspaceCache({ clearPersisted: true })
  })

  const makeGroupRow = (withAvatar: boolean): TeamWorkspaceEntry => ({
    kind: 'group',
    key: 'group:chat:g1',
    activityAt: 2000,
    isOwner: true,
    source: {
      sourceRef: 'src-g1',
      sourceKey: 'chat:g1',
      kind: 'group_chat',
      displayName: '团队测试群',
      activeAtMillis: 2000,
      unreadCount: 0,
      ...(withAvatar
        ? {
            avatarRefs: ['arkme-profile-image-v1.u1.sig'],
            groupAvatar: {
              memberCount: 2,
              strategy: 'members',
              computedAtMillis: 1000,
              slots: [
                { avatarRef: 'arkme-profile-image-v1.u1.sig' },
                { fallback: { kind: 'phone_default', colorIndex: 3, label: '88' } },
              ],
            },
          }
        : {}),
    },
  })

  it('preserves cached groupAvatar when refreshed workspace rows arrive without avatars', () => {
    const rich = makeGroupRow(true)
    const bare = makeGroupRow(false)
    const merged = mergeTeamWorkspaceGroupAvatars([rich], [bare])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.kind).toBe('group')
    if (merged[0]?.kind === 'group') {
      expect(merged[0].source.groupAvatar?.slots).toHaveLength(2)
      expect(merged[0].source.avatarRefs).toEqual(['arkme-profile-image-v1.u1.sig'])
    }
  })

  it('protects cached group avatars across foreground writeTeamWorkspaceCache updates', () => {
    const rich = makeGroupRow(true)
    const bare = makeGroupRow(false)
    const richPage: TeamWorkspacePage = { items: [rich], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
    const barePage: TeamWorkspacePage = { items: [bare], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }

    writeTeamWorkspaceCache('prod:11', 'team-2', 'team-ref-2', { rows: [rich], page: richPage, source: 'foreground' })
    writeTeamWorkspaceCache('prod:11', 'team-2', 'team-ref-2', { rows: [bare], page: barePage, source: 'foreground' })

    const cached = readTeamWorkspaceCache('prod:11', 'team-2', 'team-ref-2')
    expect(cached?.rows[0]?.kind).toBe('group')
    if (cached?.rows[0]?.kind === 'group') {
      expect(cached.rows[0].source.groupAvatar?.slots).toHaveLength(2)
    }
  })
})

describe('Team avatar UI, frame-0 lazy hit, delayed retry, persistent cache, and bootstrap hydration', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    reconcileArkmeProviderInstance.clearBootSeed()
    arkmeAvatarImages.activateScope(undefined)
    teamAvatarImages.activateScope(undefined)
    arkmeChatDirectory.activateAccount(undefined)
  })

  it('reads warm RAM avatar synchronously on frame 0 even when lazy IntersectionObserver has not fired', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    })
    const reader = vi.fn(async () => ({ mediaType: 'image/webp', dataBase64: Buffer.from('remote').toString('base64') }))
    const store = new InMemoryArkmeAvatarImageStore({ reader })
    store.activateScope('prod:11')
    const key = 'a'.repeat(64)
    store.hydrateFromCache('prod:11', [{ imageRef: key, payload: { mediaType: 'image/webp', dataBase64: Buffer.from('warm').toString('base64') } }])

    let observedUrl: string | undefined
    function Probe() {
      const ref = useRef<HTMLDivElement>(null)
      observedUrl = useArkmeAvatarImage('team-app-image.abc', ref, { store, cacheKey: key })
      return <div ref={ref}>{observedUrl ?? 'empty'}</div>
    }

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Probe />)
    })
    expect(observedUrl).toBe(`data:image/webp;base64,${Buffer.from('warm').toString('base64')}`)
    // Lazy element never intersected, so store.load must not have fired.
    expect(reader).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('retries transient load failures after bounded delay and skips permanent errors', async () => {
    vi.useFakeTimers()
    let calls = 0
    const transientStore = new InMemoryArkmeAvatarImageStore({
      reader: async () => {
        calls += 1
        if (calls === 1) throw new Error('network timeout')
        return { mediaType: 'image/png', dataBase64: Buffer.from('ok').toString('base64') }
      },
    })
    transientStore.activateScope('prod:11')

    let observedUrl: string | undefined
    function Probe({ store }: { store: InMemoryArkmeAvatarImageStore }) {
      observedUrl = useArkmeAvatarImage('team-app-image.retry', undefined, { store, cacheKey: 'b'.repeat(64) })
      return <span>{observedUrl ?? 'none'}</span>
    }

    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<Probe store={transientStore} />) })
    expect(calls).toBe(1)
    expect(observedUrl).toBeUndefined()

    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(calls).toBe(2)
    expect(observedUrl).toBe(`data:image/png;base64,${Buffer.from('ok').toString('base64')}`)
    await act(async () => { renderer.unmount() })

    let permanentCalls = 0
    const permanentStore = new InMemoryArkmeAvatarImageStore({
      reader: async () => {
        permanentCalls += 1
        throw new ArkmeClientError({ code: 'team-not_accessible', message: 'denied', retryable: false })
      },
    })
    permanentStore.activateScope('prod:11')
    await act(async () => { renderer = create(<Probe store={permanentStore} />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(permanentCalls).toBe(1)
    await act(async () => { renderer.unmount() })

    // Timeout errors and stores with store-owned failureBackoffMs must NOT trigger layered 2s/6s hook retries.
    let timeoutCalls = 0
    const timeoutStore = new InMemoryArkmeAvatarImageStore({
      reader: async () => {
        timeoutCalls += 1
        throw new ArkmeClientError({ code: 'image-download-timeout', message: 'timeout', retryable: true })
      },
    })
    timeoutStore.activateScope('prod:11')
    await act(async () => { renderer = create(<Probe store={timeoutStore} />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(timeoutCalls).toBe(1)
    await act(async () => { renderer.unmount() })

    let backoffCalls = 0
    const backoffStore = new InMemoryArkmeAvatarImageStore({
      failureBackoffMs: [5_000, 15_000],
      reader: async () => {
        backoffCalls += 1
        if (backoffCalls === 1) throw new Error('transient network blip')
        return { mediaType: 'image/png', dataBase64: Buffer.from('recovered-after-backoff').toString('base64') }
      },
    })
    backoffStore.activateScope('prod:11')
    await act(async () => { renderer = create(<Probe store={backoffStore} />) })
    expect(backoffCalls).toBe(1)
    // Must NOT trigger hook's 2s retry during store-owned 5s backoff.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
    expect(backoffCalls).toBe(1)
    expect(observedUrl).toBeUndefined()
    // Once store-owned 5s backoff expires, Store auto-recovers the still-mounted avatar once.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_600) })
    expect(backoffCalls).toBe(2)
    expect(observedUrl).toBe(`data:image/png;base64,${Buffer.from('recovered-after-backoff').toString('base64')}`)
    await act(async () => { renderer.unmount() })
  })

  it('renders PhoneDefaultAvatar for phone_avatar fallback and peerTeam avatar for team_subscription rows', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        <TeamAvatar identity={{ nickname: '即我用户1401', avatarFallback: { kind: 'phone_default', colorIndex: 11, label: '01' } }} size={38} />,
      )
    })
    expect(JSON.stringify(renderer.toJSON())).toContain('01')
    expect(JSON.stringify(renderer.toJSON())).toContain('#27AE60')
    await act(async () => { renderer.unmount() })

    const subConversation: TeamConversation = {
      ref: 'conv-ref-sub',
      key: 'conv-key-sub',
      side: 'team',
      channelKind: 'team_subscription',
      channel: {
        teamRef: 'team-ref-2',
        name: '即我',
        jotmoId: 'jiwo',
        publicRef: 'pub-2',
        link: '',
        enabled: true,
        revision: 1,
        canManage: true,
      },
      peerTeam: {
        teamId: '99',
        name: '星河实验室',
        jotmoId: 'xinghe',
      },
      visitor: { nickname: '占位访客' },
      lastSeq: 1,
      latestTeamReplySeq: 0,
      myReadSeq: 0,
      unread: 0,
      needsReply: false,
      blocked: false,
      revision: 1,
      updatedAt: 1000,
    }
    await act(async () => {
      renderer = create(<TeamConversationRow conversation={subConversation} onClick={() => {}} />)
    })
    const tree = JSON.stringify(renderer.toJSON())
    expect(tree).toContain('arkme-team-name-avatar')
    expect(tree).toContain('星河')
    await act(async () => { renderer.unmount() })
  })

  it('persists 64-hex team avatar keys in BrowserAvatarPersistentCache and hydrates teamAvatars in standalone bootstrap', async () => {
    const key = 'c'.repeat(64)
    expect(isPersistableTeamAvatarKey(key)).toBe(true)
    expect(isPersistableTeamAvatarKey('not-a-hash')).toBe(false)

    const backing = new Map<string, Response>()
    const fakeCache = {
      match: async (req: RequestInfo | URL) => backing.get(typeof req === 'string' ? req : req instanceof URL ? req.href : req.url),
      put: async (req: RequestInfo | URL, res: Response) => {
        backing.set(typeof req === 'string' ? req : req instanceof URL ? req.href : req.url, res)
      },
      delete: async (req: RequestInfo | URL) => backing.delete(typeof req === 'string' ? req : req instanceof URL ? req.href : req.url),
      keys: async () => [...backing.keys()].map(url => ({ url } as Request)),
    }
    vi.stubGlobal('caches', { open: async () => fakeCache })
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:58868' })

    const persistent = new BrowserAvatarPersistentCache({
      cacheName: 'arkme-team-avatars-v1',
      canPersistKey: isPersistableTeamAvatarKey,
      decode: async () => true,
    })
    const payload = { mediaType: 'image/webp', dataBase64: Buffer.from('webp-bytes').toString('base64') }
    await persistent.write('prod:11', key, payload)
    expect(await persistent.read('prod:11', key)).toEqual(payload)
    expect(await persistent.read('prod:22', key)).toBeUndefined()
    await persistent.clearScope('prod:11')
    expect(await persistent.read('prod:11', key)).toBeUndefined()

    const bootKey = 'd'.repeat(64)
    const metrics = applyDesktopStandaloneBootstrap({
      ok: true,
      result: {
        schemaVersion: 1,
        providerInstanceId: 'boot-team-1',
        auth: { status: 'authenticated', environment: 'prod', userId: 11, providerInstanceId: 'boot-team-1' },
        teamAvatars: {
          [bootKey]: { mediaType: 'image/webp', bytes: 10, dataBase64: Buffer.from('team-boot').toString('base64') },
        },
      },
    })
    expect(metrics?.hydratedTeamAvatarCount).toBe(1)
    expect(teamAvatarImages.current(bootKey)).toBe(`data:image/webp;base64,${Buffer.from('team-boot').toString('base64')}`)
  })
})
