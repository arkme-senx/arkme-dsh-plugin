// PARITY_SPEC: docs/feature-parity/miniapp-ai-pipelines-v2.md (跨端对齐必读：Stage 4 SDK、静态校验与桌面预览授权契约)
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { arkmeTheme } from './arkme-theme.js'
import { callArkme } from './api.js'
import { tr } from './locale.js'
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

const SCOPE_LABELS: Record<string, { title: string; highRisk?: boolean }> = {
  'storage:private': { title: '小程序私有存储' },
  'arrangement:read': { title: '读取安排' },
  'arrangement:write': { title: '创建或修改安排' },
  'arrangement:delete': { title: '删除安排（高危）', highRisk: true },
  'ai:complete': { title: '调用托管 AI 文本生成能力' },
  'ai:embed': { title: '调用托管 AI 向量嵌入能力' },
  'ai:multimodal': { title: '调用托管 AI 多模态理解能力' },
  'ai:media_gen': { title: '调用托管 AI 媒体生成能力' },
  'pipeline:run': { title: '运行声明式后台增量管线（高敏）', highRisk: true },
  'topic:read': { title: '读取个人主题列表' },
  'record:read': { title: '读取快记内容' },
  'record:write': { title: '创建快记内容' },
  'person:read': { title: '解析可见联系人展示名' },
  'recording:read': { title: '读取个人录音与转写（高敏）', highRisk: true },
  'call:read': { title: '读取个人通话记录与转写（高敏）', highRisk: true },
  'chat:read': { title: '只读访问指定聊天消息（高敏）', highRisk: true },
  'media:pick': { title: '选择本地图片或短视频' },
  'media:camera': { title: '使用相机拍照或扫码' },
  'media:microphone': { title: '录制语音' },
}

const ALL_ONLY_CLIENT_SCOPES = new Set([
  'person:read',
  'recording:read',
  'call:read',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
])

const VALID_CLIENT_CHAT_RANGES = new Set<DesktopMiniAppGrantInput['range']>([
  'selected_chats',
  'direct_only',
  'group_only',
  'all',
])

const MAX_SELECTED_CHAT_SESSION_UIDS = 200

interface SelectedGrantState {
  enabled: boolean
  range: DesktopMiniAppGrantInput['range']
  chatSessionUidsText: string
}

