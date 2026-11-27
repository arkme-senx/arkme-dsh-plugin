// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import { ArkmeMarkdownBody } from '../src/client/ArkmeMarkdownBody.js'
import { arkoMessageMarkTarget } from '../src/client/arko-message-marks.js'
import { captureQuoteAnchor, quoteDigest } from '../src/client/message-quote-selection.js'
import { ArkoLocalMarks } from '../src/services/arko-local-marks.js'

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

describe('Arko workshop job marker quote & underline projection parity (Codex R1-F1 regression)', () => {
  it('captures valid quote anchors and passes Host ArkoLocalMarks canonical + digest verification when message contains workshop job markers', async () => {
    const rawText = '已为你发起表情包创作，请稍候查看进度。\n\n[打工人橘猫](arkme://sticker-workshop/job/swj_quote_1?count=8)'
    const recordedChanges: unknown[] = []
    const localMarks = new ArkoLocalMarks({
      config: { environment: 'test' },
      stateStore: {
        uniqueCode: async () => 'test-secret-code-123456',
        messageMarks: {
          read: () => ({ revision: 0, items: [] }),
          change: (_scope: string, _key: string, _userId: number, _digest: string, change: unknown) => {
            recordedChanges.push(change)
            return { revision: 1, items: [] }
          },
        },
      },
      requireSession: async () => ({ userId: 10001, accessToken: 'tok', refreshToken: 'ref-1' }),
      accountScopedSession: async () => ({ userId: 10001, accessToken: 'tok', refreshToken: 'ref-1' }),
    } as never)

    const markRef = await localMarks.project({
      messageId: 501,
      sessionId: 9001,
      role: 'assistant',
      status: 1,
      runStatus: 'completed',
      text: rawText,
      reasoning: '',
      createdAtMillis: 1795675200000,
      createdRecordUids: [],
    }, 10001)
    expect(typeof markRef).toBe('string')

    // Marker-only assistant messages must not emit an unusable empty mark ref
    const markerOnlyRef = await localMarks.project({
      messageId: 502,
      sessionId: 9001,
      role: 'assistant',
      status: 1,
      runStatus: 'completed',
      text: '[打工人橘猫](arkme://sticker-workshop/job/swj_quote_only?count=8)',
      reasoning: '',
      createdAtMillis: 1795675200000,
      createdRecordUids: [],
    }, 10001)
    expect(markerOnlyRef).toBeUndefined()

    const target = arkoMessageMarkTarget({
      messageId: 501,
      sessionId: 9001,
      localMarkRef: markRef!,
      role: 'assistant',
      status: 'done',
      text: rawText,
      createdAtMillis: 1795675200000,
    }, 'arko:test:10001')
    expect(target).toBeDefined()

    await act(async () => {
      root.render(<div data-arkme-message-content="message">
        <ArkmeMarkdownBody text={rawText} highlightMentions={false} />
      </div>)
    })

    const container = host.querySelector<HTMLElement>('[data-arkme-message-content="message"]')!
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let textNode: Text | null = null
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      if (node.textContent?.includes('表情包创作')) {
        textNode = node
        break
      }
    }
    expect(textNode).not.toBeNull()
    const offset = textNode!.textContent!.indexOf('表情包创作')
    const range = document.createRange()
    range.setStart(textNode!, offset)
    range.setEnd(textNode!, offset + '表情包创作'.length)

    const anchor = {
      ...captureQuoteAnchor(container, range, '表情包创作', target!.item),
      sourceDigest: await quoteDigest(target!.item),
    }
    expect(anchor.text).toBe('表情包创作')

    await expect(localMarks.change('arko:test:10001', markRef!, {
      kind: 'add',
      operationId: 'op_quote_1',
      anchor,
    })).resolves.toEqual({ revision: 1, items: [] })
    expect(recordedChanges).toHaveLength(1)
  })
})
