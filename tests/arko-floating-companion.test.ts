import { describe, expect, it } from 'vitest'
import { isAllowedArkoInputFileMime, isValidArkoPendingTurn, sameArkoTurnIntent } from '../src/arko-turn-contract.js'
import { ArkmeClientError } from '../src/sdk/index.js'
import { sanitizeDesktopCompanionScreenContext } from '../src/services/arko-service.js'
import {
  ARKO_COMPOSER_MAX_HEIGHT_PX,
  ARKO_COMPOSER_MIN_HEIGHT_PX,
  ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX,
  ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX,
  buildDesktopCompanionScreenContext,
  buildDesktopScreenshotClientResult,
  clampFloatingDrawerRect,
  clearStaleRetryPayloads,
  computeComposerTextareaLayout,
  extractChatTargetsFromSourcePage,
  formatFloatingArkoError,
  generateScreenshotUuid,
  isComposerMatchingSnapshot,
  isInteractiveDragExclusionTarget,
  parseDesktopScreenshotAction,
  parseDesktopScreenshotActionFromRaw,
  QUICK_WINDOW_ROOT_STYLE,
  resolveFloatingDrawerGeometry,
  shouldRestoreComposerAfterFailedSend,
  shouldRevokeAttachmentPreviewUrl,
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

  it('formats floating Arko errors into actionable messages instead of bare 参数错误', () => {
    const bareImageErr = formatFloatingArkoError(
      new ArkmeClientError({ code: 'arkme-code-1001', message: '参数错误', retryable: false }),
      { hasImages: true },
    )
    expect(bareImageErr.message).not.toBe('参数错误')
    expect(bareImageErr.message).toContain('识图')
    expect(bareImageErr.suggestModelSettings).toBe(true)
    expect(bareImageErr.canRetry).toBe(true)

    const visionUnsupported = formatFloatingArkoError(
      new ArkmeClientError({
        code: 'arkme-code-1206',
        message: '当前所选模型暂不支持识图，请前往「设置 → 模型」切换支持图片的模型后重试',
        retryable: false,
      }),
      { hasImages: true },
    )
    expect(visionUnsupported.title).toBe('当前模型暂不支持识图')
    expect(visionUnsupported.suggestModelSettings).toBe(true)
    expect(visionUnsupported.canRetry).toBe(true)

    const sizeLimit = formatFloatingArkoError(
      new ArkmeClientError({
        code: 'arkme-code-1207',
        message: '当前自提供模型每次最多接收 8 张图片，合计不超过 4 MB',
        retryable: false,
      }),
      { hasImages: true },
    )
    expect(sizeLimit.title).toBe('图片未能发送成功')
    expect(sizeLimit.suggestModelSettings).toBe(false)
    expect(sizeLimit.canRetry).toBe(true)

    const accountChanged = formatFloatingArkoError(
      new ArkmeClientError({ code: 'arko-account-changed', message: '账号已切换，本次发送已取消', retryable: false }),
      { hasImages: true },
    )
    expect(accountChanged.canRetry).toBe(false)
    expect(accountChanged.suggestModelSettings).toBe(false)

    // Non-image bare 参数错误 must not misleadingly point to model settings
    const bareTextErr = formatFloatingArkoError(
      new ArkmeClientError({ code: 'arkme-code-1001', message: '参数错误', retryable: false }),
      { hasImages: false },
    )
    expect(bareTextErr.message).not.toBe('参数错误')
    expect(bareTextErr.suggestModelSettings).toBe(false)

    // Generic English messages containing "model" (e.g. upstream timeout) must not be misclassified as vision unsupported
    const upstreamTimeout = formatFloatingArkoError(
      new Error('Model request timed out'),
      { hasImages: true },
    )
    expect(upstreamTimeout.title).toBe('图片未能发送成功')
    expect(upstreamTimeout.suggestModelSettings).toBe(false)

    // Structured post-acceptance run errorCode (passed as plain object) still triggers model settings CTA
    const runVisionCode = formatFloatingArkoError(
      { code: 'image_input_unsupported', message: '运行失败' },
      { hasImages: true },
    )
    expect(runVisionCode.title).toBe('当前模型暂不支持识图')
    expect(runVisionCode.suggestModelSettings).toBe(true)

    // Post-acceptance stream disconnect must NOT offer raw retryPayload (avoids duplicating persisted turns)
    const streamDisconnected = formatFloatingArkoError(
      new ArkmeClientError({ code: 'arko-stream-network-error', message: '无法连接 Arko 流', retryable: true }),
      { hasImages: true },
    )
    expect(streamDisconnected.canRetry).toBe(false)
    expect(streamDisconnected.suggestOpenMainChat).toBe(true)
    expect(streamDisconnected.message).toContain('完整对话')
  })

  it('handles order-independent retry snapshot matching, draft restoration, stale retry clearing, and preview URL retention', () => {
    // Order-independent fileRef comparison (e.g. file added before image vs snapshot [...images, file])
    expect(isComposerMatchingSnapshot(
      '帮我看一下',
      [{ fileRef: 'file-1' }, { fileRef: 'img-1' }],
      '帮我看一下',
      [{ fileRef: 'img-1' }, { fileRef: 'file-1' }],
    )).toBe(true)
    expect(isComposerMatchingSnapshot(
      '帮我看一下',
      [{ fileRef: 'img-1' }, { fileRef: 'img-2' }],
      '帮我看一下',
      [{ fileRef: 'img-1' }, { fileRef: 'file-1' }],
    )).toBe(false)
    expect(isComposerMatchingSnapshot(
      '改了文案',
      [{ fileRef: 'img-1' }],
      '帮我看一下',
      [{ fileRef: 'img-1' }],
    )).toBe(false)

    // Composer restoration on fast-fail pre-acceptance errors (after synchronous ref reset)
    expect(shouldRestoreComposerAfterFailedSend({
      clearedComposer: true,
      currentDraft: '',
      currentAttachmentsCount: 0,
      sentText: '帮我看图',
      sentAttachmentsCount: 1,
    })).toBe(true)
    expect(shouldRestoreComposerAfterFailedSend({
      clearedComposer: true,
      currentDraft: '用户已经开始打新字',
      currentAttachmentsCount: 0,
      sentText: '帮我看图',
      sentAttachmentsCount: 1,
    })).toBe(false)
    expect(shouldRestoreComposerAfterFailedSend({
      clearedComposer: false,
      currentDraft: '',
      currentAttachmentsCount: 0,
      sentText: '帮我看图',
      sentAttachmentsCount: 1,
    })).toBe(false)

    // Preview URL must not be revoked while any turn badge still references it
    expect(shouldRevokeAttachmentPreviewUrl('blob:img-1', [
      { attachments: [{ previewUrl: 'blob:img-1' }] },
    ])).toBe(false)
    expect(shouldRevokeAttachmentPreviewUrl('blob:img-2', [
      { attachments: [{ previewUrl: 'blob:img-1' }] },
    ])).toBe(true)
    expect(shouldRevokeAttachmentPreviewUrl(undefined, [])).toBe(false)

    // Stale retryPayloads and draftRestored hints are cleared from older failed turns once a new turn / retry starts
    const cleared = clearStaleRetryPayloads([
      { id: 'a-1', retryPayload: { text: 'old', attachments: [] }, draftRestored: true },
      { id: 'a-2', retryPayload: undefined, draftRestored: false },
    ])
    expect(cleared[0]?.retryPayload).toBeUndefined()
    expect(cleared[0]?.draftRestored).toBeUndefined()
    expect(cleared[1]?.retryPayload).toBeUndefined()
  })

  it('enforces quick-window full-height root contract, composer auto-height, and floating drawer top safe-band clamping', () => {
    expect(QUICK_WINDOW_ROOT_STYLE).toEqual({
      position: 'fixed',
      inset: 0,
      width: '100%',
      height: '100%',
      overflow: 'hidden',
    })

    // Empty composer stays single-line with overflow hidden (no clipped 2nd-line scrollbar)
    expect(computeComposerTextareaLayout(72, false)).toEqual({
      height: ARKO_COMPOSER_MIN_HEIGHT_PX,
      overflowY: 'hidden',
    })
    expect(computeComposerTextareaLayout(58, true)).toEqual({
      height: 58,
      overflowY: 'hidden',
    })
    expect(computeComposerTextareaLayout(160, true)).toEqual({
      height: ARKO_COMPOSER_MAX_HEIGHT_PX,
      overflowY: 'auto',
    })

    // Main-window expanded drawer can NEVER enter the top macOS native drag safe band
    const draggedHigh = clampFloatingDrawerRect({
      left: 500,
      top: 0,
      width: 410,
      height: 580,
      surface: 'main',
      availW: 1280,
      availH: 820,
    })
    expect(draggedHigh.top).toBe(ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX)

    // Small main window shrinks drawer height gracefully while preserving top safe band
    const tightMain = resolveFloatingDrawerGeometry({
      surface: 'main',
      orbRight: true,
      availW: 800,
      availH: 480,
      drawerSize: null,
      drawerPos: null,
    })
    expect(tightMain.top).toBeGreaterThanOrEqual(ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX)
    expect(tightMain.top + tightMain.height).toBeLessThanOrEqual(480 - 16)

    // Miniapp drawer respects its own top header safe band
    const miniAppTop = clampFloatingDrawerRect({
      left: -20,
      top: 4,
      width: 370,
      height: 520,
      surface: 'miniapp',
      availW: 430,
      availH: 720,
    })
    expect(miniAppTop.left).toBe(12)
    expect(miniAppTop.top).toBe(ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX)

    // Interactive exclusion helper safely handles null / non-elements
    expect(isInteractiveDragExclusionTarget(null)).toBe(false)
    expect(isInteractiveDragExclusionTarget({} as EventTarget)).toBe(false)
  })
})
