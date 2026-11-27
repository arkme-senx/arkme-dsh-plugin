import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ARKME_MINIAPP_ARKO_SKILL_MD,
  ArkmeDesktopMiniAppRuntime,
  MINIAPP_PLACEHOLDER_ICON_PNG_BASE64,
  MiniAppSDKError,
  MockMiniAppBridge,
  applyDeterministicManifestFixes,
  buildServerContractManifest,
  createMiniAppSDK,
  createNodeMockTransport,
  extractMiniAppScopesFromCode,
  generateMiniAppTemplateFiles,
  isValidDailyOrWeeklyCron,
  packMiniAppDirectoryToZip,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
  verifyMiniAppSDKTypesUpToDate,
} from '../../src/miniapps/index.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeValidV2Manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'arkme-miniapp',
    format_version: 2,
    name: '纪念日雷达',
    version: '2.0.0',
    min_bridge_version: '2.0.0',
    description: '基于 AI 管线与双轨向量的纪念日及个人维度档案',
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: 2 },
    ai: {
      required_slots: ['text.fast', 'text.reasoning', 'embedding'],
      optional_slots: ['multimodal.understand'],
    },
    permissions: [
      { scope: 'storage:private', required: true, reason: '保存沉淀的纪念日与维度档案并建向量索引' },
      { scope: 'pipeline:run', required: true, default_range: 'all', reason: '运行声明式后台增量管线' },
      { scope: 'ai:complete', required: true, default_range: 'all', reason: '前端补全与结构化提取' },
      { scope: 'ai:embed', required: false, default_range: 'all', reason: '计算语义查询向量' },
      { scope: 'ai:multimodal', required: false, default_range: 'all', reason: '理解上传图片中的纪念日票据' },
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记线索' },
      { scope: 'recording:read', required: false, default_range: 'all', reason: '读取录音转写线索' },
      { scope: 'call:read', required: false, default_range: 'all', reason: '读取通话转写线索' },
      { scope: 'chat:read', required: false, default_range: 'selected_chats', reason: '读取选定会话中的纪念日线索' },
    ],
    pipelines: [
      {
        id: 'anniversary_radar',
        name: '纪念日与维度雷达',
        description: '每日与增量提取纪念日并执行向量去重合并',
        triggers: [
          { type: 'manual_backfill', default_lookback_days: 180, max_lookback_days: 365 },
          { type: 'on_data_change', sources: ['record', 'recording', 'chat'], debounce_minutes: 15 },
          { type: 'schedule', cron: '0 9 * * *', timezone: 'Asia/Shanghai' },
        ],
        steps: [
          { id: 'fetch', kind: 'fetch_source', sources: ['record', 'recording', 'chat'], limit: 50 },
          { id: 'extract', kind: 'llm_extract', depends_on: ['fetch'], slot: 'text.fast', system_prompt: '提取纪念日与证据 UID' },
          { id: 'recall', kind: 'semantic_recall', depends_on: ['extract'], sources: ['record', 'chat'], top_k: 5 },
          { id: 'reduce', kind: 'llm_reduce', depends_on: ['extract', 'recall'], slot: 'text.reasoning', user_prompt_template: '{{steps.extract.output}}' },
          { id: 'save', kind: 'collection_write', depends_on: ['reduce'], collection: 'anniversaries' },
          { id: 'alert', kind: 'notify', depends_on: ['save'], title_template: '发现新纪念日' },
        ],
      },
    ],
    allowed_external_urls: [],
    ...overrides,
  }
}

function writeV2Bundle(dir: string, manifest: Record<string, unknown>, jsCode: string): string {
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="./assets/index.js"></script></body></html>',
  )
  writeFileSync(path.join(dir, 'assets', 'index.js'), jsCode)
  const scriptPath = path.join(dir, '..', 'verify-bundle.mjs')
  const tplFiles = generateMiniAppTemplateFiles({ name: 'Test', description: 'Verify script parity' })
  writeFileSync(scriptPath, tplFiles['scripts/verify-bundle.mjs']!, 'utf8')
  return scriptPath
}

