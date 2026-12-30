// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest } from '../../src/miniapps/validator.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  commonGroupsMiniAppOverrideStorageKey,
  handleMiniAppInstalledOrGranted,
  handleMiniAppUninstalled,
  isCommonGroupsShortcutDismissed,
  resolveCommonGroupsMiniAppExtensionId,
} from '../../src/client/common-groups-miniapp-config.js'
import {
  arkmeConversationCalendarMiniAppPref,
  OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
} from '../../src/client/conversation-calendar-miniapp-config.js'
import {
  arkmeConversationStatisticsMiniAppPref,
  OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
} from '../../src/client/conversation-statistics-miniapp-config.js'
import { ArkmePluginError } from '../../src/services/service.js'
import type { ArkmeSourceItem } from '../../src/types.js'

const callArkmeMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/client/api.js', () => ({
  callArkme: callArkmeMock,
  callArkmeExtensionAsset: vi.fn(),
  openArkmeMiniAppEventStream: vi.fn(),
}))

const mockPlayerProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }))
vi.mock('../../src/client/ArkmeMiniAppPlayerModal.js', () => ({
  ArkmeMiniAppPlayerModal: (props: Record<string, unknown>) => {
    mockPlayerProps.current = props
    return (
      <div
        data-testid="mock-miniapp-player"
        data-presentation={String(props.presentation ?? 'modal')}
        data-extension-id={String(props.extensionId ?? '')}
      >
        <button type="button" data-testid="mock-popout" onClick={() => (props.onPopOutToWindow as (() => void) | undefined)?.()}>
          弹出
        </button>
        <button
          type="button"
          data-testid="mock-open-group"
          onClick={() =>
            (props.onOpenConversationSource as ((src: ArkmeSourceItem) => void) | undefined)?.({
              kind: 'group_chat',
              sourceRef: 'group-src-1',
              displayName: '产品研发群',
            } as ArkmeSourceItem)
          }
        >
          打开群聊
        </button>
        <button type="button" data-testid="mock-close" onClick={() => (props.onClose as () => void)()}>
          关闭
        </button>
      </div>
    )
  },
}))

const openWindowOrFallbackMock = vi.hoisted(() => vi.fn(async () => ({ mode: 'window' as const, reused: false })))
const cancelStaleWindowMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/client/miniapp-window.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/miniapp-window.js')>()
  return {
    ...actual,
    openMiniAppInWindowOrFallback: openWindowOrFallbackMock,
    openPreloadedMiniAppSessionInWindowOrFallback: openWindowOrFallbackMock,
    cancelStaleMiniAppWindowSession: cancelStaleWindowMock,
  }
})

import { ArkmeConversationMiniAppStrip } from '../../src/client/ArkmeConversationMiniAppStrip.js'
import { ArkmeMiniAppSidebarPanel } from '../../src/client/ArkmeMiniAppSidebarPanel.js'

