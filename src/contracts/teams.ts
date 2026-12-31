import type { ArkmeTeamAvatar } from '../team-profile-contract.js'
import type { ArkmeGroupAvatarFallback } from './shared.js'

export type ArkmeTeamRole = 'owner' | 'admin' | 'member'

export type ArkmeTeamIdentityState = 'ready' | 'incomplete' | 'unavailable'

export type ArkmeTeamCreateRejectReason = 'jotmo_id_unavailable' | 'idempotency_conflict'

export type ArkmeTeamJoinRejectReason = 'team_not_found'

export type ArkmeTeamMembershipState = 'joined' | 'already_member' | 'owner'

export interface ArkmeTeam {
  key?: string
  profileRevision?: number
  canEditProfile?: boolean
  avatar?: ArkmeTeamAvatar
  teamRef: string
  name: string
  jotmoId: string
  currentUserRole: ArkmeTeamRole
  scene?: string
  templateManifest?: import('../team-phase1-contract.js').TeamTemplateManifest
  createdAtMillis: number
  updatedAtMillis: number
}

export interface ArkmeTeamPage {
  items: ArkmeTeam[]
  totalCount: number
  hasMore: boolean
  nextPageCursor?: string
}

export interface ArkmeTeamResolveItem {
  itemId: string
  query: string
  limit?: number
  pageCursor?: string
}

export interface ArkmeTeamResolution {
  itemId: string
  candidates: ArkmeTeam[]
  hasMore: boolean
  nextPageCursor?: string
}

export interface ArkmeTeamMember {
  userRef: string
  displayName: string
  /**
   * Tri-state team-scoped nickname:
   * - non-empty string: explicitly set in this team
   * - empty string "": explicitly cleared/unset (falls back to global Arkme nickname)
   * - undefined: omitted by backend / unknown
   */
  teamNickname?: string
  /** Global Arkme nickname when supplied by the backend snapshot. */
  arkmeNickname?: string
  jotmoId?: string
  /** Browser-safe profile image reference resolved by the host presentation layer. */
  avatarRef?: string
  avatarFallback?: ArkmeGroupAvatarFallback
  identityState: ArkmeTeamIdentityState
  role: ArkmeTeamRole
  joinedAtMillis: number
}

export interface ArkmeTeamMemberPage {
  team: ArkmeTeam
  items: ArkmeTeamMember[]
  totalCount: number
  hasMore: boolean
  nextPageCursor?: string
}

export interface ArkmeTeamCreateItem {
  itemId: string
  idempotencyKey: string
  name: string
  jotmoId: string
}

export interface ArkmeTeamJoinItem {
  itemId: string
  jotmoId: string
}

export type ArkmeTeamCreateResult =
  | { itemId: string; status: 'succeeded'; team: ArkmeTeam }
  | { itemId: string; status: 'rejected'; reason: ArkmeTeamCreateRejectReason }

export type ArkmeTeamJoinResult =
  | { itemId: string; status: 'succeeded'; membershipState: ArkmeTeamMembershipState; team: ArkmeTeam }
  | { itemId: string; status: 'rejected'; reason: ArkmeTeamJoinRejectReason }

export interface ArkmeDirectoryContactProfile {
  contactRef: string
  /** Public World/catalog identity, matching the marketplace author navigation target. */
  worldUserId?: number
  displayName: string
  nickname: string
  remark: string
  revision?: number
  accountName?: string
  avatarRef?: string
  avatarFallback?: ArkmeGroupAvatarFallback
}

export type ArkmeContactRemarkTarget =
  | { kind: 'contact'; contactRef: string }
  | { kind: 'source'; sourceRef: string }
  | { kind: 'member'; sourceRef: string; memberRef: string }
  | { kind: 'team-person'; conversationRef: string; personRef?: string }
  | { kind: 'user'; userId: number; sourceKind?: import('../contact-remark.js').ContactRemarkSourceKind; sourceRef?: string }

export interface ArkmeContactRemarkItem {
  targetUserId: number
  remark: string
  cleared: boolean
  revision: number
  updatedAtMillis: number
  nickname?: string
  previousRemark?: string
}

export interface ArkmeContactRemarkSetResult {
  outcome: import('../contact-remark.js').ContactRemarkOutcome
  item: ArkmeContactRemarkItem
}

export interface ArkmeContactRemarkBatchItem {
  userId: number
  remark: string
  revision: number
}

export interface ArkmeContactRemarkPreview {
  targetUserId: number
  nickname: string
  remark: string
  revision: number
  sourceKind?: import('../contact-remark.js').ContactRemarkSourceKind
  sourceRef?: string
}
