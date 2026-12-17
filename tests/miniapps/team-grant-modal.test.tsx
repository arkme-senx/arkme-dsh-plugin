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

  it('renders team_intake:{read,write,manage} labels, disclosures, selected_teams pickers, read-dependency sync, and opens trusted task form URLs via window.open', async () => {
    expect(isTeamRangeGrantScope('team_intake:read')).toBe(true)
    expect(isTeamRangeGrantScope('team_intake:write')).toBe(true)
    expect(isTeamRangeGrantScope('team_intake:manage')).toBe(true)

    const intakeSession = makeTeamSession({
      sessionId: 'sess_intake_modal_1',
      name: '团队需求中枢',
      permissions: [
        { scope: 'team_intake:read', required: false, default_range: 'selected_teams', reason: '读取已授权团队需求与知识库' },
        { scope: 'team_intake:write', required: false, default_range: 'selected_teams', reason: '协作流转团队需求' },
        { scope: 'team_intake:manage', required: false, default_range: 'selected_teams', reason: '管理团队需求项目与表单绑定' },
      ],
    })

    let bridgeReplyMode: 'renderer_fallback' | 'host_opened' = 'renderer_fallback'
    mocks.callArkme.mockImplementation(async (op: string, params?: Record<string, unknown>) => {
      if (op === 'team.app.teams') return SAMPLE_TEAMS
      if (op === 'miniapps.desktop.grant') {
        return {
          ...intakeSession,
          grantsConfirmed: true,
          grantRevision: 1,
          grantedPermissions: (params?.grants as DesktopMiniAppSessionSummary['grantedPermissions']) ?? [],
        }
      }
      if (op === 'miniapps.desktop.bridge') {
        const reqId = String((params?.envelope as { id?: string } | undefined)?.id ?? 'f1')
        return {
          reply: {
            v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method: 'mp.ui.openTaskForm',
            result: { ok: true, data: { opened: true, code: 'form_01', url: 'https://jotmo-app.senguo.me/f/form_01' }, error: null, meta: {} },
          },
          ...(bridgeReplyMode === 'renderer_fallback' ? { openUrl: 'https://jotmo-app.senguo.me/f/form_01' } : {}),
        }
      }
      return { opened: true }
    })

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({} as Window))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={intakeSession} onClose={() => {}} />)
      })
      await act(async () => {
        await Promise.resolve()
      })

      const consent = document.querySelector('[data-miniapp-consent="true"]')
      expect(consent?.textContent).toContain('读取团队需求与知识库')
      expect(consent?.textContent).toContain('读取已授权团队的需求池、项目列表、知识库、采集规范与检索自测结果')
      expect(consent?.textContent).toContain('协作处理团队需求')
      expect(consent?.textContent).toContain('在已授权团队中确认、更新、流转和合并需求池条目')
      expect(consent?.textContent).toContain('管理团队需求项目与知识库')
      expect(consent?.textContent).toContain('Arko 收集表单绑定与连接器令牌（仅团队管理员可操作）')

      // Checking optional team_intake:write automatically enables team_intake:read
      const writeToggle = document.querySelector('[data-miniapp-optional-scope="team_intake:write"]') as HTMLInputElement
      const readToggle = document.querySelector('[data-miniapp-optional-scope="team_intake:read"]') as HTMLInputElement
      expect(readToggle.checked).toBe(false)
      await act(async () => { writeToggle.click() })
      expect(writeToggle.checked).toBe(true)
      expect(readToggle.checked).toBe(true)

      // Unchecking team_intake:read automatically disables team_intake:write
      await act(async () => { readToggle.click() })
      expect(readToggle.checked).toBe(false)
      expect(writeToggle.checked).toBe(false)

      // Re-enable write (which re-enables read), select Alpha team, then test F5 subset invariant:
      // checking Beta on write unions Beta into read; unchecking Beta on read removes Beta from write.
      await act(async () => { writeToggle.click() })
      const alphaReadCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:read:${SAMPLE_TEAMS[0]!.teamRef}"]`,
      ) as HTMLInputElement
      expect(alphaReadCb).not.toBeNull()
      await act(async () => { alphaReadCb.click() })

      const betaWriteCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:write:${SAMPLE_TEAMS[1]!.teamRef}"]`,
      ) as HTMLInputElement
      const betaReadCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:read:${SAMPLE_TEAMS[1]!.teamRef}"]`,
      ) as HTMLInputElement
      await act(async () => { betaWriteCb.click() })
      expect(betaWriteCb.checked).toBe(true)
      expect(betaReadCb.checked).toBe(true)

      await act(async () => { betaReadCb.click() })
      expect(betaReadCb.checked).toBe(false)
      expect(betaWriteCb.checked).toBe(false)

      const approveBtn = document.querySelector('[data-miniapp-consent-approve="true"]') as HTMLButtonElement
      expect(approveBtn.disabled).toBe(false)
      await act(async () => { approveBtn.click() })

      const grantCall = mocks.callArkme.mock.calls.find(([op]) => op === 'miniapps.desktop.grant')
      const submittedPayload = grantCall?.[1] as { grants: Array<Record<string, unknown>> }
      expect(submittedPayload.grants).toEqual([
        { scope: 'team_intake:read', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
        { scope: 'team_intake:write', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
      ])

      const iframe = document.querySelector('iframe') as HTMLIFrameElement
      const postedReplies: Array<Record<string, unknown>> = []
      const postMsgSpy = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((data: unknown) => {
        if (data && typeof data === 'object' && (data as { __arkme_miniapp_bridge_res__?: boolean }).__arkme_miniapp_bridge_res__) {
          postedReplies.push((data as { reply: Record<string, unknown> }).reply)
        }
      })

      const dispatchOpenForm = async (id: string) => {
        await act(async () => {
          window.dispatchEvent(new MessageEvent('message', {
            source: iframe.contentWindow,
            data: {
              __arkme_miniapp_bridge_req__: true,
              sessionId: intakeSession.sessionId,
              envelope: {
                v: 1, type: 'request', id, source: 'web', target: 'host',
                method: 'mp.ui.openTaskForm',
                params: { code: 'form_01' },
              },
            },
          }))
          await Promise.resolve()
          await Promise.resolve()
        })
      }

      // Case 1: renderer fallback window.open succeeds -> posts ok reply
      await dispatchOpenForm('f_ok')
      expect(openSpy).toHaveBeenCalledWith('https://jotmo-app.senguo.me/f/form_01', '_blank', 'noopener,noreferrer')
      expect(postedReplies.at(-1)?.result).toMatchObject({ ok: true, data: { opened: true, code: 'form_01' } })

      // Case 2 (F4): renderer fallback window.open returns null (popup blocked) -> posts popup_blocked error instead of opened:true
      openSpy.mockReturnValueOnce(null)
      await dispatchOpenForm('f_blocked')
      expect(postedReplies.at(-1)?.result).toMatchObject({
        ok: false,
        data: null,
        error: { code: 'popup_blocked', message: '浏览器拦截了弹窗，请允许弹窗或复制链接打开' },
        meta: { url: 'https://jotmo-app.senguo.me/f/form_01' },
      })

      // Case 3 (F1): host already opened URL directly (openUrl omitted) -> skips window.open and posts ok reply
      const openCallsBeforeHost = openSpy.mock.calls.length
      bridgeReplyMode = 'host_opened'
      await dispatchOpenForm('f_host')
      expect(openSpy.mock.calls.length).toBe(openCallsBeforeHost)
      expect(postedReplies.at(-1)?.result).toMatchObject({ ok: true, data: { opened: true, code: 'form_01' } })

      postMsgSpy.mockRestore()
    } finally {
      openSpy.mockRestore()
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('clamps peer-propagated team_intake:write/manage to team_intake:read when storage:team adds another team', async () => {
    const mixedSession = makeTeamSession({
      sessionId: 'sess_intake_peer_clamp_1',
      name: '团队需求中枢（含团队存储）',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '保存团队视图配置' },
        { scope: 'team_intake:read', required: true, default_range: 'selected_teams', reason: '读取已授权团队需求' },
        { scope: 'team_intake:write', required: true, default_range: 'selected_teams', reason: '协作流转已授权团队需求' },
        { scope: 'team_intake:manage', required: false, default_range: 'selected_teams', reason: '管理团队需求项目' },
      ],
    })

    mocks.callArkme.mockImplementation(async (op: string, params?: Record<string, unknown>) => {
      if (op === 'team.app.teams') return SAMPLE_TEAMS
      if (op === 'miniapps.desktop.grant') {
        return {
          ...mixedSession,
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
        root.render(<ArkmeMiniAppPlayerModal session={mixedSession} onClose={() => {}} />)
      })
      await act(async () => {
        await Promise.resolve()
      })

      // Step 1: Manually edit team_intake:read to [Alpha] (propagates [Alpha] to storage:team & team_intake:write)
      const alphaReadCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:read:${SAMPLE_TEAMS[0]!.teamRef}"]`,
      ) as HTMLInputElement
      await act(async () => { alphaReadCb.click() })

      // Step 2: Check Beta on storage:team -> storage:team becomes [Alpha, Beta],
      // but unedited team_intake:write MUST remain clamped to [Alpha] (subset of team_intake:read).
      const betaStorageCb = document.querySelector(
        `[data-miniapp-team-checkbox="storage:team:${SAMPLE_TEAMS[1]!.teamRef}"]`,
      ) as HTMLInputElement
      await act(async () => { betaStorageCb.click() })

      const betaWriteCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:write:${SAMPLE_TEAMS[1]!.teamRef}"]`,
      ) as HTMLInputElement
      const alphaWriteCb = document.querySelector(
        `[data-miniapp-team-checkbox="team_intake:write:${SAMPLE_TEAMS[0]!.teamRef}"]`,
      ) as HTMLInputElement
      expect(betaStorageCb.checked).toBe(true)
      expect(alphaWriteCb.checked).toBe(true)
      expect(betaWriteCb.checked).toBe(false)

      // Step 3: Approve succeeds cleanly and submits write=[Alpha] subset of read=[Alpha], storage=[Alpha, Beta]
      const approveBtn = document.querySelector('[data-miniapp-consent-approve="true"]') as HTMLButtonElement
      expect(approveBtn.disabled).toBe(false)
      await act(async () => { approveBtn.click() })

      const grantCall = mocks.callArkme.mock.calls.find(([op]) => op === 'miniapps.desktop.grant')
      expect(grantCall).toBeDefined()
      const submittedPayload = grantCall?.[1] as { grants: Array<Record<string, unknown>> }
      expect(submittedPayload.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef, SAMPLE_TEAMS[1]!.teamRef] },
        { scope: 'team_intake:read', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
        { scope: 'team_intake:write', range: 'selected_teams', allowedTeamRefs: [SAMPLE_TEAMS[0]!.teamRef] },
      ])
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
