import { lazy, Suspense, useEffect, useRef } from 'react'
import { ArkmeCloseButton } from '../ArkmeCloseButton.js'
import { arkmeTheme } from '../arkme-theme.js'
import type { LocationDateFilter } from '../day-location-cache.js'
import { tr } from '../locale.js'
import type { EvidenceDrawerState } from './miniapp-player-helpers.js'

const LazyArkmeCallDetailDrawer = lazy(async () => {
  const mod = await import('../ArkmeCallDetailDrawer.js')
  return { default: mod.ArkmeCallDetailDrawer }
})

const LazyArkmeLocationDialog = lazy(async () => {
  const mod = await import('../ArkmeLocationDialog.js')
  return { default: mod.ArkmeLocationDialog }
})

const LazyArkmeTimelineDetailDrawer = lazy(async () => {
  const mod = await import('../ArkmeNoteDetails.js')
  return { default: mod.ArkmeTimelineDetailDrawer }
})

export interface ArkmeMiniAppEvidenceDrawerProps {
  evidence: EvidenceDrawerState | undefined
  evidenceLocationDate: LocationDateFilter | undefined
  onCloseEvidence: () => void
  onToggleOriginal: () => void
  onRetryRecord: (recordUid: string) => void
  onCloseLocation: () => void
}

/**
 * Single unified evidence drawer covering record details (both `bridge_event` and `ui_open`),
 * call details, and inline location-day fallback. Replaces the two previously duplicated
 * `evidenceDetail` / `evidenceRecord` state and JSX branches.
 */
export function ArkmeMiniAppEvidenceDrawer({
  evidence,
  evidenceLocationDate,
  onCloseEvidence,
  onToggleOriginal,
  onRetryRecord,
  onCloseLocation,
}: ArkmeMiniAppEvidenceDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const focusKey = evidence?.kind === 'record'
    ? `record:${evidence.source}:${evidence.recordUid}`
    : evidence?.kind === 'call'
      ? `call:${evidence.callRef}`
      : ''

  useEffect(() => {
    if (focusKey) {
      drawerRef.current?.focus()
    }
  }, [focusKey])

  const useFixedBackdrop = evidence?.kind === 'call' || (evidence?.kind === 'record' && evidence.source === 'ui_open')

  return (
    <>
      {evidence && (
        <div
          data-arkme-miniapp-evidence-drawer={evidence.kind}
          data-arkme-miniapp-evidence-source={evidence.kind === 'record' ? evidence.source : 'ui_open'}
          style={{
            position: useFixedBackdrop ? 'fixed' : 'absolute',
            inset: 0,
            zIndex: useFixedBackdrop ? 180 : 42,
            background: useFixedBackdrop ? 'rgba(15, 23, 42, 0.44)' : 'rgba(0, 0, 0, 0.34)',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onCloseEvidence()
          }}
        >
          <div
            ref={drawerRef}
            tabIndex={-1}
            style={{
              width: useFixedBackdrop ? 'min(520px, 100vw)' : 'min(540px, 100%)',
              height: '100%',
              background: arkmeTheme.base,
              color: arkmeTheme.text,
              boxShadow: '-12px 0 36px rgba(15, 23, 42, 0.25)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'auto',
              outline: 'none',
            }}
          >
            {evidence.kind === 'call' ? (
              <Suspense fallback={null}>
                <LazyArkmeCallDetailDrawer callRef={evidence.callRef} onClose={onCloseEvidence} />
              </Suspense>
            ) : evidence.item ? (
              <Suspense fallback={null}>
                <LazyArkmeTimelineDetailDrawer
                  item={evidence.item}
                  canExtend={false}
                  showOriginal={evidence.showOriginal}
                  onToggleOriginal={onToggleOriginal}
                  onClose={onCloseEvidence}
                />
              </Suspense>
            ) : (
              <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{evidence.source === 'bridge_event' ? tr('快记详情') : tr('记录详情')}</strong>
                  <ArkmeCloseButton
                    type="button"
                    onClick={onCloseEvidence}
                    aria-label={evidence.source === 'bridge_event' ? tr('关闭快记详情') : tr('关闭记录详情')}
                  />
                </div>
                <p
                  role={evidence.error ? 'alert' : 'status'}
                  style={{
                    margin: 0,
                    fontSize: 13,
                    color: evidence.error ? arkmeTheme.danger : arkmeTheme.secondary,
                  }}
                >
                  {evidence.error || (evidence.source === 'bridge_event' ? tr('加载快记详情中…') : tr('正在加载记录详情…'))}
                </p>
                {evidence.error && evidence.retryable && (
                  <button
                    type="button"
                    data-arkme-miniapp-evidence-retry="true"
                    onClick={() => onRetryRecord(evidence.recordUid)}
                    style={{
                      alignSelf: 'flex-start',
                      padding: '6px 14px',
                      borderRadius: 8,
                      border: `1px solid ${arkmeTheme.borderSoft}`,
                      background: 'transparent',
                      color: arkmeTheme.text,
                      cursor: 'pointer',
                    }}
                  >
                    {tr('重试')}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {evidenceLocationDate && (
        <Suspense fallback={null}>
          <LazyArkmeLocationDialog
            standalone={false}
            initialDate={evidenceLocationDate}
            onClose={onCloseLocation}
          />
        </Suspense>
      )}
    </>
  )
}
