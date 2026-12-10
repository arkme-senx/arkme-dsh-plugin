// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

import {
  ArkmeMiniAppPlayerModal,
  buildInitialSelectedGrants,
  isTeamRangeGrantScope,
} from '../../src/client/ArkmeMiniAppPlayerModal.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import type { ArkmeTeam } from '../../src/types.js'

const SAMPLE_TEAMS: ArkmeTeam[] = [
  {
    key: 'hmac-team-a',
    teamRef: 'team-app-team.opaque-ref-alpha',
    name: '核心研发组',
    jotmoId: 'core_dev',
    currentUserRole: 'owner',
    avatar: { mode: 'default', key: 'k1' },
    createdAtMillis: 1700000000000,
    updatedAtMillis: 1700000000000,
  },
  {
    key: 'hmac-team-b',
    teamRef: 'team-app-team.opaque-ref-beta',
    name: '产品设计组',
    jotmoId: 'prod_design',
    currentUserRole: 'member',
    avatar: { mode: 'custom', key: 'team_avatar_asset://k2', imageRef: 'img-ref-2' },
    createdAtMillis: 1700000000000,
    updatedAtMillis: 1700000000000,
  },
]

function makeTeamSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess_team_modal_1',
    sourceKind: 'cloud',
    extensionId: 'mp-dddddddddddddddddddddddddddddddd',
    name: '团队看板与协作',
    description: '团队共享集合与 AI 看板',
    version: '1.0.0',
    entry: 'index.html',
    previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_team_modal_1/index.html',
    display: { layout: 'responsive', ui_kit: 'arkme-v1' },
    storageSchemaVersion: 1,
    grantsConfirmed: false,
    grantRevision: 0,
    grantedPermissions: [],
    permissions: [
      { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '保存团队共享待办与文档' },
      { scope: 'team_agent:read', required: true, default_range: 'selected_teams', reason: '读取所选团队 AI 作战看板' },
      { scope: 'team_agent:write', required: false, default_range: 'selected_teams', reason: '处置所选团队告警' },
    ],
    createdAt: Date.now(),
    ...overrides,
  }
}

beforeEach(() => {
  mocks.callArkme.mockReset()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ArkmeMiniAppPlayerModal team grant UI (selected_teams & storage:team)', () => {
  it('classifies team range scopes, renders storage:team disclosure & team picker, syncs sibling scopes, enforces >=1 team, and submits opaque teamRefs only', async () => {
    expect(isTeamRangeGrantScope('storage:team')).toBe(true)
    expect(isTeamRangeGrantScope('team_agent:read')).toBe(true)
    expect(isTeamRangeGrantScope('team_agent:write')).toBe(true)
    expect(isTeamRangeGrantScope('team_agent:manage')).toBe(true)
    expect(isTeamRangeGrantScope('storage:private')).toBe(false)

    const session = makeTeamSession()
    const initial = buildInitialSelectedGrants(session)
    expect(initial['storage:team']).toEqual({ enabled: true, range: 'selected_teams', allowedTeamRefs: [] })
    expect(initial['team_agent:read']).toEqual({ enabled: true, range: 'selected_teams', allowedTeamRefs: [] })
    expect(initial['team_agent:write']).toEqual({ enabled: false, range: 'selected_teams', allowedTeamRefs: [] })

    mocks.callArkme.mockImplementation(async (op: string, params?: Record<string, unknown>) => {
      if (op === 'team.app.teams') return SAMPLE_TEAMS
      if (op === 'miniapps.desktop.grant') {
        return {
          ...session,
          grantsConfirmed: true,
          grantRevision: 1,
          grantedPermissions: (params?.grants as DesktopMiniAppSessionSummary['grantedPermissions']) ?? [],
        }
      }
      return { opened: true }
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
      })
      await act(async () => {
        await Promise.resolve()
      })

      const consent = document.querySelector('[data-miniapp-consent="true"]')
      expect(consent?.textContent).toContain('读写团队共享集合数据')
      expect(consent?.textContent).toContain('核心研发组')
      expect(consent?.textContent).toContain('所有者')
      expect(consent?.textContent).toContain('产品设计组')
      expect(consent?.textContent).toContain('成员')
      expect(consent?.textContent).toContain('请至少勾选 1 个团队')

      // Confirm button is disabled until at least 1 team is selected for each enabled selected_teams scope
      const approveBtn = document.querySelector('[data-miniapp-consent-approve="true"]') as HTMLButtonElement
      expect(approveBtn.disabled).toBe(true)

      // Checking team Alpha on storage:team automatically syncs to sibling team_agent:read
      const storageAlphaCb = document.querySelector(
        `[data-miniapp-team-checkbox="storage:team:${SAMPLE_TEAMS[0]!.teamRef}"]`,
      ) as HTMLInputElement
      expect(storageAlphaCb).not.toBeNull()
      await act(async () => {
        storageAlphaCb.click()
      })

      const agentAlphaCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_agent:read:${SAMPLE_TEAMS[0]!.teamRef}"]`,
      ) as HTMLInputElement
      expect(agentAlphaCb.checked).toBe(true)
      expect(approveBtn.disabled).toBe(false)

      // Submit grants -> sends opaque allowedTeamRefs ONLY (ZERO numeric team_ids)
      await act(async () => {
        approveBtn.click()
      })
      const grantCall = mocks.callArkme.mock.calls.find(([op]) => op === 'miniapps.desktop.grant')
      expect(grantCall).toBeDefined()
      const submittedPayload = grantCall?.[1] as { grants: Array<Record<string, unknown>> }
      expect(JSON.stringify(submittedPayload)).not.toContain('allowed_team_ids')
      expect(submittedPayload.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
        { scope: 'team_agent:read', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
      ])
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('preserves smooth compatibility for legacy range="all" users and hydrates existing selected_teams via miniapps.desktop.grant-teams', async () => {
    const legacySession = makeTeamSession({
      sessionId: 'sess_legacy_all',
      grantedPermissions: [
        { scope: 'storage:team', range: 'all' },
        { scope: 'team_agent:read', range: 'all' },
      ],
    })
    const legacyInit = buildInitialSelectedGrants(legacySession)
    expect(legacyInit['storage:team']).toEqual({ enabled: true, range: 'all' })
    expect(legacyInit['team_agent:read']).toEqual({ enabled: true, range: 'all' })

    const hydratedSession = makeTeamSession({
      sessionId: 'sess_hydrate_selected',
      grantedPermissions: [
        { scope: 'storage:team', range: 'selected_teams', allowedTeamCount: 1 },
        { scope: 'team_agent:read', range: 'selected_teams', allowedTeamCount: 1 },
      ],
    })
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'team.app.teams') return SAMPLE_TEAMS
      if (op === 'miniapps.desktop.grant-teams') {
        return {
          teams: SAMPLE_TEAMS,
          grantedTeamRefsByScope: {
            'storage:team': [SAMPLE_TEAMS[1]!.teamRef],
            'team_agent:read': [SAMPLE_TEAMS[1]!.teamRef],
          },
        }
      }
      return { opened: true }
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={hydratedSession} onClose={() => {}} />)
      })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      const betaStorageCb = document.querySelector(
        `[data-miniapp-team-checkbox="storage:team:${SAMPLE_TEAMS[1]!.teamRef}"]`,
      ) as HTMLInputElement
      expect(betaStorageCb?.checked).toBe(true)
      const approveBtn = document.querySelector('[data-miniapp-consent-approve="true"]') as HTMLButtonElement
      expect(approveBtn.disabled).toBe(false)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
