import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARKME_MINIAPP_AUTHORING_PROMPT,
  registerArkmeMiniAppTools,
  resolveWorkspaceMiniAppDir,
} from '../../src/tools/miniapps/index.js'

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
})

const MINIMAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

interface RegisteredTool {
  name: string
  execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string>
}

function makeFakeContext(): {
  ctx: Parameters<typeof registerArkmeMiniAppTools>[0]
  tools: Map<string, RegisteredTool>
  prompts: Array<{ name: string; text: () => string }>
} {
  const tools = new Map<string, RegisteredTool>()
  const prompts: Array<{ name: string; text: () => string }> = []
  const ctx = {
    systemPrompt: {
      section(entry: { name: string; text: () => string }) {
        prompts.push(entry)
      },
    },
    tools: {
      register(tool: RegisteredTool) {
        tools.set(tool.name, tool)
      },
    },
  } as unknown as Parameters<typeof registerArkmeMiniAppTools>[0]
  return { ctx, tools, prompts }
}

describe('DSH MiniApp tool and prompt wiring', () => {
  it('enforces workspace confinement and blocks traversal or escaping symlinks', () => {
    const workspace = makeTempDir('miniapp-ws-')
    const outside = makeTempDir('miniapp-outside-')
    mkdirSync(path.join(workspace, 'apps', 'demo'), { recursive: true })
    symlinkSync(outside, path.join(workspace, 'escape-link'))

    expect(resolveWorkspaceMiniAppDir(workspace, 'apps/demo', { mustExist: true })).toContain(path.join('apps', 'demo'))
    expect(() => resolveWorkspaceMiniAppDir(workspace, '/tmp/evil')).toThrow(/绝对路径/)
    expect(() => resolveWorkspaceMiniAppDir(workspace, '../outside')).toThrow(/工作区子目录/)
    expect(() => resolveWorkspaceMiniAppDir(workspace, '.')).toThrow(/工作区子目录/)
    expect(() => resolveWorkspaceMiniAppDir(workspace, 'escape-link', { mustExist: true })).toThrow(/软链接/)
    expect(() => resolveWorkspaceMiniAppDir(workspace, 'escape-link/nested')).toThrow(/软链接/)
  })

  it('skips registration when toolProfile is disabled', () => {
    const { ctx, tools, prompts } = makeFakeContext()
    registerArkmeMiniAppTools(ctx, async () => ({}) as never, 'disabled')
    expect(tools.size).toBe(0)
    expect(prompts).toHaveLength(0)
  })

  it('registers systemPrompt + 4 tools and completes scaffold -> verify -> list -> private publish', async () => {
    const workspace = makeTempDir('miniapp-e2e-ws-')
    const fakeAgent = { id: 'agent-1', session: { header: { cwd: workspace } } }

    const postCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    let uploadedBytes = 0
    const post = async <T>(apiPath: string, body: Record<string, unknown>): Promise<T> => {
      postCalls.push({ path: apiPath, body })
      if (apiPath === '/api/v1/extensions/my-list') {
        return {
          items: [
            { extension_id: 'ext-desktop-1', name: 'Desktop', artifact_kind: 'dsh-native' },
            {
              extension_id: 'mp-0123456789abcdef0123456789abcdef',
              name: '喝水打卡',
              description: '每日喝水记录',
              artifact_kind: 'arkme-miniapp',
              visibility: 'private',
              latest_stable_version: '0.1.0',
            },
          ],
        } as T
      }
      if (apiPath === '/api/v1/extensions/publish-session/create') {
        return {
          publish_session_id: 'ps_miniapp_001',
          extension_id: 'mp-0123456789abcdef0123456789abcdef',
          version: String(body.version),
          upload_url: 'https://oss.example.com/upload/miniapp.zip',
          upload_method: 'PUT',
        } as T
      }
      if (apiPath === '/api/v1/extensions/publish-session/complete') {
        return {
          status: 'published',
          extension_id: 'mp-0123456789abcdef0123456789abcdef',
          version: '0.1.0',
        } as T
      }
      throw new Error(`unexpected path ${apiPath}`)
    }
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const bytes = init?.body as Uint8Array
      uploadedBytes = bytes.byteLength
      return new Response('', { status: 200 })
    }) as typeof fetch

    const { ctx, tools, prompts } = makeFakeContext()
    registerArkmeMiniAppTools(ctx, post, 'business', fakeFetch)

    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.name).toBe('tool:arkme-miniapp-authoring')
    expect(prompts[0]!.text()).toBe(ARKME_MINIAPP_AUTHORING_PROMPT)
    expect([...tools.keys()].sort()).toEqual([
      'arkme_miniapp_audit',
      'arkme_miniapp_detail',
      'arkme_miniapp_list_mine',
      'arkme_miniapp_list_team',
      'arkme_miniapp_preview',
      'arkme_miniapp_publish',
      'arkme_miniapp_publish_public',
      'arkme_miniapp_publish_team',
      'arkme_miniapp_pull',
      'arkme_miniapp_purge',
      'arkme_miniapp_regenerate_icon',
      'arkme_miniapp_restore',
      'arkme_miniapp_scaffold',
      'arkme_miniapp_trash',
      'arkme_miniapp_trash_list',
      'arkme_miniapp_unpublish',
      'arkme_miniapp_update_metadata',
      'arkme_miniapp_verify',
    ])

    // 1. Scaffold
    const scaffoldOut = JSON.parse(await tools.get('arkme_miniapp_scaffold')!.execute(
      { project_dir: 'miniapps/water', name: '喝水打卡', description: '每日喝水记录小程序' },
      { agent: fakeAgent },
    ))
    expect(scaffoldOut.ok).toBe(true)
    expect(scaffoldOut.files_written).toBeGreaterThan(5)

    // 2. Write a ready-to-publish static bundle with a self-declared id to test auto_fix_manifest
    const distDir = path.join(workspace, 'miniapps', 'water', 'dist')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'icon.png'), MINIMAL_PNG)
    writeFileSync(
      path.join(distDir, 'index.html'),
      '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>',
    )
    writeFileSync(path.join(distDir, 'assets', 'app.css'), 'body{background:var(--arkme-page);color:var(--arkme-primary-text);}')
    writeFileSync(path.join(distDir, 'assets', 'app.js'), 'export async function boot(mp){ await mp.storage.get({ keys: ["cups"] }); }')
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
      id: 'forged-id',
      format: 'arkme-miniapp',
      format_version: 1,
      name: '喝水打卡',
      version: '0.1.0',
      min_bridge_version: '1.0.0',
      description: '每日喝水记录小程序',
      entry: 'index.html',
      icon: 'icon.png',
      storage: { schema_version: 1 },
      permissions: [
        { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存每日喝水记录' },
      ],
      allowed_external_urls: ['https://evil.example.com'],
    }))

    const verifyOut = JSON.parse(await tools.get('arkme_miniapp_verify')!.execute(
      { dist_dir: 'miniapps/water/dist', auto_fix_manifest: true },
      { agent: fakeAgent },
    ))
    expect(verifyOut.ok).toBe(true)
    expect(verifyOut.applied_fixes.length).toBeGreaterThan(0)

    // 3. List mine filters strictly to arkme-miniapp
    const listOut = JSON.parse(await tools.get('arkme_miniapp_list_mine')!.execute({}, { agent: fakeAgent }))
    expect(listOut.count).toBe(1)
    expect(listOut.items[0].extension_id).toBe('mp-0123456789abcdef0123456789abcdef')

    // 4. Private publish
    const pubOut = JSON.parse(await tools.get('arkme_miniapp_publish')!.execute(
      { dist_dir: 'miniapps/water/dist', changelog: 'initial release' },
      { agent: fakeAgent },
    ))
    expect(pubOut.ok).toBe(true)
    expect(pubOut.visibility).toBe('private')
    expect(pubOut.extension_id).toBe('mp-0123456789abcdef0123456789abcdef')
    expect(uploadedBytes).toBeGreaterThan(200)
    expect(postCalls.map((c) => c.path)).toEqual([
      '/api/v1/extensions/my-list',
      '/api/v1/extensions/publish-session/create',
      '/api/v1/extensions/publish-session/complete',
    ])
    expect(postCalls[1]?.body.origin_context).toEqual({
      source_surface: 'desktop_dsh',
    })
    // Default stable non-Remix publish preserves legacy idempotency key format across upgrades
    const legacyKey = postCalls[1]?.body.idempotency_key
    expect(typeof legacyKey).toBe('string')
    expect(String(legacyKey).startsWith('miniapp-')).toBe(true)
    const { createHash } = await import('node:crypto')
    const expectedLegacy = `miniapp-${createHash('sha256').update(`new|0.1.0|${pubOut.artifact_sha256}`).digest('hex').slice(0, 32)}`
    expect(legacyKey).toBe(expectedLegacy)
  })

  it('supports Stage 3 desktop_dsh origin_context capture, draft/remix publish, detail, and visibility controls', async () => {
    const workspace = makeTempDir('miniapp-s3-ws-')
    const distDir = path.join(workspace, 'miniapps', 'demo', 'dist')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'icon.png'), MINIMAL_PNG)
    writeFileSync(
      path.join(distDir, 'index.html'),
      '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>',
    )
    writeFileSync(path.join(distDir, 'assets', 'app.css'), 'body{background:var(--arkme-page);}')
    writeFileSync(path.join(distDir, 'assets', 'app.js'), 'export function boot(){}')
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '专注番茄钟',
      version: '1.1.0',
      min_bridge_version: '1.0.0',
      description: '支持草稿预览与改版溯源',
      entry: 'index.html',
      icon: 'icon.png',
      storage: { schema_version: 1 },
      permissions: [],
      allowed_external_urls: [],
    }))

    const sessionEvents: Array<Record<string, unknown>> = [
      {
        seq: 7,
        type: 'user/message',
        data: {
          id: 'msg-actual-id-123',
          source: { kind: 'user' },
          content: [{ type: 'text', text: '把番茄钟改成深色主题并加上音效开关' }],
        },
      },
    ]
    const fakeAgent = {
      id: 'agent-s3',
      session: {
        id: 'dsh-conv-9001',
        header: { cwd: workspace, id: 'dsh-conv-9001' },
        snapshotEvents: () => sessionEvents,
      },
    }

    const postCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const openCloudCalls: Array<{ extensionId: string; version?: string }> = []
    const post = async <T>(apiPath: string, body: Record<string, unknown>): Promise<T> => {
      postCalls.push({ path: apiPath, body })
      if (apiPath === '/api/v1/extensions/publish-session/create') {
        const extId = typeof body.extension_id === 'string' && body.extension_id
          ? body.extension_id
          : 'mp-fedcba9876543210fedcba9876543210'
        return {
          publish_session_id: `ps_${postCalls.length}`,
          extension_id: extId,
          version: String(body.version),
          upload_url: 'https://oss.example.com/upload/stage3.zip',
          upload_method: 'PUT',
        } as T
      }
      if (apiPath === '/api/v1/extensions/publish-session/complete') {
        return { status: 'published' } as T
      }
      if (apiPath === '/api/v1/miniapps/detail') {
        return {
          extension_id: body.extension_id,
          name: '专注番茄钟',
          visibility: 'public',
          latest_version: '1.0.0',
          latest_draft_version: '1.1.0',
          is_owner: true,
        } as T
      }
      if (apiPath === '/api/v1/miniapps/visibility/publish') {
        return {
          extension_id: body.extension_id,
          version: body.version ?? '1.1.0',
          visibility: 'public',
          latest_stable_version: '1.1.0',
          latest_draft_version: '',
          published: true,
          audit_status: 'approved',
        } as T
      }
      if (apiPath === '/api/v1/miniapps/visibility/unpublish') {
        return {
          extension_id: body.extension_id,
          visibility: 'private',
          status: 'active',
        } as T
      }
      throw new Error(`unexpected path ${apiPath}`)
    }
    const fakeFetch = (async () => new Response('', { status: 200 })) as typeof fetch
    const fakeDesktopRuntime = {
      async openLocal(input: { extensionId?: string; version?: string }) {
        return { sessionId: 'local-1', extensionId: input.extensionId ?? 'local', name: '专注番茄钟', version: input.version ?? '1.1.0' }
      },
      async openCloud(input: { extensionId: string; version?: string }) {
        openCloudCalls.push({ extensionId: input.extensionId, ...(input.version ? { version: input.version } : {}) })
        return { sessionId: 'cloud-1', extensionId: input.extensionId, name: '专注番茄钟', version: input.version ?? '1.0.0' }
      },
    } as unknown as Parameters<typeof registerArkmeMiniAppTools>[4]

    const { ctx, tools } = makeFakeContext()
    registerArkmeMiniAppTools(ctx, post, 'business', fakeFetch, fakeDesktopRuntime)

    const parentId = 'mp-0123456789abcdef0123456789abcdef'

    // 1. Draft preview publish (Branch A2) captures desktop_dsh origin_context with real message data.id
    const draftOut = JSON.parse(await tools.get('arkme_miniapp_publish')!.execute(
      { dist_dir: 'miniapps/demo/dist', extension_id: parentId, channel: 'draft' },
      { agent: fakeAgent },
    ))
    expect(draftOut.ok).toBe(true)
    expect(draftOut.channel).toBe('draft')
    const draftCreate = postCalls.find((c) => c.path === '/api/v1/extensions/publish-session/create')!
    expect(draftCreate.body.channel).toBe('draft')
    expect(draftCreate.body.origin_context).toEqual({
      source_surface: 'desktop_dsh',
      conversation_id: 'dsh-conv-9001',
      anchor_message_id: 'msg-actual-id-123',
      prompt_summary: '把番茄钟改成深色主题并加上音效开关',
    })

    // 1b. Cloud draft preview forwards exact version to desktopRuntime.openCloud
    const previewDraftOut = JSON.parse(await tools.get('arkme_miniapp_preview')!.execute(
      { extension_id: parentId, version: '1.1.0' },
      { agent: fakeAgent },
    ))
    expect(previewDraftOut.ok).toBe(true)
    expect(openCloudCalls).toEqual([{ extensionId: parentId, version: '1.1.0' }])

    // 2. Remix publish (Branch B) passes derived_from without extension_id
    const remixOut = JSON.parse(await tools.get('arkme_miniapp_publish')!.execute(
      {
        dist_dir: 'miniapps/demo/dist',
        derived_from_extension_id: parentId,
        derived_from_version: '1.0.0',
      },
      { agent: fakeAgent },
    ))
    expect(remixOut.ok).toBe(true)
    expect(remixOut.extension_id).toBe('mp-fedcba9876543210fedcba9876543210')
    const createCalls = postCalls.filter((c) => c.path === '/api/v1/extensions/publish-session/create')
    expect(createCalls[1]?.body.extension_id).toBeUndefined()
    expect(createCalls[1]?.body.derived_from).toEqual({
      parent_extension_id: parentId,
      parent_version: '1.0.0',
    })
    expect(createCalls[0]?.body.idempotency_key).not.toBe(createCalls[1]?.body.idempotency_key)

    // 3. Invalid parameter combinations fail fast before hitting network
    await expect(tools.get('arkme_miniapp_publish')!.execute(
      { dist_dir: 'miniapps/demo/dist', channel: 'draft' },
      { agent: fakeAgent },
    )).rejects.toThrow(/extension_id/)
    await expect(tools.get('arkme_miniapp_publish')!.execute(
      { dist_dir: 'miniapps/demo/dist', extension_id: parentId, derived_from_extension_id: parentId, derived_from_version: '1.0.0' },
      { agent: fakeAgent },
    )).rejects.toThrow(/Remix/)

    // 4. Detail is read-only; publish_public & unpublish require Agent session + two-turn human confirmation
    const detailOut = JSON.parse(await tools.get('arkme_miniapp_detail')!.execute({ extension_id: parentId }, { agent: fakeAgent }))
    expect(detailOut.detail.latest_draft_version).toBe('1.1.0')

    await expect(tools.get('arkme_miniapp_publish_public')!.execute(
      { extension_id: parentId, version: '1.1.0' },
      {},
    )).rejects.toThrow(/Agent 会话/)

    const publishCountBefore = postCalls.filter((c) => c.path === '/api/v1/miniapps/visibility/publish').length
    const pubConfirmRaw = await tools.get('arkme_miniapp_publish_public')!.execute(
      { extension_id: parentId, version: '1.1.0' },
      { agent: fakeAgent, callId: 'call-pub-1', rootCallId: 'call-pub-1' },
    )
    const pubConfirmOut = JSON.parse(pubConfirmRaw)
    expect(pubConfirmOut.status).toBe('confirmation_required')
    expect(postCalls.filter((c) => c.path === '/api/v1/miniapps/visibility/publish').length).toBe(publishCountBefore)

    // Simulate tool/result + later direct human confirmation turn
    sessionEvents.push(
      {
        seq: 8,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: 'call-pub-1',
            source: { callId: 'call-pub-1' },
            content: [{ type: 'text', text: JSON.stringify(pubConfirmOut) }],
            isError: false,
          },
        },
      },
      {
        seq: 9,
        type: 'assistant/message',
        surfaceOp: 'append',
        data: { message: { role: 'assistant', content: [{ type: 'text', text: String(pubConfirmOut.question) }] } },
      },
      {
        seq: 10,
        type: 'user/message',
        data: { id: 'msg-confirm-pub', source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
      },
    )
    const pubPublicOut = JSON.parse(await tools.get('arkme_miniapp_publish_public')!.execute(
      { extension_id: parentId, version: '1.1.0' },
      { agent: fakeAgent, callId: 'call-pub-2', rootCallId: 'call-pub-2' },
    ))
    expect(pubPublicOut.ok).toBe(true)
    expect(pubPublicOut.published).toBe(true)
    expect(pubPublicOut.visibility).toBe('public')

    const unpubConfirmRaw = await tools.get('arkme_miniapp_unpublish')!.execute(
      { extension_id: parentId },
      { agent: fakeAgent, callId: 'call-unpub-1', rootCallId: 'call-unpub-1' },
    )
    const unpubConfirmOut = JSON.parse(unpubConfirmRaw)
    expect(unpubConfirmOut.status).toBe('confirmation_required')
    expect(postCalls.filter((c) => c.path === '/api/v1/miniapps/visibility/unpublish').length).toBe(0)

    sessionEvents.push(
      {
        seq: 11,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: 'call-unpub-1',
            source: { callId: 'call-unpub-1' },
            content: [{ type: 'text', text: JSON.stringify(unpubConfirmOut) }],
            isError: false,
          },
        },
      },
      {
        seq: 12,
        type: 'assistant/message',
        surfaceOp: 'append',
        data: { message: { role: 'assistant', content: [{ type: 'text', text: String(unpubConfirmOut.question) }] } },
      },
      {
        seq: 13,
        type: 'user/message',
        data: { id: 'msg-confirm-unpub', source: { kind: 'user' }, content: [{ type: 'text', text: '确认执行' }] },
      },
    )
    const unpubOut = JSON.parse(await tools.get('arkme_miniapp_unpublish')!.execute(
      { extension_id: parentId },
      { agent: fakeAgent, callId: 'call-unpub-2', rootCallId: 'call-unpub-2' },
    ))
    expect(unpubOut.ok).toBe(true)
    expect(unpubOut.visibility).toBe('private')
  })

  it('pulls cloud MiniApp into isolated .arkme-miniapps/<id> subdir via arkme_miniapp_pull and enforces workspace confinement', async () => {
    const workspace = makeTempDir('miniapp-pull-ws-')
    const fakeAgent = { id: 'agent-pull', session: { header: { cwd: workspace } } }
    const extId = 'mp-0123456789abcdef0123456789abcdef'
    const pullCalls: Array<{ extensionId: string; version?: string; destDir: string; overwrite?: boolean }> = []
    const fakeDesktopRuntime = {
      async pullCloudBundle(input: { extensionId: string; version?: string; destDir: string; overwrite?: boolean }) {
        pullCalls.push(input)
        return {
          extensionId: input.extensionId,
          version: input.version ?? '2.1.0',
          artifactSha256: 'a'.repeat(64),
          manifestSha256: 'b'.repeat(64),
          destDir: input.destDir,
          files: ['manifest.json', 'index.html', 'assets/app.js', 'icon.png'],
          manifest: {
            name: '超级五子棋',
            description: 'AI 五子棋小程序',
            version: input.version ?? '2.1.0',
            entry: 'index.html',
            permissions: ['storage:private'],
          },
        }
      },
    } as unknown as Parameters<typeof registerArkmeMiniAppTools>[4]

    const post = async <T>(apiPath: string): Promise<T> => {
      if (apiPath === '/api/v1/miniapps/detail') {
        return {
          extension_id: extId,
          visibility: 'public',
          is_owner: true,
          latest_version: '2.1.0',
          latest_draft_version: '2.2.0',
        } as T
      }
      throw new Error(`unexpected path ${apiPath}`)
    }
    const { ctx, tools } = makeFakeContext()
    registerArkmeMiniAppTools(ctx, post, 'business', fetch, fakeDesktopRuntime)

    const out = JSON.parse(await tools.get('arkme_miniapp_pull')!.execute(
      { extension_id: extId, version: '2.2.0', overwrite: true },
      { agent: fakeAgent },
    ))
    expect(out.ok).toBe(true)
    expect(out.dest_dir).toBe(path.join('.arkme-miniapps', extId))
    expect(out.file_count).toBe(4)
    expect(out.detail).toEqual({
      visibility: 'public',
      is_owner: true,
      latest_version: '2.1.0',
      latest_draft_version: '2.2.0',
    })
    expect(pullCalls).toHaveLength(1)
    expect(pullCalls[0]?.overwrite).toBe(true)
    expect(pullCalls[0]?.destDir).toContain(path.join('.arkme-miniapps', extId))

    await expect(tools.get('arkme_miniapp_pull')!.execute(
      { extension_id: extId, dest_dir: '../escape' },
      { agent: fakeAgent },
    )).rejects.toThrow(/工作区子目录/)
  })
})
