// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))

import {
  ArkmeSpeakerDingTalkBoundSection,
  clearDingTalkBoundNegativeCacheForSession,
} from '../src/client/ArkmeDingTalkBoundViews.js'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.call.mockReset()
  clearDingTalkBoundNegativeCacheForSession()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  clearDingTalkBoundNegativeCacheForSession()
})

describe('ArkmeDingTalkBoundViews account-isolated LRU negative cache', () => {
  it('does not leak an empty negative-cache entry from account A to account B for the same speakerRef', async () => {
    mocks.call.mockImplementation(async (_op: string, _params: unknown) => [])

    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef="spk_1" speakerName="Alice" />)
    })
    expect(mocks.call).toHaveBeenCalledTimes(1)

    // Same account hits negative cache -> no second RPC.
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef="spk_1" speakerName="Alice" />)
    })
    expect(mocks.call).toHaveBeenCalledTimes(1)

    // Switching to account B must NOT hit account A's negative cache!
    mocks.call.mockImplementationOnce(async () => [{
      bindingId: 'b_22',
      targetKind: 'manual_speaker',
      dingtalkChatName: 'Account B Archive',
      messageCount: 5,
      earliestAt: 1700000000000,
      latestAt: 1700000100000,
      isActive: true,
      canView: true,
      isOwner: true,
      ownerUserId: 22,
      peerHidden: false,
      upgradeReady: false,
      upgradeCounterpartUserId: 0,
    }])
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:22" speakerRef="spk_1" speakerName="Alice" />)
    })
    expect(mocks.call).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('Account B Archive')
  })

  it('evicts the oldest negative-cache entry once LRU capacity (500) is exceeded', async () => {
    mocks.call.mockResolvedValue([])
    for (let i = 0; i < 501; i += 1) {
      await act(async () => {
        root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef={`spk_${i}`} speakerName="X" />)
      })
    }
    expect(mocks.call).toHaveBeenCalledTimes(501)

    // spk_0 was evicted when spk_500 was inserted -> must re-fetch.
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef="spk_0" speakerName="X" />)
    })
    expect(mocks.call).toHaveBeenCalledTimes(502)

    // spk_500 is still cached -> no extra fetch.
    await act(async () => {
      root.render(<ArkmeSpeakerDingTalkBoundSection accountKey="prod:11" speakerRef="spk_500" speakerName="X" />)
    })
    expect(mocks.call).toHaveBeenCalledTimes(502)
  })
})
