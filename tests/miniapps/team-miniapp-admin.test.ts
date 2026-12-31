import { describe, expect, it } from 'vitest'
import { createTeamMiniAppAdminHostOwner } from '../../src/extensions/team-miniapp-admin.js'
import { ArkmeCloudMarketClient } from '../../src/extensions/cloud-market-client.js'
import type { ArkmeMiniAppIconRegenerateResult, ArkmeMiniAppPurgeResult } from '../../src/extensions/types.js'
import { extensionsMiniAppsRemoteHostRoutes } from '../../src/host-routes/extensions-miniapps-remote.js'
import type { HostRouteContext } from '../../src/host-routes/types.js'
import { registerArkmeMiniAppTools } from '../../src/tools/miniapps/index.js'
import {
  ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS,
  ARKME_SDK_PUBLIC_METHODS,
  ARKME_SDK_UNPUBLISHED_METHODS,
  ArkmeSdk,
} from '../../src/sdk/index.js'
import { runCli } from '../../src/miniapps/cli.js'

const SAMPLE_EXT = 'mp-11111111111111111111111111111111'
const SAMPLE_EXT_OFFLINE = 'mp-22222222222222222222222222222222'
const SAMPLE_TEAM_ID = 901

describe('Team MiniApp Admin full-lifecycle Host / SDK / DSH Tools / CLI coverage', () => {
  it('enforces shared Host Owner zero team_id leak across Host Routes, DSH Tools, Public SDK, and OpenAPI CLI', async () => {
    const backendCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const sampleManagedItem = {
      extension_id: SAMPLE_EXT,
      name: '团队工单助手',
      description: '内部工单流转',
      visibility: 'team',
      status: 'active',
      ownership_type: 'team',
      release_state: 'team',
      publisher_type: 'team',
      publisher_team_id: SAMPLE_TEAM_ID,
      latest_version: '1.2.0',
      latest_draft_version: '1.3.0',
      visibility_revision: 3,
      created_at: 1700000000000,
      updated_at: 1700000010000,
      can_manage_team: true,
      can_update_team: true,
      can_read_source: true,
      can_edit_metadata: true,
      can_manage_media: true,
      can_push_draft: true,
      can_publish_team: true,
      can_publish_public: true,
      can_unpublish: true,
      can_rotate_share: false,
      can_trash: true,
      can_restore: false,
      can_purge: false,
      can_customize: true,
    }
    const sampleOfflineItem = {
      ...sampleManagedItem,
      extension_id: SAMPLE_EXT_OFFLINE,
      name: '已下架考勤',
      visibility: 'private',
      release_state: 'offline',
      latest_draft_version: '',
      can_unpublish: false,
    }

    const fakePost = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
      backendCalls.push({ path, body })
      switch (path) {
        case '/api/v1/miniapps/detail':
          return { ...sampleManagedItem, is_owner: false } as T
        case '/api/v1/miniapps/team/manage-list':
          return {
            team_id: SAMPLE_TEAM_ID,
            team_name: '核心研发团队',
            state_filter: body.state_filter ?? 'all',
            total: 1,
            items: [body.state_filter === 'offline' ? sampleOfflineItem : sampleManagedItem],
            has_more: false,
          } as T
        case '/api/v1/miniapps/visibility/publish-team':
          return {
            extension_id: body.extension_id,
            version: body.version ?? '1.3.0',
            visibility: 'team',
            ownership_type: 'team',
            release_state: 'team',
            publisher_type: 'team',
            team_id: SAMPLE_TEAM_ID,
            published: true,
            updated_at: 1700000020000,
          } as T
        case '/api/v1/miniapps/visibility/publish':
          return {
            extension_id: body.extension_id,
            version: body.version ?? '1.3.0',
            visibility: 'public',
            ownership_type: 'team',
            release_state: 'public',
            publisher_type: 'team',
            team_id: SAMPLE_TEAM_ID,
            published: true,
            audit_status: 'approved',
            updated_at: 1700000030000,
          } as T
        case '/api/v1/miniapps/visibility/unpublish':
          return {
            extension_id: body.extension_id,
            visibility: 'private',
            ownership_type: 'team',
            release_state: 'offline',
            publisher_type: 'team',
            team_id: SAMPLE_TEAM_ID,
            status: 'active',
            updated_at: 1700000040000,
          } as T
        case '/api/v1/extensions/metadata/update':
          return {
            extension: {
              extension_id: body.extension_id,
              name: body.name,
              description: body.description,
              visibility: body.visibility,
              publisher_team_id: SAMPLE_TEAM_ID,
              updated_at: 1700000050000,
            },
          } as T
        case '/api/v1/miniapps/trash':
          return {
            extension_id: body.extension_id,
            status: 'trashed',
            trashed_at: 1700000060000,
            purge_after_at: 1702592060000,
            remaining_days: 30,
          } as T
        case '/api/v1/miniapps/trash/list':
          return {
            total: 1,
            items: [{
              ...sampleOfflineItem,
              status: 'trashed',
              release_state: 'trashed',
              trashed_at: 1700000060000,
              purge_after_at: 1702592060000,
              remaining_days: 30,
            }],
            has_more: false,
          } as T
        case '/api/v1/miniapps/trash/restore':
          return {
            extension_id: body.extension_id,
            status: 'active',
            visibility: 'private',
            ownership_type: 'team',
            release_state: 'offline',
            publisher_type: 'team',
            team_id: SAMPLE_TEAM_ID,
          } as T
        case '/api/v1/miniapps/trash/purge': {
          const res: ArkmeMiniAppPurgeResult = { purged: 1, purged_ids: [String(body.extension_id ?? SAMPLE_EXT)] }
          return res as T
        }
        case '/api/v1/miniapps/icon/regenerate': {
          const res: ArkmeMiniAppIconRegenerateResult = {
            extension_id: String(body.extension_id ?? SAMPLE_EXT),
            icon_ref: 'icons/regenerated-v2.png',
            updated_at: 1700000070000,
          }
          return res as T
        }
        default:
          throw new Error(`unexpected path: ${path}`)
      }
    }

    const resolveTeamRefs = async (refs: readonly string[]) => ({
      teamIds: refs.map(r => (r === 'teamref_ok' ? SAMPLE_TEAM_ID : 0)),
    })

    const cloudClient = new ArkmeCloudMarketClient(fakePost)
    const owner = createTeamMiniAppAdminHostOwner({ resolveTeamRefs, client: cloudClient })

    // 1. Shared Host Owner resolves opaque teamRef & strips raw numeric team_id / publisher_team_id
    const detail = await owner.getMiniAppDetail({ extensionId: SAMPLE_EXT, teamRef: 'teamref_ok' })
    expect(JSON.stringify(detail)).not.toContain(String(SAMPLE_TEAM_ID))
    expect(detail.can_manage_team).toBe(true)
    expect(detail.can_publish_public).toBe(true)

    const managedList = await owner.listTeamManagedMiniApps({ teamRef: 'teamref_ok', stateFilter: 'published' })
    expect(JSON.stringify(managedList)).not.toContain(String(SAMPLE_TEAM_ID))
    expect(managedList.team_ref).toBe('teamref_ok')
    expect(managedList.items[0]?.team_ref).toBe('teamref_ok')

    const pubTeam = await owner.publishMiniAppTeam({ extensionId: SAMPLE_EXT, teamRef: 'teamref_ok', version: '1.3.0' })
    expect(JSON.stringify(pubTeam)).not.toContain(String(SAMPLE_TEAM_ID))
    expect(pubTeam.team_ref).toBe('teamref_ok')

    const pubPublic = await owner.publishMiniAppPublic({ extensionId: SAMPLE_EXT, publisherType: 'team', teamRef: 'teamref_ok' })
    expect(JSON.stringify(pubPublic)).not.toContain(String(SAMPLE_TEAM_ID))

    const unpub = await owner.unpublishMiniApp({ extensionId: SAMPLE_EXT, teamRef: 'teamref_ok' })
    expect(JSON.stringify(unpub)).not.toContain(String(SAMPLE_TEAM_ID))
    expect(unpub.release_state).toBe('offline')

    const meta = await owner.updateMiniAppMetadata({ extensionId: SAMPLE_EXT, name: '新名字', description: '新简介' })
    expect(JSON.stringify(meta)).not.toContain(String(SAMPLE_TEAM_ID))
    expect(backendCalls.some(c => c.path === '/api/v1/extensions/metadata/update' && c.body.visibility === 'team')).toBe(true)

    const trashList = await owner.listTrashedMiniApps({ teamRef: 'teamref_ok' })
    expect(JSON.stringify(trashList)).not.toContain(String(SAMPLE_TEAM_ID))

    const restored = await owner.restoreTrashedMiniApp({ extensionId: SAMPLE_EXT_OFFLINE, teamRef: 'teamref_ok' })
    expect(JSON.stringify(restored)).not.toContain(String(SAMPLE_TEAM_ID))

    // R3-F7: verify purge & regenerateIcon wire/SDK contract fidelity through Owner and Host Routes
    const purged = await owner.purgeTrashedMiniApps({ extensionId: SAMPLE_EXT_OFFLINE, teamRef: 'teamref_ok' })
    expect(purged).toEqual({ purged: 1, purged_ids: [SAMPLE_EXT_OFFLINE] })
    const regen = await owner.regenerateMiniAppIcon({ extensionId: SAMPLE_EXT })
    expect(regen).toEqual({ extension_id: SAMPLE_EXT, icon_ref: 'icons/regenerated-v2.png', updated_at: 1700000070000 })

    // 2. Host Routes share exact same owner & zero-leak projection
    const routeCtx = (params: Record<string, unknown>) => ({
      params,
      service: { resolveMiniAppTeamGrantRefs: resolveTeamRefs },
      cloudMarketClient: cloudClient,
      requestSignal: undefined,
    }) as unknown as HostRouteContext

    const routeList = await extensionsMiniAppsRemoteHostRoutes['miniapps.team.manage-list']!(routeCtx({
      teamRef: 'teamref_ok',
      stateFilter: 'published',
    }))
    expect(routeList).toEqual(managedList)
    const routeDetail = await extensionsMiniAppsRemoteHostRoutes['miniapps.detail']!(routeCtx({
      extensionId: SAMPLE_EXT,
      teamRef: 'teamref_ok',
    }))
    expect(routeDetail).toEqual(detail)
    const routePurge = await extensionsMiniAppsRemoteHostRoutes['miniapps.trash.purge']!(routeCtx({
      extensionId: SAMPLE_EXT_OFFLINE,
      teamRef: 'teamref_ok',
    }))
    expect(routePurge).toEqual({ purged: 1, purged_ids: [SAMPLE_EXT_OFFLINE] })
    const routeRegen = await extensionsMiniAppsRemoteHostRoutes['miniapps.icon.regenerate']!(routeCtx({
      extensionId: SAMPLE_EXT,
    }))
    expect(routeRegen).toEqual({ extension_id: SAMPLE_EXT, icon_ref: 'icons/regenerated-v2.png', updated_at: 1700000070000 })

    // 3. DSH Session Tools register all team governance tools and enforce two-turn confirmation on writes
    const registeredTools = new Map<string, { execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }>()
    const sessionListeners = new Map<string, Array<(ev: unknown) => void>>()
    const fakeCtx = {
      systemPrompt: { section: () => {} },
      tools: { register: (t: { name: string; execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }) => { registeredTools.set(t.name, t) } },
      on: (event: string, fn: (ev: unknown) => void) => {
        const list = sessionListeners.get(event) ?? []
        list.push(fn)
        sessionListeners.set(event, list)
      },
    } as never
    let activeAccountScope = 'prod:11'
    registerArkmeMiniAppTools(
      fakeCtx,
      fakePost,
      'full',
      fetch,
      undefined,
      undefined,
      undefined,
      {
        resolveTeamRefs,
        currentAccountScope: async () => activeAccountScope,
      },
    )
    for (const toolName of [
      'arkme_miniapp_detail',
      'arkme_miniapp_list_team',
      'arkme_miniapp_publish_team',
      'arkme_miniapp_publish_public',
      'arkme_miniapp_unpublish',
      'arkme_miniapp_update_metadata',
      'arkme_miniapp_trash_list',
      'arkme_miniapp_trash',
      'arkme_miniapp_restore',
      'arkme_miniapp_purge',
      'arkme_miniapp_regenerate_icon',
    ]) {
      expect(registeredTools.has(toolName)).toBe(true)
    }

    const toolTeamList = await registeredTools.get('arkme_miniapp_list_team')!.execute({ team_ref: 'teamref_ok' }, {}) as string
    expect(toolTeamList).toContain('团队工单助手')
    expect(toolTeamList).not.toContain(String(SAMPLE_TEAM_ID))

    const toolDetail = await registeredTools.get('arkme_miniapp_detail')!.execute({ extension_id: SAMPLE_EXT }, {}) as string
    expect(toolDetail).toContain('"can_manage_team": true')
    expect(toolDetail).not.toContain(String(SAMPLE_TEAM_ID))

    const writeCases = [
      ['arkme_miniapp_publish_team', { extension_id: SAMPLE_EXT, team_ref: 'teamref_ok' }],
      ['arkme_miniapp_update_metadata', { extension_id: SAMPLE_EXT, name: '更新后名称' }],
      ['arkme_miniapp_trash', { extension_id: SAMPLE_EXT }],
      ['arkme_miniapp_restore', { extension_id: SAMPLE_EXT }],
      ['arkme_miniapp_purge', { extension_id: SAMPLE_EXT, team_ref: 'teamref_ok' }],
      ['arkme_miniapp_regenerate_icon', { extension_id: SAMPLE_EXT }],
    ] as const
    for (let i = 0; i < writeCases.length; i += 1) {
      const [toolName, args] = writeCases[i]!
      const fakeExec = { agent: { id: `agent_${i}`, session: { id: `s_${i}`, header: { id: `s_${i}` }, events: [] } }, callId: `c_${i}`, rootCallId: `r_${i}` }
      const resp = JSON.parse(await registeredTools.get(toolName)!.execute(args as Record<string, unknown>, fakeExec) as string) as { status: string }
      expect(resp.status).toBe('confirmation_required')
    }

    // 4. Public SDK capability gate (`teamMiniAppAdminV1`) & route mapping
    const sdkMethods = [
      'miniAppDetail',
      'listTeamManagedMiniApps',
      'publishMiniAppTeam',
      'publishMiniAppPublic',
      'unpublishMiniApp',
      'updateMiniAppMetadata',
      'trashMiniApp',
      'listTrashedMiniApps',
      'restoreTrashedMiniApp',
      'purgeTrashedMiniApps',
      'regenerateMiniAppIcon',
    ] as const
    for (const m of sdkMethods) {
      expect(ARKME_SDK_PUBLIC_METHODS).toContain(m)
      expect(ARKME_SDK_UNPUBLISHED_METHODS.has(m)).toBe(true)
      expect(ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS[m]).toEqual(['teamMiniAppAdminV1'])
    }

    const sdkUnsupported = new ArkmeSdk({
      route: '/arkme',
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: {} } })),
    })
    await expect(sdkUnsupported.listTeamManagedMiniApps({ teamRef: 'teamref_ok' })).rejects.toMatchObject({
      body: { code: 'CAPABILITY_UNSUPPORTED' },
    })

    const sdkCalls: Array<{ op: string; params: unknown }> = []
    const sdkSupported = new ArkmeSdk({
      route: '/arkme',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { operation?: string; params?: unknown }
        if (body.operation === 'provider.capabilities') {
          return new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: { teamMiniAppAdminV1: true } } }))
        }
        sdkCalls.push({ op: String(body.operation), params: body.params })
        return new Response(JSON.stringify({ ok: true, value: managedList }))
      },
    })
    const sdkList = await sdkSupported.listTeamManagedMiniApps({ teamRef: 'teamref_ok', stateFilter: 'published' })
    expect(sdkList.team_ref).toBe('teamref_ok')
    expect(sdkCalls[0]?.op).toBe('miniapps.team.manage-list')

    // 4b. R1 Hardening regressions (F6, F7, F8, F9, F12):
    // F6: Reject mutually exclusive purge parameters (extensionId + purgeAll) and blank teamRef across Owner, Route & SDK
    const callsBeforeGuards = backendCalls.length
    await expect(owner.purgeTrashedMiniApps({ extensionId: SAMPLE_EXT, purgeAll: true, teamRef: 'teamref_ok' }))
      .rejects.toMatchObject({ code: 'miniapp-purge-ambiguous' })
    await expect(owner.purgeTrashedMiniApps({ purgeAll: true, teamRef: '   ' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-invalid' })
    await expect(extensionsMiniAppsRemoteHostRoutes['miniapps.trash.purge']!(routeCtx({
      extensionId: SAMPLE_EXT,
      purgeAll: true,
      teamRef: 'teamref_ok',
    }))).rejects.toMatchObject({ code: 'miniapp-purge-ambiguous' })
    await expect(extensionsMiniAppsRemoteHostRoutes['miniapps.trash.purge']!(routeCtx({
      purgeAll: true,
      teamRef: '  ',
    }))).rejects.toMatchObject({ code: 'miniapp-team-ref-invalid' })
    await expect(sdkSupported.purgeTrashedMiniApps({ extensionId: SAMPLE_EXT, purgeAll: true })).rejects.toThrow(TypeError)
    await expect(sdkSupported.purgeTrashedMiniApps({ purgeAll: true, teamRef: '  ' })).rejects.toThrow(TypeError)
    expect(backendCalls.length).toBe(callsBeforeGuards)

    // F7 & F8: updateMiniAppMetadata preserves existing description when omitted, and rejects cross-visibility escalation
    await expect(owner.updateMiniAppMetadata({ extensionId: SAMPLE_EXT, name: '提权测试', visibility: 'public' }))
      .rejects.toMatchObject({ code: 'miniapp-visibility-conflict' })
    expect(backendCalls.filter(c => c.path === '/api/v1/extensions/metadata/update').length).toBe(1)

    await owner.updateMiniAppMetadata({ extensionId: SAMPLE_EXT, name: '只改名不删简介' })
    const metaCalls = backendCalls.filter(c => c.path === '/api/v1/extensions/metadata/update')
    expect(metaCalls.at(-1)?.body).toMatchObject({
      extension_id: SAMPLE_EXT,
      name: '只改名不删简介',
      description: '内部工单流转',
      visibility: 'team',
    })

    // F12: Reject mismatched teamRef on detail lookup; project authoritative teamRef when omitted
    const resolveTwoTeams = async (refs: readonly string[]) => ({
      teamIds: refs.map(r => (r === 'teamref_ok' ? SAMPLE_TEAM_ID : r === 'teamref_other' ? 7777 : 0)),
    })
    const ownerWithProjector = createTeamMiniAppAdminHostOwner({
      resolveTeamRefs: resolveTwoTeams,
      projectTeamId: async (teamId: number) => (teamId === SAMPLE_TEAM_ID ? 'teamref_projected' : undefined),
      client: cloudClient,
    })
    await expect(ownerWithProjector.getMiniAppDetail({ extensionId: SAMPLE_EXT, teamRef: 'teamref_other' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-mismatch' })
    const projectedDetail = await ownerWithProjector.getMiniAppDetail({ extensionId: SAMPLE_EXT })
    expect(projectedDetail.team_ref).toBe('teamref_projected')
    expect(JSON.stringify(projectedDetail)).not.toContain(String(SAMPLE_TEAM_ID))

    // R3-F3: cross-team unpublish & restore MUST reject BEFORE issuing any write request
    const writesBeforeCrossTeam = backendCalls.filter(c => c.path === '/api/v1/miniapps/visibility/unpublish' || c.path === '/api/v1/miniapps/trash/restore').length
    await expect(ownerWithProjector.unpublishMiniApp({ extensionId: SAMPLE_EXT, teamRef: 'teamref_other' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-mismatch' })
    await expect(ownerWithProjector.restoreTrashedMiniApp({ extensionId: SAMPLE_EXT_OFFLINE, teamRef: 'teamref_other' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-mismatch' })
    const writesAfterCrossTeam = backendCalls.filter(c => c.path === '/api/v1/miniapps/visibility/unpublish' || c.path === '/api/v1/miniapps/trash/restore').length
    expect(writesAfterCrossTeam).toBe(writesBeforeCrossTeam)

    // R3-F6: manage-list and trash-list MUST reject mismatched team_id / publisher_team_id responses
    const mismatchedOwner = createTeamMiniAppAdminHostOwner({
      resolveTeamRefs: resolveTwoTeams,
      client: new ArkmeCloudMarketClient(async <T>(p: string) => {
        if (p === '/api/v1/miniapps/team/manage-list') {
          return { team_id: 7777, total: 1, items: [{ ...sampleManagedItem, publisher_team_id: 7777 }], has_more: false } as T
        }
        if (p === '/api/v1/miniapps/trash/list') {
          return { total: 1, items: [{ ...sampleOfflineItem, status: 'trashed', publisher_team_id: 7777 }], has_more: false } as T
        }
        throw new Error(`unexpected ${p}`)
      }),
    })
    await expect(mismatchedOwner.listTeamManagedMiniApps({ teamRef: 'teamref_ok' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-mismatch' })
    await expect(mismatchedOwner.listTrashedMiniApps({ teamRef: 'teamref_ok' }))
      .rejects.toMatchObject({ code: 'miniapp-team-ref-mismatch' })

    // F9 + R2-F5: arkme_miniapp_publish with publisher_type="team" enforces two-turn confirmation AND executes on 2nd turn after human approval
    const callsBeforeTeamCreate = backendCalls.length
    const { mkdtempSync, rmSync, mkdirSync, writeFileSync, copyFileSync, existsSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const { writeMiniAppTemplateProject } = await import('../../src/miniapps/index.js')
    const tempWorkspace = mkdtempSync(pathMod.join(tmpdir(), 'team-miniapp-create-'))
    try {
      const tplDir = pathMod.join(tempWorkspace, 'tpl')
      writeMiniAppTemplateProject(tplDir, { name: '团队新应用', description: '团队新应用描述文本', version: '0.1.0' })
      const distDir = pathMod.join(tempWorkspace, 'dist')
      mkdirSync(distDir, { recursive: true })
      const minimalPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
      ])
      writeFileSync(pathMod.join(distDir, 'icon.png'), minimalPng)
      writeFileSync(pathMod.join(distDir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '团队新应用',
        version: '0.1.0',
        description: '团队新应用描述文本',
        entry: 'index.html',
        icon: 'icon.png',
        min_bridge_version: '1.0.0',
        allowed_external_urls: [],
        permissions: [],
      }))
      writeFileSync(pathMod.join(distDir, 'index.html'), '<!doctype html><html><body><div id="app"></div></body></html>')
      const sessionEvents: Array<Record<string, unknown>> = []
      const tcAgent = {
        id: 's_team_create',
        session: {
          id: 's_team_create',
          header: { id: 's_team_create', cwd: tempWorkspace },
          events: sessionEvents,
          snapshotEvents: () => [...sessionEvents],
        },
      }
      const firstCreate = JSON.parse(await registeredTools.get('arkme_miniapp_publish')!.execute(
        { dist_dir: 'dist', publisher_type: 'team', team_ref: 'teamref_ok' },
        { agent: tcAgent, callId: 'c_tc_1', rootCallId: 'c_tc_1' },
      ) as string) as { status: string; question?: string }
      expect(firstCreate.status).toBe('confirmation_required')
      expect(backendCalls.length).toBe(callsBeforeTeamCreate)

      // Simulate real DSH session events: tool/result -> assistant question -> direct human confirmation
      const pushAndDispatch = (ev: Record<string, unknown>) => {
        sessionEvents.push(ev)
        for (const fn of sessionListeners.get('session/event') ?? []) {
          fn(tcAgent.session, ev)
        }
      }
      pushAndDispatch({
        seq: 1,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: 'c_tc_1',
            source: { callId: 'c_tc_1' },
            content: [{ type: 'text', text: JSON.stringify(firstCreate) }],
            isError: false,
          },
        },
      })
      pushAndDispatch({
        seq: 2,
        type: 'assistant/message',
        surfaceOp: 'append',
        data: { message: { role: 'assistant', content: [{ type: 'text', text: String(firstCreate.question ?? '') }] } },
      })
      pushAndDispatch({
        seq: 3,
        type: 'user/message',
        surfaceOp: 'append',
        data: { id: 'msg-tc-confirm', source: { kind: 'user' }, content: [{ type: 'text', text: '确认创建发布' }] },
      })
      // Second call must pass confirmation gate and call /api/v1/extensions/publish-session/create with publisher_type="team" & team_id
      await expect(registeredTools.get('arkme_miniapp_publish')!.execute(
        { dist_dir: 'dist', publisher_type: 'team', team_ref: 'teamref_ok' },
        { agent: tcAgent, callId: 'c_tc_2', rootCallId: 'c_tc_2' },
      )).rejects.toThrow(/unexpected path: \/api\/v1\/extensions\/publish-session\/create/)
      expect(backendCalls.some(c => c.path === '/api/v1/extensions/publish-session/create' && c.body.publisher_type === 'team' && c.body.team_id === SAMPLE_TEAM_ID)).toBe(true)

      // R3-F5: Mutating bundle bytes between turn 1 and turn 2 invalidates previous confirmation fingerprint
      const tamEvents: Array<Record<string, unknown>> = []
      const tamAgent = {
        id: 's_tamper',
        session: {
          id: 's_tamper',
          header: { id: 's_tamper', cwd: tempWorkspace },
          events: tamEvents,
          snapshotEvents: () => [...tamEvents],
        },
      }
      const tamFirst = JSON.parse(await registeredTools.get('arkme_miniapp_publish')!.execute(
        { dist_dir: 'dist', publisher_type: 'team', team_ref: 'teamref_ok' },
        { agent: tamAgent, callId: 'c_tam_1', rootCallId: 'c_tam_1' },
      ) as string) as { status: string; question?: string }
      expect(tamFirst.status).toBe('confirmation_required')
      const pushTam = (ev: Record<string, unknown>) => {
        tamEvents.push(ev)
        for (const fn of sessionListeners.get('session/event') ?? []) {
          fn(tamAgent.session, ev)
        }
      }
      pushTam({ seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: 'c_tam_1', source: { callId: 'c_tam_1' }, content: [{ type: 'text', text: JSON.stringify(tamFirst) }], isError: false } } })
      pushTam({ seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: String(tamFirst.question ?? '') }] } } })
      pushTam({ seq: 3, type: 'user/message', surfaceOp: 'append', data: { id: 'msg-tam', source: { kind: 'user' }, content: [{ type: 'text', text: '确认创建发布' }] } })
      // Tamper index.html while keeping manifest name/version identical
      writeFileSync(pathMod.join(distDir, 'index.html'), '<!doctype html><html><body><div id="tampered"></div></body></html>')
      const tamSecond = JSON.parse(await registeredTools.get('arkme_miniapp_publish')!.execute(
        { dist_dir: 'dist', publisher_type: 'team', team_ref: 'teamref_ok' },
        { agent: tamAgent, callId: 'c_tam_2', rootCallId: 'c_tam_2' },
      ) as string) as { status: string }
      expect(tamSecond.status).toBe('confirmation_required')

      // R3-F4: Switching active account scope between turn 1 and turn 2 invalidates pending governance confirmation
      const acctEvents: Array<Record<string, unknown>> = []
      const acctAgent = {
        id: 's_acct_switch',
        session: {
          id: 's_acct_switch',
          header: { id: 's_acct_switch' },
          events: acctEvents,
          snapshotEvents: () => [...acctEvents],
        },
      }
      const acctFirst = JSON.parse(await registeredTools.get('arkme_miniapp_trash')!.execute(
        { extension_id: SAMPLE_EXT },
        { agent: acctAgent, callId: 'c_ac_1', rootCallId: 'c_ac_1' },
      ) as string) as { status: string; question?: string }
      expect(acctFirst.status).toBe('confirmation_required')
      const pushAcct = (ev: Record<string, unknown>) => {
        acctEvents.push(ev)
        for (const fn of sessionListeners.get('session/event') ?? []) {
          fn(acctAgent.session, ev)
        }
      }
      pushAcct({ seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: 'c_ac_1', source: { callId: 'c_ac_1' }, content: [{ type: 'text', text: JSON.stringify(acctFirst) }], isError: false } } })
      pushAcct({ seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: String(acctFirst.question ?? '') }] } } })
      pushAcct({ seq: 3, type: 'user/message', surfaceOp: 'append', data: { id: 'msg-ac', source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
      const trashCountBeforeSwitch = backendCalls.filter(c => c.path === '/api/v1/miniapps/trash').length
      activeAccountScope = 'prod:999'
      try {
        await expect(registeredTools.get('arkme_miniapp_trash')!.execute(
          { extension_id: SAMPLE_EXT },
          { agent: acctAgent, callId: 'c_ac_2', rootCallId: 'c_ac_2' },
        )).rejects.toMatchObject({ code: 'confirmation-account-changed' })
        expect(backendCalls.filter(c => c.path === '/api/v1/miniapps/trash').length).toBe(trashCountBeforeSwitch)
      } finally {
        activeAccountScope = 'prod:11'
      }

      // R1-F7: personal publish preserves exact legacy idempotency_key (stable & draft), while team create adds team scope
      const { createHash } = await import('node:crypto')
      const { MiniAppPublishClient, packMiniAppDirectoryToZip } = await import('../../src/miniapps/publisher.js')
      const packed = packMiniAppDirectoryToZip(distDir)
      const recordedKeys: Array<{ label: string; key: string }> = []
      const makeCapturePublisher = (label: string) => new MiniAppPublishClient(
        async (_apiPath, body) => {
          recordedKeys.push({ label, key: String((body as { idempotency_key?: string }).idempotency_key ?? '') })
          throw new Error('stop-after-create')
        },
        fetch,
      )
      await expect(makeCapturePublisher('personal_stable').publishDirectory({ distDir })).rejects.toThrow()
      await expect(makeCapturePublisher('personal_draft').publishDirectory({ distDir, extensionId: SAMPLE_EXT, channel: 'draft' })).rejects.toThrow()
      await expect(makeCapturePublisher('team_stable').publishDirectory({ distDir, publisherType: 'team', teamId: SAMPLE_TEAM_ID })).rejects.toThrow()
      const expectedPersonalStable = `miniapp-${createHash('sha256').update(`new|${packed.sourceManifest.version}|${packed.artifactSha256}`).digest('hex').slice(0, 32)}`
      const expectedPersonalDraft = `miniapp-${createHash('sha256').update(`${SAMPLE_EXT}|draft|root|${packed.sourceManifest.version}|${packed.artifactSha256}`).digest('hex').slice(0, 32)}`
      const expectedTeamStable = `miniapp-${createHash('sha256').update(`new|${packed.sourceManifest.version}|${packed.artifactSha256}|team:${SAMPLE_TEAM_ID}`).digest('hex').slice(0, 32)}`
      expect(recordedKeys).toEqual([
        { label: 'personal_stable', key: expectedPersonalStable },
        { label: 'personal_draft', key: expectedPersonalDraft },
        { label: 'team_stable', key: expectedTeamStable },
      ])
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true })
    }

    // R2-F6: publish_public with show_creation_context routes through shared Owner (rejecting unresolvable teamRef before calling backend)
    const callsBeforePubCtx = backendCalls.length
    const pubCtxSessionEvents: Array<Record<string, unknown>> = []
    const pubCtxAgent = {
      id: 's_pub_ctx',
      session: {
        id: 's_pub_ctx',
        header: { id: 's_pub_ctx' },
        events: pubCtxSessionEvents,
        snapshotEvents: () => [...pubCtxSessionEvents],
      },
    }
    const pubCtxFirst = JSON.parse(await registeredTools.get('arkme_miniapp_publish_public')!.execute(
      { extension_id: SAMPLE_EXT, publisher_type: 'team', team_ref: 'teamref_invalid', show_creation_context: false },
      { agent: pubCtxAgent, callId: 'c_pc_1', rootCallId: 'c_pc_1' },
    ) as string) as { status: string; question?: string }
    expect(pubCtxFirst.status).toBe('confirmation_required')
    const pushPubCtx = (ev: Record<string, unknown>) => {
      pubCtxSessionEvents.push(ev)
      for (const fn of sessionListeners.get('session/event') ?? []) {
        fn(pubCtxAgent.session, ev)
      }
    }
    pushPubCtx({
      seq: 1,
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        message: {
          role: 'tool',
          toolCallId: 'c_pc_1',
          source: { callId: 'c_pc_1' },
          content: [{ type: 'text', text: JSON.stringify(pubCtxFirst) }],
          isError: false,
        },
      },
    })
    pushPubCtx({
      seq: 2,
      type: 'assistant/message',
      surfaceOp: 'append',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: String(pubCtxFirst.question ?? '') }] } },
    })
    pushPubCtx({
      seq: 3,
      type: 'user/message',
      data: { id: 'msg-pc-confirm', source: { kind: 'user' }, content: [{ type: 'text', text: '确认公开上架' }] },
    })
    await expect(registeredTools.get('arkme_miniapp_publish_public')!.execute(
      { extension_id: SAMPLE_EXT, publisher_type: 'team', team_ref: 'teamref_invalid', show_creation_context: false },
      { agent: pubCtxAgent, callId: 'c_pc_2', rootCallId: 'c_pc_2' },
    )).rejects.toMatchObject({ code: 'miniapp-team-ref-invalid' })
    expect(backendCalls.length).toBe(callsBeforePubCtx)

    // 5. OpenAPI CLI supports `--scope team --team-ref ... --include-unpublished --state offline` and `manage`
    const cliStdout: string[] = []
    const mcpToolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const cliFetch: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { params: { name: string; arguments: Record<string, unknown> } }
      mcpToolCalls.push(payload.params)
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { structuredContent: { items: [], release_state: 'team', visibility: 'team', status: 'active' } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const prevKey = process.env.JOTMO_API_KEY
    process.env.JOTMO_API_KEY = 'arkme_test_key'
    try {
      const listExit = await runCli(
        ['list', '--scope', 'team', '--team-ref', 'teamref_ok', '--include-unpublished', '--state', 'offline', '--json'],
        { stdout: s => cliStdout.push(s), stderr: () => {}, cwd: () => '/tmp', fetchImpl: cliFetch },
      )
      expect(listExit).toBe(0)
      expect(mcpToolCalls[0]).toEqual({
        name: 'query_miniapps',
        arguments: { scope: 'team', team_ref: 'teamref_ok', include_unpublished: true, state_filter: 'offline' },
      })

      const manageExit = await runCli(
        ['manage', SAMPLE_EXT, '--action', 'publish_team', '--team-ref', 'teamref_ok', '--version', '1.3.0', '--json'],
        { stdout: s => cliStdout.push(s), stderr: () => {}, cwd: () => '/tmp', fetchImpl: cliFetch },
      )
      expect(manageExit).toBe(0)
      expect(mcpToolCalls[1]).toEqual({
        name: 'manage_miniapp_lifecycle',
        arguments: { extension_id: SAMPLE_EXT, action: 'publish_team', team_ref: 'teamref_ok', version: '1.3.0' },
      })
    } finally {
      if (prevKey === undefined) delete process.env.JOTMO_API_KEY
      else process.env.JOTMO_API_KEY = prevKey
    }
  })
})