const VALID_COMMON_GROUPS_MANIFEST = {
  format: 'arkme-miniapp',
  format_version: 1,
  name: '共同群聊',
  version: '1.0.0',
  min_bridge_version: '2.6.0',
  description: '查看当前私聊或团队双向通道的共同群聊',
  entry: 'index.html',
  icon: 'icon.png',
  display: {
    presentation: 'sheet',
    sheet_expandable: true,
    layout: 'responsive',
  },
  permissions: [
    { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在私聊与团队通道中挂载入口' },
    { scope: 'chat:common_groups.read', required: true, default_range: 'all', reason: '读取当前对话双方的共同群聊列表' },
  ],
  conversation: {
    supported_kinds: ['direct', 'team_channel'],
    default_mount_mode: 'all',
  },
  allowed_external_urls: [],
}

describe('common groups MiniApp validator & scope rules (Bridge 2.6.0)', () => {
  it('accepts direct + team_channel with chat:common_groups.read (all) and min_bridge_version >= 2.6.0', () => {
    const res = validateMiniAppManifest(VALID_COMMON_GROUPS_MANIFEST)
    expect(res.errors).toEqual([])
    expect(res.manifest?.conversation?.supported_kinds).toEqual(['direct', 'team_channel'])
  })

  it('rejects team_channel combined with conversation:state', () => {
    const res = validateMiniAppManifest({
      ...VALID_COMMON_GROUPS_MANIFEST,
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
        { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '状态' },
      ],
      conversation: {
        supported_kinds: ['direct', 'team_channel'],
        default_mount_mode: 'all',
        collections: {
          items: { title: '条目', write_policy: 'any_member', delete_policy: 'creator_or_group_owner' },
        },
      },
    })
    expect(res.errors.some((e) => e.message.includes('team_channel') || e.code.includes('conversation'))).toBe(true)
  })

  it('rejects chat:common_groups.read with non-all default_range or min_bridge_version < 2.6.0', () => {
    const badRange = validateMiniAppManifest({
      ...VALID_COMMON_GROUPS_MANIFEST,
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
        { scope: 'chat:common_groups.read', required: true, default_range: 'created_by_app', reason: '共同群聊' },
      ],
    })
    expect(badRange.errors.length).toBeGreaterThan(0)

    const oldBridge = validateMiniAppManifest({
      ...VALID_COMMON_GROUPS_MANIFEST,
      min_bridge_version: '2.5.0',
    })
    expect(oldBridge.errors.some((e) => e.message.includes('2.6.0'))).toBe(true)

    // F12: standalone chat:common_groups.read without conversation:mount must fail both prerequisite & min_bridge_version
    const standaloneCommonGroups = validateMiniAppManifest({
      ...VALID_COMMON_GROUPS_MANIFEST,
      min_bridge_version: '2.5.0',
      conversation: undefined,
      permissions: [
        { scope: 'chat:common_groups.read', required: true, default_range: 'all', reason: '共同群聊' },
      ],
    })
    expect(standaloneCommonGroups.errors.some((e) => e.code === 'manifest_conversation_permission_missing')).toBe(true)
    expect(standaloneCommonGroups.errors.some((e) => e.code === 'manifest_common_groups_min_bridge_too_low')).toBe(true)
  })

  it('extracts conversation:mount and chat:common_groups.read from mp.conversation.listCommonGroups usage', () => {
    const detected = extractMiniAppScopesFromCode('async function run() { return await mp.conversation.listCommonGroups({ limit: 20 }); }')
    expect(detected).toContain('conversation:mount')
    expect(detected).toContain('chat:common_groups.read')
  })
})

