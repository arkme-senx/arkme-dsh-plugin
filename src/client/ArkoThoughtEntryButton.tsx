// PARITY_SPEC: docs/feature-parity/arko-companion-thought.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'

/** Shared quiet action for message companion thoughts and Arko responses. */
export function ArkoThoughtEntryButton({ onOpen, ariaLabel, label = 'Arko有想法', privateOnly = false, record = false }: {
  onOpen(): void; ariaLabel: string; label?: string; privateOnly?: boolean; record?: boolean
}) {
  return <button type="button" data-arkme-thought-entry-button
    data-arkme-record-thought-entry={record || undefined}
    aria-label={`${tr(ariaLabel)}${privateOnly ? ` · ${tr('仅你可见')}` : ''}`}
    onClick={event => { event.stopPropagation(); onOpen() }}
    style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, alignSelf: 'flex-start', minWidth: 0,
      maxWidth: '100%', border: 0, background: 'transparent', padding: '5px 0', color: arkmeTheme.tertiary,
      font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}>
    <Sparkle size={14} aria-hidden style={{ flexShrink: 0 }}/><span>{tr(label)}</span>
    {privateOnly && <span>· {tr('仅你可见')}</span>}<CaretRight size={12} aria-hidden style={{ flexShrink: 0 }}/>
  </button>
}
