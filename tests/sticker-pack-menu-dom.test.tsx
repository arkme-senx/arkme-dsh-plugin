// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'

const { callArkme } = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme }))

const menuModuleCss = readFileSync(
  resolve(process.cwd(), 'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/Menu.module.css'),
  'utf8',
)

const favoriteList = {
  items: [
    {
      fileAssetUid: 'asset-menu-1',
      fileName: 'menu-test.gif',
      mimeType: 'image/gif',
      size: 128,
      fileKind: 1,
      isAnimated: true,
      isAvailable: true,
      mediaRef: 'media:menu-1',
    },
  ],
  itemCount: 1,
  updatedAtMillis: 1,
}

let host: HTMLDivElement
let root: Root
let menuCssNode: HTMLStyleElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100)
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  menuCssNode = document.createElement('style')
  menuCssNode.textContent = menuModuleCss
  document.head.append(menuCssNode)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  menuCssNode.remove()
  callArkme.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ArkmeEmojiPicker favorite context menu z-index layering (Codex F1 regression)', () => {
  it('layers the portaled favorite sticker context menu above the picker panel and handles clicks', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.subscriptions.list') return { revision: 1, items: [] }
      if (operation === 'favorite-stickers.list' || operation === 'favorite-stickers.manage') return favoriteList
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      root.render(<ArkmeEmojiPicker
        disabled={false}
        scopeKey="private:1"
        sourceRef="source:private:1"
        stickerPacksEnabled
        onSelect={() => undefined}
      />)
    })

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择表情"]')!
    await act(async () => { trigger.click() })
    const favTab = document.querySelector<HTMLButtonElement>('button[aria-label="收藏表情"]')!
    await act(async () => { favTab.click() })

    const stickerBtn = document.querySelector<HTMLButtonElement>('button[aria-label="发送menu-test.gif"]')!
    expect(stickerBtn).not.toBeNull()
    await act(async () => {
      stickerBtn.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 240,
        clientY: 240,
      }))
    })

    const panelShell = document.querySelector<HTMLElement>('[data-arkme-emoji-panel-shell="true"]')!
    const menu = document.querySelector<HTMLElement>('[role="menu"][data-arkme-action-menu="true"]')!
    expect(panelShell).not.toBeNull()
    expect(menu).not.toBeNull()
    expect(menu.getAttribute('aria-label')).toBe('收藏表情操作')

    const panelZ = Number(window.getComputedStyle(panelShell).zIndex)
    const menuZ = Number(window.getComputedStyle(menu).zIndex)
    expect(panelZ).toBe(1220)
    expect(menuZ).toBeGreaterThan(panelZ)
    expect(menuZ).toBeLessThan(1250)

    const moveToFront = menu.querySelector<HTMLButtonElement>('button[aria-label="移至最前"]')!
    expect(moveToFront).not.toBeNull()
    await act(async () => { moveToFront.click() })
    expect(callArkme).toHaveBeenCalledWith('favorite-stickers.manage', {
      fileAssetUid: 'asset-menu-1',
      action: 'move-to-front',
    })
  })
})
