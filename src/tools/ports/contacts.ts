import type { ArkmeContactAddResult, ArkmeContactSearchResult, ArkmeOpenPrivateChatResult } from '../../types.js'

export interface ArkmeContactToolPort {
  joinContactTeam(jotmoId: string, requestUid: string, signal?: AbortSignal): Promise<{ state: string }>
  setTeamMemberRole(userRef: string, role: 'admin' | 'member', signal?: AbortSignal): Promise<{ status: 'ok' }>
  setMyTeamNickname(teamRef: string, nickname: string, signal?: AbortSignal): Promise<import('../../team-app-contract.js').TeamMemberNicknameUpdateResult>
  getTeamProfileByRef(teamRef: string, signal?: AbortSignal): Promise<{ name: string; jotmoId: string }>
  getTeamExternalInvite(teamRef: string, signal?: AbortSignal): Promise<import('../../team-app-contract.js').TeamExternalInviteResponse>
  manageTeamExternalInvite(
    input: {
      teamRef: string
      action: 'create' | 'rotate' | 'enable' | 'disable' | 'update'
      maxUses?: number
      expiresDays?: number
    },
    signal?: AbortSignal,
  ): Promise<import('../../team-app-contract.js').TeamExternalInviteResponse>
  getTeamHardwareAccessStatus(teamRef: string, signal?: AbortSignal): Promise<import('../../team-app-contract.js').TeamHardwareSelfStatusResult>
  openTeamHardwareDoor(
    input: {
      teamRef: string
      deviceId: string
      idempotencyKey: string
      expectedCapabilitiesVersion: string
      doorNo?: number
      timeoutMs?: number
    },
    signal?: AbortSignal,
  ): Promise<{ job: import('../../team-app-contract.js').TeamHardwareJobView }>
  getTeamHardwareDoorJob(teamRef: string, jobId: string, signal?: AbortSignal): Promise<{ job: import('../../team-app-contract.js').TeamHardwareJobView }>
  setTeamHardwareDoorPolicy(
    input: {
      teamRef: string
      deviceId: string
      expectedBindingEpoch: number
      expectedCapabilitiesVersion: string
      policy: import('../../team-app-contract.js').TeamHardwareDoorOpenPolicy
      allowedUserIds?: number[]
    },
    signal?: AbortSignal,
  ): Promise<{ deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }>

  searchContact(identifier: string, options?: { signal?: AbortSignal }): Promise<ArkmeContactSearchResult>
  addContact(
    contactRef: string,
    options?: { remark?: string; requestUid?: string; signal?: AbortSignal },
  ): Promise<ArkmeContactAddResult>
  openPrivateChatFromContact(contactRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeOpenPrivateChatResult>
}
