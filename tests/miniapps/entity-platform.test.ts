import { cpSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { auditMiniAppDirectory } from '../../src/miniapps/audit.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { extractMiniAppScopesFromCode, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeEntityMiniApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 2,
    name: '实体',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '百分百复刻探索实体目录、详情、治理与历史实体自助整理',
    entry: 'index.html',
    icon: 'icon.png',
    display: { layout: 'responsive', theme: 'auto', navigation_title: '实体' },
    permissions: [
      { scope: 'entity:read', required: true, default_range: 'all', reason: '读取实体列表、详情与关联快记' },
      { scope: 'entity:write', required: true, default_range: 'all', reason: '编辑实体属性热词及删除拉黑实体' },
      { scope: 'entity:manage', required: true, default_range: 'all', reason: '历史实体体检、整理、归并与撤销' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Entity</title></head><body><script type="module" src="./app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'app.js'), [
    'async function boot() {',
    '  await window.mp.data.entity.home.page({ limit: 30 });',
    '  await window.mp.data.entity.detail.get({ entity_id: "e1" });',
    '  await window.mp.data.entity.records.list({ entity_id: "e1", limit: 20, offset: 0 });',
    '  await window.mp.data.entity.update({ entity_id: "e1", speech_boost_pinned: true });',
    '  await window.mp.data.entity.delete({ entity_id: "e1", block_future: true });',
    '  await window.mp.data.entity.cleanup.overview();',
    '  await window.mp.data.entity.cleanup.scanStart({ force: false });',
    '  await window.mp.data.entity.cleanup.scanStatus({});',
    '  await window.mp.data.entity.cleanup.items({ bucket: "deterministic_noise", offset: 0, limit: 50 });',
    '  await window.mp.data.entity.cleanup.applyReversible({ buckets: [{ bucket: "deterministic_noise", selection_mode: "all_except" }] });',
    '  await window.mp.data.entity.cleanup.mergeDuplicates({ merge_groups: [{ target_entity_id: "t1", source_entity_ids: ["s1"] }] });',
    '  await window.mp.data.entity.cleanup.rollback({ batch_id: "b1" });',
    '  await window.mp.ui.openEvidence({ kind: "record", uid: "rec-1" });',
    '  await window.mp.ui.openRelationshipDossier({ entity_id: "e1" });',
    '}',
    'void boot();',
  ].join('\n'))
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('MiniApp Entity Platform (12 primitives, Desktop openEvidence & avatar proxy)', () => {
  it('validates entity:* scopes and extracts all entity calls statically', () => {
    const dir = makeTempDir('arkme-mp-entity-valid-')
    writeEntityMiniApp(dir)
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['entity:manage', 'entity:read', 'entity:write'])

    expect(extractMiniAppScopesFromCode('mp.call("mp.data.entity.home.page", {})')).toEqual(['entity:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.ui.openRelationshipDossier", {})')).toEqual(['entity:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.entity.delete", {})')).toEqual(['entity:write'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.entity.cleanup.mergeDuplicates", {})')).toEqual(['entity:manage'])

    // Validate the real sibling official entity-hub example bundle (excluding host build script)
    const siblingEntityHub = path.resolve(process.cwd(), '../jotmo-extension-publish/examples/entity-hub')
    if (existsSync(path.join(siblingEntityHub, 'manifest.json'))) {
      const stagedDir = makeTempDir('arkme-mp-entity-official-')
      cpSync(siblingEntityHub, stagedDir, {
        recursive: true,
        filter: (src) => !src.endsWith('build_and_publish.py') && !src.endsWith('.zip'),
      })
      const siblingReport = verifyMiniAppDirectory(stagedDir)
      expect(siblingReport.errors).toEqual([])
      expect(siblingReport.ok).toBe(true)
      expect(siblingReport.stats.detectedScopes).toContain('entity:read')
      expect(siblingReport.stats.detectedScopes).toContain('entity:write')
      expect(siblingReport.stats.detectedScopes).toContain('entity:manage')
    }
  })

  it('routes entity primitives, enforces confirmations, opens record evidence, and proxies entity avatars', async () => {
    const dir = makeTempDir('arkme-mp-entity-rt-')
    writeEntityMiniApp(dir)

    const runtimeInvoke = vi.fn(async (req: { operation_id: string; input: Record<string, unknown> }) => {
      if (req.operation_id === 'queryEntityHomePage') {
        return {
          ok: true as const,
          result: {
            total: 1,
            all_total: 1,
            type_counts: { '1': 1 },
            items: [{ entity_id: 'e1', display_name: '张三', linked_avatar: 'https://cdn.example.com/u1.png' }],
            has_more: false,
            next_cursor: '',
          },
        }
      }
      return { ok: true as const, result: { ok: true, op: req.operation_id, input: req.input } }
    })

    const pngBytes = Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64')
    const runtime = new ArkmeDesktopMiniAppRuntime({
      runtimeInvoke,
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      fetchAvatar: vi.fn(async () => ({ data: pngBytes, mimeType: 'image/png' })),
      currentUserId: async () => 11,
      environment: 'test',
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
    })

    // Before grant confirmation: openEvidence must fail closed with permission_denied
    const evBeforeGrant = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '0', method: 'mp.ui.openEvidence', params: { kind: 'record', uid: 'rec-xyz' } },
    })
    expect(evBeforeGrant.reply?.result?.ok).toBe(false)
    expect(evBeforeGrant.reply?.result?.error?.code).toBe('permission_denied')

    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'entity:read', range: 'all' },
        { scope: 'entity:write', range: 'all' },
        { scope: 'entity:manage', range: 'all' },
      ],
    })

    // 1. home.page rejects section=private_chats, forces section=entities, and proxies linked_avatar
    const badSection = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '1a', method: 'mp.data.entity.home.page', params: { section: 'private_chats' } },
    })
    expect(badSection.reply?.result?.ok).toBe(false)
    expect(badSection.reply?.result?.error?.code).toBe('invalid_request')

    const pageRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '1', method: 'mp.data.entity.home.page', params: { limit: 30 } },
    })
    expect(pageRes.reply?.result?.ok).toBe(true)
    const data = pageRes.reply?.result?.data as { items: Array<{ linked_avatar: string }> }
    expect(data.items[0]?.linked_avatar).toMatch(/\/_media\/avatar_/)
    expect(runtimeInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        operation_id: 'queryEntityHomePage',
        input: expect.objectContaining({ section: 'entities', limit: 30 }),
      }),
      expect.any(AbortSignal),
    )

    // 2. openEvidence record returns openEvidenceRecordUid; non-record kind returns bridge_unsupported
    const evBadKind = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '2a', method: 'mp.ui.openEvidence', params: { kind: 'chat_message', uid: 'm1' } },
    })
    expect(evBadKind.reply?.result?.ok).toBe(false)
    expect(evBadKind.reply?.result?.error?.code).toBe('bridge_unsupported')

    const evRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '2', method: 'mp.ui.openEvidence', params: { kind: 'record', uid: 'rec-xyz' } },
    })
    expect(evRes.reply?.result?.ok).toBe(true)
    expect(evRes.openEvidenceRecordUid).toBe('rec-xyz')

    // 3. openRelationshipDossier gracefully reports desktop_use_my_memory
    const dosRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '3', method: 'mp.ui.openRelationshipDossier', params: { entity_id: 'e1' } },
    })
    expect(dosRes.reply?.result?.ok).toBe(true)
    expect((dosRes.reply?.result?.data as { reason?: string })?.reason).toBe('desktop_use_my_memory')

    // 4. entity.delete requires confirmation, displays display_name, strips display_name on backend invoke, and enforces single-use token
    const delGate = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '4a', method: 'mp.data.entity.delete', params: { entity_id: 'e1', display_name: '张三', block_future: true } },
    })
    expect(delGate.requiresConfirmation).toBe(true)
    expect(delGate.confirmation?.summary).toContain('张三')

    const delOk = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '4a', method: 'mp.data.entity.delete', params: { entity_id: 'e1', display_name: '张三', block_future: true } },
      confirmationToken: delGate.confirmation!.token,
    })
    expect(delOk.reply?.result?.ok).toBe(true)
    expect(runtimeInvoke).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation_id: 'deleteEntity',
        input: { entity_id: 'e1', block_future: true },
      }),
      expect.any(AbortSignal),
    )

    // Reusing consumed token must re-trigger requiresConfirmation
    const delReplay = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '4b', method: 'mp.data.entity.delete', params: { entity_id: 'e1', display_name: '张三', block_future: true } },
      confirmationToken: delGate.confirmation!.token,
    })
    expect(delReplay.requiresConfirmation).toBe(true)

    // 5. applyReversible & rollback confirmation gates
    const applyGate = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: '5a',
        method: 'mp.data.entity.cleanup.applyReversible',
        params: { buckets: [{ bucket: 'deterministic_noise', selection_mode: 'all_except' }] },
      },
    })
    expect(applyGate.requiresConfirmation).toBe(true)

    const rbGate = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: '5b', method: 'mp.data.entity.cleanup.rollback', params: { batch_id: 'b1' } },
    })
    expect(rbGate.requiresConfirmation).toBe(true)

    // 6. mergeDuplicates: forged token or mutated params after confirmation MUST re-trigger requiresConfirmation
    const mergeGate = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: '6',
        method: 'mp.data.entity.cleanup.mergeDuplicates',
        params: { merge_groups: [{ target_entity_id: 't1', source_entity_ids: ['s1'] }] },
      },
    })
    expect(mergeGate.requiresConfirmation).toBe(true)
    expect(mergeGate.confirmation?.isDestructive).toBe(true)

    const mergeForged = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: '6',
        method: 'mp.data.entity.cleanup.mergeDuplicates',
        params: { merge_groups: [{ target_entity_id: 't1', source_entity_ids: ['s1'] }] },
      },
      confirmationToken: 'forged-token-123',
    })
    expect(mergeForged.requiresConfirmation).toBe(true)

    const mergeTampered = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: '6',
        method: 'mp.data.entity.cleanup.mergeDuplicates',
        params: { merge_groups: [{ target_entity_id: 't1', source_entity_ids: ['s1', 's2'] }] },
      },
      confirmationToken: mergeGate.confirmation!.token,
    })
    expect(mergeTampered.requiresConfirmation).toBe(true)

    const mergeConfirmed = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: '6',
        method: 'mp.data.entity.cleanup.mergeDuplicates',
        params: { merge_groups: [{ target_entity_id: 't1', source_entity_ids: ['s1'] }] },
      },
      confirmationToken: mergeGate.confirmation!.token,
    })
    expect(mergeConfirmed.reply?.result?.ok).toBe(true)
    expect(runtimeInvoke).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation_id: 'mergeEntityDuplicates',
        input: {
          merge_groups: [{ target_entity_id: 't1', source_entity_ids: ['s1'] }],
          confirm_irreversible_merge: true,
        },
      }),
      expect.any(AbortSignal),
    )
  })

  it('passes real headless Chrome 6-pass responsive & resize audit on the official entity-hub bundle', async () => {
    const siblingEntityHub = path.resolve(process.cwd(), '../jotmo-extension-publish/examples/entity-hub')
    if (!existsSync(path.join(siblingEntityHub, 'manifest.json'))) return
    const stagedDir = makeTempDir('arkme-mp-entity-audit-')
    cpSync(siblingEntityHub, stagedDir, {
      recursive: true,
      filter: (src) => !src.endsWith('build_and_publish.py') && !src.endsWith('.zip'),
    })
    const report = await auditMiniAppDirectory(stagedDir, { settleMs: 250 })
    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    if (report.runtime.status !== 'skipped') {
      expect(report.runtime.passes.length).toBe(6)
      expect(report.warnings.some((w) => w.code === 'runtime_horizontal_overflow')).toBe(false)
      expect(report.warnings.some((w) => w.code === 'runtime_responsive_resize_reloaded')).toBe(false)
    }
  }, 30_000)
})
