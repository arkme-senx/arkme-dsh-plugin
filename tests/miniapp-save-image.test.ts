// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { decodeSafeMiniAppSaveImage, triggerSafeMiniAppSaveImage } from '../src/client/miniapp-save-image.js'

const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe('miniapp mp.ui.saveImage XSS hardening', () => {
  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'JaVaScRiPt:alert(document.domain)',
    'data:text/html,<script>alert(1)</script>',
    'DATA:TEXT/HTML;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:image/svg+xml,<svg onload=alert(1)></svg>',
    'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    'DATA:IMAGE/SVG+XML;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    `DATA:IMAGE/PNG;BASE64,${VALID_PNG_BASE64}`,
    'data:image/png,not-base64',
    'data:image/png;base64,',
    'data:image/png;base64,not!valid*base64',
    'data:image/png;base64,AAA===',
    `data:image/png;base64,${VALID_PNG_BASE64} `,
    'https://evil.example/a.png',
    '',
  ])('blocks unsafe or malformed data_url without invoking anchor.click: %s', raw => {
    const click = vi.fn()
    const createObjectURL = vi.fn()
    const result = triggerSafeMiniAppSaveImage(raw, 'test.png', {
      createObjectURL,
      createAnchor: () => ({ click, href: '', download: '', rel: '' } as unknown as HTMLAnchorElement),
    })
    expect(result.ok).toBe(false)
    expect(click).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it.each([
    ['png', 'image/png', 'miniapp-image.png'],
    ['jpeg', 'image/jpeg', 'miniapp-image.jpg'],
    ['webp', 'image/webp', 'miniapp-image.webp'],
    ['gif', 'image/gif', 'miniapp-image.gif'],
  ] as const)('decodes valid %s data URL into a Blob, downloads via object URL, and revokes it', (subtype, mimeType, fallbackName) => {
    const dataUrl = `data:image/${subtype};base64,${VALID_PNG_BASE64}`
    const decoded = decodeSafeMiniAppSaveImage(dataUrl)
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    expect(decoded.mimeType).toBe(mimeType)
    expect(decoded.blob.type).toBe(mimeType)
    expect(decoded.bytes.byteLength).toBeGreaterThan(0)
    expect(decoded.filename).toBe(fallbackName)

    const click = vi.fn()
    const createObjectURL = vi.fn(() => `blob:test-${subtype}`)
    const revokeObjectURL = vi.fn()
    let pendingRevoke: (() => void) | undefined
    const anchor = { click, href: '', download: '', rel: '' }

    const result = triggerSafeMiniAppSaveImage(dataUrl, '../evil/pic.png', {
      createObjectURL,
      revokeObjectURL,
      createAnchor: () => anchor as unknown as HTMLAnchorElement,
      scheduleRevoke: fn => { pendingRevoke = fn },
    })

    expect(result).toEqual({ ok: true, filename: '_evil_pic.png', mimeType })
    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(anchor.href).toBe(`blob:test-${subtype}`)
    expect(anchor.rel).toBe('noopener')
    expect(click).toHaveBeenCalledOnce()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    pendingRevoke?.()
    expect(revokeObjectURL).toHaveBeenCalledWith(`blob:test-${subtype}`)
  })

  it('revokes object URL immediately if anchor.click throws', () => {
    const revokeObjectURL = vi.fn()
    const result = triggerSafeMiniAppSaveImage(`data:image/png;base64,${VALID_PNG_BASE64}`, 'a.png', {
      createObjectURL: () => 'blob:fail-click',
      revokeObjectURL,
      createAnchor: () => ({ click: () => { throw new Error('blocked') }, href: '', download: '', rel: '' } as unknown as HTMLAnchorElement),
    })
    expect(result).toEqual({ ok: false, error: 'blocked' })
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fail-click')
  })

  it('validates 4 MiB and exact 20 MiB PNG payloads without regex stack overflow, and rejects 20 MiB + 1 byte cleanly', () => {
    const fourMiB = Buffer.alloc(4 * 1024 * 1024, 0x42).toString('base64')
    const decoded4 = decodeSafeMiniAppSaveImage(`data:image/png;base64,${fourMiB}`, 'large.png')
    expect(decoded4.ok).toBe(true)
    if (decoded4.ok) expect(decoded4.bytes.byteLength).toBe(4 * 1024 * 1024)

    const exactTwentyMiB = Buffer.alloc(20 * 1024 * 1024, 0x11).toString('base64')
    const decoded20 = decodeSafeMiniAppSaveImage(`data:image/png;base64,${exactTwentyMiB}`, 'limit.png')
    expect(decoded20.ok).toBe(true)
    if (decoded20.ok) expect(decoded20.bytes.byteLength).toBe(20 * 1024 * 1024)

    const overLimit = Buffer.alloc(20 * 1024 * 1024 + 1, 0x11).toString('base64')
    const decodedOver = decodeSafeMiniAppSaveImage(`data:image/png;base64,${overLimit}`, 'over.png')
    expect(decodedOver.ok).toBe(false)
    if (!decodedOver.ok) expect(decodedOver.error).toContain('过大')
  })
})
