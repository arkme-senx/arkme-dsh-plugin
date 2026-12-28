// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md

export interface DesktopCapturePayload {
  mode: 'viewport' | 'long'
  base64: string
  dataUrl: string
  mimeType: 'image/png' | 'image/jpeg'
  width: number
  height: number
  slices?: number | undefined
  totalCssHeight?: number | undefined
  capturedCssHeight?: number | undefined
  truncated?: boolean | undefined
  truncatedReason?: 'height_cap' | 'pixel_budget' | 'infinite_stream' | 'size_cap' | 'stopped' | undefined
  isInfiniteStream?: boolean | undefined
  hasStickyHeader?: boolean | undefined
  blockedCrossOriginImages?: number | undefined
  blockedIframes?: number | undefined
  frameKind?: 'main' | 'miniapp-iframe' | 'subframe' | 'web-dom' | undefined
}

export interface DesktopLongCaptureProbe {
  available: boolean
  frameKind?: 'main' | 'miniapp-iframe' | 'subframe' | 'web-dom' | undefined
  mode?: 'document' | 'element' | undefined
  clientWidth?: number | undefined
  clientHeight?: number | undefined
  scrollHeight?: number | undefined
  estimatedPages?: number | undefined
  isInfiniteStream?: boolean | undefined
  hasStickyHeader?: boolean | undefined
  reason?: string | undefined
}

export interface DesktopLongCaptureProgress {
  captureId: string
  phase: 'probing' | 'capturing' | 'stitching' | 'encoding'
  currentSlice: number
  totalSlices: number
}

const MAX_WEB_SCREENS = 8
const MAX_WEB_HEIGHT_CSS = 12_000
const MAX_WEB_CANVAS_PIXELS = 36_000_000
const SAFARI_WEB_CANVAS_PIXELS = 14_000_000
const MAX_WEB_PNG_BYTES = 8 * 1024 * 1024
const MAX_SINGLE_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_STYLE_NODES = 3500
const MAX_STYLE_DEPTH = 16
const MAX_SANITIZE_DEPTH = 256
const MAX_SANITIZE_NODES = 15_000
const IMAGE_FETCH_TIMEOUT_MS = 8000
const IMAGE_FETCH_CONCURRENCY = 4
const MIN_OVERFLOW_CSS = 48

const EXCLUDE_SELECTOR = '[data-arko-companion="true"], [data-sensitive], [aria-hidden="true"], script, noscript, style[data-arko-ignore]'
const OTP_NAME_RE = /(?:^|[-_\s.])(otp|totp|pin|passcode|verification|verify[-_]?code|auth[-_]?code|secret|token|cvv|cvc)(?:$|[-_\s.])/i

export function isDesktopScreenshotActionExpired(expiresAt: number | undefined, nowMs: number = Date.now()): boolean {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) return false
  const ms = expiresAt < 1e12 ? expiresAt * 1000 : expiresAt
  return nowMs >= ms
}

export function isLongAspectImage(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false
  return height / width > 2.0 && height >= 900
}

export function captureFileExtension(mimeType: 'image/png' | 'image/jpeg'): 'png' | 'jpg' {
  return mimeType === 'image/jpeg' ? 'jpg' : 'png'
}

export function buildLongCaptureCompletenessNotice(payload: DesktopCapturePayload): string | null {
  if (payload.mode !== 'long') return null
  const notices: string[] = []
  if (payload.frameKind === 'miniapp-iframe') {
    notices.push('已整页截取沙箱小程序内容')
  }
  if (payload.isInfiniteStream) {
    notices.push('当前为流式/动态加载列表，仅截取已加载内容（未自动触发翻页）')
  } else if (payload.truncatedReason === 'height_cap' || payload.truncatedReason === 'size_cap') {
    notices.push('页面较长，已按 8 屏 / 12000px 安全预算自动封顶')
  } else if (payload.truncatedReason === 'pixel_budget') {
    notices.push('页面像素面积较大，已按安全预算自动微调清晰度（页面内容完整）')
  } else if (payload.truncatedReason === 'stopped') {
    notices.push('已按停止操作保留已截取段落')
  }
  if ((payload.blockedCrossOriginImages ?? 0) > 0) {
    notices.push(`${payload.blockedCrossOriginImages} 张受跨域策略限制的外部图片已用占位块替代`)
  }
  if ((payload.blockedIframes ?? 0) > 0) {
    notices.push(`${payload.blockedIframes} 个跨域内嵌子框架已保留安全占位框`)
  }
  return notices.length > 0 ? notices.join('；') : null
}

