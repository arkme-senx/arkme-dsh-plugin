import { ArkmeWorkBuddyFeedback } from './ArkmeWorkBuddyFeedback.js'
import { WORKBUDDY_AUTHORIZATION_OPEN, workBuddyAccountScope } from './workbuddy-authorization.js'
import { installArkmeSettingsDialog } from './ArkmeSettingsDialog.js'
import { installModalInteractions } from './modal-interactions.js'
import { ArkmeLogoutFailureToast } from './ArkmeLogoutFailureToast.js'
import { OfflineContextPreview, offlineContextPreviewRequested } from './offline-context/OfflineContextPreview.js'
import { bindScreenshotAskDsh } from './screenshot-ask-dsh.js'
import { ArkmeScreenshotWindow } from './ArkmeScreenshotWindow.js'
import { screenshotWindowRequested, nativeScreenshotBridge } from './native-screenshot.js'
import { registerConversationWindowRoot } from './conversation-window-root.js'
import { conversationWindowRequested } from './conversation-window.js'
import { bindConversationWindows } from './conversation-window-sync.js'
import { createRoot } from 'react-dom/client'
import { registerLongArticleWindowRoot } from './long-article-window-root.js'
import { bindLongArticleWindowAccount, longArticleWindowRequested } from './long-article-window.js'
import { registerMiniAppWindowRoot } from './miniapp-window-root.js'
import { bindMiniAppWindowMainHost, miniAppWindowRequested } from './miniapp-window.js'
import { bindAttachmentPreviewAccount } from './attachment-preview-auth-binding.js'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import { AppMigrationDialog } from './AppMigrationDialog.js'
import { ArkmeSocialBindingDialog } from './ArkmeSocialBindingDialog.js'
import { appMigrationStore, localMigrationDesktop } from './app-migration-store.js'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ArkmeOpenPrivateChatResult, ArkmeSourceItem, ArkmeSourceList } from '../types.js'
import './client-account-reset.js'
import './composer-draft-auth-binding.js'
import './private-chat-actions-auth-binding.js'
import { callArkme } from './api.js'
import { connectArkmeLocale, tr } from './locale.js'
import { connectDesktopBranding, type DesktopBrandingBridge } from './desktop-branding.js'
import { ArkmeStartupAuthGate, startupAuthGateEnabled } from './ArkmeStartupAuthGate.js'
import { ArkmeWebLoginOverlay } from './ArkmeWebLoginOverlay.js'
import {
  ArkmePersistentDetails, ArkmePersistentSidebar, ArkmePersistentWorkspace,
} from './ArkmePersistentShell.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { isArkmeChatDirectorySource } from './source-list.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAppUpdateStore } from './app-update-store.js'
import {
  arkmeDesktopNotifications,
  type ArkmeDesktopNotificationActivation,
  type ArkmeDesktopNotificationActivationOutcome,
} from './desktop-notification-runtime.js'
import {
  arkmeNotificationActivation, type ArkmeNotificationActivationSnapshot,
} from './notification-activation-store.js'
import { arkmeUi } from './ui-controller.js'
import { WorkspaceCrashDiagnostics, WorkspaceNavigationTrace } from './workspace-crash-diagnostics.js'
import type { ComponentProps } from 'react'
import { bindArkmeDeepLinks, emitArkmeDeepLinkError } from './arkme-deeplink-consumer.js'
import { bindPrivateChatDeepLinks, emitPrivateChatDeepLinkError } from './private-chat-deeplink.js'
import { ArkmePrivateChatDeepLinkFeedback } from './ArkmePrivateChatDeepLinkFeedback.js'
import { deepSeekHarnessEmbedRequested, openEmbeddedDshSession } from './DeepSeekHarnessSurface.js'
import { installArkmeRedesignStyles } from './redesign/styles.js'
import { installHarnessConversationLayoutLoader } from './harness-conversation-layout.js'
import { DesktopHarnessReadinessCommit } from './desktop-harness-readiness.js'
import {
  ARKME_LOGIN_LOCALE_NAMESPACE, arkmeLoginEn, arkmeLoginZh,
} from './arkme-login-locales.js'

export const inject = ['slots', 'layout', 'locale', 'theme', 'sessions', 'modules']

