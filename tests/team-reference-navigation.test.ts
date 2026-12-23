import { describe, expect, it, vi } from 'vitest'
import type { ArkmeTeam } from '../src/types.js'
const call = vi.hoisted(() => vi.fn())
vi.mock('../src/client/api.js', () => ({ callArkme: call }))
import { appTeamReference } from '../src/client/redesign/contacts/team-reference-navigation.js'

const app = { teamRef: 'team-app-team.encrypted', jotmoId: 'team_unique', name: '重复名称' } as ArkmeTeam
const openapiTeam = { ...app, teamRef: `team_v1_${'a'.repeat(32)}` }
describe('navigation between existing Team owners', () => {
  it('returns to the App team by its public ID, never by its name', async () => {
    call.mockImplementation(async operation => operation === 'team.members.list'
      ? { team: openapiTeam } : [{ ...app, teamRef: 'wrong', jotmoId: 'other' }, app])
    expect(await appTeamReference(openapiTeam.teamRef, new AbortController().signal)).toBe(app.teamRef)
  })
})
