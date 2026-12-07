// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {
  auditMiniAppDirectory,
  buildServerContractManifest,
  extractMiniAppScopesFromCode,
  verifyMiniAppDirectory,
  type DesktopMiniAppSessionSummary,
  type MiniAppManifestV0,
} from '../../src/miniapps/index.js'
import { buildAuditMockBridgeScript } from '../../src/miniapps/audit.js'
import { runCli } from '../../src/miniapps/cli.js'
import { writeMiniAppBlueprint } from '../../src/miniapps/blueprints.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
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
      removeEventListener() {},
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
      removeEventListener() {},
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
})
