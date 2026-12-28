// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mergeArkoProfile,
  normalizeArkoAvatarRef,
  sanitizePersistedArkoProfile,
} from '../src/contracts/ai-arko-billing.js'
import { arkoProfileFromData } from '../src/services/arko-service.js'
import {
  ArkmeArkoProfileStore,
  arkmeArkoProfileStore,
  startArkoProfileForegroundSync,
} from '../src/client/arko-profile-store.js'
import { isImmutableAvatarRef } from '../src/client/avatar-image-store.js'
import { arkmeAvatarImages } from '../src/client/avatar-image-runtime.js'
import { ArkmeArkoAvatar } from '../src/client/ArkmeArkoAvatar.js'
import { ArkmeFloatingArkoCompanion, ArkmeQuickArkoWindow } from '../src/client/ArkmeFloatingArkoCompanion.js'
import { ArkmeMentionSuggestionRow } from '../src/client/ArkmeMentionSuggestionRow.js'
import { ArkmeTimelineAgentSourceBadge } from '../src/client/conversation-row-helpers.js'
import type { ArkmeTimelineItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  authState: {
    auth: { status: 'authenticated', userId: 11, environment: 'prod' } as { status: string; userId?: number; environment?: string },
  },
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    subscribe: () => () => undefined,
    getSnapshot: () => mocks.authState,
    refresh: async () => mocks.authState,
  },
}))

vi.mock('../src/client/modal-interactions.css?inline', () => ({
  default: '',
}))

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

let root: Root | undefined

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mocks.callArkme.mockReset()
  arkmeAvatarImages.activateScope(undefined)
  arkmeArkoProfileStore.activateUser(undefined)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = undefined
  }
  document.body.replaceChildren()
  arkmeAvatarImages.activateScope(undefined)
  arkmeArkoProfileStore.activateUser(undefined)
  vi.restoreAllMocks()
})

