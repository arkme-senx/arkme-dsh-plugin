import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARKME_MINIAPP_ARKO_SKILL_MD,
  ARRANGEMENT_OPENAPI_V1_CONTRACT,
  MINIAPP_EXECUTION_MODEL,
  MINIAPP_PUBLISH_CONTRACT_VERSION,
  MiniAppPublishClient,
  applyDeterministicManifestFixes,
  buildServerContractManifest,
  diagnoseMiniAppIssues,
  generateMiniAppSDKTypesDTS,
  loadOpenAPIV1ArrangementSnapshot,
  packMiniAppDirectoryToZip,
  resolveCheckedInSDKTypesPath,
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
      { scope: 'arrangement:read', required: true, default_range: 'all', reason: '展示个人安排列表' },
      { scope: 'arrangement:write', required: true, default_range: 'created_by_app', reason: '创建与更新个人安排' },
      { scope: 'arrangement:delete', required: false, default_range: 'created_by_app', reason: '删除用户确认移除的安排' },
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
    options.js ?? 'export async function boot(mp){ await mp.storage.get({ keys: ["mode"] }); await mp.data.arrangement.query({ limit: 20 }); await mp.data.arrangement.update({ items: [] }); await mp.data.arrangement.delete({ items: [] }); await mp.ui.toast({ message: "ok" }); }',
  )
}

