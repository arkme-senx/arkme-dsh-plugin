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

export class StandaloneChunkErrorBoundary extends Component<
  { locale?: 'zh' | 'en'; onReload?: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    const isEn = this.props.locale === 'en'
    const reload = this.props.onReload ?? (() => { window.location.reload() })
    return <div style={fallbackContainerStyle}>
      <section role="alert" data-arkme-chunk-error="true" style={errorCardStyle}>
        <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {isEn ? 'Failed to load Arkme workspace' : '工作台模块加载失败'}
        </p>
        <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #5c6470)' }}>
          {isEn
            ? 'The application may have been updated or your network connection was interrupted.'
            : '服务可能刚完成更新或网络短暂波动，请刷新页面重试。'}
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
