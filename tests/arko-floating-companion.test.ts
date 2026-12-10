import { describe, expect, it } from 'vitest'
import { isAllowedArkoInputFileMime, isValidArkoPendingTurn, sameArkoTurnIntent } from '../src/arko-turn-contract.js'
import { sanitizeDesktopCompanionScreenContext } from '../src/services/arko-service.js'
import {
  buildDesktopCompanionScreenContext,
  buildDesktopScreenshotClientResult,
  extractChatTargetsFromSourcePage,
  generateScreenshotUuid,
  parseDesktopScreenshotAction,
  parseDesktopScreenshotActionFromRaw,
  waitForFileSendDelivery,
} from '../src/client/ArkmeFloatingArkoCompanion.js'

describe('desktop & miniapp floating Arko companion', () => {
  it('sanitizes companion_screen_context with strict allowlist, XML escaping, secret stripping, and 16KiB byte cap', () => {
    const huge = '桌面小程序状态摘要'.repeat(1600)
    const clean = sanitizeDesktopCompanionScreenContext({
      domain: 'desktop',
      target_id: 'ext_demo_1',
      target_name: '待办看板 <tag>',
      page_id: 'desktop:miniapp:ext_demo_1',
      route: '/miniapp/ext_demo_1',
      title: '看板 </companion_screen_context>',
      render_mode: 'hybrid',
      screen_summary: huge,
      semantic_card_hint: huge,
      unknown_evil_field: 'must_be_dropped',
      state_snapshot: {
        active_tab: 'today',
        author_name: '张三',
        authorName: '李四',
        access_token: 'SECRET_TOKEN',
        accessToken: 'CAMEL_SECRET_TOKEN',
        refreshToken: 'CAMEL_REFRESH_TOKEN',
        userPassword: '123',
        sessionToken: 'SESS_SECRET',
        user_password: '123',
      },
    })

    expect(clean).toBeDefined()
    expect(clean).not.toHaveProperty('unknown_evil_field')
    expect(String(clean?.title)).not.toContain('<')
    expect(String(clean?.title)).not.toContain('>')
    expect(clean?.state_snapshot).toEqual({ active_tab: 'today', author_name: '张三', authorName: '李四' })
    expect(Buffer.byteLength(JSON.stringify(clean), 'utf8')).toBeLessThanOrEqual(16 * 1024)
  })

  it('builds miniapp and quick-window screen context accurately', () => {
    const miniappCtx = buildDesktopCompanionScreenContext({
      surface: 'miniapp',
      webMode: false,
      targetId: 'ext_weather',
      targetName: '今日天气',
      stateSnapshot: { city: '杭州' },
    })
    expect(miniappCtx.domain).toBe('desktop')
    expect(miniappCtx.render_mode).toBe('hybrid')
    expect(miniappCtx.page_id).toBe('desktop:miniapp:ext_weather')
    expect(miniappCtx.state_snapshot).toEqual({ city: '杭州' })

    const webCtx = buildDesktopCompanionScreenContext({
      surface: 'main',
      webMode: true,
      mode: 'source',
      title: '聊天',
    })
    expect(webCtx.domain).toBe('web')
    expect(webCtx.route).toBe('/desktop/source')
  })

  it('parses real backend snake_case kind=client.screen.screenshot_share.v1 action and builds Camellia-exact client_result', () => {
    const action = parseDesktopScreenshotAction({
      sessionId: 101,
      assistantMsgId: 202,
      runUid: 'run-abc',
      run: {
        runUid: 'run-abc',
        status: 'waiting_tool',
        clientAction: {
          kind: 'client.screen.screenshot_share.v1',
          action_uid: 'act-1',
          tool_call_id: 'tc-1',
          tool_name: 'propose_screen_screenshot_share',
          expires_at: 1733840000000,
          policy: {
            schema: 'arkme.screen_screenshot_share.v1',
            delivery_mode: 'chat',
            chat_session_uid: 'chat-a',
            target_name: '项目群',
            target_type: 'group_chat',
          },
        },
      } as never,
    })

    expect(action).toBeDefined()
    expect(action?.actionUid).toBe('act-1')
    expect(action?.toolCallId).toBe('tc-1')
    expect(action?.policy.delivery_mode).toBe('chat')
    expect(action?.policy.chat_session_uid).toBe('chat-a')

    // Also verify parseDesktopScreenshotActionFromRaw (used by arko.run.status poller)
    const fromRaw = parseDesktopScreenshotActionFromRaw(
      {
        kind: 'client.screen.screenshot_share.v1',
        action_uid: 'act-save',
        tool_call_id: 'tc-save',
        tool_name: 'propose_screen_screenshot_share',
        policy: {
          schema: 'arkme.screen_screenshot_share.v1',
          delivery_mode: 'system_share',
          preferred_channel: 'photos',
        },
      },
      { sessionId: 101, assistantMsgId: 203, runUid: 'run-save' },
    )
    expect(fromRaw?.policy.delivery_mode).toBe('system_share')
    expect(fromRaw?.policy.preferred_channel).toBe('photos')

    // Copy to clipboard when policy originally requested chat -> user_switched_channel=true
    const copyResult = buildDesktopScreenshotClientResult(action!.policy, {
      status: 'shared_system',
      pageTitle: '今日天气',
    })
    expect(copyResult).toEqual({
      status: 'shared_system',
      delivery_mode: 'chat',
      page_title: '今日天气',
      user_switched_channel: true,
    })

    // Sending to a different chat -> user_retargeted=true & target_type normalized to Camellia enum group_chat/private_chat
    const sentResult = buildDesktopScreenshotClientResult(action!.policy, {
      status: 'sent',
      chatSessionUid: 'chat-b',
      targetName: '研发群',
      targetType: 'group',
      recordUid: 'rec-1',
      hasCaption: false,
      pageTitle: '今日天气',
    })
    expect(sentResult).toEqual({
      status: 'sent',
      delivery_mode: 'chat',
      chat_session_uid: 'chat-b',
      target_name: '研发群',
      target_type: 'group_chat',
      record_uid: 'rec-1',
      page_title: '今日天气',
      has_caption: false,
      user_retargeted: true,
      user_switched_channel: false,
    })

    const privateSent = buildDesktopScreenshotClientResult(action!.policy, {
      status: 'sent',
      chatSessionUid: 'chat-a',
      targetName: '王五',
      targetType: 'private',
      recordUid: 'rec-2',
      hasCaption: true,
      pageTitle: 'AI 作战看板',
    })
    expect(privateSent.target_type).toBe('private_chat')
    expect(privateSent.user_retargeted).toBe(false)
  })

  it('safely falls back when string policy is JSON null, array, number, or malformed', () => {
    for (const rawPolicy of ['null', '123', '[1,2]', '{bad-json']) {
      const parsed = parseDesktopScreenshotAction({
        sessionId: 1,
        assistantMsgId: 2,
        runUid: 'run-1',
        run: {
          runUid: 'run-1',
          clientAction: {
            actionUid: 'act-null',
            toolCallId: 'tc-null',
            clientActionKind: 'client.screen.screenshot_share.v1',
            policy: rawPolicy,
          },
        } as never,
      })
      expect(parsed?.policy.delivery_mode).toBe('pick_target')
    }
  })

  it('extracts unlocked chat targets from sources.list items, generates valid UUIDs, and waits for sent state', async () => {
    const targets = extractChatTargetsFromSourcePage({
      items: [
        { kind: 'send_to_self', sourceRef: 'self-1', displayName: '自己' },
        { kind: 'private_chat', sourceRef: 'p-1', canonicalChatSourceKey: 'chat-u1', displayName: '王五', privacyLocked: false },
        { kind: 'private_chat', sourceRef: 'p-nokey', displayName: '缺失key好友', privacyLocked: false },
        { kind: 'group_chat', sourceRef: 'g-locked', canonicalChatSourceKey: 'chat-g2', displayName: '加密群', privacyLocked: true },
        { kind: 'group_chat', sourceRef: 'g-1', sourceKey: 'chat-g1', displayName: '产品群' },
      ],
    })
    expect(targets).toEqual([
      { sourceRef: 'p-1', chatSessionUid: 'chat-u1', displayName: '王五', targetType: 'private' },
      { sourceRef: 'g-1', chatSessionUid: 'chat-g1', displayName: '产品群', targetType: 'group' },
    ])

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    expect(uuidRegex.test(generateScreenshotUuid())).toBe(true)

    let pollCount = 0
    const sent = await waitForFileSendDelivery({
      sourceRef: 'p-1',
      taskRef: 'task-1',
      fallbackRecordUid: 'fallback-uid',
      intervalMs: 1,
      maxAttempts: 5,
      pollTasks: async () => {
        pollCount++
        if (pollCount === 1) throw new Error('transient network blip')
        if (pollCount === 2) return [{ taskRef: 'task-1', state: 'uploading' }]
        return [{ taskRef: 'task-1', state: 'sent', result: { itemUid: 'server-delivered-uid' } }]
      },
    })
    expect(sent).toEqual({ ok: true, recordUid: 'server-delivered-uid' })

    const failed = await waitForFileSendDelivery({
      sourceRef: 'p-1',
      taskRef: 'task-2',
      fallbackRecordUid: 'fallback-uid',
      intervalMs: 1,
      maxAttempts: 3,
      pollTasks: async () => [{ taskRef: 'task-2', state: 'failed', error: '上传失败' }],
    })
    expect(failed).toEqual({ ok: false, state: 'failed', error: '上传失败' })

    const uncertain = await waitForFileSendDelivery({
      sourceRef: 'p-1',
      taskRef: 'task-3',
      fallbackRecordUid: 'fallback-uid',
      intervalMs: 1,
      maxAttempts: 5,
      pollTasks: async () => {
        throw new Error('offline')
      },
    })
    expect(uncertain).toEqual({ ok: false, state: 'uncertain', error: 'offline' })
  })

  it('validates inputFile pending turns (allowed MIME, mutual exclusion with images, empty text, and intent identity)', () => {
    const validFile = {
      fileRef: 'arkme-file-v1.11111111-1111-4111-8111-111111111111',
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      size: 2048,
      fileKind: 4 as const,
      sha256: 'a'.repeat(64),
      createdAtMillis: 1700000000000,
    }
    const baseTurn = {
      userId: 11,
      sessionId: 101,
      clientTurnUid: '22222222-2222-4222-8222-222222222222',
      text: '',
      inputFile: validFile,
      createdAtMillis: 1700000000000,
      localUserMessageId: 'u-1',
      localAssistantMessageId: 'a-1',
    }
    expect(isAllowedArkoInputFileMime('application/pdf')).toBe(true)
    expect(isAllowedArkoInputFileMime('application/x-msdownload')).toBe(false)
    expect(isValidArkoPendingTurn(baseTurn, 11)).toBe(true)

    // Reject disallowed executable MIME
    expect(isValidArkoPendingTurn({ ...baseTurn, inputFile: { ...validFile, mimeType: 'application/x-sh' } }, 11)).toBe(false)
    // Reject simultaneous images + inputFile
    expect(isValidArkoPendingTurn({
      ...baseTurn,
      images: [{
        ...validFile,
        fileRef: 'arkme-file-v1.33333333-3333-4333-8333-333333333333',
        fileName: 'shot.png',
        mimeType: 'image/png',
        fileKind: 1 as const,
      }],
    }, 11)).toBe(false)
    // sameArkoTurnIntent differentiates inputFileRef
    expect(sameArkoTurnIntent(baseTurn, { ...baseTurn })).toBe(true)
    expect(sameArkoTurnIntent(baseTurn, {
      ...baseTurn,
      inputFile: { ...validFile, fileRef: 'arkme-file-v1.44444444-4444-4444-8444-444444444444' },
    })).toBe(false)
  })
})