describe('Arko custom avatar contract & store semantics', () => {
  it('validates file_asset refs (including short backend-legal UIDs) and strips unsafe values', () => {
    expect(normalizeArkoAvatarRef('')).toBe('')
    expect(normalizeArkoAvatarRef('   ')).toBe('')
    expect(normalizeArkoAvatarRef(null)).toBe('')
    expect(normalizeArkoAvatarRef('file_asset://a')).toBe('file_asset://a')
    expect(normalizeArkoAvatarRef('file_asset://a1_b-2')).toBe('file_asset://a1_b-2')
    expect(normalizeArkoAvatarRef('https://evil.example/a.png')).toBeUndefined()
    expect(normalizeArkoAvatarRef('file_asset://../escape')).toBeUndefined()
    expect(normalizeArkoAvatarRef('file_asset://_leading_underscore')).toBeUndefined()
    expect(isImmutableAvatarRef('file_asset://a1')).toBe(true)
    expect(isImmutableAvatarRef('file_asset://01a03bce-e704-7073-a083-94ec6362e53d')).toBe(true)
  })

  it('distinguishes explicit avatar reset from omitted partial SSE payloads and never leaks avatar_url', () => {
    const custom = arkoProfileFromData({
      display_name: 'Arko',
      version: 2,
      avatar: 'file_asset://arko_img_1',
      avatar_url: 'https://media.jotmo.cc/signed?auth_key=secret',
    })
    expect(custom).toEqual({
      displayName: 'Arko',
      version: 2,
      avatarRef: 'file_asset://arko_img_1',
      avatarSpecified: true,
    })
    expect('avatarUrl' in custom).toBe(false)
    expect('avatar_url' in custom).toBe(false)

    const explicitReset = arkoProfileFromData({
      display_name: 'Arko',
      version: 3,
      avatar: '',
    })
    expect(explicitReset).toEqual({
      displayName: 'Arko',
      version: 3,
      avatarRef: '',
      avatarSpecified: true,
    })

    const partialSse = arkoProfileFromData({
      display_name: '小可',
      version: 4,
    })
    expect(partialSse).toEqual({
      displayName: '小可',
      version: 4,
    })
    expect(partialSse.avatarSpecified).toBeUndefined()
    expect(partialSse.avatarRef).toBeUndefined()
  })

  it('merges higher version, partial SSE preservation, same-version backfill, and explicit reset cleanly', () => {
    // Legacy cached directory snapshot at version 3 (no avatarSpecified)
    const legacyCached = { displayName: '小可', version: 3, thinkingMode: 'deep' as const }

    // Same-version authoritative query fills avatar without clobbering displayName/thinkingMode
    const backfilled = mergeArkoProfile(legacyCached, {
      displayName: '冲突名称',
      version: 3,
      avatarRef: 'file_asset://arko_v3',
      avatarSpecified: true,
    })
    expect(backfilled).toEqual({
      displayName: '小可',
      version: 3,
      thinkingMode: 'deep',
      avatarRef: 'file_asset://arko_v3',
      avatarSpecified: true,
    })

    // Higher-version partial SSE preserves existing avatarRef
    const afterPartialSse = mergeArkoProfile(backfilled, {
      displayName: '新名字',
      version: 4,
    })
    expect(afterPartialSse).toEqual({
      displayName: '新名字',
      version: 4,
      avatarRef: 'file_asset://arko_v3',
      avatarSpecified: true,
    })

    // Same-version explicit reset immediately clears avatarRef
    const afterReset = mergeArkoProfile(afterPartialSse, {
      displayName: '新名字',
      version: 4,
      avatarRef: '',
      avatarSpecified: true,
    })
    expect(afterReset).toEqual({
      displayName: '新名字',
      version: 4,
      avatarRef: '',
      avatarSpecified: true,
    })

    // Stale lower version is rejected
    expect(mergeArkoProfile(afterReset, {
      displayName: '旧名字',
      version: 3,
      avatarRef: 'file_asset://old_img',
      avatarSpecified: true,
    })).toBeUndefined()

    // Persisted sanitizer strips invalid refs WITHOUT coercing corruption into an explicit reset
    expect(sanitizePersistedArkoProfile({
      displayName: 'Arko',
      version: 1,
      avatarRef: 'https://oss.example/signed',
      avatarSpecified: true,
    })).toEqual({
      displayName: 'Arko',
      version: 1,
    })

    // Malformed backend avatar values are treated as unspecified so existing custom avatar is preserved
    const malformed = arkoProfileFromData({
      display_name: 'Arko',
      version: 4,
      avatar: 'https://untrusted.example/not-file-asset.png',
    })
    expect(malformed).toEqual({ displayName: 'Arko', version: 4 })
    expect(malformed.avatarSpecified).toBeUndefined()
    expect(mergeArkoProfile(afterPartialSse, malformed)).toBeUndefined()
  })

  it('syncs custom avatar updates and resets across windows via BroadcastChannel with user + environment isolation and stale-ts guard', () => {
    const channels = new Set<{ onmessage: ((ev: MessageEvent) => void) | null }>()
    class FakeBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null
      constructor(_name: string) { channels.add(this) }
      postMessage(data: unknown): void {
        for (const peer of channels) {
          if (peer !== this) peer.onmessage?.({ data } as MessageEvent)
        }
      }
      close(): void { channels.delete(this) }
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)

    const mainStore = new ArkmeArkoProfileStore({ enableCrossWindowSync: true })
    const miniAppStore = new ArkmeArkoProfileStore({ enableCrossWindowSync: true })
    const testEnvSameUserStore = new ArkmeArkoProfileStore({ enableCrossWindowSync: true })
    const otherUserStore = new ArkmeArkoProfileStore({ enableCrossWindowSync: true })

    mainStore.activateUser(1001, 'prod')
    miniAppStore.activateUser(1001, 'prod')
    testEnvSameUserStore.activateUser(1001, 'test')
    otherUserStore.activateUser(2002, 'prod')

    mainStore.setProfile(1001, {
      displayName: 'Arko',
      version: 5,
      avatarRef: 'file_asset://custom_1001',
      avatarSpecified: true,
    }, { environment: 'prod', observedAt: 1000 })

    expect(miniAppStore.getSnapshot().profile?.avatarRef).toBe('file_asset://custom_1001')
    expect(testEnvSameUserStore.getSnapshot().profile).toBeUndefined()
    expect(otherUserStore.getSnapshot().profile).toBeUndefined()

    // Same-version explicit reset at t=2000 propagates to MiniApp window
    miniAppStore.setProfile(1001, {
      displayName: 'Arko',
      version: 5,
      avatarRef: '',
      avatarSpecified: true,
    }, { environment: 'prod', observedAt: 2000 })
    expect(mainStore.getSnapshot().profile?.avatarRef).toBe('')

    // Out-of-order stale same-version response/broadcast (observedAt=1500 < 2000) MUST NOT resurrect deleted avatar
    mainStore.setProfile(1001, {
      displayName: 'Arko',
      version: 5,
      avatarRef: 'file_asset://custom_1001',
      avatarSpecified: true,
    }, { environment: 'prod', observedAt: 1500 })
    expect(mainStore.getSnapshot().profile?.avatarRef).toBe('')

    // Switching environment for the same userId clears stale profile immediately
    mainStore.activateUser(1001, 'test')
    expect(mainStore.getSnapshot().profile).toBeUndefined()
    expect(mainStore.getSnapshot().environment).toBe('test')

    vi.unstubAllGlobals()
  })

  it('deduplicates concurrent foreground sync handles per (store, environment, userId) and ignores stale out-of-order fetches', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-28T00:00:00Z'))
      const store = new ArkmeArkoProfileStore()
      let resolveFirst!: (profile: { displayName: string; version: number; avatarRef: string; avatarSpecified: true }) => void
      const fetcher = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
        .mockResolvedValueOnce({ displayName: 'Arko', version: 2, avatarRef: 'file_asset://a2', avatarSpecified: true })

      // Mounting two handles (e.g. PersistentShell + FloatingArkoCompanion) fires ONLY ONE initial fetch
      const shellHandle = startArkoProfileForegroundSync({
        userId: 42,
        environment: 'prod',
        store,
        fetcher,
        cooldownMs: 10_000,
        visiblePollIntervalMs: 60_000,
      })
      const companionHandle = startArkoProfileForegroundSync({
        userId: 42,
        environment: 'prod',
        store,
        fetcher,
        cooldownMs: 10_000,
        visiblePollIntervalMs: 60_000,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)

      // While first fetch is in flight, a newer explicit reset arrives at t+500ms (same version 1)
      vi.advanceTimersByTime(500)
      store.setProfile(42, { displayName: 'Arko', version: 1, avatarRef: '', avatarSpecified: true }, { environment: 'prod' })
      expect(store.getSnapshot().profile?.avatarRef).toBe('')

      // First fetch (started before reset) resolves late with old custom avatar at version 1 -> MUST NOT resurrect it
      resolveFirst({ displayName: 'Arko', version: 1, avatarRef: 'file_asset://stale_a1', avatarSpecified: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(store.getSnapshot().profile?.avatarRef).toBe('')

      // Stopping one handle keeps the shared sync alive; past cooldown focus fires only ONCE
      companionHandle.stop()
      vi.advanceTimersByTime(11_000)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(store.getSnapshot().profile?.avatarRef).toBe('file_asset://a2')

      // Stopping the final handle tears down all listeners and timers
      shellHandle.stop()
      vi.advanceTimersByTime(70_000)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Arko custom avatar UI surfaces & owner-private boundary', () => {
  it('renders custom avatar in ArkmeArkoAvatar and MentionSuggestionRow, resets to default mark, and keeps Arko代发 badge default', async () => {
    const assetRef = 'file_asset://arko_custom_01'
    mocks.callArkme.mockImplementation(async (op: string, params?: { imageRef?: string; cacheOnly?: boolean }) => {
      if (op === 'image.read' && params?.imageRef === assetRef) {
        return { mediaType: 'image/png', dataBase64: PNG_1X1_BASE64 }
      }
      return undefined
    })

    arkmeAvatarImages.activateScope('prod:11')
    arkmeArkoProfileStore.activateUser(11)
    arkmeArkoProfileStore.setProfile(11, {
      displayName: '小可',
      version: 2,
      avatarRef: assetRef,
      avatarSpecified: true,
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    const agentSourceItem = {
      itemUid: 'm1',
      agentSource: { kind: 'agent', displayName: 'Arko', label: 'Arko代发' },
    } as unknown as ArkmeTimelineItem

    await act(async () => {
      root!.render(
        <div>
          <div data-test="arko-avatar"><ArkmeArkoAvatar size={36} /></div>
          <div data-test="arko-default"><ArkmeArkoAvatar size={36} forceDefault /></div>
          <div data-test="mention-row">
            <ArkmeMentionSuggestionRow
              candidate={{ kind: 'bot', botRef: 'asen', displayName: 'Arko', reservedAgent: 'asen' }}
              active={false}
              styles={{ row: {}, rowActive: {}, avatar: {}, botAvatar: {}, text: {}, name: {}, secondary: {} }}
              onActive={() => undefined}
              onSelect={() => undefined}
            />
          </div>
          <div data-test="agent-source-badge">
            <ArkmeTimelineAgentSourceBadge item={agentSourceItem} />
          </div>
        </div>,
      )
    })

    // Allow microtask image.read resolution to flush
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const avatarImg = host.querySelector('[data-test="arko-avatar"] img') as HTMLImageElement | null
    expect(avatarImg).not.toBeNull()
    expect(avatarImg?.src).toContain(`data:image/png;base64,${PNG_1X1_BASE64}`)
    expect(host.querySelector('[data-test="arko-avatar"] [data-arkme-arko-avatar]')?.getAttribute('data-arkme-arko-avatar')).toBe('custom')

    // forceDefault stays default SVG mark
    expect(host.querySelector('[data-test="arko-default"] img')).toBeNull()
    expect(host.querySelector('[data-test="arko-default"] svg')).not.toBeNull()

    // @Arko mention row shows the same custom avatar
    const mentionImg = host.querySelector('[data-test="mention-row"] img') as HTMLImageElement | null
    expect(mentionImg).not.toBeNull()
    expect(mentionImg?.src).toContain(`data:image/png;base64,${PNG_1X1_BASE64}`)

    // Arko代发 badge NEVER renders the viewer's private custom avatar (privacy boundary)
    expect(host.querySelector('[data-test="agent-source-badge"] img')).toBeNull()
    expect(host.querySelector('[data-test="agent-source-badge"] [data-arkme-agent-source-icon="assistant"]')).not.toBeNull()

    // Explicit reset immediately reverts both ArkmeArkoAvatar and @Arko mention row to default SVG mark
    await act(async () => {
      arkmeArkoProfileStore.setProfile(11, {
        displayName: '小可',
        version: 3,
        avatarRef: '',
        avatarSpecified: true,
      })
    })
    expect(host.querySelector('[data-test="arko-avatar"] img')).toBeNull()
    expect(host.querySelector('[data-test="arko-avatar"] svg')).not.toBeNull()
    expect(host.querySelector('[data-test="mention-row"] img')).toBeNull()
    expect(host.querySelector('[data-test="mention-row"] svg')).not.toBeNull()
  })

  it('renders custom Arko avatar and handles reset across main, quick-window, and miniapp floating companion surfaces', async () => {
    const assetRef = 'file_asset://arko_float_custom_88'
    mocks.authState.auth = { status: 'authenticated', userId: 11, environment: 'prod' }
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => undefined
    }
    mocks.callArkme.mockImplementation(async (op: string, params?: { imageRef?: string }) => {
      if (op === 'arko.profile') {
        return { displayName: '小可', version: 4, avatarRef: assetRef, avatarSpecified: true }
      }
      if (op === 'companion.eligibility') {
        return { eligible: true, killSwitch: false }
      }
      if (op === 'image.read' && params?.imageRef === assetRef) {
        return { mediaType: 'image/png', dataBase64: PNG_1X1_BASE64 }
      }
      return undefined
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(
        <div>
          <div data-test="surface-main">
            <ArkmeFloatingArkoCompanion surface="main" domain="desktop_main" route="/" title="主窗口" />
          </div>
          <div data-test="surface-miniapp">
            <ArkmeFloatingArkoCompanion
              surface="miniapp"
              domain="miniapp_sandbox"
              route="/miniapps/demo"
              title="示例小程序"
              targetId="demo"
              targetName="示例小程序"
            />
          </div>
          <div data-test="surface-quick">
            <ArkmeQuickArkoWindow />
          </div>
        </div>,
      )
    })

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    for (const sel of ['[data-test="surface-main"]', '[data-test="surface-miniapp"]', '[data-test="surface-quick"]']) {
      const customImgs = host.querySelectorAll(`${sel} [data-arkme-arko-avatar="custom"] img`)
      expect(customImgs.length, `expected custom Arko avatar in ${sel}`).toBeGreaterThan(0)
      expect((customImgs[0] as HTMLImageElement).src).toContain(`data:image/png;base64,${PNG_1X1_BASE64}`)
    }

    // Reset avatar -> all three surfaces revert immediately to default SVG mark
    await act(async () => {
      arkmeArkoProfileStore.setProfile(11, {
        displayName: '小可',
        version: 5,
        avatarRef: '',
        avatarSpecified: true,
      })
    })
    for (const sel of ['[data-test="surface-main"]', '[data-test="surface-miniapp"]', '[data-test="surface-quick"]']) {
      expect(host.querySelectorAll(`${sel} [data-arkme-arko-avatar="custom"]`).length).toBe(0)
      expect(host.querySelectorAll(`${sel} [data-arkme-arko-avatar="default"] svg`).length).toBeGreaterThan(0)
    }
  })
})
