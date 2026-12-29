// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：团队群主/团队加群/同归属转让默认转全历史契约)
import type { ArkmeTeam, ArkmeSourceItem } from './types.js'

export type GroupOwnerKind = 'user' | 'team'
export type GroupTeamJoinPolicy = 'approval_required' | 'open' | 'disabled'
export interface GroupOwnerDisplay {
  kind: GroupOwnerKind
  userId?: number
  teamId?: string
  name: string
  jotmoId?: string
  avatarUrl?: string
}
export interface GroupGovernanceActingAs {
  kind: 'personal' | 'team'
  teamId?: string
  teamName?: string
  teamJotmoId?: string
  teamRole?: number
  roleLabel?: string
}
export interface GroupGovernanceCapabilities {
  canViewConfig: boolean
  canEditConfig: boolean
  canRename: boolean
  canManageMembers: boolean
  canManageTeams: boolean
  canManageApprovals: boolean
  canManageAIPolishRules: boolean
  canManageAIPolishModel: boolean
  canViewLeaveEvents: boolean
  canWithdrawOthers: boolean
  canTransferOwner: boolean
  canDissolve: boolean
  hasGovernanceAccess: boolean
}
export interface GroupOwnerTransferInput {
  targetOwnerKind: GroupOwnerKind
  targetTeamRef?: string
  /** Personal-to-team default MUST be true ("所有历史一并转"). */
  shareHistoryWithTeam?: boolean
  keepPersonalMember?: boolean
  keepOldTeamMember?: boolean
}
export interface GroupOwnerTransferResult {
  status: 'ok'
  ownerDisplay: GroupOwnerDisplay
  source?: ArkmeSourceItem
}

export interface InternalGroupTeamSummary {
  teamId: string
  name: string
  jotmoId?: string
  avatarUrl?: string
}

export interface InternalGroupConvertCandidate {
  teamId: string
  name: string
  jotmoId: string
  avatarUrl?: string
  groupMemberCount: number
}

export interface InternalGroupConvertCandidatesResult {
  chatSessionUid: string
  eligible: boolean
  reason?: string
  groupMemberCount: number
  candidates: InternalGroupConvertCandidate[]
}

export interface InternalGroupConvertResult {
  action: 'bind' | 'unbind'
  internalTeam?: InternalGroupTeamSummary
  boundAt?: number
  activeMemberCount: number
}

export interface TeamInternalGroupPolicy {
  teamId: string
  allowConvertInternalToNormal: boolean
  updatedByUserId?: number
  updatedAt?: number
  canManage?: boolean
}

/** Team membership supplies identity candidates. It does not grant teammates group access. */
export interface TeamGroupContext {
  state: 'ready' | 'backend_pending'
  teams: Array<ArkmeTeam & { representation?: TeamRepresentationSelection }>
  /** Unknown on current backend; a future roster binding suppresses identity choice. */
  groupJoinAt?: number
  membershipPolicy?: 'independent' | 'team_roster' | 'team_internal' | 'unknown'
  isInternalGroup?: boolean
  canSelectIdentity?: boolean
  internalTeam?: InternalGroupTeamSummary
  fixedIdentity?: TeamGroupIdentity
  /** Default team identity when entering from a team channel with active personal membership (allows switching to personal). */
  defaultIdentity?: TeamGroupIdentity
  /** True when the viewer holds active personal membership and may switch to personal speaking identity inside a delegated view. */
  canSpeakPersonal?: boolean
}
export interface TeamGroupPending { state: 'backend_pending' }
export const TEAM_GROUP_PENDING_TEXT = '后端接口开发中，开发完成后此功能完整可用。'

export function canChooseTeamGroupIdentity(value?: TeamGroupContext): boolean {
  return value !== undefined
    && value.state === 'ready'
    && value.isInternalGroup !== true
    && value.canSelectIdentity !== false
    && value.membershipPolicy !== 'team_roster'
    && value.membershipPolicy !== 'team_internal'
    && value.teams.some(team => !!team.jotmoId && !!team.teamRef)
}

/** Only public presentation. Never includes a team's private member list or settings. */
export interface TeamPublicCard {
  name: string
  jotmoId: string
  avatar?: ArkmeTeam['avatar']
  contact: { state: 'available'; publicRef: string } | { state: 'disabled' } | {state:'unavailable'}
  description?: string
  navigation?: {kind:'contact'|'inbox'|'none';teamRef?:string}
}

export interface TeamRepresentationSelection {teamRef:string;membershipKind:'owner'|'member';membershipRevision:number;groupJoinAt:number;groupMembershipUid?:string;groupMembershipRevision?:number}
export interface TeamRepresentationDisplay {name:string;jotmoId:string;avatarUrl?:string}
export interface TeamRepresentationSnapshot extends TeamRepresentationSelection, TeamRepresentationDisplay {}
export interface TeamGroupIdentity {team:ArkmeTeam;selection:TeamRepresentationSelection}
export interface TeamRepresentationSendOptions {representation?:TeamRepresentationSelection;speakAsPersonal?:boolean;sendAtMillis?:number}