export async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl)
  const rawBlob = await res.blob()
  if (rawBlob.type === 'image/png') return rawBlob
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return rawBlob
  const bitmap = await createImageBitmap(rawBlob)
  try {
    const scale = Math.min(1, Math.sqrt(SAFARI_WEB_CANVAS_PIXELS / Math.max(1, bitmap.width * bitmap.height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return rawBlob
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const pngBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    return pngBlob ?? rawBlob
  } finally {
    bitmap.close()
  }
}

// ---------------- Plain-browser (web.jiwo.cc) DOM long-screenshot fallback ----------------

function isElementVisible(el: Element): boolean {
  const st = getComputedStyle(el)
  return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0.05
}

function findPrimaryWebTarget(): {
  kind: 'cross_origin_iframe' | 'scrollable' | 'none'
  el?: HTMLElement
  mode?: 'document' | 'element'
  rect?: { x: number; y: number; width: number; height: number }
  scrollHeight?: number
  isInfiniteStream?: boolean
} {
  if (typeof document === 'undefined' || typeof window === 'undefined') return { kind: 'none' }
  const vw = window.innerWidth || document.documentElement.clientWidth || 0
  const vh = window.innerHeight || document.documentElement.clientHeight || 0
  if (vw < 180 || vh < 160) return { kind: 'none' }

  // Check if a visible cross-origin iframe (such as MiniApp player) dominates the screen in plain browser
  const iframes = Array.from(document.querySelectorAll('iframe'))
  for (const frame of iframes) {
    if (frame.closest('[data-arko-companion="true"]') || !isElementVisible(frame)) continue
    const r = frame.getBoundingClientRect()
    const w = Math.min(vw, r.right) - Math.max(0, r.left)
    const h = Math.min(vh, r.bottom) - Math.max(0, r.top)
    if (w >= 240 && h >= 220) {
      const cx = Math.max(0, r.left) + w * 0.5
      const cy = Math.max(0, r.top) + h * 0.5
      const stack = (document.elementsFromPoint ? document.elementsFromPoint(cx, cy) : [])
        .filter(el => !el.closest('[data-arko-companion="true"]'))
      if (stack[0] === frame) {
        try {
          if (!frame.contentDocument) return { kind: 'cross_origin_iframe' }
        } catch {
          return { kind: 'cross_origin_iframe' }
        }
      }
    }
  }

  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-miniapp-settings-panel="true"]'))
    .filter((el): el is HTMLElement => el instanceof HTMLElement && !el.closest('[data-arko-companion="true"]') && isElementVisible(el))
  let modalRoot: HTMLElement | null = null
  let bestModalScore = -1
  for (const d of dialogs) {
    if (d.querySelector('iframe')) continue
    const r = d.getBoundingClientRect()
    const w = Math.min(vw, r.right) - Math.max(0, r.left)
    const h = Math.min(vh, r.bottom) - Math.max(0, r.top)
    if (w < 200 || h < 180) continue
    const zi = parseInt(getComputedStyle(d).zIndex || '0', 10) || 0
    const score = zi * 10_000 + w * h
    if (score > bestModalScore) {
      bestModalScore = score
      modalRoot = d
    }
  }

  const candidates: Array<{
    el: HTMLElement
    mode: 'document' | 'element'
    rect: { x: number; y: number; width: number; height: number }
    scrollHeight: number
    score: number
    isInfiniteStream: boolean
  }> = []

  const docEl = (document.scrollingElement || document.documentElement) as HTMLElement | null
  if (!modalRoot && docEl) {
    const ov = docEl.scrollHeight - vh
    if (ov >= MIN_OVERFLOW_CSS) {
      candidates.push({
        el: docEl,
        mode: 'document',
        rect: { x: 0, y: 0, width: vw, height: vh },
        scrollHeight: docEl.scrollHeight,
        score: vw * vh * Math.log(1 + ov),
        isInfiniteStream: Boolean(docEl.querySelector('[data-arkme-windowed-timeline], [data-arkme-windowed-list], [role="feed"]')),
      })
    }
  }

  const scope = modalRoot || document.body
  if (scope) {
    const nodes = modalRoot ? [modalRoot, ...Array.from(modalRoot.querySelectorAll('*'))] : Array.from(scope.querySelectorAll('*'))
    const lim = Math.min(nodes.length, 4500)
    for (let i = 0; i < lim; i++) {
      const node = nodes[i]
      if (!(node instanceof HTMLElement) || node === docEl || node === document.body) continue
      if (node.closest('[data-arko-companion="true"], [data-sensitive]')) continue
      const st = getComputedStyle(node)
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') continue
      if (!isElementVisible(node)) continue
      const ov = node.scrollHeight - node.clientHeight
      if (ov < MIN_OVERFLOW_CSS || node.clientHeight < 160) continue
      const r = node.getBoundingClientRect()
      const x1 = Math.max(0, r.left), y1 = Math.max(0, r.top)
      const x2 = Math.min(vw, r.right), y2 = Math.min(vh, r.bottom)
      const w = x2 - x1, h = y2 - y1
      if (w < 180 || h < 160) continue
      const isStream = Boolean(
        node.closest('[data-arkme-windowed-timeline], [data-arkme-windowed-list], [role="feed"], [data-virtual-list]')
        || node.querySelector('[data-arkme-windowed-timeline], [data-arkme-windowed-list], [role="feed"]'),
      )
      candidates.push({
        el: node,
        mode: 'element',
        rect: { x: x1, y: y1, width: w, height: h },
        scrollHeight: node.scrollHeight,
        score: w * h * Math.log(1 + ov) * (modalRoot ? 1.5 : 1),
        isInfiniteStream: isStream,
      })
    }
  }

  if (candidates.length === 0) return { kind: 'none' }
  candidates.sort((a, b) => b.score - a.score)
  const chosen = candidates[0]!
  return {
    kind: 'scrollable',
    el: chosen.el,
    mode: chosen.mode,
    rect: chosen.rect,
    scrollHeight: chosen.scrollHeight,
    isInfiniteStream: chosen.isInfiniteStream,
  }
}

export function probeWebDomLongScreenshot(): DesktopLongCaptureProbe {
  const found = findPrimaryWebTarget()
  if (found.kind === 'cross_origin_iframe') {
    return { available: false, reason: 'cross_origin_iframe' }
  }
  if (found.kind !== 'scrollable' || !found.rect || !found.scrollHeight) {
    return { available: false, reason: 'not_scrollable' }
  }
  const estimatedPages = Math.min(
    MAX_WEB_SCREENS,
    Math.max(1, Math.ceil(found.scrollHeight / Math.max(1, found.rect.height))),
  )
  return {
    available: true,
    frameKind: 'web-dom',
    ...(found.mode ? { mode: found.mode } : {}),
    clientWidth: Math.round(found.rect.width),
    clientHeight: Math.round(found.rect.height),
    scrollHeight: Math.round(found.scrollHeight),
    estimatedPages,
    isInfiniteStream: Boolean(found.isInfiniteStream),
  }
}

function isSensitiveInput(el: Element): boolean {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false
  if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') return true
  const ac = (el.getAttribute('autocomplete') || '').toLowerCase()
  if (ac.includes('one-time-code') || ac.includes('current-password') || ac.includes('new-password')) return true
  const nameId = `${el.name || ''} ${el.id || ''} ${el.getAttribute('data-testid') || ''}`
  return OTP_NAME_RE.test(nameId) || el.hasAttribute('data-sensitive')
}

function sanitizeSvgCssUrls(value: string): string {
  return value.replace(/url\((['"]?)([^)'"]+)\1\)/gi, (_m, q: string, rawUrl: string) => {
    const trimmed = rawUrl.trim()
    if (trimmed.startsWith('data:') || trimmed.startsWith('#')) return `url(${q}${trimmed}${q})`
    return 'none'
  })
}

async function fetchImageAsDataUrl(
  url: string,
  budget: { usedBytes: number },
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return null
  if (url.startsWith('data:')) return url
  const timeoutCtrl = new AbortController()
  const onParentAbort = () => timeoutCtrl.abort()
  signal?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => timeoutCtrl.abort(), IMAGE_FETCH_TIMEOUT_MS)
  try {
    const parsed = new URL(url, window.location.href)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const sameOrigin = parsed.origin === window.location.origin
    const resp = await fetch(parsed.href, {
      mode: sameOrigin ? 'same-origin' : 'cors',
      credentials: sameOrigin ? 'include' : 'omit',
      signal: timeoutCtrl.signal,
    })
    if (!resp.ok || !resp.body) return null
    const contentLen = Number(resp.headers.get('content-length') || '0')
    if (contentLen > MAX_SINGLE_IMAGE_BYTES || budget.usedBytes + contentLen > MAX_TOTAL_IMAGE_BYTES) {
      await resp.body.cancel().catch(() => {})
      return null
    }
    const reader = resp.body.getReader()
    const chunks: Uint8Array[] = []
    let received = 0
    while (true) {
      if (timeoutCtrl.signal.aborted) {
        await reader.cancel().catch(() => {})
        return null
      }
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        received += value.byteLength
        if (received > MAX_SINGLE_IMAGE_BYTES || budget.usedBytes + received > MAX_TOTAL_IMAGE_BYTES) {
          await reader.cancel().catch(() => {})
          return null
        }
        chunks.push(value)
      }
    }
    budget.usedBytes += received
    const blob = new Blob(chunks as BlobPart[], { type: resp.headers.get('content-type') || 'image/png' })
    return await new Promise<string | null>(resolve => {
      const fr = new FileReader()
      fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null)
      fr.onerror = () => resolve(null)
      fr.readAsDataURL(blob)
    })
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}

/**
 * Iteratively sanitize and inline styles across a cloned DOM tree using BFS.
 * Fail-closed: excess subtrees beyond depth/node safety caps are removed from `dstRoot`
 * rather than left unredacted in serialized SVG output.
 */
export function sanitizeDomCloneIteratively(
  srcRoot: Element,
  dstRoot: Element,
  options?: {
    maxStyleNodes?: number
    maxStyleDepth?: number
    maxSanitizeNodes?: number
    maxSanitizeDepth?: number
  },
): {
  blockedIframes: number
  imageJobs: Array<{ dst: HTMLImageElement; srcUrl: string }>
  truncatedNodes: number
} {
  const maxStyleNodes = options?.maxStyleNodes ?? MAX_STYLE_NODES
  const maxStyleDepth = options?.maxStyleDepth ?? MAX_STYLE_DEPTH
  const maxSanitizeNodes = options?.maxSanitizeNodes ?? MAX_SANITIZE_NODES
  const maxSanitizeDepth = options?.maxSanitizeDepth ?? MAX_SANITIZE_DEPTH

  let styleCount = 0
  let blockedIframes = 0
  let visitedNodes = 0
  let truncatedNodes = 0
  const imageJobs: Array<{ dst: HTMLImageElement; srcUrl: string }> = []

  const queue: Array<{ srcParent: Element; dstParent: Element; depth: number }> = [
    { srcParent: srcRoot, dstParent: dstRoot, depth: 0 },
  ]

  for (let head = 0; head < queue.length; head++) {
    const { srcParent, dstParent, depth } = queue[head]!
    const srcChildren = Array.from(srcParent.children)
    const dstChildren = Array.from(dstParent.children)
    for (let k = srcChildren.length; k < dstChildren.length; k++) {
      dstChildren[k]!.remove()
    }
    const len = Math.min(srcChildren.length, dstChildren.length)
    for (let i = 0; i < len; i++) {
      const s = srcChildren[i]!
      const d = dstChildren[i]!
      if (depth > maxSanitizeDepth || visitedNodes >= maxSanitizeNodes) {
        d.remove()
        truncatedNodes += 1
        continue
      }
      visitedNodes += 1
      if (s.matches(EXCLUDE_SELECTOR)) {
        d.remove()
        continue
      }
      if (s.tagName === 'IFRAME' || s.tagName === 'OBJECT' || s.tagName === 'EMBED') {
        blockedIframes += 1
        const ph = document.createElement('div')
        const r = s.getBoundingClientRect()
        ph.setAttribute(
          'style',
          `width:${Math.max(120, Math.round(r.width))}px;height:${Math.max(80, Math.round(r.height))}px;background:#f1f5f9;border:1px dashed #cbd5e1;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:12px;`,
        )
        ph.textContent = '受安全隔离限制的内嵌框架'
        d.replaceWith(ph)
        continue
      }
      const cs = getComputedStyle(s)
      if (cs.display === 'none' || cs.visibility === 'hidden') {
        d.remove()
        continue
      }
      if (depth <= maxStyleDepth && styleCount < maxStyleNodes) {
        styleCount += 1
        let cssText = ''
        for (let k = 0; k < cs.length; k++) {
          const prop = cs[k]!
          let val = cs.getPropertyValue(prop)
          if (!val) continue
          if (prop === 'position' && (val === 'fixed' || val === 'sticky')) val = 'static'
          if (val.includes('url(')) val = sanitizeSvgCssUrls(val)
          cssText += `${prop}:${val};`
        }
        d.setAttribute('style', cssText)
      }
      if (s.tagName === 'CANVAS' && s instanceof HTMLCanvasElement) {
        try {
          const snapUrl = s.toDataURL('image/png')
          const snapImg = document.createElement('img')
          snapImg.setAttribute('style', d.getAttribute('style') || '')
          snapImg.style.width = `${Math.max(1, Math.round(s.getBoundingClientRect().width))}px`
          snapImg.style.height = `${Math.max(1, Math.round(s.getBoundingClientRect().height))}px`
          snapImg.src = snapUrl
          d.replaceWith(snapImg)
        } catch {
          // tainted canvas fallback: leave blank box
        }
        continue
      }
      if (isSensitiveInput(s)) {
        if (d instanceof HTMLTextAreaElement) {
          d.value = '••••••'
          d.textContent = '••••••'
        } else if (d instanceof HTMLInputElement) {
          d.value = '••••••'
          d.setAttribute('value', '••••••')
        } else {
          d.textContent = '••••••'
        }
      } else if (d instanceof HTMLTextAreaElement && s instanceof HTMLTextAreaElement) {
        d.value = s.value || ''
        d.textContent = s.value || ''
      } else if (d instanceof HTMLInputElement && s instanceof HTMLInputElement) {
        d.setAttribute('value', s.value || '')
      }
      if (s instanceof HTMLImageElement && d instanceof HTMLImageElement) {
        const srcUrl = s.currentSrc || s.src || ''
        if (srcUrl) imageJobs.push({ dst: d, srcUrl })
      }
      if (s.children.length > 0 && d.children.length > 0) {
        queue.push({ srcParent: s, dstParent: d, depth: depth + 1 })
      }
    }
  }

  return { blockedIframes, imageJobs, truncatedNodes }
}

const ROOT_LAYOUT_SKIP_PROPS = new Set([
  'width',
  'height',
  'min-width',
  'min-height',
  'max-width',
  'max-height',
  'inline-size',
  'block-size',
  'min-inline-size',
  'min-block-size',
  'max-inline-size',
  'max-block-size',
  'overflow',
  'overflow-x',
  'overflow-y',
  'overflow-block',
  'overflow-inline',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'scrollbar-width',
  'scrollbar-gutter',
  'contain',
  'clip',
  'clip-path',
])

export async function captureWebDomLongScreenshot(options?: {
  signal?: AbortSignal
  onProgress?: (progress: DesktopLongCaptureProgress) => void
  captureId?: string
}): Promise<{ ok: true; payload: DesktopCapturePayload } | { ok: false; code: string; error: string }> {
  const signal = options?.signal
  const captureId = options?.captureId || `web-${Date.now()}`
  if (signal?.aborted) return { ok: false, code: 'cancelled', error: '已停止长图截取' }

  const target = findPrimaryWebTarget()
  if (target.kind === 'cross_origin_iframe') {
    return {
      ok: false,
      code: 'cross_origin_iframe',
      error: '浏览器安全策略不允许整页拼接跨域小程序框架；请点击「截取当前标签页」或使用即我桌面客户端截取小程序长图',
    }
  }
  if (target.kind !== 'scrollable' || !target.el || !target.rect) {
    return { ok: false, code: 'not_scrollable', error: '当前页面内容无需长屏展开' }
  }

  const targetEl = target.el
  const width = Math.max(240, Math.min(1920, Math.round(target.rect.width)))
  const rawHeight = Math.min(target.scrollHeight ?? targetEl.scrollHeight, MAX_WEB_HEIGHT_CSS, Math.round(target.rect.height) * MAX_WEB_SCREENS)
  const truncatedByHeight = (target.scrollHeight ?? targetEl.scrollHeight) > rawHeight
  const totalHeight = Math.max(200, Math.round(rawHeight))

  options?.onProgress?.({ captureId, phase: 'probing', currentSlice: 0, totalSlices: 1 })

  // Synchronously clone & redact sensitive fields before any async IO
  const clone = targetEl.cloneNode(true) as HTMLElement
  const bgColor = getComputedStyle(targetEl).backgroundColor || getComputedStyle(document.body).backgroundColor || '#ffffff'
  const rootCs = getComputedStyle(targetEl)
  let rootCssText = ''
  for (let k = 0; k < rootCs.length; k++) {
    const prop = rootCs[k]!
    if (ROOT_LAYOUT_SKIP_PROPS.has(prop)) continue
    let val = rootCs.getPropertyValue(prop)
    if (!val) continue
    if (prop === 'position' && (val === 'fixed' || val === 'sticky')) val = 'static'
    if (val.includes('url(')) val = sanitizeSvgCssUrls(val)
    rootCssText += `${prop}:${val};`
  }
  clone.setAttribute('style', rootCssText)

  const { blockedIframes, imageJobs } = sanitizeDomCloneIteratively(targetEl, clone)
  clone.style.width = `${width}px`
  clone.style.height = 'auto'
  clone.style.maxHeight = 'none'
  clone.style.overflow = 'visible'
  clone.style.scrollbarWidth = 'none'
  clone.style.margin = '0'
  clone.style.backgroundColor = bgColor === 'rgba(0, 0, 0, 0)' ? '#ffffff' : bgColor
  if (signal?.aborted) return { ok: false, code: 'cancelled', error: '已停止长图截取' }
  let blockedCrossOriginImages = 0
  const budget = { usedBytes: 0 }
  let jobIdx = 0
  const runWorker = async () => {
    while (jobIdx < imageJobs.length) {
      if (signal?.aborted) return
      const curIdx = jobIdx++
      const job = imageJobs[curIdx]!
      const dataUrl = await fetchImageAsDataUrl(job.srcUrl, budget, signal)
      if (signal?.aborted) return
      if (dataUrl) {
        job.dst.src = dataUrl
        job.dst.removeAttribute('srcset')
      } else {
        blockedCrossOriginImages += 1
        job.dst.removeAttribute('src')
        job.dst.removeAttribute('srcset')
        job.dst.style.background = '#f1f5f9'
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(IMAGE_FETCH_CONCURRENCY, Math.max(1, imageJobs.length)) }, () => runWorker()),
  )
  if (signal?.aborted) return { ok: false, code: 'cancelled', error: '已停止长图截取' }

  const wrapper = document.createElement('div')
  wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
  wrapper.style.width = `${width}px`
  wrapper.style.background = clone.style.backgroundColor || '#ffffff'
  wrapper.appendChild(clone)
  const serialized = new XMLSerializer().serializeToString(wrapper)

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua)
  const maxPixels = isSafari ? SAFARI_WEB_CANVAS_PIXELS : MAX_WEB_CANVAS_PIXELS
  const baseDpr = Math.min(window.devicePixelRatio || 1, 2)
  const pixelScale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, width * totalHeight * baseDpr * baseDpr)))
  const dpr = Math.max(0.5, baseDpr * pixelScale)
  const outW = Math.max(1, Math.round(width * dpr))
  const outH = Math.max(1, Math.round(totalHeight * dpr))

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) return { ok: false, code: 'capture_failed', error: '画布初始化失败' }
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, outW, outH)

  const tileCssH = totalHeight <= 2800 ? totalHeight : 2800
  const totalSlices = Math.max(1, Math.ceil(totalHeight / tileCssH))

  for (let i = 0; i < totalSlices; i++) {
    if (signal?.aborted) return { ok: false, code: 'cancelled', error: '已停止长图截取' }
    const offsetY = i * tileCssH
    const curTileH = Math.min(tileCssH, totalHeight - offsetY)
    options?.onProgress?.({ captureId, phase: 'capturing', currentSlice: i + 1, totalSlices })

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${curTileH}"><foreignObject x="0" y="0" width="${width}" height="${curTileH}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${curTileH}px;overflow:hidden;"><div style="transform:translateY(-${offsetY}px);transform-origin:0 0;">${serialized}</div></div></foreignObject></svg>`
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      const onAbort = () => {
        el.onload = null
        el.onerror = null
        reject(new Error('cancelled'))
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      el.onload = () => {
        signal?.removeEventListener('abort', onAbort)
        resolve(el)
      }
      el.onerror = () => {
        signal?.removeEventListener('abort', onAbort)
        reject(new Error('SVG tile load failed'))
      }
      el.src = svgUrl
    })
    ctx.drawImage(img, 0, Math.round(offsetY * dpr), outW, Math.round(curTileH * dpr))
  }

  options?.onProgress?.({ captureId, phase: 'encoding', currentSlice: totalSlices, totalSlices })
  let mimeType: 'image/png' | 'image/jpeg' = 'image/png'
  let dataUrl = canvas.toDataURL('image/png')
  let base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
  if (Math.ceil(base64.length * 0.75) > MAX_WEB_PNG_BYTES) {
    mimeType = 'image/jpeg'
    dataUrl = canvas.toDataURL('image/jpeg', 0.88)
    base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '')
  }

  return {
    ok: true,
    payload: {
      mode: 'long',
      base64,
      dataUrl,
      mimeType,
      width: outW,
      height: outH,
      slices: totalSlices,
      ...(target.scrollHeight !== undefined ? { totalCssHeight: target.scrollHeight } : {}),
      capturedCssHeight: totalHeight,
      truncated: truncatedByHeight || Boolean(target.isInfiniteStream) || pixelScale < 0.999,
      ...(target.isInfiniteStream
        ? { truncatedReason: 'infinite_stream' as const }
        : truncatedByHeight
          ? { truncatedReason: 'height_cap' as const }
          : pixelScale < 0.999
            ? { truncatedReason: 'pixel_budget' as const }
            : {}),
      isInfiniteStream: Boolean(target.isInfiniteStream),
      blockedCrossOriginImages,
      blockedIframes,
      frameKind: 'web-dom',
    },
  }
}
