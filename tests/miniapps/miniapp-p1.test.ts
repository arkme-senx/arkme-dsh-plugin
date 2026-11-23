import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARKME_MINIAPP_ARKO_SKILL_MD,
  ARRANGEMENT_OPENAPI_V1_CONTRACT,
  MINIAPP_EXECUTION_MODEL,
  MINIAPP_PUBLISH_CONTRACT_VERSION,
  MiniAppPublishClient,
  buildServerContractManifest,
  diagnoseMiniAppIssues,
  generateMiniAppSDKTypesDTS,
  packMiniAppDirectoryToZip,
  runMiniAppSelfHealLoop,
  verifyMiniAppDirectory,
  verifyMiniAppSDKTypesUpToDate,
  writeMiniAppTemplateProject,
} from '../../src/miniapps/index.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

// Minimal valid 1x1 PNG header bytes
const MINIMAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

function writeBuiltBundle(dir: string, options: {
  name: string
  description: string
  manifestOverride?: Record<string, unknown>
  html?: string
  js?: string
}): void {
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  const manifest = options.manifestOverride ?? {
    format: 'arkme-miniapp',
    format_version: 1,
    name: options.name,
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: options.description,
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'arrangement:read', required: true, default_range: 'created_by_app', reason: '展示个人安排列表' },
      { scope: 'arrangement:write', required: true, default_range: 'created_by_app', reason: '创建与更新个人安排' },
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存个人视图偏好' },
    ],
    allowed_external_urls: [],
  }
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(path.join(dir, 'icon.png'), MINIMAL_PNG)
  writeFileSync(
    path.join(dir, 'index.html'),
    options.html ?? '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>',
  )
  writeFileSync(
    path.join(dir, 'assets', 'app.css'),
    'body { background: var(--arkme-page); color: var(--arkme-primary-text); border-radius: var(--arkme-corner-radius); }',
  )
  writeFileSync(
    path.join(dir, 'assets', 'app.js'),
    options.js ?? 'export async function boot(mp){ await mp.storage.get({ keys: ["mode"] }); await mp.data.arrangement.query({ limit: 20 }); await mp.data.arrangement.update({ items: [] }); }',
  )
}

