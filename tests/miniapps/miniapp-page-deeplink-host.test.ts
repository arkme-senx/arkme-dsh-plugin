import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi } from '../../src/host-api.js'
import { ArkmeService } from '../../src/arkme-service.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import { stringifyOwnerJson } from '../../src/record-owner-id.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { TeamAppService } from '../../src/services/team-app-service.js'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

function createTeamAppFixture(
  getTeams: () => Array<{ team_id: number; name: string; jotmo_id: string; role: number }>,
  initialUserId = 11,
) {
  let session = { userId: initialUserId, accessToken: 'tok-11', refreshToken: 'ref-11' }
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const pathname = new URL(String(input)).pathname
    if (pathname === '/api/v1/team/list-mine') {
      const teams = getTeams().map((t) => ({
        team_id: t.team_id,
        name: t.name,
        jotmo_id: t.jotmo_id,
        role: t.role,
        profile_revision: 1,
        can_edit_profile: t.role === 1,
        avatar: { mode: 'default', key: `k_${t.team_id}` },
        ca: 1700000000000,
        ua: 1700000000000,
      }))
      return new Response(stringifyOwnerJson({ code: 200, data: { teams } }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    throw new Error(`Unexpected fetch: ${pathname}`)
  })
  const config = {
    environment: 'test',
    teamBaseUrl: 'https://team.test',
    authBaseUrl: 'https://auth.test',
    chatBaseUrl: 'https://chat.test',
    recordBaseUrl: 'https://record.test',
    subjectBaseUrl: 'https://subject.test',
    routePath: '/arkme-self/api',
    requestTimeoutMs: 1000,
    shareWebsite: 'https://share.test',
    maxTextLength: 20000,
  } as ArkmeServiceConfig
  const runtime = new ServiceRuntime(
    config,
    {} as ArkmeSessionStore,
    { uniqueCode: async () => 'test-machine-secret-key' } as StateStore,
    fetchImpl as typeof fetch,
  )
  vi.spyOn(runtime, 'requireSession').mockImplementation(async () => ({ ...session }))
  vi.spyOn(runtime, 'accountScopedSession').mockImplementation(async () => ({ ...session }))
  const teamApp = new TeamAppService(runtime, {
    publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()),
  })
  return {
    teamApp,
    setUser(userId: number) {
      session = { userId, accessToken: `tok-${userId}`, refreshToken: `ref-${userId}` }
    },
  }
}

