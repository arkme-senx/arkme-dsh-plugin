// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn(async () => ({ revision: 1, items: [] })) }))

it('keeps global geometry listeners stable across parent rerenders with new inline callbacks while open (B21)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const docSpy = vi.spyOn(document, 'addEventListener')
  const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
  const winSpy = vi.spyOn(window, 'addEventListener')
  const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(<ArkmeEmojiPicker
        disabled={false} scopeKey="private:1" onSelect={() => undefined}
        getCaretGeometry={() => undefined} getEditorGeometry={() => undefined}
      />)
    })
    const docSel = () => docSpy.mock.calls.filter(([name]) => name === 'selectionchange').length
    const winResize = () => winSpy.mock.calls.filter(([name]) => name === 'resize').length
    const winScroll = () => winSpy.mock.calls.filter(([name]) => name === 'scroll').length
    const beforeOpenSel = docSel()
    const beforeOpenResize = winResize()
    const beforeOpenScroll = winScroll()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="选择表情"]')!.click()
    })
    expect(docSel() - beforeOpenSel).toBe(1)
    expect(winResize() - beforeOpenResize).toBe(1)
    expect(winScroll() - beforeOpenScroll).toBe(1)
    docRemoveSpy.mockClear()
    winRemoveSpy.mockClear()

    await act(async () => {
      root.render(<ArkmeEmojiPicker
        disabled={false} scopeKey="private:1" onSelect={() => undefined}
        getCaretGeometry={() => ({ left: 10, top: 20, right: 12, bottom: 40, width: 2, height: 20 })}
        getEditorGeometry={() => ({ left: 0, top: 0, right: 400, bottom: 80, width: 400, height: 80 })}
      />)
    })
    expect(docSel() - beforeOpenSel).toBe(1)
    expect(winResize() - beforeOpenResize).toBe(1)
    expect(winScroll() - beforeOpenScroll).toBe(1)
    expect(docRemoveSpy.mock.calls.filter(([name]) => name === 'selectionchange')).toHaveLength(0)
    expect(winRemoveSpy.mock.calls.filter(([name]) => name === 'resize' || name === 'scroll')).toHaveLength(0)
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
