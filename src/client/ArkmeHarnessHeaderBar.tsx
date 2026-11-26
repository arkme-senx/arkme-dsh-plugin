import { House } from '@phosphor-icons/react/dist/icons/House'
import { useSyncExternalStore, type CSSProperties } from 'react'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import { ArkoExecutionModeTabs } from './ArkmeArkoHeaderControls.js'
import { ArkoWorkroomStrip } from './ArkmeArkoWorkroomUI.js'
import { arkmeArkoProfileStore, arkoPresentationName } from './arko-profile-store.js'
import { arkoWorkroomsStore, useUnifiedArkoWorkrooms, type ArkmeArkoDesktopWorkroom } from './arko-workrooms-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { useHarnessActivity } from './use-harness-activity.js'

export interface ArkmeHarnessHeaderBarProps {
  accountScope: string | undefined
  onReturnHome(): void
  onOpenFullArko(): void
  onSelectLocal?(): void
  onOpenCloudThread?(sessionId: number, title?: string): void
  onOpenDshSession(sessionId: string): void
  onOpenDesktopWorkroom?(workroom: ArkmeArkoDesktopWorkroom): void
  onNewDshSession(): void
}

const styles: Record<string, CSSProperties> = {
  bar: {
    flex: 'none',
    height: 46,
    padding: '0 16px',
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    background: arkmeTheme.base,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    color: arkmeTheme.text,
    position: 'relative',
    zIndex: 4,
  },
  identityGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flex: 'none',
  },
  identityName: {
    margin: 0,
    fontSize: 14.5,
    fontWeight: 600,
    lineHeight: '20px',
    color: arkmeTheme.text,
    whiteSpace: 'nowrap',
  },
  spacer: {
    flex: 1,
    minWidth: 0,
    height: '100%',
  },
  rightActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    flex: 'none',
  },
  homeButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 28,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 8,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    flex: 'none',
  },
}

/**
 * Slim unified header sitting directly above the native DSH surface.
 * Provides one-click Cloud / Local switching right next to the Arko name while
 * leaving the native DSH session dropdown and conversation flow untouched below.
 */
export function ArkmeHarnessHeaderBar({
  accountScope,
  onReturnHome,
  onOpenFullArko,
  onSelectLocal,
  onOpenCloudThread,
  onOpenDshSession,
  onOpenDesktopWorkroom,
}: ArkmeHarnessHeaderBarProps) {
  useArkmeLocale()
  const activity = useHarnessActivity(accountScope)
  const unified = useUnifiedArkoWorkrooms(accountScope, activity)
  const profileSnapshot = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const displayName = arkoPresentationName(profileSnapshot.profile)

  return <header
    data-arkme-owned="arko-harness-header"
    data-arkme-window-drag-region="conversation"
    style={styles.bar}
  >
    <div style={styles.identityGroup}>
      <ArkmeArkoAvatar size={26} />
      <span style={styles.identityName}>{displayName}</span>
      <ArkoExecutionModeTabs
        active="local"
        localOnline
        onSelectCloud={onOpenFullArko}
        onSelectLocal={() => { onSelectLocal?.() }}
      />
    </div>

    <div data-arkme-window-drag-region="conversation" style={styles.spacer} />

    <div style={styles.rightActions}>
      <ArkoWorkroomStrip
        items={unified.stripItems}
        onSelectItem={item => {
          if (item.source === 'cloud' && item.sessionId !== undefined) {
            onOpenCloudThread?.(item.sessionId, item.title)
          } else if (item.source === 'desktop') {
            if (onOpenDesktopWorkroom && item.sessionRef) {
              onOpenDesktopWorkroom({
                key: item.id,
                runtimeRef: item.runtimeRef ?? '',
                sessionRef: item.sessionRef,
                title: item.title,
                desktopName: item.desktopName ?? tr('本机电脑'),
                local: item.local !== false,
                sameDesktop: item.local !== false,
                online: item.online !== false,
                status: item.status,
                unread: item.group === 'unread',
                updatedAtMillis: item.updatedAtMillis,
              })
            } else if (item.sessionRef) {
              onOpenDshSession(item.sessionRef)
            }
          }
        }}
        onCancelCloudItem={item => {
          if (item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined) {
            void arkoWorkroomsStore.cancelCloudRun(item.sessionId, item.assistantMessageId, item.runUid)
          }
        }}
        onMarkAllRead={ids => { void arkoWorkroomsStore.markRead(ids) }}
      />
      <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-return-arko-home="true"
        aria-label={tr('返回 Arko 首页')}
        title={tr('返回 Arko 首页 (Esc)')}
        style={styles.homeButton}
        onClick={onReturnHome}
      >
        <House size={14} aria-hidden />
        <span>{tr('首页')}</span>
      </button>
    </div>
  </header>
}
