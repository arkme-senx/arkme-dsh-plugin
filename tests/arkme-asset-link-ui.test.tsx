// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act, useContext } from 'react'
import { ArkmeClientError } from '../src/client/api.js'
import { ArkmeAssetLinkHost } from '../src/client/ArkmeAssetLinkHost.js'
import { ArkmeMediaAccessContext } from '../src/client/media-access.js'
import {
  arkmeAssetLinkStore,
  openArkmeAssetLink,
  resetArkmeAssetLinkStateForTests,
} from '../src/client/arkme-asset-link-open.js'
import { ArkmeLinkText } from '../src/client/ArkmeLinkText.js'
import { ArkmeMarkdownBody } from '../src/client/ArkmeMarkdownBody.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import type { ArkmeResolvedAssetLink } from '../src/arkme-asset-link.js'

const callArkmeMock = vi.fn()
const showAttachmentPreviewMock = vi.fn()
const closeAttachmentPreviewMock = vi.fn()
const closeAttachmentPreviewSourceMock = vi.fn()
let previewBridgeAvailable = false

vi.mock('../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/api.js')>('../src/client/api.js')
  return {
    ...actual,
    callArkme: (...args: unknown[]) => callArkmeMock(...args),
  }
})

vi.mock('../src/client/attachment-preview-window.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/attachment-preview-window.js')>('../src/client/attachment-preview-window.js')
  return {
    ...actual,
    attachmentPreviewBridge: () => (previewBridgeAvailable ? { version: 1, focus: vi.fn(), close: vi.fn() } : undefined),
    showAttachmentPreview: (...args: unknown[]) => showAttachmentPreviewMock(...args),
    closeAttachmentPreview: (...args: unknown[]) => closeAttachmentPreviewMock(...args),
    closeAttachmentPreviewSource: (...args: unknown[]) => closeAttachmentPreviewSourceMock(...args),
  }
})

vi.mock('../src/client/ArkmeFileViewer.js', () => ({
  ArkmeFileViewer: ({ block, onClose, openLocalFile }: { block: { fileName: string; mediaRef: string }; onClose: () => void; openLocalFile?: boolean }) => {
    const mediaAccess = useContext(ArkmeMediaAccessContext)
    return (
      <div
        data-testid="mock-file-viewer"
        data-file-name={block.fileName}
        data-media-ref={block.mediaRef}
        data-open-local={String(Boolean(openLocalFile))}
        data-live-copy-reauth={String(Boolean(mediaAccess?.requireLiveCopyReauth))}
      >
        <button type="button" data-testid="close-viewer" onClick={onClose}>关闭</button>
      </div>
    )
  },
}))

function setAuthenticatedUser(userId: number | null, environment: 'prod' | 'test' = 'prod') {
  if (userId === null) {
    arkmeAuthStore.restoreWindowSession(
      { status: 'unauthenticated', environment },
      undefined,
    )
    return
  }
  arkmeAuthStore.restoreWindowSession(
    { status: 'authenticated', environment, userId },
    undefined,
  )
}

function makeResolved(uid: string, fileName: string): ArkmeResolvedAssetLink {
  return {
    fileAssetUid: uid,
    scopeKind: 'direct',
    block: {
      kind: 'file',
      fileAssetUid: uid,
      mediaRef: `arkme-media-v1.${uid}`,
      originalRef: `arkme-media-v1.${uid}`,
      fileName,
      mimeType: 'application/pdf',
      size: 1024,
      sortOrder: 0,
    },
  }
}

