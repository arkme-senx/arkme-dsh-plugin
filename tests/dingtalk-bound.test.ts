import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DingTalkArchiveService, parseDingTalkBindNotice } from '../src/services/dingtalk-archive-service.js'
import type { ServiceRuntime } from '../src/services/service.js'
import { arkmeChatConversationPreview } from '../src/message-preview.js'
import { validateMiniAppManifest } from '../src/miniapps/validator.js'
import { ArkmeDesktopMiniAppRuntime } from '../src/miniapps/desktop-runtime.js'
import { parseUnifiedTimelineResponse } from '../src/services/unified-chat-timeline-service.js'
import { CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'

const tempDirs: string[] = []
const runtimes: ArkmeDesktopMiniAppRuntime[] = []

afterEach(async () => {
  for (const rt of runtimes.splice(0)) {
    await rt.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeMockRuntime(authenticatedDataPost: ReturnType<typeof vi.fn>) {
  return {
    requireSession: vi.fn().mockResolvedValue({ userId: 11, accessToken: 'tok', refreshToken: 'ref' }),
    requestScope: vi.fn().mockReturnValue('test:11'),
    authenticatedDataPost,
  } as unknown as ServiceRuntime
}

function makeDingTalkBindMiniAppDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkme-mp-dtbind-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8')
  writeFileSync(join(dir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '钉钉联系人关联',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '测试钉钉联系人绑定与对端查阅权限校验',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '4+',
      allowed_external_urls: [],
      permissions: [
        { scope: 'dingtalk_archive:bound_read', required: true, default_range: 'all', reason: '查阅已关联历史' },
        { scope: 'dingtalk_archive:bind', required: false, default_range: 'all', reason: '管理联系人关联' },
      ],
    }),
    'utf8',
  )
  return dir
}

describe('dingtalk-bound desktop contract and security guards', () => {
  it('parses bound/rejected cards and blocks unsafe or double-encoded miniapp_path', () => {
    const bound = parseDingTalkBindNotice({
      content_payload: {
        schema_version: 1,
        render_kind: 'dingtalk_chat_bound',
        binding_id: 'dtbind_dsh_1',
        auth_version: 2,
        owner_user_id: 11,
        counterpart_user_id: 22,
        message_count: 120,
        earliest_at: 1700000000000,
        latest_at: 1780000000000,
        miniapp_path: '/?page=bound-chat&binding_id=dtbind_dsh_1',
      },
    })
    expect(bound).toBeDefined()
    expect(bound?.kind).toBe('bound')
    expect(bound?.bindingId).toBe('dtbind_dsh_1')
    expect(bound?.messageCount).toBe(120)
    expect(bound?.miniAppPath).toBe('/?page=bound-chat&binding_id=dtbind_dsh_1')

    const rejected = parseDingTalkBindNotice({
      schema_version: 1,
      render_kind: 'dingtalk_chat_bind_rejected',
      binding_id: 'dtbind_dsh_2',
      reason: 'wrong_person',
      miniapp_path: 'https://evil.example/steal',
    })
    expect(rejected).toBeDefined()
    expect(rejected?.kind).toBe('rejected')
    expect(rejected?.miniAppPath).toBe('')
    expect(rejected?.reason).toBe('wrong_person')

    const doubleEncoded = parseDingTalkBindNotice({
      schema_version: 1,
      render_kind: 'dingtalk_chat_bound',
      binding_id: 'dtbind_dsh_3',
      miniapp_path: '/%252e%252e/escape',
    })
    expect(doubleEncoded?.miniAppPath).toBe('')

    expect(
      parseDingTalkBindNotice({ schema_version: 2, render_kind: 'dingtalk_chat_bound', binding_id: 'x' }),
    ).toBeUndefined()
  })

  it('redacts dingtalk bind notice cards in conversation previews without leaking text_content', () => {
    const preview = arkmeChatConversationPreview({
      record: {
        status: 1,
        payload: {
          text_content: 'SENSITIVE_SHOULD_NOT_SHOW',
          content_payload: {
            schema_version: 1,
            render_kind: 'dingtalk_chat_bound',
            binding_id: 'dtbind_preview',
          },
        },
      },
    }, 22)
    expect(preview).toBe('[钉钉历史聊天记录]')

    const rejPreview = arkmeChatConversationPreview({
      record: {
        status: 1,
        payload: {
          text_content: 'SENSITIVE_SHOULD_NOT_SHOW',
          content_payload: {
            schema_version: 1,
            render_kind: 'dingtalk_chat_bind_rejected',
            binding_id: 'dtbind_preview_2',
          },
        },
      },
    }, 11)
    expect(rejPreview).toBe('[钉钉记录关联已取消]')

    // Also redact when nested under render_content_payload / extra even alongside display_kind=1
    const nestedPreview = arkmeChatConversationPreview({
      record: {
        status: 1,
        display_kind: 1,
        title: 'SENSITIVE_LONG_ARTICLE_TITLE',
        payload: {
          text_content: 'SENSITIVE_BODY',
          extra: {
            render_content_payload: {
              schema_version: 1,
              render_kind: 'dingtalk_chat_bound',
              binding_id: 'dtbind_nested',
            },
          },
        },
      },
    }, 22)
    expect(nestedPreview).toBe('[钉钉历史聊天记录]')
  })

  it('validates dingtalk_archive:bind and dingtalk_archive:bound_read manifest scopes', () => {
    const manifest = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '钉钉联系人关联',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '测试钉钉联系人绑定与对端查阅权限校验',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '4+',
      allowed_external_urls: [],
      permissions: [
        { scope: 'dingtalk_archive:bound_read', required: true, default_range: 'all', reason: '查阅已关联历史' },
        { scope: 'dingtalk_archive:bind', required: false, default_range: 'all', reason: '管理联系人关联' },
      ],
    }
    const result = validateMiniAppManifest(manifest)
    const errors = result.errors.filter(i => i.severity === 'error')
    expect(errors).toEqual([])
  })

  it('enforces per-method action allowlist and normalizes params on mp.data.dingtalkArchive.*', async () => {
    const distDir = makeDingTalkBindMiniAppDir()
    const runtimeInvoke = vi.fn(async (req: Record<string, unknown>) => ({
      ok: true as const,
      result: { operation_id: req.operation_id, input: req.input },
    }))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke,
      currentUserId: async () => 11,
    })
    runtimes.push(runtime)

    const session = await runtime.openLocal({
      distDir,
      extensionId: 'mp-1234567890abcdef1234567890abcdef',
    })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'dingtalk_archive:bound_read', range: 'all' },
        { scope: 'dingtalk_archive:bind', range: 'all' },
      ],
    })

    // Disallowed action on boundMutate (only peer-action is permitted)
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'dt_deny_1', source: 'web', target: 'host',
        method: 'mp.data.dingtalkArchive.boundMutate',
        params: { action: 'bind-confirm', payload: {} },
      },
    })
    expect((denied.reply?.result as { ok: boolean; error?: { code: string } })?.ok).toBe(false)
    expect((denied.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')

    // Disallowed action on bindQuery
    const deniedQuery = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'dt_deny_2', source: 'web', target: 'host',
        method: 'mp.data.dingtalkArchive.bindQuery',
        params: { action: 'bind-unbind', payload: {} },
      },
    })
    expect((deniedQuery.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')

    // Allowed action with surrounding whitespace and smuggled extra top-level key -> trimmed & stripped
    const allowed = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'dt_ok_1', source: 'web', target: 'host',
        method: 'mp.data.dingtalkArchive.boundMutate',
        params: { action: '  peer-action  ', payload: { binding_id: 'b_1', action: 'hide' }, smuggled_owner_id: 999 },
      },
    })
    expect((allowed.reply?.result as { ok: boolean })?.ok).toBe(true)
    expect(runtimeInvoke).toHaveBeenCalledTimes(1)
    const forwardedInput = (runtimeInvoke.mock.calls[0]?.[0] as { input?: Record<string, unknown> })?.input
    expect(forwardedInput).toEqual({
      action: 'peer-action',
      payload: { binding_id: 'b_1', action: 'hide' },
    })
  })

  it('rejects stagnant cursor in boundMessages and invalid action in boundPeerAction', async () => {
    const post = vi.fn().mockResolvedValueOnce({
      cursor: 'cur_same',
      items: [],
    })
    const service = new DingTalkArchiveService(makeMockRuntime(post))

    await expect(
      service.boundMessages({ bindingId: 'dtbind_1', cursor: 'cur_same', limit: 50 }),
    ).rejects.toThrow('结果分页异常')

    await expect(
      service.boundPeerAction('dtbind_1', 'invalid_action' as never),
    ).rejects.toThrow('操作参数无效')

    // Non-active status maps conservatively to isActive=false, canView=false
    const statusPost = vi.fn().mockResolvedValueOnce({
      items: [
        { binding_id: 'b_rev', target_kind: 'private_chat', status: 'rejected_by_peer', owner_user_id: 11 },
        { binding_id: 'b_act', target_kind: 'manual_speaker', status: 'active', owner_user_id: 11, is_owner: true, upgrade_ready: true, linked_user_id: 88 },
      ],
    })
    const service2 = new DingTalkArchiveService(makeMockRuntime(statusPost))
    const list = await service2.boundStatus(['b_rev', 'b_act'])
    expect(list).toHaveLength(2)
    expect(list[0]?.isActive).toBe(false)
    expect(list[0]?.canView).toBe(false)
    expect(list[1]?.isActive).toBe(true)
    expect(list[1]?.upgradeReady).toBe(true)
    expect(list[1]?.upgradeCounterpartUserId).toBe(88)
  })

  it('parses unified timeline v4 payload with dingtalk_import source while keeping v3 backwards-compatible', () => {
    expect(CHAT_TIMELINE_SOURCES).toContain('dingtalk_import')
    const v4Sources = CHAT_TIMELINE_SOURCES.map(source => ({
      source,
      status: source === 'dingtalk_import' ? 'ready' : 'not_applicable',
      item_count: source === 'dingtalk_import' ? 1 : 0,
    }))
    const parsed = parseUnifiedTimelineResponse({
      protocol_version: 4,
      chat_session_uid: 'sess-11-22',
      complete: true,
      has_more: false,
      older_has_more: false,
      newer_has_more: false,
      window_token: 'wt_v4',
      sources: v4Sources,
      timeline_items: [
        {
          event_id: 'dingtalk_import:b1:row1',
          kind: 'dingtalk_imported_record',
          source: 'dingtalk_import',
          occurred_at: 1780000000000,
          order_tie: 'b1:row1',
          content_status: 'available',
          payload: {
            binding_id: 'b1',
            mid: 'm1',
            sent_at: 1780000000000,
            typ: 'text',
            sender: '付小龙',
            sender_side: 'peer',
            text: '历史讨论记录',
          },
        },
      ],
    }, 'sess-11-22', 4)
    expect(parsed.events).toHaveLength(1)
    expect(parsed.events[0]?.source).toBe('dingtalk_import')
  })
})
