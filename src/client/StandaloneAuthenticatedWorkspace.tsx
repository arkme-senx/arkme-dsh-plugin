import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import './client-account-reset.js'
import './composer-draft-auth-binding.js'
import './private-chat-actions-auth-binding.js'
import { ArkmeWorkBuddyFeedback } from './ArkmeWorkBuddyFeedback.js'
import {
  ArkmePersistentDetails,
  ArkmePersistentSidebar,
  ArkmePersistentWorkspace,
  type ArkmePersistentSidebarProps,
} from './ArkmePersistentShell.js'
import { ArkmeSettingsHost, type ArkmeSettingsPreferences } from './ArkmeSettingsDialog.js'
import { ArkmeSocialBindingDialog } from './ArkmeSocialBindingDialog.js'
import { ArkmeWebLoginOverlay } from './ArkmeWebLoginOverlay.js'
import { AppMigrationDialog } from './AppMigrationDialog.js'
import { appMigrationStore, localMigrationDesktop } from './app-migration-store.js'
import { arkmeAppUpdateStore } from './app-update-store.js'
import { renderArkmeShellSlot } from './arkme-shell-slots.js'
import { bindAttachmentPreviewAccount } from './attachment-preview-auth-binding.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { connectDesktopBranding, type DesktopBrandingBridge } from './desktop-branding.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import {
  arkmeDesktopNotifications,
  type ArkmeDesktopNotificationActivation,
  type ArkmeDesktopNotificationActivationOutcome,
} from './desktop-notification-runtime.js'
import { openEmbeddedDshSession } from './DeepSeekHarnessSurface.js'
import { bindArkmeDeepLinks, emitArkmeDeepLinkError } from './arkme-deeplink-consumer.js'
import { bindPrivateChatDeepLinks, emitPrivateChatDeepLinkError } from './private-chat-deeplink.js'
import { ArkmePrivateChatDeepLinkFeedback } from './ArkmePrivateChatDeepLinkFeedback.js'
import { installModalInteractions } from './modal-interactions.js'
import { arkmeNotificationActivation, type ArkmeNotificationActivationSnapshot } from './notification-activation-store.js'
import { installArkmeRedesignStyles } from './redesign/styles.js'
import { bindScreenshotAskDsh } from './screenshot-ask-dsh.js'
import { arkmeUi } from './ui-controller.js'
import { WORKBUDDY_AUTHORIZATION_OPEN, workBuddyAccountScope } from './workbuddy-authorization.js'
import { WorkspaceCrashDiagnostics, WorkspaceNavigationTrace } from './workspace-crash-diagnostics.js'
import { clearLastNavigationCache, clearNavigationSelectedSources } from './navigation-cache.js'
import { callArkme } from './api.js'
import { bindConversationWindows } from './conversation-window-sync.js'
import { bindLongArticleWindowAccount } from './long-article-window.js'
import { bindMiniAppWindowMainHost } from './miniapp-window.js'
import type { ArkmeOpenPrivateChatResult, ArkmeSourceItem, ArkmeSourceList } from '../types.js'

const EMPTY_SESSIONS_STATE = Object.freeze({
  phase: 'ready',
  ids: [] as readonly string[],
  byId: {} as Record<string, never>,
  current: undefined,
})

function useEmptySessions<T>(select: (state: typeof EMPTY_SESSIONS_STATE) => T): T {
  return select(EMPTY_SESSIONS_STATE)
}

async function resolveNotificationSource(
  activation: ArkmeDesktopNotificationActivation,
  signal: AbortSignal,
): Promise<{ source?: ArkmeSourceItem; lookup: 'cache' | 'page' | 'miss' }> {
  const matches = (source: ArkmeSourceItem) => source.sourceRef === activation.sourceRef
    || (activation.sourceKey !== undefined && source.sourceKey === activation.sourceKey)
  const cached = arkmeChatDirectory.getSnapshot().sources.find(matches)
  if (cached !== undefined) return { source: cached, lookup: 'cache' }
  let cursor: string | undefined
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const page = await callArkme<ArkmeSourceList>('sources.list', {
      directory: 'root',
      limit: 50,
      refresh: true,
      ...(cursor === undefined ? {} : { cursor }),
    }, signal)
    const source = page.items.find(matches)
    if (source !== undefined) return { source, lookup: 'page' }
    if (!page.hasMore || page.nextCursor === undefined) return { lookup: 'miss' }
    cursor = page.nextCursor
  }
  return { lookup: 'miss' }
}

export interface StandaloneAuthenticatedWorkspaceProps {
  preferences: ArkmeSettingsPreferences
  loginT: TranslateNS<'arkme.login'>
  gateEnabled: boolean
}