export interface TeamGroupJoinContext {
  state:'ready' | 'backend_pending'
  teams:Array<ArkmeTeam & {key:string;joined:boolean;revision:number;canManageTeam?:boolean;teamRole?:number}>
  canInviteExternalTeam?:boolean
  teamJoinPolicy?:GroupTeamJoinPolicy
  ownerDisplay?:GroupOwnerDisplay
}
export type TeamGroupCommandAction = 'join'|'leave'|'remove'|'approve'|'reject'|'invite'|'accept_invite'|'decline_invite'
export interface TeamGroupCommandInput {
  sourceRef?:string;chatSessionUid?:string;teamRef?:string;targetTeamJotmoId?:string;inviteNote?:string;requestUid:string;action:TeamGroupCommandAction
  expectedRevision:number;admissionRef?:string
}
export interface TeamGroupCommandResult {
  state:'joined'|'pending'|'invited'|'rejected'|'left'|'removed'|'not_found'
  accessStatus:'available'|'unavailable'|'unknown'
  receiptRef?:string;revision?:number
}
export interface TeamGroupParticipant {key:string;mentionRef:string;teamRef:string;teamKey?:string;name:string;jotmoId:string;revision:number;canLeave?:boolean;role?:'owner'|'member';isOwner?:boolean;visibleFromSeq?:number}
export interface TeamGroupApproval {key:string;revision:number;admissionRef:string;teamRef:string;name:string;jotmoId:string;requestedAt:number;inviteNote?:string}
export interface TeamGroupInvite {key:string;revision:number;admissionRef:string;chatSessionUid:string;groupTitle:string;teamRef:string;teamName:string;teamJotmoId:string;inviteNote?:string;requestedAt:number}
export interface TeamGroupParticipantsPage extends TeamGroupPage<TeamGroupParticipant> {canManage:boolean;leaveAvailable:boolean}
export type TeamGroupRequest =
  | {operation:'join-context';sourceRef:string}
  | {operation:'command';command:TeamGroupCommandInput}
  | {operation:'status';requestUid:string}
  | {operation:'participants'|'approvals';sourceRef:string;cursor?:string;limit?:number}
  | {operation:'directory'|'invites';teamRef:string;cursor?:string;limit?:number}
export interface TeamGroupPage<T> {items:T[];hasMore:boolean;nextCursor?:string}
export type TeamGroupResponse = TeamGroupJoinContext | TeamGroupCommandResult | TeamGroupParticipantsPage | TeamGroupPage<TeamGroupApproval|TeamGroupInvite|ArkmeSourceItem>

export interface TeamGroupSourceCard {
  ref:string;key:string;source:ArkmeSourceItem;activityAt:number;latestRef:string
}
export type TeamWorkspaceEntry =
  | {kind:'customer';key:string;activityAt:number;conversation:import('./team-app-contract.js').TeamConversation;sourceCard?:TeamGroupSourceCard}
  | {kind:'group';key:string;activityAt:number;source:ArkmeSourceItem;entryKey:string;entryRef:string;isOwner?:boolean}
export interface TeamWorkspacePage extends TeamGroupPage<TeamWorkspaceEntry> {
  complete:boolean;unavailableSources:string[];resetRequired:boolean
}
export interface TeamGroupOccurrence {ref:string;key:string;sequence:number;occurredAt:number}
export interface TeamGroupOccurrencePage extends TeamGroupPage<TeamGroupOccurrence> {source:ArkmeSourceItem}
export interface TeamWorkspaceFolderGroup {
 sourceKey:string;unread:number;lastSeq:number
 title?:string;activityAt?:number;muted?:boolean;privacyLocked?:boolean
 effectiveUnread?:number;hasPersonalMembership?:boolean
 ownerKind?:GroupOwnerKind;membershipRole?:'owner'|'member'
 /** True when this folder's team is the canonical group owner. */
 isOwnerTeam?:boolean
}
export interface TeamWorkspaceFolder {
 channel:import('./team-app-contract.js').TeamChannel
 activityAt:number;preview?:string;unread:number;groupCount:number;hasPublished:boolean
 effectiveUnread?:number;hasMutedUnread?:boolean
 groups:TeamWorkspaceFolderGroup[]
}
export type TeamWorkspaceRequest =
  | {operation:'folders';teamRef?:string}
  | {operation:'resolve-entries';teamRef:string;entries:import('./team-entry-preference-contract.js').TeamEntryReference[]}
  | {operation:'preferences';action:'query';params:{entries:import('./team-entry-preference-contract.js').TeamEntryReference[]}}
  | {operation:'preferences';action:'list';params:{cursor?:string}}
  | {operation:'preferences';action:'change';params:Omit<import('./team-entry-preference-contract.js').TeamEntryPreferenceCommand,'scope'>}
  | {operation:'page';teamRef:string;cursor?:string;limit?:number}
  | {operation:'cards';conversationRef:string;cursor?:string;limit?:number}
  | {operation:'occurrences';conversationRef:string;cardRef:string;cursor?:string;limit?:number}
  | {operation:'locate';anchorRef:string}
export type TeamWorkspaceResponse=TeamWorkspaceFolder[]|import('./team-entry-preference-contract.js').TeamEntryPreferencePage|TeamWorkspacePage|TeamGroupPage<TeamGroupSourceCard>|TeamGroupOccurrencePage|{source:ArkmeSourceItem;item:import('./types.js').ArkmeTimelineItem}
