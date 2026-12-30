import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeDesktopNotifications } from './desktop-notification-runtime.js'
import { clearNavigationSelectedSource } from './navigation-cache.js'
import { arkmeNotificationActivation } from './notification-activation-store.js'
import { arkmeUi } from './ui-controller.js'
import { WorkspaceNavigationTrace, reportWorkspaceCrash } from './workspace-crash-diagnostics.js'

const CRASH_RECOVERY_STORAGE_KEY = 'arkme:workspace-crash-recovery:v1'
const CRASH_LOOP_WINDOW_MILLIS = 30_000
const CRASH_LOOP_THRESHOLD = 2

const fallbackContainerStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--dsw-alias-bg-base, #ffffff)',
  color: 'var(--dsw-alias-label-secondary, #5c6470)',
  fontSize: 14,
}

const errorCardStyle: CSSProperties = {
  width: 'min(420px, calc(100% - 32px))',
  padding: '24px 22px',
  borderRadius: 16,
  border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.10))',
  background: 'var(--dsw-alias-bg-layer-2, #f3f4f6)',
  color: 'var(--dsw-alias-label-primary, #17191c)',
  textAlign: 'center',
  boxSizing: 'border-box',
}

const errorButtonRowStyle: CSSProperties = {
  marginTop: 16,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  flexWrap: 'wrap',
}

const errorButtonStyle: CSSProperties = {
  height: 36,
  padding: '0 18px',
  border: 0,
  borderRadius: 10,
  background: 'var(--dsw-alias-button-primary-fill, #17191c)',
  color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
}

const secondaryErrorButtonStyle: CSSProperties = {
  height: 36,
  padding: '0 16px',
  border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12))',
  borderRadius: 10,
  background: 'var(--dsw-alias-bg-base, #ffffff)',
  color: 'var(--dsw-alias-label-primary, #17191c)',
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
}

function recordCrashAttempt(storage?: Storage, now = Date.now()): boolean {
  const target = storage ?? (() => {
    try { return typeof window === 'undefined' ? undefined : window.sessionStorage }
    catch { return undefined }
  })()
  if (!target) return false
  let count = 1
  try {
    const raw = target.getItem(CRASH_RECOVERY_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { count?: unknown; lastAtMillis?: unknown }
      const prevCount = typeof parsed.count === 'number' && Number.isSafeInteger(parsed.count) && parsed.count > 0 ? parsed.count : 0
      const prevAt = typeof parsed.lastAtMillis === 'number' && Number.isFinite(parsed.lastAtMillis) ? parsed.lastAtMillis : 0
      if (prevAt > 0 && now >= prevAt && now - prevAt <= CRASH_LOOP_WINDOW_MILLIS) {
        count = prevCount + 1
      }
    }
    target.setItem(CRASH_RECOVERY_STORAGE_KEY, JSON.stringify({ count, lastAtMillis: now }))
  } catch {
    return false
  }
  return count >= CRASH_LOOP_THRESHOLD
}

export function recoverWorkspaceToHome(options?: { userId?: number; storage?: Storage }): Promise<void> {
  const auth = arkmeAuthStore.getSnapshot().auth
  const userId = options?.userId ?? (auth?.status === 'authenticated' ? auth.userId : undefined)
  clearNavigationSelectedSource({
    ...(userId !== undefined ? { userId } : {}),
    ...(options?.storage !== undefined ? { storage: options.storage } : {}),
  })

  // Cancel any pending search target or in-flight notification activation so neither
  // remounting the sidebar nor host replay after reload reopens the crashed conversation.
  const searchRevision = arkmeUi.getSnapshot().searchTarget?.revision
  if (searchRevision !== undefined) arkmeUi.consumeSearchTarget(searchRevision)

  const pendingNotification = arkmeNotificationActivation.getSnapshot()
  let completion: Promise<void> = Promise.resolve()
  if (pendingNotification.source !== undefined) {
    arkmeNotificationActivation.consume(pendingNotification.revision)
    if (pendingNotification.activationId !== undefined) {
      completion = arkmeDesktopNotifications.completeActivationV2(pendingNotification.activationId, 'failed')
    }
  }

  arkmeUi.showArkoHome({ resetVisit: true })
  return completion
}

function reloadAfter(task: Promise<void>, performReload: () => void): void {
  let done = false
  const run = () => {
    if (done) return
    done = true
    performReload()
  }
  const timer = setTimeout(run, 150)
  void task.finally(() => {
    clearTimeout(timer)
    run()
  })
}

const DYNAMIC_CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading (?:css )?chunk \S+ failed/i,
  /unable to preload css/i,
  /failed to load module script/i,
]