export default function StandaloneAuthenticatedWorkspace({
  preferences,
  loginT,
  gateEnabled,
}: StandaloneAuthenticatedWorkspaceProps) {
  const [trace] = useState(() => new WorkspaceNavigationTrace())
  const webMode = isArkmeWebRuntimeMode()

  useLayoutEffect(() => {
    installArkmeRedesignStyles()
  }, [])

  useEffect(() => {
    const recordNavigation = () => { trace.record(arkmeUi.getSnapshot()) }
    recordNavigation()
    return arkmeUi.subscribe(recordNavigation)
  }, [trace])

  useEffect(() => {
    const stopBranding = webMode
      ? () => undefined
      : connectDesktopBranding(
          (window as Window & { arkmeDesktop?: { branding?: DesktopBrandingBridge } }).arkmeDesktop?.branding,
        )
    const stopModal = installModalInteractions()
    const stopDeepLinks = bindArkmeDeepLinks({
      location: window.location,
      history: window.history,
      target: window,
      authStore: arkmeAuthStore,
      ui: arkmeUi,
      onError: error => { emitArkmeDeepLinkError(error) },
    })
    const stopPrivateChatDeepLinks = bindPrivateChatDeepLinks({
      location: window.location,
      history: window.history,
      target: window,
      authStore: arkmeAuthStore,
      ui: arkmeUi,
      chatDirectory: arkmeChatDirectory,
      openPrivateChat: (peerUserId, signal) =>
        callArkme<ArkmeOpenPrivateChatResult>('chat.private.open', { peerUserId }, signal),
      onError: error => { emitPrivateChatDeepLinkError(error) },
    })
    const stopUpdate = webMode ? () => undefined : arkmeAppUpdateStore.start()
    const stopMigration = !webMode && localMigrationDesktop() ? appMigrationStore.start() : () => undefined
    const stopScreenshotAsk = webMode ? () => undefined : bindScreenshotAskDsh()
    const stopConversationWindows = webMode ? () => undefined : bindConversationWindows()
    const stopLongArticle = webMode ? () => undefined : bindLongArticleWindowAccount()
    const stopMiniAppWindows = webMode ? () => undefined : bindMiniAppWindowMainHost()
    const stopAttachmentPreview = bindAttachmentPreviewAccount()

    let disposed = false
    let resolving: { activation: ArkmeDesktopNotificationActivation; controller: AbortController } | undefined
    const complete = (activation: ArkmeDesktopNotificationActivation, outcome: ArkmeDesktopNotificationActivationOutcome) => {
      if (activation.activationId !== undefined) {
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, outcome)
      }
    }
    const completeDisplaced = (displaced: ArkmeNotificationActivationSnapshot | undefined) => {
      if (displaced?.source === undefined) return
      complete({
        ...(displaced.activationId === undefined ? {} : { activationId: displaced.activationId }),
        sourceRef: displaced.source.sourceRef,
        ...(displaced.source.sourceKey === undefined ? {} : { sourceKey: displaced.source.sourceKey }),
      }, 'superseded')
    }
    const stopActivation = arkmeDesktopNotifications.onActivated(activation => {
      if (activation.kind === 'workbuddy-grant') {
        const current = activation.accountScope === workBuddyAccountScope()
        if (current) document.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_OPEN, {
          detail: { accountScope: activation.accountScope, grantId: activation.grantId },
        }))
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, current ? 'resolved' : 'not-found')
        return
      }
      if (resolving !== undefined) {
        resolving.controller.abort()
        complete(resolving.activation, 'superseded')
        resolving = undefined
      }
      const request = new AbortController()
      resolving = { activation, controller: request }
      void resolveNotificationSource(activation, request.signal).then(result => {
        if (disposed || resolving?.controller !== request) return
        if (result.source === undefined) {
          resolving = undefined
          complete(activation, 'not-found')
          return
        }
        arkmeChatDirectory.upsert(result.source)
        arkmeUi.activateNotificationSource(result.source)
        completeDisplaced(arkmeNotificationActivation.publish(activation.activationId, result.source))
        resolving = undefined
      }).catch(() => {
        if (disposed || resolving?.controller !== request) return
        resolving = undefined
        complete(activation, request.signal.aborted ? 'superseded' : 'failed')
      })
    })

    return () => {
      disposed = true
      resolving?.controller.abort()
      stopActivation()
      stopAttachmentPreview()
      stopMiniAppWindows()
      stopLongArticle()
      stopConversationWindows()
      stopScreenshotAsk()
      stopMigration()
      stopUpdate()
      stopPrivateChatDeepLinks()
      stopDeepLinks()
      stopModal()
      stopBranding()
    }
  }, [webMode])

  const closeDetails = () => undefined
  const renderSlot: ArkmePersistentSidebarProps['renderSlot'] = (name, owner): ReactNode =>
    renderArkmeShellSlot(name, owner)

  const sidebarProps = {
    collapsed: false,
    useSessions: useEmptySessions,
    renderSlot,
    closeDetails,
    collapseSidebar: () => undefined,
    searchDshMessages: async () => ({ items: [], hasMore: false }),
    openDshSession: openEmbeddedDshSession,
  } as unknown as Parameters<typeof ArkmePersistentSidebar>[0]

  const workspaceProps = {
    useSessions: useEmptySessions,
    closeDetails,
    t: loginT,
  } as unknown as Parameters<typeof ArkmePersistentWorkspace>[0]

  const detailsProps = {
    closeDetails,
    width: 0,
    viewportWidth: typeof window === 'undefined' ? 1280 : window.innerWidth,
    canShow: false,
    useSessions: useEmptySessions,
  } as unknown as Parameters<typeof ArkmePersistentDetails>[0]

  return <>
    <div
      data-rightbar-collapsed="true"
      data-details-collapsed="true"
      className="arkme-standalone-grid"
      style={{
        width: '100%',
        height: '100%',
        display: 'grid',
        gridTemplateColumns: 'min(var(--arkme-persistent-sidebar-width, 368px), 48vw) minmax(0, 1fr) 0px',
        overflow: 'hidden',
      }}
    >
      <div data-slot="sidebar" style={{ minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <WorkspaceCrashDiagnostics
          trace={trace}
          surface="sidebar"
          isolate
          fallback={reset => <div
            role="alert"
            data-arkme-panel-error="sidebar"
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: 16,
              background: 'var(--dsw-specific-sidebar-fill, #f6f7f9)',
              color: 'var(--dsw-alias-label-secondary, #5c6470)',
              fontSize: 13,
              textAlign: 'center',
              boxSizing: 'border-box',
            }}
          >
            <span>侧栏遇到临时渲染异常</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                onClick={reset}
                style={{
                  height: 30,
                  padding: '0 12px',
                  border: 0,
                  borderRadius: 8,
                  background: 'var(--dsw-alias-button-primary-fill, #17191c)',
                  color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
                  fontFamily: 'inherit',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                重试侧栏
              </button>
              <button
                type="button"
                onClick={() => {
                  clearLastNavigationCache()
                  clearNavigationSelectedSources()
                  arkmeUi.showArkoHome({ resetVisit: true })
                  reset()
                }}
                style={{
                  height: 30,
                  padding: '0 12px',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))',
                  borderRadius: 8,
                  background: 'var(--dsw-alias-bg-base, #ffffff)',
                  color: 'var(--dsw-alias-label-primary, #17191c)',
                  fontFamily: 'inherit',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                回到首页
              </button>
            </div>
          </div>}
        >
          <ArkmePersistentSidebar {...sidebarProps} />
        </WorkspaceCrashDiagnostics>
      </div>
      <div data-slot="main" style={{ minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <WorkspaceCrashDiagnostics trace={trace} surface="main">
          <ArkmePersistentWorkspace {...workspaceProps} />
        </WorkspaceCrashDiagnostics>
      </div>
      <div data-slot="rightbar" style={{ width: 0, height: 0, overflow: 'hidden' }}>
        <WorkspaceCrashDiagnostics trace={trace} surface="details" isolate fallback={() => null}>
          <ArkmePersistentDetails {...detailsProps} />
        </WorkspaceCrashDiagnostics>
      </div>
    </div>

    {!gateEnabled && <ArkmeWebLoginOverlay t={loginT} />}
    <WorkspaceCrashDiagnostics
      trace={trace}
      surface="settings"
      isolate
      fallback={reset => <div
        role="alert"
        data-arkme-panel-error="settings"
        style={{
          position: 'fixed',
          right: 20,
          bottom: 20,
          zIndex: 1200,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 14px',
          borderRadius: 12,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))',
          background: 'var(--dsw-alias-bg-layer-2, #f3f4f6)',
          color: 'var(--dsw-alias-label-primary, #17191c)',
          boxShadow: 'var(--dsw-shadow-lv2, 0 4px 16px rgba(0,0,0,0.12))',
          fontSize: 13,
        }}
      >
        <span>设置面板遇到临时渲染异常</span>
        <button
          type="button"
          onClick={reset}
          style={{
            height: 28,
            padding: '0 10px',
            border: 0,
            borderRadius: 8,
            background: 'var(--dsw-alias-button-primary-fill, #17191c)',
            color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
            fontFamily: 'inherit',
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          关闭
        </button>
      </div>}
    >
      <ArkmeSettingsHost preferences={preferences} />
    </WorkspaceCrashDiagnostics>
    <ArkmeSocialBindingDialog />
    {!webMode && <AppMigrationDialog />}
    <ArkmeWorkBuddyFeedback />
    <ArkmePrivateChatDeepLinkFeedback />
  </>
}