describe('Arkme asset link UI interception & viewer host', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    callArkmeMock.mockReset()
    showAttachmentPreviewMock.mockReset()
    closeAttachmentPreviewMock.mockReset()
    closeAttachmentPreviewSourceMock.mockReset()
    previewBridgeAvailable = false
    resetArkmeAssetLinkStateForTests()
    setAuthenticatedUser(10536)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    resetArkmeAssetLinkStateForTests()
    setAuthenticatedUser(null)
  })

  it('intercepts plain clicks on #arkme_asset links in ArkmeMarkdownBody, opens ArkmeFileViewer, and preserves modifier clicks / multi-select', async () => {
    const assetUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.pdf?x-oss-signature=expired#arkme_asset=fa_pdf_1&name=spec.pdf'
    callArkmeMock.mockResolvedValueOnce(makeResolved('fa_pdf_1', 'spec.pdf'))

    await act(async () => {
      root.render(
        <>
          <ArkmeAssetLinkHost />
          <ArkmeMarkdownBody text={`已生成：[📄 spec.pdf](${assetUrl})`} highlightMentions={false} />
        </>,
      )
    })

    const anchor = container.querySelector<HTMLAnchorElement>('a[data-arkme-asset-link="fa_pdf_1"]')
    expect(anchor).not.toBeNull()
    expect(anchor?.getAttribute('href')).toBe(assetUrl)

    // Cmd+click must NOT be intercepted.
    await act(async () => {
      anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: true }))
    })
    expect(callArkmeMock).not.toHaveBeenCalled()

    // Plain left click intercepts, resolves via files.asset.resolve, and renders ArkmeFileViewer.
    await act(async () => {
      anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    expect(callArkmeMock).toHaveBeenCalledWith(
      'files.asset.resolve',
      expect.objectContaining({ url: assetUrl }),
      expect.any(AbortSignal),
    )

    const viewer = container.ownerDocument.querySelector('[data-testid="mock-file-viewer"]')
    expect(viewer?.getAttribute('data-file-name')).toBe('spec.pdf')
    expect(viewer?.getAttribute('data-open-local')).toBe('true')
  })

  it('does not intercept when unauthenticated or inside message multi-select container', async () => {
    const assetUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.pdf#arkme_asset=fa_select_1'

    await act(async () => {
      root.render(
        <div data-arkme-message-selecting="true">
          <ArkmeAssetLinkHost />
          <ArkmeMarkdownBody text={`[📄 报告.pdf](${assetUrl})`} highlightMentions={false} />
        </div>,
      )
    })

    const anchor = container.querySelector<HTMLAnchorElement>('a[data-arkme-asset-link="fa_select_1"]')
    expect(anchor).not.toBeNull()
    await act(async () => {
      anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    expect(callArkmeMock).not.toHaveBeenCalled()

    // Unauthenticated renders plain anchor without asset link interception.
    await act(async () => {
      setAuthenticatedUser(null)
    })
    expect(container.querySelector('a[data-arkme-asset-link]')).toBeNull()
  })

  it('intercepts bare #arkme_asset URLs in ArkmeLinkText without fetching webpage metadata', async () => {
    const bareUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_bare_1&name=sheet.xlsx'
    const metadataResolver = { resolve: vi.fn(async () => ({ title: 'Should Not Call' })) }
    callArkmeMock.mockResolvedValueOnce(makeResolved('fa_bare_1', 'sheet.xlsx'))

    await act(async () => {
      root.render(
        <ArkmeLinkText text={`查看文件 ${bareUrl}`} metadataResolver={metadataResolver as never} />,
      )
    })

    expect(metadataResolver.resolve).not.toHaveBeenCalled()
    const anchor = container.querySelector<HTMLAnchorElement>('a[data-arkme-asset-link="fa_bare_1"]')
    expect(anchor).not.toBeNull()
    expect(anchor?.textContent).toContain('sheet.xlsx')

    // Works even without a top-level ArkmeAssetLinkHost via local fallback overlay.
    await act(async () => {
      anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    const viewer = container.ownerDocument.querySelector('[data-testid="mock-file-viewer"]')
    expect(viewer?.getAttribute('data-file-name')).toBe('sheet.xlsx')
  })

  it('shows error dialog with retry recovery and guards against out-of-order responses and account switching', async () => {
    let resolveA!: (value: ArkmeResolvedAssetLink) => void
    let resolveB!: (value: ArkmeResolvedAssetLink) => void
    const signalA: AbortSignal[] = []

    callArkmeMock
      .mockImplementationOnce((_op, _params, signal: AbortSignal) => {
        signalA.push(signal)
        return new Promise<ArkmeResolvedAssetLink>(resolve => { resolveA = resolve })
      })
      .mockImplementationOnce(() => new Promise<ArkmeResolvedAssetLink>(resolve => { resolveB = resolve }))

    await act(async () => {
      root.render(<ArkmeAssetLinkHost />)
    })

    let pA!: Promise<boolean>
    let pB!: Promise<boolean>
    await act(async () => {
      pA = openArkmeAssetLink('https://oss.example.com/a.pdf#arkme_asset=fa_a', 'A.pdf')
      pB = openArkmeAssetLink('https://oss.example.com/b.pdf#arkme_asset=fa_b', 'B.pdf')
    })

    // Starting B aborts A immediately.
    expect(signalA[0]?.aborted).toBe(true)

    // B settles first, then stale A tries to settle late -> B must remain active.
    await act(async () => {
      resolveB(makeResolved('fa_b', 'B.pdf'))
      await pB
      resolveA(makeResolved('fa_a', 'A.pdf'))
      await pA
    })
    expect(arkmeAssetLinkStore.getSnapshot()).toMatchObject({
      status: 'ready',
      title: 'B.pdf',
    })

    // Switching account immediately clears preview state and closes any standalone preview window.
    await act(async () => {
      setAuthenticatedUser(20002)
    })
    expect(arkmeAssetLinkStore.getSnapshot().status).toBe('idle')
    expect(closeAttachmentPreviewSourceMock).toHaveBeenCalledWith('asset-link')

    // Error state -> Retry recovers cleanly.
    callArkmeMock
      .mockRejectedValueOnce(new Error('访问链接已过期'))
      .mockResolvedValueOnce(makeResolved('fa_retry', 'recovered.pdf'))

    await act(async () => {
      await openArkmeAssetLink('https://oss.example.com/r.pdf#arkme_asset=fa_retry', 'recovered.pdf')
    })
    const errorOverlay = document.body.querySelector('[data-arkme-asset-link-overlay="error"]')
    expect(errorOverlay?.textContent).toContain('访问链接已过期')

    const retryButton = Array.from(errorOverlay!.querySelectorAll('button')).find(btn => btn.textContent === '重试')
    expect(retryButton).toBeDefined()
    await act(async () => {
      retryButton!.click()
    })
    expect(arkmeAssetLinkStore.getSnapshot()).toMatchObject({
      status: 'ready',
      title: 'recovered.pdf',
    })
  })

  it('prefers standalone attachment preview window in Electron and falls back to modal on popup failure', async () => {
    previewBridgeAvailable = true
    callArkmeMock.mockResolvedValue(makeResolved('fa_electron', 'deck.pptx'))

    await act(async () => {
      root.render(<ArkmeAssetLinkHost />)
    })

    await act(async () => {
      await openArkmeAssetLink('https://oss.example.com/deck.pptx#arkme_asset=fa_electron', 'deck.pptx')
    })
    expect(showAttachmentPreviewMock).toHaveBeenCalledOnce()
    expect(arkmeAssetLinkStore.getSnapshot().status).toBe('idle')

    // If standalone preview throws, gracefully degrade to in-window modal viewer.
    showAttachmentPreviewMock.mockImplementationOnce(() => { throw new Error('popup blocked') })
    await act(async () => {
      await openArkmeAssetLink('https://oss.example.com/deck.pptx#arkme_asset=fa_electron', 'deck.pptx')
    })
    expect(arkmeAssetLinkStore.getSnapshot()).toMatchObject({
      status: 'ready',
      title: 'deck.pptx',
    })
  })

  it('hides retry button on non-retryable permanent errors and forwards data-arkme-asset-forward-context-ref', async () => {
    callArkmeMock.mockRejectedValueOnce(new ArkmeClientError({
      code: 'asset-link-invalid',
      message: '访问链接无效',
      retryable: false,
    }, 400))

    await act(async () => {
      root.render(
        <div>
          <ArkmeAssetLinkHost />
          <div data-arkme-asset-forward-context-ref="arkme-fwdctx-v1.abc123">
            <ArkmeLinkText text="请看 https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.pdf#arkme_asset=fa_fwd_ui" />
          </div>
        </div>,
      )
    })

    const anchor = container.querySelector('a')!
    await act(async () => {
      anchor.click()
    })

    expect(callArkmeMock).toHaveBeenCalledWith(
      'files.asset.resolve',
      expect.objectContaining({
        url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.pdf#arkme_asset=fa_fwd_ui',
        forwardContextRef: 'arkme-fwdctx-v1.abc123',
      }),
      expect.any(AbortSignal),
    )
    const errorOverlay = document.body.querySelector('[data-arkme-asset-link-overlay="error"]')
    expect(errorOverlay?.textContent).toContain('访问链接无效')
    const retryButton = Array.from(errorOverlay!.querySelectorAll('button')).find(btn => btn.textContent === '重试')
    expect(retryButton).toBeUndefined()
  })

  it('wires requireLiveCopyReauth for controlled image previews in both in-window modal and standalone preview window', async () => {
    const controlledImage: ArkmeResolvedAssetLink = {
      fileAssetUid: 'fa_ctrl_photo',
      scopeKind: 'copy_link',
      block: {
        kind: 'image',
        fileAssetUid: 'fa_ctrl_photo',
        mediaRef: 'arkme-media-v1.ctrl-photo',
        fileName: 'photo.png',
        mimeType: 'image/png',
        size: 512,
        sortOrder: 0,
      },
    }
    callArkmeMock.mockResolvedValue(controlledImage)

    await act(async () => {
      root.render(<ArkmeAssetLinkHost />)
    })

    // 1) In-window overlay mode
    await act(async () => {
      await openArkmeAssetLink('https://record.example.com/asset/v1.tok.sig#arkme_asset=fa_ctrl_photo', 'photo.png')
    })
    const modalViewer = container.ownerDocument.querySelector('[data-testid="mock-file-viewer"]')
    expect(modalViewer?.getAttribute('data-live-copy-reauth')).toBe('true')

    // 2) Standalone preview window mode
    previewBridgeAvailable = true
    await act(async () => {
      await openArkmeAssetLink('https://record.example.com/asset/v1.tok.sig#arkme_asset=fa_ctrl_photo', 'photo.png')
    })
    expect(showAttachmentPreviewMock).toHaveBeenCalledOnce()
    const renderStandalone = showAttachmentPreviewMock.mock.calls[0]?.[1] as (doc: Document) => React.ReactElement
    const standaloneHost = document.createElement('div')
    document.body.appendChild(standaloneHost)
    const standaloneRoot = createRoot(standaloneHost)
    try {
      await act(async () => {
        standaloneRoot.render(renderStandalone(document))
      })
      const standaloneViewer = standaloneHost.querySelector('[data-testid="mock-file-viewer"]')
      expect(standaloneViewer?.getAttribute('data-live-copy-reauth')).toBe('true')
    } finally {
      await act(async () => {
        standaloneRoot.unmount()
      })
      standaloneHost.remove()
    }
  })
})
