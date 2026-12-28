// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md | docs/feature-parity/arko-asset-link-preview.md (跨端对齐必读：桌面端 Bot 与聊天文本链接直达小程序与文件产物)
import { Fragment, useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { LinkIcon } from '@phosphor-icons/react/dist/csr/Link'
import { arkmeIsGenericLinkMetadataTitle } from '../link-metadata.js'
import { ArkmeAssetLinkAnchor } from './ArkmeAssetLinkHost.js'
import { resolveArkmeAssetLinkForCurrentAccount } from './arkme-asset-link-open.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import {
  arkmeLinkMetadataResolver,
  arkmeShouldResolveLinkMetadata,
  type ArkmeLinkMetadataResolver,
} from './link-metadata-client.js'
import {
  miniAppDeepLinkAuthScopeSnapshot,
  miniAppDeepLinkDisplayLabel,
  resolveMiniAppDeepLinkForCurrentAccount,
  tryInterceptMiniAppDeepLinkClick,
} from './miniapp-deeplink-open.js'
import { textLinkRuns } from './text-link-parser.js'

const linkPresentationStyle: CSSProperties = {
  color: arkmeTheme.info,
  textDecoration: 'underline',
  textUnderlineOffset: 2,
  minWidth: 0,
  maxWidth: '100%',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  verticalAlign: 'text-bottom',
}
const linkIconStyle: CSSProperties = { width: 16, height: 16, flex: 'none' }
const rawLinkLabelStyle: CSSProperties = {
  minWidth: 0,
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
  whiteSpace: 'normal',
}
const resolvedLinkLabelStyle: CSSProperties = {
  ...rawLinkLabelStyle,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

export const ARKME_LINK_FALLBACK_LABEL = '分享链接'
export type ArkmeLinkLabelMode = 'raw' | 'resolved'

function arkmeResolvedLinkTitle(title: string | undefined, href: string): string {
  const trimmed = title?.trim() ?? ''
  return !arkmeIsGenericLinkMetadataTitle(trimmed) && trimmed !== href ? trimmed : ''
}

export function ArkmeTextLink({ href, text, linkLabelMode = 'resolved', fallbackLabel = ARKME_LINK_FALLBACK_LABEL, metadataResolver = arkmeLinkMetadataResolver }: {
  href: string
  text: string
  linkLabelMode?: ArkmeLinkLabelMode
  fallbackLabel?: string
  metadataResolver?: ArkmeLinkMetadataResolver
}) {
  useSyncExternalStore(arkmeAuthStore.subscribe, miniAppDeepLinkAuthScopeSnapshot, miniAppDeepLinkAuthScopeSnapshot)
  const [title, setTitle] = useState('')
  const miniAppTarget = resolveMiniAppDeepLinkForCurrentAccount(href)
  const assetLinkTarget = miniAppTarget ? undefined : resolveArkmeAssetLinkForCurrentAccount(href, text)
  const effectiveFallbackLabel = miniAppTarget && fallbackLabel === ARKME_LINK_FALLBACK_LABEL
    ? miniAppDeepLinkDisplayLabel(miniAppTarget.intent)
    : assetLinkTarget && fallbackLabel === ARKME_LINK_FALLBACK_LABEL
      ? assetLinkTarget.ref.title
      : fallbackLabel
  const shouldResolve = linkLabelMode === 'resolved' && !miniAppTarget && !assetLinkTarget && arkmeShouldResolveLinkMetadata(href)

  useEffect(() => {
    let active = true
    setTitle('')
    if (!shouldResolve) return () => { active = false }
    void metadataResolver.resolve(href)
      .then(metadata => {
        if (active) setTitle(arkmeResolvedLinkTitle(metadata?.title, href))
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [href, metadataResolver, shouldResolve])

  const resolved = linkLabelMode === 'resolved' && title !== ''
  // A name already supplied by the caller does not require permission to fetch
  // webpage metadata (for example, a World publication's known plugin name).
  const fallback = linkLabelMode === 'resolved' && !resolved
    && (shouldResolve || effectiveFallbackLabel !== ARKME_LINK_FALLBACK_LABEL)
  const label = resolved ? title : fallback ? effectiveFallbackLabel : text
  if (assetLinkTarget !== undefined) {
    return <ArkmeAssetLinkAnchor
      href={href}
      label={label}
      assetId={assetLinkTarget.ref.fileAssetUid ?? 'grant-token'}
      title={resolved || fallback ? href : undefined}
      style={linkPresentationStyle}
      extraProps={{
        'data-arkme-text-link': 'true',
        'data-arkme-link-title': resolved ? 'resolved' : fallback ? 'fallback' : 'raw',
      }}
    >
      <LinkIcon aria-hidden style={linkIconStyle} data-arkme-link-icon="true" />
      <span
        style={resolved || fallback ? resolvedLinkLabelStyle : rawLinkLabelStyle}
        data-arkme-link-label="true"
      >{label}</span>
    </ArkmeAssetLinkAnchor>
  }
  return <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    title={resolved || fallback ? href : undefined}
    style={linkPresentationStyle}
    data-arkme-text-link="true"
    data-arkme-link-title={resolved ? 'resolved' : fallback ? 'fallback' : 'raw'}
    {...(miniAppTarget ? {
      'data-arkme-miniapp-deeplink': miniAppTarget.intent.extensionId,
      onClick: event => {
        tryInterceptMiniAppDeepLinkClick(href, event)
      },
    } : {})}
  >
    <LinkIcon aria-hidden style={linkIconStyle} data-arkme-link-icon="true" />
    <span
      style={resolved || fallback ? resolvedLinkLabelStyle : rawLinkLabelStyle}
      data-arkme-link-label="true"
    >{label}</span>
  </a>
}

export function ArkmeLinkText({ text, renderText, renderLink, linkLabelMode = 'resolved', metadataResolver = arkmeLinkMetadataResolver, fallbackLabel = ARKME_LINK_FALLBACK_LABEL }: {
  text: string
  renderText?: (text: string, startIndex: number) => ReactNode
  renderLink?: ArkmeLinkRenderer
  linkLabelMode?: ArkmeLinkLabelMode
  metadataResolver?: ArkmeLinkMetadataResolver
  fallbackLabel?: string
}) {
  let cursor = 0
  return <>{textLinkRuns(text).map((run, index) => {
    const startIndex = cursor
    cursor += run.text.length
    if (run.kind === 'text') {
      return <Fragment key={`${String(index)}:text`}>
        {renderText === undefined ? run.text : renderText(run.text, startIndex)}
      </Fragment>
    }
    const projection = renderLink?.(run)
    return <Fragment key={`${String(index)}:link:${run.href}`}>
      {projection === undefined ? <ArkmeTextLink
        href={run.href}
        text={run.text}
        linkLabelMode={linkLabelMode}
        fallbackLabel={fallbackLabel}
        metadataResolver={metadataResolver}
      /> : projection}
    </Fragment>
  })}</>
}

export type ArkmeLinkRenderer = (link: Readonly<{ text: string; href: string }>) => ReactNode | undefined
