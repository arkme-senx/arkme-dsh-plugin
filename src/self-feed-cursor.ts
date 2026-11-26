import type { ArkmeTimelineCursor } from './types.js'

export interface SelfFeedBoundary { sendAtMillis: number; itemUid: string }

export function selfFeedLocalCursor(before?: SelfFeedBoundary): ArkmeTimelineCursor {
  return before ? { ...before, unified: { mode: 'older', cacheOnly: true, cursor: JSON.stringify([before.sendAtMillis, before.itemUid]) } }
    : { unified: { mode: 'initial', cacheOnly: true } }
}

export function parseSelfFeedBoundary(value: unknown): SelfFeedBoundary | undefined {
  if (typeof value !== 'string' || value.length > 1024) return
  try {
    const fields: unknown = JSON.parse(value)
    if (Array.isArray(fields) && fields.length === 2 && Number.isSafeInteger(fields[0]) && fields[0] > 0
      && typeof fields[1] === 'string' && fields[1].length > 0 && fields[1].length <= 256) {
      return { sendAtMillis: fields[0], itemUid: fields[1] }
    }
  } catch { /* An invalid cursor never becomes a first-page read. */ }
}

/** A prior projection can no longer be displayed while these failures are resolved. */
export function selfFeedAuthorityChanged(code: unknown): boolean {
  return code === 'self-feed-read-stale' || code === 'privacy-snapshot-changed'
    || code === 'privacy-visibility-snapshot-invalid' || code === 'privacy-visibility-snapshot-incomplete'
}
