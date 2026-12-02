import type { RecordingEntityItem } from '../../recording-entity-contract.js'

export interface RecordingEntityUnderline {
  start: number
  length: number
  entityKey: string
  name: string
}

export interface VerifiedRecordingOccurrenceSpan {
  /** Unicode codepoint start offset in the transcript item text. */
  start: number
  /** Unicode codepoint length in the transcript item text. */
  length: number
  entityKey: string
  name: string
  observedText: string
}

/**
 * Prefers backend-verified codepoint occurrence spans when supplied; falls back to
 * boundary-checked entity name matching only when the item has no verified spans yet.
 */
export function createRecordingEntityUnderliner(
  entities: readonly Pick<RecordingEntityItem, 'key' | 'name'>[],
  verifiedSpansByItem?: ReadonlyMap<string, readonly VerifiedRecordingOccurrenceSpan[]>,
) {
  // Prepare once for the day's transcript. Longer names win overlaps, then original list order.
  const names = entities.map((entity, index) => ({ ...entity, name: entity.name.trim(), index }))
    .filter(entity => entity.name !== '').sort((a, b) => a.name.length - b.name.length || b.index - a.index)
  const word = (value: string | undefined) => value !== undefined && /[a-zA-Z0-9_]/.test(value)
  return (text: string, itemId?: string): RecordingEntityUnderline[] => {
    if (!text) return []
    const verified = itemId !== undefined ? verifiedSpansByItem?.get(itemId) : undefined
    if (verified && verified.length > 0) {
      const points = Array.from(text)
      const accepted: RecordingEntityUnderline[] = []
      const sorted = [...verified].sort((a, b) => b.length - a.length || a.start - b.start)
      for (const span of sorted) {
        if (span.start < 0 || span.length <= 0 || span.start + span.length > points.length) continue
        if (points.slice(span.start, span.start + span.length).join('') !== span.observedText) continue
        if (accepted.some(existing => existing.start < span.start + span.length && span.start < existing.start + existing.length)) continue
        accepted.push({ start: span.start, length: span.length, entityKey: span.entityKey, name: span.name })
      }
      // Never fail-open to fuzzy name matching when backend verified spans were provided for this item.
      return accepted.sort((a, b) => a.start - b.start)
    }
    if (!names.length) return []
    const owners = new Int32Array(text.length)
    for (const [index, { name }] of names.entries()) {
      // Union repeats before filling, keeping work per name bounded by transcript length.
      let runStart = -1, runEnd = 0
      for (let from = 0; from < text.length;) {
        const start = text.indexOf(name, from)
        if (start < 0) break
        const end = start + name.length
        from = start + 1
        if ((word(name[0]) && word(text[start - 1])) || (word(name.at(-1)) && word(text[end]))) continue
        if (runStart >= 0 && start > runEnd) { owners.fill(index + 1, runStart, runEnd); runStart = -1 }
        if (runStart < 0) runStart = start
        runEnd = end
      }
      if (runStart >= 0) owners.fill(index + 1, runStart, runEnd)
    }
    const ranges: RecordingEntityUnderline[] = []
    let utf16 = 0, point = 0, owner = 0, start = 0
    const finish = () => {
      if (!owner) return
      const entity = names[owner - 1]!
      ranges.push({ start, length: point - start, entityKey: entity.key, name: entity.name })
    }
    for (const character of text) {
      const next = owners[utf16]!
      if (next !== owner) { finish(); start = point; owner = next }
      utf16 += character.length
      point += 1
    }
    finish()
    return ranges
  }
}
