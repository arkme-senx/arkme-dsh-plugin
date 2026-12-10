// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/client/api.js', () => ({
  callArkme: vi.fn(async (method: string) => {
    if (method === 'sources.list') return { items: [], hasMore: false }
    return { ok: true }
  }),
}))

import {
  buildLongCaptureCompletenessNotice,
  captureFileExtension,
  captureWebDomLongScreenshot,
  isDesktopScreenshotActionExpired,
  isLongAspectImage,
  sanitizeDomCloneIteratively,
  type DesktopCapturePayload,
} from '../src/client/arko-long-screenshot.js'
import {
  DesktopScreenshotConfirmCard,
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from '../src/client/ArkmeFloatingArkoCompanion.js'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushUi(ms: number = 45): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, ms))
  })
}

function makeScreenshotAction(actionUid: string): DesktopPendingScreenshotAction {
  return {
    sessionId: 1,
    assistantMsgId: 2,
    runUid: `run-${actionUid}`,
    actionUid,
    toolCallId: `tc-${actionUid}`,
    toolName: 'propose_screen_screenshot_share',
    clientActionKind: 'client.screen.screenshot_share.v1',
    policy: {
      schema: 'arkme.screen_screenshot_share.v1',
      delivery_mode: 'pick_target',
    },
  }
}