function parseChatSessionUids(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of raw.split(/[\s,，;；]+/)) {
    const trimmed = token.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function resolveChatDefaultRange(rawRange: string | undefined): DesktopMiniAppGrantInput['range'] {
  if (rawRange && VALID_CLIENT_CHAT_RANGES.has(rawRange as DesktopMiniAppGrantInput['range'])) {
    return rawRange as DesktopMiniAppGrantInput['range']
  }
  return 'selected_chats'
}

function buildInitialSelectedGrants(session: DesktopMiniAppSessionSummary): Record<string, SelectedGrantState> {
  const existingByScope = new Map(session.grantedPermissions.map((g) => [g.scope, g]))
  const init: Record<string, SelectedGrantState> = {}
  for (const p of session.permissions) {
    const existing = existingByScope.get(p.scope)
    const range: DesktopMiniAppGrantInput['range'] = ALL_ONLY_CLIENT_SCOPES.has(p.scope)
      ? 'all'
      : p.scope === 'chat:read'
        ? resolveChatDefaultRange(existing?.range ?? p.default_range)
        : (existing?.range === 'all' || p.default_range === 'all' ? 'all' : 'created_by_app')
    init[p.scope] = {
      enabled: p.required || existing !== undefined,
      range,
      chatSessionUidsText: existing?.allowed_chat_session_uids?.join('\n') ?? '',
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
  const [toast, setToast] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagEntries, setDiagEntries] = useState<MiniAppDiagEntry[]>([])
  const [copiedNotice, setCopiedNotice] = useState(false)
  const [grantBusy, setGrantBusy] = useState(false)
  const [grantError, setGrantError] = useState('')
  const [selectedGrants, setSelectedGrants] = useState<Record<string, SelectedGrantState>>(() =>
    buildInitialSelectedGrants(session),
  )
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState>()
  const pendingConfirmRef = useRef<PendingConfirmState | undefined>(undefined)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const toastTimerRef = useRef<number | undefined>(undefined)
  const diagSeqRef = useRef(0)
  const activeSessionIdRef = useRef<string>(session.sessionId)
  const bridgeGenRef = useRef<number>(0)
  const bridgeAbortRef = useRef<AbortController | null>(null)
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
    if (switchedSession) {
      setDiagEntries([])
      setPendingConfirm(undefined)
      pendingConfirmRef.current = undefined
      setConfirmBusy(false)
      setGrantError('')
      setGrantBusy(false)
      iframeReadyRef.current = false
      pendingCollectionNoticeRef.current = null
      lastKnownCollectionSeqRef.current = 0
      observedCollectionSessionIdRef.current = session.sessionId
    }
    setSelectedGrants(buildInitialSelectedGrants(session))
  }, [session])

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
    const callGen = bridgeGenRef.current
    const signal = bridgeAbortRef.current?.signal
    try {
      const res = await callArkme<DesktopMiniAppBridgeCallResult>(
        'miniapps.desktop.bridge',
        {
          sessionId: callSessionId,
          envelope,
          ...(confirmationToken ? { confirmationToken } : {}),
        },
        signal,
      )
      if (bridgeGenRef.current !== callGen || activeSessionIdRef.current !== callSessionId) {
        return
      }
      if (res.requiresConfirmation && res.confirmation) {
        if (pendingConfirmRef.current !== undefined) {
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
        if (method === 'mp.ui.setTitle' && typeof params.title === 'string' && params.title.trim() !== '') {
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
        } else if (method === 'mp.ui.openEvidence') {
          const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
          const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
          const subAnchor = typeof params.sub_anchor === 'string' && params.sub_anchor.trim() !== '' ? `#${params.sub_anchor.trim()}` : ''
          showToast(`桌面预览证据回跳：${kind}/${uid}${subAnchor}（移动端将直达原记录）`)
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

  const handleConfirmGrants = async () => {
    const callSessionId = activeSessionIdRef.current
    setGrantError('')
    const grants: DesktopMiniAppGrantInput[] = []
    for (const p of activeSession.permissions) {
      const entry = selectedGrants[p.scope]
      if (!p.required && entry?.enabled !== true) continue
      if (ALL_ONLY_CLIENT_SCOPES.has(p.scope)) {
        grants.push({ scope: p.scope, range: 'all' })
        continue
      }
      if (p.scope === 'chat:read') {
        const chatRange = resolveChatDefaultRange(entry?.range ?? p.default_range)
        if (chatRange === 'selected_chats') {
          const uids = parseChatSessionUids(entry?.chatSessionUidsText ?? '')
          if (uids.length === 0) {
            setGrantError(tr('聊天范围选择「仅选定会话」时，请至少指定 1 个聊天会话 UID（或手动切换为仅单聊 / 仅群聊 / 全部可见会话）'))
            return
          }
          if (uids.length > MAX_SELECTED_CHAT_SESSION_UIDS) {
            setGrantError(tr('「仅选定会话」最多允许指定 {v0} 个聊天会话 UID', { v0: String(MAX_SELECTED_CHAT_SESSION_UIDS) }))
            return
          }
          grants.push({ scope: p.scope, range: 'selected_chats', allowed_chat_session_uids: uids })
        } else {
          grants.push({ scope: p.scope, range: chatRange })
        }
        continue
      }
      grants.push({
        scope: p.scope,
        range: entry?.range === 'all' ? 'all' : 'created_by_app',
      })
    }

    setGrantBusy(true)
    try {
      const updated = await callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.grant', {
        sessionId: callSessionId,
        grants,
      })
      if (activeSessionIdRef.current !== callSessionId) return
      setActiveSession(updated)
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
    const { envelope, method, startedAt } = pendingConfirm
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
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
              {activeSession.permissions.map((perm) => {
                const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
                const state: SelectedGrantState = selectedGrants[perm.scope] ?? {
                  enabled: perm.required,
                  range: perm.scope === 'chat:read' ? resolveChatDefaultRange(perm.default_range) : 'created_by_app',
                  chatSessionUidsText: '',
                }
                const supportsRangeChoice = perm.scope.startsWith('arrangement:') || perm.scope.startsWith('record:')
                const supportsChatRangeChoice = perm.scope === 'chat:read'
                const parsedChatUids = supportsChatRangeChoice && state.range === 'selected_chats'
                  ? parseChatSessionUids(state.chatSessionUidsText)
                  : []
                return (
                  <div key={perm.scope} style={styles.consentCard}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.text }}>
                        <input
                          type="checkbox"
                          checked={perm.required ? true : state.enabled}
                          disabled={perm.required}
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
                      <span style={{ fontSize: 11, color: arkmeTheme.caption }}>
                        {perm.required ? tr('必需') : tr('可选')}
                      </span>
                    </div>
                    {perm.reason && (
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
                    )}
                    {supportsRangeChoice && (perm.required || state.enabled) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 22, marginTop: 2 }}>
                        <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('数据范围：')}</span>
                        <select
                          value={state.range}
                          onChange={(e) => {
                            const nextRange = e.target.value === 'all' ? 'all' : 'created_by_app'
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
                          <option value="created_by_app">{tr('仅本小程序创建')}</option>
                          <option value="all">{tr('全部（不含私密）')}</option>
                        </select>
                      </div>
                    )}
                    {supportsChatRangeChoice && (perm.required || state.enabled) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 22, marginTop: 2 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('聊天范围：')}</span>
                          <select
                            data-miniapp-chat-range="true"
                            value={state.range}
                            onChange={(e) => {
                              const nextRange = resolveChatDefaultRange(e.target.value)
                              setGrantError('')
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
                            <option value="selected_chats">{tr('仅选定会话')}</option>
                            <option value="direct_only">{tr('仅单聊')}</option>
                            <option value="group_only">{tr('仅群聊')}</option>
                            <option value="all">{tr('全部可见会话')}</option>
                          </select>
                        </div>
                        {state.range === 'selected_chats' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <textarea
                              data-miniapp-chat-sessions="true"
                              rows={2}
                              value={state.chatSessionUidsText}
                              placeholder={tr('输入允许访问的会话 UID（逗号或换行分隔，至少 1 个）')}
                              onChange={(e) => {
                                const val = e.target.value
                                setGrantError('')
                                setSelectedGrants((prev) => ({
                                  ...prev,
                                  [perm.scope]: { ...state, chatSessionUidsText: val },
                                }))
                              }}
                              style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                fontSize: 11,
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                padding: '6px 8px',
                                borderRadius: 6,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                resize: 'vertical',
                              }}
                            />
                            <div style={{ fontSize: 11, color: arkmeTheme.caption }}>
                              {parsedChatUids.length > 0
                                ? tr('已指定 {v0} 个会话 UID', { v0: String(parsedChatUids.length) })
                                : tr('仅可访问此处明确列出的会话；如需放宽请手动切换上方范围')}
                            </div>
                          </div>
                        )}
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
                        {tr('取消')}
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
                        {confirmBusy ? tr('执行中…') : tr('确认执行')}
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
