// PARITY_SPEC: docs/feature-parity/historical-sender-avatar.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeGroupAvatarFallback, ArkmeSelfRoleSnapshot, ArkmeSourceKind, ArkmeTimelineItem, ArkmeUserProfile } from '../types.js'
import { isDynamicProfileImageToken, isLocalSelfRoleImageRef, isPresignedAvatarUrl } from '../record-sender-snapshot.js'

/** Personal views only:
 * 1. Explicit self-role snapshot wins.
 * 2. Otherwise preserve the historical sender avatar snapshot frozen when the record was sent
 *    (excluding dynamic profile tokens, expiring presigned URLs, or another device's private local self-role image ref).
 * 3. Only fall back to the current account avatar when the historical snapshot is absent.
 */
export function arkmePersonalAvatarRef(
  item: Pick<ArkmeTimelineItem, 'isMe' | 'selfRole' | 'avatarRef'>,
  profile?: Pick<ArkmeUserProfile, 'avatarRef'>,
): string | undefined {
  const rawRecorded = item.avatarRef?.trim() || undefined
  const recordedAvatar = rawRecorded !== undefined
    && !isDynamicProfileImageToken(rawRecorded)
    && !isLocalSelfRoleImageRef(rawRecorded)
    && !isPresignedAvatarUrl(rawRecorded)
    ? rawRecorded
    : undefined
  if (!item.isMe) return recordedAvatar
  if (item.selfRole !== undefined) return item.selfRole.avatarRef?.trim() || undefined
  return recordedAvatar || profile?.avatarRef.trim() || undefined
}

/** Role identity is a local display layer, never a replacement for record ownership. */
export function arkmeSelfRoleForPresentation(
  item: Pick<ArkmeTimelineItem, 'isMe' | 'selfRole'>,
  sourceKind: ArkmeSourceKind,
): ArkmeSelfRoleSnapshot | undefined {
  if (!item.isMe) return undefined
  if (sourceKind !== 'send_to_self' && sourceKind !== 'default_category' && sourceKind !== 'topic') return undefined
  return item.selfRole
}

export function arkmeSelfRoleAvatarFallback(
  role: Pick<ArkmeSelfRoleSnapshot, 'roleId' | 'name'>,
): ArkmeGroupAvatarFallback {
  return {
    kind: 'phone_default',
    colorIndex: [...role.roleId].reduce((sum, character) => sum + character.charCodeAt(0), 0),
    label: [...role.name.trim()][0] ?? '•',
  }
}
