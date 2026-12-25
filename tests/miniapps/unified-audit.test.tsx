// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import {
  auditMiniAppDirectory,
  buildServerContractManifest,
  extractMiniAppScopesFromCode,
  verifyMiniAppDirectory,
  type DesktopMiniAppSessionSummary,
  type MiniAppManifestV0,
} from '../../src/miniapps/index.js'
import { buildAuditMockBridgeScript } from '../../src/miniapps/audit.js'
import { ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'
import { buildLiveDomAuditEvaluatorSource, sanitizeLiveDomAuditSnapshot } from '../../src/miniapps/audit-probe.js'
import { ARKME_MINIAPP_ARKO_SKILL_MD } from '../../src/miniapps/arko-skill.js'
import { EXTERNAL_AGENT_MINIAPP_SKILL_MD } from '../../src/miniapps/external-skill.js'
import { runCli } from '../../src/miniapps/cli.js'
import { writeMiniAppBlueprint } from '../../src/miniapps/blueprints.js'
import { ARKME_MINIAPP_SKILL_MD, MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, writeMiniAppTemplateProject } from '../../src/miniapps/template.js'
import { registerArkmeMiniAppTools } from '../../src/tools/miniapps/index.js'
import { ArkmeMiniAppPlayerModal, buildLivePlayerAuditSummary } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

const VALID_128_PNG_HEADER = (() => {
  // Minimal valid PNG signature + IHDR chunk declaring 128x128 so placeholder icon check passes
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(128, 16)
  buf.writeUInt32BE(128, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
})()

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    rmSync(d, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('Conversation mount protocol parity & 8-domain static audit', () => {
  it('validates conversation:mount / conversation:state coexistence, schema, scope extraction, and publisher passthrough', async () => {
    const distDir = makeTempDir('arkme-conv-valid-')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    const manifest: MiniAppManifestV0 = {
      format: 'arkme-miniapp',
      format_version: 1,
      name: '群待办看板',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '在群聊中挂载的共享待办协作空间',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在所选群聊挂载待办入口' },
        { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '读写群聊共享待办集合' },
        { scope: 'activity:write', required: false, default_range: 'all', reason: '记录本人操作足迹' },
      ],
      conversation: {
        supported_kinds: ['group', 'direct'],
        default_mount_mode: 'selected',
        badge_collection: 'todos',
        badge_filter_tag: 'open',
        collections: {
          todos: {
            write_policy: 'any_member',
            delete_policy: 'creator_or_group_owner',
            creator_owned_fields: ['title'],
            searchable: true,
            search_kind: 'todo_item',
          },
        },
      },
      allowed_external_urls: [],
    }
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(path.join(distDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><main id="app">ok</main><script type="module" src="./assets/app.js"></script></body></html>',
    )
    writeFileSync(
      path.join(distDir, 'assets/app.js'),
      `
      export async function init() {
        await window.mp.conversation.getContext();
        const res = await window.mp.conversation.collection.query({ collection: 'todos' });
        if (res.items[0]?.permissions?.can_delete) {
          await window.mp.conversation.collection.delete({ collection: 'todos', doc_id: 'd1' });
        }
        await window.mp.conversation.collection.upsert({
          collection: 'todos',
          payload: { title: '买咖啡' },
          search: { title: '买咖啡', body: '明天上午', kind: 'todo_item' }
        });
        await window.mp.activity?.emit?.({ kind: 'check' });
      }
      `,
    )

    expect(extractMiniAppScopesFromCode('mp.conversation.getContext(); mp.conversation.listMembers({}); mp.conversation.collection.upsert({});')).toEqual([
      'conversation:mount',
      'conversation:state',
    ])
    expect(extractMiniAppScopesFromCode('mp.conversation.listMembers({});')).toEqual([
      'conversation:state',
    ])
    expect(extractMiniAppScopesFromCode('mp.conversation.pickContext();')).toEqual([
      'conversation:mount',
    ])

    // In-memory verification of the audit mock bridge conversation contract.
    const collabScript = buildAuditMockBridgeScript({ manifest: manifest as any, themeMode: 'light' })
    const collabCtx: any = {
      window: {},
      addEventListener() {},
      document: { documentElement: { style: { setProperty() {} }, setAttribute() {} }, addEventListener() {} },
      console,
      Promise,
      Date,
      setTimeout,
      clearTimeout,
    }
    collabCtx.window = collabCtx
    vm.runInNewContext(collabScript, collabCtx)
    const convCtx = await collabCtx.window.mp.conversation.getContext()
    expect(convCtx.mounted_in_conversation).toBe(true)
    expect(convCtx.self?.member_token).toBe('m_000000000001')
    expect(convCtx.my_member_token).toBeUndefined()
    expect(convCtx.members).toBeUndefined()
    const memberRes = await collabCtx.window.mp.conversation.listMembers({ space_id: convCtx.space_id })
    expect(memberRes.items.length).toBeGreaterThanOrEqual(2)
    expect(memberRes.items[0].is_self).toBe(true)
    await expect(collabCtx.window.mp.conversation.pickContext()).rejects.toMatchObject({ code: 'not_supported' })

    const mountOnlyManifest = {
      ...manifest,
      permissions: [{ scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载到对话入口' }],
      conversation: { supported_kinds: ['group'] },
    }
    const personalScript = buildAuditMockBridgeScript({ manifest: mountOnlyManifest as any, themeMode: 'light' })
    const personalCtx: any = {
      window: {},
      addEventListener() {},
      document: { documentElement: { style: { setProperty() {} }, setAttribute() {} }, addEventListener() {} },
      console,
      Promise,
      Date,
      setTimeout,
      clearTimeout,
    }
    personalCtx.window = personalCtx
    vm.runInNewContext(personalScript, personalCtx)
    await expect(personalCtx.window.mp.conversation.listMembers({})).rejects.toMatchObject({ code: 'undeclared_permission' })
    await expect(personalCtx.window.mp.conversation.pickContext()).resolves.toMatchObject({ selected: false, cancelled: true })

    const okReport = verifyMiniAppDirectory(distDir)
    expect(okReport.ok).toBe(true)
    expect(okReport.errors).toEqual([])
    const serverManifest = buildServerContractManifest(manifest)
    expect(serverManifest.conversation).toEqual(manifest.conversation)

    // Forbidden coexistence: conversation:mount + chat:read must fail
    const badManifest = {
      ...manifest,
      permissions: [
        ...manifest.permissions,
        { scope: 'chat:read', required: true, default_range: 'selected_chats', reason: '尝试越权读聊天' },
      ],
    }
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(badManifest))
    const badReport = verifyMiniAppDirectory(distDir)
    expect(badReport.ok).toBe(false)
    expect(badReport.errors.map((e) => e.code)).toContain('manifest_conversation_personal_data_conflict')

    // Valid emit_chat_cards + emit_member_notifications on group/direct with conversation:state passes
    const notifManifest = {
      ...manifest,
      conversation: {
        ...manifest.conversation,
        collections: {
          todos: {
            ...(manifest.conversation as Record<string, Record<string, Record<string, unknown>>>).collections.todos,
            emit_chat_cards: true,
            emit_member_notifications: true,
          },
        },
      },
    }
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(notifManifest))
    const notifReport = verifyMiniAppDirectory(distDir)
    expect(notifReport.errors).toEqual([])

    // Independent negative coverage for both flags: quick_note-only, missing conversation:state, and non-boolean values
    const baseTodos = (manifest.conversation as Record<string, Record<string, Record<string, unknown>>>).collections.todos
    for (const flag of ['emit_chat_cards', 'emit_member_notifications'] as const) {
      const expectedPath = `manifest.json#conversation.collections.todos.${flag}`

      const quickNoteOnly = {
        ...manifest,
        conversation: {
          ...manifest.conversation,
          supported_kinds: ['quick_note'],
          collections: { todos: { ...baseTodos, [flag]: true } },
        },
      }
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(quickNoteOnly))
      const qnReport = verifyMiniAppDirectory(distDir)
      expect(qnReport.ok).toBe(false)
      expect(qnReport.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'manifest_conversation_invalid', path: expectedPath }),
        ]),
      )

      const missingStatePerm = {
        ...manifest,
        permissions: [{ scope: 'conversation:mount', reason: '挂载到当前对话', required: true }],
        conversation: {
          ...manifest.conversation,
          collections: { todos: { ...baseTodos, [flag]: true } },
        },
      }
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(missingStatePerm))
      const permReport = verifyMiniAppDirectory(distDir)
      expect(permReport.ok).toBe(false)
      expect(permReport.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'manifest_conversation_permission_missing', path: expectedPath }),
        ]),
      )

      const nonBoolFlag = {
        ...manifest,
        conversation: {
          ...manifest.conversation,
          collections: { todos: { ...baseTodos, [flag]: 'yes' } },
        },
      }
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(nonBoolFlag))
      const typeReport = verifyMiniAppDirectory(distDir)
      expect(typeReport.ok).toBe(false)
      expect(typeReport.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'manifest_conversation_invalid', path: expectedPath }),
        ]),
      )
    }
  })

  it('catches all 8-domain static issues and respects inline suppression while never suppressing errors', async () => {
    const distDir = makeTempDir('arkme-8domain-static-')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '问题样例小程序',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '覆盖八大体检域静态规则的负面测试包',
        entry: 'index.html',
        icon: 'icon.png',
        display: { pull_to_refresh: true },
        ai: { required_slots: ['text.fast'] },
        permissions: [
          { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储测试数据' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒测试' },
          { scope: 'ai:complete', required: true, default_range: 'all', reason: '调用 AI 测试' },
          { scope: 'activity:write', required: false, default_range: 'all', reason: '记录活动测试' },
        ],
        activity_spec: {
          spec_version: 1,
          mode: 'semantic',
          activities: [{ kind: 'session', label: '训练' }],
        },
        allowed_external_urls: [],
      }),
    )
    writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><canvas id="c"></canvas><button>发送测试提醒</button><script type="module" src="./assets/app.js"></script></body></html>',
    )
    writeFileSync(
      path.join(distDir, 'assets/style.css'),
      '* { user-select: none; } body { background: #ffffff; color: #000000; }',
    )
    writeFileSync(
      path.join(distDir, 'assets/app.js'),
      `
      const ctx = document.getElementById('c').getContext('2d');
      localStorage.setItem('habit', '1');
      mp.ui.setBackButton({ visible: true });
      mp.ui.confirm({ title: '确认' });
      document.addEventListener('DOMContentLoaded', () => {
        mp.notification.requestPermission();
        mp.notification.schedule.upsert({ rule_key: 'r1' });
      });
      mp.activity.begin({ kind: 'session', summary: '开始' });
      mp.collection.sync({ collection: 'logs', cursor: 0 });
      mp.ai.complete({ slot: 'text.reasoning', prompt: 'hi' });
      `,
    )

    const report = await auditMiniAppDirectory(distDir, { staticOnly: true })
    const codes = new Set(report.issues.map((i) => i.code))
    expect(codes.has('mobile_placeholder_icon')).toBe(true)
    expect(codes.has('mobile_hardcoded_theme_colors')).toBe(true)
    expect(codes.has('mobile_canvas_display_recommended')).toBe(true)
    expect(codes.has('css_global_user_select_breaks_inputs')).toBe(true)
    expect(codes.has('mobile_pull_refresh_missing_stop')).toBe(true)
    expect(codes.has('mobile_back_button_missing_listener')).toBe(true)
    expect(codes.has('mobile_ui_old_host_compat')).toBe(true)
    expect(codes.has('min_bridge_version_mismatch')).toBe(true)
    expect(codes.has('activity_begin_missing_end')).toBe(true)
    expect(codes.has('notification_auto_request_on_load')).toBe(true)
    expect(codes.has('notification_debug_ui_detected')).toBe(true)
    expect(codes.has('storage_non_persistent_web_storage')).toBe(true)
    expect(codes.has('collection_sync_missing_resync')).toBe(true)
    expect(codes.has('ai_budget_error_handling_recommended')).toBe(true)
    expect(codes.has('ai_required_slots_mismatch')).toBe(true)
    expect(report.repairPrompt).toContain('问题样例小程序')

    // Inline directive suppresses non-error warnings cleanly
    writeFileSync(
      path.join(distDir, 'assets/style.css'),
      '/* arkme-audit-ignore: mobile_hardcoded_theme_colors, mobile_placeholder_icon */\n* { user-select: none; } body { background: #ffffff; color: #000000; }',
    )
    const suppressed = await auditMiniAppDirectory(distDir, { staticOnly: true })
    expect(suppressed.suppressedCodes).toEqual(['mobile_hardcoded_theme_colors', 'mobile_placeholder_icon'])
    expect(suppressed.warnings.map((w) => w.code)).not.toContain('mobile_hardcoded_theme_colors')
  })

  it('checks conversation searchable/permissions and room realtime authority/spectator rules', async () => {
    const convDir = makeTempDir('arkme-conv-audit-')
    mkdirSync(path.join(convDir, 'assets'), { recursive: true })
    writeFileSync(path.join(convDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(convDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '对话清单',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '测试对话协同体检项',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [
          { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载到对话' },
          { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '协同数据读写' },
        ],
        conversation: {
          supported_kinds: ['group'],
          collections: { items: { searchable: true, search_kind: 'item', delete_policy: 'creator_only' } },
        },
        allowed_external_urls: [],
      }),
    )
    writeFileSync(path.join(convDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="app">hi</div><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(convDir, 'assets/app.js'), 'const uid = chat_session_uid; mp.conversation.getContext(); mp.conversation.collection.delete({ collection: "items", doc_id: "1" });')

    const convAudit = await auditMiniAppDirectory(convDir, { staticOnly: true })
    const convCodes = convAudit.warnings.map((w) => w.code)
    expect(convCodes).toContain('conversation_searchable_missing_search_payload')
    expect(convCodes).toContain('conversation_permissions_unchecked')
    expect(convCodes).toContain('conversation_raw_user_id_assumed')

    const roomDir = makeTempDir('arkme-room-audit-')
    mkdirSync(path.join(roomDir, 'assets'), { recursive: true })
    writeFileSync(path.join(roomDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(roomDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '实时对战',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '测试实时房间体检项',
        entry: 'index.html',
        icon: 'icon.png',
        room: { min_seats: 2, max_seats: 4, realtime: true, allow_spectators: true },
        permissions: [
          { scope: 'room:session', required: true, default_range: 'room', reason: '加入多人房间' },
        ],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(path.join(roomDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="app">room</div><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(roomDir, 'assets/app.js'), 'mp.room.realtime.connect(); mp.room.realtime.send({ kind: "state", data: {} });')

    const roomAudit = await auditMiniAppDirectory(roomDir, { staticOnly: true })
    const roomCodes = roomAudit.warnings.map((w) => w.code)
    expect(roomCodes).toContain('room_realtime_missing_authority_guard')
    expect(roomCodes).toContain('room_spectator_guard_recommended')
  })
})

describe('Headless dual-viewport × dual-theme runtime audit & CLI/Tool integration', () => {
  it('passes clean habit-tracker blueprint and catches live overflow, dark-mode contrast, localStorage, auto-prompt & white screen', async () => {
    const bpDir = makeTempDir('arkme-bp-live-')
    writeMiniAppBlueprint(bpDir, {
      blueprint: 'habit-tracker',
      name: '习惯打卡真机体检',
      description: '验证标准蓝图在双视口双主题无头浏览器下零溢出零报错',
      version: '1.0.0',
    })
    writeFileSync(path.join(bpDir, 'icon.png'), VALID_128_PNG_HEADER)

    const cleanAudit = await auditMiniAppDirectory(bpDir, { settleMs: 300 })
    expect(cleanAudit.ok).toBe(true)
    if (cleanAudit.runtime.status !== 'skipped') {
      expect(cleanAudit.runtime.passes).toHaveLength(4)
      expect(cleanAudit.runtime.passes.map((p) => `${p.viewport}/${p.theme}`)).toEqual([
        '375x667/light',
        '375x667/dark',
        '390x844/light',
        '390x844/dark',
      ])
      expect(cleanAudit.warnings.map((w) => w.code)).not.toContain('runtime_horizontal_overflow')
      expect(cleanAudit.errors).toEqual([])
      expect(cleanAudit.score).toBeGreaterThanOrEqual(90)
    }

    // Delayed async first paint (renders at 750ms > 300ms settleMs) MUST pass via 2.5s white-screen confirmation!
    const delayedDir = makeTempDir('arkme-delayed-live-')
    mkdirSync(path.join(delayedDir, 'assets'), { recursive: true })
    writeFileSync(path.join(delayedDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(delayedDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '延迟首屏',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证 750ms 后异步渲染不误判白屏',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(path.join(delayedDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(delayedDir, 'assets/app.js'), 'setTimeout(() => { document.getElementById("root").textContent = "异步内容已就绪"; }, 750);')
    const delayedAudit = await auditMiniAppDirectory(delayedDir, {
      settleMs: 300,
      whiteScreenConfirmMs: 2500,
      viewports: [{ name: '390x844', width: 390, height: 844, theme: 'light' }],
    })
    expect(delayedAudit.ok).toBe(true)
    expect(delayedAudit.errors).toEqual([])

    // Broken novice app with real horizontal overflow + dark-mode broken contrast + localStorage + auto notification prompt + tiny button + small input
    const badDir = makeTempDir('arkme-bad-live-')
    mkdirSync(path.join(badDir, 'assets'), { recursive: true })
    writeFileSync(path.join(badDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(badDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '反面教材',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '用于验证真实无头浏览器捕获横溢、深色反差与违规调用',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [
          { scope: 'notification:send', required: false, default_range: 'all', reason: '测试通知自动弹窗捕获' },
        ],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(
      path.join(badDir, 'index.html'),
      `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="./assets/app.css"></head><body>
        <div class="wide-banner">这是一个故意超宽导致竖屏左右晃动的横幅元素</div>
        <p class="dark-trap">深色模式看不清的黑字</p>
        <input class="tiny-input" type="text" value="abc" />
        <button class="tiny-btn">x</button>
        <script type="module" src="./assets/app.js"></script>
      </body></html>`,
    )
    writeFileSync(
      path.join(badDir, 'assets/app.css'),
      `body { margin: 0; background: var(--arkme-page); }
       .wide-banner { width: 520px; height: 40px; }
       .dark-trap { color: #111317; }
       .tiny-input { font-size: 12px; }
       .tiny-btn { width: 22px; height: 22px; padding: 0; }`,
    )
    writeFileSync(
      path.join(badDir, 'assets/app.js'),
      `localStorage.setItem('bad_key', '1');
       window.mp.notification.requestPermission();`,
    )

    const badAudit = await auditMiniAppDirectory(badDir, { settleMs: 300 })
    if (badAudit.runtime.status !== 'skipped') {
      const codes = new Set(badAudit.issues.map((i) => i.code))
      expect(codes.has('runtime_horizontal_overflow')).toBe(true)
      expect(codes.has('runtime_contrast_broken')).toBe(true)
      expect(codes.has('runtime_small_input_font')).toBe(true)
      expect(codes.has('runtime_small_touch_target')).toBe(true)
      expect(codes.has('runtime_local_storage_write')).toBe(true)
      expect(codes.has('runtime_notification_auto_prompt')).toBe(true)
    }

    // Blank white-screen bundle must fail with ok: false (error)
    const blankDir = makeTempDir('arkme-blank-live-')
    mkdirSync(path.join(blankDir, 'assets'), { recursive: true })
    writeFileSync(path.join(blankDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(blankDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '白屏测试',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证无头运行期白屏拦截',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(path.join(blankDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(blankDir, 'assets/app.js'), 'export const empty = true;')

    const blankAudit = await auditMiniAppDirectory(blankDir, {
      settleMs: 200,
      whiteScreenConfirmMs: 600,
      viewports: [{ name: '390x844', width: 390, height: 844, theme: 'light' }],
    })
    if (blankAudit.runtime.status !== 'skipped') {
      expect(blankAudit.ok).toBe(false)
      expect(blankAudit.errors.map((e) => e.code)).toContain('runtime_white_screen')
    }
  }, 45_000)

  it('runs jotmo-miniapp audit CLI and arkme_miniapp_audit DSH tool with --fix and --json', async () => {
    const workspace = makeTempDir('arkme-tool-audit-ws-')
    const distDir = path.join(workspace, 'miniapps', 'demo')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '工具测试',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证 CLI 与 DSH Agent 工具链自动体检',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><head></head><body><h1>Hello</h1><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(distDir, 'assets/app.js'), 'console.log("ok");')

    const out: string[] = []
    const err: string[] = []
    const exitCode = await runCli(['audit', distDir, '--fix', '--static-only', '--json'], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      cwd: () => workspace,
    })
    expect(exitCode).toBe(0)
    expect(err).toEqual([])
    const cliPayload = JSON.parse(out.join('\n'))
    expect(cliPayload.ok).toBe(true)
    expect(cliPayload.applied_fixes).toContain('mobile_viewport_missing:index.html')

    const registeredTools = new Map<string, { execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string> }>()
    const fakeCtx = {
      systemPrompt: { section: vi.fn() },
      tools: { register: (t: { name: string; execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string> }) => registeredTools.set(t.name, t) },
    }
    registerArkmeMiniAppTools(fakeCtx as never, vi.fn() as never, 'business')
    const toolOut = JSON.parse(await registeredTools.get('arkme_miniapp_audit')!.execute(
      { dist_dir: 'miniapps/demo', static_only: true },
      { agent: { session: { header: { cwd: workspace } } } },
    ))
    expect(toolOut.ok).toBe(true)
    expect(toolOut.score).toBeGreaterThanOrEqual(85)
    expect(typeof toolOut.repair_prompt).toBe('string')
  })
})

describe('DSH Desktop Player live Health Audit drawer UI', () => {
  it('renders viewport/theme controls, ingests live iframe audit snapshot, and triggers Arko prefill', async () => {
    const showArkoSpy = vi.spyOn(arkmeUi, 'showArkoWithPrefill').mockImplementation(() => {})
    const onClose = vi.fn()
    const session: DesktopMiniAppSessionSummary = {
      sessionId: 'sess_audit_ui_1',
      sourceKind: 'local',
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      name: '习惯打卡',
      description: '每日习惯追踪',
      version: '1.2.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_audit_ui_1/index.html',
      storageSchemaVersion: 1,
      grantsConfirmed: true,
      grantedPermissions: [],
      permissions: [],
      staticAuditIssues: [
        {
          severity: 'warning',
          domain: 'storage_sync',
          code: 'storage_non_persistent_web_storage',
          source: 'static',
          path: 'assets/app.js',
          message: '检测到 localStorage 写入',
        },
      ],
      createdAt: Date.now(),
    }

    const summary = buildLivePlayerAuditSummary({
      session,
      snapshot: {
        viewportWidth: 390,
        viewportHeight: 844,
        themeMode: 'dark',
        whiteScreen: false,
        rootTextChars: 42,
        mediaCount: 0,
        documentScrollWidth: 418,
        documentClientWidth: 390,
        horizontalOverflowPx: 28,
        overflowNodes: [{ selector: 'div.week-bar', tag: 'div', overflowPx: 28, width: 418 }],
        smallTouchTargets: [],
        smallInputFonts: [],
        lowContrastNodes: [],
        duplicateNavbar: { detected: false },
        capturedAt: Date.now(),
      },
      runtimeEvents: [],
      diagEntries: [],
      viewportPreset: '390',
      themeMode: 'dark',
    })
    expect(summary.warnings.map((w) => w.code)).toContain('runtime_horizontal_overflow')
    expect(summary.warnings.map((w) => w.code)).toContain('storage_non_persistent_web_storage')
    expect(summary.repairPrompt).toContain('div.week-bar')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={onClose} />)
      })

      // Switch viewport preset to 375 SE and theme to dark
      const vpBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-viewport-btn="375"]')
      expect(vpBtn).not.toBeNull()
      await act(async () => { vpBtn!.click() })
      expect(document.querySelector('[data-miniapp-player="desktop"]')?.getAttribute('data-miniapp-viewport-preset')).toBe('375')

      const darkBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-theme-btn="dark"]')
      expect(darkBtn).not.toBeNull()
      await act(async () => { darkBtn!.click() })
      expect(document.querySelector('[data-miniapp-player="desktop"]')?.getAttribute('data-miniapp-theme-mode')).toBe('dark')

      // Expand Health Audit tab and click "一键让 Arko 修"
      const auditTab = document.querySelector<HTMLButtonElement>('[data-miniapp-drawer-tab="audit"]')
      expect(auditTab).not.toBeNull()
      await act(async () => { auditTab!.click() })
      expect(document.querySelector('[data-miniapp-audit-panel="true"]')).not.toBeNull()
      expect(document.querySelector('[data-miniapp-highlight-overflow="true"]')).not.toBeNull()

      const repairBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-audit-repair="true"]')
      expect(repairBtn).not.toBeNull()
      await act(async () => { repairBtn!.click() })
      expect(showArkoSpy).toHaveBeenCalledTimes(1)
      expect(showArkoSpy.mock.calls[0]?.[0]).toContain('习惯打卡')
      expect(showArkoSpy.mock.calls[0]?.[0]).toContain('<<<UNTRUSTED_MINIAPP_AUDIT_DATA>>>')
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('drops forged/malformed iframe snapshots and stale requestId responses without crashing', async () => {
    const session: DesktopMiniAppSessionSummary = {
      sessionId: 'sess_forged_1',
      sourceKind: 'local',
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      name: '安全边界测试',
      description: '验证畸形快照与过期请求丢弃',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_forged_1/index.html',
      storageSchemaVersion: 1,
      grantsConfirmed: true,
      grantedPermissions: [],
      permissions: [],
      createdAt: Date.now(),
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
      })
      const iframe = document.querySelector('iframe')!
      // Malformed snapshot (missing arrays, null fields) & wrong requestId must NOT throw
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe.contentWindow,
          data: {
            __arkme_miniapp_audit_result__: true,
            sessionId: 'sess_forged_1',
            requestId: 99999,
            snapshot: { whiteScreen: true, overflowNodes: null, smallInputFonts: 'bad' },
          },
        }))
      })
      const tabText = document.querySelector('[data-miniapp-drawer-tab="audit"]')?.textContent ?? ''
      expect(tabText).toContain('100/100')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('detects duplicate secondary-page back bars statically & at runtime while honoring exemptions and bundled arkme-ui.js', async () => {
    // 1) Skill & template guidance parity + scaffold nav helper
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('data-arkme-allow-inline-back')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('setBackButton')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('data-arkme-allow-inline-back')
    expect(ARKME_MINIAPP_SKILL_MD).toContain('createMiniAppNav')

    const tplDir = makeTempDir('arkme-tpl-nav-')
    writeMiniAppTemplateProject(tplDir, { name: '二级页模板', description: '验证导航助手' })
    const navSrc = readFileSync(path.join(tplDir, 'src/sdk/nav.ts'), 'utf8')
    expect(navSrc).toContain('export function createMiniAppNav')
    expect(navSrc).toContain('uiSetBackButton')
    expect(navSrc).toContain('uiSetTitle')

    // 2) Static validator catches duplicate secondary back bar (and ignores bundled arkme-ui.js / opt-out / immersive)
    const makeApp = (appJs: string, css = '', display?: Record<string, unknown>, includeArkmeUI = false) => {
      const dir = makeTempDir('arkme-dup-back-')
      mkdirSync(path.join(dir, 'assets'), { recursive: true })
      writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '记事详情',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证二级页返回栏检测',
        entry: 'index.html',
        icon: 'icon.png',
        ...(display ? { display } : {}),
        permissions: [],
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="app"></div><script type="module" src="./assets/app.js"></script></body></html>')
      if (css) writeFileSync(path.join(dir, 'assets/style.css'), css)
      if (includeArkmeUI) {
        writeFileSync(path.join(dir, 'assets/arkme-ui.js'), "var back = document.createElement('button'); back.textContent = '‹ 返回'; window.mp.ui.setBackButton({ visible: true });")
      }
      writeFileSync(path.join(dir, 'assets/app.js'), appJs)
      return verifyMiniAppDirectory(dir)
    }

    const badReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<div class="todo-subnav"><button>← 返回列表</button><h1>详情</h1></div>';
    `)
    expect(badReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const stickyCssReport = makeApp(
      `const html = '<div class="detail-header"><button>‹ 返回</button></div>';`,
      `.detail-header { position: sticky; top: 0; height: 48px; }`,
    )
    expect(stickyCssReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const optOutReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<div class="todo-subnav" data-arkme-allow-inline-back><button>← 返回列表</button></div>';
    `)
    expect(optOutReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    // F4: Single opt-out element in the same file MUST NOT silence another un-exempt back bar
    const sameFileMixedReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const wizard = '<div class="wizard-nav" data-arkme-allow-inline-back="wizard"><button>‹ 上一步</button></div>';
      const detail = '<div class="todo-subnav"><button>← 返回列表</button></div>';
    `)
    expect(sameFileMixedReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    // F4: Cross-file opt-out in one file MUST NOT disable check in another file
    const crossFileDir = makeTempDir('arkme-dup-back-cross-')
    mkdirSync(path.join(crossFileDir, 'assets'), { recursive: true })
    writeFileSync(path.join(crossFileDir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(path.join(crossFileDir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '跨文件混排测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '跨文件豁免隔离',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(crossFileDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="wizard" data-arkme-allow-inline-back="wizard"><button>‹ 上一步</button></div><script src="./assets/detail.js"></script></body></html>')
    writeFileSync(path.join(crossFileDir, 'assets/detail.js'), `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const view = '<div class="todo-subnav"><button>← 返回列表</button></div>';
    `)
    const crossFileReport = verifyMiniAppDirectory(crossFileDir)
    const crossWarn = crossFileReport.warnings.find((w) => w.code === 'mobile_duplicate_back_bar')
    expect(crossWarn).toBeDefined()
    expect(crossWarn?.path).toBe('assets/detail.js')

    // F4: Imperative DOM opt-out scopes strictly to its own block (official legacy-fallback passes, un-exempt sibling fails)
    const imperativeCleanReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      function syncFallback(show) {
        if (show) {
          var nav = document.createElement('div');
          nav.className = 'todo-subnav';
          nav.setAttribute('data-arkme-allow-inline-back', 'legacy-fallback');
          var btn = document.createElement('button');
          btn.textContent = '‹ 返回全部待办';
          nav.appendChild(btn);
        }
      }
    `)
    expect(imperativeCleanReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const imperativeMixedReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      function syncFallback() {
        var nav = document.createElement('div');
        nav.className = 'todo-subnav';
        nav.setAttribute('data-arkme-allow-inline-back', 'legacy-fallback');
        nav.textContent = '‹ 返回全部待办';
      }
      function renderDetail() {
        return '<div class="detail-header"><button>← 返回列表</button></div>';
      }
    `)
    expect(imperativeMixedReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    // R2-F2: Arrow + "返回顶部" / "Back to top" must NOT trigger static warning, while coexisting real back button still triggers
    const returnToTopStaticReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<header class="page-header"><button>← 返回顶部</button><button>← Back to top</button></header>';
    `)
    expect(returnToTopStaticReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const returnToTopMixedStaticReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<header class="page-header"><button>← 返回顶部</button><button>← 返回列表</button></header>';
    `)
    expect(returnToTopMixedStaticReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    // R2-F4: Local dialog/modal and provably desktop-only breadcrumb are exempted statically without silencing sibling violations
    const dialogOnlyReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<div role="dialog"><header><button>← 返回</button></header></div>';
    `)
    expect(dialogOnlyReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const dialogPlusBadBarReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<div role="dialog"><header><button>← 返回</button></header></div><div class="todo-subnav"><button>← 返回列表</button></div>';
    `)
    expect(dialogPlusBadBarReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const desktopOnlyBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="desktop-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a></nav>';
      `,
      `.desktop-breadcrumb { display: none; } @media (min-width: 768px) { .desktop-breadcrumb { display: flex; } }`,
    )
    expect(desktopOnlyBreadcrumbReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const alwaysVisibleBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="mobile-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a></nav>';
      `,
      `.mobile-breadcrumb { display: flex; }`,
    )
    expect(alwaysVisibleBreadcrumbReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    // R3-F3: Native <dialog> element without class/role is exempted statically, while sibling violation outside dialog is caught
    const nativeDialogOnlyReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<dialog hidden><header><button>← 返回</button></header></dialog>';
    `)
    expect(nativeDialogOnlyReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const nativeDialogPlusBadReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<dialog><header><button>← 返回</button></header></dialog><div class="todo-subnav"><button>← 返回列表</button></div>';
    `)
    expect(nativeDialogPlusBadReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    // R3-F5: Child-only hide, print media hide, and ultra-narrow (<430px) hide must NOT exempt mobile breadcrumb
    const childHiddenBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="mobile-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a><span class="separator">/</span></nav>';
      `,
      `.mobile-breadcrumb .separator { display: none; }`,
    )
    expect(childHiddenBreadcrumbReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const printHiddenBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="mobile-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a></nav>';
      `,
      `@media print { .mobile-breadcrumb { display: none; } }`,
    )
    expect(printHiddenBreadcrumbReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const narrowOnlyHiddenBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="mobile-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a></nav>';
      `,
      `@media (max-width: 320px) { .mobile-breadcrumb { display: none; } }`,
    )
    expect(narrowOnlyHiddenBreadcrumbReport.warnings.map((w) => w.code)).toContain('mobile_duplicate_back_bar')

    const max767HiddenBreadcrumbReport = makeApp(
      `
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<nav class="desktop-breadcrumb" aria-label="breadcrumb"><a href="#">‹ 返回列表</a></nav>';
      `,
      `@media (max-width: 767px) { .desktop-breadcrumb { display: none; } }`,
    )
    expect(max767HiddenBreadcrumbReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const cleanReport = makeApp(`
      mp.ui.setTitle({ title: '详情' });
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<section class="card"><h1>核心内容</h1></section>';
    `, '', { ui_kit: 'arkme-v1' }, true)
    expect(cleanReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    const immersiveReport = makeApp(`
      mp.ui.setBackButton({ visible: true });
      mp.onEvent('nav.back', () => {});
      const html = '<div class="top-back"><button>← 返回</button></div>';
    `, '', { immersive: true })
    expect(immersiveReport.warnings.map((w) => w.code)).not.toContain('mobile_duplicate_back_bar')

    // 3) Runtime DOM probe catches visible secondary back bar & hidden [data-view] back bar, and respects exemptions
    const evalFn = new Function(`return ${buildLiveDomAuditEvaluatorSource()}`)() as (opts: Record<string, unknown>) => Record<string, unknown>
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    try {
      // Hidden secondary view with .subnav back bar
      stage.innerHTML = '<div data-view="home"><main>首页</main></div><div data-view="detail" hidden><div class="todo-subnav"><button type="button">← 返回列表</button></div><p>正文</p></div>'
      const hiddenSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(hiddenSnap?.duplicateBackBar?.detected).toBe(true)
      expect(hiddenSnap?.duplicateBackBar?.source).toBe('hidden_view')

      // Opt-out via data-arkme-allow-inline-back suppresses detection
      stage.innerHTML = '<div data-view="detail" hidden><div class="todo-subnav" data-arkme-allow-inline-back><button type="button">← 返回列表</button></div></div>'
      const optOutSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(optOutSnap?.duplicateBackBar?.detected).toBe(false)

      // Modal dialog (role="dialog" and native <dialog>) & "返回顶部" must NOT be flagged
      stage.innerHTML = '<div data-view="detail" hidden><div role="dialog"><header><button type="button">← 返回</button></header></div></div><dialog hidden><header><button type="button">← 返回</button></header></dialog><div data-view="other" hidden><div class="page-header"><button type="button">返回顶部</button></div></div>'
      const exemptSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(exemptSnap?.duplicateBackBar?.detected).toBe(false)

      // F1 & F6: Visible top bar (390x44) with SVG filter buttons, "返回顶部", or hidden back control must NOT false-positive
      const mockRect = (el: Element | null, rect: Partial<DOMRect>) => {
        if (!el) return
        Object.defineProperty(el, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            top: 0,
            left: 0,
            right: 390,
            bottom: 44,
            width: 390,
            height: 44,
            x: 0,
            y: 0,
            toJSON: () => ({}),
            ...rect,
          }),
        })
      }
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 390 })
      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 })

      // F1: SVG filter button "全部" / "列表" / "首页" & SVG "返回顶部" must NOT trigger
      stage.innerHTML = '<header class="filter-bar"><button id="f-all" type="button"><svg width="14" height="14"></svg>全部</button><button id="f-list" type="button"><svg width="14" height="14"></svg>列表</button><button id="f-top" type="button"><svg width="14" height="14"></svg>返回顶部</button></header>'
      mockRect(stage.querySelector('header'), { top: 0, width: 390, height: 44 })
      mockRect(stage.querySelector('#f-all'), { top: 4, width: 72, height: 36 })
      mockRect(stage.querySelector('#f-list'), { top: 4, left: 80, width: 72, height: 36 })
      mockRect(stage.querySelector('#f-top'), { top: 4, left: 160, width: 96, height: 36 })
      const svgFilterSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(svgFilterSnap?.duplicateBackBar?.detected).toBe(false)

      // F1: Real SVG back button ("返回" or aria-label="返回") MUST still trigger
      stage.innerHTML = '<header class="sub-header"><button id="real-back" type="button"><svg width="14" height="14"></svg>返回</button></header>'
      mockRect(stage.querySelector('header'), { top: 0, width: 390, height: 44 })
      mockRect(stage.querySelector('#real-back'), { top: 4, width: 72, height: 36 })
      const svgBackSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: true }))
      expect(svgBackSnap?.duplicateBackBar?.detected).toBe(true)
      expect(svgBackSnap?.duplicateBackBar?.source).toBe('visible')

      // R2-F3: Icon-only aria-label="返回" back bars (no visible text nodes) MUST trigger in both visible & hidden_view paths, while non-back icon buttons do not
      stage.innerHTML = '<header class="icon-back-bar"><button id="icon-back" type="button" aria-label="返回"><svg width="14" height="14"></svg></button></header>'
      mockRect(stage.querySelector('header'), { top: 0, width: 390, height: 44 })
      mockRect(stage.querySelector('#icon-back'), { top: 4, width: 40, height: 36 })
      const visibleIconBackSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: true }))
      expect(visibleIconBackSnap?.duplicateBackBar?.detected).toBe(true)
      expect(visibleIconBackSnap?.duplicateBackBar?.source).toBe('visible')
      expect(visibleIconBackSnap?.duplicateBackBar?.text).toBe('返回')

      stage.innerHTML = '<div data-view="detail" hidden><header><button type="button" aria-label="返回"><svg width="14" height="14"></svg></button></header></div>'
      const hiddenIconBackSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(hiddenIconBackSnap?.duplicateBackBar?.detected).toBe(true)
      expect(hiddenIconBackSnap?.duplicateBackBar?.source).toBe('hidden_view')
      expect(hiddenIconBackSnap?.duplicateBackBar?.text).toBe('返回')

      stage.innerHTML = '<header class="icon-filter-bar"><button id="icon-filter" type="button" aria-label="筛选"><svg width="14" height="14"></svg></button></header>'
      mockRect(stage.querySelector('header'), { top: 0, width: 390, height: 44 })
      mockRect(stage.querySelector('#icon-filter'), { top: 4, width: 40, height: 36 })
      const nonBackIconSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: true }))
      expect(nonBackIconSnap?.duplicateBackBar?.detected).toBe(false)

      // F6: Visible header containing a hidden back button + visible search content must NOT trigger source:visible
      stage.innerHTML = '<header class="top-bar"><button id="hid-back" type="button" style="display:none">返回列表</button><input id="q" placeholder="搜索" /></header>'
      mockRect(stage.querySelector('header'), { top: 0, width: 390, height: 48 })
      mockRect(stage.querySelector('#hid-back'), { top: 0, width: 0, height: 0 })
      const hiddenCtrlInVisibleHeaderSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: true }))
      expect(hiddenCtrlInVisibleHeaderSnap?.duplicateBackBar?.detected).toBe(false)

      // F6: Responsive desktop-only hidden back button inside hidden [data-view] must NOT trigger
      stage.innerHTML = '<div data-view="detail" hidden><div class="detail-header"><button class="desktop-only" style="display:none" type="button">← 返回列表</button><span>详情</span></div></div>'
      const hiddenRespCtrlSnap = sanitizeLiveDomAuditSnapshot(evalFn({ appName: '记事详情', themeMode: 'light', backButtonVisible: false }))
      expect(hiddenRespCtrlSnap?.duplicateBackBar?.detected).toBe(false)
    } finally {
      stage.remove()
    }

    // 4) Player live audit summary maps duplicateBackBar to runtime_duplicate_backbar warning
    const summary = buildLivePlayerAuditSummary({
      session: {
        sessionId: 'sess_dup_back',
        sourceKind: 'local',
        extensionId: 'mp-0123456789abcdef0123456789abcdef',
        name: '记事详情',
        description: '验证二级页重复返回提示',
        version: '1.0.0',
        entry: 'index.html',
        previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_dup_back/index.html',
        storageSchemaVersion: 1,
        grantsConfirmed: true,
        grantedPermissions: [],
        permissions: [],
        createdAt: Date.now(),
      },
      snapshot: {
        viewportWidth: 390,
        viewportHeight: 844,
        themeMode: 'light',
        whiteScreen: false,
        rootTextChars: 30,
        mediaCount: 0,
        documentScrollWidth: 390,
        documentClientWidth: 390,
        horizontalOverflowPx: 0,
        overflowNodes: [],
        smallTouchTargets: [],
        smallInputFonts: [],
        lowContrastNodes: [],
        duplicateNavbar: { detected: false },
        duplicateBackBar: { detected: true, source: 'visible', selector: 'div.todo-subnav', text: '← 返回列表' },
        capturedAt: Date.now(),
      },
      runtimeEvents: [],
      diagEntries: [],
      viewportPreset: '390',
      themeMode: 'light',
    })
    expect(summary.warnings.map((w) => w.code)).toContain('runtime_duplicate_backbar')
  })

  it('executes scaffold createMiniAppNav across native, arkmeUI legacy fallback, unavailable callback, dispose, and preview mock bridge (F3)', async () => {
    const tplDir = makeTempDir('arkme-tpl-nav-exec-')
    writeMiniAppTemplateProject(tplDir, { name: '导航运行时验证', description: '验证 createMiniAppNav 与 preview mock' })
    const navTs = readFileSync(path.join(tplDir, 'src/sdk/nav.ts'), 'utf8')
    const transpiled = ts.transpileModule(navTs, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText

    const loadNavModule = (mpMock: {
      uiSetTitle: (p: { title: string }) => Promise<unknown>
      uiSetBackButton: (p: { visible: boolean }) => Promise<unknown>
      onHostEvent: (ev: string, fn: () => void) => () => void
    }) => {
      const mod: { exports: Record<string, unknown> } = { exports: {} }
      const fn = new Function('require', 'exports', 'module', transpiled)
      fn((id: string) => {
        if (id === './mp') return mpMock
        throw new Error(`Unexpected import: ${id}`)
      }, mod.exports, mod)
      return mod.exports as {
        createMiniAppNav: <T = unknown>(
          root: { id: string; title: string; state?: T },
          onChange: (entry: { id: string; title: string; state?: T }, depth: number) => void,
          options?: {
            uiKit?: { setBackButton?: (p: { visible: boolean }) => Promise<unknown>; onBack?: (fn: () => void) => (() => void) | void } | null
            onBackUnavailable?: (unavailable: boolean) => void
          },
        ) => {
          current: () => { id: string; title: string; state?: T }
          depth: () => number
          push: (entry: { id: string; title: string; state?: T }) => void
          pop: () => boolean
          dispose: () => void
        }
      }
    }

    // 1) Native host mode (no arkmeUI): push/pop & nav.back & dispose
    const titles: string[] = []
    const backVisibles: boolean[] = []
    const hostBackListeners = new Set<() => void>()
    const { createMiniAppNav } = loadNavModule({
      uiSetTitle: async (p) => { titles.push(p.title); return p },
      uiSetBackButton: async (p) => { backVisibles.push(p.visible); return p },
      onHostEvent: (ev, cb) => {
        if (ev === 'nav.back') hostBackListeners.add(cb)
        return () => { hostBackListeners.delete(cb) }
      },
    })
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    }
    const seenIds: string[] = []
    const nav1 = createMiniAppNav({ id: 'home', title: '首页' }, (entry) => seenIds.push(entry.id), { uiKit: null })
    await flushMicrotasks()
    nav1.push({ id: 'detail', title: '详情' })
    await flushMicrotasks()
    expect(nav1.depth()).toBe(2)
    expect(titles).toEqual(['首页', '详情'])
    expect(backVisibles).toEqual([false, true])
    for (const cb of [...hostBackListeners]) cb()
    await flushMicrotasks()
    expect(nav1.depth()).toBe(1)
    expect(titles).toEqual(['首页', '详情', '首页'])
    expect(backVisibles).toEqual([false, true, false])
    nav1.push({ id: 'detail-2', title: '详情2' })
    await flushMicrotasks()
    nav1.dispose()
    await flushMicrotasks()
    expect(hostBackListeners.size).toBe(0)
    // R3-F4: dispose() on secondary page must hide host back button
    expect(backVisibles[backVisibles.length - 1]).toBe(false)
    for (const cb of [...hostBackListeners]) cb()
    expect(nav1.depth()).toBe(2)

    // 2) Legacy host without arkmeUI: method_not_found triggers onBackUnavailable(true) and clears on pop
    const unavailableEvents: boolean[] = []
    const { createMiniAppNav: createLegacyNav } = loadNavModule({
      uiSetTitle: async (p) => p,
      uiSetBackButton: async () => { throw Object.assign(new Error('unsupported'), { code: 'method_not_found' }) },
      onHostEvent: () => () => undefined,
    })
    const navLegacy = createLegacyNav(
      { id: 'home', title: '首页' },
      () => undefined,
      { uiKit: null, onBackUnavailable: (v) => unavailableEvents.push(v) },
    )
    navLegacy.push({ id: 'detail', title: '详情' })
    await flushMicrotasks()
    expect(unavailableEvents).toContain(true)
    navLegacy.pop()
    await flushMicrotasks()
    expect(unavailableEvents[unavailableEvents.length - 1]).toBe(false)
    navLegacy.dispose()
    await flushMicrotasks()

    // 3) arkmeUI paired mode: uses arkmeUI.setBackButton + arkmeUI.onBack ONLY (never double-subscribes nav.back)
    let rawBackCalls = 0
    let rawEventSubscriptions = 0
    const arkmeBackCalls: boolean[] = []
    const arkmeListeners = new Set<() => void>()
    const { createMiniAppNav: createKitNav } = loadNavModule({
      uiSetTitle: async (p) => p,
      uiSetBackButton: async (p) => { rawBackCalls += 1; return p },
      onHostEvent: () => { rawEventSubscriptions += 1; return () => undefined },
    })
    const navKit = createKitNav(
      { id: 'home', title: '首页' },
      () => undefined,
      {
        uiKit: {
          setBackButton: async (p) => { arkmeBackCalls.push(p.visible); return p },
          onBack: (fn) => { arkmeListeners.add(fn); return () => { arkmeListeners.delete(fn) } },
        },
      },
    )
    navKit.push({ id: 'step1', title: '一级详情' })
    await flushMicrotasks()
    navKit.push({ id: 'step2', title: '二级详情' })
    await flushMicrotasks()
    expect(rawBackCalls).toBe(0)
    expect(rawEventSubscriptions).toBe(0)
    expect(arkmeBackCalls).toEqual([false, true, true])
    // Triggering fallback button pops exactly ONCE (depth 3 -> 2, not 3 -> 1)
    for (const fn of [...arkmeListeners]) fn()
    await flushMicrotasks()
    expect(navKit.depth()).toBe(2)
    navKit.dispose()
    await flushMicrotasks()
    expect(arkmeListeners.size).toBe(0)
    expect(arkmeBackCalls[arkmeBackCalls.length - 1]).toBe(false)

    // 4) scripts/preview-webkit.mjs handleMockBridgeMessage supports mp.ui.setTitle and mp.ui.setBackButton
    const previewSrc = readFileSync(path.join(tplDir, 'scripts/preview-webkit.mjs'), 'utf8')
    const fnMatch = previewSrc.match(/const storage = new Map[\s\S]*?function handleMockBridgeMessage\(raw\) \{[\s\S]*?\n\}/)
    expect(fnMatch).not.toBeNull()
    const sandbox = { scenario: 'default' }
    const handleMockBridgeMessage = vm.runInNewContext(`${fnMatch![0]}; handleMockBridgeMessage`, sandbox) as (raw: string) => string
    const titleRes = JSON.parse(handleMockBridgeMessage(JSON.stringify({ id: 'r1', method: 'mp.ui.setTitle', params: { title: '详情页' } })))
    expect(titleRes.result.ok).toBe(true)
    expect(titleRes.result.data.title).toBe('详情页')
    const backRes = JSON.parse(handleMockBridgeMessage(JSON.stringify({ id: 'r2', method: 'mp.ui.setBackButton', params: { visible: true } })))
    expect(backRes.result.ok).toBe(true)
    expect(backRes.result.data.visible).toBe(true)

    // 5) R2-F1: Real generated main.tsx + mp.ts + nav.ts + real ARKME_UI_SCRIPT integration on modern & legacy hosts
    const runRealScaffoldIntegration = async (mode: 'modern' | 'legacy') => {
      const prevMp = (window as unknown as Record<string, unknown>).mp
      const prevArkmeUI = (window as unknown as Record<string, unknown>).arkmeUI
      const appMount = document.createElement('div')
      appMount.id = 'app'
      document.body.appendChild(appMount)
      const nativeTitles: string[] = []
      const nativeBackCalls: boolean[] = []
      const navBackHandlers = new Set<(payload: unknown) => void>()
      try {
        ;(window as unknown as Record<string, unknown>).mp = {
          ui: {
            setTitle: async (p: { title: string }) => { nativeTitles.push(p.title); return { title: p.title } },
            setBackButton: async (p: { visible: boolean }) => {
              nativeBackCalls.push(p.visible)
              if (mode === 'legacy') throw Object.assign(new Error('unsupported'), { code: 'method_not_found' })
              return { visible: p.visible }
            },
          },
          onEvent: (ev: string, fn: (payload: unknown) => void) => {
            if (ev === 'nav.back') navBackHandlers.add(fn)
            return () => { navBackHandlers.delete(fn) }
          },
        }
        delete (window as unknown as Record<string, unknown>).arkmeUI
        new Function(ARKME_UI_SCRIPT)()

        const mpTs = readFileSync(path.join(tplDir, 'src/sdk/mp.ts'), 'utf8')
        const mainTsx = readFileSync(path.join(tplDir, 'src/main.tsx'), 'utf8')
        const compileCjs = (src: string, jsx = false) => ts.transpileModule(src, {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            ...(jsx ? { jsx: ts.JsxEmit.ReactJSX, jsxImportSource: 'preact' } : {}),
          },
        }).outputText

        const mpMod: { exports: Record<string, unknown> } = { exports: {} }
        new Function('require', 'exports', 'module', compileCjs(mpTs))(() => { throw new Error('unexpected') }, mpMod.exports, mpMod)

        // Execute generated main.tsx setup with stubbed preact/theme so window.mp merge runs verbatim
        const mainMod: { exports: Record<string, unknown> } = { exports: {} }
        new Function('require', 'exports', 'module', compileCjs(mainTsx, true))((id: string) => {
          if (id === './sdk/mp') return mpMod.exports
          if (id === 'preact') return { render: () => undefined, h: () => null }
          if (id === 'preact/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: () => null }
          if (id === 'preact/hooks') return { useEffect: () => undefined, useState: (v: unknown) => [v, () => undefined] }
          if (id === './styles/theme.css') return {}
          throw new Error(`Unexpected main.tsx import: ${id}`)
        }, mainMod.exports, mainMod)

        const navMod: { exports: Record<string, unknown> } = { exports: {} }
        new Function('require', 'exports', 'module', transpiled)((id: string) => {
          if (id === './mp') return mpMod.exports
          throw new Error(`Unexpected nav.ts import: ${id}`)
        }, navMod.exports, navMod)

        const createNav = navMod.exports.createMiniAppNav as typeof createMiniAppNav
        const nav = createNav({ id: 'home', title: '首页' }, () => undefined)
        await flushMicrotasks()
        nav.push({ id: 'detail', title: '详情页' })
        await flushMicrotasks()

        expect(nativeTitles).toEqual(['首页', '详情页'])
        expect(nativeBackCalls).toEqual([false, true])

        const fallbackBtn = appMount.querySelector('button.arkme-button') as HTMLButtonElement | null
        if (mode === 'modern') {
          expect(fallbackBtn).toBeNull()
          expect(navBackHandlers.size).toBe(1)
          for (const h of [...navBackHandlers]) h({ source: 'button' })
          await flushMicrotasks()
          expect(nav.depth()).toBe(1)
          expect(nativeTitles).toEqual(['首页', '详情页', '首页'])
          expect(nativeBackCalls).toEqual([false, true, false])
        } else {
          expect(fallbackBtn).not.toBeNull()
          fallbackBtn!.click()
          await flushMicrotasks()
          expect(nav.depth()).toBe(1)
          expect(appMount.querySelector('button.arkme-button')).toBeNull()
        }
        nav.dispose()
        await flushMicrotasks()
      } finally {
        appMount.remove()
        if (prevMp === undefined) delete (window as unknown as Record<string, unknown>).mp
        else (window as unknown as Record<string, unknown>).mp = prevMp
        if (prevArkmeUI === undefined) delete (window as unknown as Record<string, unknown>).arkmeUI
        else (window as unknown as Record<string, unknown>).arkmeUI = prevArkmeUI
      }
    }
    await runRealScaffoldIntegration('modern')
    await runRealScaffoldIntegration('legacy')

    // 6) R3-F2 & R3-F4: Serialized/coalesced UI Kit sync prevents out-of-order legacy fallback bugs + clean dispose & instance handoff
    const runOutOfOrderLegacyTest = async () => {
      const prevMp = (window as unknown as Record<string, unknown>).mp
      const prevArkmeUI = (window as unknown as Record<string, unknown>).arkmeUI
      const appMount = document.createElement('div')
      appMount.id = 'app'
      document.body.appendChild(appMount)
      const deferreds: Array<{ visible: boolean; reject: (err: unknown) => void }> = []
      const flushMicrotasks = async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve()
      }
      try {
        ;(window as unknown as Record<string, unknown>).mp = {
          ui: {
            setTitle: async (p: { title: string }) => p,
            setBackButton: (p: { visible: boolean }) => new Promise((_res, rej) => {
              deferreds.push({ visible: p.visible, reject: rej })
            }),
          },
          onEvent: () => () => undefined,
        }
        delete (window as unknown as Record<string, unknown>).arkmeUI
        new Function(ARKME_UI_SCRIPT)()

        const navMod: { exports: Record<string, unknown> } = { exports: {} }
        new Function('require', 'exports', 'module', transpiled)((id: string) => {
          if (id === './mp') {
            return {
              uiSetTitle: async (p: { title: string }) => p,
              uiSetBackButton: async (p: { visible: boolean }) => p,
              onHostEvent: () => () => undefined,
            }
          }
          throw new Error(`Unexpected import: ${id}`)
        }, navMod.exports, navMod)
        const createNav = navMod.exports.createMiniAppNav as typeof createMiniAppNav

        // Case A: init -> push -> pop while init is still in-flight: final state MUST be root (no fallback button)
        const navA = createNav({ id: 'home', title: '首页' }, () => undefined)
        navA.push({ id: 'detail', title: '详情' })
        navA.pop()
        expect(deferreds.length).toBe(1) // coalesced while init in-flight
        deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
        await flushMicrotasks()
        expect(deferreds.length).toBe(0)
        expect(navA.depth()).toBe(1)
        expect(appMount.querySelector('button.arkme-button')).toBeNull()

        // Case B: init -> push while init in-flight: serialized sync sends visible:true AFTER init settles -> fallback button present
        navA.push({ id: 'detail-2', title: '详情2' })
        expect(deferreds.length).toBe(1)
        expect(deferreds[0]!.visible).toBe(true)
        deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
        await flushMicrotasks()
        expect(appMount.querySelector('button.arkme-button')).not.toBeNull()

        // Case C (R3-F4): dispose() at depth=2 removes fallback button cleanly
        navA.dispose()
        expect(deferreds.length).toBe(1)
        expect(deferreds[0]!.visible).toBe(false)
        deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
        await flushMicrotasks()
        expect(appMount.querySelector('button.arkme-button')).toBeNull()

        // Case D (R3-F4 handoff): old nav disposed AFTER new nav created MUST NOT overwrite new nav's back button
        const navOld = createNav({ id: 'home', title: '旧首页' }, () => undefined)
        deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
        await flushMicrotasks()
        navOld.push({ id: 'old-detail', title: '旧详情' })
        deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
        await flushMicrotasks()

        const navNew = createNav({ id: 'home', title: '新首页' }, () => undefined)
        navNew.push({ id: 'new-detail', title: '新详情' })
        navOld.dispose() // old owner token is stale, must not queue visible:false over navNew
        while (deferreds.length > 0) {
          deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
          await flushMicrotasks()
        }
        expect(navNew.depth()).toBe(2)
        expect(appMount.querySelector('button.arkme-button')).not.toBeNull()
        navNew.dispose()
        while (deferreds.length > 0) {
          deferreds.shift()!.reject(Object.assign(new Error('unsupported'), { code: 'method_not_found' }))
          await flushMicrotasks()
        }
      } finally {
        appMount.remove()
        if (prevMp === undefined) delete (window as unknown as Record<string, unknown>).mp
        else (window as unknown as Record<string, unknown>).mp = prevMp
        if (prevArkmeUI === undefined) delete (window as unknown as Record<string, unknown>).arkmeUI
        else (window as unknown as Record<string, unknown>).arkmeUI = prevArkmeUI
      }
    }
    await runOutOfOrderLegacyTest()
  })

  it('captures transient secondary-page duplicate back bar during headless CLI audit before returning to root (F2)', async () => {
    const dir = makeTempDir('arkme-audit-secondary-transient-')
    mkdirSync(path.join(dir, 'assets'), { recursive: true })
    writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '瞬态二级页测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '进入二级页后返回根页仍应捕获历史重复返回栏',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body { margin: 0; font-family: sans-serif; background: var(--arkme-page, #fff); color: var(--arkme-primary-text, #222); }
    .detail-bar { display: flex; align-items: center; height: 44px; padding: 0 12px; }
  </style>
</head>
<body>
  <div id="app"><main>首页内容</main></div>
  <script src="./assets/app.js"></script>
</body>
</html>`,
    )
    writeFileSync(
      path.join(dir, 'assets/app.js'),
      `
      (function () {
        var root = document.getElementById('app');
        window.mp.onEvent('nav.back', function () {});
        // Immediately enter secondary page with a visible duplicate back bar
        root.innerHTML = '<div class="detail-bar"><button type="button" style="height:36px">← 返回列表</button><span>详情</span></div><main>二级页正文</main>';
        window.mp.ui.setBackButton({ visible: true });
        // Stay longer than the 60ms probe delay, then pop back to root BEFORE settleMs completes
        setTimeout(function () {
          root.innerHTML = '<main style="padding:16px">首页稳定正文</main>';
          window.mp.ui.setBackButton({ visible: false });
        }, 160);
      })();
      `,
    )
    const report = await auditMiniAppDirectory(dir, {
      settleMs: 420,
      viewports: [{ name: '390x844', width: 390, height: 844, theme: 'light' }],
    })
    if (report.runtime.status !== 'skipped') {
      expect(report.runtime.status).toBe('issues_found')
      expect(report.runtime.passes.length).toBeGreaterThan(0)
      const codes = report.issues.map((i) => i.code)
      expect(codes).toContain('runtime_duplicate_backbar')
      const pass = report.runtime.passes[0]
      expect(pass?.telemetry.backButtonVisible).toBe(false)
      expect(pass?.telemetry.secondaryBackBar?.detected).toBe(true)
    }
  }, 30_000)

  it('cancels stale secondary-page audit timer on rapid pop and respects devPreviewOpen gate in player modal (F5)', async () => {
    vi.useFakeTimers()
    const baseSession: DesktopMiniAppSessionSummary = {
      sessionId: 'sess_back_race',
      sourceKind: 'local',
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      name: '退栈竞态测试',
      description: '验证快速退栈与 devPreviewOpen 门控',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_back_race/index.html',
      storageSchemaVersion: 1,
      grantsConfirmed: true,
      grantedPermissions: [],
      permissions: [],
      createdAt: Date.now(),
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      // 1) devPreviewOpen=true (local): rapid push -> pop cancels stale visible:true scan and scans with false
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={baseSession} onClose={() => {}} />)
      })
      const iframe = document.querySelector('iframe')!
      const posted: Array<Record<string, unknown>> = []
      const postSpy = vi.fn((msg: unknown) => {
        if (msg && typeof msg === 'object') posted.push(msg as Record<string, unknown>)
      })
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: { postMessage: postSpy },
      })
      // Flush initial mount audit timer
      await act(async () => { vi.advanceTimersByTime(300) })
      posted.length = 0

      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { __arkme_miniapp_ui__: true, sessionId: 'sess_back_race', method: 'mp.ui.setBackButton', params: { visible: true } },
        }))
      })
      await act(async () => { vi.advanceTimersByTime(80) })
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { __arkme_miniapp_ui__: true, sessionId: 'sess_back_race', method: 'mp.ui.setBackButton', params: { visible: false } },
        }))
      })
      await act(async () => { vi.advanceTimersByTime(300) })
      const auditRuns = posted.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'run')
      expect(auditRuns.length).toBe(1)
      expect(auditRuns[0]?.backButtonVisible).toBe(false)

      // 2) devPreviewOpen=false (installed): setBackButton(true) MUST NOT schedule DOM audit scan
      const installedSession: DesktopMiniAppSessionSummary = {
        ...baseSession,
        sessionId: 'sess_installed_closed',
        sourceKind: 'installed',
      }
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={installedSession} onClose={() => {}} />)
      })
      const iframe2 = document.querySelector('iframe')!
      const posted2: Array<Record<string, unknown>> = []
      Object.defineProperty(iframe2, 'contentWindow', {
        configurable: true,
        value: {
          postMessage: (msg: unknown) => {
            if (msg && typeof msg === 'object') posted2.push(msg as Record<string, unknown>)
          },
        },
      })
      await act(async () => { vi.advanceTimersByTime(300) })
      posted2.length = 0
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe2.contentWindow,
          data: { __arkme_miniapp_ui__: true, sessionId: 'sess_installed_closed', method: 'mp.ui.setBackButton', params: { visible: true } },
        }))
      })
      await act(async () => { vi.advanceTimersByTime(400) })
      expect(posted2.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'run')).toHaveLength(0)

      // 3) R3-F1: setBackButton scan during 2200ms white-screen confirmation window MUST NOT confirm white screen early
      const wsSession: DesktopMiniAppSessionSummary = {
        ...baseSession,
        sessionId: 'sess_ws_guard',
        sourceKind: 'local',
      }
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={wsSession} onClose={() => {}} />)
      })
      const iframe3 = document.querySelector('iframe')!
      const posted3: Array<Record<string, unknown>> = []
      Object.defineProperty(iframe3, 'contentWindow', {
        configurable: true,
        value: {
          postMessage: (msg: unknown) => {
            if (msg && typeof msg === 'object') posted3.push(msg as Record<string, unknown>)
          },
        },
      })
      await act(async () => { vi.advanceTimersByTime(300) })
      const firstRun = posted3.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'run').pop()
      expect(firstRun).toBeDefined()
      const makeSnap = (whiteScreen: boolean) => ({
        viewportWidth: 390,
        viewportHeight: 844,
        themeMode: 'light',
        whiteScreen,
        rootTextChars: whiteScreen ? 0 : 40,
        mediaCount: 0,
        documentScrollWidth: 390,
        documentClientWidth: 390,
        horizontalOverflowPx: 0,
        overflowNodes: [],
        smallTouchTargets: [],
        smallInputFonts: [],
        lowContrastNodes: [],
        duplicateNavbar: { detected: false },
        capturedAt: Date.now(),
      })

      // First blank snapshot starts the 2200ms confirmation window
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe3.contentWindow,
          data: { __arkme_miniapp_audit_result__: true, sessionId: 'sess_ws_guard', requestId: firstRun!.requestId, snapshot: makeSnap(true) },
        }))
      })
      // 50ms later, navigation updates back button -> triggers 220ms scan (at t=270ms, well before 2200ms)
      await act(async () => { vi.advanceTimersByTime(50) })
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe3.contentWindow,
          data: { __arkme_miniapp_ui__: true, sessionId: 'sess_ws_guard', method: 'mp.ui.setBackButton', params: { visible: true } },
        }))
      })
      await act(async () => { vi.advanceTimersByTime(220) })
      const earlyRun = posted3.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'run').pop()
      expect(earlyRun).toBeDefined()
      // Still blank at t=270ms: MUST NOT prematurely confirm white screen (only -1 info pending -> 99/100, NOT confirmed white-screen error)
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe3.contentWindow,
          data: { __arkme_miniapp_audit_result__: true, sessionId: 'sess_ws_guard', requestId: earlyRun!.requestId, snapshot: makeSnap(true) },
        }))
      })
      const earlyAuditText = document.querySelector('[data-miniapp-drawer-tab="audit"]')?.textContent ?? ''
      expect(earlyAuditText).toContain('99/100')
      expect(earlyAuditText).not.toContain('75/100')
      expect(earlyAuditText).not.toContain('60/100')

      // Dedicated 2200ms confirmation timer STILL fires after remaining ~1930ms and recovers cleanly when real content renders
      await act(async () => { vi.advanceTimersByTime(2000) })
      const confirmRun = posted3.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'run').pop()
      expect(confirmRun).toBeDefined()
      expect(confirmRun!.requestId).not.toBe(earlyRun!.requestId)
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe3.contentWindow,
          data: { __arkme_miniapp_audit_result__: true, sessionId: 'sess_ws_guard', requestId: confirmRun!.requestId, snapshot: makeSnap(false) },
        }))
      })
      expect(document.querySelector('[data-miniapp-drawer-tab="audit"]')?.textContent ?? '').toContain('100/100')
    } finally {
      vi.useRealTimers()
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