describe('ArkmeDesktopMiniAppRuntime common groups opaque tokens, cursor & lifecycle', () => {
  let rootDir: string
  let appDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-common-groups-rt-'))
    appDir = path.join(rootDir, 'app')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify(VALID_COMMON_GROUPS_MANIFEST))
    writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('enforces opaque group_token & cursor isolation, host-side context injection, live re-verify, error mapping, and lifecycle', async () => {
    const runtimeCalls: Array<{ operation_id: string; input: Record<string, unknown> }> = []
    const resolvedTargets: unknown[] = []
    let pageCallCount = 0
    let group1Revoked = false
    let nextResolveError: Error | undefined

    const runtime = new ArkmeDesktopMiniAppRuntime({
      storageDir: path.join(rootDir, 'storage'),
      currentUserId: async () => 11,
      extensionPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {}
      },
      runtimeInvoke: async (req) => {
        const reqInput = (req.input ?? {}) as Record<string, unknown>
        runtimeCalls.push({
          operation_id: String(req.operation_id ?? ''),
          input: reqInput,
        })
        if (req.operation_id === 'queryCommonGroups') {
          if (Array.isArray(reqInput.known_group_uids)) {
            const uids = reqInput.known_group_uids as string[]
            if (uids.includes('grp_secret_uid_001')) {
              if (group1Revoked) {
                return {
                  ok: true,
                  result: {
                    conversation_kind: 'team_channel',
                    viewer_side: 'team',
                    items: [],
                    removed: ['grp_secret_uid_001'],
                    has_more: false,
                  },
                }
              }
              return {
                ok: true,
                result: {
                  conversation_kind: 'team_channel',
                  viewer_side: 'team',
                  items: [
                    {
                      chat_session_uid: 'grp_secret_uid_001',
                      title: '产品研发群',
                      member_count: 18,
                      access_mode: 'team_delegated',
                      has_personal_membership: false,
                      team_delegation: { team_id: '42', team_name: '森果团队', membership_uid: 'mem_secret_99' },
                    },
                  ],
                  removed: [],
                  has_more: false,
                },
              }
            }
            return {
              ok: true,
              result: {
                conversation_kind: 'team_channel',
                viewer_side: 'team',
                items: [
                  {
                    chat_session_uid: 'grp_secret_uid_002',
                    title: '联合项目群',
                    member_count: 7,
                    access_mode: 'personal',
                    has_personal_membership: true,
                  },
                ],
                removed: [],
                has_more: false,
              },
            }
          }
          pageCallCount += 1
          if (pageCallCount === 1 || !reqInput.after) {
            return {
              ok: true,
              result: {
                conversation_kind: 'team_channel',
                viewer_side: 'team',
                total: 2,
                has_more: true,
                next_after: 'raw_cursor_group_001',
                items: [
                  {
                    chat_session_uid: 'grp_secret_uid_001',
                    title: '产品研发群',
                    member_count: 18,
                    access_mode: 'team_delegated',
                    has_personal_membership: false,
                    team_delegation: { team_id: '42', team_name: '森果团队', membership_uid: 'mem_secret_99' },
                  },
                ],
              },
            }
          }
          return {
            ok: true,
            result: {
              conversation_kind: 'team_channel',
              viewer_side: 'team',
              total: 2,
              has_more: false,
              next_after: '',
              items: [
                {
                  chat_session_uid: 'grp_secret_uid_002',
                  title: '联合项目群',
                  member_count: 7,
                  access_mode: 'personal',
                  has_personal_membership: true,
                },
              ],
            },
          }
        }
        return { ok: true, result: {} }
      },
      resolveCommonGroupTarget: async (target) => {
        if (nextResolveError) {
          const err = nextResolveError
          nextResolveError = undefined
          throw err
        }
        resolvedTargets.push(target)
        return {
          kind: 'group_chat',
          sourceRef: `sealed:${target.chatSessionUid}`,
          displayName: target.title,
        } as ArkmeSourceItem
      },
    })

    // F10: Unsupported conversationContext.kind rejected fail-closed
    await expect(
      runtime.openLocal({
        distDir: appDir,
        extensionId: 'mp-11112222333344445555666677778888',
        conversationContext: {
          kind: 'group',
          chatSessionUid: 'grp_unsupported',
        },
      }),
    ).rejects.toThrow(/未声明支持|supported/)

    const session = await runtime.openLocal({
      distDir: appDir,
      extensionId: 'mp-11112222333344445555666677778888',
      conversationContext: {
        kind: 'team_channel',
        chatSessionUid: 'team_conv:tc_abc',
        teamSide: 'team',
        sourceRef: 'team-conv-ref-1',
        titleHint: '客户 A',
      },
    })

    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'chat:common_groups.read', range: 'all' },
      ],
    })

    // 1. mp.conversation.getContext must never expose raw chat_session_uid or team_side
    const ctxResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'ctx-1', method: 'mp.conversation.getContext', params: {} },
    })
    const ctxData = (ctxResp.reply?.result as { ok: true; data: Record<string, unknown> }).data
    expect(ctxData.conversation_kind).toBe('team_channel')
    expect(ctxData.title_hint).toBe('客户 A')
    expect(ctxData).not.toHaveProperty('chat_session_uid')
    expect(ctxData).not.toHaveProperty('team_side')

    // 2. mp.host.getSupportedActions advertises open_common_group
    const actionsResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'act-1', method: 'mp.host.getSupportedActions', params: {} },
    })
    const actionsData = (actionsResp.reply?.result as { ok: true; data: { actions: string[] } }).data
    expect(actionsData.actions).toContain('open_common_group')

    // 3. First page (F9: empty known_group_tokens: [] treated as normal first-page fetch; spoofed fields stripped)
    const page1Resp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'cg-1',
        method: 'mp.conversation.listCommonGroups',
        params: {
          known_group_tokens: [],
          chat_session_uid: 'spoofed_uid',
          team_side: 'external',
        },
      },
    })
    expect(runtimeCalls[0]?.operation_id).toBe('queryCommonGroups')
    expect(runtimeCalls[0]?.input).toEqual({
      chat_session_uid: 'team_conv:tc_abc',
      team_side: 'team',
    })

    const page1 = (page1Resp.reply?.result as { ok: true; data: Record<string, unknown> }).data
    expect(page1.conversation_kind).toBe('team_channel')
    expect(page1.has_more).toBe(true)
    const opaqueCursor = String(page1.next_after ?? '')
    expect(opaqueCursor.startsWith('cur_')).toBe(true)
    expect(opaqueCursor).not.toContain('raw_cursor_group_001')

    const items1 = page1.items as Array<Record<string, unknown>>
    expect(items1).toHaveLength(1)
    const groupToken1 = String(items1[0]?.group_token ?? '')
    expect(groupToken1.startsWith('cg_')).toBe(true)
    expect(JSON.stringify(items1[0])).not.toContain('grp_secret_uid_001')
    expect(JSON.stringify(items1[0])).not.toContain('mem_secret_99')
    expect(items1[0]?.access_mode).toBe('team_delegated')

    // 4. Second page translates opaque cursor back to raw cursor
    const page2Resp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'cg-2',
        method: 'mp.conversation.listCommonGroups',
        params: { after: opaqueCursor },
      },
    })
    expect(runtimeCalls[1]?.input.after).toBe('raw_cursor_group_001')
    const page2 = (page2Resp.reply?.result as { ok: true; data: Record<string, unknown> }).data
    expect(page2.has_more).toBe(false)
    const groupToken2 = String(((page2.items as Array<Record<string, unknown>>)[0]?.group_token) ?? '')
    expect(groupToken2.startsWith('cg_')).toBe(true)

    // 5. F1: dispatchAction open_common_group live re-verifies via queryCommonGroups(known_group_uids) before resolving
    const openResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-1',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: groupToken1 }, dismiss: true },
      },
    })
    expect(runtimeCalls[2]?.input).toEqual({
      chat_session_uid: 'team_conv:tc_abc',
      team_side: 'team',
      known_group_uids: ['grp_secret_uid_001'],
    })
    expect(resolvedTargets).toHaveLength(1)
    expect(resolvedTargets[0]).toMatchObject({
      chatSessionUid: 'grp_secret_uid_001',
      accessMode: 'team_delegated',
      teamDelegation: { team_id: '42' },
    })
    const openData = (openResp.reply?.result as { ok: true; data: { accepted: boolean; status?: string } }).data
    expect(openData.accepted).toBe(true)
    expect(openData.status).toBe('opened')
    expect(JSON.stringify(openResp.reply)).not.toContain('grp_secret_uid_001')
    expect(openResp.openConversationSource?.sourceRef).toBe('sealed:grp_secret_uid_001')
    expect(openResp.dismissAfterAction).toBe(true)

    // 5b. F13/F14: 503 truncation error must return retryable handler_error WITHOUT evicting the token
    nextResolveError = new ArkmePluginError('common-group-lookup-truncated', '团队目录截断', true, 503)
    const truncatedResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-trunc',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: groupToken1 }, dismiss: true },
      },
    })
    expect((truncatedResp.reply?.result as { ok?: boolean; error?: { code?: string } })?.ok).toBe(false)
    expect((truncatedResp.reply?.result as { error?: { code?: string } })?.error?.code).toBe('handler_error')

    // 5c. F11: ArkmePluginError httpStatus 403 maps to removed & evicts token
    nextResolveError = new ArkmePluginError('arkme-http-403', '权限已撤销', false, 403)
    const http403Resp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-403',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: groupToken2 }, dismiss: true },
      },
    })
    expect((http403Resp.reply?.result as { ok: true; data: { accepted: boolean; status: string } }).data).toMatchObject({
      accepted: false,
      status: 'removed',
    })

    // 5d. F1: Live re-verify detects revoked membership and returns removed + evicts token without calling resolveCommonGroupTarget
    group1Revoked = true
    const revokedResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-revoked',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: groupToken1 }, dismiss: true },
      },
    })
    expect((revokedResp.reply?.result as { ok: true; data: { accepted: boolean; status: string } }).data).toMatchObject({
      accepted: false,
      status: 'removed',
    })
    expect(resolvedTargets).toHaveLength(1)

    // 6. Forged group_token rejected with not_found
    const forgedResp = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-forged',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: 'cg_forged_token' }, dismiss: true },
      },
    })
    expect((forgedResp.reply?.result as { error?: { code?: string } })?.error?.code).toBe('not_found')

    // 7. Destroying session or switching account invalidates session & tokens
    runtime.purgeSessionsForAccountSwitch()
    const afterPurge = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'open-after-purge',
        method: 'mp.host.dispatchAction',
        params: { action: 'open_common_group', payload: { group_token: groupToken1 }, dismiss: true },
      },
    })
    expect((afterPurge.reply?.result as { ok?: boolean })?.ok).toBe(false)
  })
})