function runVerifyBundleCLI(scriptPath: string, distDir: string): { ok: boolean; output: string } {
  try {
    const out = execFileSync(process.execPath, [scriptPath, distDir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { ok: true, output: out }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string }
    return { ok: false, output: `${e.stdout ?? ''}\n${e.stderr ?? ''}` }
  }
}

describe('MiniApp Stage 4 — Manifest v2 Validator & verify-bundle.mjs Parity', () => {
  it('accepts valid format_version 2 manifest with ai + pipelines[] across both validator.ts and scripts/verify-bundle.mjs', () => {
    const manifest = makeValidV2Manifest()
    expect(validateMiniAppManifest(manifest).errors).toEqual([])

    const parent = makeTempDir('miniapp-s4-valid-')
    const distDir = path.join(parent, 'dist')
    const js = `
      export async function run(mp) {
        await mp.collection.vectorSearch({ collection: 'anniversaries', query_text: '妈妈生日' });
        await mp.ai.complete({ slot: 'text.fast', prompt: 'hello' });
        await mp.ai.complete({ slot: 'multimodal.understand', attachments: [{ type: 'image', data_url: 'data:image/png;base64,AA==' }] });
        await mp.ai.embed({ texts: ['妈妈生日'] });
        await mp.data.semantic.search({ query: '生日', sources: ['record', 'recording', 'chat'] });
        await mp.data.recording.query({ limit: 10 });
        await mp.data.call.query({ limit: 10 });
        await mp.data.chat.listConversations({ limit: 10 });
        await mp.pipeline.list();
        await mp.ui.openEvidence({ kind: 'recording', uid: 'recording_001', sub_anchor: 't=12000' });
      }
    `
    const scriptPath = writeV2Bundle(distDir, manifest, js)

    const report = verifyMiniAppDirectory(distDir)
    expect(report.ok).toBe(true)
    expect(report.errors).toEqual([])
    expect(report.warnings).toEqual([])

    const cli = runVerifyBundleCLI(scriptPath, distDir)
    expect(cli.ok).toBe(true)
    expect(cli.output).toContain('[verify-bundle] OK:')

    // Publisher preserves format_version=2, ai, pipelines, and chat:read default_range losslessly
    const packed = packMiniAppDirectoryToZip(distDir)
    const serverManifest = buildServerContractManifest(packed.sourceManifest)
    expect(serverManifest.format_version).toBe(2)
    expect(serverManifest.ai).toEqual(manifest.ai)
    expect(serverManifest.pipelines).toEqual(manifest.pipelines)
    const perms = serverManifest.permissions as Array<{ scope: string; default_range: string }>
    expect(perms.find((p) => p.scope === 'chat:read')?.default_range).toBe('selected_chats')
    expect(perms.find((p) => p.scope === 'recording:read')?.default_range).toBe('all')
  })

  it('validates daily/weekly cron guard strictly and rejects sub-daily/high-frequency crons', () => {
    expect(isValidDailyOrWeeklyCron('0 9 * * *')).toBe(true)
    expect(isValidDailyOrWeeklyCron('30 8 * * 1')).toBe(true)
    expect(isValidDailyOrWeeklyCron('0 21 * * 1,3,5')).toBe(true)
    expect(isValidDailyOrWeeklyCron('15 7 * * 1-5')).toBe(true)
    expect(isValidDailyOrWeeklyCron('0 9 * * MON')).toBe(true)
    expect(isValidDailyOrWeeklyCron('@daily')).toBe(true)
    expect(isValidDailyOrWeeklyCron('@weekly')).toBe(true)

    for (const bad of ['* * * * *', '*/5 * * * *', '0 * * * *', '0 */2 * * *', '0 8,20 * * *', '0,30 9 * * *', '@hourly', '0 0 9 * * *', 'bad cron']) {
      expect(isValidDailyOrWeeklyCron(bad), `cron should be rejected: ${bad}`).toBe(false)
    }
  })

  it('rejects DAG cycles, >4 pipelines, >8 steps, >8000-char prompts, high-frequency crons, undeclared fetch_source, and missing pipeline:run/storage:private in BOTH validator.ts and verify-bundle.mjs', () => {
    const checkBothReject = (manifest: Record<string, unknown>, expectedCode: string) => {
      const vRes = validateMiniAppManifest(manifest)
      expect(vRes.errors.some((e) => e.code === expectedCode), `validator should report ${expectedCode}, got ${JSON.stringify(vRes.errors)}`).toBe(true)

      const parent = makeTempDir('miniapp-s4-bad-')
      const distDir = path.join(parent, 'dist')
      const scriptPath = writeV2Bundle(distDir, manifest, 'export function boot() {}')
      const cli = runVerifyBundleCLI(scriptPath, distDir)
      expect(cli.ok, `verify-bundle.mjs should reject ${expectedCode}`).toBe(false)
    }

    // 1. Cycle (A -> B -> A)
    checkBothReject(
      makeValidV2Manifest({
        pipelines: [
          {
            id: 'cyclic_pipe',
            name: '循环管线',
            triggers: [{ type: 'manual_backfill' }],
            steps: [
              { id: 'a', kind: 'fetch_source', sources: ['record'], depends_on: ['b'] },
              { id: 'b', kind: 'llm_extract', depends_on: ['a'], slot: 'text.fast' },
            ],
          },
        ],
      }),
      'manifest_pipeline_cycle',
    )

    // 2. Self-loop (A -> A)
    checkBothReject(
      makeValidV2Manifest({
        pipelines: [
          {
            id: 'self_loop',
            name: '自环管线',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 'a', kind: 'fetch_source', sources: ['record'], depends_on: ['a'] }],
          },
        ],
      }),
      'manifest_pipeline_cycle',
    )

    // 3. > 4 pipelines
    const fivePipelines = Array.from({ length: 5 }, (_, i) => ({
      id: `pipe_${i + 1}`,
      name: `管线 ${i + 1}`,
      triggers: [{ type: 'manual_backfill' }],
      steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
    }))
    checkBothReject(makeValidV2Manifest({ pipelines: fivePipelines }), 'manifest_pipelines_limit')

    // 4. > 8 steps
    const nineSteps = Array.from({ length: 9 }, (_, i) => ({
      id: `s${i + 1}`,
      kind: 'llm_extract',
      slot: 'text.fast',
    }))
    checkBothReject(
      makeValidV2Manifest({
        pipelines: [{ id: 'too_many_steps', name: '超长管线', triggers: [{ type: 'manual_backfill' }], steps: nineSteps }],
      }),
      'manifest_pipeline_steps',
    )

    // 5. Prompt > 8000 chars
    checkBothReject(
      makeValidV2Manifest({
        pipelines: [
          {
            id: 'long_prompt',
            name: '超长提示词管线',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 's1', kind: 'llm_extract', slot: 'text.fast', system_prompt: 'a'.repeat(8001) }],
          },
        ],
      }),
      'manifest_pipeline_prompt_too_long',
    )

    // 6. Hourly cron rejected
    checkBothReject(
      makeValidV2Manifest({
        pipelines: [
          {
            id: 'hourly_pipe',
            name: '高频调度管线',
            triggers: [{ type: 'schedule', cron: '0 * * * *' }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
          },
        ],
      }),
      'manifest_pipeline_schedule_cron',
    )

    // 7. fetch_source.sources references undeclared scope (call:read removed)
    const permsWithoutCall = (makeValidV2Manifest().permissions as Array<{ scope: string }>).filter((p) => p.scope !== 'call:read')
    checkBothReject(
      makeValidV2Manifest({
        permissions: permsWithoutCall,
        pipelines: [
          {
            id: 'undeclared_src',
            name: '未声明源管线',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['call'] }],
          },
        ],
      }),
      'manifest_pipeline_source_undeclared',
    )

    // 8. Missing pipeline:run / storage:private when pipelines[] is present
    const permsWithoutPipeline = (makeValidV2Manifest().permissions as Array<{ scope: string }>).filter((p) => p.scope !== 'pipeline:run')
    checkBothReject(makeValidV2Manifest({ permissions: permsWithoutPipeline }), 'manifest_pipeline_missing_permission')

    // 9. Chat range validation (reject created_by_app on chat:read; reject selected_chats on record:read)
    checkBothReject(
      makeValidV2Manifest({
        permissions: [
          { scope: 'chat:read', required: true, default_range: 'created_by_app', reason: '读取聊天消息' },
        ],
        pipelines: undefined,
      }),
      'manifest_permission_range',
    )
    checkBothReject(
      makeValidV2Manifest({
        permissions: [
          { scope: 'record:read', required: true, default_range: 'selected_chats', reason: '读取快记消息' },
        ],
        pipelines: undefined,
      }),
      'manifest_permission_range',
    )

    // 10. AI slot overlap / unknown slot
    checkBothReject(
      makeValidV2Manifest({
        ai: { required_slots: ['text.fast'], optional_slots: ['text.fast'] },
      }),
      'manifest_ai_slot_overlap',
    )
    checkBothReject(
      makeValidV2Manifest({
        ai: { required_slots: ['unknown.slot'] },
      }),
      'manifest_ai_slot_invalid',
    )
  })

  it('detects all Stage 4 mp.* scopes statically and keeps high-risk Stage 4 scopes out of self-heal auto-fix', () => {
    const code = `
      mp.collection.vectorSearch({ collection: 'c', query_text: 'x' });
      mp.ai.embed({ texts: ['hi'] });
      mp.data.recording.transcript({ recording_uid: 'r1' });
      mp.data.call.batchGet({ call_uids: ['c1'] });
      mp.data.chat.readMessageChanges({ chat_session_uid: 's1' });
      mp.pipeline.trigger({ pipeline_id: 'p1', mode: 'backfill' });
      mp.data.semantic.search({ query: '生日', sources: ['record'] });
      mp.ui.openEvidence({ kind: 'record', uid: 'rec_1' });
    `
    expect(extractMiniAppScopesFromCode(code)).toEqual([
      'ai:embed',
      'call:read',
      'chat:read',
      'pipeline:run',
      'record:read',
      'recording:read',
      'storage:private',
    ])

    // Dynamic semantic search without any record/recording/chat permission MUST fail verification
    const parent = makeTempDir('miniapp-s4-sem-')
    const distDir = path.join(parent, 'dist')
    const noReadManifest = makeValidV2Manifest({
      permissions: [{ scope: 'storage:private', required: true, reason: '本地私有存储' }],
      pipelines: undefined,
    })
    const scriptPath = writeV2Bundle(distDir, noReadManifest, 'export function f(mp, s) { return mp.data.semantic.search({ query: "x", sources: s }); }')
    const report = verifyMiniAppDirectory(distDir)
    expect(report.ok).toBe(false)
    expect(report.errors.some((e) => e.code === 'undeclared_permission')).toBe(true)
    expect(runVerifyBundleCLI(scriptPath, distDir).ok).toBe(false)

    // Self-heal MUST NOT silently auto-add chat:read / recording:read / pipeline:run
    const hrDir = makeTempDir('miniapp-s4-hr-')
    const hrDist = path.join(hrDir, 'dist')
    writeV2Bundle(
      hrDist,
      makeValidV2Manifest({ permissions: [], pipelines: undefined }),
      'export function g(mp) { mp.data.chat.listConversations(); mp.data.recording.query(); mp.pipeline.list(); }',
    )
    const hrReport = verifyMiniAppDirectory(hrDist)
    expect(hrReport.ok).toBe(false)
    expect(applyDeterministicManifestFixes(path.join(hrDist, 'manifest.json'), hrReport)).toEqual([])
  })
})

