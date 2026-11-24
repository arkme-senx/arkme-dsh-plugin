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
      'arkme_miniapp_list_mine',
      'arkme_miniapp_preview',
      'arkme_miniapp_publish',
      'arkme_miniapp_scaffold',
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
  })
})
