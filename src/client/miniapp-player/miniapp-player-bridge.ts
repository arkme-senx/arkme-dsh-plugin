import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from '../composer-draft-store.js'
import { mapConversationLocateErrorCode } from '../conversation-miniapp-locate.js'
import type { LocationDateFilter } from '../day-location-cache.js'
import { tr } from '../locale.js'
import { openBrowseWindow } from '../long-article-window.js'
import {
  publishLoginDeviceSurfaceRefresh,
  subscribeLoginDeviceChanges,
} from '../login-device-events.js'
import { miniAppNotifications } from '../miniapp-notification-store.js'
import { triggerSafeMiniAppSaveImage } from '../miniapp-save-image.js'
import {
  publishMiniAppHostEvent,
  subscribeMiniAppHostEvents,
  type MiniAppWindowCommand,
} from '../miniapp-window.js'
import type { MiniAppPlayerShellGeometry, MiniAppPlayerSizeMode } from '../miniapp-player-layout.js'
import { arkmeUi } from '../ui-controller.js'
import {
  sanitizeLiveDomAuditSnapshot,
  sanitizeUntrustedAuditText,
  type LiveDomAuditSnapshot,
} from '../../miniapps/audit-probe.js'
import type {
  DesktopMiniAppBridgeCallResult,
  DesktopMiniAppSessionSummary,
} from '../../miniapps/desktop-runtime.js'
import type { ArkmeSourceItem } from '../../types.js'
import {
  SUPPORTED_MAIL_HOST_ACTIONS,
  isSupportedMailHostAction,
  isVerifiedMailSystemSession,
} from './mail-system-host-actions.js'
import {
  COLLECTION_WAIT_TIMEOUT_MS,
  PUBLISHED_MINIAPP_ID_RE,
  TRUSTED_TASK_FORM_URL_RE,
  buildInitialSelectedGrants,
  shouldPreferMiniAppInHostTaskForm,
  type EvidenceDrawerState,
  type MiniAppDiagEntry,
  type PendingAskArkoState,
  type PendingConfirmState,
  type PlayerRuntimeAuditEvent,
  type SelectedGrantEntry,
} from './miniapp-player-helpers.js'

