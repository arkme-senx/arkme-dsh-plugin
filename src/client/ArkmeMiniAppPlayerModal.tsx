// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序可选通知授权、按需弹窗与规则设置面板)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：未适配 activity:write 只读态与平台能力支持清单)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { arkmeTheme } from './arkme-theme.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { arkmeIntlLocale, tr } from './locale.js'
import { miniAppNotifications } from './miniapp-notification-store.js'
import type {
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRulesResult,
} from '../miniapp-notification-contract.js'
import type {
  DesktopMiniAppBridgeCallResult,
  DesktopMiniAppConfirmationPrompt,
  DesktopMiniAppGrantInput,
  DesktopMiniAppSessionSummary,
} from '../miniapps/desktop-runtime.js'

export interface MiniAppDiagEntry {
  id: number
  method: string
  ok: boolean
  code?: string
  message?: string
  durationMs: number
  at: number
}

export interface ArkmeMiniAppPlayerModalProps {
  session: DesktopMiniAppSessionSummary
  shareUrl?: string
  onClose: () => void
}

const PUBLISHED_MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const COLLECTION_WAIT_TIMEOUT_MS = 20_000

let desktopMiniAppVisitSeq = 0
function createMiniAppVisitId(sessionId: string): string {
  const rand = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : `${Date.now().toString(36)}_${(++desktopMiniAppVisitSeq).toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  return `${sessionId.slice(0, 48)}:${rand}`
}

const SCOPE_LABELS: Record<string, { title: string; highRisk?: boolean; disclosure?: string }> = {
  'storage:private': { title: '小程序私有存储' },
  'arrangement:read': { title: '读取安排' },
  'arrangement:write': { title: '创建或修改安排' },
  'arrangement:delete': { title: '删除安排（高危）', highRisk: true },
  'ai:complete': { title: '调用托管 AI 能力' },
  'topic:read': { title: '读取个人主题列表' },
  'record:read': { title: '读取快记内容' },
  'record:write': { title: '创建快记内容' },
  'person:read': { title: '读取关联联系人展示名称' },
  'notification:send': {
    title: '发送通知',
    disclosure: '允许此小程序向「通知」对话发送提醒和系统推送（默认每日上限 12 条）；你可随时在小程序设置中关闭。',
  },
  'activity:write': {
    title: '记录应用内活动足迹',
    disclosure: '允许此小程序记录你在其中的操作过程与结果（仅本人与私密 Arko 可见，可随时关闭或删除）',
  },
  'media:pick': { title: '选择本地图片或短视频' },
  'media:camera': { title: '使用相机拍照或扫码' },
  'media:microphone': { title: '录制语音' },
}

function formatRuleScheduleSummary(rule: ArkmeMiniAppNotificationRule): string {
  const s = rule.schedule
  if (s.kind === 'once') {
    if (s.fireAtMillis && s.fireAtMillis > 0) {
      return `单次 · ${formatArkmeDateTime(new Date(s.fireAtMillis), arkmeIntlLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}`
    }
    return '单次提醒'
  }
  if (s.kind === 'daily') {
    const slots = (s.times ?? []).join('、')
    return slots ? `每天 ${slots}` : '每日定时提醒'
  }
  const mins = s.everyMinutes ?? 60
  const intervalLabel = mins >= 60 && mins % 60 === 0 ? `每 ${mins / 60} 小时` : `每 ${mins} 分钟`
  const windowLabel = s.windowStart && s.windowEnd ? ` (${s.windowStart}-${s.windowEnd})` : ''
  return `${intervalLabel}${windowLabel}`
}

function formatNextFireLabel(millis: number): string {
  if (!Number.isFinite(millis) || millis <= 0) return ''
  return formatArkmeDateTime(new Date(millis), arkmeIntlLocale(), {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}

function isActivityWriteDefaultEnabled(session: DesktopMiniAppSessionSummary): boolean {
  if (session.grantsConfirmed) return false
  if (session.priorDeclaredScopesUnknown) return false
  if (session.previouslyDeclaredScopes !== undefined && session.previouslyDeclaredScopes.includes('activity:write')) {
    return false
  }
  return true
}

export function buildInitialSelectedGrants(
  session: DesktopMiniAppSessionSummary,
): Record<string, { enabled: boolean; range: 'created_by_app' | 'topics' | 'all' }> {
  const grantedByScope = new Map(session.grantedPermissions.map((g) => [g.scope, g]))
  const activityWriteDefaultOn = isActivityWriteDefaultEnabled(session)
  const init: Record<string, { enabled: boolean; range: 'created_by_app' | 'topics' | 'all' }> = {}
  for (const p of session.permissions) {
    const existing = grantedByScope.get(p.scope)
    const isNotification = p.scope === 'notification:send'
    const isActivityWrite = p.scope === 'activity:write'
    const range: 'created_by_app' | 'topics' | 'all' =
      isNotification || isActivityWrite || p.scope === 'person:read'
        ? 'all'
        : existing !== undefined
          ? (existing.range === 'all'
              ? 'all'
              : existing.range === 'topics' && Array.isArray(existing.allowed_topic_uids) && existing.allowed_topic_uids.length > 0
                ? 'topics'
                : 'created_by_app')
          : (p.default_range === 'all' ? 'all' : 'created_by_app')
    init[p.scope] = {
      enabled: session.grantsConfirmed
        ? existing !== undefined
        : (existing !== undefined ? true : (isActivityWrite ? activityWriteDefaultOn : (isNotification ? false : p.required))),
      range,
    }
  }
  return init
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    zIndex: 130,
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    boxSizing: 'border-box',
    background: 'rgba(17, 24, 39, 0.52)',
    backdropFilter: 'blur(4px)',
    WebkitBackdropFilter: 'blur(4px)',
  },
  shell: {
    position: 'relative',
    width: 'min(430px, calc(100vw - 32px))',
    height: 'min(820px, calc(100vh - 36px))',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    borderRadius: 22,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    boxShadow: '0 32px 96px rgba(15, 23, 42, 0.36), 0 8px 24px rgba(15, 23, 42, 0.14)',
  },
  header: {
    flex: 'none',
    minHeight: 54,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 12px 8px 16px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
  },
  titleGroup: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: 15,
    lineHeight: '20px',
    fontWeight: 650,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  scopePill: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    padding: '1px 6px',
    borderRadius: 999,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 10,
    lineHeight: '16px',
    fontWeight: 600,
  },
  subMeta: {
    fontSize: 11,
    lineHeight: '14px',
    color: arkmeTheme.caption,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  actionBtn: {
    flex: 'none',
    height: 28,
    padding: '0 9px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 11,
    fontWeight: 500,
    cursor: 'pointer',
  },
  viewportWrap: {
    position: 'relative',
    flex: 1,
    minHeight: 0,
    background: '#F7F8FA',
  },
  iframe: {
    width: '100%',
    height: '100%',
    border: 0,
    display: 'block',
    background: '#FFFFFF',
  },
  consentPane: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    padding: '18px 18px 16px',
    boxSizing: 'border-box',
    overflowY: 'auto',
    gap: 12,
    background: arkmeTheme.base,
  },
  consentCard: {
    padding: '10px 12px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  consentFooter: {
    flex: 'none',
    display: 'flex',
    gap: 10,
    padding: '12px 18px 16px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
  },
  confirmOverlay: {
    position: 'absolute',
    zIndex: 10,
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    background: 'rgba(15, 23, 42, 0.52)',
    backdropFilter: 'blur(2px)',
  },
  confirmDialog: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    padding: 18,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    boxShadow: '0 20px 50px rgba(15, 23, 42, 0.28)',
  },
  toast: {
    position: 'absolute',
    left: '50%',
    bottom: 24,
    transform: 'translateX(-50%)',
    maxWidth: '84%',
    padding: '8px 14px',
    borderRadius: 10,
    background: 'rgba(24, 26, 31, 0.88)',
    color: '#FFFFFF',
    fontSize: 12,
    lineHeight: '18px',
    textAlign: 'center',
    pointerEvents: 'none',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.24)',
  },
  diagFooter: {
    flex: 'none',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
  },
  diagHeader: {
    height: 34,
    padding: '0 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 11,
    color: arkmeTheme.secondary,
    cursor: 'pointer',
    userSelect: 'none',
  },
  diagList: {
    maxHeight: 150,
    overflowY: 'auto',
    padding: '4px 12px 10px',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 11,
  },
  diagRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    lineHeight: '16px',
  },
}

interface PendingConfirmState {
  prompt: DesktopMiniAppConfirmationPrompt
  envelope: Record<string, unknown>
  method: string
  startedAt: number
}

export function ArkmeMiniAppPlayerModal({ session, shareUrl, onClose }: ArkmeMiniAppPlayerModalProps) {
  const [activeSession, setActiveSession] = useState<DesktopMiniAppSessionSummary>(session)
  const [title, setTitle] = useState(session.name)
  const [backVisible, setBackVisible] = useState(false)
  const [pullRefreshing, setPullRefreshing] = useState(false)
  const [nativeModalBusy, setNativeModalBusy] = useState(false)
  const nativeModalBusyRef = useRef(false)
  const [toast, setToast] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagEntries, setDiagEntries] = useState<MiniAppDiagEntry[]>([])
  const [copiedNotice, setCopiedNotice] = useState(false)
  const [grantBusy, setGrantBusy] = useState(false)
  const [grantError, setGrantError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [rulesLoading, setRulesLoading] = useState(false)
  const [rulesError, setRulesError] = useState('')
  const [rulesData, setRulesData] = useState<ArkmeMiniAppNotificationRulesResult>()
  const [ruleBusyKey, setRuleBusyKey] = useState<string>()
  const [selectedGrants, setSelectedGrants] = useState<Record<string, { enabled: boolean; range: 'created_by_app' | 'topics' | 'all' }>>(
    () => buildInitialSelectedGrants(session),
  )
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState>()
  const pendingConfirmRef = useRef<PendingConfirmState | undefined>(undefined)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const toastTimerRef = useRef<number | undefined>(undefined)
  const diagSeqRef = useRef(0)
  const activeSessionIdRef = useRef<string>(session.sessionId)
  const activeVisitIdRef = useRef<string>('')
  const bridgeGenRef = useRef<number>(0)
  const bridgeAbortRef = useRef<AbortController | null>(null)
  const rulesRequestSeqRef = useRef<number>(0)
  const rulesAbortRef = useRef<AbortController | null>(null)
  const iframeReadyRef = useRef<boolean>(false)
  const lastKnownCollectionSeqRef = useRef<number>(0)
  const observedCollectionSessionIdRef = useRef<string>(session.sessionId)
  const pendingCollectionNoticeRef = useRef<{
    collections: Set<string>
    latestSeq: number
    fullResyncRequired: boolean
  } | null>(null)

  activeSessionIdRef.current = activeSession.sessionId

  const showToast = (message: string) => {
    setToast(message)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast('') }, 2400)
  }

  useEffect(() => {
    const switchedSession = observedCollectionSessionIdRef.current !== session.sessionId
    activeSessionIdRef.current = session.sessionId
    setActiveSession(session)
    setTitle(session.name)
    setBackVisible(false)
    if (switchedSession) {
      setDiagEntries([])
      setPendingConfirm(undefined)
      pendingConfirmRef.current = undefined
      setConfirmBusy(false)
      setGrantError('')
      setGrantBusy(false)
      setSettingsOpen(false)
      rulesRequestSeqRef.current += 1
      rulesAbortRef.current?.abort()
      rulesAbortRef.current = null
      setRulesLoading(false)
      setRulesData(undefined)
      setRulesError('')
      iframeReadyRef.current = false
      pendingCollectionNoticeRef.current = null
      lastKnownCollectionSeqRef.current = 0
      observedCollectionSessionIdRef.current = session.sessionId
    }
    setSelectedGrants(buildInitialSelectedGrants(session))
  }, [session])

  useEffect(() => {
    const sid = session.sessionId
    const visitId = createMiniAppVisitId(sid)
    activeVisitIdRef.current = visitId
    const mountedAt = Date.now()
    const openPromise = Promise.resolve(
      callArkme('miniapps.desktop.visit-open', { sessionId: sid, visitId }),
    ).catch(() => undefined)
    return () => {
      if (activeVisitIdRef.current === visitId) {
        activeVisitIdRef.current = ''
      }
      const durationMs = Math.max(0, Date.now() - mountedAt)
      void openPromise.finally(() => {
        void Promise.resolve(
          callArkme('miniapps.desktop.close', { sessionId: sid, visitId, durationMs }),
        ).catch(() => undefined)
      })
    }
  }, [session.sessionId])

  useEffect(() => {
    bridgeGenRef.current += 1
    bridgeAbortRef.current?.abort()
    const controller = new AbortController()
    bridgeAbortRef.current = controller
    iframeReadyRef.current = false
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    setConfirmBusy(false)
    return () => {
      bridgeGenRef.current += 1
      controller.abort()
      if (bridgeAbortRef.current === controller) {
        bridgeAbortRef.current = null
      }
      iframeReadyRef.current = false
    }
  }, [activeSession.sessionId, reloadSeq])

  useEffect(() => { setBackVisible(false); setPullRefreshing(false); setNativeModalBusy(false); nativeModalBusyRef.current = false }, [activeSession.sessionId, reloadSeq])
  useEffect(() => {
    if (!pullRefreshing) return
    const timer = window.setTimeout(() => setPullRefreshing(false), 30_000)
    return () => window.clearTimeout(timer)
  }, [pullRefreshing])

  const pushDiag = (entry: Omit<MiniAppDiagEntry, 'id' | 'at'>) => {
    diagSeqRef.current += 1
    const next: MiniAppDiagEntry = { ...entry, id: diagSeqRef.current, at: Date.now() }
    setDiagEntries((prev) => [next, ...prev].slice(0, 40))
    if (!next.ok) setDiagOpen(true)
  }

  const postReplyToIframe = (reply: Record<string, unknown>, targetSessionId = activeSessionIdRef.current) => {
    iframeRef.current?.contentWindow?.postMessage(
      { __arkme_miniapp_bridge_res__: true, sessionId: targetSessionId, reply },
      '*',
    )
  }

  useEffect(() => {
    postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'ui.hostModalBusy', payload: { busy: pendingConfirm !== undefined || settingsOpen } })
  }, [pendingConfirm, settingsOpen, activeSession.sessionId, reloadSeq])

  const deliverCollectionChanged = (
    targetSessionId: string,
    collections: string[],
    latestSeq: number,
    fullResyncRequired: boolean,
  ) => {
    iframeRef.current?.contentWindow?.postMessage(
      {
        __arkme_miniapp_bridge_res__: true,
        sessionId: targetSessionId,
        reply: {
          v: 1,
          type: 'event',
          source: 'host',
          target: 'web',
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
    if (activeSessionIdRef.current !== targetSessionId || !iframeReadyRef.current || !iframeRef.current?.contentWindow) {
      return
    }
    const pending = pendingCollectionNoticeRef.current
    if (!pending) return
    pendingCollectionNoticeRef.current = null
    deliverCollectionChanged(
      targetSessionId,
      [...pending.collections],
      pending.latestSeq,
      pending.fullResyncRequired,
    )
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
        },
        signal,
      )
      if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) {
        return
      }
      if (res.requiresConfirmation && res.confirmation) {
        if (pendingConfirmRef.current !== undefined || nativeModalBusyRef.current) {
          pushDiag({ method, ok: false, code: 'confirmation_rejected', message: '已有待确认的高危操作', durationMs: Math.max(0, Date.now() - startedAt) })
          if (typeof envelope.id === 'string') {
            postReplyToIframe({
              v: 1,
              type: 'response',
              id: envelope.id,
              source: 'host',
              target: 'web',
              method,
              result: { ok: false, data: null, error: { code: 'confirmation_rejected', message: '已有待确认的高危操作' }, meta: {} },
            }, callSessionId)
          }
          return
        }
        const nextConfirm: PendingConfirmState = { prompt: res.confirmation, envelope, method, startedAt }
        pendingConfirmRef.current = nextConfirm
        setPendingConfirm(nextConfirm)
        return
      }
      if (res.session) {
        setActiveSession(res.session)
        setSelectedGrants(buildInitialSelectedGrants(res.session))
      }
      if (res.reply) {
        const result = res.reply.result && typeof res.reply.result === 'object' ? res.reply.result as Record<string, unknown> : undefined
        const ok = result?.ok !== false
        const err = result?.error && typeof result.error === 'object' ? result.error as Record<string, unknown> : undefined
        pushDiag({
          method,
          ok,
          ...(typeof err?.code === 'string' ? { code: err.code } : {}),
          ...(typeof err?.message === 'string' ? { message: err.message } : {}),
          durationMs: Math.max(0, Date.now() - startedAt),
        })
        postReplyToIframe(res.reply, callSessionId)
        if (ok && method === 'mp.notification.send' && PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)) {
          const auth = arkmeAuthStore.getSnapshot().auth
          if (auth?.status === 'authenticated') {
            miniAppNotifications.invalidate(`${auth.environment}:${auth.userId}`, 'foreground')
          }
        }
        if (envelope.type === 'ready' && bridgeGenRef.current === callGen && activeSessionIdRef.current === callSessionId) {
          iframeReadyRef.current = true
          flushPendingCollectionNotice(callSessionId)
        }
      }
    } catch (err) {
      if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId || signal?.aborted) {
        return
      }
      const message = err instanceof Error ? err.message : 'Desktop preview bridge request failed'
      pushDiag({ method, ok: false, code: 'upstream_unavailable', message, durationMs: Math.max(0, Date.now() - startedAt) })
      if (typeof envelope.id === 'string') {
        postReplyToIframe({
          v: 1,
          type: 'response',
          id: envelope.id,
          source: 'host',
          target: 'web',
          method,
          result: { ok: false, data: null, error: { code: 'upstream_unavailable', message }, meta: {} },
        }, callSessionId)
      }
    }
  }

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (iframeRef.current?.contentWindow === null || event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.sessionId !== activeSession.sessionId) return

      if (data.__arkme_miniapp_bridge_req__ === true) {
        const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
        const method = typeof envelope.method === 'string' ? envelope.method : (typeof envelope.type === 'string' ? envelope.type : 'unknown')
        const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now()
        void executeHostBridge(envelope, method, startedAt)
        return
      }

      if (data.__arkme_miniapp_ui__ === true) {
        const method = String(data.method ?? '')
        const params = (data.params && typeof data.params === 'object' ? data.params : {}) as Record<string, unknown>
        if (method === 'mp.ui.modalState' && typeof params.active === 'boolean') {
          nativeModalBusyRef.current = params.active; setNativeModalBusy(params.active)
        } else if (method === 'mp.ui.setBackButton' && typeof params.visible === 'boolean') {
          setBackVisible(params.visible)
        } else if (method === 'mp.ui.stopPullRefresh') {
          setPullRefreshing(false)
        } else if (method === 'mp.ui.setTitle' && typeof params.title === 'string' && params.title.trim() !== '') {
          setTitle(params.title.trim())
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
        } else if (method === 'mp.ui.saveImage' && typeof params.data_url === 'string') {
          const a = document.createElement('a')
          a.href = params.data_url
          a.download = typeof params.filename === 'string' && params.filename.trim() !== '' ? params.filename : 'miniapp-image.png'
          a.click()
          showToast('已保存图片到下载目录')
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

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (pendingConfirm && !confirmBusy) {
          handleRejectConfirmation()
        } else {
          onClose()
        }
      }
    }

    window.addEventListener('message', onMessage)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('message', onMessage)
      document.removeEventListener('keydown', onKeyDown)
      if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    }
  }, [activeSession.sessionId, confirmBusy, onClose, pendingConfirm, shareUrl])

  const hasStoragePrivateGrant = activeSession.grantedPermissions.some((g) => g.scope === 'storage:private')

  useEffect(() => {
    if (!activeSession.grantsConfirmed || !hasStoragePrivateGrant || !PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)) {
      return
    }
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
      if (cancelled || controller.signal.aborted) {
        resolve()
        return
      }
      const onAbort = () => {
        if (retryTimer !== undefined) {
          window.clearTimeout(retryTimer)
          retryTimer = undefined
        }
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
            {
              sessionId: observedSessionId,
              lastKnownSeq: lastKnownCollectionSeqRef.current,
              timeoutMs: COLLECTION_WAIT_TIMEOUT_MS,
            },
            controller.signal,
          )
          if (cancelled || controller.signal.aborted) break
          if (waitRes?.active === false) break
          consecutiveErrors = 0
          if (typeof waitRes?.latest_seq === 'number' && Number.isFinite(waitRes.latest_seq) && waitRes.latest_seq >= 0) {
            const nextSeq = Math.trunc(waitRes.latest_seq)
            if (waitRes.full_resync_required === true) {
              lastKnownCollectionSeqRef.current = nextSeq
            } else if (nextSeq > lastKnownCollectionSeqRef.current) {
              lastKnownCollectionSeqRef.current = nextSeq
            }
          }
          if (waitRes?.changed === true) {
            const cols = Array.isArray(waitRes.collections)
              ? waitRes.collections.filter((c): c is string => typeof c === 'string')
              : []
            const fullResync = waitRes.full_resync_required === true
            const effectiveSeq = lastKnownCollectionSeqRef.current
            if (iframeReadyRef.current && iframeRef.current?.contentWindow && activeSessionIdRef.current === observedSessionId) {
              deliverCollectionChanged(observedSessionId, cols, effectiveSeq, fullResync)
            } else if (activeSessionIdRef.current === observedSessionId) {
              const existing = pendingCollectionNoticeRef.current
              if (!existing) {
                pendingCollectionNoticeRef.current = {
                  collections: new Set(cols),
                  latestSeq: effectiveSeq,
                  fullResyncRequired: fullResync,
                }
              } else {
                for (const col of cols) existing.collections.add(col)
                existing.fullResyncRequired = existing.fullResyncRequired || fullResync
                existing.latestSeq = fullResync ? effectiveSeq : Math.max(existing.latestSeq, effectiveSeq)
              }
            }
          } else if (Date.now() - startedAt < 500) {
            // Prevent tight polling if upstream returns an immediate non-change response
            await sleepAbortable(1_500)
          }
        } catch {
          if (cancelled || controller.signal.aborted) break
          consecutiveErrors += 1
          const backoffMs = Math.min(10_000, 1_000 * (2 ** Math.min(consecutiveErrors - 1, 3)))
          await sleepAbortable(backoffMs)
        }
      }
    }

    void runLoop()
    return () => {
      cancelled = true
      controller.abort()
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer)
        retryTimer = undefined
      }
    }
  }, [activeSession.sessionId, activeSession.extensionId, activeSession.grantsConfirmed, hasStoragePrivateGrant])

  const declaresNotification = activeSession.permissions.some((p) => p.scope === 'notification:send')
  const declaresActivityWrite = activeSession.permissions.some((p) => p.scope === 'activity:write')
  const isPublishedMiniApp = PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)

  const loadNotificationRules = useCallback(async () => {
    if (!declaresNotification || !isPublishedMiniApp) return
    const callSessionId = activeSessionIdRef.current
    const requestSeq = ++rulesRequestSeqRef.current
    rulesAbortRef.current?.abort()
    const controller = new AbortController()
    rulesAbortRef.current = controller
    setRulesLoading(true)
    setRulesError('')
    try {
      const result = await callArkme<ArkmeMiniAppNotificationRulesResult>(
        'miniapps.notifications.rules.list',
        { extensionId: activeSession.extensionId },
        controller.signal,
      )
      if (
        controller.signal.aborted ||
        rulesRequestSeqRef.current !== requestSeq ||
        activeSessionIdRef.current !== callSessionId
      ) {
        return
      }
      setRulesData(result)
    } catch (err) {
      if (
        controller.signal.aborted ||
        rulesRequestSeqRef.current !== requestSeq ||
        activeSessionIdRef.current !== callSessionId
      ) {
        return
      }
      setRulesError(err instanceof Error ? err.message : tr('无法加载提醒规则'))
    } finally {
      if (
        rulesRequestSeqRef.current === requestSeq &&
        activeSessionIdRef.current === callSessionId
      ) {
        if (rulesAbortRef.current === controller) {
          rulesAbortRef.current = null
        }
        setRulesLoading(false)
      }
    }
  }, [activeSession.extensionId, declaresNotification, isPublishedMiniApp])

  useEffect(() => {
    if (settingsOpen && declaresNotification && isPublishedMiniApp) {
      void loadNotificationRules()
    }
    return () => {
      rulesRequestSeqRef.current += 1
      rulesAbortRef.current?.abort()
      rulesAbortRef.current = null
    }
  }, [settingsOpen, declaresNotification, isPublishedMiniApp, loadNotificationRules])

  const handleTogglePermissionInSettings = async (scope: string, enabled: boolean) => {
    const callSessionId = activeSessionIdRef.current
    setGrantError('')
    setGrantBusy(true)
    try {
      const updated = await callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.grant', {
        sessionId: callSessionId,
        toggle: { scope, enabled },
      })
      if (activeSessionIdRef.current !== callSessionId) return
      setActiveSession(updated)
      setSelectedGrants(buildInitialSelectedGrants(updated))
      postReplyToIframe({
        v: 1,
        type: 'capabilities',
        source: 'host',
        target: 'web',
        method: 'capabilities.changed',
        params: {
          granted_permissions: updated.grantedPermissions.map((g) => g.scope),
          grants: updated.grantedPermissions,
        },
      }, callSessionId)
      if (scope === 'notification:send' && isPublishedMiniApp) {
        void loadNotificationRules()
      }
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return
      setGrantError(err instanceof Error ? err.message : tr('权限更新失败'))
    } finally {
      if (activeSessionIdRef.current === callSessionId) {
        setGrantBusy(false)
      }
    }
  }

  const handleToggleRule = async (rule: ArkmeMiniAppNotificationRule, enabled: boolean) => {
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated') return
    const callSessionId = activeSessionIdRef.current
    setRuleBusyKey(rule.ruleKey)
    setRulesError('')
    try {
      await callArkme('miniapps.notifications.rules.toggle', {
        accountKey: `${auth.environment}:${auth.userId}`,
        extensionId: rule.extensionId,
        installationId: rule.installationId,
        ruleKey: rule.ruleKey,
        enabled,
      })
      if (activeSessionIdRef.current !== callSessionId) return
      await loadNotificationRules()
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return
      setRulesError(err instanceof Error ? err.message : tr('切换提醒规则失败'))
    } finally {
      if (activeSessionIdRef.current === callSessionId) {
        setRuleBusyKey(undefined)
      }
    }
  }

  const handleDeleteRule = async (rule: ArkmeMiniAppNotificationRule) => {
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated') return
    const callSessionId = activeSessionIdRef.current
    setRuleBusyKey(rule.ruleKey)
    setRulesError('')
    try {
      await callArkme('miniapps.notifications.rules.delete', {
        accountKey: `${auth.environment}:${auth.userId}`,
        extensionId: rule.extensionId,
        installationId: rule.installationId,
        ruleKey: rule.ruleKey,
      })
      if (activeSessionIdRef.current !== callSessionId) return
      await loadNotificationRules()
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return
      setRulesError(err instanceof Error ? err.message : tr('删除提醒规则失败'))
    } finally {
      if (activeSessionIdRef.current === callSessionId) {
        setRuleBusyKey(undefined)
      }
    }
  }

  const handleConfirmGrants = async () => {
    const callSessionId = activeSessionIdRef.current
    setGrantError('')
    setGrantBusy(true)
    try {
      const currentByScope = new Map(activeSession.grantedPermissions.map((g) => [g.scope, g]))
      const grants: DesktopMiniAppGrantInput[] = activeSession.permissions
        .filter((p) => p.required || selectedGrants[p.scope]?.enabled === true)
        .map((p) => {
          const existing = currentByScope.get(p.scope)
          const selectedRange = selectedGrants[p.scope]?.range
          if (
            selectedRange === 'topics' &&
            existing?.range === 'topics' &&
            Array.isArray(existing.allowed_topic_uids) &&
            existing.allowed_topic_uids.length > 0
          ) {
            return { scope: p.scope, range: 'topics' as const, allowed_topic_uids: [...existing.allowed_topic_uids] }
          }
          return {
            scope: p.scope,
            range: p.scope === 'person:read' || p.scope === 'notification:send' || p.scope === 'activity:write' || selectedRange === 'all' ? 'all' : 'created_by_app',
          }
        })
      const updated = await callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.grant', {
        sessionId: callSessionId,
        grants,
        ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
      })
      if (activeSessionIdRef.current !== callSessionId) return
      setActiveSession(updated)
      setSelectedGrants(buildInitialSelectedGrants(updated))
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return
      setGrantError(err instanceof Error ? err.message : '权限授权保存失败')
    } finally {
      if (activeSessionIdRef.current === callSessionId) {
        setGrantBusy(false)
      }
    }
  }

  const handleRejectConfirmation = () => {
    if (!pendingConfirm) return
    const { prompt, envelope, method, startedAt } = pendingConfirm
    const callSessionId = activeSessionIdRef.current
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    if (prompt.kind === 'notification_permission') {
      void callArkme('miniapps.desktop.notification-decline', {
        sessionId: callSessionId,
        confirmationToken: prompt.token,
      }).catch(() => undefined).finally(() => {
        pushDiag({ method, ok: true, durationMs: Math.max(0, Date.now() - startedAt) })
        if (typeof envelope.id === 'string') {
          postReplyToIframe({
            v: 1,
            type: 'response',
            id: envelope.id,
            source: 'host',
            target: 'web',
            method,
            result: {
              ok: true,
              data: { granted: false, status: 'denied', system_push_enabled: true },
              error: null,
              meta: {},
            },
          }, callSessionId)
        }
      })
      return
    }
    pushDiag({ method, ok: false, code: 'confirmation_rejected', message: '用户已取消高危操作', durationMs: Math.max(0, Date.now() - startedAt) })
    if (typeof envelope.id === 'string') {
      postReplyToIframe({
        v: 1,
        type: 'response',
        id: envelope.id,
        source: 'host',
        target: 'web',
        method,
        result: { ok: false, data: null, error: { code: 'confirmation_rejected', message: '用户已取消该操作' }, meta: {} },
      })
    }
  }

  const handleApproveConfirmation = async () => {
    if (!pendingConfirm) return
    const current = pendingConfirm
    const callSessionId = activeSessionIdRef.current
    const callGen = bridgeGenRef.current
    setConfirmBusy(true)
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    try {
      await executeHostBridge(current.envelope, current.method, current.startedAt, current.prompt.token)
    } finally {
      if (activeSessionIdRef.current === callSessionId && bridgeGenRef.current === callGen) {
        setConfirmBusy(false)
      }
    }
  }

  const needsConsent = !activeSession.grantsConfirmed && activeSession.permissions.length > 0
  const failCount = diagEntries.filter((e) => !e.ok).length
  const iframeSrc = `${activeSession.previewUrl}${activeSession.previewUrl.includes('?') ? '&' : '?'}r=${reloadSeq}`

  const modal = (
    <div
      style={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pendingConfirm) onClose()
      }}
    >
      <section
        style={styles.shell}
        role="dialog"
        aria-modal="true"
        aria-label={tr('移动端小程序桌面体验')}
        data-miniapp-player="desktop"
      >
        <header style={styles.header}>
          <div style={styles.titleGroup}>
            <div style={styles.titleRow}>
              {backVisible && <button type="button" aria-label={tr('返回')} disabled={nativeModalBusy} style={{ ...styles.actionBtn, minWidth: 44, minHeight: 44 }} onClick={() => postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'nav.back', payload: { source: 'button' } }, activeSessionIdRef.current)}>‹ {tr('返回')}</button>}
              <h3 style={styles.title}>{title}</h3>
              <span style={styles.scopePill}>{tr('移动端小程序')}</span>
            </div>
            <div style={styles.subMeta}>
              v{activeSession.version} · {activeSession.sourceKind === 'local' ? tr('独立源本地体验') : tr('独立源云端体验')}
            </div>
          </div>
          {!needsConsent && (
            <button
              type="button"
              data-miniapp-settings-toggle="true"
              disabled={nativeModalBusy}
              style={{
                ...styles.actionBtn,
                ...(settingsOpen ? { borderColor: arkmeTheme.accent, color: arkmeTheme.accent } : {}),
              }}
              onClick={() => setSettingsOpen((open) => !open)}
              title={tr('管理权限与提醒规则')}
            >
              {settingsOpen ? tr('返回') : tr('权限设置')}
            </button>
          )}
          {!needsConsent && activeSession.display?.pull_to_refresh === true && activeSession.display?.immersive !== true && activeSession.display?.orientation !== 'landscape' && <button type="button" style={styles.actionBtn} disabled={nativeModalBusy || pullRefreshing || !iframeReadyRef.current} onClick={() => {
            setPullRefreshing(true)
            postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'ui.pullRefresh', payload: {} })
          }}>{pullRefreshing ? tr('刷新中…') : tr('模拟下拉刷新')}</button>}
          {!needsConsent && (
            <button
              type="button"
              style={styles.actionBtn}
              onClick={() => {
                iframeReadyRef.current = false
                setPendingConfirm(undefined)
                pendingConfirmRef.current = undefined
                setConfirmBusy(false)
                setReloadSeq((n) => n + 1)
              }}
              title={tr('重新加载小程序')}
            >
              {tr('刷新')}
            </button>
          )}
          {shareUrl && (
            <button
              type="button"
              style={styles.actionBtn}
              onClick={() => {
                void navigator.clipboard?.writeText(shareUrl).then(() => {
                  setCopiedNotice(true)
                  window.setTimeout(() => setCopiedNotice(false), 1800)
                })
              }}
            >
              {copiedNotice ? tr('已复制') : tr('复制链接')}
            </button>
          )}
          <ArkmeCloseButton
            type="button"
            aria-label={tr('关闭小程序体验')}
            onClick={onClose}
          />
        </header>

        {needsConsent ? (
          <>
            <div style={styles.consentPane} data-miniapp-consent="true">
              <div>
                <div style={{ fontSize: 15, fontWeight: 650, color: arkmeTheme.text }}>{tr('启动前权限确认')}</div>
                <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 4, lineHeight: '18px' }}>
                  {tr('「{v0}」申请以下权限。小程序在独立沙箱中运行，仅能访问你明确同意的权限范围；删除和批量修改操作每次仍会弹出确认。', { v0: activeSession.name })}
                </div>
              </div>
              {grantError !== '' && (
                <div role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(229,72,77,0.1)', color: arkmeTheme.danger, fontSize: 12 }}>
                  {grantError}
                </div>
              )}
              {activeSession.permissions.some((p) => p.required) && (
                <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.caption }}>{tr('必需权限')}</div>
              )}
              {activeSession.permissions.filter((p) => p.required).map((perm) => {
                const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
                const existingGrant = activeSession.grantedPermissions.find((g) => g.scope === perm.scope)
                const existingTopicCount = existingGrant?.range === 'topics' && Array.isArray(existingGrant.allowed_topic_uids) ? existingGrant.allowed_topic_uids.length : 0
                const state = selectedGrants[perm.scope] ?? { enabled: true, range: 'created_by_app' as const }
                const supportsRangeChoice = perm.scope.startsWith('arrangement:') || perm.scope.startsWith('record:') || existingTopicCount > 0
                return (
                  <div key={perm.scope} style={styles.consentCard}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.text }}>
                        <input type="checkbox" checked disabled />
                        <span>{info.title}</span>
                      </label>
                      <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('必需')}</span>
                    </div>
                    {perm.reason && (
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
                    )}
                    {supportsRangeChoice && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 22, marginTop: 2 }}>
                        <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('数据范围：')}</span>
                        <select
                          data-miniapp-range-scope={perm.scope}
                          value={state.range}
                          onChange={(e) => {
                            const nextRange = e.target.value === 'all' ? 'all' : e.target.value === 'topics' ? 'topics' : 'created_by_app'
                            setSelectedGrants((prev) => ({
                              ...prev,
                              [perm.scope]: { ...state, range: nextRange },
                            }))
                          }}
                          style={{
                            fontSize: 11, padding: '2px 6px', borderRadius: 6,
                            border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text,
                          }}
                        >
                          {existingTopicCount > 0 && (
                            <option value="topics">{tr('指定主题（{v0} 个）', { v0: String(existingTopicCount) })}</option>
                          )}
                          <option value="created_by_app">{tr('仅本小程序创建')}</option>
                          <option value="all">{tr('全部（不含私密）')}</option>
                        </select>
                      </div>
                    )}
                  </div>
                )
              })}
              {activeSession.permissions.some((p) => !p.required) && (
                <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.caption, marginTop: 4 }}>
                  {activeSession.permissions.some((p) => !p.required && p.scope === 'activity:write')
                    && (isActivityWriteDefaultEnabled(activeSession) || activeSession.grantedPermissions.some((g) => g.scope === 'activity:write'))
                    ? tr('可选权限（可按需勾选，随时在设置中关闭）')
                    : tr('可选权限（默认关闭，按需开启）')}
                </div>
              )}
              {activeSession.permissions.filter((p) => !p.required).map((perm) => {
                const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
                const existingGrant = activeSession.grantedPermissions.find((g) => g.scope === perm.scope)
                const existingTopicCount = existingGrant?.range === 'topics' && Array.isArray(existingGrant.allowed_topic_uids) ? existingGrant.allowed_topic_uids.length : 0
                const state = selectedGrants[perm.scope] ?? {
                  enabled: existingGrant !== undefined || (perm.scope === 'activity:write' && isActivityWriteDefaultEnabled(activeSession)),
                  range: perm.scope === 'notification:send' || perm.scope === 'activity:write' ? 'all' as const : 'created_by_app' as const,
                }
                const supportsRangeChoice = perm.scope.startsWith('arrangement:') || perm.scope.startsWith('record:') || existingTopicCount > 0
                return (
                  <div key={perm.scope} style={styles.consentCard}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.text }}>
                        <input
                          type="checkbox"
                          data-miniapp-optional-scope={perm.scope}
                          checked={state.enabled}
                          onChange={(e) => {
                            const checked = e.target.checked
                            setSelectedGrants((prev) => ({
                              ...prev,
                              [perm.scope]: { ...state, enabled: checked },
                            }))
                          }}
                        />
                        <span>{info.title}</span>
                      </label>
                      <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('可选')}</span>
                    </div>
                    {perm.reason && (
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
                    )}
                    {info.disclosure && (
                      <div style={{ fontSize: 11, color: arkmeTheme.caption, paddingLeft: 22, lineHeight: '16px' }}>{tr(info.disclosure)}</div>
                    )}
                    {supportsRangeChoice && state.enabled && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 22, marginTop: 2 }}>
                        <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('数据范围：')}</span>
                        <select
                          data-miniapp-range-scope={perm.scope}
                          value={state.range}
                          onChange={(e) => {
                            const nextRange = e.target.value === 'all' ? 'all' : e.target.value === 'topics' ? 'topics' : 'created_by_app'
                            setSelectedGrants((prev) => ({
                              ...prev,
                              [perm.scope]: { ...state, range: nextRange },
                            }))
                          }}
                          style={{
                            fontSize: 11, padding: '2px 6px', borderRadius: 6,
                            border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text,
                          }}
                        >
                          {existingTopicCount > 0 && (
                            <option value="topics">{tr('指定主题（{v0} 个）', { v0: String(existingTopicCount) })}</option>
                          )}
                          <option value="created_by_app">{tr('仅本小程序创建')}</option>
                          <option value="all">{tr('全部（不含私密）')}</option>
                        </select>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div style={styles.consentFooter}>
              <button
                type="button"
                onClick={onClose}
                disabled={grantBusy}
                style={{
                  flex: 1, height: 36, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
                  background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                }}
              >
                {tr('拒绝并关闭')}
              </button>
              <button
                type="button"
                data-miniapp-consent-approve="true"
                onClick={() => { void handleConfirmGrants() }}
                disabled={grantBusy}
                style={{
                  flex: 1, height: 36, borderRadius: 10, border: 0,
                  background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction,
                  font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                }}
              >
                {grantBusy ? tr('授权中…') : tr('同意授权并启动')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={styles.viewportWrap}>
              <iframe
                ref={iframeRef}
                key={`${activeSession.sessionId}-${reloadSeq}`}
                src={iframeSrc}
                title={title}
                style={styles.iframe}
                sandbox="allow-scripts allow-forms allow-downloads"
              />
              {toast !== '' && <div style={styles.toast} role="status">{toast}</div>}
              {settingsOpen && (
                <div
                  data-miniapp-settings-panel="true"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    background: arkmeTheme.base,
                    overflowY: 'auto',
                    padding: '16px 16px 20px',
                    gap: 12,
                  }}
                >
                  <div style={{ fontSize: 14, fontWeight: 650, color: arkmeTheme.text }}>{tr('权限与通知设置')}</div>
                  {grantError !== '' && (
                    <div role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(229,72,77,0.1)', color: arkmeTheme.danger, fontSize: 12 }}>
                      {grantError}
                    </div>
                  )}
                  {activeSession.permissions.map((perm) => {
                    const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
                    const granted = activeSession.grantedPermissions.some((g) => g.scope === perm.scope)
                    return (
                      <div key={perm.scope} style={styles.consentCard}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: arkmeTheme.text }}>
                            <input
                              type="checkbox"
                              data-miniapp-settings-scope={perm.scope}
                              checked={granted}
                              disabled={perm.required || grantBusy}
                              onChange={(e) => { void handleTogglePermissionInSettings(perm.scope, e.target.checked) }}
                            />
                            <span>{info.title}</span>
                          </label>
                          <span style={{ fontSize: 11, color: granted ? '#16A34A' : arkmeTheme.caption }}>
                            {perm.required ? tr('必需') : granted ? tr('已开启') : tr('已关闭')}
                          </span>
                        </div>
                        {perm.reason && (
                          <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
                        )}
                        {info.disclosure && (
                          <div style={{ fontSize: 11, color: arkmeTheme.caption, paddingLeft: 22, lineHeight: '16px' }}>{tr(info.disclosure)}</div>
                        )}
                      </div>
                    )
                  })}
                  {!declaresActivityWrite && (
                    <div
                      data-miniapp-capability-unadapted="activity_semantic_v1"
                      style={{
                        ...styles.consentCard,
                        opacity: 0.78,
                        background: arkmeTheme.subtle,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.secondary }}>
                          {tr('记录应用内活动足迹')}
                        </span>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            padding: '1px 7px',
                            borderRadius: 999,
                            background: arkmeTheme.layer2,
                            border: `1px solid ${arkmeTheme.borderSoft}`,
                            fontSize: 10,
                            lineHeight: '16px',
                            fontWeight: 500,
                            color: arkmeTheme.caption,
                          }}
                        >
                          {tr('暂未适配')}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: arkmeTheme.caption, lineHeight: '16px' }}>
                        {tr('当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长')}
                      </div>
                    </div>
                  )}
                  {activeSession.platformCapabilities && activeSession.platformCapabilities.length > 0 && (
                    <div style={{ ...styles.consentCard, gap: 8 }} data-miniapp-platform-capabilities="true">
                      <div style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>
                        {tr('平台能力支持')}
                      </div>
                      {activeSession.platformCapabilities.map((cap) => {
                        const supported = cap.status === 'supported'
                        return (
                          <div
                            key={cap.capability_id}
                            data-miniapp-platform-capability={cap.capability_id}
                            data-miniapp-platform-capability-status={cap.status}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                              padding: '6px 8px',
                              borderRadius: 8,
                              background: arkmeTheme.base,
                              border: `1px solid ${arkmeTheme.borderSoft}`,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              <span style={{ fontSize: 12, fontWeight: 600, color: supported ? arkmeTheme.text : arkmeTheme.secondary }}>
                                {cap.title}
                              </span>
                              <span style={{ fontSize: 11, fontWeight: 500, color: supported ? '#16A34A' : arkmeTheme.caption }}>
                                {supported ? `✓ ${tr('已支持')}` : `○ ${tr('暂未适配')}`}
                              </span>
                            </div>
                            {!supported && cap.user_missing_hint && (
                              <div style={{ fontSize: 11, color: arkmeTheme.caption, lineHeight: '16px' }}>
                                {cap.user_missing_hint}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {declaresNotification && (
                    <div style={{ ...styles.consentCard, gap: 8 }} data-miniapp-notification-rules="true">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>{tr('通知提醒规则')}</span>
                        {rulesData && (
                          <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                            {tr('今日已发 {v0}/{v1} 条', { v0: String(rulesData.dailySentToday), v1: String(rulesData.dailyQuota) })}
                          </span>
                        )}
                      </div>
                      {!isPublishedMiniApp ? (
                        <div style={{ fontSize: 12, color: arkmeTheme.caption }}>
                          {tr('本地未上架预览模式的提醒规则仅保存在当前会话内存；私有上架后可跨端管理云端提醒规则。')}
                        </div>
                      ) : rulesLoading && !rulesData ? (
                        <div style={{ fontSize: 12, color: arkmeTheme.caption }}>{tr('正在加载提醒规则…')}</div>
                      ) : rulesError !== '' ? (
                        <div style={{ fontSize: 12, color: arkmeTheme.danger }}>
                          {rulesError}{' '}
                          <button type="button" style={styles.actionBtn} onClick={() => { void loadNotificationRules() }}>{tr('重试')}</button>
                        </div>
                      ) : !rulesData || rulesData.rules.length === 0 ? (
                        <div style={{ fontSize: 12, color: arkmeTheme.caption }}>{tr('暂无云端定时提醒规则')}</div>
                      ) : (
                        rulesData.rules.map((rule) => (
                          <div
                            key={`${rule.installationId}:${rule.ruleKey}`}
                            data-miniapp-rule-key={rule.ruleKey}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 10,
                              border: `1px solid ${arkmeTheme.borderSoft}`,
                              background: arkmeTheme.base,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              <strong style={{ fontSize: 12, color: arkmeTheme.text }}>{rule.title}</strong>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <button
                                  type="button"
                                  disabled={ruleBusyKey === rule.ruleKey}
                                  style={styles.actionBtn}
                                  onClick={() => { void handleToggleRule(rule, !rule.enabled) }}
                                >
                                  {rule.enabled ? tr('暂停') : tr('开启')}
                                </button>
                                <button
                                  type="button"
                                  disabled={ruleBusyKey === rule.ruleKey}
                                  style={{ ...styles.actionBtn, color: arkmeTheme.danger }}
                                  onClick={() => { void handleDeleteRule(rule) }}
                                >
                                  {tr('删除')}
                                </button>
                              </div>
                            </div>
                            <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                              {formatRuleScheduleSummary(rule)}
                              {rule.enabled && rule.nextFireAtMillis > 0 ? ` · ${tr('下次提醒')}：${formatNextFireLabel(rule.nextFireAtMillis)}` : !rule.enabled ? ` · ${tr('已暂停')}` : ''}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
              {pendingConfirm && (
                <div style={styles.confirmOverlay} data-miniapp-confirm="true">
                  <div style={styles.confirmDialog} role="alertdialog" aria-modal="true">
                    <div style={{ fontSize: 15, fontWeight: 650, color: pendingConfirm.prompt.isDestructive ? arkmeTheme.danger : arkmeTheme.text }}>
                      {pendingConfirm.prompt.title}
                    </div>
                    <div style={{ fontSize: 13, lineHeight: '19px', color: arkmeTheme.secondary }}>
                      {pendingConfirm.prompt.summary}
                    </div>
                    <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                      <button
                        type="button"
                        onClick={handleRejectConfirmation}
                        disabled={confirmBusy}
                        style={{
                          flex: 1, height: 34, borderRadius: 9, border: `1px solid ${arkmeTheme.borderSoft}`,
                          background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        {pendingConfirm.prompt.kind === 'notification_permission' ? tr('暂不开启') : tr('取消')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { void handleApproveConfirmation() }}
                        disabled={confirmBusy}
                        style={{
                          flex: 1, height: 34, borderRadius: 9, border: 0,
                          background: pendingConfirm.prompt.isDestructive ? arkmeTheme.danger : arkmeTheme.primaryAction,
                          color: '#FFFFFF', font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        {confirmBusy
                          ? tr('执行中…')
                          : pendingConfirm.prompt.kind === 'notification_permission'
                            ? tr('允许通知')
                            : tr('确认执行')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <footer style={styles.diagFooter}>
              <div
                style={styles.diagHeader}
                onClick={() => setDiagOpen((open) => !open)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setDiagOpen((o) => !o) }}
              >
                <span>
                  {tr('接口诊断')} · {diagEntries.length} {tr('次调用')}
                  {failCount > 0 && (
                    <span style={{ color: arkmeTheme.danger, fontWeight: 600, marginLeft: 6 }}>
                      {failCount} {tr('个失败')}
                    </span>
                  )}
                </span>
                <span>{diagOpen ? tr('收起') : tr('展开')}</span>
              </div>
              {diagOpen && (
                <div style={styles.diagList}>
                  {diagEntries.length === 0 ? (
                    <div style={{ color: arkmeTheme.caption }}>{tr('暂无 window.mp.* 接口调用记录')}</div>
                  ) : (
                    diagEntries.map((item) => (
                      <div key={item.id} style={styles.diagRow}>
                        <span style={{
                          flex: 'none',
                          fontWeight: 700,
                          color: item.ok ? '#16A34A' : arkmeTheme.danger,
                        }}>
                          {item.ok ? 'OK' : 'ERR'}
                        </span>
                        <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-all' }}>
                          {item.method}
                          {!item.ok && item.code ? ` [${item.code}]` : ''}
                          {!item.ok && item.message ? ` ${item.message}` : ''}
                        </span>
                        <span style={{ flex: 'none', color: arkmeTheme.caption }}>{item.durationMs}ms</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </footer>
          </>
        )}
      </section>
    </div>
  )

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
