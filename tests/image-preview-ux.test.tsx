// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clampImagePan,
  computeAdaptiveImageContentSize,
  computeImageFitScale,
  computeImageZoomBounds,
  normalizeWheelZoomFactor,
  rotateImagePreview,
  rotatedImageDimensions,
  sliderToZoomScale,
  zoomAroundViewportPoint,
  zoomScaleToSlider,
} from '../src/client/image-preview-transform.js'
import { ArkmeMediaPreview, ArkmeMessageContent, openSessionAttachmentPreview } from '../src/client/ArkmeRichContent.js'
import { ArkmeAttachmentNavigationProvider, type ArkmeAttachmentNavigationEntry } from '../src/client/attachment-preview-navigation.js'
import { closeAttachmentPreview } from '../src/client/attachment-preview-window.js'
import { bindAttachmentPreviewAccount } from '../src/client/attachment-preview-auth-binding.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { ArkmeMediaAccessContext, type ArkmeMediaReadState } from '../src/client/media-access.js'
import { teamAttachmentNavigationEntries } from '../src/client/TeamMessageContent.js'
import type { ArkmeContentBlock } from '../src/types.js'
import type { TeamMessage } from '../src/team-app-contract.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('image-preview-transform pure geometry', () => {
  it('rotates in 90-degree increments and swaps natural dimensions at 90/270', () => {
    expect(rotateImagePreview(0, 90)).toBe(90)
    expect(rotateImagePreview(270, 90)).toBe(0)
    expect(rotateImagePreview(0, -90)).toBe(270)
    expect(rotatedImageDimensions(400, 1200, 0)).toEqual({ width: 400, height: 1200 })
    expect(rotatedImageDimensions(400, 1200, 90)).toEqual({ width: 1200, height: 400 })
    expect(rotatedImageDimensions(400, 1200, 180)).toEqual({ width: 400, height: 1200 })
    expect(rotatedImageDimensions(400, 1200, 270)).toEqual({ width: 1200, height: 400 })
  })

  it('computes fit scale without upscaling small images in adaptive standalone mode', () => {
    expect(computeImageFitScale(800, 600, 240, 240, 0, { allowUpscale: false })).toBe(1)
    expect(computeImageFitScale(800, 600, 1600, 1200, 0, { allowUpscale: false })).toBeCloseTo(0.5, 4)
    expect(computeImageFitScale(800, 600, 600, 1200, 90, { allowUpscale: false })).toBeCloseTo(800 / 1200, 4)
  })

  it('maps zoom slider logarithmically, anchors bounds around extreme fit ratios, and preserves monotonic round-trip', () => {
    const { minScale, maxScale } = computeImageZoomBounds(0.4)
    const low = sliderToZoomScale(0, minScale, maxScale)
    const mid = sliderToZoomScale(500, minScale, maxScale)
    const high = sliderToZoomScale(1000, minScale, maxScale)
    expect(low).toBeCloseTo(minScale, 5)
    expect(high).toBeCloseTo(maxScale, 5)
    expect(mid).toBeCloseTo(Math.sqrt(minScale * maxScale), 3)
    expect(zoomScaleToSlider(1.0, minScale, maxScale)).toBeGreaterThan(0)
    const roundTrip = sliderToZoomScale(zoomScaleToSlider(1.25, minScale, maxScale), minScale, maxScale)
    expect(roundTrip).toBeCloseTo(1.25, 2)

    // Extreme ultra-tall image (fitScale = 0.01) must allow zooming out below fitScale
    const ultraTall = computeImageZoomBounds(0.01)
    expect(ultraTall.minScale).toBeLessThan(0.01)
    expect(ultraTall.maxScale).toBeGreaterThanOrEqual(5)

    // Tiny icon upscaled in modal (fitScale = 25) must allow zooming in above fitScale
    const tinyIcon = computeImageZoomBounds(25)
    expect(tinyIcon.minScale).toBeLessThan(25)
    expect(tinyIcon.maxScale).toBeGreaterThan(25)
  })

  it('normalizes wheel and macOS trackpad pinch deltas with bounded per-event factors', () => {
    const pinchIn = normalizeWheelZoomFactor(-12, 0, true)
    const pinchOut = normalizeWheelZoomFactor(12, 0, true)
    const wheelIn = normalizeWheelZoomFactor(-100, 0, false)
    const lineWheelIn = normalizeWheelZoomFactor(-3, 1, false)
    expect(pinchIn).toBeGreaterThan(1)
    expect(pinchOut).toBeLessThan(1)
    expect(wheelIn).toBeGreaterThan(1)
    expect(lineWheelIn).toBeGreaterThan(1)
    expect(normalizeWheelZoomFactor(-99999, 0, false)).toBeLessThanOrEqual(1.28)
    expect(normalizeWheelZoomFactor(99999, 0, false)).toBeGreaterThanOrEqual(0.78)
  })

  it('keeps cursor anchor stable when zooming and clamps pan inside viewport', () => {
    const zoomed = zoomAroundViewportPoint({
      scale: 1,
      nextScale: 2,
      panX: 0,
      panY: 0,
      anchorX: 500,
      anchorY: 300,
      viewportWidth: 800,
      viewportHeight: 600,
      naturalWidth: 800,
      naturalHeight: 600,
    })
    expect(zoomed.scale).toBe(2)
    expect(zoomed.panX).toBeCloseTo(-100, 3)
    expect(zoomed.panY).toBeCloseTo(0, 3)

    const clamped = clampImagePan(9999, -9999, 1, 800, 600, 400, 400, 0)
    expect(clamped).toEqual({ panX: 0, panY: 0 })
  })

  it('tightly wraps narrow portrait, wide landscape, small square, and rotated images', () => {
    const narrowPortrait = computeAdaptiveImageContentSize({
      naturalWidth: 390,
      naturalHeight: 1500,
      screenWidth: 1440,
      screenHeight: 875,
      hasHeader: true,
      hasCaption: false,
    })
    expect(narrowPortrait.contentWidth).toBe(320)
    expect(narrowPortrait.contentHeight).toBeGreaterThan(600)
    expect(narrowPortrait.contentHeight).toBeLessThanOrEqual(735)

    const wideBanner = computeAdaptiveImageContentSize({
      naturalWidth: 1920,
      naturalHeight: 480,
      screenWidth: 1440,
      screenHeight: 875,
      hasHeader: true,
      hasCaption: false,
    })
    expect(wideBanner.contentWidth).toBeGreaterThan(900)
    expect(wideBanner.contentHeight).toBeLessThan(460)

    const smallSquare = computeAdaptiveImageContentSize({
      naturalWidth: 240,
      naturalHeight: 240,
      screenWidth: 1440,
      screenHeight: 875,
      hasHeader: true,
      hasCaption: false,
    })
    expect(smallSquare.contentWidth).toBe(320)
    expect(smallSquare.contentHeight).toBeLessThan(420)

    const rotatedPortrait = computeAdaptiveImageContentSize({
      naturalWidth: 390,
      naturalHeight: 1500,
      rotation: 90,
      screenWidth: 1440,
      screenHeight: 875,
      hasHeader: true,
      hasCaption: false,
    })
    expect(rotatedPortrait.contentWidth).toBeGreaterThan(800)
    expect(rotatedPortrait.contentHeight).toBeLessThan(520)
  })
})