describe('desktop & web Arko long-screenshot helpers', () => {
  it('detects expiration for both millisecond and second timestamps', () => {
    expect(isDesktopScreenshotActionExpired(undefined, 1_733_840_000_000)).toBe(false)
    expect(isDesktopScreenshotActionExpired(1_733_840_000_000, 1_733_839_999_000)).toBe(false)
    expect(isDesktopScreenshotActionExpired(1_733_840_000_000, 1_733_840_000_000)).toBe(true)
    expect(isDesktopScreenshotActionExpired(1_733_840_000, 1_733_840_001_000)).toBe(true)
    expect(isDesktopScreenshotActionExpired(1_733_840_010, 1_733_840_000_000)).toBe(false)
  })

  it('parses expires_at from raw clientAction payloads (top-level, payload, or policy)', () => {
    const parsed = parseDesktopScreenshotActionFromRaw(
      {
        kind: 'client.screen.screenshot_share.v1',
        action_uid: 'act-exp',
        tool_call_id: 'tc-exp',
        expires_at: 1_733_840_123_000,
        policy: { schema: 'arkme.screen_screenshot_share.v1', delivery_mode: 'pick_target' },
      },
      { sessionId: 1, assistantMsgId: 2, runUid: 'run-exp' },
    )
    expect(parsed?.expiresAt).toBe(1_733_840_123_000)

    const nested = parseDesktopScreenshotActionFromRaw(
      {
        kind: 'client.screen.screenshot_share.v1',
        action_uid: 'act-exp-2',
        tool_call_id: 'tc-exp-2',
        payload: {
          expires_at: 1_733_840_456_000,
          policy: { schema: 'arkme.screen_screenshot_share.v1', delivery_mode: 'pick_target' },
        },
      },
      { sessionId: 1, assistantMsgId: 2, runUid: 'run-exp-2' },
    )
    expect(nested?.expiresAt).toBe(1_733_840_456_000)
  })

  it('identifies long-aspect images and builds honest completeness notices including pixel_budget distinction (F8)', () => {
    expect(isLongAspectImage(1280, 720)).toBe(false)
    expect(isLongAspectImage(400, 850)).toBe(false)
    expect(isLongAspectImage(1280, 4800)).toBe(true)
    expect(captureFileExtension('image/png')).toBe('png')
    expect(captureFileExtension('image/jpeg')).toBe('jpg')

    const payload: DesktopCapturePayload = {
      mode: 'long',
      base64: 'AA==',
      dataUrl: 'data:image/png;base64,AA==',
      mimeType: 'image/png',
      width: 1200,
      height: 6000,
      slices: 5,
      truncated: true,
      truncatedReason: 'height_cap',
      frameKind: 'miniapp-iframe',
      blockedCrossOriginImages: 2,
      blockedIframes: 1,
    }
    const notice = buildLongCaptureCompletenessNotice(payload)
    expect(notice).toContain('沙箱小程序内容')
    expect(notice).toContain('8 屏 / 12000px')
    expect(notice).toContain('2 张受跨域策略限制')
    expect(notice).toContain('1 个跨域内嵌子框架')

    const scaledNotice = buildLongCaptureCompletenessNotice({
      ...payload,
      truncatedReason: 'pixel_budget',
      blockedCrossOriginImages: 0,
      blockedIframes: 0,
    })
    expect(scaledNotice).toContain('页面内容完整')
    expect(scaledNotice).not.toContain('自动封顶')
  })

  it('honors AbortSignal cancellation immediately during web DOM capture', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    const res = await captureWebDomLongScreenshot({ signal: ctrl.signal })
    expect(res).toEqual({
      ok: false,
      code: 'cancelled',
      error: '已停止长图截取',
    })
  })

  it('sanitizes deep (>48 levels) subtrees iteratively and fails closed on node budget cutoff (F4)', () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    try {
      let cur: HTMLElement = root
      for (let depth = 0; depth < 60; depth++) {
        const child = document.createElement('div')
        cur.appendChild(child)
        cur = child
      }
      const deepPw = document.createElement('input')
      deepPw.type = 'password'
      deepPw.value = 'DEEP_60_SECRET'
      const deepShipping = document.createElement('input')
      deepShipping.name = 'shipping'
      deepShipping.value = 'Hangzhou-310000'
      const deepSensitive = document.createElement('span')
      deepSensitive.setAttribute('data-sensitive', 'true')
      deepSensitive.textContent = 'SENSITIVE_TOKEN_60'
      const deepIframe = document.createElement('iframe')
      deepIframe.src = 'https://evil.example/embed'
      cur.append(deepPw, deepShipping, deepSensitive, deepIframe)

      const clone = root.cloneNode(true) as HTMLElement
      const out = sanitizeDomCloneIteratively(root, clone)
      expect(out.blockedIframes).toBe(1)
      expect(out.truncatedNodes).toBe(0)
      const html = clone.innerHTML
      expect(html).not.toContain('DEEP_60_SECRET')
      expect(html).not.toContain('SENSITIVE_TOKEN_60')
      expect(html).not.toContain('<iframe')
      expect(html).toContain('••••••')
      expect(html).toContain('Hangzhou-310000')
      expect(html).toContain('受安全隔离限制的内嵌框架')

      const budgetedRoot = document.createElement('div')
      document.body.appendChild(budgetedRoot)
      const keepEl = document.createElement('p')
      keepEl.textContent = 'SAFE_VISIBLE'
      const earlyEl = document.createElement('div')
      const latePw = document.createElement('input')
      latePw.type = 'password'
      latePw.value = 'UNVISITED_PASSWORD'
      const lateSensitive = document.createElement('span')
      lateSensitive.setAttribute('data-sensitive', 'true')
      lateSensitive.textContent = 'UNVISITED_TOKEN'
      earlyEl.append(latePw, lateSensitive)
      budgetedRoot.append(keepEl, earlyEl)

      const budgetedClone = budgetedRoot.cloneNode(true) as HTMLElement
      const cutoff = sanitizeDomCloneIteratively(budgetedRoot, budgetedClone, { maxSanitizeNodes: 2 })
      expect(cutoff.truncatedNodes).toBeGreaterThan(0)
      const budgetedHtml = budgetedClone.innerHTML
      expect(budgetedHtml).toContain('SAFE_VISIBLE')
      expect(budgetedHtml).not.toContain('UNVISITED_PASSWORD')
      expect(budgetedHtml).not.toContain('UNVISITED_TOKEN')
      expect(budgetedClone.querySelectorAll('input').length).toBe(0)
      budgetedRoot.remove()
    } finally {
      root.remove()
    }
  })
})

