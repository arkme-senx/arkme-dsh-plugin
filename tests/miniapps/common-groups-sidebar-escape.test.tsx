// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callArkmeMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/client/api.js', () => ({
  callArkme: callArkmeMock,
  callArkmeExtensionAsset: vi.fn(),
  openArkmeMiniAppEventStream: vi.fn(() => () => {}),
}))

import { ArkmeMiniAppSidebarPanel } from '../../src/client/ArkmeMiniAppSidebarPanel.js'

const TEST_EXT_ID = 'mp-3d59659d6fbc471d96a07d4e6a28a9cf'

describe('ArkmeMiniAppSidebarPanel + real ArkmeMiniAppPlayerModal Escape coordination (R3-F2)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    callArkmeMock.mockReset()
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-real-sidebar-1',
          sourceKind: 'cloud',
          extensionId: TEST_EXT_ID,
          name: '共同群聊',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [],
          grantedPermissions: [],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'direct',
        }
      }
      return {}
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.querySelectorAll('[data-test-external-modal]').forEach((el) => el.remove())
  })

  it('respects defaultPrevented and external overlays, and closes only sidebar once when unobstructed', async () => {
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId={TEST_EXT_ID}
          title="共同群聊"
          conversationContext={{ kind: 'direct', sourceRef: 'priv-1', titleHint: '张三' }}
          onClose={onClose}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Confirm real player mounted inside sidebar
    expect(host.querySelector('[data-miniapp-player="desktop"][data-miniapp-presentation="sidebar"]')).not.toBeNull()

    // 1. Pre-handled Escape (defaultPrevented = true) must NOT close sidebar or player
    const preHandled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    preHandled.preventDefault()
    await act(async () => {
      document.dispatchEvent(preHandled)
    })
    expect(onClose).not.toHaveBeenCalled()

    // 2. External modal overlay ([aria-modal="true"] outside sidebar) must block Escape dismissal
    const externalModal = document.createElement('div')
    externalModal.setAttribute('aria-modal', 'true')
    externalModal.setAttribute('data-test-external-modal', 'true')
    document.body.appendChild(externalModal)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    externalModal.remove()

    // 3. Unobstructed Escape closes sidebar exactly once (single owner)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
