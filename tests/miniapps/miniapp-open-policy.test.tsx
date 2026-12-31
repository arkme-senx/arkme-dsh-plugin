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

import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import {
  evaluateDesktopMiniAppOpenPolicy,
  hasDesktopCrossBoundaryCoexistenceConflict,
  type DesktopMiniAppSessionSummary,
} from '../../src/miniapps/desktop-runtime.js'

describe('Desktop MiniApp Open Policy v2 (1B redline-safe direct open & single-card UX)', () => {
  it('detects cross-boundary coexistence conflict while allowing dingtalk_archive:bound_read + bind', () => {
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['storage:team', 'record:read'])).toBe(true)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['team_intake:read', 'arrangement:read'])).toBe(true)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['hardware:control', 'chat:read'])).toBe(true)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['dingtalk_archive:bound_read', 'storage:team'])).toBe(true)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['dingtalk_archive:bound_read', 'team_agent:write'])).toBe(true)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['dingtalk_archive:bound_read', 'dingtalk_archive:bind'])).toBe(false)
    expect(hasDesktopCrossBoundaryCoexistenceConflict(['storage:private', 'record:read', 'ai:complete'])).toBe(false)
  })

  it('R1 security regressions: strict launchTeamId narrowing, deferred_scopes exclusion, missing required fail-closed, and explicit private check', () => {
    // 1. launchTeamId auto-bind MUST narrow to selected_teams:[88] even when manifest declares default_range="all".
    const teamPerms = [
      { scope: 'team_intake:read', default_range: 'all', reason: '读取需求', required: true },
      { scope: 'team_intake:write', default_range: 'all', reason: '处理需求', required: false },
    ]
    const teamPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '团队需求中枢',
      trustTier: 'community',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        first_party_official: true,
        redline_safe: true,
        prompt_scopes: ['team_intake:read', 'team_intake:write'],
      },
      manifest: { name: '团队需求中枢', permissions: teamPerms },
      normalizedPermissions: teamPerms,
      hasAcknowledgedPublicSocial: false,
      launchTeamId: 88,
      extensionId: 'mp-11223344556677889900aabbccddeeff',
    })
    expect(teamPlan.planMode).toBe('direct_open')
    expect(teamPlan.autoGrants).toEqual([
      { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [88] },
      { scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [88] },
    ])

    // 2. single_card MUST exclude all deferred_scopes (including optional high-sensitivity scopes like chat:read).
    const deferredPerms = [
      { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
      { scope: 'chat:read', default_range: 'selected_chats', reason: '可选聊天分析', required: false },
      { scope: 'pipeline:run', default_range: 'all', reason: '后台管线', required: false },
    ]
    const scPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '延迟权限测试',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        redline_safe: true,
        deferred_scopes: ['chat:read', 'pipeline:run'],
        prompt_scopes: ['record:read'],
      },
      manifest: { name: '延迟权限测试', permissions: deferredPerms },
      normalizedPermissions: deferredPerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-223344556677889900aabbccddeeff11',
    })
    expect(scPlan.planMode).toBe('single_card')
    expect(scPlan.singleCardBaseGrants?.map((g) => g.scope)).toEqual(['record:read'])
    expect(scPlan.singleCardPickerScopes).toEqual([])
    expect(scPlan.singleCardDeferredScopes).toContain('chat:read')

    // 3. direct_auto missing non-deferrable required scope MUST fail-closed to single_card.
    const missingReqPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '缺必需权限测试',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        auto_grants: [],
      },
      manifest: { name: '缺必需权限测试', permissions: [{ scope: 'record:read', default_range: 'all', reason: '读取', required: true }] },
      normalizedPermissions: [{ scope: 'record:read', default_range: 'all', reason: '读取', required: true }],
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-3344556677889900aabbccddeeff1122',
    })
    expect(missingReqPlan.planMode).toBe('single_card')

    // 4. owner_private MUST require explicit isExplicitPrivate=true (missing visibility cannot self-attest private).
    const writePerms = [{ scope: 'record:write', default_range: 'all', reason: '写快记', required: true }]
    const missingVisPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '缺可见性测试',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: false,
      isExplicitPrivate: false,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        owner_private: true,
        redline_safe: true,
        auto_grants: [{ scope: 'record:write', range: 'all' }],
      },
      manifest: { name: '缺可见性测试', permissions: writePerms },
      normalizedPermissions: writePerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-44556677889900aabbccddeeff112233',
    })
    expect(missingVisPlan.planMode).toBe('single_card')

    // 5. R2 F1: Upgrades with priorSaved narrowed topics grant MUST fall back to legacy upgrade UI (never widen to all in single_card).
    const upgradeTopicsPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '主题升级测试',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        redline_safe: true,
        prompt_scopes: ['record:read', 'ai:complete'],
      },
      manifest: {
        name: '主题升级测试',
        permissions: [
          { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
          { scope: 'ai:complete', default_range: 'all', reason: 'AI 分析', required: true },
        ],
      },
      normalizedPermissions: [
        { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
        { scope: 'ai:complete', default_range: 'all', reason: 'AI 分析', required: true },
      ],
      hasAcknowledgedPublicSocial: true,
      priorSaved: {
        extensionId: 'mp-556677889900aabbccddeeff11223344',
        grants: [{ scope: 'record:read', range: 'topics', allowed_topic_uids: ['topic-a'] }],
        declaredScopes: ['record:read'],
      },
      extensionId: 'mp-556677889900aabbccddeeff11223344',
    })
    expect(upgradeTopicsPlan.planMode).toBe('legacy')

    // 6. R2 F2: Team launchTeamId auto-bind with priorSaved range="all" narrows to [88]; priorSaved for different team [77] falls back to legacy.
    const priorAllTeamPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '团队需求中枢',
      trustTier: 'community',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        first_party_official: true,
        redline_safe: true,
        prompt_scopes: ['team_intake:read'],
      },
      manifest: { name: '团队需求中枢', permissions: [{ scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取', required: true }] },
      normalizedPermissions: [{ scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取', required: true }],
      hasAcknowledgedPublicSocial: false,
      launchTeamId: 88,
      priorSaved: {
        extensionId: 'mp-6677889900aabbccddeeff1122334455',
        grants: [{ scope: 'team_intake:read', range: 'all' }],
        declaredScopes: ['team_intake:read'],
        declaredRequiredScopes: ['team_intake:read'],
      },
      extensionId: 'mp-6677889900aabbccddeeff1122334455',
    })
    expect(priorAllTeamPlan.planMode).toBe('direct_open')
    expect(priorAllTeamPlan.autoGrants).toEqual([{ scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [88] }])

    const priorOtherTeamPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '团队需求中枢',
      trustTier: 'community',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        first_party_official: true,
        redline_safe: true,
        prompt_scopes: ['team_intake:read'],
      },
      manifest: { name: '团队需求中枢', permissions: [{ scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取', required: true }] },
      normalizedPermissions: [{ scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取', required: true }],
      hasAcknowledgedPublicSocial: false,
      launchTeamId: 88,
      priorSaved: {
        extensionId: 'mp-6677889900aabbccddeeff1122334455',
        grants: [{ scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [77] }],
        declaredScopes: ['team_intake:read'],
      },
      extensionId: 'mp-6677889900aabbccddeeff1122334455',
    })
    expect(priorOtherTeamPlan.planMode).toBe('legacy')
  })

  it('direct-opens official first-party apps and defers required pipeline:run to provisional mode', () => {
    const perms = [
      { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
      { scope: 'storage:private', default_range: 'created_by_app', reason: '保存目标', required: true },
      { scope: 'pipeline:run', default_range: 'all', reason: '后台管线', required: true },
      { scope: 'notification:send', default_range: 'all', reason: '提醒', required: false },
    ]
    const plan = evaluateDesktopMiniAppOpenPolicy({
      appName: '目标追踪',
      trustTier: 'community',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_provisional',
        reason: 'first_party_official',
        first_party_official: true,
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
        ],
        deferred_scopes: ['notification:send', 'pipeline:run'],
        grant_mode: 'provisional',
      },
      manifest: {
        name: '目标追踪',
        permissions: perms,
      },
      normalizedPermissions: perms,
      hasAcknowledgedPublicSocial: false,
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
    })
    expect(plan.planMode).toBe('direct_open')
    expect(plan.grantMode).toBe('provisional')
    expect(plan.autoGrants?.map((g) => g.scope)).toEqual(['record:read', 'storage:private'])
  })

  it('auto-binds official team-intake when launchTeamId is present, else returns single_card picker', () => {
    const perms = [
      { scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取团队需求', required: true },
      { scope: 'team_intake:write', default_range: 'selected_teams', reason: '协作处理', required: false },
    ]
    const baseInput = {
      appName: '团队需求中枢',
      trustTier: 'community' as const,
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'single_card',
        reason: 'official_requires_context',
        first_party_official: true,
        redline_safe: true,
        prompt_scopes: ['team_intake:read', 'team_intake:write'],
      },
      manifest: { name: '团队需求中枢', permissions: perms },
      normalizedPermissions: perms,
      hasAcknowledgedPublicSocial: false,
      extensionId: 'mp-11223344556677889900aabbccddeeff',
    }
    const teamBound = evaluateDesktopMiniAppOpenPolicy({ ...baseInput, launchTeamId: 88 })
    expect(teamBound.planMode).toBe('direct_open')
    expect(teamBound.autoGrants).toEqual([
      { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [88] },
      { scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [88] },
    ])

    const marketLaunch = evaluateDesktopMiniAppOpenPolicy(baseInput)
    expect(marketLaunch.planMode).toBe('single_card')
    expect(marketLaunch.singleCardPickerScopes).toEqual(['team_intake:read', 'team_intake:write'])
  })

  it('enforces 1B public zero-AI redline, one-time social notice, and fail-closed downgrade on community AI+read', () => {
    const readOnlyPerms = [
      { scope: 'record:read', default_range: 'all', reason: '展示趋势', required: true },
      { scope: 'storage:private', default_range: 'created_by_app', reason: '配置', required: true },
    ]
    const firstPublic = evaluateDesktopMiniAppOpenPolicy({
      appName: '社区只读看板',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'community_l2_readonly_zero_egress',
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
        ],
      },
      manifest: { name: '社区只读看板', permissions: readOnlyPerms },
      normalizedPermissions: readOnlyPerms,
      hasAcknowledgedPublicSocial: false,
      extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })
    expect(firstPublic.planMode).toBe('one_time_social')

    const afterSocialAck = evaluateDesktopMiniAppOpenPolicy({
      appName: '社区只读看板',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'community_l2_readonly_zero_egress',
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
        ],
      },
      manifest: { name: '社区只读看板', permissions: readOnlyPerms },
      normalizedPermissions: readOnlyPerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })
    expect(afterSocialAck.planMode).toBe('direct_open')

    // Fail-closed client check: buggy server returning direct_auto for community record:read + ai:complete MUST downgrade to single_card.
    const aiPerms = [
      ...readOnlyPerms,
      { scope: 'ai:complete', default_range: 'all', reason: 'AI 摘要', required: true },
    ]
    const failClosed = evaluateDesktopMiniAppOpenPolicy({
      appName: '社区 AI 助手',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'buggy_server',
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'ai:complete', range: 'all' },
        ],
      },
      manifest: { name: '社区 AI 助手', permissions: aiPerms },
      normalizedPermissions: aiPerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    })
    expect(failClosed.planMode).toBe('single_card')
    expect(failClosed.singleCardUsesAI).toBe(true)

    // Ungranted required:false optional capabilities (e.g. location:attest, tag:manage, ai:complete)
    // do not block public community direct_open, while auto-granted optional ai:complete still fails closed.
    const withOptionalCaps = [
      ...readOnlyPerms,
      { scope: 'location:attest', default_range: 'all', reason: '可选定位证明', required: false },
      { scope: 'tag:manage', default_range: 'all', reason: '可选标签整理', required: false },
      { scope: 'ai:complete', default_range: 'all', reason: '可选 AI 摘要', required: false },
    ]
    const optionalDirectOpen = evaluateDesktopMiniAppOpenPolicy({
      appName: '社区只读工具',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'community_l2_readonly_plus_optional',
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
        ],
      },
      manifest: { name: '社区只读工具', permissions: withOptionalCaps },
      normalizedPermissions: withOptionalCaps,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-cccccccccccccccccccccccccccccccc',
    })
    expect(optionalDirectOpen.planMode).toBe('direct_open')

    const optionalAutoGrantedAI = evaluateDesktopMiniAppOpenPolicy({
      appName: '社区只读工具',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'buggy_auto_grant_optional_ai',
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'ai:complete', range: 'all' },
        ],
      },
      manifest: { name: '社区只读工具', permissions: withOptionalCaps },
      normalizedPermissions: withOptionalCaps,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-cccccccccccccccccccccccccccccccc',
    })
    expect(optionalAutoGrantedAI.planMode).toBe('single_card')
  })
})

