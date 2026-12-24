import { Component, type CSSProperties, type ReactNode } from 'react'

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
  width: 'min(400px, calc(100% - 32px))',
  padding: '24px 22px',
  borderRadius: 16,
  border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.10))',
  background: 'var(--dsw-alias-bg-layer-2, #f3f4f6)',
  color: 'var(--dsw-alias-label-primary, #17191c)',
  textAlign: 'center',
  boxSizing: 'border-box',
}

const errorButtonStyle: CSSProperties = {
  marginTop: 16,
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
  { locale?: 'zh' | 'en'; onReload?: () => void; children: ReactNode },
  { failureKind: 'chunk' | 'runtime' | null }
> {
  override state: { failureKind: 'chunk' | 'runtime' | null } = { failureKind: null }

  static getDerivedStateFromError(error: unknown): { failureKind: 'chunk' | 'runtime' } {
    return { failureKind: isDynamicChunkLoadError(error) ? 'chunk' : 'runtime' }
  }

  override render(): ReactNode {
    if (this.state.failureKind === null) return this.props.children
    const isChunkError = this.state.failureKind === 'chunk'
    const isEn = this.props.locale === 'en'
    const reload = this.props.onReload ?? (() => { window.location.reload() })
    const title = isChunkError
      ? (isEn ? 'Failed to load Arkme workspace' : '工作台模块加载失败')
      : (isEn ? 'Arkme workspace encountered a rendering error' : '工作台页面渲染异常')
    const detail = isChunkError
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
        data-arkme-chunk-error={isChunkError ? 'true' : undefined}
        style={errorCardStyle}
      >
        <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {title}
        </p>
        <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #5c6470)' }}>
          {detail}
        </p>
        <button
          type="button"
          style={errorButtonStyle}
          onClick={reload}
        >
          {isEn ? 'Reload' : '刷新页面'}
        </button>
      </section>
    </div>
  }
}
