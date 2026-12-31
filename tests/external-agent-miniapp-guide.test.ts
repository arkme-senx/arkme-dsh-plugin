import { describe, expect, it, vi } from 'vitest'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import {
  buildArkoMiniAppPrompt,
  buildExternalAgentMiniAppPrompt,
  EXTERNAL_AGENT_SKILL_INSTALL_CMD,
  getExternalAgentMiniAppIdeas,
  isExternalAgentMiniAppGuideEnabled,
  resolveOpenApiMcpUrl,
} from '../src/client/external-agent-miniapp-guide.js'

describe('external-agent-miniapp-guide', () => {
  it('resolves environment-specific OpenAPI MCP URLs accurately', () => {
    expect(resolveOpenApiMcpUrl('prod')).toBe('https://openapi.jotmo.cc/mcp')
    expect(resolveOpenApiMcpUrl(undefined)).toBe('https://openapi.jotmo.cc/mcp')
    expect(resolveOpenApiMcpUrl('test')).toBe('https://jotmo-openapi.senguo.me/mcp')
    expect(resolveOpenApiMcpUrl('dev')).toBe('https://jotmo-openapi.senguo.me/mcp')
  })

  it('builds zero-PII market & team prompts with canonical CLI & MCP commands', () => {
    const scenarios = [
      { kind: 'market' as const, isGame: false },
      { kind: 'market' as const, isGame: true },
      { kind: 'team' as const },
      { kind: 'team' as const, scene: 'family' },
    ]
    for (const scenario of scenarios) {
      const prompt = buildExternalAgentMiniAppPrompt({
        requirement: '测试需求说明',
        scenario,
        mcpUrl: 'https://openapi.jotmo.cc/mcp',
      })
      expect(prompt).toContain('测试需求说明')
      expect(prompt).toContain('jotmo-miniapp skill print')
      expect(prompt).toContain(EXTERNAL_AGENT_SKILL_INSTALL_CMD)
      expect(prompt).toContain('jotmo-miniapp whoami')
      expect(prompt).toContain('get_miniapp_development_contract')
      expect(prompt).not.toContain('jotmo-miniapp status')
      expect(prompt).not.toContain('get_miniapp_development_guide')
      expect(prompt).not.toContain('chat_session_uid')
      expect(prompt).not.toContain('user_id')
      expect(prompt).not.toContain('Bearer ')
    }

    const teamPrompt = buildExternalAgentMiniAppPrompt({
      requirement: '报销审批台账',
      scenario: { kind: 'team' },
    })
    expect(teamPrompt).toContain('storage:team')
    expect(teamPrompt).toContain('"selected_teams"')
    expect(teamPrompt).toContain('list_my_teams')
    expect(teamPrompt).toContain('--visibility team --channel draft')
    expect(teamPrompt).toContain('仅本团队内部可见')
    expect(teamPrompt).not.toContain('team_id')

    const gamePrompt = buildExternalAgentMiniAppPrompt({
      requirement: '四子棋',
      scenario: { kind: 'market', isGame: true },
    })
    expect(gamePrompt).toContain('"miniapp_kind": "game"')
    expect(gamePrompt).toContain('activity_semantic_v1')
  })

  it('provides curated ideas and Arko prompts for market and team scenes', () => {
    expect(getExternalAgentMiniAppIdeas({ kind: 'market', isGame: false }).length).toBeGreaterThanOrEqual(3)
    expect(getExternalAgentMiniAppIdeas({ kind: 'market', isGame: true }).length).toBeGreaterThanOrEqual(3)
    expect(getExternalAgentMiniAppIdeas({ kind: 'team' }).length).toBeGreaterThanOrEqual(3)
    expect(getExternalAgentMiniAppIdeas({ kind: 'team', scene: 'family' }).length).toBeGreaterThanOrEqual(3)

    const arkoTeam = buildArkoMiniAppPrompt({ requirement: '排班表', scenario: { kind: 'team' } })
    expect(arkoTeam).toContain('storage:team')
    expect(arkoTeam).toContain('selected_teams')
  })

  it('enforces compliance gating for market, game, and team creation scopes', () => {
    const normal = {
      mode: 'normal' as const,
      effectiveForUser: false,
      marketMiniAppEntryEnabled: true,
      gameEntryEnabled: true,
      includeTeamMiniApps: false,
    }
    expect(isExternalAgentMiniAppGuideEnabled(normal, { kind: 'market', isGame: false })).toBe(true)
    expect(isExternalAgentMiniAppGuideEnabled(normal, { kind: 'market', isGame: true })).toBe(true)
    expect(isExternalAgentMiniAppGuideEnabled(normal, { kind: 'team' })).toBe(true)

    const marketOffKeepTeam = {
      mode: 'market_off' as const,
      effectiveForUser: true,
      marketMiniAppEntryEnabled: false,
      gameEntryEnabled: false,
      includeTeamMiniApps: false,
    }
    expect(isExternalAgentMiniAppGuideEnabled(marketOffKeepTeam, { kind: 'market', isGame: false })).toBe(false)
    expect(isExternalAgentMiniAppGuideEnabled(marketOffKeepTeam, { kind: 'team' })).toBe(true)

    const marketOffFreezeTeam = {
      ...marketOffKeepTeam,
      includeTeamMiniApps: true,
    }
    expect(isExternalAgentMiniAppGuideEnabled(marketOffFreezeTeam, { kind: 'team' })).toBe(false)
    expect(isExternalAgentMiniAppGuideEnabled(normal, { kind: 'market', isGame: false }, false)).toBe(false)
    expect(isExternalAgentMiniAppGuideEnabled(normal, { kind: 'team' }, false)).toBe(false)

    // Fail-closed parity when mode=market_off / games_only even if raw flags remain true
    const marketOffStaleFlags = {
      mode: 'market_off' as const,
      effectiveForUser: true,
      marketMiniAppEntryEnabled: true,
      gameEntryEnabled: true,
      includeTeamMiniApps: false,
    }
    expect(isExternalAgentMiniAppGuideEnabled(marketOffStaleFlags, { kind: 'market', isGame: false })).toBe(false)
    expect(isExternalAgentMiniAppGuideEnabled(marketOffStaleFlags, { kind: 'team' })).toBe(true)

    const gamesOnlyStaleFlags = {
      mode: 'games_only' as const,
      effectiveForUser: true,
      marketMiniAppEntryEnabled: true,
      gameEntryEnabled: true,
      includeTeamMiniApps: false,
    }
    expect(isExternalAgentMiniAppGuideEnabled(gamesOnlyStaleFlags, { kind: 'market', isGame: false })).toBe(true)
    expect(isExternalAgentMiniAppGuideEnabled(gamesOnlyStaleFlags, { kind: 'market', isGame: true })).toBe(false)
  })
})