describe('ArkmeMiniAppPlayerModal one-time social & single-card consent UI', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mocks.callArkme.mockReset()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('renders one-time public social notice with zero checkboxes and submits acknowledgePublicSocial=true', async () => {
    const session: DesktopMiniAppSessionSummary = {
      sessionId: 'sess-social-1',
      sourceKind: 'cloud',
      extensionId: 'mp-cccccccccccccccccccccccccccccccc',
      name: '公开趣味测试',
      description: '零权限趣味测试',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:41234/miniapp-preview/sess-social-1/',
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [{ scope: 'storage:private', default_range: 'created_by_app', reason: '本地记录', required: true }],
      isPublic: true,
      openPlanMode: 'one_time_social',
      singleCardBaseGrants: [{ scope: 'storage:private', range: 'created_by_app' }],
      createdAt: Date.now(),
    }
    mocks.callArkme.mockResolvedValue({ ...session, grantsConfirmed: true, grantedPermissions: session.singleCardBaseGrants! })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    expect(document.body.querySelector('[data-miniapp-one-time-social="true"]')).not.toBeNull()
    expect(document.body.querySelectorAll('input[type="checkbox"]').length).toBe(0)

    const confirmBtn = document.body.querySelector('[data-miniapp-one-time-social-confirm="true"]') as HTMLButtonElement
    expect(confirmBtn).not.toBeNull()
    await act(async () => {
      confirmBtn.click()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'miniapps.desktop.grant',
      expect.objectContaining({
        sessionId: 'sess-social-1',
        acknowledgePublicSocial: true,
        grants: [{ scope: 'storage:private', range: 'created_by_app' }],
      }),
    )
  })

  it('renders single-card plain-language consent with zero checkboxes and allows optional customization toggle', async () => {
    const session: DesktopMiniAppSessionSummary = {
      sessionId: 'sess-single-1',
      sourceKind: 'cloud',
      extensionId: 'mp-dddddddddddddddddddddddddddddddd',
      name: '社区 AI 复盘',
      description: '使用 AI 整理快记',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:41234/miniapp-preview/sess-single-1/',
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [
        { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
        { scope: 'ai:complete', default_range: 'all', reason: 'AI 整理', required: true },
      ],
      isPublic: true,
      openPlanMode: 'single_card',
      singleCardSummary: '为提供核心体验，「社区 AI 复盘」需要读取你的快记，并结合你配置的 AI 模型进行分析或生成。',
      singleCardUsesAI: true,
      singleCardBaseGrants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'ai:complete', range: 'all' },
      ],
      createdAt: Date.now(),
    }

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    expect(document.body.querySelector('[data-miniapp-single-card-consent="true"]')).not.toBeNull()
    expect(document.body.querySelectorAll('input[type="checkbox"]').length).toBe(0)

    // Clicking "查看或自选具体权限" reveals fine-grained checkboxes on demand.
    const customizeBtn = document.body.querySelector('[data-miniapp-single-card-customize="true"]') as HTMLButtonElement
    expect(customizeBtn).not.toBeNull()
    await act(async () => {
      customizeBtn.click()
    })
    expect(document.body.querySelector('[data-miniapp-consent="true"]')).not.toBeNull()

    // Confirming from expanded legacy view on a public community MiniApp MUST still persist acknowledgePublicSocial=true.
    mocks.callArkme.mockResolvedValue({ ...session, grantsConfirmed: true, grantedPermissions: session.singleCardBaseGrants! })
    const legacyConfirmBtn = document.body.querySelector('[data-miniapp-consent-approve="true"]') as HTMLButtonElement
    expect(legacyConfirmBtn).not.toBeNull()
    await act(async () => {
      legacyConfirmBtn.click()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'miniapps.desktop.grant',
      expect.objectContaining({
        sessionId: 'sess-single-1',
        acknowledgePublicSocial: true,
      }),
    )
  })

  it('R3 security regressions: rejects illegal direct_auto grant invariants (team_intake write>read, wechat/dingtalk conflict, manage without read, invalid range)', () => {
    // 1. team_intake:write(all) exceeds team_intake:read(selected_teams:[1]) -> must NOT direct_open
    const intakePerms = [
      { scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取需求', required: true },
      { scope: 'team_intake:write', default_range: 'selected_teams', reason: '写入需求', required: false },
    ]
    const intakeExceeds = evaluateDesktopMiniAppOpenPolicy({
      appName: '官方团队中枢',
      trustTier: 'official',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [
          { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [1] },
          { scope: 'team_intake:write', range: 'all' },
        ],
      },
      manifest: { name: '官方团队中枢', permissions: intakePerms },
      normalizedPermissions: intakePerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1',
    })
    expect(intakeExceeds.planMode).not.toBe('direct_open')

    // 2. wechat_import:manage without wechat_import:read -> must NOT direct_open (fails closed to legacy)
    const wechatManageOnly = [
      { scope: 'wechat_import:manage', default_range: 'all', reason: '管理微信导入', required: true },
    ]
    const managePlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '我的私有微信助手',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: false,
      isExplicitPrivate: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        owner_private: true,
        auto_grants: [{ scope: 'wechat_import:manage', range: 'all' }],
      },
      manifest: { name: '我的私有微信助手', permissions: wechatManageOnly },
      normalizedPermissions: wechatManageOnly,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2',
    })
    expect(managePlan.planMode).toBe('legacy')

    // 3. wechat_import:read + dingtalk_archive:read mutual exclusion -> must NOT direct_open (fails closed to legacy)
    const mutexPerms = [
      { scope: 'wechat_import:read', default_range: 'all', reason: '读微信', required: true },
      { scope: 'dingtalk_archive:read', default_range: 'all', reason: '读钉钉', required: true },
    ]
    const mutexPlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '跨源读取',
      trustTier: 'official',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [
          { scope: 'wechat_import:read', range: 'all' },
          { scope: 'dingtalk_archive:read', range: 'all' },
        ],
      },
      manifest: { name: '跨源读取', permissions: mutexPerms },
      normalizedPermissions: mutexPerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3',
    })
    expect(mutexPlan.planMode).toBe('legacy')

    // 4. storage:private with invalid range='all' -> must NOT direct_open
    const badRangePerms = [
      { scope: 'storage:private', default_range: 'created_by_app', reason: '本地存储', required: true },
    ]
    const badRangePlan = evaluateDesktopMiniAppOpenPolicy({
      appName: '沙箱测试',
      trustTier: 'community',
      firstPartyOfficial: false,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        auto_grants: [{ scope: 'storage:private', range: 'all' }],
      },
      manifest: { name: '沙箱测试', permissions: badRangePerms },
      normalizedPermissions: badRangePerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4',
    })
    expect(badRangePlan.planMode).toBe('single_card')

    // 5. Post-merge invariant: priorSaved narrowed team_intake:read to [1]; newly added optional team_intake:write(all) stays OFF,
    //    while required team_intake:write(all) fails closed to legacy.
    const postMergeOptional = evaluateDesktopMiniAppOpenPolicy({
      appName: '官方团队中枢',
      trustTier: 'official',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [
          { scope: 'team_intake:read', range: 'all' },
          { scope: 'team_intake:write', range: 'all' },
        ],
      },
      manifest: { name: '官方团队中枢', permissions: intakePerms },
      normalizedPermissions: intakePerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5',
      priorSaved: {
        extensionId: 'mp-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5',
        grants: [{ scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [1] }],
        declaredScopes: ['team_intake:read'],
        declaredRequiredScopes: ['team_intake:read'],
      },
    })
    expect(postMergeOptional.planMode).toBe('direct_open')
    expect(postMergeOptional.autoGrants).toEqual([
      { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [1] },
    ])
    const requiredIntakePerms = [
      { scope: 'team_intake:read', default_range: 'selected_teams', reason: '读取需求', required: true },
      { scope: 'team_intake:write', default_range: 'selected_teams', reason: '写入需求', required: true },
    ]
    const postMergeRequired = evaluateDesktopMiniAppOpenPolicy({
      appName: '官方团队中枢',
      trustTier: 'official',
      firstPartyOfficial: true,
      isPublic: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [
          { scope: 'team_intake:read', range: 'all' },
          { scope: 'team_intake:write', range: 'all' },
        ],
      },
      manifest: { name: '官方团队中枢', permissions: requiredIntakePerms },
      normalizedPermissions: requiredIntakePerms,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5',
      priorSaved: {
        extensionId: 'mp-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5',
        grants: [{ scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [1] }],
        declaredScopes: ['team_intake:read'],
        declaredRequiredScopes: ['team_intake:read'],
      },
    })
    expect(postMergeRequired.planMode).toBe('legacy')
  })

  it('never silently grants newly added read scopes on upgrade even when optional location:attest is exempted (R2-006)', () => {
    const baseInput = {
      appName: '社区读取工具',
      trustTier: 'community' as const,
      firstPartyOfficial: false,
      isPublic: true,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6',
      priorSaved: {
        extensionId: 'mp-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6',
        grants: [{ scope: 'storage:private', range: 'created_by_app' as const }],
        declaredScopes: ['storage:private'],
        declaredRequiredScopes: ['storage:private'],
      },
    }
    const optionalReadPerms = [
      { scope: 'storage:private', default_range: 'created_by_app', reason: '保存', required: true },
      { scope: 'record:read', default_range: 'all', reason: '可选读取', required: false },
      { scope: 'location:attest', default_range: 'all', reason: '定位', required: false },
    ]
    const optionalPlan = evaluateDesktopMiniAppOpenPolicy({
      ...baseInput,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        auto_grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'all' },
        ],
      },
      manifest: { name: '社区读取工具', permissions: optionalReadPerms },
      normalizedPermissions: optionalReadPerms,
    })
    expect(optionalPlan.planMode).toBe('direct_open')
    expect(optionalPlan.autoGrants?.map((g) => g.scope)).toEqual(['storage:private'])

    const requiredReadPerms = [
      { scope: 'storage:private', default_range: 'created_by_app', reason: '保存', required: true },
      { scope: 'record:read', default_range: 'all', reason: '必填读取', required: true },
      { scope: 'location:attest', default_range: 'all', reason: '定位', required: false },
    ]
    const requiredPlan = evaluateDesktopMiniAppOpenPolicy({
      ...baseInput,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        auto_grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'all' },
        ],
      },
      manifest: { name: '社区读取工具', permissions: requiredReadPerms },
      normalizedPermissions: requiredReadPerms,
    })
    expect(requiredPlan.planMode).toBe('legacy')
  })

  it('fails closed to legacy when historical required status is unknown or record:read is promoted optional->required (R3-003)', () => {
    const promotedPerms = [
      { scope: 'storage:private', default_range: 'created_by_app', reason: '保存', required: true },
      { scope: 'record:read', default_range: 'all', reason: '读取', required: true },
      { scope: 'location:attest', default_range: 'all', reason: '定位', required: false },
    ]
    const commonArgs = {
      appName: '社区读取工具',
      trustTier: 'community' as const,
      firstPartyOfficial: false,
      isPublic: true,
      hasAcknowledgedPublicSocial: true,
      extensionId: 'mp-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f7',
      openPolicy: {
        policy_version: 'v2' as const,
        mode: 'direct_auto' as const,
        redline_safe: true,
        auto_grants: [
          { scope: 'storage:private', range: 'created_by_app' as const },
          { scope: 'record:read', range: 'all' as const },
        ],
      },
      manifest: { name: '社区读取工具', permissions: promotedPerms },
      normalizedPermissions: promotedPerms,
    }

    // Cloud-only history without declaredRequiredScopes must fail closed to legacy.
    const unknownHistoryPlan = evaluateDesktopMiniAppOpenPolicy({
      ...commonArgs,
      priorSaved: {
        extensionId: 'mp-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f7',
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'all' },
        ],
      },
    })
    expect(unknownHistoryPlan.planMode).toBe('legacy')

    // Local history proves record:read was optional (not in declaredRequiredScopes) -> fail closed to legacy.
    const promotedFromOptionalPlan = evaluateDesktopMiniAppOpenPolicy({
      ...commonArgs,
      priorSaved: {
        extensionId: 'mp-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f7',
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'all' },
        ],
        declaredScopes: ['storage:private', 'record:read'],
        declaredRequiredScopes: ['storage:private'],
      },
    })
    expect(promotedFromOptionalPlan.planMode).toBe('legacy')
  })
})