describe('Host-side MiniApp deep-link team verification & open boundary', () => {
  it('verifies team membership by teamId/teamJotmoId and fails closed with 403/409/400', async () => {
    const teams = [
      { team_id: 2, name: '即我核心团队', jotmo_id: 'jotmo_core', role: 1 },
      { team_id: 7, name: '研发二组', jotmo_id: 'dev_team_7', role: 3 },
    ]
    const fixture = createTeamAppFixture(() => teams, 11)

    await expect(fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2 })).resolves.toEqual({
      teamId: 2,
      teamJotmoId: 'jotmo_core',
    })
    await expect(fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamJotmoId: 'DEV_TEAM_7' })).resolves.toEqual({
      teamId: 7,
      teamJotmoId: 'dev_team_7',
    })
    await expect(
      fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2, teamJotmoId: 'jotmo_core' }),
    ).resolves.toEqual({ teamId: 2, teamJotmoId: 'jotmo_core' })

    // Unauthorized team -> 403 fail-closed
    await expect(fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 999 })).rejects.toMatchObject({
      code: 'miniapp-deeplink-team-forbidden',
      httpStatus: 403,
    })
    // Mismatched teamId + teamJotmoId -> 403 fail-closed
    await expect(
      fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2, teamJotmoId: 'dev_team_7' }),
    ).rejects.toMatchObject({
      code: 'miniapp-deeplink-team-forbidden',
      httpStatus: 403,
    })
    // Empty hint -> 400
    await expect(fixture.teamApp.resolveMiniAppDeepLinkTeamHint({})).rejects.toMatchObject({
      code: 'miniapp-deeplink-team-invalid',
      httpStatus: 400,
    })

    // Account switched mid-flight -> 409
    const switchFixture = createTeamAppFixture(() => teams, 11)
    let calls = 0
    vi.spyOn(switchFixture.teamApp['runtime'], 'accountScopedSession').mockImplementation(async () => {
      calls += 1
      return { userId: 22, accessToken: 'tok-22', refreshToken: 'ref-22' }
    })
    await expect(switchFixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2 })).rejects.toMatchObject({
      code: 'team-account-changed',
      httpStatus: 409,
    })
    expect(calls).toBe(1)

    // Cross-environment expectedEnvironment mismatch -> 400 fail-closed
    await expect(
      fixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2, expectedEnvironment: 'prod' }),
    ).rejects.toMatchObject({
      code: 'miniapp-deeplink-env-mismatch',
      httpStatus: 400,
    })

    // Transient list-mine miss recovers on single retry (freshly joined team)
    let fetchCount = 0
    const retryFixture = createTeamAppFixture(() => {
      fetchCount += 1
      return fetchCount === 1
        ? [{ team_id: 1, name: '旧团队', jotmo_id: 'old_team', role: 3 }]
        : [
            { team_id: 1, name: '旧团队', jotmo_id: 'old_team', role: 3 },
            { team_id: 2, name: '新加入团队', jotmo_id: 'arkme_cn', role: 1 },
          ]
    }, 11)
    await expect(
      retryFixture.teamApp.resolveMiniAppDeepLinkTeamHint({ teamId: 2, expectedEnvironment: 'test' }),
    ).resolves.toEqual({ teamId: 2, teamJotmoId: 'arkme_cn' })
    expect(fetchCount).toBe(2)
  })

  it('injects host-verified team_id into sandbox openCloud only, strips renderer team_id/team_jotmo_id smuggling, and fails closed 403 on unauthorized team', async () => {
    const stateDir = makeTempDir('arkme-deeplink-host-')
    const base = 'https://api.test.local'
    const memberTeams = [
      { team_id: 2, name: '即我核心团队', jotmo_id: 'jotmo_core', role: 1, profile_revision: 1, can_edit_profile: true, avatar: { mode: 'default', key: 'k2' }, ca: 1700000000000, ua: 1700000000000 },
    ]
    const config = {
      environment: 'test',
      routePath: '/arkme-self/api',
      requestTimeoutMs: 5000,
      maxTextLength: 20000,
      interwovenMomentsEnabled: false,
      shareWebsite: base,
      authBaseUrl: base,
      subjectBaseUrl: base,
      teamBaseUrl: base,
      chatBaseUrl: base,
      recordBaseUrl: base,
      botBaseUrl: base,
      imBaseUrl: base,
      webrtcBaseUrl: base,
      worldBaseUrl: base,
      relationBaseUrl: base,
      intelligentBaseUrl: base,
      audioBaseUrl: base,
    } as ArkmeServiceConfig

    const sessionStore: ArkmeSessionStore = {
      read: async () => ({ userId: 11, accessToken: 'tok-11', refreshToken: 'ref-11' }),
      write: async () => {},
      delete: async () => {},
    }
    const mockFetch: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/v1/team/list-mine') {
        return new Response(
          stringifyOwnerJson({ code: 200, message: 'ok', data: { teams: memberTeams } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected remote fetch: ${url.pathname}`)
    }

    const service = new ArkmeService(config, sessionStore, new ArkmeStateStore(stateDir), mockFetch)
    const openCloudCalls: Array<Record<string, unknown>> = []
    const fakeMiniAppRuntime = {
      openCloud: vi.fn(async (input: Record<string, unknown>): Promise<DesktopMiniAppSessionSummary> => {
        openCloudCalls.push(input)
        return {
          sessionId: 'sess-dl-1',
          extensionId: String(input.extensionId),
          name: '团队 AI 作战看板',
          version: '1.3.4',
          sourceKind: 'cloud',
          previewUrl: 'http://127.0.0.1:45123/miniapp-preview/sess-dl-1/index.html',
          permissions: [],
          grantedPermissions: [],
          grantsConfirmed: true,
          launchParams: input.launchParams as Record<string, string> | undefined,
        } as DesktopMiniAppSessionSummary
      }),
    }

    const server = createServer(
      createArkmeHostApi(service, {
        miniAppDesktopRuntime: fakeMiniAppRuntime as unknown as Parameters<typeof createArkmeHostApi>[1]['miniAppDesktopRuntime'],
        expectedPort: 0,
      }),
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port

    const postApi = async (operation: string, params: Record<string, unknown>) => {
      const resp = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, params }),
      })
      const json = (await resp.json()) as { ok: boolean; value?: Record<string, unknown>; error?: { code: string } }
      return { status: resp.status, json }
    }

    try {
      // 1. Authorized launchTeamHint: verifies via list-mine, injects verified team_id + team_jotmo_id to sandbox,
      // strips renderer-smuggled team_id/team_jotmo_id, and NEVER returns numeric team_id back to renderer.
      const okRes = await postApi('miniapps.desktop.open', {
        extensionId: 'mp-f1e222aeeeed4138ad0c95f732c518c7',
        launchSource: 'miniapp_deeplink',
        launchTeamHint: { teamId: 2 },
        launchParams: {
          page: 'task',
          ticket_uid: 'tk_a06beb89310c4ed7',
          team_id: '999',
          team_jotmo_id: 'evil_team',
        },
      })
      expect(okRes.status).toBe(200)
      expect(okRes.json.ok).toBe(true)
      expect(openCloudCalls).toHaveLength(1)
      expect(openCloudCalls[0]?.launchParams).toEqual({
        page: 'task',
        ticket_uid: 'tk_a06beb89310c4ed7',
        team_id: '2',
        team_jotmo_id: 'jotmo_core',
      })
      // Renderer response must NOT leak numeric team_id!
      expect(JSON.stringify(okRes.json.value)).not.toContain('"team_id"')

      // 2. Unauthorized launchTeamHint: fails closed with HTTP 403 and NEVER calls openCloud.
      const deniedRes = await postApi('miniapps.desktop.open', {
        extensionId: 'mp-f1e222aeeeed4138ad0c95f732c518c7',
        launchSource: 'miniapp_deeplink',
        launchTeamHint: { teamId: 999 },
        launchParams: { page: 'task', ticket_uid: 'tk_secret' },
      })
      expect(deniedRes.status).toBe(403)
      expect(deniedRes.json.ok).toBe(false)
      expect(deniedRes.json.error?.code).toBe('miniapp-deeplink-team-forbidden')
      expect(openCloudCalls).toHaveLength(1)

      // 3. Cross-environment expectedEnvironment mismatch on Host -> HTTP 400 without calling openCloud.
      const envMismatchRes = await postApi('miniapps.desktop.open', {
        extensionId: 'mp-f1e222aeeeed4138ad0c95f732c518c7',
        launchSource: 'team_ai_deeplink',
        launchTeamHint: { teamId: 2, expectedEnvironment: 'prod' },
        launchParams: { ticket_uid: 'tk_env_mismatch' },
      })
      expect(envMismatchRes.status).toBe(400)
      expect(envMismatchRes.json.ok).toBe(false)
      expect(envMismatchRes.json.error?.code).toBe('miniapp-deeplink-env-mismatch')
      expect(openCloudCalls).toHaveLength(1)
    } finally {
      server.close()
    }
  })
})
