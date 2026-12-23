// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import React, { type CSSProperties, type MouseEvent } from 'react'
import type { ArkmeDingTalkArchiveSummary } from '../dingtalk-archive-contract.js'
import { dingTalkImportingPercent, isDingTalkImportStalled } from './dingtalk-archive-store.js'
import { arkmeTheme } from './arkme-theme.js'

function safeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function formatCount(value: number | undefined): string {
  return safeCount(value).toLocaleString('zh-CN')
}

export function dingTalkArchiveSidebarSubtitle(summary: ArkmeDingTalkArchiveSummary | undefined): string {
  if (!summary || (summary.state !== 'importing' && summary.state !== 'ready')) return ''
  if (summary.state === 'importing') {
    const uploadingReceived = safeCount(summary.uploadingReceived)
    const uploadingTotal = safeCount(summary.uploadingTotal)
    const stalled = isDingTalkImportStalled(summary)
    const receivedLabel = uploadingTotal > 0
      ? `${formatCount(uploadingReceived)} / ${formatCount(uploadingTotal)} 条`
      : `已入库 ${formatCount(uploadingReceived)} 条`
    return `${receivedLabel}${stalled ? ' · 暂未新增' : summary.hasArchive ? ' · 已入库可看' : ' · 准备中'}`
  }
  const completedBatches = safeCount(summary.completedBatches)
  const completedMessages = safeCount(summary.completedMessages)
  if (completedMessages <= 0) {
    return `已归档 ${formatCount(completedBatches)} 批 · 仅本人可见`
  }
  if (summary.completedMessagesExact) {
    return `已归档 ${formatCount(completedMessages)} 条 · 仅本人可见`
  }
  return `${formatCount(completedBatches)} 批（${formatCount(completedMessages)}+ 条）· 仅本人可见`
}

/** Circular DingTalk archive sidebar icon matching ArkmeWechatImportIcon and ordinary conversation avatars. */
export function ArkmeDingTalkArchiveIcon({ size = 38, style }: { size?: number; style?: CSSProperties }) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        flex: 'none',
        display: 'inline-grid',
        placeItems: 'center',
        borderRadius: '50%',
        background: 'var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.04))',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(0, 0, 0, 0.06))',
        boxSizing: 'border-box',
        ...style,
      }}
    >
      <svg width={Math.round(size * 0.72)} height={Math.round(size * 0.72)} viewBox="0 0 28 28" fill="none">
        <circle cx="14" cy="14" r="13" fill="#1684FC" />
        <path
          d="M19.8 11.15c-.22-.12-1.88-.57-3.44-.91l.67-2.29c.09-.33-.17-.64-.51-.64-.14 0-.29.06-.39.17-.92.97-2.8 2.86-4.46 3.55-1.08.45-2.97.81-3.44.89-.31.05-.52.34-.47.65.11.66.44 1.67 1.38 2.26.47.29 1.24.49 2.02.58l-.68 1.54c-.16.36.02.79.39.92.11.04.22.05.33.04l1.95-.26-1.04 3.45c-.12.4.32.73.67.5l6.87-4.53c.35-.23.38-.73.06-1.01l-1.39-1.22c.78-.36 1.55-.88 1.88-1.8.14-.4-.02-.74-.4-.89Z"
          fill="#FFFFFF"
        />
      </svg>
    </span>
  )
}

export function ArkmeDingTalkArchiveSidebarEntry({
  summary,
  selected,
  expanded = false,
  pinned = false,
  rowStyle,
  activeRowStyle,
  contentStyle,
  topStyle,
  bottomStyle,
  nameStyle,
  previewStyle,
  pinnedCorner,
  onContextMenu,
  onClick,
}: {
  summary: ArkmeDingTalkArchiveSummary | undefined
  selected: boolean
  expanded?: boolean
  pinned?: boolean
  rowStyle?: CSSProperties | undefined
  activeRowStyle?: CSSProperties | undefined
  contentStyle?: CSSProperties | undefined
  topStyle?: CSSProperties | undefined
  bottomStyle?: CSSProperties | undefined
  nameStyle?: CSSProperties | undefined
  previewStyle?: CSSProperties | undefined
  pinnedCorner?: React.ReactNode
  onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined
  onClick(): void
}) {
  if (!summary || (summary.state !== 'importing' && summary.state !== 'ready')) {
    return null
  }
  const importing = summary.state === 'importing'
  const uploadingReceived = safeCount(summary.uploadingReceived)
  const uploadingTotal = safeCount(summary.uploadingTotal)
  const pct = importing ? dingTalkImportingPercent(summary) : 100
  const stalled = importing && isDingTalkImportStalled(summary)
  const subtitle = dingTalkArchiveSidebarSubtitle(summary)

  const defaultRowStyle: CSSProperties = {
    position: 'relative',
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 10px',
    border: 0,
    borderRadius: 10,
    background: 'transparent',
    color: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    font: 'inherit',
    boxSizing: 'border-box',
  }
  const defaultActiveRowStyle: CSSProperties = {
    background: arkmeTheme.active,
  }

  return (
    <button
      type="button"
      role="treeitem"
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-entry={summary.state}
      aria-haspopup="tree"
      aria-expanded={expanded}
      aria-selected={selected}
      aria-label={importing ? `钉钉归档，导入中 ${pct}%` : '钉钉归档，仅本人可见'}
      onClick={onClick}
      onContextMenu={onContextMenu}
      style={{
        ...(rowStyle ?? defaultRowStyle),
        ...(selected ? (activeRowStyle ?? defaultActiveRowStyle) : {}),
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {pinned && pinnedCorner}
      <ArkmeDingTalkArchiveIcon size={38} />
      <span
        data-arkme-conversation-content
        style={contentStyle ?? { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}
      >
        <span style={topStyle ?? { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={nameStyle ?? {
              fontSize: 13.5,
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            钉钉归档
          </span>
          <span aria-hidden style={{ flex: 1 }} />
          {importing && (
            <span
              style={{
                flex: 'none',
                fontSize: 11,
                fontWeight: 600,
                color: stalled ? '#b45309' : '#1684fc',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {uploadingTotal > 0 ? `导入中 ${pct}%` : '导入中'}
            </span>
          )}
        </span>
        <span style={bottomStyle ?? { display: 'flex', alignItems: 'center', minWidth: 0 }}>
          <span
            style={previewStyle ?? {
              fontSize: 12,
              color: arkmeTheme.secondary,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {subtitle}
          </span>
        </span>
      </span>
      {importing && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            left: 10,
            right: 10,
            bottom: 2,
            height: 2,
            borderRadius: 999,
            background: 'rgba(22, 132, 252, 0.14)',
            overflow: 'hidden',
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              display: 'block',
              height: '100%',
              width: `${Math.max(uploadingReceived > 0 ? 3 : 0, pct)}%`,
              background: stalled ? '#f59e0b' : '#1684fc',
              borderRadius: 999,
              transition: 'width 260ms ease',
            }}
          />
        </span>
      )}
    </button>
  )
}
