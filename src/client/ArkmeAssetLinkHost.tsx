// PARITY_SPEC: docs/feature-parity/arko-asset-link-preview.md (跨端对齐必读：桌面端产物链接统一查看器宿主)
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeResolvedAssetLink } from '../arkme-asset-link.js'
import { createArkmeSdk } from '../sdk/index.js'
import { ArkmeFileViewer } from './ArkmeFileViewer.js'
import {
  arkmeAssetLinkStore,
  closeArkmeAssetLinkOverlay,
  hasMountedArkmeAssetLinkHost,
  registerArkmeAssetLinkHost,
  retryArkmeAssetLinkOpen,
  tryInterceptArkmeAssetLinkClick,
} from './arkme-asset-link-open.js'
import { arkmeTheme } from './arkme-theme.js'
import {
  attachmentPreviewBridge,
  closeAttachmentPreview,
  showAttachmentPreview,
} from './attachment-preview-window.js'
import { tr, useArkmeLocale } from './locale.js'
import { ArkmeMediaAccessContext, type ArkmeMediaAccess } from './media-access.js'

const assetLinkSdk = createArkmeSdk()

export function createAssetLinkMediaAccess(accountKey: string, resolved: ArkmeResolvedAssetLink): ArkmeMediaAccess {
  return {
    readScopeKey: `asset-link:${accountKey}:${resolved.fileAssetUid}`,
    url: block => (block.mediaRef ? assetLinkSdk.mediaUrl(block.mediaRef) : ''),
    ...(resolved.block.originalRef === undefined ? { requireLiveCopyReauth: true } : {}),
  }
}

export function openArkmeAssetLinkInStandaloneWindow(
  resolved: ArkmeResolvedAssetLink,
  accountKey: string,
): boolean {
  if (attachmentPreviewBridge()?.version !== 1) return false
  const mediaAccess = createAssetLinkMediaAccess(accountKey, resolved)
  const identity = `asset-link:${accountKey}:${resolved.fileAssetUid}:${resolved.block.mediaRef}`
  showAttachmentPreview(identity, doc => {
    doc.title = resolved.block.fileName || tr('文件预览')
    return (
      <ArkmeMediaAccessContext.Provider value={mediaAccess}>
        <ArkmeFileViewer
          block={resolved.block}
          openLocalFile
          onClose={closeAttachmentPreview}
        />
      </ArkmeMediaAccessContext.Provider>
    )
  })
  return true
}

const overlayBackdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 11000,
  background: 'rgba(0,0,0,.55)',
  display: 'grid',
  placeItems: 'center',
  padding: 24,
}

const overlayDialogStyle: CSSProperties = {
  width: 'min(420px, 90vw)',
  borderRadius: 16,
  padding: '28px 28px 24px',
  background: arkmeTheme.menu,
  color: arkmeTheme.text,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  gap: 14,
  boxShadow: '0 16px 40px rgba(0,0,0,.28)',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '8px 18px',
  border: `1px solid ${arkmeTheme.borderSoft}`,
  borderRadius: 999,
  background: 'var(--dsw-alias-interactive-bg-hover)',
  color: arkmeTheme.text,
  fontSize: 13,
  cursor: 'pointer',
}

const primaryBtnStyle: CSSProperties = {
  padding: '8px 20px',
  border: 0,
  borderRadius: 999,
  background: 'var(--dsw-alias-state-business-primary, #3964fe)',
  color: '#ffffff',
  fontSize: 13,
  cursor: 'pointer',
}