function closeLayoutDetails(layout: ClientContext['layout']): void {
  const compatible = layout as typeof layout & {
    closeDetails?: () => void
    closeRightbar?: () => void
  }
  if (typeof compatible.closeRightbar === 'function') return compatible.closeRightbar()
  if (typeof compatible.closeDetails === 'function') return compatible.closeDetails()
  throw new Error('当前 DSH 版本不支持关闭详情面板')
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

function logNotificationActivation(
  stage: string,
  activation: Pick<ArkmeDesktopNotificationActivation, 'activationId' | 'sourceKey'>,
  details: { lookup?: 'cache' | 'page' | 'miss'; outcome?: ArkmeDesktopNotificationActivationOutcome } = {},
): void {
  console.info('dsh-arkme: notification_activation', JSON.stringify({
    stage,
    ...(activation.activationId === undefined ? {} : { activationId: activation.activationId }),
    hasSourceKey: activation.sourceKey !== undefined,
    ...(details.lookup === undefined ? {} : { lookup: details.lookup }),
    ...(details.outcome === undefined ? {} : { outcome: details.outcome }),
  }))
}

/** Keep Arkme's shell resident and embed the native DSH client only in its conversation region. */
export function apply(ctx: ClientContext): void {
  ctx.effect(installModalInteractions, 'dsh-arkme: modal pointer and close interactions')
  // Only the main top frame is authorized by the desktop to register this capability.
  void nativeScreenshotBridge()?.enableStandaloneEditor?.('reset-v1').catch(() => {})
  // Explicit loopback-only review surface; never inject synthetic events into a real chat.
  if (typeof window !== 'undefined' && offlineContextPreviewRequested()) {
    ctx.effect(() => connectArkmeLocale(ctx.locale), 'dsh-arkme: offline context preview language')
    ctx.effect(() => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      root.render(<OfflineContextPreview />)
      return () => { root.unmount(); host.remove() }
    }, 'dsh-arkme: offline context interaction preview')
    return
  }
  if (!deepSeekHarnessEmbedRequested() && !screenshotWindowRequested()) {
    ctx.effect(() => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      root.render(<ArkmeSocialBindingDialog />)
      return () => { root.unmount(); host.remove() }
    }, 'dsh-arkme: social action binding prompt')
  }
  if (screenshotWindowRequested()) {
    ctx.effect(() => {
      const host = document.createElement('div')
      host.dataset.arkmeOwned = 'screenshot-window'
      Object.assign(host.style, {position:'fixed',inset:'0',zIndex:'2147483000',background:'#181a20'})
      document.body.append(host)
      const root = createRoot(host)
      root.render(<ArkmeScreenshotWindow />)
      return () => { root.unmount(); host.remove() }
    }, 'dsh-arkme: screenshot editor')
    return
  }

  if (conversationWindowRequested()) {
    ctx.effect(() => connectArkmeLocale(ctx.locale), 'dsh-arkme: conversation language')
    ctx.effect(() => bindConversationWindows(), 'dsh-arkme: conversation sync')
    ctx.effect(() => bindAttachmentPreviewAccount(), 'dsh-arkme: conversation preview lifetime')
    registerConversationWindowRoot(ctx)
    return
  }

  if (longArticleWindowRequested()) {
    ctx.effect(() => connectArkmeLocale(ctx.locale), 'dsh-arkme: article language')
    registerLongArticleWindowRoot(ctx)
    return
  }

  if (miniAppWindowRequested()) {
    ctx.effect(() => connectArkmeLocale(ctx.locale), 'dsh-arkme: miniapp window language')
    registerMiniAppWindowRoot(ctx)
    return
  }

	if (deepSeekHarnessEmbedRequested()) return
	if (typeof window !== 'undefined' && window.location !== undefined && window.history !== undefined) {
		ctx.effect(() => bindArkmeDeepLinks({
			location: window.location,
			history: window.history,
			target: window,
			authStore: arkmeAuthStore,
			ui: arkmeUi,
			onError: error => { emitArkmeDeepLinkError(error) },
		}), 'dsh-arkme: extension share and miniapp deep links')
		ctx.effect(() => bindPrivateChatDeepLinks({
			location: window.location,
			history: window.history,
			target: window,
			authStore: arkmeAuthStore,
			ui: arkmeUi,
			chatDirectory: arkmeChatDirectory,
			openPrivateChat: (peerUserId, signal) =>
				callArkme<ArkmeOpenPrivateChatResult>('chat.private.open', { peerUserId }, signal),
			onError: error => { emitPrivateChatDeepLinkError(error) },
		}), 'dsh-arkme: private chat deep links')
	}

  ctx.effect(() => ctx.locale.register(ARKME_LOGIN_LOCALE_NAMESPACE, {
    zh: arkmeLoginZh,
    en: arkmeLoginEn,
  }), 'dsh-arkme: login dictionaries')
  const loginT = ctx.locale.bind(ARKME_LOGIN_LOCALE_NAMESPACE)
  ctx.effect(() => connectArkmeLocale(ctx.locale), 'dsh-arkme: product language')
  ctx.effect(() => connectDesktopBranding((window as Window & {
    arkmeDesktop?: { branding?: DesktopBrandingBridge }
  }).arkmeDesktop?.branding), 'dsh-arkme: desktop brand language')

  ctx.effect(() => {
    if (!localMigrationDesktop()) return () => undefined
    const element = document.createElement('div')
    document.body.appendChild(element)
    const root = createRoot(element)
    root.render(<AppMigrationDialog />)
    const stop = appMigrationStore.start()
    return () => { stop(); root.unmount(); element.remove() }
  }, 'dsh-arkme: desktop migration download')
  ctx.effect(() => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<><ArkmeLogoutFailureToast /><ArkmeWorkBuddyFeedback /><ArkmePrivateChatDeepLinkFeedback /></>)
    return () => { root.unmount(); host.remove() }
  }, 'dsh-arkme: application feedback')
  ctx.effect(() => bindScreenshotAskDsh(), 'dsh-arkme: screenshot ask DSH')
  ctx.effect(() => bindConversationWindows(), 'dsh-arkme: conversation window lifetime')
  ctx.effect(() => bindLongArticleWindowAccount(), 'dsh-arkme: article window account')
  ctx.effect(() => bindMiniAppWindowMainHost(), 'dsh-arkme: miniapp window host')
  ctx.effect(() => bindAttachmentPreviewAccount(), 'dsh-arkme: attachment preview account lifetime')
  ctx.effect(() => arkmeAppUpdateStore.start(), 'dsh-arkme: client app update bridge')
  ctx.effect(() => installHarnessConversationLayoutLoader(ctx, document), 'dsh-arkme: native wide conversation exports')
  ctx.effect(() => {
    let disposed = false
    let resolving: {
      activation: ArkmeDesktopNotificationActivation
      controller: AbortController
    } | undefined
    const complete = (
      activation: ArkmeDesktopNotificationActivation,
      outcome: ArkmeDesktopNotificationActivationOutcome,
      lookup?: 'cache' | 'page' | 'miss',
    ): void => {
      logNotificationActivation('complete', activation, { outcome, ...(lookup === undefined ? {} : { lookup }) })
      if (activation.activationId !== undefined) {
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, outcome)
      }
    }
    const completeDisplaced = (snapshot: ArkmeNotificationActivationSnapshot | undefined): void => {
      if (snapshot?.source === undefined) return
      complete({
        ...(snapshot.activationId === undefined ? {} : { activationId: snapshot.activationId }),
        sourceRef: snapshot.source.sourceRef,
        ...(snapshot.source.sourceKey === undefined ? {} : { sourceKey: snapshot.source.sourceKey }),
      }, 'superseded')
    }
    const supersedePendingCommit = (): void => {
      const pending = arkmeNotificationActivation.getSnapshot()
      if (pending.source === undefined || !arkmeNotificationActivation.consume(pending.revision)) return
      completeDisplaced(pending)
    }
    const stop = arkmeDesktopNotifications.onActivated(activation => {
      if (activation.kind === 'workbuddy-grant') {
        const current = activation.accountScope === workBuddyAccountScope()
        if (current) document.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_OPEN, {
          detail: { accountScope: activation.accountScope, grantId: activation.grantId },
        }))
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, current ? 'resolved' : 'not-found')
        return
      }
      if (activation.activationId !== undefined) {
        if (resolving?.activation.activationId === activation.activationId) {
          logNotificationActivation('duplicate-resolving', activation)
          return
        }
        const pending = arkmeNotificationActivation.getSnapshot()
        if (pending.source !== undefined && pending.activationId === activation.activationId) {
          logNotificationActivation('duplicate-pending', activation)
          return
        }
      }
      const previous = resolving
      resolving = undefined
      if (previous !== undefined) {
        previous.controller.abort()
        complete(previous.activation, 'superseded')
      }
      supersedePendingCommit()
      const request = new AbortController()
      resolving = { activation, controller: request }
      logNotificationActivation('resolve-start', activation)
      void resolveNotificationSource(activation, request.signal).then(result => {
        if (disposed || resolving?.controller !== request) return
        if (result.source === undefined) {
          resolving = undefined
          complete(activation, 'not-found', result.lookup)
          return
        }
        const source = result.source
        logNotificationActivation('resolve-hit', activation, { lookup: result.lookup })
        if (isArkmeChatDirectorySource(source)) arkmeChatDirectory.upsert(source)
        arkmeUi.activateNotificationSource(source)
        completeDisplaced(arkmeNotificationActivation.publish(activation.activationId, source))
        resolving = undefined
      }).catch(() => {
        if (disposed || resolving?.controller !== request) return
        resolving = undefined
        complete(activation, request.signal.aborted ? 'superseded' : 'failed')
      })
    })
    return () => {
      disposed = true
      const active = resolving
      resolving = undefined
      if (active !== undefined) {
        active.controller.abort()
        complete(active.activation, 'superseded')
      }
      supersedePendingCommit()
      stop()
    }
  }, 'dsh-arkme: activate message notification sources')

  ctx.slots.inject('arkme.topic.actions', () => ctx.slots.register({ name: 'arkme.topic.actions', priority: 100 }, props => props.renderDefault()))
  ctx.slots.inject('arkme.send-to-self.entry', () => ctx.slots.register({ name: 'arkme.send-to-self.entry', priority: 100 }, props => props.renderEntry()))

  ctx.effect(() => ctx.slots.inject('sidebar', () => ctx.slots.register({
    name: 'sidebar', priority: -100,
    children: {
      'arkme.directory.entry': { kind: 'list', scope: 'root' },
      'arkme.send-to-self.entry': { kind: 'single', scope: 'root' },
      'arkme.topic.actions': { kind: 'single', scope: 'root' },
    },
    inject: () => ({
      collapseSidebar: () => { ctx.layout.toggleSidebar() },
      closeDetails: () => { closeLayoutDetails(ctx.layout) },
      searchDshMessages: async (query: string, signal: AbortSignal) => {
        const dshSessions = (ctx as unknown as { sessions?: ISessions }).sessions
        if (typeof dshSessions?.search !== 'function') throw new Error('当前 DSH 版本暂不支持任务消息搜索')
        const result = await dshSessions.search(query, signal)
        if (!result.ok) throw new Error(result.error.message)
        return result.value
      },
      openDshSession: openEmbeddedDshSession,
    }),
  }, ArkmePersistentSidebar)), 'dsh-arkme: permanent Arkme sidebar')

  ctx.effect(() => installArkmeSettingsDialog(ctx), 'dsh-arkme: independent product settings')

  ctx.effect(() => {
    const disposeStyles = installArkmeRedesignStyles()
    return () => {
      disposeStyles()
    }
  }, 'dsh-arkme: install redesign visual system')

  ctx.effect(() => {
    const trace = new WorkspaceNavigationTrace()
    const recordNavigation = () => { trace.record(arkmeUi.getSnapshot()) }
    recordNavigation()
    const disposeTrace = arkmeUi.subscribe(recordNavigation)
    function DiagnosticWorkspace(props: ComponentProps<typeof ArkmePersistentWorkspace>) {
      return <WorkspaceCrashDiagnostics trace={trace}><ArkmePersistentWorkspace {...props} /></WorkspaceCrashDiagnostics>
    }
    const disposeConversation = ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: 'conversation',
      priority: -100,
      locale: ARKME_LOGIN_LOCALE_NAMESPACE,
      inject: () => ({ closeDetails: () => { closeLayoutDetails(ctx.layout) } }),
    }, DiagnosticWorkspace))
    const disposeDetails = ctx.slots.inject('rightbar', () => ctx.slots.register({
      name: 'rightbar',
      priority: -100,
      inject: () => ({ closeDetails: () => { closeLayoutDetails(ctx.layout) } }),
    }, ArkmePersistentDetails))
    return () => {
      disposeTrace()
      disposeConversation()
      disposeDetails()
    }
  }, 'dsh-arkme: keep Arkme conversation seats around the embedded DeepSeek Harness')

  if (!startupAuthGateEnabled()) {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'arkme-web-login-overlay',
      order: 100,
      label: () => loginT('gate.dialog'),
      locale: ARKME_LOGIN_LOCALE_NAMESPACE,
    }, ArkmeWebLoginOverlay))
  }

  if (startupAuthGateEnabled()) {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'arkme-startup-auth-gate',
      order: 100,
      label: () => loginT('gate.dialog'),
      locale: ARKME_LOGIN_LOCALE_NAMESPACE,
    }, ArkmeStartupAuthGate))
  }

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'arkme-desktop-harness-readiness',
    order: -1_000,
    label: () => 'Arkme desktop harness readiness',
  }, DesktopHarnessReadinessCommit))
}

