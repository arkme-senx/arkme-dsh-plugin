import { useSyncExternalStore } from 'react'
import { ArkoConversationHeader } from './ArkoConversationHeader.js'
import { ArkoNativeSessionDropdown } from './ArkoLocalSessionDropdown.js'
import { ArkoWorkroomStrip } from './ArkmeArkoWorkroomUI.js'
import { arkmeArkoProfileStore, arkoPresentationName } from './arko-profile-store.js'
import { arkoWorkroomsStore, useUnifiedArkoWorkrooms, type ArkmeArkoDesktopWorkroom } from './arko-workrooms-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { useHarnessActivity } from './use-harness-activity.js'

export interface ArkmeHarnessHeaderBarProps {
  accountScope: string | undefined
  onReturnHome(): void
  onOpenFullArko(): void
  onOpenCloudThread?(sessionId: number, title?: string): void
  onOpenDshSession(sessionId: string): void
  onOpenDesktopWorkroom?(workroom: ArkmeArkoDesktopWorkroom): void
  onNewDshSession(): void
}

/**
 * Shared Arko chrome above the retained native DSH surface.
 * The centered picker reads the native Controller; original native controls occupy the top action seats.
 */
export function ArkmeHarnessHeaderBar({
  accountScope,
  onReturnHome,
  onOpenFullArko,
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

  return <ArkoConversationHeader owned="arko-harness-header" displayName={`${displayName} · ${tr('本机工作台')}`} active="local" localOnline
    showExecutionTabs={false}
    onSelectCloud={onOpenFullArko} onSelectLocal={() => undefined}
    actions={<>
      <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-harness-return-home="true"
        onClick={onReturnHome}
        style={{
          height: 28,
          padding: '0 10px',
          borderRadius: 8,
          border: '1px solid var(--dsw-alias-border-soft, rgba(23,25,28,.1))',
          background: 'transparent',
          color: 'inherit',
          font: 'inherit',
          fontSize: 12,
          fontWeight: 500,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {tr('← 回到首页')}
      </button>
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
      <span data-arkme-native-utilities-seat aria-hidden style={{ width: 'var(--arkme-native-utilities-width, 0px)', height: 28, flex: 'none' }} />
      <span data-arkme-native-sidebar-toggle-seat aria-hidden style={{ width: 28, height: 28, flex: 'none' }} />
    </>}>
      <ArkoNativeSessionDropdown displayName={displayName} accountScope={accountScope} />
  </ArkoConversationHeader>
}