export interface UseMiniAppBridgeAndInputOptions {
  activeSession: DesktopMiniAppSessionSummary
  activeSessionRef: MutableRefObject<DesktopMiniAppSessionSummary>
  activeSessionIdRef: MutableRefObject<string>
  activeVisitIdRef: MutableRefObject<string>
  bridgeGenRef: MutableRefObject<number>
  bridgeAbortRef: MutableRefObject<AbortController | null>
  iframeRef: MutableRefObject<HTMLIFrameElement | null>
  iframeReadyRef: MutableRefObject<boolean>
  iframeReadyState: boolean
  setIframeReadyState: Dispatch<SetStateAction<boolean>>
  reloadSeq?: number
  setActiveSession: Dispatch<SetStateAction<DesktopMiniAppSessionSummary>>
  setSelectedGrants: Dispatch<SetStateAction<Record<string, SelectedGrantEntry>>>
  setTitle: Dispatch<SetStateAction<string>>
  setCompanionStateSnapshot: Dispatch<SetStateAction<Record<string, string>>>
  clearCompanionSessionState?: () => void
  applyCompanionDeclarativeState?: (params: unknown) => void
  clearCompanionDeclarativeState?: () => void
  recordCompanionActivitySignal?: (input: {
    method: 'mp.activity.begin' | 'mp.activity.emit' | 'mp.activity.end'
    params: Record<string, unknown>
    responseData?: Record<string, unknown>
  }) => void
  handleCompanionProbeResult?: (data: Record<string, unknown>) => void
  setRuntimeOrientation: Dispatch<SetStateAction<'portrait' | 'landscape' | 'auto' | undefined>>
  setPullRefreshing: Dispatch<SetStateAction<boolean>>
  backVisibleRef: MutableRefObject<boolean>
  setBackVisible: Dispatch<SetStateAction<boolean>>
  nativeModalBusy: boolean
  nativeModalBusyRef: MutableRefObject<boolean>
  setNativeModalBusy: Dispatch<SetStateAction<boolean>>
  devPreviewOpen: boolean
  devPreviewOpenRef: MutableRefObject<boolean>
  setDevPreviewOpen: Dispatch<SetStateAction<boolean>>
  settingsOpen: boolean
  setSettingsOpen: Dispatch<SetStateAction<boolean>>
  diagOpen: boolean
  setDiagOpen: Dispatch<SetStateAction<boolean>>
  setDrawerTab: Dispatch<SetStateAction<'audit' | 'diag'>>
  windowMenuOpen: boolean
  setWindowMenuOpen: Dispatch<SetStateAction<boolean>>
  pendingConfirm: PendingConfirmState | undefined
  pendingConfirmRef: MutableRefObject<PendingConfirmState | undefined>
  setPendingConfirm: Dispatch<SetStateAction<PendingConfirmState | undefined>>
  confirmBusy: boolean
  setConfirmBusy: Dispatch<SetStateAction<boolean>>
  pendingAskArko: PendingAskArkoState | undefined
  setPendingAskArko: Dispatch<SetStateAction<PendingAskArkoState | undefined>>
  evidenceDrawer: EvidenceDrawerState | undefined
  setEvidenceDrawer: Dispatch<SetStateAction<EvidenceDrawerState | undefined>>
  evidenceLocationDate: LocationDateFilter | undefined
  setEvidenceLocationDate: Dispatch<SetStateAction<LocationDateFilter | undefined>>
  evidenceReqSeqRef: MutableRefObject<number>
  evidenceAbortRef: MutableRefObject<AbortController | null>
  pendingTaskMountReplyRef: MutableRefObject<Map<number, { reply: Record<string, unknown>; envelopeId: string; method: string; callSessionId: string; startedAt: number }>>
  floatingArkoEligibleRef: MutableRefObject<boolean>
  taskMountNonceRef: MutableRefObject<number>
  setPendingTaskMount: Dispatch<SetStateAction<{ shareCode: string; nonce: number; fallbackUrl?: string } | undefined>>
  pendingLaunchParamsRef: MutableRefObject<{ seq: number; launchParams: Record<string, string> } | null>
  lastKnownCollectionSeqRef: MutableRefObject<number>
  observedCollectionSessionIdRef: MutableRefObject<string>
  pendingCollectionNoticeRef: MutableRefObject<{
    collections: Set<string>
    latestSeq: number
    fullResyncRequired: boolean
  } | null>
  layoutGenRef: MutableRefObject<number>
  layoutInstanceRef: MutableRefObject<string>
  measuredViewportRef: MutableRefObject<{ width: number; height: number } | undefined>
  setMeasuredViewport: Dispatch<SetStateAction<{ width: number; height: number } | undefined>>
  hostSizeModeRef: MutableRefObject<'compact' | 'wide' | 'maximized'>
  auditReqSeqRef: MutableRefObject<number>
  auditTimerRef: MutableRefObject<number | undefined>
  whiteScreenTimerRef: MutableRefObject<number | undefined>
  whiteScreenPendingRef: MutableRefObject<boolean>
  whiteScreenDeadlineRef: MutableRefObject<number>
  auditEventSeqRef: MutableRefObject<number>
  setLiveAuditSnapshot: Dispatch<SetStateAction<LiveDomAuditSnapshot | undefined>>
  setWhiteScreenConfirmed: Dispatch<SetStateAction<boolean>>
  setRuntimeAuditEvents: Dispatch<SetStateAction<PlayerRuntimeAuditEvent[]>>
  toastTimerRef: MutableRefObject<number | undefined>
  copiedTimerRef: MutableRefObject<number | undefined>
  lastWindowCmdRef: MutableRefObject<{ source: 'keydown' | 'command'; command: MiniAppWindowCommand; at: number } | null>
  conversationReadingDate: string | undefined
  conversationReadingDateRef: MutableRefObject<string | undefined>
  lastPushedReadingDateRef: MutableRefObject<string | undefined>
  onLocateConversationMessageRef: MutableRefObject<((
    sessionId: string,
    payload: Record<string, unknown>,
    dismiss: boolean,
    signal?: AbortSignal,
  ) => Promise<{ status: string }>) | undefined>
  onMailHostActionRef?: MutableRefObject<((
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>) | undefined>
  accountKey: string | undefined
  resolvedAccountKey: string
  shareUrl: string | undefined
  isWindow: boolean
  isSidebar: boolean
  geometry: MiniAppPlayerShellGeometry
  pushDiag: (entry: Omit<MiniAppDiagEntry, 'id' | 'at'>) => void
  postReplyToIframe: (reply: Record<string, unknown>, targetSessionId?: string) => void
  showToast: (message: string) => void
  resetWhiteScreenConfirmation: () => void
  triggerLiveAudit: (opts?: { themeMode?: 'light' | 'dark'; highlight?: boolean; backVisible?: boolean }) => void
  scheduleLiveAudit: (delayMs: number, opts?: { themeMode?: 'light' | 'dark'; highlight?: boolean; backVisible?: boolean }) => void
  applySizeMode: (nextMode: MiniAppPlayerSizeMode, persist?: boolean) => void
  handleReloadMiniApp: () => void
  closeEvidenceDrawer: () => void
  openEvidenceRecordDetail: (
    recordUid: string,
    opts?: { source?: 'bridge_event' | 'ui_open'; checkDelegatedScope?: boolean },
  ) => void
  onOpenConversationSource?: ((source: ArkmeSourceItem, dismiss: boolean) => void) | undefined
  onPrefillArko?: ((prompt: string) => Promise<boolean> | boolean) | undefined
  onClose: () => void
}

export function useMiniAppBridgeAndInput(opts: UseMiniAppBridgeAndInputOptions) {
  const {
    activeSession,
    activeSessionRef,
    activeSessionIdRef,
    activeVisitIdRef,
    bridgeGenRef,
    bridgeAbortRef,
    iframeRef,
    iframeReadyRef,
    iframeReadyState,
    setIframeReadyState,
    reloadSeq = 0,
    setActiveSession,
    setSelectedGrants,
    setTitle,
    setCompanionStateSnapshot,
    clearCompanionSessionState,
    applyCompanionDeclarativeState,
    clearCompanionDeclarativeState,
    recordCompanionActivitySignal,
    handleCompanionProbeResult,
    setRuntimeOrientation,
    setPullRefreshing,
    backVisibleRef,
    setBackVisible,
    nativeModalBusy,
    nativeModalBusyRef,
    setNativeModalBusy,
    devPreviewOpen,
    devPreviewOpenRef,
    setDevPreviewOpen,
    settingsOpen,
    setSettingsOpen,
    diagOpen,
    setDiagOpen,
    setDrawerTab,
    windowMenuOpen,
    setWindowMenuOpen,
    pendingConfirm,
    pendingConfirmRef,
    setPendingConfirm,
    confirmBusy,
    setConfirmBusy,
    pendingAskArko,
    setPendingAskArko,
    evidenceDrawer,
    setEvidenceDrawer,
    evidenceLocationDate,
    setEvidenceLocationDate,
    evidenceReqSeqRef,
    evidenceAbortRef,
    pendingTaskMountReplyRef,
    floatingArkoEligibleRef,
    taskMountNonceRef,
    setPendingTaskMount,
    pendingLaunchParamsRef,
    lastKnownCollectionSeqRef,
    observedCollectionSessionIdRef,
    pendingCollectionNoticeRef,
    layoutGenRef,
    layoutInstanceRef,
    measuredViewportRef,
    setMeasuredViewport,
    hostSizeModeRef,
    auditReqSeqRef,
    auditTimerRef,
    whiteScreenTimerRef,
    whiteScreenPendingRef,
    whiteScreenDeadlineRef,
    auditEventSeqRef,
    setLiveAuditSnapshot,
    setWhiteScreenConfirmed,
    setRuntimeAuditEvents,
    toastTimerRef,
    copiedTimerRef,
    lastWindowCmdRef,
    conversationReadingDate,
    conversationReadingDateRef,
    lastPushedReadingDateRef,
    onLocateConversationMessageRef,
    onMailHostActionRef,
    accountKey,
    resolvedAccountKey,
    shareUrl,
    isWindow,
    isSidebar,
    geometry,
    pushDiag,
    postReplyToIframe,
    showToast,
    resetWhiteScreenConfirmation,
    triggerLiveAudit,
    scheduleLiveAudit,
    applySizeMode,
    handleReloadMiniApp,
    closeEvidenceDrawer,
    openEvidenceRecordDetail,
    onOpenConversationSource,
    onPrefillArko,
    onClose,
  } = opts

  const deliverCollectionChanged = (
    targetSessionId: string,
    collections: string[],
    latestSeq: number,
    fullResyncRequired: boolean,
  ) => {
    if (targetSessionId !== activeSessionIdRef.current) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        __arkme_miniapp_bridge_res__: true,
        sessionId: targetSessionId,
        reply: {
          v: 1, type: 'event', source: 'host', target: 'web',
          event: 'data.changed',
          payload: {
            category: 'collection',
            entity_uids: collections,
            collections,
            latest_seq: latestSeq,
            ...(fullResyncRequired ? { full_resync_required: true } : {}),
          },
        },
      },
      '*',
    )
  }

  const flushPendingCollectionNotice = (targetSessionId: string) => {
    if (activeSessionIdRef.current !== targetSessionId || !iframeReadyRef.current || !iframeRef.current?.contentWindow) return
    const pending = pendingCollectionNoticeRef.current
    if (!pending) return
    pendingCollectionNoticeRef.current = null
    deliverCollectionChanged(targetSessionId, [...pending.collections], pending.latestSeq, pending.fullResyncRequired)
  }

  const executeHostBridge = async (
    envelope: Record<string, unknown>,
    method: string,
    startedAt: number,
    confirmationToken?: string,
  ) => {
    const callSessionId = activeSessionIdRef.current
    const callVisitId = activeVisitIdRef.current
    const callGen = bridgeGenRef.current
    const signal = bridgeAbortRef.current?.signal
    try {
      const res = await callArkme<DesktopMiniAppBridgeCallResult>(
        'miniapps.desktop.bridge',
        {
          sessionId: callSessionId,
          ...(callVisitId ? { visitId: callVisitId } : {}),
          envelope,
          ...(confirmationToken ? { confirmationToken } : {}),
          ...(shouldPreferMiniAppInHostTaskForm({
            session: activeSessionRef.current,
            floatingArkoEligible: floatingArkoEligibleRef.current,
            hasPendingConfirm: pendingConfirmRef.current !== undefined,
          })
            ? { preferInHostTaskForm: true }
            : {}),
        },
        signal,
      )
      if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
      if (res.requiresConfirmation && res.confirmation) {
        if (pendingConfirmRef.current !== undefined || nativeModalBusyRef.current) {
          pushDiag({ method, ok: false, code: 'confirmation_rejected', message: '已有待确认的高危操作', durationMs: Math.max(0, Date.now() - startedAt) })
          if (typeof envelope.id === 'string') {
            postReplyToIframe({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method,
              result: { ok: false, data: null, error: { code: 'confirmation_rejected', message: '已有待确认的高危操作' }, meta: {} },
            }, callSessionId)
          }
          return
        }
        const nextConfirm: PendingConfirmState = { prompt: res.confirmation, envelope, method, startedAt, callSessionId }
        pendingConfirmRef.current = nextConfirm
        setPendingConfirm(nextConfirm)
        return
      }
      if (res.session) {
        setActiveSession(res.session)
        setSelectedGrants(buildInitialSelectedGrants(res.session))
      } else if (
        typeof res.conversationChatReadAuthorized === 'boolean' &&
        activeSessionRef.current.conversationChatReadAuthorized !== res.conversationChatReadAuthorized
      ) {
        const synced = { ...activeSessionRef.current, conversationChatReadAuthorized: res.conversationChatReadAuthorized }
        activeSessionRef.current = synced
        setActiveSession(synced)
      }
      if (res.reply) {
        const result = res.reply.result && typeof res.reply.result === 'object' ? res.reply.result as Record<string, unknown> : undefined
        const ok = result?.ok !== false
        const err = result?.error && typeof result.error === 'object' ? result.error as Record<string, unknown> : undefined
        const replyErr = (code: string, message: string, meta: Record<string, unknown> = {}) => {
          pushDiag({ method, ok: false, code, message, durationMs: Math.max(0, Date.now() - startedAt) })
          postReplyToIframe({
            v: 1, type: 'response', id: typeof envelope.id === 'string' ? envelope.id : '',
            source: 'host', target: 'web', method,
            result: { ok: false, data: null, error: { code, message }, meta },
          }, callSessionId)
        }
        if (
          ok &&
          typeof res.mountTaskFormCode === 'string' &&
          /^[A-Za-z0-9_-]{6,32}$/.test(res.mountTaskFormCode.trim()) &&
          shouldPreferMiniAppInHostTaskForm({
            session: activeSessionRef.current,
            floatingArkoEligible: floatingArkoEligibleRef.current,
            hasPendingConfirm: pendingConfirmRef.current !== undefined,
          })
        ) {
          taskMountNonceRef.current += 1
          const nonce = taskMountNonceRef.current
          pendingTaskMountReplyRef.current.set(nonce, {
            reply: res.reply as unknown as Record<string, unknown>,
            envelopeId: typeof envelope.id === 'string' ? envelope.id : '',
            method,
            callSessionId,
            startedAt,
          })
          setPendingTaskMount({
            shareCode: res.mountTaskFormCode.trim(),
            nonce,
            ...(typeof res.openUrl === 'string' ? { fallbackUrl: res.openUrl } : {}),
          })
          return
        }
        if (ok && res.openConversationSource && typeof res.openConversationSource === 'object') {
          if (!onOpenConversationSource) {
            replyErr('bridge_unsupported', '当前容器未注册共同群聊导航处理器')
            return
          }
          pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
          postReplyToIframe(res.reply, callSessionId)
          onOpenConversationSource(res.openConversationSource as ArkmeSourceItem, res.dismissAfterAction !== false)
          return
        }
        if (ok && typeof res.openEvidenceRecordUid === 'string' && res.openEvidenceRecordUid.trim() !== '') {
          openEvidenceRecordDetail(res.openEvidenceRecordUid.trim(), { source: 'bridge_event' })
        } else if (ok && typeof res.openUrl === 'string') {
          if (!TRUSTED_TASK_FORM_URL_RE.test(res.openUrl)) {
            replyErr('invalid_request', '拒绝打开非受信任的收集表单链接')
            return
          }
          const openedWin = typeof window !== 'undefined' && typeof window.open === 'function'
            ? window.open(res.openUrl, '_blank', 'noopener,noreferrer')
            : null
          if (!openedWin) {
            replyErr('popup_blocked', '浏览器拦截了弹窗，请允许弹窗或复制链接打开', { url: res.openUrl })
            return
          }
        }
        if (ok && res.openFileTransfer === true) {
          if (isWindow) {
            replyErr('not_supported', '请在主窗口「发给自己」对话中发送文件')
            return
          }
          try {
            const target = await callArkme<ArkmeSourceItem>('sources.self-target', {}, signal)
            if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
            if (target?.kind === 'send_to_self' && target.sourceRef) {
              arkmeUi.selectSource(target, true)
              pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
              postReplyToIframe(res.reply, callSessionId)
              onClose()
              return
            }
            replyErr('handler_error', '暂时无法打开「发给自己」对话，请重试')
            return
          } catch (openErr) {
            replyErr('handler_error', openErr instanceof Error ? openErr.message : '暂时无法打开「发给自己」对话')
            return
          }
        }
        pushDiag({
          method,
          ok,
          ...(typeof err?.code === 'string' ? { code: err.code } : {}),
          ...(typeof err?.message === 'string' ? { message: err.message } : {}),
          durationMs: Math.max(0, Date.now() - startedAt),
        })
        let outboundReply: Record<string, unknown> = res.reply
        const liveChatReadAuthorized = ok && res.conversationChatReadAuthorized === true
        if (!ok && err?.code === 'upstream_unavailable' && activeSessionRef.current.conversationChatReadAuthorized === true) {
          const revoked = { ...activeSessionRef.current, conversationChatReadAuthorized: false }
          activeSessionRef.current = revoked
          setActiveSession(revoked)
        }
        if (
          ok &&
          method === 'mp.host.getSupportedActions' &&
          onLocateConversationMessageRef.current &&
          liveChatReadAuthorized &&
          (activeSessionRef.current.conversationKind === 'direct' ||
            activeSessionRef.current.conversationKind === 'group' ||
            activeSessionRef.current.conversationKind === 'quick_note')
        ) {
          const rawData = result?.data && typeof result.data === 'object' ? (result.data as Record<string, unknown>) : {}
          const existingActions = Array.isArray(rawData.actions) ? rawData.actions.filter((a): a is string => typeof a === 'string') : []
          if (!existingActions.includes('locate_message')) {
            outboundReply = {
              ...res.reply,
              result: { ...result, data: { ...rawData, actions: [...existingActions, 'locate_message'] } },
            }
          }
        }
        if (
          ok &&
          method === 'mp.host.getSupportedActions' &&
          onMailHostActionRef?.current &&
          isVerifiedMailSystemSession(activeSessionRef.current)
        ) {
          const currentResult = (outboundReply.result && typeof outboundReply.result === 'object'
            ? outboundReply.result
            : result) as Record<string, unknown> | undefined
          const rawData = currentResult?.data && typeof currentResult.data === 'object'
            ? (currentResult.data as Record<string, unknown>)
            : {}
          const existingActions = Array.isArray(rawData.actions)
            ? rawData.actions.filter((a): a is string => typeof a === 'string')
            : []
          const mergedActions = Array.from(new Set([...existingActions, ...SUPPORTED_MAIL_HOST_ACTIONS]))
          outboundReply = {
            ...outboundReply,
            result: { ...currentResult, data: { ...rawData, actions: mergedActions } },
          }
        }
        postReplyToIframe(outboundReply, callSessionId)
        if (activeSessionRef.current.privacyTier === 'strict_isolated') {
          clearCompanionSessionState?.()
        } else if (ok && (method === 'mp.activity.begin' || method === 'mp.activity.emit' || method === 'mp.activity.end')) {
          const dataObj = result?.data && typeof result.data === 'object' && !Array.isArray(result.data)
            ? result.data as Record<string, unknown>
            : undefined
          const reqParams = envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params)
            ? envelope.params as Record<string, unknown>
            : {}
          if (dataObj?.ok === true && dataObj?.queued === true && dataObj?.granted === true) {
            recordCompanionActivitySignal?.({ method, params: reqParams, responseData: dataObj })
          }
        }
        if (ok && res.refreshSurfaces === true) {
          const auth = arkmeAuthStore.getSnapshot().auth
          const scope = accountKey?.trim() || (auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : '')
          if (scope) publishLoginDeviceSurfaceRefresh(scope)
        }
        const replyData = (res.reply?.result as { data?: Record<string, unknown> } | undefined)?.data
        if (ok && (method === 'mp.systemAccount.logoutDevice' || method === 'mp.systemAccount.controlDesktop') && replyData?.is_current === true) {
          void arkmeAuthStore.refresh().catch(() => undefined)
          const isSelfLogout = method === 'mp.systemAccount.logoutDevice' || (method === 'mp.systemAccount.controlDesktop' && (envelope.params as Record<string, unknown> | undefined)?.kind === 'logout')
          if (isSelfLogout) onClose()
        }
        if (ok && method === 'mp.ui.openEvidence') {
          const dataObj = result?.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined
          const targetUid = typeof dataObj?.uid === 'string' ? dataObj.uid.trim() : ''
          if (targetUid) {
            openEvidenceRecordDetail(targetUid, { source: 'bridge_event' })
            if (resolvedAccountKey) {
              publishMiniAppHostEvent({ type: 'open-record-evidence', accountKey: resolvedAccountKey, recordUid: targetUid })
            }
          }
        } else if (ok && method === 'mp.ui.openMiniApp') {
          const dataObj = result?.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined
          const targetExtId = typeof dataObj?.extension_id === 'string' ? dataObj.extension_id.trim() : ''
          const targetVer = typeof dataObj?.version === 'string' && dataObj.version.trim() !== '' ? dataObj.version.trim() : undefined
          const targetLp = dataObj?.launch_params && typeof dataObj.launch_params === 'object' && !Array.isArray(dataObj.launch_params)
            ? dataObj.launch_params as Record<string, string>
            : undefined
          if (targetExtId) {
            if (isWindow && resolvedAccountKey) {
              publishMiniAppHostEvent({
                type: 'open-miniapp',
                accountKey: resolvedAccountKey,
                extensionId: targetExtId,
                ...(targetVer ? { version: targetVer } : {}),
                ...(targetLp ? { launchParams: targetLp } : {}),
              })
            } else {
              arkmeUi.openMiniApp({
                extensionId: targetExtId,
                ...(targetVer ? { version: targetVer } : {}),
                launchSource: 'miniapp',
                ...(targetLp ? { launchParams: targetLp } : {}),
              })
            }
          }
        }
        if (ok && method === 'mp.notification.send' && PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)) {
          const auth = arkmeAuthStore.getSnapshot().auth
          if (auth?.status === 'authenticated') miniAppNotifications.invalidate(`${auth.environment}:${auth.userId}`, 'foreground')
        }
        if (ok && envelope.type === 'ready' && bridgeGenRef.current === callGen && activeSessionIdRef.current === callSessionId) {
          iframeReadyRef.current = true
          setIframeReadyState(true)
          flushPendingCollectionNotice(callSessionId)
          const initialReadingDate = conversationReadingDateRef.current
          if (initialReadingDate && liveChatReadAuthorized) {
            lastPushedReadingDateRef.current = initialReadingDate
            postReplyToIframe({
              v: 1, type: 'event', source: 'host', target: 'web',
              event: 'context.reading_date',
              payload: { reading_date: initialReadingDate },
            }, callSessionId)
          }
          if (pendingLaunchParamsRef.current && iframeRef.current?.contentWindow) {
            const pending = pendingLaunchParamsRef.current
            pendingLaunchParamsRef.current = null
            iframeRef.current.contentWindow.postMessage(
              { __arkme_miniapp_launch_params__: true, sessionId: callSessionId, launchParams: pending.launchParams },
              '*',
            )
          }
        }
      }
    } catch (err) {
      if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId || signal?.aborted) return
      const message = err instanceof Error ? err.message : 'Desktop preview bridge request failed'
      pushDiag({ method, ok: false, code: 'upstream_unavailable', message, durationMs: Math.max(0, Date.now() - startedAt) })
      if (typeof envelope.id === 'string') {
        postReplyToIframe({
          v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method,
          result: { ok: false, data: null, error: { code: 'upstream_unavailable', message }, meta: {} },
        }, callSessionId)
      }
    }
  }

  const cancelPendingAskArko = () => {
    if (!pendingAskArko) return
    const req = pendingAskArko
    setPendingAskArko(undefined)
    pushDiag({ method: req.method, ok: false, code: 'user_cancelled', message: '用户取消预填', durationMs: Math.max(0, Date.now() - req.startedAt) })
    postReplyToIframe({
      v: 1, type: 'response', id: req.reqId, source: 'host', target: 'web', method: req.method,
      result: { ok: false, data: null, error: { code: 'user_cancelled', message: '用户取消预填' }, meta: {} },
    }, req.callSessionId)
  }

  const handleRejectConfirmation = () => {
    if (!pendingConfirm) return
    const { prompt, envelope, method, startedAt, callSessionId } = pendingConfirm
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    if (prompt.kind === 'notification_permission') {
      void callArkme('miniapps.desktop.notification-decline', {
        sessionId: callSessionId,
        confirmationToken: prompt.token,
      }).catch(() => undefined).finally(() => {
        if (activeSessionIdRef.current !== callSessionId) return
        pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
        if (typeof envelope.id === 'string') {
          postReplyToIframe({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method,
            result: { ok: true, data: { granted: false, status: 'denied', system_push_enabled: true }, error: null, meta: {} },
          }, callSessionId)
        }
      })
      return
    }
    pushDiag({ method, ok: false, code: 'confirmation_rejected', message: '用户已取消高危操作', durationMs: Math.max(0, Date.now() - startedAt) })
    if (typeof envelope.id === 'string') {
      postReplyToIframe({
        v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method,
        result: { ok: false, data: null, error: { code: 'confirmation_rejected', message: '用户已取消该操作' }, meta: {} },
      }, callSessionId)
    }
  }

  const handleApproveConfirmation = async () => {
    if (!pendingConfirm) return
    const current = pendingConfirm
    const callSessionId = current.callSessionId
    const callGen = bridgeGenRef.current
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    if (activeSessionIdRef.current !== callSessionId) return
    setConfirmBusy(true)
    try {
      await executeHostBridge(current.envelope, current.method, current.startedAt, current.prompt.token)
    } finally {
      if (activeSessionIdRef.current === callSessionId && bridgeGenRef.current === callGen) {
        setConfirmBusy(false)
      }
    }
  }

  const handleWindowMessage = (event: MessageEvent) => {
    if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) return
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== 'object' || data.sessionId !== activeSession.sessionId) return

    if (data.__arkme_miniapp_bridge_req__ === true) {
      if (!teamEventChannelReadyRef.current) {
        teamEventChannelReadyRef.current = true
        teamEventReadyCallbackRef.current?.()
      }
      const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
      const method = typeof envelope.method === 'string' ? envelope.method : (typeof envelope.type === 'string' ? envelope.type : 'unknown')
      const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now()
      if (method === 'mp.host.dispatchAction') {
        const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params) ? envelope.params : {}) as Record<string, unknown>
        const action = typeof params.action === 'string' ? params.action.trim() : ''
        if (action === 'locate_message') {
          const reqId = typeof envelope.id === 'string' ? envelope.id : ''
          const callSessionId = activeSessionIdRef.current
          const callGen = bridgeGenRef.current
          const locateHandler = onLocateConversationMessageRef.current
          if (!locateHandler) {
            pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
            postReplyToIframe({
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: { status: 'unsupported' }, error: null, meta: {} },
            }, callSessionId)
            return
          }
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload) ? params.payload : {}) as Record<string, unknown>
          void locateHandler(callSessionId, actionPayload, params.dismiss === true, bridgeAbortRef.current?.signal)
            .then((locateRes) => {
              if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
              pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
              postReplyToIframe({
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: { ok: true, data: locateRes, error: null, meta: {} },
              }, callSessionId)
            })
            .catch((err) => {
              if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
              const errorCode = mapConversationLocateErrorCode(err)
              const message = err instanceof Error ? err.message : tr('消息定位失败')
              pushDiag({ method, ok: false, code: errorCode, message, durationMs: Math.max(0, Date.now() - startedAt) })
              postReplyToIframe({
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: { ok: false, data: null, error: { code: errorCode, message }, meta: {} },
              }, callSessionId)
            })
          return
        }
        if (
          isVerifiedMailSystemSession(activeSessionRef.current) &&
          isSupportedMailHostAction(action)
        ) {
          const reqId = typeof envelope.id === 'string' ? envelope.id : ''
          const callSessionId = activeSessionIdRef.current
          const callGen = bridgeGenRef.current
          const mailHandler = onMailHostActionRef?.current
          if (!mailHandler) {
            pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
            postReplyToIframe({
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: { status: 'unsupported' }, error: null, meta: {} },
            }, callSessionId)
            return
          }
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload) ? params.payload : {}) as Record<string, unknown>
          void mailHandler(callSessionId, action, actionPayload, bridgeAbortRef.current?.signal)
            .then((actionRes) => {
              if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
              pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
              postReplyToIframe({
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: { ok: true, data: actionRes, error: null, meta: {} },
              }, callSessionId)
            })
            .catch((err) => {
              if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) return
              const message = err instanceof Error ? err.message : tr('宿主动作执行失败')
              pushDiag({ method, ok: false, code: 'host_action_failed', message, durationMs: Math.max(0, Date.now() - startedAt) })
              postReplyToIframe({
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: { ok: false, data: null, error: { code: 'host_action_failed', message }, meta: {} },
              }, callSessionId)
            })
          return
        }
      }
      void executeHostBridge(envelope, method, startedAt)
      return
    }

    if (data.__arkme_miniapp_ui_req__ === true) {
      const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
      const reqId = typeof envelope.id === 'string' ? envelope.id : ''
      const method = typeof envelope.method === 'string' ? envelope.method : ''
      const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params) ? envelope.params : {}) as Record<string, unknown>
      const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now()
      const callSessionId = activeSessionIdRef.current
      const replyOk = (payload: Record<string, unknown>) => {
        if (activeSessionIdRef.current !== callSessionId) return
        pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
        postReplyToIframe({
          v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
          result: { ok: true, data: payload, error: null, meta: {} },
        }, callSessionId)
      }
      const replyErr = (code: string, message: string) => {
        if (activeSessionIdRef.current !== callSessionId) return
        pushDiag({ method, ok: false, code, message, durationMs: Math.max(0, Date.now() - startedAt) })
        postReplyToIframe({
          v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
          result: { ok: false, data: null, error: { code, message }, meta: {} },
        }, callSessionId)
      }
      if (method === 'mp.ui.askArko') {
        if (activeSessionRef.current.privacyTier === 'strict_isolated') {
          replyErr('permission_denied', 'privacy_tier="strict_isolated" 小程序禁止呼出 Arko 对话')
          return
        }
        const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
        if (!prompt) { replyErr('invalid_request', 'prompt 不能为空'); return }
        const copyFallback = async () => {
          let copied = false
          try {
            if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
              await navigator.clipboard.writeText(prompt)
              copied = true
            }
          } catch { copied = false }
          showToast(copied ? tr('已复制提问内容，请粘贴发给 Arko') : tr('无法自动复制，请手动向 Arko 提问'))
          replyOk(copied ? { opened: false, copied: true } : { opened: false, copied: false, prompt })
        }
        if (onPrefillArko) {
          void Promise.resolve(onPrefillArko(prompt)).then((handled) => {
            if (handled) replyOk({ opened: true, mode: 'window_prefill' })
            else void copyFallback()
          }).catch(() => { void copyFallback() })
        } else {
          const auth = arkmeAuthStore.getSnapshot().auth
          const draftKey = arkmeArkoComposerDraftKey(auth?.status === 'authenticated' ? auth.userId : undefined)
          const existingDraft = draftKey !== undefined ? arkmeComposerDraftStore.get(draftKey) : undefined
          const hasExistingDraft = Boolean(existingDraft && (existingDraft.text.trim() !== '' || existingDraft.attachments.length > 0))
          setPendingAskArko({ prompt, hasExistingDraft, reqId, method, startedAt, callSessionId })
        }
        return
      }
      if (method === 'mp.ui.openEvidence') {
        if (!activeSessionRef.current.grantsConfirmed && activeSessionRef.current.permissions.length > 0) {
          replyErr('permission_denied', '请先完成小程序权限确认后再打开原文证据')
          return
        }
        const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
        const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
        const subAnchor = (params.sub_anchor && typeof params.sub_anchor === 'object' && !Array.isArray(params.sub_anchor) ? params.sub_anchor : {}) as Record<string, unknown>
        if (!kind || !uid) { replyErr('invalid_request', 'mp.ui.openEvidence 需要非空 kind 与 uid'); return }
        const currentGrants = activeSessionRef.current.grantedPermissions
        const hasRecordAll = currentGrants.some((g) => g.scope === 'record:read' && g.range === 'all')
        const hasDayReviewRead = currentGrants.some((g) => g.scope === 'day_review:read' && g.range === 'all')
        if (kind === 'location_day') {
          if (!hasRecordAll) { replyErr('permission_denied', '当前小程序未获授权查看全部位置足迹（record:read all）'); return }
          const tz = typeof subAnchor.timezone === 'string' && subAnchor.timezone.trim() !== ''
            ? subAnchor.timezone.trim()
            : (Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai')
          const filter: LocationDateFilter = { bucketDate: uid, timezone: tz }
          void openBrowseWindow('location', { initialDate: filter }).then((opened) => {
            if (activeSessionIdRef.current !== callSessionId) return
            if (!opened) setEvidenceLocationDate(filter)
            replyOk({ opened: true, kind, uid, mode: opened ? 'browse_window' : 'inline_dialog' })
          }).catch(() => {
            if (activeSessionIdRef.current !== callSessionId) return
            setEvidenceLocationDate(filter)
            replyOk({ opened: true, kind, uid, mode: 'inline_dialog' })
          })
          return
        }
        if (kind === 'record') {
          const recordGrant = currentGrants.find((g) => g.scope === 'record:read')
          const hasEventOrEntityAll = currentGrants.some((g) => (g.scope === 'event:read' || g.scope === 'entity:read') && g.range === 'all')
          if (!recordGrant && !hasDayReviewRead && !hasEventOrEntityAll) {
            replyErr('permission_denied', '当前小程序未获授权查看记录详情')
            return
          }
          // Acknowledge host navigation immediately after authorization check to avoid an existence oracle.
          replyOk({ opened: true, kind, uid })
          const needsDelegatedScopeCheck = !hasDayReviewRead && !hasEventOrEntityAll && recordGrant?.range !== 'all'
          openEvidenceRecordDetail(uid, { source: 'ui_open', checkDelegatedScope: needsDelegatedScopeCheck })
          return
        }
        if (kind === 'call') {
          const hasCallGrant = currentGrants.some((g) => g.scope === 'call:read') || hasDayReviewRead
          if (!hasCallGrant) { replyErr('permission_denied', '当前小程序未获授权查看通话详情'); return }
          evidenceReqSeqRef.current += 1
          evidenceAbortRef.current?.abort()
          evidenceAbortRef.current = null
          setEvidenceDrawer({ kind: 'call', callRef: uid })
          replyOk({ opened: true, kind, uid })
          return
        }
        if (kind === 'statistics' && !isWindow) {
          if (!hasRecordAll) { replyErr('permission_denied', '当前小程序未获授权查看统计详情（record:read all）'); return }
          arkmeUi.showStatistics(uid)
          onClose()
          replyOk({ opened: true, kind, uid })
          return
        }
        if (kind === 'recording' && !isWindow) {
          const hasRecordingGrant = currentGrants.some((g) => g.scope === 'recording:read') || hasDayReviewRead
          if (!hasRecordingGrant) { replyErr('permission_denied', '当前小程序未获授权查看录音详情'); return }
          const dateStamp = typeof subAnchor.date_stamp === 'number' && Number.isFinite(subAnchor.date_stamp) ? Math.trunc(subAnchor.date_stamp) : Number(uid.replaceAll('-', ''))
          const startAtMs = typeof subAnchor.start_at_ms === 'number' && Number.isFinite(subAnchor.start_at_ms) ? Math.trunc(subAnchor.start_at_ms) : 0
          if (Number.isFinite(dateStamp) && dateStamp >= 19700101) arkmeUi.showRecordingTarget(dateStamp, startAtMs)
          else arkmeUi.showRecordings()
          onClose()
          replyOk({ opened: true, kind, uid })
          return
        }
        replyErr('bridge_unsupported', `桌面端当前窗口不支持直接跳转 ${kind}，请使用内置原文查看器`)
        return
      }
      replyErr('method_not_found', `Unsupported UI bridge request: ${method}`)
      return
    }

    if (data.__arkme_miniapp_ui__ === true) {
      const method = String(data.method ?? '')
      const params = (data.params && typeof data.params === 'object' ? data.params : {}) as Record<string, unknown>
      if (method === 'mp.ui.modalState' && typeof params.active === 'boolean') {
        nativeModalBusyRef.current = params.active; setNativeModalBusy(params.active)
      } else if (method === 'mp.ui.setBackButton' && typeof params.visible === 'boolean') {
        const prevVisible = backVisibleRef.current
        backVisibleRef.current = params.visible
        setBackVisible(params.visible)
        if (prevVisible !== params.visible && devPreviewOpenRef.current) {
          if (auditTimerRef.current !== undefined) { window.clearTimeout(auditTimerRef.current); auditTimerRef.current = undefined }
          auditReqSeqRef.current += 1
          scheduleLiveAudit(params.visible ? 220 : 120)
        }
      } else if (method === 'mp.ui.stopPullRefresh') {
        setPullRefreshing(false)
      } else if (method === 'mp.ui.setTitle' && typeof params.title === 'string' && params.title.trim() !== '') {
        setTitle(params.title.trim())
      } else if (method === 'mp.companion.setState') {
        if (activeSessionRef.current.privacyTier === 'strict_isolated') {
          clearCompanionSessionState?.()
          return
        }
        if (applyCompanionDeclarativeState) {
          applyCompanionDeclarativeState(params)
        } else if (params.state && typeof params.state === 'object' && !Array.isArray(params.state)) {
          const nextState: Record<string, string> = {}
          let count = 0
          for (const [k, v] of Object.entries(params.state as Record<string, unknown>)) {
            if (count >= 24) break
            const cleanKey = k.trim().slice(0, 64)
            if (!cleanKey || /(password|passwd|token|secret|cookie|authorization|otp|credential)/i.test(cleanKey.toLowerCase())) continue
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
              const cleanVal = String(v).trim().slice(0, 120)
              if (cleanVal) { nextState[cleanKey] = cleanVal; count += 1 }
            }
          }
          setCompanionStateSnapshot(nextState)
        }
      } else if (method === 'mp.companion.clearState') {
        if (clearCompanionDeclarativeState) {
          clearCompanionDeclarativeState()
        } else {
          setCompanionStateSnapshot({})
        }
      } else if (method === 'mp.ui.setOrientation' && (params.orientation === 'portrait' || params.orientation === 'landscape' || params.orientation === 'auto')) {
        setRuntimeOrientation(params.orientation)
      } else if (method === 'mp.ui.toast' && typeof params.message === 'string') {
        showToast(params.message)
      } else if (method === 'mp.ui.close') {
        onClose()
      } else if (method === 'mp.ui.shareMiniApp') {
        if (shareUrl && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(shareUrl).then(() => showToast('已复制小程序分享链接'))
        } else {
          showToast('请在移动端或市集详情页复制分享链接')
        }
      } else if (method === 'mp.ui.saveImage') {
        const result = triggerSafeMiniAppSaveImage(params.data_url, params.filename)
        showToast(result.ok ? '已保存图片到下载目录' : result.error)
      } else if (method === 'mp.ui.saveHostMedia' && typeof params.handle === 'string') {
        const match = /\/_media\/(archive_[a-f0-9]+)$/.exec(params.handle.trim())
        if (match) {
          const previewBase = activeSession.previewUrl.replace(/\/[^/]*$/, '')
          const a = document.createElement('a')
          a.href = `${previewBase}/_media/${match[1]}`
          a.download = typeof params.filename === 'string' && params.filename.trim() !== '' ? params.filename.trim() : 'archive-media.bin'
          a.click()
          showToast('已开始下载受管原件')
        } else {
          showToast('无效的受管媒体句柄')
        }
      } else if (method === 'mp.ui.openPhotoGallery' && Array.isArray(params.items)) {
        const idx = typeof params.initialIndex === 'number' && Number.isFinite(params.initialIndex) ? Math.max(0, Math.trunc(params.initialIndex)) : 0
        const target = params.items[idx] as { url?: unknown; handle?: unknown } | undefined
        const rawRef = typeof target?.url === 'string' ? target.url : typeof target?.handle === 'string' ? target.handle : ''
        const match = /\/_media\/(archive_[a-f0-9]+)$/.exec(rawRef.trim())
        if (match) {
          const previewBase = activeSession.previewUrl.replace(/\/[^/]*$/, '')
          window.open(`${previewBase}/_media/${match[1]}`, '_blank', 'noopener,noreferrer')
        } else {
          showToast('正在使用当前窗口浏览原图')
        }
      }
      return
    }

    if (data.__arkme_miniapp_layout_metrics__ === true) {
      const vw = typeof data.viewportWidth === 'number' && Number.isFinite(data.viewportWidth) ? Math.round(data.viewportWidth) : 0
      const vh = typeof data.viewportHeight === 'number' && Number.isFinite(data.viewportHeight) ? Math.round(data.viewportHeight) : 0
      const instanceId = typeof data.instanceId === 'string' ? data.instanceId : ''
      const nextGen = typeof data.layoutGen === 'number' && Number.isFinite(data.layoutGen) ? Math.trunc(data.layoutGen) : 0
      if (instanceId !== '' && instanceId !== layoutInstanceRef.current) {
        layoutInstanceRef.current = instanceId
        layoutGenRef.current = 0
        if (data.sizeMode !== hostSizeModeRef.current) {
          iframeRef.current?.contentWindow?.postMessage(
            { __arkme_miniapp_host_meta__: true, sessionId: activeSessionIdRef.current, sizeMode: hostSizeModeRef.current },
            '*',
          )
        }
      }
      if (nextGen > 0 && nextGen <= layoutGenRef.current) return
      if (nextGen > layoutGenRef.current) layoutGenRef.current = nextGen
      if (vw > 0 && vh > 0) {
        const prev = measuredViewportRef.current
        if (!prev || prev.width !== vw || prev.height !== vh) {
          const nextViewport = { width: vw, height: vh }
          measuredViewportRef.current = nextViewport
          setMeasuredViewport(nextViewport)
          if (devPreviewOpen) { auditReqSeqRef.current += 1; scheduleLiveAudit(260) }
        }
      }
      return
    }

    if (data.__arkme_miniapp_companion__ === true) {
      if (activeSessionRef.current.privacyTier === 'strict_isolated') {
        clearCompanionSessionState?.()
        return
      }
      const compMethod = typeof data.method === 'string' ? data.method : ''
      if (compMethod === 'mp.companion.clearState') {
        clearCompanionDeclarativeState?.()
      } else if (compMethod === 'mp.companion.setState') {
        applyCompanionDeclarativeState?.(data.params)
      }
      return
    }

    if (data.__arkme_miniapp_companion_probe_result__ === true) {
      handleCompanionProbeResult?.(data as Record<string, unknown>)
      return
    }

    if (data.__arkme_miniapp_audit_result__ === true) {
      if (typeof data.requestId !== 'number' || data.requestId !== auditReqSeqRef.current) return
      const sanitized = sanitizeLiveDomAuditSnapshot(data.snapshot)
      if (!sanitized) return
      setLiveAuditSnapshot(sanitized)
      if (sanitized.whiteScreen) {
        const now = Date.now()
        if (!whiteScreenPendingRef.current) {
          whiteScreenPendingRef.current = true
          whiteScreenDeadlineRef.current = now + 2_200
          setWhiteScreenConfirmed(false)
          if (whiteScreenTimerRef.current !== undefined) window.clearTimeout(whiteScreenTimerRef.current)
          whiteScreenTimerRef.current = window.setTimeout(() => { whiteScreenTimerRef.current = undefined; triggerLiveAudit() }, 2_200)
        } else if (now >= whiteScreenDeadlineRef.current) {
          setWhiteScreenConfirmed(true)
        } else if (whiteScreenTimerRef.current === undefined) {
          whiteScreenTimerRef.current = window.setTimeout(() => { whiteScreenTimerRef.current = undefined; triggerLiveAudit() }, Math.max(50, whiteScreenDeadlineRef.current - now))
        }
      } else {
        resetWhiteScreenConfirmation()
      }
      return
    }

    if (data.__arkme_miniapp_audit_event__ === true) {
      const rawKind = String(data.kind ?? '')
      if (rawKind === 'page_error' || rawKind === 'unhandled_rejection' || rawKind === 'csp_violation' || rawKind === 'local_storage_write') {
        const eventKind: PlayerRuntimeAuditEvent['kind'] = rawKind
        auditEventSeqRef.current += 1
        const detail = sanitizeUntrustedAuditText(data.detail, 240)
        if (!detail) return
        setRuntimeAuditEvents((prev) => {
          if (prev.some((e) => e.kind === eventKind && e.detail === detail)) return prev
          return [{ id: auditEventSeqRef.current, kind: eventKind, detail, at: Date.now() }, ...prev].slice(0, 20)
        })
        if (eventKind !== 'local_storage_write') { setDrawerTab('audit'); setDiagOpen(true) }
      }
      return
    }

    if (data.__arkme_miniapp_diag__ === true) {
      pushDiag({
        method: String(data.method ?? 'unknown'),
        ok: data.ok === true,
        ...(typeof data.code === 'string' ? { code: data.code } : {}),
        ...(typeof data.message === 'string' ? { message: data.message } : {}),
        durationMs: typeof data.durationMs === 'number' ? data.durationMs : 0,
      })
    }
  }

  const handleDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return
      if (isSidebar) {
        const sidebarEl = typeof document !== 'undefined' ? document.querySelector('[data-arkme-miniapp-sidebar="true"]') : null
        const hasExternalOverlay = typeof document !== 'undefined' && Array.from(
          document.querySelectorAll('[data-arkme-image-preview-viewport], [aria-modal="true"], [role="menu"]'),
        ).some((overlay) => !overlay.contains(sidebarEl) && !sidebarEl?.contains(overlay))
        if (hasExternalOverlay) return
        if (pendingAskArko) { event.preventDefault(); event.stopPropagation(); cancelPendingAskArko(); return }
        if (evidenceLocationDate) { event.preventDefault(); event.stopPropagation(); setEvidenceLocationDate(undefined); return }
        if (evidenceDrawer) { event.preventDefault(); event.stopPropagation(); closeEvidenceDrawer(); return }
        if (pendingConfirm && !confirmBusy) { event.preventDefault(); event.stopPropagation(); handleRejectConfirmation(); return }
        if (settingsOpen) { event.preventDefault(); event.stopPropagation(); setSettingsOpen(false); return }
        if (diagOpen) { event.preventDefault(); event.stopPropagation(); setDiagOpen(false); return }
        return
      }
      if (pendingAskArko) { event.preventDefault(); cancelPendingAskArko(); return }
      if (evidenceLocationDate) { event.preventDefault(); setEvidenceLocationDate(undefined); return }
      if (evidenceDrawer) { event.preventDefault(); closeEvidenceDrawer(); return }
      if (isWindow && windowMenuOpen) { setWindowMenuOpen(false); return }
      if (pendingConfirm && !confirmBusy) { handleRejectConfirmation() }
      else if (isWindow) {
        if (settingsOpen) setSettingsOpen(false)
        else if (diagOpen) setDiagOpen(false)
      } else {
        onClose()
      }
      return
    }
    if (!isWindow) return
    const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
    const primaryMod = isMac ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey)
    const lowerKey = event.key.toLowerCase()
    const currentNeedsConsent = !activeSession.grantsConfirmed && activeSession.permissions.length > 0
    const claimCommandOnce = (cmd: MiniAppWindowCommand): boolean => {
      const now = Date.now()
      const prev = lastWindowCmdRef.current
      if (prev && prev.command === cmd && prev.source !== 'keydown' && now - prev.at < 80) return false
      lastWindowCmdRef.current = { source: 'keydown', command: cmd, at: now }
      return true
    }
    if (primaryMod && !event.shiftKey && !event.altKey && lowerKey === 'r') {
      event.preventDefault()
      if (!currentNeedsConsent && !settingsOpen && !nativeModalBusy && !pendingConfirm && claimCommandOnce('reload')) {
        handleReloadMiniApp(); setWindowMenuOpen(false)
      }
      return
    }
    if (primaryMod && !event.shiftKey && !event.altKey && event.key === ',') {
      event.preventDefault()
      if (!currentNeedsConsent && !nativeModalBusy && claimCommandOnce('toggle-settings')) {
        setWindowMenuOpen(false); setSettingsOpen((open) => !open)
      }
      return
    }
    if (primaryMod && event.shiftKey && !event.altKey && lowerKey === 'm') {
      event.preventDefault()
      if (!currentNeedsConsent && !settingsOpen && !nativeModalBusy && !pendingConfirm && claimCommandOnce('toggle-size-mode')) {
        setWindowMenuOpen(false)
        if (!geometry.isDeclaredResponsive && !devPreviewOpen && !geometry.isTryingWideOnCompact) applySizeMode('wide')
        else applySizeMode(geometry.hostSizeMode === 'compact' ? 'wide' : 'compact', true)
      }
      return
    }
    const isDevPreviewShortcut = isMac
      ? (event.metaKey && event.altKey && !event.ctrlKey && lowerKey === 'i')
      : (event.ctrlKey && event.shiftKey && !event.metaKey && lowerKey === 'i')
    if (isDevPreviewShortcut) {
      event.preventDefault()
      if (!currentNeedsConsent && !nativeModalBusy && claimCommandOnce('toggle-dev-preview')) {
        setWindowMenuOpen(false)
        const next = !devPreviewOpen
        setDevPreviewOpen(next)
        if (next) scheduleLiveAudit(180)
      }
    }
  }

  // Stable global listeners: register once per mount so UI toggles never churn window/document subscriptions.
  const messageHandlerRef = useRef(handleWindowMessage)
  messageHandlerRef.current = handleWindowMessage
  const keydownHandlerRef = useRef(handleDocumentKeyDown)
  keydownHandlerRef.current = handleDocumentKeyDown

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const onMessage = (event: MessageEvent) => { messageHandlerRef.current(event) }
    const onKeyDown = (event: KeyboardEvent) => { keydownHandlerRef.current(event) }
    window.addEventListener('message', onMessage)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('message', onMessage)
      document.removeEventListener('keydown', onKeyDown)
      if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
      if (copiedTimerRef.current !== undefined) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (activeSession.trustTier !== 'system' || activeSession.systemSlug !== 'account-devices') return
    const auth = arkmeAuthStore.getSnapshot().auth
    const scope = accountKey?.trim() || (auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : '')
    if (!scope) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeLoginDeviceChanges(scope, () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (!iframeReadyRef.current) return
        postReplyToIframe({
          v: 1, type: 'event', source: 'host', target: 'web',
          event: 'device_control.changed',
          payload: {},
        }, activeSessionIdRef.current)
      }, 500)
    })
    return () => {
      unsubscribe()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [activeSession.trustTier, activeSession.systemSlug, activeSession.sessionId, accountKey])

  useEffect(() => {
    lastPushedReadingDateRef.current = undefined
  }, [activeSession.sessionId])

  useEffect(() => {
    if (!iframeReadyState || !iframeReadyRef.current) return
    if (activeSession.conversationChatReadAuthorized !== true) return
    if (!conversationReadingDate || conversationReadingDate === lastPushedReadingDateRef.current) return
    const targetSessionId = activeSession.sessionId
    const targetDate = conversationReadingDate
    const controller = new AbortController()
    void callArkme<{ authorized?: boolean }>(
      'miniapps.desktop.resolve-conversation-locate',
      { sessionId: targetSessionId, mode: 'authorize_only' },
      controller.signal,
    ).then((check) => {
      if (
        controller.signal.aborted ||
        !iframeReadyRef.current ||
        activeSessionIdRef.current !== targetSessionId ||
        conversationReadingDateRef.current !== targetDate
      ) {
        return
      }
      if (check?.authorized !== true) {
        if (activeSessionRef.current.conversationChatReadAuthorized !== false) {
          const revoked = { ...activeSessionRef.current, conversationChatReadAuthorized: false }
          activeSessionRef.current = revoked
          setActiveSession(revoked)
        }
        return
      }
      if (lastPushedReadingDateRef.current === targetDate) return
      lastPushedReadingDateRef.current = targetDate
      postReplyToIframe({
        v: 1, type: 'event', source: 'host', target: 'web',
        event: 'context.reading_date',
        payload: { reading_date: targetDate },
      }, targetSessionId)
    }).catch((err: unknown) => {
      if (controller.signal.aborted || activeSessionIdRef.current !== targetSessionId) return
      const errObj = err && typeof err === 'object' ? (err as { body?: { code?: unknown }; code?: unknown }) : undefined
      const errCode = typeof errObj?.body?.code === 'string'
        ? errObj.body.code
        : (typeof errObj?.code === 'string' ? errObj.code : '')
      const explicitDenial =
        errCode === 'miniapp-conversation-session-required'
        || errCode === 'miniapp-conversation-unsupported'
        || errCode === 'unauthorized'
        || errCode === 'forbidden'
      if (explicitDenial && activeSessionRef.current.conversationChatReadAuthorized !== false) {
        const revoked = { ...activeSessionRef.current, conversationChatReadAuthorized: false }
        activeSessionRef.current = revoked
        setActiveSession(revoked)
      }
    })
    return () => controller.abort()
  }, [conversationReadingDate, activeSession.sessionId, activeSession.conversationChatReadAuthorized, iframeReadyState])

  const teamEventChannelReadyRef = useRef(false)
  const teamEventReadyCallbackRef = useRef<(() => void) | null>(null)
  const hasStoragePrivateGrant = activeSession.grantedPermissions.some((g) => g.scope === 'storage:private')
  const declaresTeamDataScope = activeSession.permissions.some(
    (p) => p.scope === 'storage:team' || p.scope === 'hardware:team',
  )

  useEffect(() => {
    teamEventChannelReadyRef.current = false
  }, [activeSession.sessionId, reloadSeq])

  // Gate every coalesced team_collection batch directly against Host effective grants.
  // Eliminates cached auth flags, cross-version/auto-grant broadcast gaps, and form mutations.
  useEffect(() => {
    if (!activeSession.grantsConfirmed || !declaresTeamDataScope || activeSession.privacyTier === 'strict_isolated') return
    const scope = resolvedAccountKey.trim()
    if (!scope || scope === 'default') return
    const observedSessionId = activeSession.sessionId
    const controller = new AbortController()
    let checkSeq = 0
    let pendingTeamData = false
    let checking = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const scheduleDispatch = () => {
      if (!teamEventChannelReadyRef.current && !iframeReadyRef.current) {
        pendingTeamData = true
        return
      }
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        if (checking) {
          dirty = true
          return
        }
        if (!teamEventChannelReadyRef.current && !iframeReadyRef.current) {
          pendingTeamData = true
          return
        }
        checking = true
        checkSeq += 1
        void callArkme<DesktopMiniAppBridgeCallResult>(
          'miniapps.desktop.bridge',
          {
            sessionId: observedSessionId,
            envelope: { v: 1, type: 'request', id: `team-event-check-${checkSeq}`, source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
          },
          controller.signal,
        ).then((res) => {
          if (controller.signal.aborted || activeSessionIdRef.current !== observedSessionId) return
          const result = res.reply?.result && typeof res.reply.result === 'object' ? res.reply.result as Record<string, unknown> : undefined
          const data = result?.ok !== false && result?.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined
          const rawGrants = data?.grants
          const allowed = data?.privacy_tier !== 'strict_isolated' && Array.isArray(rawGrants) && rawGrants.some((g) => (
            Boolean(g && typeof g === 'object' && ((g as { scope?: unknown }).scope === 'storage:team' || (g as { scope?: unknown }).scope === 'hardware:team'))
          ))
          if (!allowed) return
          if (!teamEventChannelReadyRef.current && !iframeReadyRef.current) {
            pendingTeamData = true
            return
          }
          postReplyToIframe({
            v: 1, type: 'event', source: 'host', target: 'web',
            event: 'data.changed',
            payload: { category: 'team_collection', entity_uids: [] },
          }, observedSessionId)
        }).catch(() => undefined).finally(() => {
          checking = false
          if (dirty && !controller.signal.aborted) {
            dirty = false
            scheduleDispatch()
          }
        })
      }, 100)
    }

    teamEventReadyCallbackRef.current = () => {
      if (pendingTeamData) {
        pendingTeamData = false
        scheduleDispatch()
      }
    }
    const unsubscribe = subscribeMiniAppHostEvents((ev) => {
      if (ev.type === 'team-data-changed' && ev.accountKey === scope) scheduleDispatch()
    })
    return () => {
      controller.abort()
      unsubscribe()
      teamEventReadyCallbackRef.current = null
      pendingTeamData = false
      dirty = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [activeSession.sessionId, activeSession.grantsConfirmed, activeSession.privacyTier, declaresTeamDataScope, resolvedAccountKey, reloadSeq])

  useEffect(() => {
    if (!activeSession.grantsConfirmed || !hasStoragePrivateGrant || !PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)) return
    const observedSessionId = activeSession.sessionId
    if (observedCollectionSessionIdRef.current !== observedSessionId) {
      observedCollectionSessionIdRef.current = observedSessionId
      lastKnownCollectionSeqRef.current = 0
    }
    let cancelled = false
    const controller = new AbortController()
    let retryTimer: number | undefined
    let consecutiveErrors = 0

    const sleepAbortable = (ms: number): Promise<void> => new Promise((resolve) => {
      if (cancelled || controller.signal.aborted) { resolve(); return }
      const onAbort = () => {
        if (retryTimer !== undefined) { window.clearTimeout(retryTimer); retryTimer = undefined }
        resolve()
      }
      controller.signal.addEventListener('abort', onAbort, { once: true })
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined
        controller.signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
    })

    const runLoop = async () => {
      while (!cancelled && !controller.signal.aborted) {
        const startedAt = Date.now()
        try {
          const waitRes = await callArkme<{
            changed: boolean
            latest_seq: number
            collections?: string[]
            full_resync_required?: boolean
            active?: boolean
          }>(
            'miniapps.desktop.wait-changes',
            { sessionId: observedSessionId, lastKnownSeq: lastKnownCollectionSeqRef.current, timeoutMs: COLLECTION_WAIT_TIMEOUT_MS },
            controller.signal,
          )
          if (cancelled || controller.signal.aborted) break
          if (waitRes?.active === false) break
          consecutiveErrors = 0
          if (typeof waitRes?.latest_seq === 'number' && Number.isFinite(waitRes.latest_seq) && waitRes.latest_seq >= 0) {
            const nextSeq = Math.trunc(waitRes.latest_seq)
            if (waitRes.full_resync_required === true || nextSeq > lastKnownCollectionSeqRef.current) {
              lastKnownCollectionSeqRef.current = nextSeq
            }
          }
          if (waitRes?.changed === true) {
            const cols = Array.isArray(waitRes.collections) ? waitRes.collections.filter((c): c is string => typeof c === 'string') : []
            const fullResync = waitRes.full_resync_required === true
            const effectiveSeq = lastKnownCollectionSeqRef.current
            if (iframeReadyRef.current && iframeRef.current?.contentWindow && activeSessionIdRef.current === observedSessionId) {
              deliverCollectionChanged(observedSessionId, cols, effectiveSeq, fullResync)
            } else if (activeSessionIdRef.current === observedSessionId) {
              const existing = pendingCollectionNoticeRef.current
              if (!existing) {
                pendingCollectionNoticeRef.current = { collections: new Set(cols), latestSeq: effectiveSeq, fullResyncRequired: fullResync }
              } else {
                for (const col of cols) existing.collections.add(col)
                existing.fullResyncRequired = existing.fullResyncRequired || fullResync
                existing.latestSeq = fullResync ? effectiveSeq : Math.max(existing.latestSeq, effectiveSeq)
              }
            }
          } else if (Date.now() - startedAt < 500) {
            await sleepAbortable(1_500)
          }
        } catch {
          if (cancelled || controller.signal.aborted) break
          consecutiveErrors += 1
          await sleepAbortable(Math.min(10_000, 1_000 * (2 ** Math.min(consecutiveErrors - 1, 3))))
        }
      }
    }

    void runLoop()
    return () => {
      cancelled = true
      controller.abort()
      if (retryTimer !== undefined) { window.clearTimeout(retryTimer); retryTimer = undefined }
    }
  }, [activeSession.sessionId, activeSession.extensionId, activeSession.grantsConfirmed, hasStoragePrivateGrant])

  return {
    executeHostBridge,
    cancelPendingAskArko,
    handleRejectConfirmation,
    handleApproveConfirmation,
  }
}
