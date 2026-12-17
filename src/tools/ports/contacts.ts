import type { ArkmeContactAddResult, ArkmeContactSearchResult, ArkmeOpenPrivateChatResult } from '../../types.js'

export interface ArkmeContactToolPort {
  joinContactTeam(jotmoId: string, requestUid: string, signal?: AbortSignal): Promise<{ state: string }>
  setTeamMemberRole(userRef: string, role: 'admin' | 'member', signal?: AbortSignal): Promise<{ status: 'ok' }>

  searchContact(identifier: string, options?: { signal?: AbortSignal }): Promise<ArkmeContactSearchResult>
  addContact(
    contactRef: string,
    options?: { remark?: string; requestUid?: string; signal?: AbortSignal },
  ): Promise<ArkmeContactAddResult>
  openPrivateChatFromContact(contactRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeOpenPrivateChatResult>
}