export { ArkmeFooterAction } from './ArkmeFooterAction.js'
export { ArkmeHeroBrandMark, ArkmeSidebarBrandMark, ArkmeSidebarBrandName } from './ArkmeBrand.js'
export { ArkmeFooterDropdown } from './ArkmeFooterDropdown.js'
export {
  DEEPSEEK_HARNESS_EMBED_QUERY,
  DeepSeekHarnessSurface,
  deepSeekHarnessEmbedRequested,
  deepSeekHarnessEmbedUrl,
} from './DeepSeekHarnessSurface.js'
export { ArkmeOutgoingCallHost, outgoingCallModalLayout } from './ArkmeOutgoingCallHost.js'
export { ArkmeMiniAppPlayerHost } from './ArkmeMiniAppPlayerHost.js'
export { ArkmeAssetLinkHost } from './ArkmeAssetLinkHost.js'
export { ArkmePrivateCallMenu } from './ArkmePrivateCallMenu.js'
export { ArkmeStartupAuthGate } from './ArkmeStartupAuthGate.js'
export { ArkmeWebLoginOverlay } from './ArkmeWebLoginOverlay.js'
export {
  ArkmePersistentClientRuntime, ArkmePersistentDetails,
  ArkmePersistentSidebar, ArkmePersistentWorkspace,
} from './ArkmePersistentShell.js'
export { ArkmeConversationSurface } from './ArkmeConversationSurface.js'
export { ArkmeCalendarSurface } from './ArkmeCalendarSurface.js'
export { ArkmeCallHistorySurface } from './ArkmeCallHistorySurface.js'
export { ArkmeRecordingSurface } from './ArkmeRecordingSurface.js'
export { ArkmeWorldSurface } from './ArkmeWorldSurface.js'
export { ArkmeSearchSurface } from './ArkmeSearchSurface.js'
export { ArkmeContactAddSurface } from './ArkmeContactAddSurface.js'
export { ArkmeArkoSurface } from './ArkmeArkoSurface.js'
// Keep the legacy export as a compatibility alias for existing consumers while
// the primary module and public terminology move to Marketplace.
export {
  ArkmeMarketplace,
  ArkmeMarketplace as ArkmeExtensionCenter,
} from './ArkmeMarketplace.js'
export { ArkmeUnifiedMarketPage } from './ArkmeUnifiedMarketPage.js'
export { ArkmeSharedExtensionDetail } from './ArkmeSharedExtensionDetail.js'
export {
	bindArkmeDeepLinks,
	emitArkmeDeepLinkError,
	parseArkmeHashDeepLink,
	parseMiniAppHashDeepLink,
	ARKME_DEEPLINK_ERROR_EVENT,
} from './arkme-deeplink-consumer.js'
export {
	consumeExtensionShareDeepLink,
	consumeExtensionShareDeepLinkIntent,
	extensionShareIntentFromHash,
	extensionShareRefFromHash,
	observeExtensionShareDeepLinks,
} from './extension-share-deeplink.js'
export {
	bindPrivateChatDeepLinks,
	privateChatIntentFromHash,
} from './private-chat-deeplink.js'
export {
  ArkmeExtensionReviewComposerDialog,
  ArkmeExtensionReviews,
  extensionRatingLabel,
  extensionReviewTree,
} from './ArkmeExtensionReviews.js'
export { ArkmeSurface } from './ArkmeSidebar.js'
export { ArkmeProductNavigation } from './ArkmeProductNavigation.js'
export { ArkmeCallSurface } from './ArkmeCallSurface.js'
export { ArkmeCallsRow, ArkmeDirectoryRow, ArkmeNavigation, ArkmeNotificationsRow, ArkmeRecordingsRow, renderArkmeDirectoryRow } from './ArkmeVirtualWorkspace.js'
export { ArkmeLayoutController } from './redesign/layout-controller.js'
export type { ArkmeDirectoryEntryOwnerProps, ArkmeDirectoryRowProps, ArkmeSendToSelfEntryOwnerProps, ArkmeTopicActionsOwnerProps } from './slots-contract.js'
export { outgoingCallUi } from './outgoing-call-ui-controller.js'
export { ArkmeAppUpdateStore, arkmeAppUpdateStore } from './app-update-store.js'
export {
  isOfficialConversationTarget, isOfficialNewSessionTarget,
  watchOfficialConversationSelection, watchOfficialNewSession,
} from './new-session-activation.js'

export { ArkmeTopicRenameDialog, ArkmeTopicDissolveDialog } from './ArkmeTopicManagementDialog.js'