describe('Desktop conversation strip & half-screen sidebar MiniApp UI', () => {
  let host: HTMLDivElement
  let root: Root
  const TEST_EXT_ID = 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    callArkmeMock.mockReset()
    openWindowOrFallbackMock.mockClear()
    mockPlayerProps.current = null
    window.localStorage.clear()
    window.localStorage.setItem(commonGroupsMiniAppOverrideStorageKey('test'), TEST_EXT_ID)
    window.localStorage.setItem(commonGroupsMiniAppOverrideStorageKey('prod'), TEST_EXT_ID)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('renders official common-groups chip in direct & team_channel, preserves fullscreen conversationContext + modal fallback, and honors uninstall/reinstall', async () => {
    const onOpenSidebar = vi.fn()
    callArkmeMock.mockResolvedValue({
      conversationKind: 'team_channel',
      items: [
        {
          extensionId: TEST_EXT_ID,
          name: '共同群聊',
          iconRef: '',
          presentation: 'sheet',
          sheetExpandable: true,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 0,
          hasConversationState: false,
        },
        {
          extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          name: '全屏协作工具',
          iconRef: '',
          presentation: 'fullscreen',
          sheetExpandable: false,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 0,
          hasConversationState: false,
        },
      ],
    })

    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="team_channel"
          conversationRef="team-conv-1"
          teamSide="team"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })

    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['共同群聊', '全屏协作工具'])

    // Sheet item routes to sidebar infrastructure
    await act(async () => {
      buttons[0]?.click()
    })
    expect(onOpenSidebar).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: TEST_EXT_ID,
        name: '共同群聊',
      }),
    )
    expect(openWindowOrFallbackMock).not.toHaveBeenCalled()

    // F3: Fullscreen item passes conversationContext AND mounts modal player when window bridge returns mode: 'modal'
    openWindowOrFallbackMock.mockResolvedValueOnce({
      mode: 'modal',
      reused: false,
      session: {
        sessionId: 'sess-full-modal-1',
        extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        name: '全屏协作工具',
      },
    } as never)
    await act(async () => {
      buttons[1]?.click()
    })
    expect(openWindowOrFallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        launchSource: 'conversation_strip',
        conversationContext: {
          kind: 'team_channel',
          conversationRef: 'team-conv-1',
          teamSide: 'team',
        },
      }),
    )
    expect(host.querySelector('[data-testid="mock-miniapp-player"]')).not.toBeNull()

    // F2 + F6: handleMiniAppUninstalled hides fallback chip; handleMiniAppInstalledOrGranted restores it
    callArkmeMock.mockResolvedValue({ conversationKind: 'direct', items: [] })
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="direct"
          sourceRef="priv-1"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['一起玩', '对话日历', '对话统计', '共同群聊'])
    expect(resolveCommonGroupsMiniAppExtensionId('prod:11')).toBe(TEST_EXT_ID)

    await act(async () => {
      handleMiniAppUninstalled(TEST_EXT_ID, 'prod:11')
    })
    expect(isCommonGroupsShortcutDismissed('prod:11')).toBe(true)
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['一起玩', '对话日历', '对话统计'])

    await act(async () => {
      handleMiniAppUninstalled(OFFICIAL_CONVERSATION_CALENDAR_PROD_ID, 'prod:11')
      handleMiniAppUninstalled(OFFICIAL_CONVERSATION_STATISTICS_PROD_ID, 'prod:11')
    })
    expect(arkmeConversationCalendarMiniAppPref.isUninstalled('prod:11')).toBe(true)
    expect(arkmeConversationStatisticsMiniAppPref.isUninstalled('prod:11')).toBe(true)
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['一起玩'])

    await act(async () => {
      handleMiniAppInstalledOrGranted(TEST_EXT_ID, 'prod:11')
      handleMiniAppInstalledOrGranted(OFFICIAL_CONVERSATION_CALENDAR_PROD_ID, 'prod:11')
      handleMiniAppInstalledOrGranted(OFFICIAL_CONVERSATION_STATISTICS_PROD_ID, 'prod:11')
    })
    expect(isCommonGroupsShortcutDismissed('prod:11')).toBe(false)
    expect(arkmeConversationCalendarMiniAppPref.isUninstalled('prod:11')).toBe(false)
    expect(arkmeConversationStatisticsMiniAppPref.isUninstalled('prod:11')).toBe(false)
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['一起玩', '对话日历', '对话统计', '共同群聊'])

    // R2-F1: Switching direct conversation while fullscreen modal open is in flight must destroy stale modal session and never mount over chat B
    callArkmeMock.mockResolvedValue({
      conversationKind: 'direct',
      items: [
        {
          extensionId: 'mp-cccccccccccccccccccccccccccccccc',
          name: '异步全屏工具',
          iconRef: '',
          presentation: 'fullscreen',
          sheetExpandable: false,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 0,
          hasConversationState: false,
        },
      ],
    })
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="direct"
          sourceRef="priv-A"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })
    let resolveDelayedOpen!: (val: unknown) => void
    openWindowOrFallbackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelayedOpen = resolve
      }) as never,
    )
    const asyncBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('异步全屏工具'))
    await act(async () => {
      asyncBtn?.click()
    })
    // Switch to direct chat B before Promise settles
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="direct"
          sourceRef="priv-B"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })
    callArkmeMock.mockClear()
    await act(async () => {
      resolveDelayedOpen({
        mode: 'modal',
        reused: false,
        session: {
          sessionId: 'sess-stale-chat-A',
          extensionId: 'mp-cccccccccccccccccccccccccccccccc',
          name: '异步全屏工具',
        },
      })
      await Promise.resolve()
    })
    expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-stale-chat-A' })
    expect(host.querySelector('[data-testid="mock-miniapp-player"]')).toBeNull()

    // R3-F1: Switching conversation while native window open is in flight cancels freshly opened stale window,
    // without touching pre-existing reused windows.
    cancelStaleWindowMock.mockClear()
    let resolveWindowOpen!: (val: unknown) => void
    openWindowOrFallbackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveWindowOpen = resolve
      }) as never,
    )
    const asyncBtnB = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('异步全屏工具'))
    await act(async () => {
      asyncBtnB?.click()
    })
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="direct"
          sourceRef="priv-C"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })
    await act(async () => {
      resolveWindowOpen({
        mode: 'window',
        reused: false,
        session: {
          sessionId: 'sess-stale-window-B',
          extensionId: 'mp-cccccccccccccccccccccccccccccccc',
          name: '异步全屏工具',
        },
      })
      await Promise.resolve()
    })
    expect(cancelStaleWindowMock).toHaveBeenCalledWith('prod:11', 'sess-stale-window-B')

    // Reused window must NOT be cancelled on switch
    cancelStaleWindowMock.mockClear()
    let resolveReusedOpen!: (val: unknown) => void
    openWindowOrFallbackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReusedOpen = resolve
      }) as never,
    )
    const asyncBtnC = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('异步全屏工具'))
    await act(async () => {
      asyncBtnC?.click()
    })
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="direct"
          sourceRef="priv-D"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })
    await act(async () => {
      resolveReusedOpen({
        mode: 'window',
        reused: true,
        session: {
          sessionId: 'sess-reused-window-C',
          extensionId: 'mp-cccccccccccccccccccccccccccccccc',
          name: '异步全屏工具',
        },
      })
      await Promise.resolve()
    })
    expect(cancelStaleWindowMock).not.toHaveBeenCalled()
  })

  it('mounts ArkmeMiniAppSidebarPanel inline, handles modal/window pop-out, unmount failure compensation, uninstall close, and Escape focus restoration', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const returnFocusRef = createRef<HTMLButtonElement>()
    ;(returnFocusRef as { current: HTMLButtonElement | null }).current = trigger

    const onClose = vi.fn()
    const onOpenConversationSource = vi.fn()
    callArkmeMock.mockResolvedValue({
      sessionId: 'sess-sidebar-1',
      extensionId: TEST_EXT_ID,
      name: '共同群聊',
      entryUrl: 'http://127.0.0.1:4321/index.html',
      conversationKind: 'direct',
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId={TEST_EXT_ID}
          title="共同群聊"
          conversationContext={{ kind: 'direct', sourceRef: 'priv-1', titleHint: '张三' }}
          onClose={onClose}
          onOpenConversationSource={onOpenConversationSource}
          returnFocusRef={returnFocusRef}
        />,
      )
    })

    const player = host.querySelector('[data-testid="mock-miniapp-player"]')
    expect(player?.getAttribute('data-presentation')).toBe('sidebar')

    // F5: Pop-out when window bridge unavailable (mode: 'modal') must keep sidebar open
    openWindowOrFallbackMock.mockResolvedValueOnce({
      mode: 'modal',
      session: { sessionId: 'sess-sidebar-1', extensionId: TEST_EXT_ID, name: '共同群聊' },
    } as never)
    await act(async () => {
      ;(host.querySelector('[data-testid="mock-popout"]') as HTMLButtonElement)?.click()
    })
    expect(onClose).not.toHaveBeenCalled()

    // F2: Uninstalling the active sidebar extension immediately closes the sidebar
    await act(async () => {
      handleMiniAppUninstalled(TEST_EXT_ID, 'prod:11')
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    onClose.mockClear()

    // Trigger open_common_group navigation callback -> forwards group source
    await act(async () => {
      ;(host.querySelector('[data-testid="mock-open-group"]') as HTMLButtonElement)?.click()
    })
    expect(onOpenConversationSource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'group_chat', sourceRef: 'group-src-1' }),
      undefined,
    )

    // F8: Pop-out rejects AFTER unmount must compensate by calling destroy-session
    let rejectPopOut!: (err: Error) => void
    openWindowOrFallbackMock.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectPopOut = reject
      }) as never,
    )
    await act(async () => {
      ;(host.querySelector('[data-testid="mock-popout"]') as HTMLButtonElement)?.click()
    })
    // Unmount while pop-out is in flight (simulating conversation switch)
    await act(async () => {
      root.render(null)
    })
    expect(document.activeElement).toBe(trigger)
    expect(callArkmeMock).not.toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-sidebar-1' })

    // Now pop-out fails -> must compensate destroy-session
    await act(async () => {
      rejectPopOut(new Error('window open failed'))
      await Promise.resolve()
    })
    expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-sidebar-1' })

    // F5 window success: pop-out returns mode: 'window' -> closes sidebar and skips destroy-session
    callArkmeMock.mockClear()
    onClose.mockClear()
    callArkmeMock.mockResolvedValue({
      sessionId: 'sess-sidebar-2',
      extensionId: TEST_EXT_ID,
      name: '共同群聊',
      conversationKind: 'direct',
    })
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId={TEST_EXT_ID}
          title="共同群聊"
          conversationContext={{ kind: 'direct', sourceRef: 'priv-1', titleHint: '张三' }}
          onClose={onClose}
          onOpenConversationSource={onOpenConversationSource}
        />,
      )
    })
    openWindowOrFallbackMock.mockResolvedValueOnce({
      mode: 'window',
      reused: false,
      session: { sessionId: 'sess-sidebar-2', extensionId: TEST_EXT_ID, name: '共同群聊' },
    } as never)
    await act(async () => {
      ;(host.querySelector('[data-testid="mock-popout"]') as HTMLButtonElement)?.click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () => {
      root.render(null)
    })
    expect(callArkmeMock).not.toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-sidebar-2' })
    trigger.remove()
  })

  it('supports kind="group" in strip, strictly excludes common-groups even if server returns it, preserves deterministic ordering, and folds overflow chips into a +N portal menu', async () => {
    const onOpenSidebar = vi.fn()
    callArkmeMock.mockResolvedValue({
      conversationKind: 'group',
      items: [
        {
          extensionId: 'mp-965403c4bd78403fba4f4c864a00da9b',
          name: '对话待办',
          iconRef: '',
          presentation: 'fullscreen',
          sheetExpandable: false,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 2,
          hasConversationState: true,
        },
        {
          // Even if server erroneously returns common-groups for group, client MUST drop it.
          extensionId: TEST_EXT_ID,
          name: '共同群聊',
          iconRef: '',
          presentation: 'sheet',
          sheetExpandable: true,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 0,
          hasConversationState: false,
        },
        {
          extensionId: OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
          name: '对话统计',
          iconRef: '',
          presentation: 'sheet',
          sheetExpandable: true,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 0,
          hasConversationState: false,
        },
        {
          extensionId: 'mp-ed57dbe868e34095bf30fe303308012d',
          name: '批了么',
          iconRef: '',
          presentation: 'fullscreen',
          sheetExpandable: false,
          isInstalled: true,
          mountedBySelf: true,
          badgeCount: 1,
          hasConversationState: true,
        },
      ],
    })

    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          active
          kind="group"
          sourceRef="group-src-42"
          accountKey="prod:11"
          onOpenSidebar={onOpenSidebar}
        />,
      )
    })

    expect(callArkmeMock).toHaveBeenCalledWith(
      'miniapps.conversation.resolve',
      { kind: 'group', sourceRef: 'group-src-42' },
      expect.any(AbortSignal),
    )

    // Deterministic order: 一起玩 -> 对话日历 (fallback) -> 对话统计 -> 对话待办 -> 批了么; NEVER 共同群聊
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim())
    expect(labels).toEqual(['一起玩', '对话日历', '对话统计', '对话待办2', '批了么1'])
    expect(host.querySelector('[data-arkme-common-groups-entry="true"]')).toBeNull()

    // Clicking fullscreen chip passes group conversationContext
    openWindowOrFallbackMock.mockClear()
    await act(async () => {
      const todoBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('对话待办'))
      todoBtn?.click()
    })
    expect(openWindowOrFallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: 'mp-965403c4bd78403fba4f4c864a00da9b',
        conversationContext: { kind: 'group', sourceRef: 'group-src-42' },
      }),
    )

    // Simulate narrow container width -> excess chips fold into +N portal menu
    let resizeCallback: (() => void) | undefined
    const origResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        resizeCallback = cb
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver

    try {
      // Mount a fresh strip while ResizeObserver is active so observer registers on mount
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        root.render(
          <ArkmeConversationMiniAppStrip
            active
            kind="group"
            sourceRef="group-src-42"
            accountKey="prod:11"
            activeExtensionId={OFFICIAL_CONVERSATION_CALENDAR_PROD_ID}
            onOpenSidebar={onOpenSidebar}
          />,
        )
      })
      const stripEl = host.querySelector('[data-arkme-conversation-miniapps="true"]') as HTMLDivElement
      Object.defineProperty(stripEl, 'clientWidth', { configurable: true, value: 230 })
      const measureChips = [...stripEl.querySelectorAll<HTMLElement>('[data-measure-chip="true"]')]
      for (const el of measureChips) {
        Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 84 })
      }
      await act(async () => {
        resizeCallback?.()
      })

      const overflowBtn = host.querySelector('[data-arkme-conversation-miniapps-overflow="true"]') as HTMLButtonElement | null
      expect(overflowBtn).not.toBeNull()
      expect(overflowBtn?.textContent?.trim()).toBe('+2')
      expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['一起玩', '对话日历', '对话统计', '+2'])

      // Open overflow portal popover -> displays folded chips with bounded scrollable height (F6)
      await act(async () => {
        overflowBtn?.click()
      })
      const menu = document.body.querySelector('[data-arkme-conversation-miniapps-overflow-menu="true"]') as HTMLElement | null
      expect(menu).not.toBeNull()
      expect(menu?.style.overflowY).toBe('auto')
      expect(Number.parseInt(menu?.style.maxHeight || '0', 10)).toBeGreaterThanOrEqual(80)
      const menuItems = [...(menu?.querySelectorAll('button[role="menuitem"]') ?? [])]
      expect(menuItems.map((b) => b.textContent?.trim())).toEqual(['对话待办2', '批了么1'])

      // Escape dismisses overflow popover
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(document.body.querySelector('[data-arkme-conversation-miniapps-overflow-menu="true"]')).toBeNull()
    } finally {
      globalThis.ResizeObserver = origResizeObserver
    }
  })
})
