// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react/dist/csr/ArrowSquareOut'
import { FileText } from '@phosphor-icons/react/dist/csr/FileText'
import { Folder } from '@phosphor-icons/react/dist/csr/Folder'
import { Globe } from '@phosphor-icons/react/dist/csr/Globe'
import { LockSimple } from '@phosphor-icons/react/dist/csr/LockSimple'
import { Table } from '@phosphor-icons/react/dist/csr/Table'
import type { ArkmeDocsLinkPreview, ArkmeDocsLinkTarget } from '../docs-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import { docsLinkPreviewClient } from './docs-link-preview-client.js'
import { openDocsTarget } from './docs-open.js'
import { tr } from './locale.js'

export interface ArkmeDocsLinkCardProps {
  target: ArkmeDocsLinkTarget
  readOnly?: boolean
  style?: CSSProperties
}

function cardTheme(target: ArkmeDocsLinkTarget, preview?: ArkmeDocsLinkPreview | null): {
  accent: string
  bg: string
  border: string
  badgeBg: string
  badgeLabel: string
} {
  if (preview && preview.resolved && !preview.available) {
    return {
      accent: 'var(--arkme-text-secondary, #64748b)',
      bg: 'var(--arkme-surface-subtle, rgba(100, 116, 139, 0.08))',
      border: 'var(--arkme-border-subtle, rgba(100, 116, 139, 0.24))',
      badgeBg: 'rgba(100, 116, 139, 0.12)',
      badgeLabel: tr('即我文档'),
    }
  }
  if (preview?.nodeType === 'sheet') {
    return {
      accent: '#059669',
      bg: 'rgba(16, 185, 129, 0.08)',
      border: 'rgba(16, 185, 129, 0.28)',
      badgeBg: 'rgba(16, 185, 129, 0.14)',
      badgeLabel: tr('即我表格'),
    }
  }
  if (target.kind === 'workspace' && (!preview?.nodeType || preview.targetKind === 'workspace')) {
    return {
      accent: '#4f46e5',
      bg: 'rgba(79, 70, 229, 0.07)',
      border: 'rgba(79, 70, 229, 0.25)',
      badgeBg: 'rgba(79, 70, 229, 0.13)',
      badgeLabel: tr('即我文档工作台'),
    }
  }
  return {
    accent: '#2563eb',
    bg: 'rgba(37, 99, 235, 0.07)',
    border: 'rgba(37, 99, 235, 0.25)',
    badgeBg: 'rgba(37, 99, 235, 0.13)',
    badgeLabel: preview?.nodeType === 'folder' ? tr('文档文件夹') : tr('即我文档'),
  }
}

