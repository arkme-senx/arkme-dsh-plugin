import type { CSSProperties, ReactNode } from 'react'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import { ArkoExecutionModeTabs } from './ArkmeArkoHeaderControls.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

const styles: Record<string, CSSProperties> = {
  header: {
    height: 64, minHeight: 64, flex: 'none', padding: '0 20px', boxSizing: 'border-box',
    display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) minmax(0, 1fr) minmax(0, 1fr)',
    alignItems: 'center', columnGap: 10, background: arkmeTheme.base,
    color: arkmeTheme.text, position: 'relative', zIndex: 4, pointerEvents: 'auto',
  },
  identity: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  copy: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
  title: { display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, height: 28 },
  name: { fontSize: 14.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  hint: { fontSize: 11, lineHeight: '15px', color: arkmeTheme.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
}

/** All execution modes and conversation stages reserve the same header geometry. */
export function ArkoConversationHeader({ displayName, active, localOnline, onSelectCloud, onSelectLocal, children, actions, owned, showExecutionTabs = true }: {
  displayName: string
  active: 'cloud' | 'local'
  localOnline?: boolean
  onSelectCloud(): void
  onSelectLocal(): void
  children?: ReactNode
  actions?: ReactNode
  owned?: string
  showExecutionTabs?: boolean
}) {
  useArkmeLocale()
  return <header data-arkme-owned={owned} data-arkme-arko-header="true" data-arkme-window-drag-region="conversation" style={styles.header}>
    <div style={styles.identity}>
      <ArkmeArkoAvatar size={26} />
      <div style={styles.copy}>
        <div style={styles.title}>
          <span data-arkme-arko-header-name style={styles.name}>{displayName}</span>
          {showExecutionTabs && <ArkoExecutionModeTabs active={active} {...(localOnline === undefined ? {} : { localOnline })} onSelectCloud={onSelectCloud} onSelectLocal={onSelectLocal} />}
        </div>
        <span data-arkme-arko-header-hint style={styles.hint}>{tr('内容由 AI 生成，仅供参考')}</span>
      </div>
    </div>
    <div style={{ justifySelf: 'center', minWidth: 0, maxWidth: '100%' }}>{children}</div>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minWidth: 0 }}>{actions}</div>
  </header>
}