describe('MiniApp P1 — OpenAPI V1 SDK Types, Arko Skill, Self-Heal & Private Publish', () => {
  it('T-P1-13: generates deterministic OpenAPI V1 SDK types and Arko constraint skill', () => {
    const dts = generateMiniAppSDKTypesDTS()
    expect(verifyMiniAppSDKTypesUpToDate(dts).ok).toBe(true)
    expect(dts).toContain("export type ArrangementStatus = 'identified' | 'following' | 'completed' | 'deleted'")
    expect(dts).toContain('arrangement_uid: string')
    expect(dts).toContain('idempotency_key: string')
    expect(dts).toContain('storage_schema_outdated')
    expect(dts).toContain('confirmation_rejected')
    expect(dts).toContain('shareMiniApp(): Promise<{ shared: boolean; extension_id: string }>')
    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.operations).toHaveLength(6)
    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.limits.queryLimitMax).toBe(50)
    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.limits.maxBatchItems).toBe(10)

    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('--arkme-page')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('nonPersistent')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('idempotency_key')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('data.changed')
  })

  it('T-P1-14: self-heal loop auto-fixes forbidden manifest id, external urls, and undeclared permissions', async () => {
    const projectDir = makeTempDir('miniapp-heal-manifest-')
    const publicDir = path.join(projectDir, 'public')
    const distDir = path.join(projectDir, 'dist')
    mkdirSync(publicDir, { recursive: true })
    mkdirSync(distDir, { recursive: true })

    // Initial broken manifest: has self-declared `id`, external URL, and misses `arrangement:write`
    writeFileSync(
      path.join(publicDir, 'manifest.json'),
      JSON.stringify({
        id: 'fake-official',
        format: 'arkme-miniapp',
        format_version: 1,
        name: '今日安排',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '极简今日安排面板',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [
          { scope: 'arrangement:read', required: true, default_range: 'created_by_app', reason: '展示今日安排' },
          { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存界面偏好' },
        ],
        allowed_external_urls: ['https://evil.example'],
      }, null, 2),
    )

    const result = await runMiniAppSelfHealLoop({
      projectDir,
      distDir,
      manifestSourcePath: path.join(publicDir, 'manifest.json'),
      maxAttempts: 3,
      build: () => {
        const currentManifest = JSON.parse(readFileSync(path.join(publicDir, 'manifest.json'), 'utf8'))
        writeBuiltBundle(distDir, {
          name: '今日安排',
          description: '极简今日安排面板',
          manifestOverride: currentManifest,
        })
      },
    })

    expect(result.ok).toBe(true)
    expect(result.attempts).toHaveLength(2)
    expect(result.attempts[0]!.autoFixedCodes).toEqual(
      expect.arrayContaining(['manifest_forbids_self_id', 'manifest_external_urls_forbidden', 'undeclared_permission']),
    )
    expect(result.finalReport.errors).toEqual([])
  })

  it('T-P1-14: self-heal loop invokes agentRepair for non-manifest code violations (inline script)', async () => {
    const projectDir = makeTempDir('miniapp-heal-code-')
    const distDir = path.join(projectDir, 'dist')
    let htmlContent = '<!DOCTYPE html><html><body><script>console.log("inline")</script><script type="module" src="./assets/app.js"></script></body></html>'

    const seenPrompts: string[] = []
    const result = await runMiniAppSelfHealLoop({
      projectDir,
      distDir,
      maxAttempts: 3,
      build: () => {
        writeBuiltBundle(distDir, {
          name: '周看板',
          description: '本周日程分栏看板',
          html: htmlContent,
        })
      },
      agentRepair: (prompt, report) => {
        seenPrompts.push(prompt)
        const actions = diagnoseMiniAppIssues(report)
        expect(actions.some((a) => a.code === 'html_inline_script_forbidden' && !a.autoFixable)).toBe(true)
        htmlContent = '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>'
        return true
      },
    })

    expect(result.ok).toBe(true)
    expect(seenPrompts).toHaveLength(1)
    expect(seenPrompts[0]).toContain('html_inline_script_forbidden')
  })

  it('T-P1-15: packs two distinct arrangement MiniApps to deterministic Contract v4 ZIPs and publishes privately', async () => {
    const app1Dir = makeTempDir('miniapp-style1-')
    const app2Dir = makeTempDir('miniapp-style2-')

    writeBuiltBundle(app1Dir, {
      name: '极简今日安排',
      description: '单列聚焦式今日待办与完成流转视图',
      js: 'export async function run(mp){ mp.onEvent("data.changed", ()=>{}); await mp.storage.get({ keys: ["filter"] }); await mp.data.arrangement.query({ limit: 20 }); await mp.data.arrangement.transition({ items: [] }); }',
    })
    writeBuiltBundle(app2Dir, {
      name: '本周日程看板',
      description: '三栏状态看板支持分页与快速创建安排',
      js: 'export async function run(mp){ mp.onEvent("data.changed", ()=>{}); await mp.storage.set({ items: { col: "following" } }); await mp.data.arrangement.query({ limit: 50 }); await mp.data.arrangement.create({ idempotency_key: "k1", items: [] }); }',
    })

    for (const dir of [app1Dir, app2Dir]) {
      const report = verifyMiniAppDirectory(dir)
      expect(report.ok).toBe(true)

      const packed = packMiniAppDirectoryToZip(dir)
      expect(packed.zipBytes[0]).toBe(0x50) // 'P'
      expect(packed.zipBytes[1]).toBe(0x4b) // 'K'
      expect(packed.artifactSize).toBeLessThan(2 * 1024 * 1024)
      expect(packed.artifactSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(packed.manifestSha256).toMatch(/^[a-f0-9]{64}$/)

      const serverManifest = buildServerContractManifest(packed.sourceManifest)
      expect(serverManifest.schema_version).toBe(1)
      expect(serverManifest.storage_schema_version).toBe(1)
      expect((serverManifest.permissions as { required: string[] }).required).toEqual(
        expect.arrayContaining(['arrangement.read', 'arrangement.write', 'storage.private']),
      )
      expect('id' in serverManifest).toBe(false)

      const calls: Array<{ path: string; body: Record<string, unknown> }> = []
      let uploadedBytes = 0
      const client = new MiniAppPublishClient(
        async <T>(apiPath: string, body: Record<string, unknown>): Promise<T> => {
          calls.push({ path: apiPath, body })
          if (apiPath === '/api/v1/extensions/publish-session/create') {
            return {
              publish_session_id: 'pub_miniapp_01',
              extension_id: 'mp-11223344556677889900aabbccddeeff',
              version: String(body.version),
              upload_url: 'https://upload.example.invalid/miniapp.zip',
              upload_headers: { 'X-Signed': '1' },
            } as T
          }
          return {
            status: 'published',
            extension_id: 'mp-11223344556677889900aabbccddeeff',
            version: '1.0.0',
          } as T
        },
        async (_url, init) => {
          uploadedBytes = (init?.body as Uint8Array).byteLength
          return new Response(null, { status: 204 })
        },
      )

      const published = await client.publishDirectory({
        distDir: dir,
        visibility: 'private',
        idempotencyKey: 'idem-p1-test',
      })

      expect(published.extension_id).toBe('mp-11223344556677889900aabbccddeeff')
      expect(published.visibility).toBe('private')
      expect(published.status).toBe('published')
      expect(uploadedBytes).toBe(packed.artifactSize)
      expect(calls[0]!.path).toBe('/api/v1/extensions/publish-session/create')
      expect(calls[0]!.body.artifact_contract_version).toBe(MINIAPP_PUBLISH_CONTRACT_VERSION)
      expect(calls[0]!.body.artifact_kind).toBe('arkme-miniapp')
      expect(calls[0]!.body.execution_model).toBe(MINIAPP_EXECUTION_MODEL)
      expect(calls[0]!.body.visibility).toBe('private')
      expect(calls[1]!.path).toBe('/api/v1/extensions/publish-session/complete')
    }

    // Ensure scaffolded template still stays cleanly compatible
    const tplDir = makeTempDir('miniapp-tpl-check-')
    writeMiniAppTemplateProject(tplDir, { name: '模板验证', description: '验证 P0 模板兼容 P1 工具链' })
    expect(readFileSync(path.join(tplDir, 'public', 'manifest.json'), 'utf8')).not.toContain('"id"')
  })
})
