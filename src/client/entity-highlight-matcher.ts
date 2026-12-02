// PARITY_SPEC: docs/feature-parity/canonical-entity-hub.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { RecordEntitiesPayload, RecordEntityMentionItem } from '../explore-contract.js'

export interface CanonicalEntityCategoryOption {
  readonly type: number
  readonly label: string
}

/** Strict 6-main-category editing options (no legacy type=9 catch-all). */
export const CANONICAL_ENTITY_CATEGORIES: readonly CanonicalEntityCategoryOption[] = [
  { type: 1, label: '人物' },
  { type: 2, label: '组织' },
  { type: 3, label: '地点' },
  { type: 6, label: '项目' },
  { type: 8, label: '产品/品牌' },
  { type: 4, label: '宠物' },
  { type: 7, label: '作品' },
]

export function canonicalEntityCategoryLabel(type: number): string {
  switch (type) {
    case 1: return '人物'
    case 2: return '组织'
    case 3: return '地点'
    case 4: return '宠物'
    case 5: return '事件'
    case 6: return '项目'
    case 7: return '作品'
    case 8: return '产品/品牌'
    default: return '实体'
  }
}

export interface VerifiedRecordEntitySpan {
  readonly mention: RecordEntityMentionItem
  /** Inclusive UTF-16 start offset in the displayed JS string. */
  readonly start: number
  /** Exclusive UTF-16 end offset in the displayed JS string. */
  readonly end: number
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const utf8Encoder = new TextEncoder()

/** Synchronous pure-TS SHA-256 over UTF-8 bytes so span verification has zero async render flicker. */
export function sha256HexUtf8(input: string): string {
  const bytes = utf8Encoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3)
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('')
}

/**
 * Strictly verifies backend text_sha256 + UTF-8 rune offsets before returning UTF-16 ranges.
 * Never performs fuzzy client-side substring matching.
 */
export function matchRecordEntitySpans(
  text: string,
  textSha256: string,
  mentions: readonly RecordEntityMentionItem[],
  includeCandidates = false,
): VerifiedRecordEntitySpan[] {
  if (!text || typeof textSha256 !== 'string' || !Array.isArray(mentions) || mentions.length === 0) return []
  const expected = textSha256.trim().toLowerCase()
  if (!expected || sha256HexUtf8(text) !== expected) return []

  const codepoints = Array.from(text)
  const runeToUtf16 = new Int32Array(codepoints.length + 1)
  let utf16Cursor = 0
  for (let i = 0; i < codepoints.length; i += 1) {
    runeToUtf16[i] = utf16Cursor
    utf16Cursor += codepoints[i]!.length
  }
  runeToUtf16[codepoints.length] = utf16Cursor

  const verified: VerifiedRecordEntitySpan[] = []
  for (const mention of mentions) {
    if (mention.lifecycleState !== 'active' && !(includeCandidates && mention.lifecycleState === 'candidate')) continue
    if (!Number.isInteger(mention.runeStart) || !Number.isInteger(mention.runeEnd)) continue
    if (mention.runeStart < 0 || mention.runeEnd <= mention.runeStart || mention.runeEnd > codepoints.length) continue
    const start = runeToUtf16[mention.runeStart]!
    const end = runeToUtf16[mention.runeEnd]!
    if (end <= start || text.slice(start, end) !== mention.surfaceText) continue
    verified.push({ mention, start, end })
  }

  // Overlap resolution: active > candidate, longer > shorter, earlier > later.
  verified.sort((a, b) => {
    const aActive = a.mention.lifecycleState === 'active' ? 1 : 0
    const bActive = b.mention.lifecycleState === 'active' ? 1 : 0
    if (aActive !== bActive) return bActive - aActive
    const lenDiff = (b.end - b.start) - (a.end - a.start)
    if (lenDiff !== 0) return lenDiff
    if (a.start !== b.start) return a.start - b.start
    return (b.mention.confidence ?? 0) - (a.mention.confidence ?? 0)
  })

  const accepted: VerifiedRecordEntitySpan[] = []
  for (const span of verified) {
    if (accepted.some(existing => existing.start < span.end && span.start < existing.end)) continue
    accepted.push(span)
  }
  accepted.sort((a, b) => a.start - b.start)
  return accepted
}

export function removeEntityFromRecordPayload(payload: RecordEntitiesPayload, entityKey: string): RecordEntitiesPayload {
  return {
    ...payload,
    entities: payload.entities.filter(e => e.key !== entityKey),
    mentions: payload.mentions.filter(m => m.key !== entityKey),
  }
}

export function updateEntityInRecordPayload(
  payload: RecordEntitiesPayload,
  entityKey: string,
  patch: { name?: string; entityType?: number },
): RecordEntitiesPayload {
  const cleanName = patch.name?.trim()
  return {
    ...payload,
    entities: payload.entities.map(e => e.key !== entityKey ? e : {
      ...e,
      ...(cleanName ? { title: cleanName } : {}),
      ...(patch.entityType !== undefined ? { type: patch.entityType, category: canonicalEntityCategoryLabel(patch.entityType) } : {}),
    }),
    mentions: payload.mentions.map(m => m.key !== entityKey ? m : {
      ...m,
      ...(cleanName ? { canonicalName: cleanName } : {}),
      ...(patch.entityType !== undefined ? { entityType: patch.entityType, category: canonicalEntityCategoryLabel(patch.entityType) } : {}),
    }),
  }
}

const CANDIDATE_TOGGLE_KEY = 'arkme.dev.showCandidateEntityUnderlines'
const candidateListeners = new Set<() => void>()

export function readShowCandidateEntityUnderlines(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(CANDIDATE_TOGGLE_KEY) === 'true'
  } catch {
    return false
  }
}

export function setShowCandidateEntityUnderlines(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(CANDIDATE_TOGGLE_KEY, enabled ? 'true' : 'false')
  } catch { /* ignore storage restrictions */ }
  for (const listener of candidateListeners) listener()
}

export function subscribeShowCandidateEntityUnderlines(listener: () => void): () => void {
  candidateListeners.add(listener)
  return () => { candidateListeners.delete(listener) }
}