describe('MiniApp Stage 4 — SDK Runtime v2 & MockMiniAppBridge', () => {
  it('supports Track B cosine vectorSearch (query_text & query_vector_b64 from ai.embed), ai.complete slots/multimodal/unconfigured, and openEvidence', async () => {
    const bridge = new MockMiniAppBridge({
      grantedPermissions: [
        { scope: 'storage:private' },
        { scope: 'ai:complete', range: 'all' },
        { scope: 'ai:embed', range: 'all' },
        { scope: 'ai:multimodal', range: 'all' },
      ],
      modelOverrides: { 'text.reasoning': 'platform-key/custom/reasoning-pro' },
      unconfiguredSlots: ['text.balanced'],
    })
    const sdk = createMiniAppSDK(createNodeMockTransport(bridge))

    // 1. Upsert docs with vector_text
    const up = await sdk.collection.upsert({
      items: [
        {
          collection: 'dimensions',
          doc_id: 'doc_mom_bday',
          tags: ['family', 'birthday'],
          summary: '妈妈生日 10月15日',
          payload: { date: '10-15', person: '妈妈', gift: '真丝围巾' },
          vector_text: '妈妈生日 10月15日 真丝围巾 西湖庆生聚餐',
        },
        {
          collection: 'dimensions',
          doc_id: 'doc_k8s_ops',
          tags: ['work'],
          summary: 'Kubernetes 集群扩容',
          payload: { topic: 'infra' },
          vector_text: 'Kubernetes cluster deployment helm chart ingress tls',
        },
      ],
    })
    expect(up.results.every((r) => r.status === 'applied')).toBe(true)

    // 2. vectorSearch via query_text ranks mom's birthday #1
    const byText = await sdk.collection.vectorSearch({
      collection: 'dimensions',
      query_text: '妈妈的生日和真丝围巾礼物',
      limit: 5,
    })
    expect(byText.items).toHaveLength(2)
    expect(byText.items[0]?.doc.doc_id).toBe('doc_mom_bday')
    expect(byText.items[0]!.score).toBeGreaterThan(byText.items[1]!.score)

    // 3. ai.embed (base64_f32, 1024 dims) feeds directly into vectorSearch query_vector_b64 + tags filter
    const emb = await sdk.ai.embed({ texts: ['Kubernetes deployment helm'], encoding: 'base64_f32' })
    expect(emb.dimensions).toBe(1024)
    expect(emb.encoding).toBe('base64_f32')
    expect(emb.vectors_b64).toHaveLength(1)

    const byVec = await sdk.collection.vectorSearch({
      collection: 'dimensions',
      query_vector_b64: emb.vectors_b64![0]!,
      tags: ['work'],
      min_score: 0.2,
    })
    expect(byVec.items).toHaveLength(1)
    expect(byVec.items[0]?.doc.doc_id).toBe('doc_k8s_ops')

    // 4. ai.complete supports slot override, json_schema, multimodal attachments, and ai_slot_unconfigured
    const reasoning = await sdk.ai.complete({
      slot: 'text.reasoning',
      prompt: '合并纪念日档案',
      response_format: 'json_schema',
      response_schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    })
    expect(reasoning.route).toBe('platform-key/custom/reasoning-pro')
    expect(reasoning.route_source).toBe('route_override')
    expect(reasoning.parsed_json).toBeTruthy()

    const multimodal = await sdk.ai.complete({
      slot: 'multimodal.understand',
      prompt: '识别这张蛋糕收据上的日期',
      attachments: [{ type: 'image', data_url: 'data:image/png;base64,iVBORw0KGgo=' }],
    })
    expect(multimodal.slot).toBe('multimodal.understand')

    await expect(sdk.ai.complete({ slot: 'text.balanced', prompt: 'hi' })).rejects.toMatchObject({
      code: 'ai_slot_unconfigured',
    } satisfies Partial<MiniAppSDKError>)

    // 5. mp.ui.openEvidence works cleanly without extra scopes
    const ev = await sdk.ui.openEvidence({ kind: 'recording', uid: 'recording_001', sub_anchor: 't=12000' })
    expect(ev).toEqual({ opened: true, kind: 'recording', uid: 'recording_001', sub_anchor: 't=12000' })
    expect(bridge.getOpenedEvidence()).toHaveLength(1)

    sdk.client.dispose()
  })

  it('supports recording, call, chat (with selected_chats/direct_only/group_only isolation), semantic.search, and pipeline lifecycle/errors', async () => {
    let allowBackfill = false
    const bridge = new MockMiniAppBridge({
      grantedPermissions: [
        { scope: 'record:read', range: 'all' },
        { scope: 'recording:read', range: 'all' },
        { scope: 'call:read', range: 'all' },
        { scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['chat_direct_partner'] },
        { scope: 'pipeline:run', range: 'all' },
      ],
      pipelines: [
        {
          id: 'anniversary_radar',
          name: '纪念日雷达',
          triggers: [{ type: 'manual_backfill' }],
          steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
        },
        {
          id: 'paused_pipe',
          name: '已暂停管线',
          triggers: [{ type: 'manual_backfill' }],
          steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
        },
        {
          id: 'busy_pipe',
          name: '忙碌管线',
          triggers: [{ type: 'manual_backfill' }],
          steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
        },
      ],
      pausedPipelines: ['paused_pipe'],
      busyPipelines: ['busy_pipe'],
      confirmAction: (action) => (action === 'pipeline_backfill' ? allowBackfill : true),
    })
    const transport = createNodeMockTransport(bridge)
    const sdk = createMiniAppSDK(transport)

    // Recording (6 methods — strongly typed, zero casts)
    const recs = await sdk.data.recording.query({ limit: 10 })
    expect(recs.items.length).toBeGreaterThanOrEqual(2)
    const recBatch = await sdk.data.recording.batchGet({ recording_uids: ['recording_001'] })
    expect(recBatch.items[0]?.found).toBe(true)
    const tr = await sdk.data.recording.transcript({ recording_uid: 'recording_001' })
    expect(tr.utterances.length).toBeGreaterThan(0)
    const sums = await sdk.data.recording.summaries()
    expect(sums.items[0]?.summary_uid).toBe('rsum_001')
    const sumText = await sdk.data.recording.summaryRead({ summary_uid: 'rsum_001' })
    expect(sumText.text).toContain('林女士')
    const spks = await sdk.data.recording.resolveSpeakers({ items: [{ item_id: '1', query: '林' }] })
    expect(spks.items[0]?.candidates.length).toBe(1)

    // Call (3 methods — strongly typed, zero casts)
    const calls = await sdk.data.call.query()
    expect(calls.items[0]?.call_uid).toBe('call_001')
    const callBatch = await sdk.data.call.batchGet({ call_uids: ['call_001'] })
    expect(callBatch.items[0]?.found).toBe(true)
    const callTr = await sdk.data.call.transcript({ call_uid: 'call_001' })
    expect(callTr.utterances.length).toBeGreaterThan(0)

    // Chat (strictly filtered to selected_chats = ['chat_direct_partner'], hiding 'chat_group_family')
    const convs = await sdk.data.chat.listConversations()
    expect(convs.items.map((c) => c.chat_session_uid)).toEqual(['chat_direct_partner'])
    const qConvs = await sdk.data.chat.queryConversations({ last_message_from: 0 })
    expect(qConvs.items).toHaveLength(1)
    const resConvs = await sdk.data.chat.resolveConversations({ items: [{ item_id: 'c1', query: '小周' }] })
    expect(resConvs.items[0]?.candidates).toHaveLength(1)
    const msgs = await sdk.data.chat.queryMessages({ chat_session_uids: ['chat_direct_partner', 'chat_group_family'], start_at: 0, end_at: Date.now(), order: 'asc' })
    expect(msgs.items.map((g) => g.chat_session_uid)).toEqual(['chat_direct_partner'])
    const searched = await sdk.data.chat.searchMessages({ keyword: '纪念日', chat_session_uids: ['chat_direct_partner'] })
    expect(searched.items.length).toBeGreaterThan(0)
    const bMsgs = await sdk.data.chat.batchGetMessages({ items: [{ item_id: 'm1', chat_session_uid: 'chat_direct_partner', sequence: 101 }] })
    expect(bMsgs.items[0]?.lookup_status).toBe('found')
    const ctxMsgs = await sdk.data.chat.readContext({ chat_session_uid: 'chat_direct_partner', sequences: [101] })
    expect(ctxMsgs.anchor_sequences).toEqual([101])
    const members = await sdk.data.chat.listMembers({ chat_session_uid: 'chat_direct_partner' })
    expect(members.items.length).toBe(2)
    const sources = await sdk.data.chat.listMessageSources()
    expect(sources.items.map((s) => s.chat_session_uid)).toEqual(['chat_direct_partner'])
    const changes = await sdk.data.chat.readMessageChanges({ chat_session_uid: 'chat_direct_partner' })
    expect(changes.items.length).toBe(2)
    const content = await sdk.data.chat.readMessageContent({ chat_session_uid: 'chat_direct_partner', sequence: 101 })
    expect(content.text).toContain('结婚纪念日')

    // Track A semantic.search across record + recording + chat respects selected_chats isolation
    const sem = await sdk.data.semantic.search({ query: '结婚纪念日 11月28日', sources: ['record', 'recording', 'chat'], limit: 10 })
    expect(sem.backend).toBe('milvus_verified')
    expect(sem.items.some((it) => it.source_type === 'chat' && it.uid.startsWith('chat_direct_partner:'))).toBe(true)
    expect(sem.items.some((it) => it.uid.startsWith('chat_group_family:'))).toBe(false)

    // Pipelines: list, paused error, busy error, backfill confirmation reject -> approve -> status -> cancel
    const listed = await sdk.pipeline.list()
    expect(listed.pipelines).toHaveLength(3)
    expect(listed.pipelines[0]?.state.enabled).toBe(true)

    await expect(sdk.pipeline.trigger({ pipeline_id: 'paused_pipe', mode: 'incremental' })).rejects.toMatchObject({ code: 'pipeline_paused' })
    await expect(sdk.pipeline.trigger({ pipeline_id: 'busy_pipe', mode: 'incremental' })).rejects.toMatchObject({ code: 'pipeline_busy' })
    await expect(sdk.pipeline.trigger({ pipeline_id: 'anniversary_radar', mode: 'backfill', range_days: 180 })).rejects.toMatchObject({ code: 'confirmation_rejected' })

    allowBackfill = true
    const triggered = await sdk.pipeline.trigger({ pipeline_id: 'anniversary_radar', mode: 'backfill', range_days: 180, async: true })
    expect(triggered.run.status).toBe('succeeded')
    expect(triggered.run.range_days).toBe(180)
    expect(triggered.run.progress_pct).toBe(100)

    const status = await sdk.pipeline.getStatus({ pipeline_id: 'anniversary_radar', run_id: triggered.run.run_id })
    expect(status.run?.run_id).toBe(triggered.run.run_id)
    expect(status.state?.pipeline_id).toBe('anniversary_radar')
    expect(status.runs).toHaveLength(1)

    const canceled = await sdk.pipeline.cancel({ run_id: triggered.run.run_id })
    expect(canceled.run.status).toBe('canceled')
    expect(canceled.run.cancel_requested).toBe(true)

    // Host push events: ai.stream.chunk & pipeline.progress
    const streamChunks: unknown[] = []
    const progressEvents: unknown[] = []
    sdk.onEvent('ai.stream.chunk', (p) => streamChunks.push(p))
    sdk.onEvent('pipeline.progress', (p) => progressEvents.push(p))
    transport.emitHostEvent('ai.stream.chunk', { request_id: 'r1', delta: 'hello' })
    transport.emitHostEvent('pipeline.progress', { pipeline_id: 'anniversary_radar', step: 'extract', percent: 50 })
    expect(streamChunks).toEqual([{ request_id: 'r1', delta: 'hello' }])
    expect(progressEvents).toEqual([{ pipeline_id: 'anniversary_radar', step: 'extract', percent: 50 }])

    sdk.client.dispose()
  })
})