export function ArkmeDocsLinkCard({ target, readOnly = false, style }: ArkmeDocsLinkCardProps) {
  const cardRef = useRef<HTMLAnchorElement | null>(null)
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const authScope = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
  const authEnv = auth?.status === 'authenticated' ? auth.environment : undefined
  const sameEnvironment = authEnv === undefined || authEnv === target.environment

  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [openError, setOpenError] = useState('')
  const [previewState, setPreviewState] = useState<{ scope: string; preview: ArkmeDocsLinkPreview } | undefined>(() => {
    const cached = docsLinkPreviewClient.peekCached(target)
    return cached && authScope ? { scope: authScope, preview: cached } : undefined
  })
  useEffect(() => {
    setOpenError('')
  }, [target.canonicalUrl, authScope])
  const preview = previewState && previewState.scope === authScope ? previewState.preview : undefined

  useEffect(() => {
    if (visible) return
    const node = cardRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisible(true)
        }
      },
      { rootMargin: '120px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible, target.canonicalUrl])

  useEffect(() => {
    if (!visible || !sameEnvironment || !authScope) return
    const cached = docsLinkPreviewClient.peekCached(target)
    if (cached) {
      setPreviewState({ scope: authScope, preview: cached })
      return
    }
    let active = true
    const handle = docsLinkPreviewClient.acquire(target)
    void handle.promise.then(result => {
      if (active && result) setPreviewState({ scope: authScope, preview: result })
    })
    return () => {
      active = false
      handle.release()
    }
  }, [visible, sameEnvironment, authScope, target.canonicalUrl, target.environment])

  const restricted = Boolean(preview && preview.resolved && !preview.available)
  const theme = cardTheme(target, preview)

  let title: string
  if (restricted) {
    title = preview?.reason === 'not_found'
      ? tr('文档不存在或已删除')
      : preview?.reason === 'login_required'
        ? tr('登录后查看文档权限')
        : tr('暂无权限查看此文档')
  } else if (preview?.title) {
    title = preview.title
  } else if (target.kind === 'workspace') {
    title = preview?.spaceName || tr('即我文档工作台')
  } else if (target.kind === 'share') {
    title = tr('即我文档分享链接')
  } else {
    title = tr('即我文档')
  }

  const metaParts: string[] = []
  if (restricted) {
    metaParts.push(tr('私密文档仅授权成员可见'))
  } else {
    if (preview?.spaceName) metaParts.push(preview.spaceName)
    if (target.kind === 'share' || preview?.isPublic) metaParts.push(tr('公开只读分享'))
    if (target.threadId) metaParts.push(tr('评论定位'))
  }

  const canInteract = !readOnly && sameEnvironment && !(restricted && preview?.canOpen === false)

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!canInteract) {
      event.preventDefault()
      return
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    setOpenError('')
    const opts = { onError: (err: Error) => setOpenError(err.message) }
    if (preview?.openPath) {
      void openDocsTarget({ path: preview.openPath }, opts)
    } else {
      void openDocsTarget({ url: target.url }, opts)
    }
  }

  const Icon = restricted
    ? LockSimple
    : preview?.nodeType === 'sheet'
      ? Table
      : preview?.nodeType === 'folder'
        ? Folder
        : FileText

  return (
    <a
      ref={cardRef}
      {...(restricted && preview?.canOpen === false ? {} : { href: target.url, target: '_blank', rel: 'noopener noreferrer' })}
      data-arkme-docs-card="true"
      data-arkme-docs-kind={preview?.nodeType || target.kind}
      data-arkme-docs-available={restricted ? 'false' : 'true'}
      onClick={handleClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '10px 12px',
        marginTop: '6px',
        borderRadius: '10px',
        border: `1px solid ${theme.border}`,
        background: theme.bg,
        color: 'inherit',
        textDecoration: 'none',
        maxWidth: '380px',
        cursor: restricted && preview?.canOpen === false ? 'default' : 'pointer',
        ...style,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: '32px',
          height: '32px',
          borderRadius: '8px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          background: theme.badgeBg,
          color: theme.accent,
        }}
      >
        <Icon size={18} weight="duotone" />
      </span>
      <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
          <span
            data-arkme-docs-title="true"
            style={{
              fontSize: '13px',
              fontWeight: 600,
              lineHeight: 1.35,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </span>
        </span>
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '11px',
            lineHeight: 1.3,
            opacity: 0.78,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <span
            style={{
              padding: '1px 5px',
              borderRadius: '4px',
              background: theme.badgeBg,
              color: theme.accent,
              fontWeight: 500,
              flexShrink: 0,
            }}
          >
            {theme.badgeLabel}
          </span>
          {(target.kind === 'share' || preview?.isPublic) && !restricted && (
            <Globe size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
          )}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {metaParts.join(' · ') || tr('点击打开即我文档')}
          </span>
        </span>
        {openError && (
          <span role="alert" style={{ fontSize: '11px', color: 'var(--arkme-danger, #dc2626)' }}>
            {openError}
          </span>
        )}
      </span>
      {!restricted && (
        <ArrowSquareOut size={15} aria-hidden="true" style={{ flexShrink: 0, opacity: 0.65 }} />
      )}
    </a>
  )
}