describe('miniapps.team.publish & miniapps.visibility.unpublish host routes', () => {
  it('resolves teamRef via Host and forwards publish-team payload with fail-closed validation', async () => {
    const extensionId = 'mp-0123456789abcdef0123456789abcdef'
    const publishMiniAppTeam = vi.fn(async (input: unknown) => ({
      extension_id: extensionId,
      version: '1.0.0',
      visibility: 'team',
      publisher_type: 'team',
      team_id: 42,
      latest_stable_version: '1.0.0',
      published: true,
      updated_at: 1700000000,
      echo: input,
    }))
    const unpublishMiniAppToPrivate = vi.fn(async (input: unknown) => ({
      extension_id: extensionId,
      visibility: 'private',
      updated_at: 1700000001,
      echo: input,
    }))
    const service = {
      resolveMiniAppTeamGrantRefs: vi.fn(async (refs: string[]) => ({
        teamIds: refs[0] === 'team-ref-42' ? [42] : [],
      })),
    }
    const extensions = {
      publishMiniAppTeam,
      unpublishMiniAppToPrivate,
    }

    const published = await dispatchArkmeHostOperation(
      service as never,
      'miniapps.team.publish',
      {
        extensionId,
        teamRef: 'team-ref-42',
        name: '团队看板',
        description: '内部工具',
        ageRating: '4+',
      },
      undefined,
      extensions as never,
    )
    expect(published).toMatchObject({ extension_id: extensionId, visibility: 'team', team_ref: 'team-ref-42', published: true })
    // R2-F4: Raw numeric team_id must be stripped before reaching Renderer.
    expect('team_id' in (published as Record<string, unknown>)).toBe(false)
    expect(publishMiniAppTeam).toHaveBeenCalledWith({
      extension_id: extensionId,
      team_id: 42,
      name: '团队看板',
      description: '内部工具',
      age_rating: '4+',
    }, undefined)

    await expect(dispatchArkmeHostOperation(
      service as never,
      'miniapps.team.publish',
      { extensionId, teamRef: 'invalid-ref' },
      undefined,
      extensions as never,
    )).rejects.toMatchObject({ code: 'miniapp-team-ref-invalid' })

    await expect(dispatchArkmeHostOperation(
      service as never,
      'miniapps.team.publish',
      { extensionId: '', teamRef: 'team-ref-42' },
      undefined,
      extensions as never,
    )).rejects.toMatchObject({ code: 'miniapp-id-invalid' })

    const unpublished = await dispatchArkmeHostOperation(
      service as never,
      'miniapps.visibility.unpublish',
      { extensionId },
      undefined,
      extensions as never,
    )
    expect(unpublished).toMatchObject({ extension_id: extensionId, visibility: 'private' })
    expect(unpublishMiniAppToPrivate).toHaveBeenCalledWith({ extension_id: extensionId }, undefined)
  })

  it('forwards cursor & clamped limit on extensions.my-list while preserving zero-arg path (R2-F5)', async () => {
    const myList = vi.fn(async () => ({ items: [], total: 0 }))
    const service = {}
    const extensions = { myList }

    await dispatchArkmeHostOperation(service as never, 'extensions.my-list', {}, undefined, extensions as never)
    expect(myList).toHaveBeenLastCalledWith()

    await dispatchArkmeHostOperation(
      service as never,
      'extensions.my-list',
      { cursor: 'c2', limit: 200 },
      undefined,
      extensions as never,
    )
    expect(myList).toHaveBeenLastCalledWith({ cursor: 'c2', limit: 50 }, undefined)
  })
})