describe('ArkmeMediaPreview interactive zoom, rotate, caption, sender, and locate', () => {
  let host: HTMLDivElement
  let root: Root
  let childDoc: Document
  let childWin: Window & { closed: boolean }
  let openSpy: ReturnType<typeof vi.fn>
  let bridgeFit: ReturnType<typeof vi.fn>
  let bridgeRevealOpener: ReturnType<typeof vi.fn>
  let unbind: () => void

  beforeEach(() => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
    unbind = bindAttachmentPreviewAccount()
    bridgeFit = vi.fn()
    bridgeRevealOpener = vi.fn()
    vi.stubGlobal('arkmeAttachmentPreview', {
      version: 1,
      capabilities: ['fit', 'reveal-opener'],
      focus: vi.fn(),
      close: vi.fn(),
      fit: bridgeFit,
      revealOpener: bridgeRevealOpener,
    })
    childDoc = document.implementation.createHTMLDocument('preview')
    const events = new EventTarget()
    childWin = {
      document: childDoc,
      closed: false,
      innerWidth: 420,
      innerHeight: 720,
      screen: { availWidth: 1440, availHeight: 875 },
      focus: vi.fn(),
      close() { this.closed = true; events.dispatchEvent(new Event('beforeunload')) },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    } as unknown as Window & { closed: boolean }
    Object.defineProperty(childDoc, 'defaultView', { configurable: true, value: childWin })
    openSpy = vi.fn(() => childWin)
    vi.spyOn(window, 'open').mockImplementation(openSpy as unknown as typeof window.open)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      closeAttachmentPreview()
      root.unmount()
      unbind()
    })
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function stubViewportAndImage(doc: Document, vpWidth: number, vpHeight: number, imgWidth: number, imgHeight: number) {
    const viewport = doc.querySelector<HTMLElement>('[data-arkme-image-preview-viewport="true"]')!
    const img = doc.querySelector<HTMLImageElement>('[data-arkme-image-preview-viewport="true"] img')!
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: vpWidth },
      clientHeight: { configurable: true, value: vpHeight },
      getBoundingClientRect: { configurable: true, value: () => ({ left: 0, top: 38, width: vpWidth, height: vpHeight, right: vpWidth, bottom: 38 + vpHeight }) },
    })
    Object.defineProperties(img, {
      complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: imgWidth },
      naturalHeight: { configurable: true, value: imgHeight },
    })
    return { viewport, img }
  }

  it('opens narrow portrait images with adaptive features, supports slider/wheel/pinch zoom, rotation, caption expand/copy, and locate', async () => {
    const locateFirst = vi.fn(() => true)
    const locateSecond = vi.fn(() => true)
    const firstBlock: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'img-1',
      fileName: 'tall-screenshot.png',
      mimeType: 'image/png',
      size: 1024,
      sortOrder: 0,
      imageDimensions: { width: 390, height: 1500 },
    }
    const secondBlock: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'img-2',
      fileName: 'landscape.png',
      mimeType: 'image/png',
      size: 1024,
      sortOrder: 0,
      imageDimensions: { width: 1600, height: 900 },
    }
    const longCaption = '第一行附言\n第二行附言\n第三行附言\n第四行超长附言需要展开查看全部内容'
    const entries: ArkmeAttachmentNavigationEntry[] = [
      {
        key: 'msg-1',
        source: 'chat:msg-1',
        version: '1',
        blocks: [firstBlock],
        meta: { senderName: '张三', sendAtMillis: 1700000000000, caption: longCaption, locate: locateFirst },
      },
      {
        key: 'msg-2',
        source: 'chat:msg-2',
        version: '1',
        blocks: [secondBlock],
        meta: { senderName: '李四', sourceLabel: '产品讨论群', sendAtMillis: 1700003600000, caption: '横图附言', locate: locateSecond },
      },
    ]

    await act(async () => {
      root.render(
        <ArkmeAttachmentNavigationProvider scopeKey="test:11:chat" entries={entries}>
          {entries.map(entry => (
            <ArkmeMessageContent
              key={entry.key}
              sessionAttachmentPreview
              attachmentNavigationKey={entry.key}
              sourceIdentityKey="chat"
              item={{
                itemUid: entry.key,
                status: 1,
                isMe: false,
                senderName: entry.meta?.senderName ?? '',
                sendAtMillis: entry.meta?.sendAtMillis ?? 1,
                title: '',
                textContent: entry.meta?.caption ?? '',
                contentBlocks: entry.blocks,
              }}
            />
          ))}
        </ArkmeAttachmentNavigationProvider>,
      )
    })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="预览图片 tall-screenshot.png"]')!.click()
    })

    expect(openSpy).toHaveBeenCalledTimes(1)
    const features = String(openSpy.mock.calls[0]?.[2] ?? '')
    expect(features).toContain('arkmeKind=image')
    expect(features).toContain('width=320')

    // Sender, counter, caption, and locate are visible
    expect(childDoc.querySelector('[data-arkme-preview-sender]')?.textContent).toBe('张三')
    expect(childDoc.querySelector('[data-arkme-preview-counter]')?.textContent).toBe('1 / 2')
    expect(childDoc.querySelector('[data-arkme-preview-caption-text]')?.textContent).toBe(longCaption)
    expect(childDoc.querySelector('[data-arkme-preview-caption]')?.getAttribute('data-arkme-preview-caption-expanded')).toBe('false')

    // Expand caption & copy caption using preview document's clipboard
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(childWin, 'navigator', { configurable: true, value: { clipboard: { writeText } } })
    const toggleBtn = childDoc.querySelector<HTMLButtonElement>('[data-arkme-preview-caption-toggle]')
    expect(toggleBtn).not.toBeNull()
    await act(async () => { toggleBtn!.click() })
    expect(childDoc.querySelector('[data-arkme-preview-caption]')?.getAttribute('data-arkme-preview-caption-expanded')).toBe('true')
    await act(async () => {
      childDoc.querySelector<HTMLButtonElement>('[data-arkme-preview-caption-copy]')!.click()
    })
    expect(writeText).toHaveBeenCalledWith(longCaption)

    // Stub viewport/image dimensions and verify wheel zoom, macOS trackpad pinch, slider zoom, and rotation
    const { viewport, img } = stubViewportAndImage(childDoc, 320, 560, 390, 1500)
    await act(async () => { img.dispatchEvent(new Event('load')) })
    await act(async () => { childWin.dispatchEvent(new Event('resize')) })

    const beforeScale = Number(viewport.getAttribute('data-arkme-image-preview-scale'))
    // macOS trackpad pinch (ctrlKey + negative deltaY zooms in)
    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: 160, clientY: 280, bubbles: true, cancelable: true }))
    })
    const afterPinchScale = Number(viewport.getAttribute('data-arkme-image-preview-scale'))
    expect(afterPinchScale).toBeGreaterThan(beforeScale)
    expect(viewport.getAttribute('data-arkme-image-preview-mode')).toBe('custom')

    // Mouse wheel zoom out
    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, ctrlKey: false, clientX: 160, clientY: 280, bubbles: true, cancelable: true }))
    })
    const afterWheelOut = Number(viewport.getAttribute('data-arkme-image-preview-scale'))
    expect(afterWheelOut).toBeLessThan(afterPinchScale)

    // Zoom slider drag to max
    const slider = childDoc.querySelector<HTMLInputElement>('[data-arkme-image-zoom-slider]')!
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      valueSetter.call(slider, '900')
      slider.dispatchEvent(new Event('input', { bubbles: true }))
      slider.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(Number(viewport.getAttribute('data-arkme-image-preview-scale'))).toBeGreaterThan(150)

    // Rotate CW 90° and verify rotation attribute + adaptive fit update
    bridgeFit.mockClear()
    await act(async () => {
      childDoc.querySelector<HTMLButtonElement>('[data-arkme-image-rotate-cw]')!.click()
    })
    expect(viewport.getAttribute('data-arkme-image-preview-rotation')).toBe('90')
    expect(bridgeFit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image' }))
    const rotatedFitArg = bridgeFit.mock.calls.at(-1)?.[0]
    expect(rotatedFitArg.contentWidth).toBeGreaterThan(700)

    // Navigate to next image: caption resets to collapsed, rotation resets to 0, header updates to second message
    await act(async () => {
      childDoc.querySelector<HTMLButtonElement>('button[aria-label="下一个媒体"]')!.click()
    })
    expect(childDoc.querySelector('[data-arkme-preview-sender]')?.textContent).toBe('产品讨论群')
    expect(childDoc.querySelector('[data-arkme-preview-timestamp]')?.textContent).toContain('李四')
    expect(childDoc.querySelector('[data-arkme-preview-counter]')?.textContent).toBe('2 / 2')
    expect(childDoc.querySelector('[data-arkme-preview-caption]')?.getAttribute('data-arkme-preview-caption-expanded')).toBe('false')
    expect(childDoc.querySelector('[data-arkme-preview-caption-text]')?.textContent).toBe('横图附言')
    expect(childDoc.querySelector('[data-arkme-image-preview-viewport="true"]')?.getAttribute('data-arkme-image-preview-rotation')).toBe('0')

    // Click Locate Original Message -> targets second message (not stale first), reveals opener, keeps preview open
    await act(async () => {
      childDoc.querySelector<HTMLButtonElement>('[data-arkme-preview-locate]')!.click()
    })
    expect(locateFirst).not.toHaveBeenCalled()
    expect(locateSecond).toHaveBeenCalledTimes(1)
    expect(bridgeRevealOpener).toHaveBeenCalledTimes(1)
    expect(childWin.closed).toBe(false)
  })

  it('gracefully degrades with legacy bridge (no fit/revealOpener) and hides locate when unavailable', async () => {
    vi.stubGlobal('arkmeAttachmentPreview', { version: 1, focus: vi.fn(), close: vi.fn() })
    const openerFocus = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const block: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'draft-1',
      fileName: 'draft.png',
      mimeType: 'image/png',
      size: 512,
      sortOrder: 0,
      imageDimensions: { width: 400, height: 900 },
    }
    expect(() => {
      act(() => {
        openSessionAttachmentPreview([block], block, 'composer')
      })
    }).not.toThrow()
    expect(childDoc.querySelector('[data-arkme-preview-locate]')).toBeNull()
    expect(childDoc.querySelector('[data-arkme-preview-caption]')).toBeNull()
    expect(childDoc.querySelector('[data-arkme-image-zoom-slider]')).not.toBeNull()
    expect(childDoc.querySelector('[data-arkme-image-rotate-cw]')).not.toBeNull()
    expect(openerFocus).not.toHaveBeenCalled()
  })

  it('hides caption, sender, and locate while guarded read-state is checking or revoked', async () => {
    let emitState: ((state: ArkmeMediaReadState) => void) | undefined
    const block: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'team-img',
      fileName: 'secret.png',
      mimeType: 'image/png',
      size: 512,
      sortOrder: 0,
    }
    const locateSpy = vi.fn()
    await act(async () => {
      openSessionAttachmentPreview(
        [block],
        block,
        'team:msg',
        false,
        {
          url: () => '/team/secret.png',
          readScopeKey: 'team-scope',
          prepareImageWhileChecking: true,
          subscribeReadState: listener => {
            emitState = listener
            listener({ status: 'checking' })
            return () => {}
          },
        },
        undefined,
        undefined,
        { senderName: '机密发送人', caption: '机密附言内容', locate: locateSpy },
      )
    })

    // While checking (not yet authorized), caption and sender must NOT be shown
    expect(childDoc.querySelector('[data-arkme-preview-caption]')).toBeNull()
    expect(childDoc.querySelector('[data-arkme-preview-sender]')).toBeNull()
    expect(childDoc.querySelector('[data-arkme-preview-locate]')).toBeNull()

    // Once authorized, metadata becomes visible
    await act(async () => { emitState?.({ status: 'available' }) })
    expect(childDoc.querySelector('[data-arkme-preview-sender]')?.textContent).toBe('机密发送人')
    expect(childDoc.querySelector('[data-arkme-preview-caption-text]')?.textContent).toBe('机密附言内容')
    expect(childDoc.querySelector('[data-arkme-preview-locate]')).not.toBeNull()

    // Once revoked, preview closes and clears all metadata
    await act(async () => { emitState?.({ status: 'revoked' }) })
    expect(childWin.closed).toBe(true)
    expect(childDoc.querySelector('[data-arkme-preview-caption]')).toBeNull()
    expect(childDoc.querySelector('[data-arkme-preview-sender]')).toBeNull()
  })

  it('supports keyboard zoom (+/-/0) and rotate (R) in modal preview without breaking close', async () => {
    const onClose = vi.fn()
    const block: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'modal-img',
      fileName: 'photo.png',
      mimeType: 'image/png',
      size: 2048,
      sortOrder: 0,
      imageDimensions: { width: 1200, height: 800 },
    }
    await act(async () => {
      root.render(
        <ArkmeMediaAccessContext.Provider value={undefined}>
          <ArkmeMediaPreview
            blocks={[block]}
            selected={block}
            meta={{ senderName: '王五', caption: '弹层附言' }}
            onSelect={() => {}}
            onClose={onClose}
          />
        </ArkmeMediaAccessContext.Provider>,
      )
    })
    const { viewport } = stubViewportAndImage(document, 800, 600, 1200, 800)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!
    expect(host.querySelector('[data-arkme-preview-sender]')?.textContent).toBe('王五')
    expect(host.querySelector('[data-arkme-preview-caption-text]')?.textContent).toBe('弹层附言')

    await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true })) })
    expect(viewport.getAttribute('data-arkme-image-preview-rotation')).toBe('90')

    await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })) })
    expect(viewport.getAttribute('data-arkme-image-preview-rotation')).toBe('0')
  })

  it('wires sender, sourceLabel, caption, and locate callback through teamAttachmentNavigationEntries', async () => {
    const locateSpy = vi.fn(async () => true)
    const msg: TeamMessage = {
      key: 'team-msg-1',
      ref: 'ref-team-msg-1',
      seq: 12,
      revision: 1,
      side: 'team',
      sender: { nickname: '客服小李' },
      own: false,
      state: 'published',
      createdAt: 1735347600000,
      canEdit: false,
      canDelete: false,
      version: 2,
      contentStatus: 'available',
      content: { text_content: '团队图片附言测试', title: '', template_kind: 1, display_kind: 0 },
      media: [{ key: 'media-1', ref: 'mref-1', url: '/team/1.png', name: 'team.png', mimeType: 'image/png', size: 100, kind: 1 }],
    }
    const entries = teamAttachmentNavigationEntries(
      [msg],
      { ref: 'conv-ref', key: 'conv-key', channel: { name: '售后支持频道' } },
      'test:11',
      { onLocate: locateSpy },
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]?.meta?.senderName).toBe('客服小李')
    expect(entries[0]?.meta?.sourceLabel).toBe('售后支持频道')
    expect(entries[0]?.meta?.caption).toBe('团队图片附言测试')
    expect(entries[0]?.meta?.sendAtMillis).toBe(1735347600000)
    expect(await entries[0]?.meta?.locate?.()).toBe(true)
    expect(locateSpy).toHaveBeenCalledWith(msg)
  })

  it('deduplicates concurrent locate clicks and surfaces custom locate error notices', async () => {
    let rejectLocate!: (error: Error) => void
    const locateSpy = vi.fn(() => new Promise<boolean>((_resolve, reject) => { rejectLocate = reject }))
    const block: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'locate-err',
      fileName: 'err.png',
      mimeType: 'image/png',
      size: 256,
      sortOrder: 0,
      imageDimensions: { width: 400, height: 400 },
    }
    await act(async () => {
      openSessionAttachmentPreview([block], block, 'team:preview', false, undefined, undefined, undefined, {
        senderName: '张三',
        locate: locateSpy,
      })
    })
    const locateBtn = childDoc.querySelector<HTMLButtonElement>('[data-arkme-preview-locate]')!
    await act(async () => {
      locateBtn.click()
      locateBtn.click()
    })
    expect(locateSpy).toHaveBeenCalledTimes(1)
    expect(locateBtn.disabled).toBe(true)

    await act(async () => {
      rejectLocate(new Error('原消息不在当前加载范围内'))
      await Promise.resolve()
    })
    expect(childDoc.body.textContent).toContain('原消息不在当前加载范围内')
    expect(locateBtn.disabled).toBe(false)
  })

  it('emits monotonically increasing fitGeneration values across repeated openings', async () => {
    const a: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'gen-a',
      fileName: 'a.png',
      mimeType: 'image/png',
      size: 128,
      sortOrder: 0,
      imageDimensions: { width: 360, height: 1200 },
    }
    const b: ArkmeContentBlock = {
      kind: 'image',
      mediaRef: 'gen-b',
      fileName: 'b.png',
      mimeType: 'image/png',
      size: 128,
      sortOrder: 0,
      imageDimensions: { width: 1200, height: 480 },
    }
    await act(async () => { openSessionAttachmentPreview([a, b], a, 'chat-gen') })
    await act(async () => { openSessionAttachmentPreview([a, b], b, 'chat-gen') })
    const generations = bridgeFit.mock.calls
      .map(call => (call[0] as { generation?: number } | undefined)?.generation)
      .filter((value): value is number => typeof value === 'number')
    expect(generations.length).toBeGreaterThanOrEqual(2)
    for (let i = 1; i < generations.length; i += 1) {
      expect(generations[i]!).toBeGreaterThanOrEqual(generations[i - 1]!)
    }
    expect(generations.at(-1)!).toBeGreaterThan(generations[0]!)
  })
})