describe('MiniApp Stage 4 — Desktop Preview Runtime Dispatch, Multimodal Routing & Backfill Gate', () => {
  it('enforces chat grant validation, multimodal routing, semantic multi-source checks, vectorSearch local & cloud, openEvidence, and pipeline backfill confirmation', async () => {
    const distDir = makeTempDir('arkme-s4-desktop-')
    const manifest = makeValidV2Manifest()
    mkdirSync(distDir, { recursive: true })
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><head></head><body>Stage 4</body></html>')
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const extensionCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtimeCalls: Array<{ operation_id: string; input: Record<string, unknown> }> = []

    const runtime = new ArkmeDesktopMiniAppRuntime({
      webPort: 34580,
      currentUserId: async () => 2026,
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        extensionCalls.push({ path: endpoint, body })
        if (endpoint === '/api/v1/miniapps/collection/vector-search') {
          return { stored_schema_version: 2, latest_seq: 5, items: [{ doc: { doc_id: 'cloud_1' }, score: 0.91 }] }
        }
        return { ok: true }
      }) as never,
      runtimeInvoke: vi.fn(async (body: Record<string, unknown>) => {
        runtimeCalls.push({
          operation_id: String(body.operation_id ?? ''),
          input: (body.input as Record<string, unknown>) ?? {},
        })
        return { ok: true as const, result: { op: body.operation_id } }
      }),
    })
    activeRuntimes.push(runtime)

    // A. Unpublished local preview supports local in-memory cosine vectorSearch and openEvidence
    const localSession = await runtime.openLocal({ distDir })
    expect(localSession.formatVersion).toBe(2)
    expect(localSession.ai?.required_slots).toEqual(['text.fast', 'text.reasoning', 'embedding'])
    expect(localSession.pipelines).toHaveLength(1)
    expect(localSession.permissions.find((p) => p.scope === 'chat:read')?.default_range).toBe('selected_chats')

    await runtime.confirmGrants({
      sessionId: localSession.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'ai:embed', range: 'all' },
      ],
    })

    await runtime.handleBridgeCall({
      sessionId: localSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'loc-up', source: 'web', target: 'host', method: 'mp.collection.upsert',
        params: {
          items: [
            { collection: 'notes', doc_id: 'd1', payload: { k: 1 }, vector_text: '杭州西湖桂花香 妈妈生日' },
            { collection: 'notes', doc_id: 'd2', payload: { k: 2 }, vector_text: 'TypeScript compiler AST parser' },
          ],
        },
      },
    })
    const localVecRes = await runtime.handleBridgeCall({
      sessionId: localSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'loc-vs', source: 'web', target: 'host', method: 'mp.collection.vectorSearch',
        params: { collection: 'notes', query_text: '妈妈生日 西湖', limit: 2 },
      },
    })
    const localHits = (localVecRes.reply?.result as { ok: boolean; data: { items: Array<{ doc: { doc_id: string }; score: number }> } }).data.items
    expect(localHits[0]?.doc.doc_id).toBe('d1')
    expect(localHits[0]!.score).toBeGreaterThan(localHits[1]!.score)

    // openEvidence works in desktop preview and validates kind/uid
    const evOk = await runtime.handleBridgeCall({
      sessionId: localSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ev-1', source: 'web', target: 'host', method: 'mp.ui.openEvidence',
        params: { kind: 'chat_message', uid: 'chat_direct_partner:101', sub_anchor: 'seq=101' },
      },
    })
    expect((evOk.reply?.result as { ok: boolean; data: { opened: boolean; preview_mode: string } }).data).toMatchObject({
      opened: true,
      kind: 'chat_message',
      uid: 'chat_direct_partner:101',
      sub_anchor: 'seq=101',
      preview_mode: 'desktop',
    })

    const evBad = await runtime.handleBridgeCall({
      sessionId: localSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ev-bad', source: 'web', target: 'host', method: 'mp.ui.openEvidence',
        params: { kind: 'invalid_kind', uid: '' },
      },
    })
    expect((evBad.reply?.result as { ok: boolean; error: { code: string } }).error.code).toBe('invalid_request')

    // Verify injected __arkme_desktop_mp_bridge__.js exposes all Stage 4 namespaces on window.mp
    const html = await (await fetch(localSession.previewUrl)).text()
    const srcMatch = html.match(/<script[^>]+src="([^"]+)"[^>]*><\/script>/)
    const bridgeJS = await (await fetch(new URL(srcMatch![1]!, localSession.previewUrl))).text()
    const fakeWin: Record<string, unknown> = { parent: { postMessage: vi.fn() }, addEventListener: vi.fn(), setTimeout, clearTimeout, TextEncoder, Promise }
    fakeWin.window = fakeWin
    vm.runInContext(bridgeJS, vm.createContext({ window: fakeWin, self: fakeWin, setTimeout, clearTimeout, TextEncoder, Promise }))
    const mp = fakeWin.mp as Record<string, Record<string, unknown>>
    expect(typeof mp.ui.openEvidence).toBe('function')
    expect(typeof mp.ai.embed).toBe('function')
    expect(typeof mp.collection.vectorSearch).toBe('function')
    expect(typeof (mp.data.semantic as Record<string, unknown>).search).toBe('function')
    expect(typeof (mp.data.recording as Record<string, unknown>).resolveSpeakers).toBe('function')
    expect(typeof (mp.data.call as Record<string, unknown>).transcript).toBe('function')
    expect(typeof (mp.data.chat as Record<string, unknown>).readMessageChanges).toBe('function')
    expect(typeof mp.pipeline.trigger).toBe('function')

    // B. Published session: grant validation, multimodal routing, semantic multi-source, vector-search proxy, pipeline backfill gate
    const pubExtId = 'mp-abcdef0123456789abcdef0123456789'
    const pubSession = await runtime.openLocal({ distDir, extensionId: pubExtId })

    // selected_chats without allowed_chat_session_uids MUST reject
    await expect(runtime.confirmGrants({
      sessionId: pubSession.sessionId,
      grants: [{ scope: 'chat:read', range: 'selected_chats' }],
    })).rejects.toThrow('allowed_chat_session_uids')

    // recording:read with created_by_app MUST reject
    await expect(runtime.confirmGrants({
      sessionId: pubSession.sessionId,
      grants: [{ scope: 'recording:read', range: 'created_by_app' }],
    })).rejects.toThrow('recording:read')

    // Valid grants + modelOverrides + pipelineSettings persist to /api/v1/miniapps/grants/upsert
    await runtime.confirmGrants({
      sessionId: pubSession.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'pipeline:run', range: 'all' },
        { scope: 'ai:complete', range: 'all' },
        { scope: 'ai:embed', range: 'all' },
        { scope: 'ai:multimodal', range: 'all' },
        { scope: 'record:read', range: 'all' },
        { scope: 'recording:read', range: 'all' },
        { scope: 'call:read', range: 'all' },
        { scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['chat_1'] },
      ],
      modelOverrides: { 'text.fast': 'managed-ai/qwen3.8-flash' },
      pipelineSettings: { anniversary_radar: { enabled: true, daily_call_cap: 200 } },
    })
    const grantUpsert = extensionCalls.find((c) => c.path === '/api/v1/miniapps/grants/upsert')
    expect(grantUpsert?.body.model_overrides).toEqual({ 'text.fast': 'managed-ai/qwen3.8-flash' })
    expect(grantUpsert?.body.pipeline_settings).toEqual({ anniversary_radar: { enabled: true, daily_call_cap: 200 } })

    // Text ai.complete -> aiComplete; multimodal ai.complete -> aiMultimodalComplete; ai.embed -> aiEmbed
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'ai-t', source: 'web', target: 'host', method: 'mp.ai.complete', params: { slot: 'text.fast', prompt: 'hi' } },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ai-m', source: 'web', target: 'host', method: 'mp.ai.complete',
        params: { slot: 'multimodal.understand', attachments: [{ type: 'image', data_url: 'data:image/png;base64,AA==' }] },
      },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'ai-e', source: 'web', target: 'host', method: 'mp.ai.embed', params: { texts: ['hello'] } },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'sem-1', source: 'web', target: 'host', method: 'mp.data.semantic.search', params: { query: '生日', sources: ['record', 'chat'] } },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'rec-1', source: 'web', target: 'host', method: 'mp.data.recording.resolveSpeakers', params: { items: [{ item_id: '1', query: '林' }] } },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'call-1', source: 'web', target: 'host', method: 'mp.data.call.transcript', params: { call_uid: 'c1' } },
    })
    await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'chat-1', source: 'web', target: 'host', method: 'mp.data.chat.readMessageChanges', params: { chat_session_uid: 'chat_1' } },
    })
    expect(runtimeCalls.map((c) => c.operation_id)).toEqual([
      'aiComplete',
      'aiMultimodalComplete',
      'aiEmbed',
      'semanticSearch',
      'resolveRecordingSpeakers',
      'queryCallTranscript',
      'readChatMessageChanges',
    ])

    // Cloud vectorSearch forwards to /api/v1/miniapps/collection/vector-search
    const cloudVs = await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'vs-1', source: 'web', target: 'host', method: 'mp.collection.vectorSearch', params: { collection: 'anniversaries', query_text: '生日' } },
    })
    expect((cloudVs.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(extensionCalls.some((c) => c.path === '/api/v1/miniapps/collection/vector-search')).toBe(true)

    // Pipeline backfill triggers confirmation gate before invoking triggerMiniAppPipeline; incremental runs directly
    const incRes = await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'pipe-inc', source: 'web', target: 'host', method: 'mp.pipeline.trigger', params: { pipeline_id: 'anniversary_radar', mode: 'incremental' } },
    })
    expect(incRes.requiresConfirmation).toBeUndefined()
    expect((incRes.reply?.result as { ok: boolean }).ok).toBe(true)

    const backfillEnv = {
      v: 1, type: 'request', id: 'pipe-bf', source: 'web', target: 'host', method: 'mp.pipeline.trigger',
      params: { pipeline_id: 'anniversary_radar', mode: 'backfill', range_days: 180 },
    }
    const bfGate = await runtime.handleBridgeCall({ sessionId: pubSession.sessionId, envelope: backfillEnv })
    expect(bfGate.requiresConfirmation).toBe(true)
    expect(bfGate.confirmation?.title).toContain('回溯')

    const bfDone = await runtime.handleBridgeCall({
      sessionId: pubSession.sessionId,
      envelope: backfillEnv,
      confirmationToken: bfGate.confirmation!.token,
    })
    expect(bfDone.requiresConfirmation).toBeUndefined()
    expect((bfDone.reply?.result as { ok: boolean }).ok).toBe(true)
  })
})