describe('MiniApp P1 — OpenAPI V1 SDK Types, Arko Skill, Self-Heal & Private Publish', () => {
  it('T-P1-13: verifies checked-in SDK types against OpenAPI V1 snapshot (real drift detection) and Arko skill', () => {
    const checkedIn = readFileSync(resolveCheckedInSDKTypesPath(), 'utf8')
    expect(verifyMiniAppSDKTypesUpToDate(checkedIn).ok).toBe(true)
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)
    expect(verifyMiniAppSDKTypesUpToDate(`${checkedIn}\n// drift`).ok).toBe(false)

    const dts = generateMiniAppSDKTypesDTS()
    expect(dts).toContain("export type ArrangementStatus = 'identified' | 'following' | 'completed' | 'deleted'")
    expect(dts).toContain("export type ArrangementWriteRejectionReason = 'not_found' | 'state_changed' | 'version_changed'")
    expect(dts).toContain('page_cursor?: string')
    expect(dts).toContain('next_page_cursor?: string')
    expect(dts).toContain('due_start_at?: number')
    expect(dts).toContain('updated_end_at?: number')
    // OpenAPI V1 requires per-item item_id + idempotency_key (never top-level idempotency_key)
    expect(dts).toMatch(/interface CreateArrangementsInput[\s\S]*items: Array<\{\s*item_id: string\s*idempotency_key: string/)
    expect(dts).toMatch(/interface TransitionArrangementsInput[\s\S]*expected_status: ArrangementStatus/)
    expect(dts).toMatch(/interface DeleteArrangementsInput[\s\S]*expected_status: ArrangementStatus/)
    const deleteBlock = /interface DeleteArrangementsInput \{([\s\S]*?)\n\}/.exec(dts)?.[1] ?? ''
    expect(deleteBlock).not.toContain('title?:')

    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.operations).toHaveLength(6)
    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.limits.queryLimitMax).toBe(50)
    expect(ARRANGEMENT_OPENAPI_V1_CONTRACT.limits.maxBatchItems).toBe(10)

    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('--arkme-page')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('nonPersistent')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('idempotency_key')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('15 writes/minute')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('256 KiB')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('data.changed')
  })

  it('T-P1-13: SDK interfaces are generated from the snapshot field tables (not hand-written)', () => {
    const snap = loadOpenAPIV1ArrangementSnapshot()
    // The bundled JSON module must equal the checked-in file byte-for-byte after parsing.
    const snapshotFile = fileURLToPath(new URL('../../src/miniapps/openapi-v1-arrangement.snapshot.json', import.meta.url))
    expect(snap).toEqual(JSON.parse(readFileSync(snapshotFile, 'utf8')))

    const dts = generateMiniAppSDKTypesDTS()
    const itemBlock = /export interface ArrangementItem \{([\s\S]*?)\n\}/.exec(dts)?.[1] ?? ''
    expect(itemBlock).toContain('title?: string')
    expect(itemBlock).toContain('created_at?: number')
    expect(itemBlock).toContain('updated_at: number')
    expect(itemBlock).not.toContain('record_uid')
    expect(itemBlock).not.toContain('source_app')

    // Adding a field to a table must change the generated interface.
    const mutated = structuredClone(snap)
    const create = mutated.operations.find((op) => op.operation_id === 'createArrangements')!
    create.item_optional_fields = [...(create.item_optional_fields ?? []), 'remind_at']
    expect(generateMiniAppSDKTypesDTS(mutated)).toMatch(/interface CreateArrangementsInput[\s\S]*remind_at\?: number[\s\S]*interface UpdateArrangementsInput/)
    expect(generateMiniAppSDKTypesDTS(mutated)).not.toEqual(dts)

    // A field with no TS mapping fails loudly instead of silently disappearing.
    const unknownField = structuredClone(snap)
    unknownField.operations.find((op) => op.operation_id === 'deleteArrangements')!.item_required_fields!.push('brand_new_field')
    expect(() => generateMiniAppSDKTypesDTS(unknownField)).toThrow(/brand_new_field/)
  })

  const openapiDir = process.env.JOTMO_OPENAPI_DIR
    ?? fileURLToPath(new URL('../../../jotmo-openapi', import.meta.url))
  const modelsGo = path.join(openapiDir, 'internal', 'arrangementcap', 'models.go')
  it.skipIf(!existsSync(modelsGo))('T-P1-13: snapshot field tables match jotmo-openapi models.go json tags (independent drift check)', () => {
    const source = readFileSync(modelsGo, 'utf8')
    const structFields = (name: string): { required: string[]; optional: string[] } => {
      const body = new RegExp(`type ${name} struct \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1]
      if (body === undefined) throw new Error(`struct ${name} not found in models.go`)
      const required: string[] = []
      const optional: string[] = []
      for (const match of body.matchAll(/json:"([a-z0-9_]+)(,omitempty)?"/g)) {
        ;(match[2] ? optional : required).push(match[1]!)
      }
      return { required, optional }
    }
    const enumValues = (typeName: string): string[] =>
      [...source.matchAll(new RegExp(`\\w+\\s+${typeName}\\s*=\\s*"([a-z_]+)"`, 'g'))].map((m) => m[1]!)
    const sorted = (values: readonly string[]): string[] => [...values].sort()

    const snap = loadOpenAPIV1ArrangementSnapshot()
    expect(snap.statuses).toEqual(enumValues('Status'))
    expect(snap.reminder_states).toEqual(enumValues('ReminderState'))
    expect(snap.write_statuses).toEqual(enumValues('WriteStatus'))
    expect(snap.write_rejection_reasons).toEqual(enumValues('WriteReason'))

    const arrangement = structFields(snap.arrangement_fields.go_struct)
    expect(sorted(snap.arrangement_fields.required)).toEqual(sorted(arrangement.required))
    expect(sorted(snap.arrangement_fields.optional)).toEqual(sorted(arrangement.optional))

    for (const op of snap.operations) {
      const input = structFields(op.input_go_struct)
      expect(sorted(op.input_fields), `${op.operation_id} input_fields`).toEqual(sorted([...input.required, ...input.optional]))
      expect(sorted(op.input_required_fields), `${op.operation_id} input_required_fields`).toEqual(sorted(input.required))
      if (op.item_go_struct !== undefined) {
        const item = structFields(op.item_go_struct)
        expect(sorted(op.item_required_fields ?? []), `${op.operation_id} item_required_fields`).toEqual(sorted(item.required))
        expect(sorted(op.item_optional_fields ?? []), `${op.operation_id} item_optional_fields`).toEqual(sorted(item.optional))
      }
    }
  })

  it('T-P1-14: self-heal loop auto-fixes safe manifest issues while refusing to auto-add high-risk scopes', async () => {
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
          js: 'export async function boot(mp){ await mp.storage.get({ keys: ["mode"] }); await mp.data.arrangement.query({ limit: 20 }); await mp.data.arrangement.update({ items: [] }); }',
        })
      },
    })

    expect(result.ok).toBe(true)
    expect(result.attempts).toHaveLength(2)
    expect(result.attempts[0]!.autoFixedCodes).toEqual(
      expect.arrayContaining(['manifest_forbids_self_id', 'manifest_external_urls_forbidden', 'undeclared_permission']),
    )
    expect(result.finalReport.errors).toEqual([])

    // High-risk scopes (`arrangement:delete`, `ai:complete`) MUST NOT be silently auto-added
    const highRiskDir = makeTempDir('miniapp-heal-highrisk-')
    writeBuiltBundle(highRiskDir, {
      name: '高危检测',
      description: '验证高危权限不会静默自动添加',
      manifestOverride: {
        format: 'arkme-miniapp',
        format_version: 1,
        name: '高危检测',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证高危权限不会静默自动添加',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [
          { scope: 'arrangement:read', required: true, default_range: 'created_by_app', reason: '展示安排' },
        ],
        allowed_external_urls: [],
      },
      js: 'export async function boot(mp){ await mp.data.arrangement.query({}); await mp.data.arrangement.delete({ items: [] }); await mp.ai.complete({}); }',
    })
    const highRiskReport = verifyMiniAppDirectory(highRiskDir)
    expect(highRiskReport.ok).toBe(false)
    const actions = diagnoseMiniAppIssues(highRiskReport)
    expect(actions.every((a) => !a.autoFixable)).toBe(true)
    const fixed = applyDeterministicManifestFixes(path.join(highRiskDir, 'manifest.json'), highRiskReport)
    expect(fixed).toEqual([])
  })

  it('T-P1-14: self-heal loop invokes agentRepair for non-manifest code violations (inline script)', async () => {
    const projectDir = makeTempDir('miniapp-heal-code-')
    const distDir = path.join(projectDir, 'dist')
    let htmlContent = '<!DOCTYPE html><html><body><script data-src="./assets/app.js">console.log("inline")</script><script type="module" src="./assets/app.js"></script></body></html>'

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

  it('T-P1-15: packs OpenSpec §4.1 manifest losslessly into deterministic ZIPs and publishes privately', async () => {
    const app1Dir = makeTempDir('miniapp-style1-')
    const app2Dir = makeTempDir('miniapp-style2-')

    writeBuiltBundle(app1Dir, {
      name: '极简今日安排',
      description: '单列聚焦式今日待办与完成流转视图',
      js: 'export async function run(mp){ mp.events.on("data.changed", ()=>{}); await mp.ui.toast({ message: "ok" }); await mp.ui.shareMiniApp(); await mp.storage.get({ keys: ["filter"] }); await mp.data.arrangement.query({ limit: 20 }); await mp.data.arrangement.transition({ items: [] }); await mp.data.arrangement.delete({ items: [] }); }',
    })
    writeBuiltBundle(app2Dir, {
      name: '本周日程看板',
      description: '三栏状态看板支持分页与快速创建安排',
      js: 'export async function run(mp){ mp.events.on("data.changed", ()=>{}); await mp.storage.set({ items: { col: "following" } }); await mp.data.arrangement.query({ limit: 50 }); await mp.data.arrangement.create({ items: [{ item_id: "1", idempotency_key: "k1", title: "测试" }] }); await mp.data.arrangement.delete({ items: [] }); }',
    })

    for (const dir of [app1Dir, app2Dir]) {
      const report = verifyMiniAppDirectory(dir)
      expect(report.ok).toBe(true)

      const packed = packMiniAppDirectoryToZip(dir)
      expect(packed.zipBytes[0]).toBe(0x50) // 'P'
      expect(packed.zipBytes[1]).toBe(0x4b) // 'K'
      // Verify valid DOS date 0x0021 (1980-01-01) at local header offset 12
      expect(packed.zipBytes[12]).toBe(0x21)
      expect(packed.zipBytes[13]).toBe(0x00)
      expect(packed.artifactSize).toBeLessThan(2 * 1024 * 1024)
      expect(packed.artifactSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(packed.manifestSha256).toMatch(/^[a-f0-9]{64}$/)

      // Zero lossy translation: server manifest preserves OpenSpec §4.1 colon scopes, per-permission default_range, reason, and independent arrangement:delete!
      const serverManifest = buildServerContractManifest(packed.sourceManifest)
      expect(serverManifest.format).toBe('arkme-miniapp')
      expect(serverManifest.format_version).toBe(1)
      expect((serverManifest.storage as { schema_version: number }).schema_version).toBe(1)
      expect(serverManifest.allowed_external_urls).toEqual([])
      const perms = serverManifest.permissions as Array<{ scope: string; required: boolean; default_range: string; reason: string }>
      expect(perms.map((p) => p.scope)).toEqual(['arrangement:read', 'arrangement:write', 'arrangement:delete', 'storage:private'])
      expect(perms[0]?.default_range).toBe('all')
      expect(perms[1]?.default_range).toBe('created_by_app')
      expect(perms[2]?.scope).toBe('arrangement:delete')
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
              upload_method: 'PUT',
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
      // Deterministic idempotency key derived from content hash
      expect(String(calls[0]!.body.idempotency_key)).toMatch(/^miniapp-[a-f0-9]{32}$/)
      expect(calls[1]!.path).toBe('/api/v1/extensions/publish-session/complete')
    }

    // Reject invalid non-mp-<32hex> server ID or insecure http:// upload URL
    const badClient = new MiniAppPublishClient(async <T>(): Promise<T> => ({
      publish_session_id: 'pub_bad',
      extension_id: 'ext_not_miniapp',
      version: '1.0.0',
      upload_url: 'http://evil.example/upload.zip',
    } as T))
    await expect(badClient.publishDirectory({ distDir: app1Dir })).rejects.toThrow(/mp-<32hex>/)

    // Ensure scaffolded template still stays cleanly compatible
    const tplDir = makeTempDir('miniapp-tpl-check-')
    writeMiniAppTemplateProject(tplDir, { name: '模板验证', description: '验证 P0 模板兼容 P1 工具链' })
    expect(readFileSync(path.join(tplDir, 'public', 'manifest.json'), 'utf8')).not.toContain('"id"')
  })
})
