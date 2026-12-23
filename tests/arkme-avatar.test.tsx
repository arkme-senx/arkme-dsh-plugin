import { ArkmeBotAvatarFallback } from '../src/client/ArkmeBotIdentity.js'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmeDirectorySourceAvatar,
  ArkmeSourceAvatar,
  ArkmeUserAvatar,
} from '../src/client/ArkmeAvatar.js'
import { arkmeAvatarImages } from '../src/client/avatar-image-runtime.js'
import { arkmePersonalAvatarRef } from '../src/client/self-role-presentation.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

function tick(): Promise<void> {
  return Promise.resolve()
}

function imageDataUrl(value: string): string {
  return `data:image/png;base64,${Buffer.from(value).toString('base64')}`
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('ArkmeAvatar', () => {
  let scopeRevision = 0

  beforeEach(() => {
    scopeRevision += 1
    arkmeAvatarImages.activateScope(`test:${String(scopeRevision)}`)
    mocks.callArkme.mockReset()
    mocks.callArkme.mockImplementation(async (_operation: string, input: { imageRef: string }) => ({
      mediaType: 'image/png',
      dataBase64: Buffer.from(input.imageRef).toString('base64'),
    }))
  })

  afterEach(() => { arkmeAvatarImages.activateScope(undefined) })

  it('drops a role photo immediately when switching to a default avatar, including a late response', async () => {
    const pending = deferred<{ mediaType: string; dataBase64: string }>()
    mocks.callArkme.mockImplementation(async (_operation: string, input: { imageRef: string }) => input.imageRef === 'file_asset://pending-role'
      ? pending.promise : { mediaType: 'image/png', dataBase64: Buffer.from('role-photo').toString('base64') })
    let renderer!: ReactTestRenderer
    const fallback = { kind: 'phone_default', colorIndex: 0, label: '?' } as const
    await act(async () => { renderer = create(<ArkmeUserAvatar avatarRef="file_asset://ready-role" fallback={fallback} />); await tick() })
    expect(renderer.root.findAllByType('img')).toHaveLength(1)
    await act(async () => { renderer.update(<ArkmeUserAvatar fallback={fallback} />) })
    expect(renderer.root.findAllByType('img')).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('?')
    await act(async () => { renderer.update(<ArkmeUserAvatar avatarRef="file_asset://pending-role" fallback={fallback} />) })
    await act(async () => { renderer.update(<ArkmeUserAvatar fallback={fallback} />) })
    await act(async () => { pending.resolve({ mediaType: 'image/png', dataBase64: Buffer.from('late').toString('base64') }); await tick() })
    expect(renderer.root.findAllByType('img')).toHaveLength(0)
    await act(async () => { renderer.unmount() })
  })

  it('preserves a valid historical self avatar and falls back to current self only for device-local or empty refs', async () => {
    const profile = { avatarRef: 'current-self-avatar' }
    mocks.callArkme.mockImplementation(async (_operation: string, input: { imageRef: string }) => {
      if (input.imageRef === 'file_asset://old_avatar_42') {
        return { mediaType: 'image/png', dataBase64: Buffer.from('historical-photo').toString('base64') }
      }
      if (input.imageRef === profile.avatarRef) {
        return { mediaType: 'image/png', dataBase64: Buffer.from('current-photo').toString('base64') }
      }
      throw new Error('Unexpected avatar ref: ' + input.imageRef)
    })
    for (const [avatarRef, expectedPhoto] of [
      ['file_asset://old_avatar_42', 'historical-photo'],
      ['arkme-self-role-image-v1.device-a', 'current-photo'],
      [undefined, 'current-photo'],
    ] as const) {
      const item = { isMe: true, ...(avatarRef === undefined ? {} : { avatarRef }) }
      let renderer!: ReactTestRenderer
      try {
        await act(async () => {
          renderer = create(<ArkmeUserAvatar avatarRef={arkmePersonalAvatarRef(item, profile)!} />)
          await tick()
          await tick()
        })
        expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl(expectedPhoto))
      } finally {
        act(() => renderer?.unmount())
      }
    }
    expect(mocks.callArkme).toHaveBeenCalledTimes(2)
    expect(mocks.callArkme).toHaveBeenCalledWith('image.read', { imageRef: 'file_asset://old_avatar_42', cacheOnly: true })
    expect(mocks.callArkme).toHaveBeenCalledWith('image.read', { imageRef: profile.avatarRef }, undefined, { priority: 'background', avatarDownload: true })
  })

  it('uses the Flutter Bot icon for a Bot without an image, and its image when available', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<ArkmeUserAvatar senderKind="bot" />) })
    expect(renderer.root.findAllByType(ArkmeBotAvatarFallback)).toHaveLength(1)
    expect(mocks.callArkme).not.toHaveBeenCalled()
    await act(async () => { renderer.update(<ArkmeUserAvatar senderKind="bot" avatarRef="bot-avatar" />); await tick(); await tick() })
    expect(renderer.root.findAllByType('img')).toHaveLength(1)
    expect(renderer.root.findAllByType(ArkmeBotAvatarFallback)).toHaveLength(0)
    act(() => renderer.unmount())
  })

  it('renders a cached user avatar on the first frame when re-entering the page', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeUserAvatar avatarRef="avatar-user-a" fallback={{ kind: 'default' }} />)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByType('img')).toHaveLength(1)

    act(() => { renderer.unmount() })
    const second = create(<ArkmeUserAvatar avatarRef="avatar-user-a" fallback={{ kind: 'default' }} />)

    expect(second.root.findAllByType('img')).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('image.read', { imageRef: 'avatar-user-a' }, undefined, { priority: 'background', avatarDownload: true })
    act(() => { second.unmount() })
  })

  it('renders a cached source avatar on the first frame when the source is mounted again', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeSourceAvatar kind="single" avatarRef="avatar-source-a" />)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByType('img')).toHaveLength(1)

    act(() => { renderer.unmount() })
    const second = create(<ArkmeSourceAvatar kind="single" avatarRef="avatar-source-a" />)

    expect(second.root.findAllByType('img')).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('image.read', { imageRef: 'avatar-source-a' }, undefined, { priority: 'background', avatarDownload: true })
    act(() => { second.unmount() })
  })

  it.each(['single', 'group'] as const)('shows a %s source avatar cached before its lazy subscription starts', async kind => {
    vi.useFakeTimers()
    let reportVisible!: () => void
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        reportVisible = () => { callback([{ isIntersecting: true }]) }
      }
      observe() {}
      disconnect() {}
    })
    const avatarRef = 'avatar-loaded-by-another-component'
    let renderer: ReactTestRenderer | undefined
    try {
      await act(async () => {
        renderer = create(kind === 'single'
          ? <ArkmeSourceAvatar kind="single" avatarRef={avatarRef} />
          : <ArkmeSourceAvatar kind="group" avatarRefs={[avatarRef]} />,
        { createNodeMock: () => ({}) })
      })
      expect(renderer!.root.findAllByType('img')).toHaveLength(0)

      // Another group/member avatar finishes loading while this row is not subscribed.
      await act(async () => { await arkmeAvatarImages.load(avatarRef) })
      expect(arkmeAvatarImages.current(avatarRef)).toBe(imageDataUrl(avatarRef))
      expect(renderer!.root.findAllByType('img')).toHaveLength(0)

      await act(async () => { reportVisible() })

      expect(renderer!.root.findByType('img').props.src).toBe(imageDataUrl(avatarRef))
      expect(mocks.callArkme).toHaveBeenCalledTimes(1)
      await act(async () => { await arkmeAvatarImages.revalidateActive() })
      expect(renderer!.root.findByType('img').props.src).toBe(imageDataUrl(avatarRef))
    } finally {
      act(() => { renderer?.unmount() })
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('does not reload unchanged group slots when only computedAtMillis changes', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const first = {
      memberCount: 1,
      strategy: 'owner_recent_speakers_v1',
      computedAtMillis: 1,
      slots: [{ avatarRef: 'avatar-a' }],
    }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeSourceAvatar kind="group" groupAvatar={first} />)
      await tick()
      await tick()
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    now.mockReturnValue(13 * 60 * 1000)

    await act(async () => {
      renderer.update(<ArkmeSourceAvatar kind="group" groupAvatar={{ ...first, computedAtMillis: 2 }} />)
      await tick()
    })
    now.mockRestore()

    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('avatar-a'))
    act(() => { renderer.unmount() })
  })

  it('keeps the last image while active avatar revalidation is pending and applies changed content', async () => {
    mocks.callArkme.mockResolvedValueOnce({
      mediaType: 'image/png',
      dataBase64: Buffer.from('old').toString('base64'),
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeUserAvatar avatarRef="avatar-a" />)
      await tick()
      await tick()
    })
    const pending = deferred<{ mediaType: string; dataBase64: string }>()
    mocks.callArkme.mockImplementationOnce(async () => await pending.promise)

    let refresh!: Promise<void>
    await act(async () => {
      refresh = arkmeAvatarImages.revalidateActive()
      await tick()
    })
    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('old'))

    await act(async () => {
      pending.resolve({
        mediaType: 'image/png',
        dataBase64: Buffer.from('new').toString('base64'),
      })
      await refresh
    })
    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('new'))
    act(() => { renderer.unmount() })
  })

  it('keeps the last image when active avatar revalidation fails', async () => {
    mocks.callArkme.mockResolvedValueOnce({
      mediaType: 'image/png',
      dataBase64: Buffer.from('old').toString('base64'),
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeUserAvatar avatarRef="avatar-a" />)
      await tick()
      await tick()
    })
    mocks.callArkme.mockRejectedValueOnce(new Error('offline'))

    await act(async () => { await arkmeAvatarImages.revalidateActive() })

    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('old'))
    act(() => { renderer.unmount() })
  })

  it('reloads the same mounted ref after an authenticated account scope change', async () => {
    mocks.callArkme
      .mockResolvedValueOnce({ mediaType: 'image/png', dataBase64: Buffer.from('old').toString('base64') })
      .mockResolvedValueOnce({ mediaType: 'image/png', dataBase64: Buffer.from('new').toString('base64') })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeUserAvatar avatarRef="avatar-a" />)
      await tick()
      await tick()
    })

    await act(async () => {
      arkmeAvatarImages.activateScope('prod:next-account')
      await vi.waitFor(() => {
        expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('new'))
      })
    })

    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('new'))
    act(() => { renderer.unmount() })
  })

  it('does not render an old-account image when its in-flight read completes after a scope change', async () => {
    const pending = deferred<{ mediaType: string; dataBase64: string }>()
    mocks.callArkme.mockImplementationOnce(async () => await pending.promise)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeUserAvatar avatarRef="avatar-a" />)
      await tick()
    })

    await act(async () => { arkmeAvatarImages.activateScope('test:new-account') })
    await act(async () => {
      pending.resolve({
        mediaType: 'image/png',
        dataBase64: Buffer.from('old-account').toString('base64'),
      })
      await vi.waitFor(() => {
        expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('avatar-a'))
      })
    })

    expect(renderer.root.findByType('img').props.src).toBe(imageDataUrl('avatar-a'))
    expect(renderer.root.findByType('img').props.src).not.toBe(imageDataUrl('old-account'))
    act(() => { renderer.unmount() })
  })

  it('renders an empty group presentation from the explicit semantic kind', () => {
    const renderer = create(<ArkmeSourceAvatar kind="group" />)

    expect(renderer.root.findAll(node => node.props['data-arkme-group-avatar-count'] === 1)).toHaveLength(1)
    act(() => { renderer.unmount() })
  })

  it('derives Source avatar presentation from source kind instead of optional field presence', async () => {
    const group = create(<ArkmeDirectorySourceAvatar source={{
      kind: 'group_chat', avatarRef: 'must-not-be-used-as-a-group-member',
    }} />)
    expect(group.root.findAll(node => node.props['data-arkme-group-avatar-count'] === 1)).toHaveLength(1)
    expect(mocks.callArkme).not.toHaveBeenCalled()
    act(() => { group.unmount() })

    let privateChat!: ReactTestRenderer
    await act(async () => {
      privateChat = create(<ArkmeDirectorySourceAvatar source={{
        kind: 'private_chat', avatarRef: 'private-avatar',
        groupAvatar: { memberCount: 2, strategy: 'unexpected', computedAtMillis: 1, slots: [] },
      }} />)
      await tick()
      await tick()
    })
    expect(privateChat.root.findAll(node => node.props['data-arkme-group-avatar-count'] !== undefined)).toHaveLength(0)
    expect(mocks.callArkme).toHaveBeenCalledWith('image.read', { imageRef: 'private-avatar' }, undefined, { priority: 'background', avatarDownload: true })
    act(() => { privateChat.unmount() })
  })
})
