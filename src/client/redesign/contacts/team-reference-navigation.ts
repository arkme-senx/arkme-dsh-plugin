import type { ArkmeTeam, ArkmeTeamMemberPage } from '../../../types.js'
import { callArkme } from '../../api.js'
import { teamText as tr } from '../../team-messaging-i18n.js'

// App and OpenAPI references have different owners. Join by the unique public
// account ID through existing authorized queries, never by a display name.
export async function appTeamReference(reference: string, signal: AbortSignal): Promise<string> {
  if (!reference.startsWith('team_v1_')) return reference
  const page = await callArkme<ArkmeTeamMemberPage>('team.members.list', { teamRef: reference, limit: 1 }, signal)
  const teams = await callArkme<ArkmeTeam[]>('team.app.teams', {}, signal)
  signal.throwIfAborted()
  const matches = teams.filter(team => team.jotmoId === page.team.jotmoId)
  if (matches.length !== 1) throw new Error(tr('团队身份已变化，请重新打开团队'))
  return matches[0]!.teamRef
}