export function isDynamicChunkLoadError(error: unknown, depth = 0): boolean {
  if (depth > 3) return false
  if (typeof error === 'string') {
    return DYNAMIC_CHUNK_ERROR_PATTERNS.some(pattern => pattern.test(error))
  }
  if (error === null || typeof error !== 'object') return false
  const name = 'name' in error && typeof error.name === 'string' ? error.name : ''
  if (name === 'ChunkLoadError') return true
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  if (message !== '' && DYNAMIC_CHUNK_ERROR_PATTERNS.some(pattern => pattern.test(message))) return true
  if ('cause' in error && error.cause !== undefined && error.cause !== error) {
    return isDynamicChunkLoadError(error.cause, depth + 1)
  }
  return false
}

export class StandaloneChunkErrorBoundary extends Component<
  {
    locale?: 'zh' | 'en'
    surface?: string
    trace?: WorkspaceNavigationTrace
    enableHomeRecovery?: boolean
    onRecoverHomeAction?: () => Promise<void>
    onReload?: () => void
    onRecoverHome?: () => void
    children: ReactNode
  },
  { failureKind: 'chunk' | 'runtime' | null; crashLoop: boolean }
> {
  override state: { failureKind: 'chunk' | 'runtime' | null; crashLoop: boolean } = {
    failureKind: null,
    crashLoop: false,
  }
  private readonly fallbackTrace = new WorkspaceNavigationTrace()
  private recovering = false
  private pendingRecovery?: Promise<void>

  static getDerivedStateFromError(error: unknown): { failureKind: 'chunk' | 'runtime' } {
    return { failureKind: isDynamicChunkLoadError(error) ? 'chunk' : 'runtime' }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const isChunkError = isDynamicChunkLoadError(error)
    reportWorkspaceCrash(
      error,
      info,
      this.props.trace ?? this.fallbackTrace,
      { surface: this.props.surface ?? 'shell' },
    )
    if (this.props.enableHomeRecovery && !isChunkError) {
      const crashLoop = recordCrashAttempt()
      if (crashLoop) {
        this.pendingRecovery ??= (this.props.onRecoverHomeAction ?? recoverWorkspaceToHome)()
        if (!this.state.crashLoop) this.setState({ crashLoop: true })
      }
    }
  }

  override render(): ReactNode {
    if (this.state.failureKind === null) return this.props.children
    const isChunkError = this.state.failureKind === 'chunk'
    const isEn = this.props.locale === 'en'
    const canRecoverHome = Boolean(this.props.enableHomeRecovery) && !isChunkError
    const isCrashLoop = canRecoverHome && this.state.crashLoop
    const performReload = this.props.onReload ?? (() => { window.location.reload() })
    const runHomeRecovery = () => (this.props.onRecoverHomeAction ?? recoverWorkspaceToHome)()
    const reload = () => {
      if (this.recovering) return
      if (isCrashLoop) {
        this.recovering = true
        const task = this.pendingRecovery ?? runHomeRecovery()
        if (this.props.onReload) performReload()
        else reloadAfter(task, performReload)
        return
      }
      performReload()
    }
    const recoverHome = () => {
      if (this.recovering) return
      this.recovering = true
      const task = this.pendingRecovery ?? runHomeRecovery()
      if (this.props.onRecoverHome) this.props.onRecoverHome()
      else if (this.props.onReload) performReload()
      else reloadAfter(task, performReload)
    }
    const title = isChunkError
      ? (isEn ? 'Failed to load Arkme workspace' : '工作台模块加载失败')
      : (isEn ? 'Arkme workspace encountered a rendering error' : '工作台页面渲染异常')
    const detail = isCrashLoop
      ? (isEn
        ? 'Repeated crashes were detected. Reloading will clear the previous conversation and return to Arko Home.'
        : '检测到连续渲染异常，已清除上次打开的会话。刷新页面将恢复到 Arko 首页。')
      : isChunkError
        ? (isEn
          ? 'The application may have been updated or your network connection was interrupted.'
          : '服务可能刚完成更新或网络短暂波动，请刷新页面重试。')
        : (isEn
          ? 'A temporary rendering issue occurred. Please reload to recover.'
          : '页面遇到临时渲染异常，请刷新页面恢复。')
    return <div style={fallbackContainerStyle}>
      <section
        role="alert"
        data-arkme-workspace-error={this.state.failureKind}
        data-arkme-crash-loop={isCrashLoop ? 'true' : undefined}
        data-arkme-chunk-error={isChunkError ? 'true' : undefined}
        style={errorCardStyle}
      >
        <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {title}
        </p>
        <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #5c6470)' }}>
          {detail}
        </p>
        <div style={errorButtonRowStyle}>
          <button
            type="button"
            style={errorButtonStyle}
            onClick={reload}
          >
            {isEn ? 'Reload' : '刷新页面'}
          </button>
          {canRecoverHome && <button
            type="button"
            data-arkme-workspace-recover-home="true"
            style={secondaryErrorButtonStyle}
            onClick={recoverHome}
          >
            {isEn ? 'Return Home' : '恢复到首页'}
          </button>}
        </div>
      </section>
    </div>
  }
}