export function ArkmeAssetLinkOverlay({ onlyAnchorId }: { onlyAnchorId?: string }) {
  useArkmeLocale()
  const state = useSyncExternalStore(
    arkmeAssetLinkStore.subscribe,
    arkmeAssetLinkStore.getSnapshot,
    arkmeAssetLinkStore.getSnapshot,
  )
  const dialogRef = useRef<HTMLDivElement>(null)

  const visible = state.status !== 'idle'
    && (onlyAnchorId === undefined || (!hasMountedArkmeAssetLinkHost() && state.anchorId === onlyAnchorId))

  useEffect(() => {
    if (!visible || state.status === 'ready') return
    dialogRef.current?.focus()
  }, [visible, state.status])

  const mediaAccess = useMemo<ArkmeMediaAccess | undefined>(() => {
    if (state.status !== 'ready') return undefined
    return createAssetLinkMediaAccess(state.accountKey, state.resolved)
  }, [state])

  if (!visible || typeof document === 'undefined' || !document.body) return null

  if (state.status === 'ready' && mediaAccess !== undefined) {
    return (
      <ArkmeMediaAccessContext.Provider value={mediaAccess}>
        <ArkmeFileViewer
          block={state.resolved.block}
          openLocalFile
          onClose={closeArkmeAssetLinkOverlay}
        />
      </ArkmeMediaAccessContext.Provider>
    )
  }

  if (state.status === 'loading') {
    return createPortal(
      <div
        style={overlayBackdropStyle}
        data-arkme-asset-link-overlay="loading"
        onMouseDown={event => {
          if (event.target === event.currentTarget) closeArkmeAssetLinkOverlay()
        }}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={tr('正在打开文件')}
          style={overlayDialogStyle}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeArkmeAssetLinkOverlay()
            }
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{state.title}</div>
          <div role="status" style={{ fontSize: 13, color: arkmeTheme.tertiary }}>
            {tr('正在获取安全访问授权并打开文件…')}
          </div>
          <button type="button" style={secondaryBtnStyle} onClick={closeArkmeAssetLinkOverlay}>
            {tr('取消')}
          </button>
        </div>
      </div>,
      document.body,
    )
  }

  if (state.status === 'error') {
    return createPortal(
      <div
        style={overlayBackdropStyle}
        data-arkme-asset-link-overlay="error"
        onMouseDown={event => {
          if (event.target === event.currentTarget) closeArkmeAssetLinkOverlay()
        }}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-label={tr('文件打开失败')}
          style={overlayDialogStyle}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeArkmeAssetLinkOverlay()
            }
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{state.title}</div>
          <p role="alert" style={{ margin: 0, fontSize: 13, color: arkmeTheme.text }}>
            {state.message}
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
            {state.retryable && (
              <button type="button" style={primaryBtnStyle} onClick={retryArkmeAssetLinkOpen}>
                {tr('重试')}
              </button>
            )}
            <button type="button" style={secondaryBtnStyle} onClick={closeArkmeAssetLinkOverlay}>
              {tr('关闭')}
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  return null
}

/** Top-level host mounted once per desktop window so file previews survive list virtualization and view switches. */
export function ArkmeAssetLinkHost() {
  useEffect(() => registerArkmeAssetLinkHost(openArkmeAssetLinkInStandaloneWindow), [])
  return <ArkmeAssetLinkOverlay />
}

/**
 * Interactive anchor for `#arkme_asset=` / `/asset/v1.` links.
 * Zero store subscriptions at rest; mounts a local fallback overlay only when clicked without a top-level host.
 */
export function ArkmeAssetLinkAnchor({
  href,
  label,
  assetId,
  children,
  title,
  style,
  extraProps,
}: {
  href: string
  label: string
  assetId: string
  children: ReactNode
  title?: string | undefined
  style?: CSSProperties | undefined
  extraProps?: Record<string, string | undefined> | undefined
}) {
  const anchorId = useId()
  const [localFallbackActive, setLocalFallbackActive] = useState(false)
  return <>
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      style={style}
      data-arkme-asset-link={assetId}
      {...extraProps}
      onClick={event => {
        if (tryInterceptArkmeAssetLinkClick(href, event, label, anchorId) && !hasMountedArkmeAssetLinkHost()) {
          setLocalFallbackActive(true)
        }
      }}
    >{children}</a>
    {localFallbackActive && <ArkmeAssetLinkOverlay onlyAnchorId={anchorId} />}
  </>
}
