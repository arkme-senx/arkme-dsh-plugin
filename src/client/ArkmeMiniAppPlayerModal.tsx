import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'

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

export function ArkmeMiniAppPlayerModal({ session, shareUrl, onClose }: ArkmeMiniAppPlayerModalProps) {
  const [title, setTitle] = useState(session.name)
  const [toast, setToast] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagEntries, setDiagEntries] = useState<MiniAppDiagEntry[]>([])
  const [copiedNotice, setCopiedNotice] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const toastTimerRef = useRef<number | undefined>(undefined)
  const diagSeqRef = useRef(0)

  const showToast = (message: string) => {
    setToast(message)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast('') }, 2400)
  }

  useEffect(() => {
    setTitle(session.name)
    setDiagEntries([])
  }, [session.sessionId, session.name])

  useEffect(() => {
    const pushDiag = (entry: Omit<MiniAppDiagEntry, 'id' | 'at'>) => {
      diagSeqRef.current += 1
      const next: MiniAppDiagEntry = { ...entry, id: diagSeqRef.current, at: Date.now() }
      setDiagEntries((prev) => [next, ...prev].slice(0, 40))
      if (!next.ok) setDiagOpen(true)
    }

    const onMessage = (event: MessageEvent) => {
      // Sandboxed iframe has an opaque `null` origin (no allow-same-origin), so authenticate by exact Window identity.
      if (iframeRef.current?.contentWindow === null || event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.sessionId !== session.sessionId) return

      if (data.__arkme_miniapp_bridge_req__ === true) {
        const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
        const method = typeof envelope.method === 'string' ? envelope.method : (typeof envelope.type === 'string' ? envelope.type : 'unknown')
        const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now()
        const bridgeTarget = session.bridgePath || `/arkme/miniapp-preview/${session.sessionId}/__arkme_desktop_mp_bridge__`
        void fetch(bridgeTarget, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(envelope),
        })
          .then(async (res) => await res.json() as Record<string, unknown>)
          .then((reply) => {
            const result = reply && typeof reply.result === 'object' && reply.result !== null ? reply.result as Record<string, unknown> : undefined
            const ok = result?.ok !== false
            const err = result && typeof result.error === 'object' && result.error !== null ? result.error as Record<string, unknown> : undefined
            pushDiag({
              method,
              ok,
              ...(typeof err?.code === 'string' ? { code: err.code } : {}),
              ...(typeof err?.message === 'string' ? { message: err.message } : {}),
              durationMs: Math.max(0, Date.now() - startedAt),
            })
            iframeRef.current?.contentWindow?.postMessage(
              { __arkme_miniapp_bridge_res__: true, sessionId: session.sessionId, reply },
              '*',
            )
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : 'Desktop preview bridge request failed'
            pushDiag({ method, ok: false, code: 'upstream_unavailable', message, durationMs: Math.max(0, Date.now() - startedAt) })
            if (typeof envelope.id === 'string') {
              iframeRef.current?.contentWindow?.postMessage(
                {
                  __arkme_miniapp_bridge_res__: true,
                  sessionId: session.sessionId,
                  reply: {
                    v: 1,
                    type: 'response',
                    id: envelope.id,
                    source: 'host',
                    target: 'web',
                    method,
                    result: { ok: false, data: null, error: { code: 'upstream_unavailable', message }, meta: {} },
                  },
                },
                '*',
              )
            }
          })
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
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('message', onMessage)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('message', onMessage)
      document.removeEventListener('keydown', onKeyDown)
      if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    }
  }, [onClose, session.bridgePath, session.sessionId, shareUrl])

  const failCount = diagEntries.filter((e) => !e.ok).length
  const basePreview = session.previewPath || session.previewUrl
  const iframeSrc = `${basePreview}${basePreview.includes('?') ? '&' : '?'}r=${reloadSeq}`

  const modal = (
    <div
      style={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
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
              v{session.version} · {session.sourceKind === 'local' ? tr('桌面本地实时体验') : tr('桌面云端实时体验')}
            </div>
          </div>
          <button
            type="button"
            style={styles.actionBtn}
            onClick={() => { setReloadSeq((n) => n + 1) }}
            title={tr('重新加载小程序')}
          >
            {tr('刷新')}
          </button>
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

        <div style={styles.viewportWrap}>
          <iframe
            ref={iframeRef}
            key={`${session.sessionId}-${reloadSeq}`}
            src={iframeSrc}
            title={title}
            style={styles.iframe}
            sandbox="allow-scripts allow-forms allow-downloads"
          />
          {toast !== '' && <div style={styles.toast} role="status">{toast}</div>}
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
      </section>
    </div>
  )

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