describe('MiniApp Stage 4 — SDK Types & Arko Skill Documentation', () => {
  it('keeps sdk-types.generated.d.ts in sync with openapi-sync.ts and updates Arko Skill for MiniApp 2.0', () => {
    const sync = verifyMiniAppSDKTypesUpToDate()
    expect(sync.ok).toBe(true)
    expect(sync.expected).toContain('ai_slot_unconfigured')
    expect(sync.expected).toContain('pipeline_busy')
    expect(sync.expected).toContain('pipeline_paused')
    expect(sync.expected).toContain('openEvidence(')
    expect(sync.expected).toContain('vectorSearch(')
    expect(sync.expected).toContain('semantic:')
    expect(sync.expected).toContain('recording:')
    expect(sync.expected).toContain('call:')
    expect(sync.expected).toContain('chat:')
    expect(sync.expected).toContain('pipeline:')

    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('format_version')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('required_slots')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('pipelines')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('anniversary_radar')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.collection.vectorSearch')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.data.semantic.search')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.data.recording')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.data.call')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.data.chat')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.ui.openEvidence')
  })

  it('Codex R1-F2: classifies each mp.ai.complete call individually so pure ai:multimodal bundles never falsely require ai:complete', () => {
    // 1. Pure multimodal bundle (declares ONLY ai:multimodal) passes both validator.ts and verify-bundle.mjs
    const multimodalManifest = makeValidV2Manifest({
      ai: { required_slots: ['multimodal.understand'] },
      permissions: [{ scope: 'ai:multimodal', required: true, default_range: 'all', reason: '识别上传照片内容' }],
      pipelines: undefined,
    })
    const pureMultimodalJS = `
      export async function describe(mp, img) {
        return await mp.ai.complete({ slot: 'multimodal.understand', prompt: 'describe photo', attachments: [{ type: 'image', data_url: img }] });
      }
    `
    expect(extractMiniAppScopesFromCode(pureMultimodalJS)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(`mp.ai.complete({ slot: "multimodal.understand", prompt: "describe" })`)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(`mp.ai.multimodalComplete({ prompt: "describe" })`)).toEqual(['ai:multimodal'])

    const dir1 = makeTempDir('miniapp-r1-f2-mm-')
    const dist1 = path.join(dir1, 'dist')
    const cli1 = writeV2Bundle(dist1, multimodalManifest, pureMultimodalJS)
    const report1 = verifyMiniAppDirectory(dist1)
    expect(report1.ok).toBe(true)
    expect(report1.errors).toEqual([])
    expect(report1.warnings).toEqual([])
    expect(runVerifyBundleCLI(cli1, dist1).ok).toBe(true)

    // 2. Bundled SDK helper wrapper (both unminified aiComplete and Vite-minified Fe) + inlined literal call -> ai:multimodal ONLY
    const minifiedWrapperJS = `
      function Fe(e){return Xe.call("mp.ai.complete",e,95e3)}
      export function run(){return Fe({slot:"multimodal.understand",prompt:"describe"})}
    `
    expect(extractMiniAppScopesFromCode(minifiedWrapperJS)).toEqual(['ai:multimodal'])
    expect(
      extractMiniAppScopesFromCode(`defaultClient.call('mp.ai.complete', { slot: 'multimodal.understand', prompt: 'describe' })`),
    ).toEqual(['ai:multimodal'])
    const dir2 = makeTempDir('miniapp-r1-f2-wrap-')
    const dist2 = path.join(dir2, 'dist')
    const cli2 = writeV2Bundle(dist2, multimodalManifest, minifiedWrapperJS)
    expect(verifyMiniAppDirectory(dist2).ok).toBe(true)
    expect(runVerifyBundleCLI(cli2, dist2).ok).toBe(true)

    // 3. Pure text call requires ai:complete (rejected when only ai:multimodal is declared)
    const textJS = `export function ask(mp){ return mp.ai.complete({ slot: 'text.fast', prompt: 'hi' }); }`
    expect(extractMiniAppScopesFromCode(textJS)).toEqual(['ai:complete'])
    const dir3 = makeTempDir('miniapp-r1-f2-text-')
    const dist3 = path.join(dir3, 'dist')
    const cli3 = writeV2Bundle(dist3, multimodalManifest, textJS)
    const report3 = verifyMiniAppDirectory(dist3)
    expect(report3.ok).toBe(false)
    expect(report3.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('ai:complete'))).toBe(true)
    expect(runVerifyBundleCLI(cli3, dist3).ok).toBe(false)

    // 4. File calling BOTH text and multimodal requires BOTH ai:complete and ai:multimodal
    const mixedJS = `
      export async function run(mp) {
        await mp.ai.complete({ slot: 'multimodal.understand', prompt: 'describe' });
        await mp.ai.complete({ slot: 'text.fast', prompt: 'summarize' });
      }
    `
    expect(extractMiniAppScopesFromCode(mixedJS)).toEqual(['ai:complete', 'ai:multimodal'])
    const dir4 = makeTempDir('miniapp-r1-f2-mixed-')
    const dist4 = path.join(dir4, 'dist')
    const cli4 = writeV2Bundle(dist4, multimodalManifest, mixedJS)
    const report4 = verifyMiniAppDirectory(dist4)
    expect(report4.ok).toBe(false)
    expect(report4.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('ai:complete'))).toBe(true)
    expect(runVerifyBundleCLI(cli4, dist4).ok).toBe(false)
  })

  it('Codex R1-F3: generated template src/sdk/mp.ts compiles cleanly under strict TypeScript with strongly typed Stage 4 return values', () => {
    const tmp = makeTempDir('miniapp-r1-f3-tsc-')
    const files = generateMiniAppTemplateFiles({ name: 'TypedStage4', description: 'Strict TS check for generated SDK' })
    const sdkPath = path.join(tmp, 'mp.ts')
    writeFileSync(sdkPath, files['src/sdk/mp.ts']!, 'utf8')

    const consumerPath = path.join(tmp, 'consumer.ts')
    writeFileSync(
      consumerPath,
      `
import {
  aiComplete,
  aiEmbed,
  aiMultimodalComplete,
  callBatchGet,
  callQuery,
  callTranscript,
  chatBatchGetMessages,
  chatListConversations,
  chatListMembers,
  chatListMessageSources,
  chatQueryConversations,
  chatQueryMessages,
  chatReadContext,
  chatReadMessageChanges,
  chatReadMessageContent,
  chatResolveConversations,
  chatSearchMessages,
  collectionDelete,
  collectionQuery,
  collectionSync,
  collectionUpsert,
  collectionVectorSearch,
  pipelineCancel,
  pipelineGetStatus,
  pipelineList,
  pipelineTrigger,
  recordingBatchGet,
  recordingQuery,
  recordingResolveSpeakers,
  recordingSummaries,
  recordingSummaryRead,
  recordingTranscript,
  semanticSearch,
  uiOpenEvidence,
} from './mp.js'

export async function exerciseAllTypedStage4Helpers(): Promise<number> {
  const ev = await uiOpenEvidence({ kind: 'chat_message', uid: 'chat_1', sub_anchor: { sequence: 101 } })
  const c1 = await aiComplete({ slot: 'text.fast', prompt: 'hi' })
  const c2 = await aiMultimodalComplete({ slot: 'multimodal.understand', prompt: 'img' })
  const emb = await aiEmbed({ texts: ['hello'], encoding: 'base64_f32' })
  const up = await collectionUpsert({ items: [{ collection: 'c', doc_id: 'd1', payload: { a: 1 }, vector_text: 'hi' }] })
  const del = await collectionDelete({ items: [{ collection: 'c', doc_id: 'd1' }] })
  const q = await collectionQuery({ collection: 'c' })
  const sy = await collectionSync({ since_seq: 0 })
  const vs = await collectionVectorSearch({ collection: 'c', query_text: 'hi' })
  const sem = await semanticSearch({ query: 'hi', sources: ['record', 'recording', 'chat'] })

  const rQ = await recordingQuery()
  const rBG = await recordingBatchGet({ recording_uids: ['r1'] })
  const rTr = await recordingTranscript({ recording_uid: 'r1' })
  const rSum = await recordingSummaries()
  const rSR = await recordingSummaryRead({ summary_uid: 's1' })
  const rSp = await recordingResolveSpeakers({ items: [{ item_id: '1', query: 'a' }] })

  const kQ = await callQuery()
  const kBG = await callBatchGet({ call_uids: ['c1'] })
  const kTr = await callTranscript({ call_uid: 'c1' })

  const hLC = await chatListConversations()
  const hQC = await chatQueryConversations({ last_message_from: 0 })
  const hRC = await chatResolveConversations({ items: [{ item_id: '1', query: 'a' }] })
  const hQM = await chatQueryMessages({ chat_session_uids: ['s1'], start_at: 0, end_at: 1, order: 'asc' })
  const hSM = await chatSearchMessages({ keyword: 'hi', chat_session_uids: ['s1'] })
  const hBG = await chatBatchGetMessages({ items: [{ item_id: '1', chat_session_uid: 's1', sequence: 1 }] })
  const hCtx = await chatReadContext({ chat_session_uid: 's1', sequences: [1] })
  const hMem = await chatListMembers({ chat_session_uid: 's1' })
  const hSrc = await chatListMessageSources()
  const hChg = await chatReadMessageChanges({ chat_session_uid: 's1' })
  const hTxt = await chatReadMessageContent({ chat_session_uid: 's1', sequence: 1 })

  const pList = await pipelineList()
  const pTrig = await pipelineTrigger({ pipeline_id: 'p1', mode: 'backfill', range_days: 90, reset_watermark: false, async: true })
  const pCanc = await pipelineCancel({ run_id: pTrig.run.run_id })
  const pStat = await pipelineGetStatus({ pipeline_id: 'p1' })

  // Access strongly typed fields with ZERO casts — fails tsc if any helper returns Promise<unknown>
  return (
    (ev.opened ? 1 : 0) +
    c1.content.length +
    c2.model.length +
    (emb.vectors_b64?.length ?? 0) +
    up.results.length +
    del.doc_count +
    q.items.length +
    sy.latest_seq +
    vs.items.length +
    sem.items.length +
    rQ.items.length +
    rBG.items.length +
    rTr.utterances.length +
    rSum.items.length +
    rSR.text.length +
    rSp.items.length +
    kQ.items.length +
    kBG.items.length +
    kTr.utterances.length +
    hLC.items.length +
    hQC.items.length +
    hRC.items.length +
    hQM.items.length +
    hSM.items.length +
    hBG.items.length +
    hCtx.anchor_sequences.length +
    hMem.items.length +
    hSrc.items.length +
    hChg.items.length +
    hTxt.text.length +
    pList.pipelines.length +
    pCanc.run.progress_pct +
    (pStat.state?.daily_call_cap ?? 0) +
    (pStat.runs?.length ?? 0)
  )
}
`,
      'utf8',
    )

    const program = ts.createProgram([sdkPath, consumerPath], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    })
    const diagnostics = ts.getPreEmitDiagnostics(program)
    const formatted = diagnostics.map((d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)
    expect(formatted).toEqual([])
  })

  it('Codex R1-F4: rejects malformed/unexpected trigger.sources and non-string step.sources cleanly without uncaught TypeError', () => {
    const malformedCases: Array<{ label: string; manifest: Record<string, unknown> }> = [
      {
        label: 'schedule trigger with sources: [null]',
        manifest: makeValidV2Manifest({
          pipelines: [{
            id: 'bad_sched_null',
            name: '定时异常源',
            triggers: [{ type: 'schedule', cron: '0 9 * * *', sources: [null] }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
          }],
        }),
      },
      {
        label: 'schedule trigger with sources: [123]',
        manifest: makeValidV2Manifest({
          pipelines: [{
            id: 'bad_sched_num',
            name: '定时数字源',
            triggers: [{ type: 'schedule', cron: '0 9 * * *', sources: [123] }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
          }],
        }),
      },
      {
        label: 'manual_backfill trigger with sources',
        manifest: makeValidV2Manifest({
          pipelines: [{
            id: 'bad_backfill_src',
            name: '回溯携带源',
            triggers: [{ type: 'manual_backfill', sources: ['record'] }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
          }],
        }),
      },
      {
        label: 'on_data_change trigger with non-string sources: [null]',
        manifest: makeValidV2Manifest({
          pipelines: [{
            id: 'bad_odc_null',
            name: '变更空值源',
            triggers: [{ type: 'on_data_change', sources: [null] }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: ['record'] }],
          }],
        }),
      },
      {
        label: 'fetch_source step with non-string sources: [null]',
        manifest: makeValidV2Manifest({
          pipelines: [{
            id: 'bad_step_null',
            name: '步骤空值源',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 's1', kind: 'fetch_source', sources: [null] }],
          }],
        }),
      },
    ]

    for (const tc of malformedCases) {
      const val = validateMiniAppManifest(tc.manifest)
      expect(val.errors.length, `${tc.label}: validateMiniAppManifest should report errors`).toBeGreaterThan(0)

      const parent = makeTempDir('miniapp-r1-f4-')
      const distDir = path.join(parent, 'dist')
      const scriptPath = writeV2Bundle(distDir, tc.manifest, 'export function boot() {}')
      const report = verifyMiniAppDirectory(distDir)
      expect(report.ok, `${tc.label}: verifyMiniAppDirectory should fail cleanly`).toBe(false)
      expect(runVerifyBundleCLI(scriptPath, distDir).ok, `${tc.label}: verify-bundle.mjs should fail cleanly`).toBe(false)
    }
  })

  it('Bonus: validates both official Stage 4 benchmark samples (anniversary-radar & personal-dimension-profile) with zero errors', () => {
    const samplesRoot = '/Users/tison/arkme/.agy-worktrees/miniapp-v2-meta/openspec/changes/c20261127-arkme-miniapp-ai-pipelines/official-samples'
    const sampleNames = ['anniversary-radar', 'personal-dimension-profile']
    if (!sampleNames.every((name) => existsSync(path.join(samplesRoot, name, 'manifest.json')))) {
      return
    }
    const tmp = makeTempDir('miniapp-s4-samples-')
    const tplFiles = generateMiniAppTemplateFiles({ name: 'SampleCheck', description: 'Verify official samples' })
    const scriptPath = path.join(tmp, 'verify-bundle.mjs')
    writeFileSync(scriptPath, tplFiles['scripts/verify-bundle.mjs']!, 'utf8')

    for (const name of sampleNames) {
      const sampleDir = path.join(samplesRoot, name)
      const report = verifyMiniAppDirectory(sampleDir)
      expect(report.errors, `${name} verifyMiniAppDirectory errors`).toEqual([])
      expect(report.ok, `${name} verifyMiniAppDirectory ok`).toBe(true)

      const cli = runVerifyBundleCLI(scriptPath, sampleDir)
      expect(cli.ok, `${name} verify-bundle.mjs output: ${cli.output}`).toBe(true)
    }
  })

  it('Codex R2-F1: detects window.mp / globalThis.mp / self.mp ai.complete calls while still ignoring unrelated objects', () => {
    expect(extractMiniAppScopesFromCode(`window.mp.ai.complete({ prompt: 'hi' })`)).toEqual(['ai:complete'])
    expect(extractMiniAppScopesFromCode(`window?.mp?.ai?.complete({ prompt: 'hi' })`)).toEqual(['ai:complete'])
    expect(extractMiniAppScopesFromCode(`globalThis.mp.ai.complete({ slot: 'multimodal.understand', prompt: 'desc' })`)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(`globalThis?.mp?.ai?.complete({ slot: 'multimodal.understand', prompt: 'desc' })`)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(`self.mp.ai.complete({ slot: 'multimodal.understand', prompt: 'desc' })`)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(`otherObj.mp.ai.complete({ prompt: 'hi' })`)).toEqual([])
    expect(extractMiniAppScopesFromCode(`foo.window.mp.ai.complete({ prompt: 'hi' })`)).toEqual([])

    // Verify verifyMiniAppDirectory + verify-bundle.mjs parity for global host prefixes
    const textOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['text.fast'] },
      permissions: [{ scope: 'ai:complete', required: true, default_range: 'all', reason: '文本补全能力' }],
      pipelines: undefined,
    })
    const mmOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['multimodal.understand'] },
      permissions: [{ scope: 'ai:multimodal', required: true, default_range: 'all', reason: '多模态理解能力' }],
      pipelines: undefined,
    })
    const emptyManifest = makeValidV2Manifest({
      ai: undefined,
      permissions: [],
      pipelines: undefined,
    })

    // window.mp.ai.complete({ prompt: 'hi' }) must fail without ai:complete and pass with ai:complete
    const d1 = makeTempDir('miniapp-r2-f1-win-')
    const dist1 = path.join(d1, 'dist')
    const cli1 = writeV2Bundle(dist1, emptyManifest, `export function run(){ return window.mp.ai.complete({ prompt: 'hi' }); }`)
    expect(verifyMiniAppDirectory(dist1).ok).toBe(false)
    expect(runVerifyBundleCLI(cli1, dist1).ok).toBe(false)

    const d2 = makeTempDir('miniapp-r2-f1-win-ok-')
    const dist2 = path.join(d2, 'dist')
    const cli2 = writeV2Bundle(dist2, textOnlyManifest, `export function run(){ return window.mp.ai.complete({ prompt: 'hi' }); }`)
    expect(verifyMiniAppDirectory(dist2).ok).toBe(true)
    expect(runVerifyBundleCLI(cli2, dist2).ok).toBe(true)

    // globalThis.mp.ai.complete({ slot: 'multimodal.understand', ... }) passes with ai:multimodal ONLY
    const d3 = makeTempDir('miniapp-r2-f1-gt-mm-')
    const dist3 = path.join(d3, 'dist')
    const cli3 = writeV2Bundle(dist3, mmOnlyManifest, `export function run(){ return globalThis.mp.ai.complete({ slot: 'multimodal.understand', prompt: 'desc' }); }`)
    expect(verifyMiniAppDirectory(dist3).ok).toBe(true)
    expect(runVerifyBundleCLI(cli3, dist3).ok).toBe(true)

    // otherObj.mp.ai.complete(...) is ignored by both validator.ts and verify-bundle.mjs
    const d4 = makeTempDir('miniapp-r2-f1-other-')
    const dist4 = path.join(d4, 'dist')
    const cli4 = writeV2Bundle(dist4, emptyManifest, `export function run(otherObj){ return otherObj.mp.ai.complete({ prompt: 'hi' }); }`)
    expect(verifyMiniAppDirectory(dist4).ok).toBe(true)
    expect(runVerifyBundleCLI(cli4, dist4).ok).toBe(true)
  })

  it('Codex R2-F2: classifies >4,500-char multimodal prompts accurately on direct calls and bundled wrappers without scan truncation', () => {
    const longPrompt = '这是一段超长多模态提示词内容。'.repeat(350) // >4,900 chars
    const directJS = `export function run(mp){ return mp.ai.complete({ prompt: '${longPrompt}', slot: 'multimodal.understand' }); }`
    const wrapperJS = `
      function Fe(e){return Xe.call("mp.ai.complete",e,95e3)}
      export function run(){return Fe({slot:"multimodal.understand",prompt:"${longPrompt}"})}
    `
    expect(extractMiniAppScopesFromCode(directJS)).toEqual(['ai:multimodal'])
    expect(extractMiniAppScopesFromCode(wrapperJS)).toEqual(['ai:multimodal'])

    const mmOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['multimodal.understand'] },
      permissions: [{ scope: 'ai:multimodal', required: true, default_range: 'all', reason: '超长多模态提示词理解' }],
      pipelines: undefined,
    })

    for (const [label, js] of [['direct', directJS], ['wrapper', wrapperJS]] as const) {
      const dir = makeTempDir(`miniapp-r2-f2-${label}-`)
      const distDir = path.join(dir, 'dist')
      const cli = writeV2Bundle(distDir, mmOnlyManifest, js)
      const report = verifyMiniAppDirectory(distDir)
      expect(report.ok, `${label} verifyMiniAppDirectory`).toBe(true)
      expect(report.errors).toEqual([])
      expect(runVerifyBundleCLI(cli, distDir).ok, `${label} verify-bundle.mjs`).toBe(true)
    }
  })

  it('Codex R2-F3: avoids regex backtracking false positives on empty/falsy attachments while detecting real attachments', () => {
    const textOnlyCases = [
      `mp.ai.complete({ slot: 'text.fast', attachments: [] })`,
      `mp.ai.complete({ slot: 'text.fast', attachments:[] })`,
      `mp.ai.complete({ slot: 'text.fast', attachments: [   ] })`,
      `mp.ai.complete({ slot: 'text.fast', attachments: undefined })`,
      `mp.ai.complete({ slot: 'text.fast', attachments: null })`,
      `mp.ai.complete({ slot: 'text.fast', attachments: false })`,
      `mp.ai.complete({ slot: 'text.fast', prompt: 'attachments: [{ type: "image" }] and slot: "multimodal.understand"' })`,
    ]
    const textOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['text.fast'] },
      permissions: [{ scope: 'ai:complete', required: true, default_range: 'all', reason: '纯文本补全' }],
      pipelines: undefined,
    })

    for (const code of textOnlyCases) {
      expect(extractMiniAppScopesFromCode(code), code).toEqual(['ai:complete'])
      const dir = makeTempDir('miniapp-r2-f3-txt-')
      const distDir = path.join(dir, 'dist')
      const cli = writeV2Bundle(distDir, textOnlyManifest, `export function run(mp){ return ${code}; }`)
      expect(verifyMiniAppDirectory(distDir).ok, code).toBe(true)
      expect(runVerifyBundleCLI(cli, distDir).ok, code).toBe(true)
    }

    const mmCode = `mp.ai.complete({ prompt: 'describe', attachments: [{ type: 'image', data_url: 'data:image/png;base64,AA==' }] })`
    expect(extractMiniAppScopesFromCode(mmCode)).toEqual(['ai:multimodal'])
    const mmOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['multimodal.understand'] },
      permissions: [{ scope: 'ai:multimodal', required: true, default_range: 'all', reason: '图片多模态理解' }],
      pipelines: undefined,
    })
    const mmDir = makeTempDir('miniapp-r2-f3-mm-')
    const mmDist = path.join(mmDir, 'dist')
    const mmCli = writeV2Bundle(mmDist, mmOnlyManifest, `export function run(mp){ return ${mmCode}; }`)
    expect(verifyMiniAppDirectory(mmDist).ok).toBe(true)
    expect(runVerifyBundleCLI(mmCli, mmDist).ok).toBe(true)
  })

  it('Codex R2-F4: MockMiniAppBridge semantic.search enforces record:read grant ranges (topics / created_by_app / all)', async () => {
    // 1. topics range with non-matching topic returns 0 hits
    const bridgeNone = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'record:read', range: 'topics', allowed_topic_uids: ['nonexistent'] }],
    })
    const sdkNone = createMiniAppSDK(createNodeMockTransport(bridgeNone))
    const emptyHits = await sdkNone.data.semantic.search({ query: '妈妈生日 礼物', sources: ['record'] })
    expect(emptyHits.items).toEqual([])
    sdkNone.client.dispose()

    // 2. topics range with topic_family returns only rec_001 (hides topic_health rec_002)
    const bridgeFamily = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'record:read', range: 'topics', allowed_topic_uids: ['topic_family'] }],
    })
    const sdkFamily = createMiniAppSDK(createNodeMockTransport(bridgeFamily))
    const familyHits = await sdkFamily.data.semantic.search({ query: '妈妈生日 跑步', sources: ['record'] })
    expect(familyHits.items.map((h) => h.uid)).toEqual(['rec_001'])
    sdkFamily.client.dispose()

    // 3. created_by_app range hides non-app records
    const bridgeAppOnly = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'record:read', range: 'created_by_app' }],
    })
    const sdkAppOnly = createMiniAppSDK(createNodeMockTransport(bridgeAppOnly))
    const appHits = await sdkAppOnly.data.semantic.search({ query: '妈妈生日', sources: ['record'] })
    expect(appHits.items).toEqual([])
    sdkAppOnly.client.dispose()
  })

  it('Codex R2-CrossRepo: mp.collection.vectorSearch requires BOTH storage:private and ai:embed in validator.ts and verify-bundle.mjs', () => {
    const js = `export function search(mp){ return mp.collection.vectorSearch({ collection: 'anniversaries', query_text: '妈妈生日' }); }`
    expect(extractMiniAppScopesFromCode(js)).toEqual(['ai:embed', 'storage:private'])

    // Missing ai:embed MUST fail both validator.ts and verify-bundle.mjs
    const missingEmbedManifest = makeValidV2Manifest({
      ai: undefined,
      permissions: [{ scope: 'storage:private', required: true, reason: '私有集合读写' }],
      pipelines: undefined,
    })
    const dFail = makeTempDir('miniapp-r2-vs-fail-')
    const distFail = path.join(dFail, 'dist')
    const cliFail = writeV2Bundle(distFail, missingEmbedManifest, js)
    const reportFail = verifyMiniAppDirectory(distFail)
    expect(reportFail.ok).toBe(false)
    expect(reportFail.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('ai:embed'))).toBe(true)
    expect(runVerifyBundleCLI(cliFail, distFail).ok).toBe(false)

    // Declaring both storage:private and ai:embed passes both
    const validManifest = makeValidV2Manifest({
      ai: { required_slots: ['embedding'] },
      permissions: [
        { scope: 'storage:private', required: true, reason: '私有集合读写' },
        { scope: 'ai:embed', required: true, default_range: 'all', reason: '集合向量相似度检索' },
      ],
      pipelines: undefined,
    })
    const dOk = makeTempDir('miniapp-r2-vs-ok-')
    const distOk = path.join(dOk, 'dist')
    const cliOk = writeV2Bundle(distOk, validManifest, js)
    const reportOk = verifyMiniAppDirectory(distOk)
    expect(reportOk.ok).toBe(true)
    expect(reportOk.errors).toEqual([])
    expect(runVerifyBundleCLI(cliOk, distOk).ok).toBe(true)
  })

  it('Codex R3-F1 & R3-F2: aligns pipeline response DTOs with jotmo-intelligent and enforces jotmo-backend strict input whitelists', async () => {
    const bridge = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'pipeline:run', range: 'all' }],
      confirmAction: () => true,
    })
    const sentEnvelopes: Array<{ method?: string; params?: Record<string, unknown> }> = []
    const baseTransport = createNodeMockTransport(bridge)
    const spyTransport = {
      send(env: Parameters<typeof baseTransport.send>[0]) {
        sentEnvelopes.push({ method: env.method, params: env.params })
        baseTransport.send(env)
      },
      onReceive: baseTransport.onReceive,
    }
    const sdk = createMiniAppSDK(spyTransport)

    // 1. list() sends empty {} and returns { pipelines: [{ pipeline_id, name, state, latest_run? }] } (no bogus items)
    const listRes = await sdk.pipeline.list()
    expect(sentEnvelopes.at(-1)).toEqual({ method: 'mp.pipeline.list', params: {} })
    expect(Array.isArray(listRes.pipelines)).toBe(true)
    expect('items' in (listRes as unknown as Record<string, unknown>)).toBe(false)
    expect(listRes.pipelines[0]?.state.daily_bucket_utc).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    // Backend strict whitelist rejects client params on list
    await expect(sdk.client.request('mp.pipeline.list', { pipeline_id: 'anniversary_radar' })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(sdk.client.request('mp.pipeline.list', { limit: 10 })).rejects.toMatchObject({ code: 'invalid_request' })

    // 2. trigger() accepts ONLY backend-whitelisted keys and rejects lookback_days / trigger_kind / force / async:false
    const allowedKeys = new Set(['pipeline_id', 'mode', 'range_days', 'reset_watermark', 'async', 'idempotency_key'])
    const trigRes = await sdk.pipeline.trigger({
      pipeline_id: 'anniversary_radar',
      mode: 'backfill',
      range_days: 90,
      reset_watermark: true,
      async: true,
      idempotency_key: 'idem_r3_1',
    })
    const sentTriggerParams = sentEnvelopes.at(-1)?.params ?? {}
    expect(Object.keys(sentTriggerParams).every((k) => allowedKeys.has(k))).toBe(true)
    expect(trigRes.run.status).toBe('succeeded')
    expect(trigRes.run.new_docs_count).toBeGreaterThan(0)
    expect(trigRes.run.llm_calls).toBeGreaterThan(0)

    await expect(sdk.client.request('mp.pipeline.trigger', { pipeline_id: 'anniversary_radar', lookback_days: 30 })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(sdk.client.request('mp.pipeline.trigger', { pipeline_id: 'anniversary_radar', trigger_kind: 'manual_backfill' })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(sdk.client.request('mp.pipeline.trigger', { pipeline_id: 'anniversary_radar', force: true })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(sdk.client.request('mp.pipeline.trigger', { pipeline_id: 'anniversary_radar', async: false })).rejects.toMatchObject({ code: 'invalid_request' })

    // 3. cancel() returns { run } (no bogus cancelled boolean, status === 'canceled')
    const cancelRes = await sdk.pipeline.cancel({ run_id: trigRes.run.run_id })
    expect('cancelled' in (cancelRes as unknown as Record<string, unknown>)).toBe(false)
    expect(cancelRes.run.status).toBe('canceled')
    expect(cancelRes.run.cancel_requested).toBe(true)

    // 4. getStatus() returns { run?, state?, runs? } (no bogus pipelines array)
    const statusRes = await sdk.pipeline.getStatus({ pipeline_id: 'anniversary_radar', run_id: trigRes.run.run_id, limit: 5 })
    expect('pipelines' in (statusRes as unknown as Record<string, unknown>)).toBe(false)
    expect(statusRes.run?.run_id).toBe(trigRes.run.run_id)
    expect(statusRes.state?.pipeline_id).toBe('anniversary_radar')
    expect(statusRes.runs?.length).toBe(1)

    sdk.client.dispose()
  })

  it('Codex R3-F3: ignores nested JSON Schema fields (response_schema.properties.{attachments,slot}) when classifying mp.ai.complete', () => {
    const schemaTextJS = `
      export async function extract(mp) {
        return await mp.ai.complete({
          slot: 'text.fast',
          prompt: 'extract structured attachments metadata',
          response_format: 'json_schema',
          response_schema: {
            type: 'object',
            properties: {
              attachments: { type: 'array', items: { type: 'string' } },
              slot: { const: 'multimodal.understand' }
            }
          }
        });
      }
    `
    expect(extractMiniAppScopesFromCode(schemaTextJS)).toEqual(['ai:complete'])

    const textOnlyManifest = makeValidV2Manifest({
      ai: { required_slots: ['text.fast'] },
      permissions: [{ scope: 'ai:complete', required: true, default_range: 'all', reason: '结构化文本抽取' }],
      pipelines: undefined,
    })
    const d1 = makeTempDir('miniapp-r3-f3-txt-')
    const dist1 = path.join(d1, 'dist')
    const cli1 = writeV2Bundle(dist1, textOnlyManifest, schemaTextJS)
    const report1 = verifyMiniAppDirectory(dist1)
    expect(report1.ok).toBe(true)
    expect(report1.errors).toEqual([])
    expect(runVerifyBundleCLI(cli1, dist1).ok).toBe(true)

    // Top-level slot: 'multimodal.understand' AFTER a nested response_schema MUST still classify as ai:multimodal
    const afterNestedMM = `
      export async function describe(mp) {
        return await mp.ai.complete({
          response_schema: { type: 'object', properties: { title: { type: 'string' } } },
          slot: 'multimodal.understand',
          prompt: 'describe photo'
        });
      }
    `
    expect(extractMiniAppScopesFromCode(afterNestedMM)).toEqual(['ai:multimodal'])
  })

  it('Codex R3-F4: enforces BOTH storage:private AND ai:embed at runtime for mp.collection.vectorSearch in MockMiniAppBridge and Desktop Runtime', async () => {
    // 1. MockMiniAppBridge: storage:private granted, optional ai:embed NOT granted -> permission_denied
    const bridgeNoEmbed = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'storage:private' }],
    })
    const sdkNoEmbed = createMiniAppSDK(createNodeMockTransport(bridgeNoEmbed))
    await sdkNoEmbed.collection.upsert({
      items: [{ collection: 'notes', doc_id: 'd1', payload: { a: 1 }, vector_text: '妈妈生日' }],
    })
    await expect(
      sdkNoEmbed.collection.vectorSearch({ collection: 'notes', query_text: '妈妈生日' }),
    ).rejects.toMatchObject({ code: 'permission_denied' } satisfies Partial<MiniAppSDKError>)
    sdkNoEmbed.client.dispose()

    // 2. ArkmeDesktopMiniAppRuntime: storage:private granted, optional ai:embed NOT granted -> permission_denied
    const distDir = makeTempDir('arkme-r3-f4-desktop-')
    const manifest = makeValidV2Manifest()
    mkdirSync(distDir, { recursive: true })
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><head></head><body>R3-F4</body></html>')
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      webPort: 34581,
      currentUserId: async () => 2026,
      extensionPost: vi.fn(async () => ({ ok: true })) as never,
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({ distDir })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const deniedRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'vs-denied', source: 'web', target: 'host', method: 'mp.collection.vectorSearch',
        params: { collection: 'notes', query_text: '妈妈生日' },
      },
    })
    expect((deniedRes.reply?.result as { ok: boolean; error: { code: string; message: string } })).toMatchObject({
      ok: false,
      error: { code: 'permission_denied' },
    })
    expect((deniedRes.reply?.result as { error: { message: string } }).error.message).toContain('ai:embed')
  })
})