describe('DesktopScreenshotConfirmCard async capture & mode state machine (F1-F3)', () => {
  let host: HTMLDivElement
  let root: Root
  const originalArkmeArkoFloat = window.arkmeArkoFloat
  const originalMediaDevices = navigator.mediaDevices

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    window.arkmeArkoFloat = originalArkmeArkoFloat
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: originalMediaDevices,
    })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('queues and re-triggers native viewport capture when actionUid changes mid-flight (F1)', async () => {
    const d1 = createDeferred<{ ok: boolean; base64?: string; dataUrl?: string; width?: number; height?: number }>()
    const d2 = createDeferred<{ ok: boolean; base64?: string; dataUrl?: string; width?: number; height?: number }>()
    const captureWindowPage = vi.fn()
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise)

    window.arkmeArkoFloat = {
      captureWindowPage,
      probeLongPage: vi.fn(async () => ({ available: false })),
    }

    await act(async () => {
      root.render(createElement(DesktopScreenshotConfirmCard, {
        action: makeScreenshotAction('act-1'),
        currentPageId: 'p1',
        currentPageTitle: 'Page 1',
        onResolved: () => {},
      }))
    })
    await flushUi()
    expect(captureWindowPage).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(createElement(DesktopScreenshotConfirmCard, {
        action: makeScreenshotAction('act-2'),
        currentPageId: 'p2',
        currentPageTitle: 'Page 2',
        onResolved: () => {},
      }))
    })
    await flushUi()
    expect(captureWindowPage).toHaveBeenCalledTimes(1)

    await act(async () => {
      d1.resolve({ ok: true, base64: 'U1RBTEUx', dataUrl: 'data:image/png;base64,STALE1', width: 400, height: 300 })
    })
    await flushUi(70)
    expect(captureWindowPage).toHaveBeenCalledTimes(2)
    expect(host.querySelector('img')?.getAttribute('src')).not.toBe('data:image/png;base64,STALE1')

    await act(async () => {
      d2.resolve({ ok: true, base64: 'RlJFU0gy', dataUrl: 'data:image/png;base64,FRESH2', width: 500, height: 400 })
    })
    await flushUi()
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,FRESH2')
  })

  it('restores viewport preview & tab selection when long capture is aborted (F2)', async () => {
    const dLong = createDeferred<{ ok: boolean; code?: string; error?: string }>()
    const abortLongPage = vi.fn(async () => ({ ok: true }))
    window.arkmeArkoFloat = {
      captureWindowPage: vi.fn(async () => ({
        ok: true,
        base64: 'VklFV1BPUlQ=',
        dataUrl: 'data:image/png;base64,VIEWPORT_OK',
        width: 800,
        height: 600,
      })),
      probeLongPage: vi.fn(async () => ({
        available: true,
        frameKind: 'main',
        estimatedPages: 3,
      })),
      captureLongPage: vi.fn(() => dLong.promise),
      abortLongPage,
    }

    await act(async () => {
      root.render(createElement(DesktopScreenshotConfirmCard, {
        action: makeScreenshotAction('act-abort-long'),
        currentPageId: 'p1',
        currentPageTitle: 'Long Page',
        onResolved: () => {},
      }))
    })
    await flushUi(70)
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,VIEWPORT_OK')

    const longTab = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('截整页长图'))
    expect(longTab).toBeTruthy()
    await act(async () => {
      longTab!.click()
    })
    await flushUi(50)
    const stopBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('停止截取'))
    expect(stopBtn).toBeTruthy()

    await act(async () => {
      stopBtn!.click()
    })
    expect(abortLongPage).toHaveBeenCalledTimes(1)

    await act(async () => {
      dLong.resolve({ ok: false, code: 'cancelled', error: 'cancelled' })
    })
    await flushUi()
    const viewportTab = Array.from(host.querySelectorAll('button[role="tab"]')).find(btn => btn.textContent === '当前屏')
    expect(viewportTab?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,VIEWPORT_OK')
  })

  it('drops stale getDisplayMedia stream and stops its tracks after actionUid switch (F3)', async () => {
    delete window.arkmeArkoFloat
    const dStream = createDeferred<MediaStream>()
    const stopSpy = vi.fn()
    const getDisplayMedia = vi.fn(() => dStream.promise)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getDisplayMedia },
    })

    await act(async () => {
      root.render(createElement(DesktopScreenshotConfirmCard, {
        action: makeScreenshotAction('browser-1'),
        currentPageId: 'web-1',
        currentPageTitle: 'Web 1',
        onResolved: () => {},
      }))
    })
    await flushUi()

    const capBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('截取当前标签页'))
    expect(capBtn).toBeTruthy()
    await act(async () => {
      capBtn!.click()
    })
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(createElement(DesktopScreenshotConfirmCard, {
        action: makeScreenshotAction('browser-2'),
        currentPageId: 'web-2',
        currentPageTitle: 'Web 2',
        onResolved: () => {},
      }))
    })
    await flushUi()

    await act(async () => {
      dStream.resolve({
        getTracks: () => [{ stop: stopSpy }],
      } as unknown as MediaStream)
    })
    await flushUi()

    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('img')).toBeNull()
    const newCapBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('截取当前标签页'))
    expect(newCapBtn?.disabled).toBe(false)
  })
})
