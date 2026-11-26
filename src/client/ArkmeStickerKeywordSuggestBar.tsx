import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ArkmeStickerMedia, safeStickerMediaUrl } from './ArkmeStickerMedia.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  matchSubscribedStickerSuggestions,
  type StickerKeywordSuggestion,
  type StickerPackItemsLookup,
  type SubscribedStickerPackInput,
} from './sticker-keyword-suggest.js'

const styles: Record<string, CSSProperties> = {
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 10px',
    marginBottom: 6,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    boxShadow: '0 4px 16px rgba(15, 18, 24, .08)',
    minWidth: 0,
    boxSizing: 'border-box',
  },
  list: {
    display: 'flex',
    alignItems: 'stretch',
    gap: 6,
    flex: 1,
    minWidth: 0,
    overflowX: 'auto',
    scrollbarWidth: 'none',
  },
  itemBtn: {
    flex: 'none',
    width: 62,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 3,
    padding: '5px 4px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  thumbImg: {
    width: 44,
    height: 44,
    objectFit: 'contain',
    display: 'block',
    borderRadius: 6,
  },
  thumbFallback: {
    width: 44,
    height: 44,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 6,
    background: arkmeTheme.subtle,
    color: arkmeTheme.tertiary,
    fontSize: 11,
    fontWeight: 600,
  },
  caption: {
    width: '100%',
    fontSize: 10.5,
    lineHeight: '14px',
    color: arkmeTheme.secondary,
    textAlign: 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dismissBtn: {
    flex: 'none',
    width: 24,
    height: 24,
    padding: 0,
    display: 'grid',
    placeItems: 'center',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.tertiary,
    fontSize: 16,
    lineHeight: 1,
    cursor: 'pointer',
    alignSelf: 'flex-start',
  },
}

export interface ArkmeStickerKeywordSuggestBarProps {
  /** Raw composer input text. */
  query: string
  /** Current user's subscribed sticker packs. */
  subscriptions: readonly SubscribedStickerPackInput[]
  /** Optional hydrated pack sticker cache keyed by pack_id. */
  packItemsById?: StickerPackItemsLookup
  /** Disable clicking suggestions while sending or composer is locked. */
  disabled?: boolean
  /** Triggered when the user clicks a suggested sticker. */
  onSelect: (suggestion: StickerKeywordSuggestion) => void | Promise<void>
}

export function ArkmeStickerKeywordSuggestBar({
  query,
  subscriptions,
  packItemsById,
  disabled = false,
  onSelect,
}: ArkmeStickerKeywordSuggestBarProps) {
  useArkmeLocale()
  const [dismissedQuery, setDismissedQuery] = useState<string | undefined>()

  useEffect(() => {
    if (dismissedQuery !== undefined && dismissedQuery !== query) {
      setDismissedQuery(undefined)
    }
  }, [query, dismissedQuery])

  const suggestions = useMemo(
    () => matchSubscribedStickerSuggestions(query, subscriptions, packItemsById),
    [query, subscriptions, packItemsById],
  )

  if (suggestions.length === 0 || dismissedQuery === query) {
    return null
  }

  return <div
    role="region"
    aria-label={tr('表情包联想')}
    style={styles.bar}
    data-arkme-sticker-keyword-suggest-bar="true"
  >
    <div style={styles.list} data-arkme-sticker-keyword-suggest-list="true">
      {suggestions.map(item => {
        const caption = item.sticker.caption?.trim() || ''
        const label = caption || item.sticker.sticker_id
        const thumbUrl = safeStickerMediaUrl(item.sticker.thumb_url)
        const previewUrl = safeStickerMediaUrl(item.sticker.preview_url)
        return <button
          key={`${item.packId}:${item.sticker.sticker_id}`}
          type="button"
          disabled={disabled}
          style={{ ...styles.itemBtn, ...(disabled ? { opacity: 0.55, cursor: 'default' } : {}) }}
          aria-label={tr('发送表情 {v0}', { v0: label })}
          title={`${label} · ${item.packName}`}
          data-arkme-sticker-suggest-item={`${item.packId}:${item.sticker.sticker_id}`}
          onMouseDown={event => { event.preventDefault() }}
          onClick={() => {
            if (!disabled) void onSelect(item)
          }}
        >
          <ArkmeStickerMedia
            isAnimated={item.sticker.is_animated}
            thumbUrl={thumbUrl}
            previewUrl={previewUrl}
            playAnimation={false}
            animateOnHover={false}
            showAnimatedBadge
            alt={label}
            style={{ width: 44, height: 44 }}
            imgStyle={styles.thumbImg}
            imgDataAttrs={{ 'data-arkme-sticker-suggest-image': item.sticker.sticker_id }}
            fallback={<span style={styles.thumbFallback}>{[...label][0] || '表'}</span>}
          />
          {caption !== '' && <span style={styles.caption} data-arkme-sticker-suggest-caption="true">{caption}</span>}
        </button>
      })}
    </div>
    <button
      type="button"
      style={styles.dismissBtn}
      aria-label={tr('关闭表情联想')}
      title={tr('关闭表情联想')}
      data-arkme-sticker-suggest-dismiss="true"
      onMouseDown={event => { event.preventDefault() }}
      onClick={() => { setDismissedQuery(query) }}
    >×</button>
  </div>
}
