// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import React from 'react'
import type { ArkmeDingTalkArchiveSummary } from '../dingtalk-archive-contract.js'
import { dingTalkImportingPercent, isDingTalkImportStalled } from './dingtalk-archive-store.js'

function safeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function formatCount(value: number | undefined): string {
  return safeCount(value).toLocaleString('zh-CN')
}

function completedSubtitle(completedBatches: number, completedMessages: number, exact: boolean): string {
  if (completedMessages <= 0) {
    return `仅本人可见 · 已归档 ${formatCount(completedBatches)} 批 · 只读`
  }
  if (exact) {
    return `仅本人可见 · 已归档 ${formatCount(completedMessages)} 条 · 只读`
  }
  return `仅本人可见 · ${formatCount(completedBatches)} 批（${formatCount(completedMessages)}+ 条）· 只读`
}

export function ArkmeDingTalkArchiveSidebarEntry({
  summary,
  selected,
  onClick,
}: {
  summary: ArkmeDingTalkArchiveSummary | undefined
  selected: boolean
  onClick(): void
}) {
  if (!summary || (summary.state !== 'importing' && summary.state !== 'ready')) {
    return null
  }
  const importing = summary.state === 'importing'
  const uploadingReceived = safeCount(summary.uploadingReceived)
  const uploadingTotal = safeCount(summary.uploadingTotal)
  const completedBatches = safeCount(summary.completedBatches)
  const completedMessages = safeCount(summary.completedMessages)
  const pct = importing ? dingTalkImportingPercent(summary) : 100
  const stalled = importing && isDingTalkImportStalled(summary)
  const receivedLabel = uploadingTotal > 0
    ? `${formatCount(uploadingReceived)} / ${formatCount(uploadingTotal)} 条`
    : `已入库 ${formatCount(uploadingReceived)} 条`

  return (
    <div
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-entry={summary.state}
      style={{
        padding: '4px 8px 6px',
      }}
    >
      <button
        type="button"
        role="treeitem"
        aria-selected={selected}
        aria-label={importing ? `钉钉归档，导入中 ${pct}%` : '钉钉归档，仅本人可见'}
        onClick={onClick}
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: importing ? '10px 11px' : '9px 11px',
          borderRadius: 10,
          border: selected
            ? '1px solid rgba(22, 132, 252, 0.55)'
            : importing
              ? '1px solid rgba(22, 132, 252, 0.28)'
              : '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
          background: selected
            ? 'rgba(22, 132, 252, 0.12)'
            : importing
              ? 'rgba(22, 132, 252, 0.06)'
              : 'var(--arkme-surface-subtle, rgba(15, 23, 42, 0.03))',
          color: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          transition: 'background 120ms ease, border-color 120ms ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span
            aria-hidden
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: '#1684fc',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            钉
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                钉钉归档
              </span>
              {importing ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: '#1684fc',
                    background: 'rgba(22, 132, 252, 0.14)',
                    borderRadius: 999,
                    padding: '1px 6px',
                    flexShrink: 0,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {uploadingTotal > 0 ? `导入中 ${pct}%` : '导入中'}
                </span>
              ) : (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 500,
                    color: 'var(--arkme-text-secondary, #64748b)',
                    background: 'rgba(100, 116, 139, 0.12)',
                    borderRadius: 999,
                    padding: '1px 6px',
                    flexShrink: 0,
                  }}
                >
                  私密
                </span>
              )}
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: 'var(--arkme-text-secondary, #64748b)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginTop: 2,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {importing
                ? `${receivedLabel}${stalled ? ' · 暂未新增' : summary.hasArchive ? ' · 已入库可看' : ' · 准备中'}`
                : completedSubtitle(completedBatches, completedMessages, Boolean(summary.completedMessagesExact))}
            </div>
          </div>
        </div>
        {importing && (
          <div
            aria-hidden
            style={{
              height: 4,
              width: '100%',
              borderRadius: 999,
              background: 'rgba(22, 132, 252, 0.16)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${Math.max(uploadingReceived > 0 ? 3 : 0, pct)}%`,
                background: stalled ? '#f59e0b' : '#1684fc',
                borderRadius: 999,
                transition: 'width 260ms ease',
              }}
            />
          </div>
        )}
      </button>
    </div>
  )
}
