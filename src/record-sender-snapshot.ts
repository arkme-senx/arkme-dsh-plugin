// PARITY_SPEC: docs/feature-parity/historical-sender-avatar.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeTimelineItem, ArkmeUserProfile } from './types.js'

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}
function text(...values: unknown[]): string {
  return values.find(value => typeof value === 'string' && value.trim() !== '')?.toString().trim() ?? ''
}

export function isDynamicProfileImageToken(ref: string): boolean {
  return ref.trim().toLowerCase().startsWith('arkme-profile-image-')
}

export function isLocalSelfRoleImageRef(ref: string): boolean {
  return ref.trim().toLowerCase().startsWith('arkme-self-role-image-')
}

export function isPresignedAvatarUrl(ref: string): boolean {
  const lower = ref.trim().toLowerCase()
  if (!(lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('//'))) return false
  const queryIndex = lower.indexOf('?')
  if (queryIndex < 0) return false
  const query = lower.slice(queryIndex + 1)
  return query.includes('signature=')
    || query.includes('ossaccesskeyid=')
    || query.includes('x-oss-signature=')
    || query.includes('x-oss-credential=')
    || query.includes('x-oss-expires=')
    || query.includes('expires=')
    || query.includes('auth_key=')
}

function looksLikeClassicAvatarFileId(fileId: string): boolean {
  const parts = fileId.trim().split('.')
  if (parts.length !== 2 || parts[0]!.trim() === '' || parts[1]!.trim() === '') return false
  return parts[0]!.split('_').length === 4
}

const FILE_ASSET_AVATAR_REF_PATTERN = /^file_asset:\/\/[A-Za-z0-9_-]{8,128}$/
const DISALLOWED_AVATAR_SCHEME_PATTERN = /^(?:javascript|data|vbscript|file):/i

/** Normalize a persistent creation-time avatar snapshot reference, rejecting dynamic tokens, local role refs, malformed file_asset refs, and expiring presigned URLs. */
export function normalizeHistoricalAvatarSnapshotRef(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  if (
    trimmed === ''
    || lower === 'null'
    || lower === 'undefined'
    || isDynamicProfileImageToken(trimmed)
    || isLocalSelfRoleImageRef(trimmed)
    || isPresignedAvatarUrl(trimmed)
    || DISALLOWED_AVATAR_SCHEME_PATTERN.test(trimmed)
    || /[\s\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return ''
  }
  if (trimmed.startsWith('file_asset://')) {
    return FILE_ASSET_AVATAR_REF_PATTERN.test(trimmed) ? trimmed : ''
  }
  if (
    trimmed.startsWith('http://')
    || trimmed.startsWith('https://')
    || trimmed.startsWith('//')
    || trimmed.startsWith('phone_avatar://')
    || trimmed.startsWith('arkme-avatar-snapshot-v1.')
  ) {
    return trimmed
  }
  if (trimmed.includes('..')) return ''
  const segments = trimmed.split('/').filter(segment => segment !== '')
  if (segments.length === 3 && looksLikeClassicAvatarFileId(segments[2]!)) {
    return segments[2]!.trim()
  }
  return trimmed
}

/** Return the first valid persistent historical avatar snapshot ref from ordered candidates,
 * skipping empty values, dynamic profile tokens, local self-role refs, and expiring presigned URLs.
 */
export function firstHistoricalAvatarSnapshotRef(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const normalized = normalizeHistoricalAvatarSnapshotRef(candidate)
    if (normalized !== '') return normalized
  }
  return ''
}

/** Keep the recorded actor, never resolve a historical record through today's profile. */
export function recordSenderSnapshot(raw: unknown): Pick<ArkmeTimelineItem, 'avatarRef' | 'avatarSnapshot' | 'senderName' | 'senderNameSnapshot'> {
  const item = object(raw)
  const core = object(item.record_core)
  const snapshot = object(core.sender_snapshot ?? item.sender_snapshot)
  const extra = object(core.extra ?? item.extra)
  const rawAvatar = text(snapshot.avatar, core.avatar, item.avatar, extra.sender_avatar_ref)
  const avatar = normalizeHistoricalAvatarSnapshotRef(rawAvatar)
  const nickname = text(snapshot.nickname, core.nickname, item.nickname, extra.sender_nickname_snapshot)
  return {
    avatarSnapshot: true,
    senderName: nickname || '我',
    ...(nickname === '' ? {} : { senderNameSnapshot: true }),
    // A profile reference identifies a person, not an immutable avatar. It cannot represent a snapshot.
    ...(avatar === '' ? {} : { avatarRef: avatar }),
  }
}

/** Persist a creation-time stable avatar reference, never a dynamic profile lookup token or an expiring presigned URL. */
export function currentProfileRecordSnapshot(profile: ArkmeUserProfile | null | undefined): { avatar?: string; nickname?: string } | undefined {
  if (profile === null || profile === undefined) return undefined
  const avatar = normalizeHistoricalAvatarSnapshotRef(profile.avatarAssetRef)
    || normalizeHistoricalAvatarSnapshotRef(profile.avatarRef)
    || normalizeHistoricalAvatarSnapshotRef(profile.avatarUrl)
  const nickname = profile.nickname.trim() || profile.displayName.trim()
  if (avatar === '' && nickname === '') return undefined
  return {
    ...(avatar === '' ? {} : { avatar }),
    ...(nickname === '' ? {} : { nickname }),
  }
}
