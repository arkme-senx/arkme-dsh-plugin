import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  arkmeConversationCalendarMiniAppPref,
  OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
  OFFICIAL_CONVERSATION_CALENDAR_TEST_ID,
} from '../../src/client/conversation-calendar-miniapp-config.js'
import {
  arkmeConversationStatisticsMiniAppPref,
  OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
  OFFICIAL_CONVERSATION_STATISTICS_TEST_ID,
} from '../../src/client/conversation-statistics-miniapp-config.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID } from '../../src/miniapps/official-conversation-tools.js'
import { createArkmeHostApi } from '../../src/host-api.js'
import { ArkmePluginError } from '../../src/services/service.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { validateMiniAppManifest } from '../../src/miniapps/validator.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'test-ed25519-conv-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

function buildSignedBundle(options: {
  extensionId: string
  name: string
  version?: string
  keyPair: ReturnType<typeof makeSignedKeyPair>
}) {
  const dir = makeTempDir('arkme-conv-mp-')
  mkdirSync(dir, { recursive: true })
  const manifestObj = {
    format: 'arkme-miniapp',
    format_version: 2,
    name: options.name,
    version: options.version ?? '1.0.0',
    min_bridge_version: '1.0.0',
    description: '对话侧边栏小程序单测包',
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '12+',
    display: { layout: 'responsive' },
    permissions: [
      { scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话统计' },
      { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂接对话工具栏' },
    ],
    conversation: {
      supported_kinds: ['direct', 'group'],
      default_mount_mode: 'all',
    },
    allowed_external_urls: [],
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj), 'utf8')
  writeFileSync(path.join(dir, 'manifest.json'), manifestBytes)
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><h1>Conv MiniApp</h1></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

  const packed = packMiniAppDirectoryToZip(dir)
  const artifactSha256 = packed.artifactSha256
  const manifestSha256 = packed.manifestSha256
  const publishedAt = 1798075000000
  const canonical = {
    format_version: 4,
    artifact_kind: 'arkme-miniapp',
    extension_id: options.extensionId,
    version: options.version ?? '1.0.0',
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: artifactSha256,
    manifest_sha256: manifestSha256,
    published_at: publishedAt,
    signing_key_id: options.keyPair.keyId,
  }
  return {
    zipBuffer: packed.zipBytes,
    resolution: {
      extension_id: options.extensionId,
      version: options.version ?? '1.0.0',
      artifact_url: `https://cdn.example.invalid/${options.extensionId}.zip`,
      artifact_sha256: artifactSha256,
      manifest_sha256: manifestSha256,
      manifest: manifestObj,
      miniapp_manifest: manifestObj,
      published_at: publishedAt,
      signing_key_id: options.keyPair.keyId,
      signature: options.keyPair.signEnvelope(canonical),
    },
  }
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Desktop conversation MiniApp runtime & sidebar fence', () => {
  it('auto-grants official conversation MiniApps, injects zero-leak bootstrap & context, fences all 8 analysis ops, and serves localBoundConversationStats', async () => {
    const keyPair = makeSignedKeyPair()
    const statsBundle = buildSignedBundle({
      extensionId: OFFICIAL_CONVERSATION_STATISTICS_TEST_ID,
      name: '对话统计',
      keyPair,
    })

    const grantUpsertCalls: Array<Record<string, unknown>> = []
    const runtimeInvokeCalls: Array<{ operation_id: string; input: Record<string, unknown> }> = []
    let activeUserId: number | undefined = 2002

    const extensionPost = vi.fn(async (apiPath: string, body: Record<string, unknown>) => {
      if (apiPath === '/api/v1/extensions/resolve-install') {
        return statsBundle.resolution as never
      }
      if (apiPath === '/api/v1/miniapps/grants/list') {
        return { items: [] } as never
      }
      if (apiPath === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (apiPath === '/api/v1/miniapps/grants/upsert' || apiPath === '/api/v1/miniapps/grants/upsert-conditional') {
        grantUpsertCalls.push(body)
        return { ok: true, grant_revision: grantUpsertCalls.length } as never
      }
      return {} as never
    })

    const runtimeInvoke = vi.fn(async (body: { operation_id: string; input: Record<string, unknown> }) => {
      runtimeInvokeCalls.push({ operation_id: body.operation_id, input: body.input })
      return {
        ok: true as const,
        result: {
          chat_session_uid: 'chat_secret_uid_999',
          session_uid: 'chat_secret_uid_999',
          nested: { chat_session_uid: 'nested_secret', items: [{ session_uid: 'arr_secret', ok: true }] },
          session_kind: 'direct',
          schema_version: 1,
          op_echo: body.operation_id,
        },
      }
    })

    const loadBoundConversationStats = vi.fn(async () => ({
      session_kind: 'direct' as const,
      message_count: 14,
      active_days: 2,
      mutual_active_days: 1,
      daily_data: [
        { date: '2026-12-20', count: 6 },
        { date: '2026-12-23', count: 8 },
      ],
    }))

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
      if (target === statsBundle.resolution.artifact_url) {
        return new Response(new Uint8Array(statsBundle.zipBuffer), { status: 200 })
      }
      throw new Error(`unexpected fetch: ${target}`)
    }) as unknown as typeof fetch

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost,
      runtimeInvoke,
      currentUserId: async () => activeUserId,
      webPort: 39123,
      environment: 'test',
      trustedSigningKeys: { [keyPair.keyId]: keyPair.pubPem },
      cacheDirectory: makeTempDir('arkme-conv-cache-'),
      fetchImpl,
      loadBoundConversationStats,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openCloud({
      extensionId: OFFICIAL_CONVERSATION_STATISTICS_TEST_ID,
      conversationContext: {
        chatSessionUid: 'chat_secret_uid_999',
        sourceRef: 'opaque-signed-source-ref-1',
        kind: 'direct',
        title: '产品评审群',
        readingDate: '2026-12-23',
      },
    })

    // 1. Auto-grant succeeded for official chat miniapp & excluded from latest standalone session
    expect(session.grantsConfirmed).toBe(true)
    expect(session.conversationChatReadAuthorized).toBe(true)
    expect(grantUpsertCalls.length).toBe(1)
    expect(runtime.getLatestSession()).toBeUndefined()

    // 2. Bridge JS injects window.__ARKME_BOOTSTRAP__ without leaking chatSessionUid or sourceRef
    const bridgeUrl = new URL('__arkme_desktop_mp_bridge__.js', session.previewUrl)
    const bridgeRes = await fetch(bridgeUrl, { headers: { 'Sec-Fetch-Dest': 'script' } })
    expect(bridgeRes.status).toBe(200)
    const bridgeJs = await bridgeRes.text()
    expect(bridgeJs).toContain('window.__ARKME_BOOTSTRAP__ = ')
    expect(bridgeJs).toContain('"reading_date":"2026-12-23"')
    expect(bridgeJs).toContain('"presentation_state":"sidebar"')
    expect(bridgeJs).not.toContain('chat_secret_uid_999')
    expect(bridgeJs).not.toContain('opaque-signed-source-ref-1')

    // 3. mp.conversation.getContext returns sanitized bound context (zero raw IDs)
    const ctxCall = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'c1', method: 'mp.conversation.getContext', params: {} },
    })
    expect(ctxCall.reply?.result.ok).toBe(true)
    expect(ctxCall.reply?.result.data).toEqual({
      mounted_in_conversation: true,
      conversation_kind: 'direct',
      conversation_title: '产品评审群',
      title_hint: '产品评审群',
      host: 'desktop',
      presentation_state: 'sidebar',
      reading_date: '2026-12-23',
      space_id: '',
    })

    // 4. All 8 analysis methods inject bound chat_session_uid & strip it from response
    const methodOpPairs: Array<[string, string, Record<string, unknown>]> = [
      ['mp.data.chat.analysis.capabilities', 'getChatAnalysisCapabilities', {}],
      ['mp.data.chat.activity.query', 'queryChatActivity', { time_zone: 'Asia/Shanghai' }],
      ['mp.data.chat.activity.participants', 'listChatActivityParticipants', { time_zone: 'Asia/Shanghai', limit: 50 }],
      ['mp.data.chat.activity.messages', 'queryChatActivityMessages', { result_id: 'r1', hour: 9, limit: 50 }],
      ['mp.data.chat.words.state', 'getChatWordsState', { time_zone: 'Asia/Shanghai' }],
      ['mp.data.chat.words.create', 'createChatWordsAnalysis', { request_id: 'req-1234567890abcdef' }],
      ['mp.data.chat.words.participants', 'listChatWordsParticipants', { time_zone: 'Asia/Shanghai', limit: 50 }],
      ['mp.data.chat.words.messages', 'queryChatWordsMessages', { result_id: 'r1', word_key: 'w1', limit: 50 }],
    ]
    for (const [method, expectedOp, params] of methodOpPairs) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { id: `id-${expectedOp}`, method, params },
      })
      expect(res.reply?.result.ok).toBe(true)
      const resultObj = res.reply?.result.data as Record<string, unknown>
      expect(resultObj.op_echo).toBe(expectedOp)
      expect(resultObj.chat_session_uid).toBeUndefined()
      expect(resultObj.session_uid).toBeUndefined()
      const nested = resultObj.nested as { chat_session_uid?: unknown; items?: Array<{ session_uid?: unknown; ok?: boolean }> }
      expect(nested.chat_session_uid).toBeUndefined()
      expect(nested.items?.[0]?.session_uid).toBeUndefined()
      expect(nested.items?.[0]?.ok).toBe(true)
    }
    expect(runtimeInvokeCalls.map((c) => c.operation_id)).toEqual(methodOpPairs.map(([, op]) => op))
    expect(runtimeInvokeCalls.every((c) => c.input.chat_session_uid === 'chat_secret_uid_999')).toBe(true)

    // 4b. Legacy chat enumeration methods must be rejected & single-chat legacy methods must inject bound UID
    for (const enumMethod of [
      'mp.data.chat.listConversations',
      'mp.data.chat.queryConversations',
      'mp.data.chat.resolveConversations',
      'mp.data.chat.listMessageSources',
    ]) {
      const enumRes = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { id: `enum-${enumMethod}`, method: enumMethod, params: {} },
      })
      expect(enumRes.reply?.result.ok).toBe(false)
      expect(enumRes.reply?.result.error?.code).toBe('permission_denied')
    }
    const readContentRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'legacy-read-content', method: 'mp.data.chat.readMessageContent', params: {} },
    })
    expect(readContentRes.reply?.result.ok).toBe(true)
    expect(runtimeInvokeCalls.at(-1)).toMatchObject({
      operation_id: 'readChatMessageContent',
      input: { chat_session_uid: 'chat_secret_uid_999' },
    })
    const queryMsgsRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'legacy-query-msgs', method: 'mp.data.chat.queryMessages', params: {} },
    })
    expect(queryMsgsRes.reply?.result.ok).toBe(true)
    expect(runtimeInvokeCalls.at(-1)).toMatchObject({
      operation_id: 'queryChatMessages',
      input: { chat_session_uids: ['chat_secret_uid_999'] },
    })
    const countBeforeTamper = runtimeInvokeCalls.length

    // 5. Cross-session tampering rejected at bridge fence before upstream call
    const tamperRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        id: 'tamper-1',
        method: 'mp.data.chat.analysis.capabilities',
        params: { chat_session_uid: 'other_chat_uid' },
      },
    })
    expect(tamperRes.reply?.result.ok).toBe(false)
    expect(tamperRes.reply?.result.error?.code).toBe('permission_denied')
    expect(runtimeInvokeCalls.length).toBe(countBeforeTamper)

    // 6. mp.data.chat.stats uses loadBoundConversationStats without calling runtimeInvoke
    const statsRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'stats-1', method: 'mp.data.chat.stats', params: { timezone: 'Asia/Shanghai' } },
    })
    expect(statsRes.reply?.result.ok).toBe(true)
    expect(statsRes.reply?.result.data).toEqual({
      session_kind: 'direct',
      message_count: 14,
      active_days: 2,
      mutual_active_days: 1,
      daily_data: [
        { date: '2026-12-20', count: 6 },
        { date: '2026-12-23', count: 8 },
      ],
    })
    expect(loadBoundConversationStats).toHaveBeenCalledTimes(1)
    expect(runtimeInvokeCalls.length).toBe(countBeforeTamper)

    // Invalid partial or malformed date ranges on mp.data.chat.stats rejected (never silently widened to all-time)
    for (const badParams of [
      { start_date: '2026-12-23' },
      { start_date: 'not-a-date' },
      { start_date: '2026-12-23', end_date: 'bad-end' },
      { start_date: '2026-12-25', end_date: '2026-12-20' },
    ]) {
      const badRangeRes = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { id: 'stats-bad', method: 'mp.data.chat.stats', params: badParams },
      })
      expect(badRangeRes.reply?.result.ok).toBe(false)
      expect(badRangeRes.reply?.result.error?.code).toBe('invalid_request')
    }
    expect(loadBoundConversationStats).toHaveBeenCalledTimes(1)

    // 7. Host API miniapps.desktop.resolve-conversation-locate (date + words + activity with accountScope)
    const wordsSourceMock = vi.fn(async (inp: Record<string, unknown>) => ({
      messageUid: 'msg-word-1',
      sendAtMillis: 1798075000000,
      recordOwnerUserId: 2002,
      echoAccountScope: inp.accountScope,
    }))
    const activitySourceMock = vi.fn(async (inp: Record<string, unknown>) => ({
      messageUid: 'msg-act-1',
      sendAtMillis: 1798075100000,
      recordOwnerUserId: 2002,
      echoAccountScope: inp.accountScope,
      echoHour: inp.hour,
    }))
    const calendarChatStatsMock = vi.fn(async () => ({
      scope: 'private_chat',
      startDate: '0001-01-01',
      endDate: '9999-12-31',
      timezone: 'Asia/Shanghai',
      refreshedAtMillis: 1798075000000,
      days: [
        {
          bucketDate: '2026-12-23',
          count: 8,
          protectedCount: 0,
          hasRecords: true,
          anchor: { recordUid: 'rec-cal-1', sendAtMillis: 1798075200000, recordOwnerUserId: 2002 },
        },
      ],
    }))
    const hostApiHandler = createArkmeHostApi(
      {
        calendarChatStatistics: calendarChatStatsMock,
        conversationWordsSource: wordsSourceMock,
        conversationActivitySource: activitySourceMock,
      } as never,
      { expectedPort: 39123, miniAppDesktopRuntime: () => runtime },
    )
    const callHostApi = async (operation: string, params: Record<string, unknown>) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify({ operation, params }), 'utf8')]),
        { method: 'POST', url: '/arkme-self/api', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } },
      )
      let statusCode = 200
      let rawBody = ''
      const res = {
        statusCode: 200,
        writableEnded: false,
        once: () => {},
        off: () => {},
        setHeader: () => {},
        getHeader: () => undefined,
        writeHead: (code: number) => { statusCode = code },
        end: (chunk?: string | Buffer) => {
          if (chunk) rawBody += chunk.toString()
          res.writableEnded = true
        },
      }
      await hostApiHandler(req as never, res as never)
      const parsed = JSON.parse(rawBody || '{}') as { ok?: boolean; value?: unknown; error?: { message?: string; code?: string } }
      return { statusCode: res.statusCode !== 200 ? res.statusCode : statusCode, parsed }
    }

    const dateLocate = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: session.sessionId,
      mode: 'date',
      date: '2026-12-23',
      timezone: 'Asia/Shanghai',
    })
    expect(dateLocate.statusCode).toBe(200)
    expect(dateLocate.parsed.value).toEqual({
      mode: 'date',
      date: '2026-12-23',
      messageUid: 'rec-cal-1',
      sendAtMillis: 1798075200000,
      recordOwnerUserId: 2002,
    })

    const wordsLocate = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: session.sessionId,
      mode: 'analysis_source',
      scope: 'conversation_words',
      resultId: 'res-w-1',
      messageSourceRef: 'src-w-1',
      timezone: 'Asia/Shanghai',
    })
    expect(wordsLocate.statusCode).toBe(200)
    expect(wordsLocate.parsed.value).toMatchObject({ mode: 'analysis_source', messageUid: 'msg-word-1', echoAccountScope: 'test:2002' })
    expect(wordsSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ accountScope: 'test:2002', sourceRef: 'opaque-signed-source-ref-1', resultId: 'res-w-1', messageSourceRef: 'src-w-1' }),
      expect.anything(),
    )

    const activityLocate = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: session.sessionId,
      mode: 'analysis_source',
      scope: 'conversation_activity',
      resultId: 'res-a-1',
      messageSourceRef: 'src-a-1',
      hour: 15,
      weekday: 3,
    })
    expect(activityLocate.statusCode).toBe(200)
    expect(activityLocate.parsed.value).toMatchObject({ mode: 'analysis_source', messageUid: 'msg-act-1', echoAccountScope: 'test:2002', echoHour: 15 })

    // Missing/invalid hour on activity locate must reject cleanly with 400 (never silently pass -1)
    const badHourLocate = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: session.sessionId,
      mode: 'analysis_source',
      scope: 'conversation_activity',
      resultId: 'res-a-1',
      messageSourceRef: 'src-a-1',
    })
    expect(badHourLocate.statusCode).toBe(400)
    expect(badHourLocate.parsed.error?.code).toBe('miniapp-locate-hour-invalid')

    // 8. verifyBoundConversationContext & locate enforce active account ownership
    expect(await runtime.verifyBoundConversationContext(session.sessionId)).toMatchObject({
      chatSessionUid: 'chat_secret_uid_999',
      sourceRef: 'opaque-signed-source-ref-1',
    })
    activeUserId = 9999
    expect(await runtime.verifyBoundConversationContext(session.sessionId)).toBeUndefined()
    const wrongAccountLocate = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: session.sessionId,
      mode: 'date',
      date: '2026-12-23',
    })
    expect(wrongAccountLocate.statusCode).toBe(403)
    expect(wrongAccountLocate.parsed.error?.code).toBe('miniapp-conversation-session-required')
  })

  it('enforces group_only / direct_only / selected_chats grant ranges against bound conversation context', async () => {
    const keyPair = makeSignedKeyPair()
    const customExtId = 'mp-11112222333344445555666677778888'
    const bundle = buildSignedBundle({ extensionId: customExtId, name: '第三方对话工具', keyPair })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (apiPath: string) => {
        if (apiPath === '/api/v1/extensions/resolve-install') return bundle.resolution as never
        if (apiPath === '/api/v1/miniapps/grants/list') return { items: [] } as never
        if (apiPath === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 2002,
      webPort: 39124,
      environment: 'test',
      trustedSigningKeys: { [keyPair.keyId]: keyPair.pubPem },
      cacheDirectory: makeTempDir('arkme-conv-range-'),
      fetchImpl: (async () => new Response(new Uint8Array(bundle.zipBuffer), { status: 200 })) as unknown as typeof fetch,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openCloud({
      extensionId: customExtId,
      conversationContext: {
        chatSessionUid: 'direct-chat-1',
        sourceRef: 'src-ref-direct-1',
        kind: 'direct',
        title: '私聊',
      },
    })
    expect(session.grantsConfirmed).toBe(false)

    // Confirm with group_only -> calling on a direct conversation must fail closed on BOTH bridge & locate
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'chat:read', range: 'group_only' }],
    })
    expect(await runtime.verifyBoundConversationChatRead(session.sessionId)).toBeUndefined()
    const deniedGroupOnly = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'g1', method: 'mp.data.chat.analysis.capabilities', params: {} },
    })
    expect(deniedGroupOnly.reply?.result.ok).toBe(false)
    expect(deniedGroupOnly.reply?.result.error?.code).toBe('permission_denied')

    // Confirm with selected_chats excluding direct-chat-1 -> fail closed
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['other-chat-2'] }],
    })
    expect(await runtime.verifyBoundConversationChatRead(session.sessionId)).toBeUndefined()
    const deniedSelected = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'g2', method: 'mp.data.chat.analysis.capabilities', params: {} },
    })
    expect(deniedSelected.reply?.result.ok).toBe(false)
    expect(deniedSelected.reply?.result.error?.code).toBe('permission_denied')

    // Confirm with selected_chats including direct-chat-1 -> allowed
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['direct-chat-1'] }],
    })
    expect(await runtime.verifyBoundConversationChatRead(session.sessionId)).toMatchObject({
      accountScope: 'test:2002',
    })
    const allowedSelected = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'g3', method: 'mp.data.chat.analysis.capabilities', params: {} },
    })
    expect(allowedSelected.reply?.result.ok).toBe(true)

    // F1 + F3: Verify conversationChatReadAuthorized and reading_date gating across unconfirmed & mismatched grants
    const nonOfficialBundle = buildSignedBundle({
      extensionId: 'mp-11112222333344445555666677778888',
      name: '待授权自定义日历',
      keyPair,
    })
    const unconfirmedRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (apiPath: string) => {
        if (apiPath === '/api/v1/extensions/resolve-install') return nonOfficialBundle.resolution as never
        if (apiPath === '/api/v1/miniapps/grants/list') return { items: [] } as never
        if (apiPath === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') return { ok: true, grant_revision: 1 } as never
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 2002,
      webPort: 39125,
      environment: 'test',
      trustedSigningKeys: { [keyPair.keyId]: keyPair.pubPem },
      cacheDirectory: makeTempDir('arkme-conv-unconfirmed-'),
      fetchImpl: vi.fn(async () => new Response(new Uint8Array(nonOfficialBundle.zipBuffer), { status: 200 })) as unknown as typeof fetch,
    })
    activeRuntimes.push(unconfirmedRuntime)

    const unconfirmedSession = await unconfirmedRuntime.openCloud({
      extensionId: 'mp-11112222333344445555666677778888',
      conversationContext: {
        chatSessionUid: 'group-chat-77',
        sourceRef: 'opaque-group-77',
        kind: 'group',
        title: '研发群',
        readingDate: '2026-12-24',
      },
    })
    // Before grant confirmation: conversationChatReadAuthorized MUST be false and reading_date MUST NOT leak
    expect(unconfirmedSession.grantsConfirmed).toBe(false)
    expect(unconfirmedSession.conversationChatReadAuthorized).toBe(false)
    const unconfirmedBridgeJs = await (await fetch(new URL('__arkme_desktop_mp_bridge__.js', unconfirmedSession.previewUrl), { headers: { 'Sec-Fetch-Dest': 'script' } })).text()
    expect(unconfirmedBridgeJs).not.toContain('2026-12-24')
    const unconfirmedCtx = await unconfirmedRuntime.handleBridgeCall({
      sessionId: unconfirmedSession.sessionId,
      envelope: { id: 'uc1', method: 'mp.conversation.getContext', params: {} },
    })
    expect((unconfirmedCtx.reply?.result.data as Record<string, unknown>)?.reading_date).toBeUndefined()

    // Grant direct_only on a group conversation -> range mismatch -> STILL unauthorized & no reading_date
    const wrongRangeSummary = await unconfirmedRuntime.confirmGrants({
      sessionId: unconfirmedSession.sessionId,
      grants: [{ scope: 'chat:read', range: 'direct_only' }],
    })
    expect(wrongRangeSummary.conversationChatReadAuthorized).toBe(false)
    const wrongRangeCtx = await unconfirmedRuntime.handleBridgeCall({
      sessionId: unconfirmedSession.sessionId,
      envelope: { id: 'uc2', method: 'mp.conversation.getContext', params: {} },
    })
    expect((wrongRangeCtx.reply?.result.data as Record<string, unknown>)?.reading_date).toBeUndefined()

    // Grant selected_chats missing current group -> STILL unauthorized
    const wrongSelectedSummary = await unconfirmedRuntime.confirmGrants({
      sessionId: unconfirmedSession.sessionId,
      grants: [{ scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['other-group'] }],
    })
    expect(wrongSelectedSummary.conversationChatReadAuthorized).toBe(false)

    // Grant group_only on group conversation -> NOW authorized & reading_date exposed
    const matchingSummary = await unconfirmedRuntime.confirmGrants({
      sessionId: unconfirmedSession.sessionId,
      grants: [{ scope: 'chat:read', range: 'group_only' }],
    })
    expect(matchingSummary.conversationChatReadAuthorized).toBe(true)
    const matchingCtx = await unconfirmedRuntime.handleBridgeCall({
      sessionId: unconfirmedSession.sessionId,
      envelope: { id: 'uc3', method: 'mp.conversation.getContext', params: {} },
    })
    expect(matchingCtx.conversationChatReadAuthorized).toBe(true)
    expect((matchingCtx.reply?.result.data as Record<string, unknown>)?.reading_date).toBe('2026-12-24')

    // R2-F1: Open sibling session for the same installation and narrow grant to direct_only ->
    // group session's live bridge verdict & verifyBoundConversationChatRead immediately flip to unauthorized!
    const siblingSession = await unconfirmedRuntime.openCloud({
      extensionId: 'mp-11112222333344445555666677778888',
      conversationContext: {
        chatSessionUid: 'direct-chat-99',
        sourceRef: 'opaque-direct-99',
        kind: 'direct',
        title: '私聊',
      },
    })
    await unconfirmedRuntime.confirmGrants({
      sessionId: siblingSession.sessionId,
      grants: [{ scope: 'chat:read', range: 'direct_only' }],
    })
    expect(await unconfirmedRuntime.verifyBoundConversationChatRead(unconfirmedSession.sessionId)).toBeUndefined()
    const afterSiblingNarrow = await unconfirmedRuntime.handleBridgeCall({
      sessionId: unconfirmedSession.sessionId,
      envelope: { id: 'uc4', method: 'mp.host.getSupportedActions', params: {} },
    })
    expect(afterSiblingNarrow.conversationChatReadAuthorized).toBe(false)
  })
})

describe('MiniApp personal conversation tool validator parity', () => {
  const baseManifest = {
    format: 'arkme-miniapp',
    format_version: 2,
    name: '对话工具',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '对话侧边栏工具单测描述',
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '12+',
    allowed_external_urls: [],
  }

  it('allows conversation:mount + chat:read without conversation:state or collections, and rejects shared state / collections conflicts', () => {
    const okRes = validateMiniAppManifest({
      ...baseManifest,
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂接对话工具栏入口' },
        { scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话统计数据' },
      ],
      conversation: { supported_kinds: ['direct', 'group'], default_mount_mode: 'all' },
    })
    expect(okRes.errors).toEqual([])

    const stateConflict = validateMiniAppManifest({
      ...baseManifest,
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂接对话工具栏入口' },
        { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '读写对话共享状态数据' },
        { scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话统计数据' },
      ],
      conversation: { supported_kinds: ['direct', 'group'], default_mount_mode: 'all' },
    })
    expect(stateConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    const collectionsConflict = validateMiniAppManifest({
      ...baseManifest,
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂接对话工具栏入口' },
        { scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话统计数据' },
      ],
      conversation: {
        supported_kinds: ['direct', 'group'],
        default_mount_mode: 'all',
        collections: { notes: { write_policy: 'any_member' } },
      },
    })
    expect(collectionsConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)
  })
})

describe('Conversation calendar & statistics MiniApp desktop config', () => {
  it('supports default-on toggle, instant rollback, per-account uninstall, cross-window storage sync, and environment ID resolution', () => {
    const store = new Map<string, string>()
    const listeners = new Set<(event: StorageEvent) => void>()
    const originalWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
        removeItem: (k: string) => { store.delete(k) },
      },
      addEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        if (type === 'storage') listeners.add(fn)
      },
    }
    try {
      const notified = vi.fn()
      const unsub = arkmeConversationCalendarMiniAppPref.subscribe(notified)
      expect(arkmeConversationCalendarMiniAppPref.isEnabled('test:2')).toBe(true)
      expect(arkmeConversationCalendarMiniAppPref.isUninstalled('test:2')).toBe(false)
      expect(arkmeConversationCalendarMiniAppPref.resolveExtensionId('prod')).toBe(OFFICIAL_CONVERSATION_CALENDAR_PROD_ID)
      expect(arkmeConversationCalendarMiniAppPref.resolveExtensionId('test')).toBe(OFFICIAL_CONVERSATION_CALENDAR_TEST_ID)

      // Cross-window storage event triggers subscriber notification
      for (const fn of listeners) {
        fn({ key: 'arkme.conversationCalendarMiniApp.enabled.v1:test:2' } as StorageEvent)
      }
      expect(notified).toHaveBeenCalledTimes(1)
      unsub()

      arkmeConversationCalendarMiniAppPref.setEnabled('test:2', false)
      expect(arkmeConversationCalendarMiniAppPref.isEnabled('test:2')).toBe(false)
      expect(arkmeConversationCalendarMiniAppPref.isEnabled('test:99')).toBe(true)
      arkmeConversationCalendarMiniAppPref.setEnabled('test:2', true)
      expect(arkmeConversationCalendarMiniAppPref.isEnabled('test:2')).toBe(true)

      arkmeConversationCalendarMiniAppPref.setUninstalled('test:2', true)
      expect(arkmeConversationCalendarMiniAppPref.isUninstalled('test:2')).toBe(true)

      expect(arkmeConversationStatisticsMiniAppPref.resolveExtensionId('prod')).toBe(OFFICIAL_CONVERSATION_STATISTICS_PROD_ID)
      expect(arkmeConversationStatisticsMiniAppPref.resolveExtensionId('test')).toBe(OFFICIAL_CONVERSATION_STATISTICS_TEST_ID)
      store.set('arkme.conversationStatisticsMiniApp.extensionId.v1', 'mp-abcdef0123456789abcdef0123456789')
      expect(arkmeConversationStatisticsMiniAppPref.resolveExtensionId('prod')).toBe('mp-abcdef0123456789abcdef0123456789')
      store.set('arkme.conversationStatisticsMiniApp.extensionId.v1', 'bad-id')
      expect(arkmeConversationStatisticsMiniAppPref.resolveExtensionId('prod')).toBe(OFFICIAL_CONVERSATION_STATISTICS_PROD_ID)
    } finally {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
  })
})

describe('Host API group conversation MiniApp resolve/hide/open & readingDate forwarding', () => {
  it('forwards kind="group" for regular group chats, attaches readingDate, and rejects team_delegation groups', async () => {
    const openCloud = vi.fn(async (input: Record<string, unknown>) => ({
      sessionId: 'sess-group-1',
      sourceKind: 'cloud' as const,
      extensionId: String(input.extensionId ?? ''),
      name: '对话日历',
      version: '2.0.0',
      bridgeVersion: '2.6.0',
      previewUrl: 'http://127.0.0.1:0/index.html',
      entryUrl: 'http://127.0.0.1:0/index.html',
      createdAt: Date.now(),
      grantsConfirmed: true,
      permissions: [],
      grantedPermissions: [],
      declaresNotification: false,
      conversationKind: 'group' as const,
    }))
    const resolveConversationMiniAppContext = vi.fn(async (input: { kind: string; sourceRef?: string; titleHint?: string }) => {
      if (input.sourceRef === 'delegated-group-ref') {
        throw new ArkmePluginError('miniapp-conversation-unsupported', '仅普通群聊支持该上下文', false, 403)
      }
      return {
        kind: input.kind as 'direct' | 'group',
        chatSessionUid: 'grp_uid_42',
        sourceRef: input.sourceRef ?? '',
        ...(input.titleHint ? { titleHint: input.titleHint } : {}),
      }
    })
    const extensionPost = vi.fn(async (apiPath: string) => {
      if (apiPath === '/api/v1/miniapps/conversation-mounts/resolve-for-conversation') {
        return {
          conversation_kind: 'group',
          items: [
            {
              // F4: Even if upstream mistakenly returns official common-groups in group chat, Host API MUST filter it out.
              extension_id: COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
              name: '共同群聊',
              icon_ref: '',
              presentation: 'sheet',
              sheet_expandable: true,
              is_installed: true,
              mounted_by_self: true,
              badge_count: 0,
              has_conversation_state: false,
            },
            {
              extension_id: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
              name: '对话日历',
              icon_ref: '',
              presentation: 'sheet',
              sheet_expandable: true,
              is_installed: true,
              mounted_by_self: true,
              badge_count: 0,
              has_conversation_state: false,
            },
            {
              extension_id: 'mp-965403c4bd78403fba4f4c864a00da9b',
              name: '对话待办',
              icon_ref: '',
              presentation: 'fullscreen',
              sheet_expandable: false,
              is_installed: true,
              mounted_by_self: true,
              badge_count: 1,
              has_conversation_state: true,
            },
          ],
        }
      }
      return { ok: true }
    })

    const hostApiHandler = createArkmeHostApi(
      {
        resolveConversationMiniAppContext,
        extensionPost,
      } as never,
      {
        expectedPort: 39123,
        miniAppDesktopRuntime: () => ({ openCloud } as never),
      },
    )
    const callHostApi = async (operation: string, params: Record<string, unknown>) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify({ operation, params }), 'utf8')]),
        { method: 'POST', url: '/arkme-self/api', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } },
      )
      let statusCode = 200
      let rawBody = ''
      const res = {
        statusCode: 200,
        writableEnded: false,
        once: () => {},
        off: () => {},
        setHeader: () => {},
        getHeader: () => undefined,
        writeHead: (code: number) => { statusCode = code },
        end: (chunk?: string | Buffer) => {
          if (chunk) rawBody += chunk.toString()
          res.writableEnded = true
        },
      }
      await hostApiHandler(req as never, res as never)
      const parsed = JSON.parse(rawBody || '{}') as { ok?: boolean; value?: unknown; error?: { message?: string; code?: string } }
      return { statusCode: res.statusCode !== 200 ? res.statusCode : statusCode, parsed }
    }

    // 1. resolve supports group
    const resolvedResp = await callHostApi('miniapps.conversation.resolve', { kind: 'group', sourceRef: 'group-ref-42' })
    expect(resolvedResp.statusCode).toBe(200)
    expect(resolveConversationMiniAppContext).toHaveBeenCalledWith(
      { kind: 'group', sourceRef: 'group-ref-42' },
      expect.any(AbortSignal),
    )
    const resolved = resolvedResp.parsed.value as { conversationKind: string; items: Array<{ extensionId: string }> }
    expect(resolved.conversationKind).toBe('group')
    expect(resolved.items.map((it) => it.extensionId)).toEqual([
      OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
      'mp-965403c4bd78403fba4f4c864a00da9b',
    ])
    expect(resolved.items.some((it) => it.extensionId === COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID)).toBe(false)

    // 2. open supports group conversationContext + forwards readingDate
    const openResp = await callHostApi('miniapps.desktop.open', {
      extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
      launchSource: 'desktop_conversation_calendar',
      conversationContext: { kind: 'group', sourceRef: 'group-ref-42', titleHint: '研发大群' },
      readingDate: '2026-12-23',
    })
    expect(openResp.statusCode).toBe(200)
    expect(openCloud).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
        conversationContext: expect.objectContaining({
          kind: 'group',
          chatSessionUid: 'grp_uid_42',
          sourceRef: 'group-ref-42',
          titleHint: '研发大群',
          readingDate: '2026-12-23',
        }),
      }),
    )

    // 3. hide supports group
    const hideResp = await callHostApi('miniapps.conversation.hide', {
      extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
      kind: 'group',
      sourceRef: 'group-ref-42',
    })
    expect(hideResp.statusCode).toBe(200)
    expect(extensionPost).toHaveBeenCalledWith(
      '/api/v1/miniapps/conversation-mounts/hide-in-conversation',
      expect.objectContaining({
        extension_id: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
        conversation_kind: 'group',
        chat_session_uid: 'grp_uid_42',
      }),
      expect.any(AbortSignal),
    )

    // 4. delegated group rejected
    const delegatedResp = await callHostApi('miniapps.conversation.resolve', { kind: 'group', sourceRef: 'delegated-group-ref' })
    expect(delegatedResp.parsed.ok).toBe(false)
    expect(delegatedResp.parsed.error?.message).toContain('仅普通群聊支持该上下文')
  })

  it('supports quick_note binding for official conversation-calendar MiniApp with strict chat fence and oldest-first date locate', async () => {
    const keyPair = makeSignedKeyPair()
    const calBundle = buildSignedBundle({
      extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
      name: '对话日历',
      version: '2.0.2',
      keyPair,
    })
    const otherBundle = buildSignedBundle({
      extensionId: OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
      name: '对话统计',
      version: '1.0.0',
      keyPair,
    })

    const runtimeInvokeCalls: Array<Record<string, unknown>> = []
    const loadBoundConversationStats = vi.fn(async ({ conversationContext }) => {
      expect(conversationContext.kind).toBe('quick_note')
      expect(conversationContext.sourceRef).toBe('self-source-ref')
      return {
        session_kind: 'quick_note' as const,
        message_count: 9,
        active_days: 2,
        mutual_active_days: 0,
        daily_data: [
          { date: '2026-12-20', count: 4 },
          { date: '2026-12-27', count: 5 },
        ],
      }
    })

    const extensionPost = vi.fn(async (apiPath: string, body: Record<string, unknown>) => {
      if (apiPath === '/api/v1/extensions/resolve-install') {
        const extId = String(body.extension_id ?? '')
        if (extId === OFFICIAL_CONVERSATION_CALENDAR_PROD_ID) {
          return {
            ...calBundle.resolution,
            // Simulate live PROD server returning open_policy=legacy so manual consent is triggered.
            open_policy: { policy_version: 'v2', mode: 'legacy', redline_safe: true },
          } as never
        }
        return otherBundle.resolution as never
      }
      if (apiPath === '/api/v1/miniapps/grants/list') return { items: [] } as never
      if (apiPath === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') return { ok: true, grant_revision: 1 } as never
      throw new Error(`unexpected extensionPost: ${apiPath}`)
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost,
      runtimeInvoke: async (body) => {
        runtimeInvokeCalls.push(body as unknown as Record<string, unknown>)
        return { ok: true, result: { leaked: true } }
      },
      currentUserId: async () => 2002,
      environment: 'prod',
      trustedSigningKeys: { [keyPair.keyId]: keyPair.pubPem },
      cacheDirectory: makeTempDir('arkme-qn-cal-cache-'),
      loadBoundConversationStats,
      fetchImpl: (async (url: string | URL) => {
        const u = String(url)
        const buf = u.includes(OFFICIAL_CONVERSATION_CALENDAR_PROD_ID) ? calBundle.zipBuffer : otherBundle.zipBuffer
        return new Response(new Uint8Array(buf), { status: 200 })
      }) as typeof fetch,
    })
    activeRuntimes.push(runtime)

    // 1. Non-calendar direct/group-only MiniApp MUST still be rejected for quick_note.
    await expect(runtime.openCloud({
      extensionId: OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-source-ref', titleHint: '发给自己' },
    })).rejects.toThrow(/未声明支持 quick_note/)

    // 2. Official 对话日历 (manifest supported_kinds=["direct","group"]) opens cleanly in quick_note.
    const opened = await runtime.openCloud({
      extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
      launchSource: 'desktop_quick_note_calendar',
      conversationContext: {
        kind: 'quick_note',
        sourceRef: 'self-source-ref',
        titleHint: '发给自己',
        readingDate: '2026-12-27',
      },
    })
    expect(opened.grantsConfirmed).toBe(false)
    expect(opened.conversationKind).toBe('quick_note')
    expect(opened.conversationChatReadAuthorized).toBe(false)

    // 3. Grant with conversation:mount range="conversation" and even direct_only chat:read (parity with iOS quick_note).
    const granted = await runtime.confirmGrants({
      sessionId: opened.sessionId,
      grants: [
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'chat:read', range: 'direct_only' },
      ],
    })
    expect(granted.grantsConfirmed).toBe(true)
    expect(granted.conversationChatReadAuthorized).toBe(true)

    // 4. mp.conversation.getContext returns quick_note + reading_date.
    const ctxCall = await runtime.handleBridgeCall({
      sessionId: opened.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-qn-ctx', method: 'mp.conversation.getContext', params: {} },
    })
    expect((ctxCall.reply as { result: { ok: boolean; data: Record<string, unknown> } }).result).toMatchObject({
      ok: true,
      data: {
        mounted_in_conversation: true,
        conversation_kind: 'quick_note',
        conversation_title: '发给自己',
        reading_date: '2026-12-27',
      },
    })

    // 5. mp.data.chat.stats uses localBoundConversationStats and returns session_kind="quick_note".
    const statsCall = await runtime.handleBridgeCall({
      sessionId: opened.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-qn-stats', method: 'mp.data.chat.stats', params: {} },
    })
    expect(loadBoundConversationStats).toHaveBeenCalledTimes(1)
    expect((statsCall.reply as { result: { ok: boolean; data: Record<string, unknown> } }).result).toMatchObject({
      ok: true,
      data: {
        session_kind: 'quick_note',
        message_count: 9,
        active_days: 2,
        mutual_active_days: 0,
        daily_data: [
          { date: '2026-12-20', count: 4 },
          { date: '2026-12-27', count: 5 },
        ],
      },
    })

    // 6. Strict fail-closed fence: non-stats chat methods or explicit chat_session_uid are blocked and NEVER hit runtimeInvoke.
    const queryCall = await runtime.handleBridgeCall({
      sessionId: opened.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-qn-q', method: 'mp.data.chat.queryMessages', params: {} },
    })
    expect((queryCall.reply as { result: { ok: boolean; error: { code: string } } }).result).toMatchObject({
      ok: false,
      error: { code: 'permission_denied' },
    })
    const spoofCall = await runtime.handleBridgeCall({
      sessionId: opened.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-qn-spoof', method: 'mp.data.chat.stats', params: { chat_session_uid: 'chat-secret' } },
    })
    expect((spoofCall.reply as { result: { ok: boolean; error: { code: string } } }).result).toMatchObject({
      ok: false,
      error: { code: 'permission_denied' },
    })
    expect(runtimeInvokeCalls).toHaveLength(0)

    // 7. Host route miniapps.desktop.resolve-conversation-locate resolves quick_note date via oldestFirst calendarRecords, and blocks analysis_source.
    const calendarRecords = vi.fn(async () => ({
      scope: 'send_to_self',
      bucketDate: '2026-12-20',
      timezone: 'Asia/Shanghai',
      refreshedAtMillis: Date.now(),
      items: [{ recordUid: 'rec-oldest-1', sendAtMillis: 1797724800000 }],
      hasMore: false,
    }))
    const hostApiHandler = createArkmeHostApi(
      { calendarRecords } as never,
      { expectedPort: 39123, miniAppDesktopRuntime: () => runtime },
    )
    const callHostApi = async (operation: string, params: Record<string, unknown>) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify({ operation, params }), 'utf8')]),
        { method: 'POST', url: '/arkme-self/api', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } },
      )
      let statusCode = 200
      let rawBody = ''
      const res = {
        statusCode: 200,
        writableEnded: false,
        once: () => {},
        off: () => {},
        setHeader: () => {},
        getHeader: () => undefined,
        writeHead: (code: number) => { statusCode = code },
        end: (chunk?: string | Buffer) => {
          if (chunk) rawBody += chunk.toString()
          res.writableEnded = true
        },
      }
      await hostApiHandler(req as never, res as never)
      return { statusCode: res.statusCode !== 200 ? res.statusCode : statusCode, parsed: JSON.parse(rawBody || '{}') }
    }

    const locateResp = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: opened.sessionId,
      mode: 'date',
      date: '2026-12-20',
      timezone: 'Asia/Shanghai',
    })
    expect(locateResp.statusCode).toBe(200)
    expect(calendarRecords).toHaveBeenCalledWith(expect.objectContaining({
      sourceRef: 'self-source-ref',
      bucketDate: '2026-12-20',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
    }))
    expect(locateResp.parsed.value).toEqual({
      mode: 'date',
      date: '2026-12-20',
      messageUid: 'rec-oldest-1',
      sendAtMillis: 1797724800000,
    })

    const analysisResp = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: opened.sessionId,
      mode: 'analysis_source',
      scope: 'conversation_words',
      resultId: 'res-1',
      messageSourceRef: 'src-1',
    })
    expect(analysisResp.parsed.ok).toBe(false)
    expect(analysisResp.parsed.error?.code).toBe('miniapp-locate-mode-unsupported')

    // Empty date on quick_note returns 404 miniapp-locate-date-empty.
    calendarRecords.mockResolvedValueOnce({
      scope: 'send_to_self',
      bucketDate: '2026-12-21',
      timezone: 'Asia/Shanghai',
      refreshedAtMillis: Date.now(),
      items: [],
      hasMore: false,
    })
    const emptyDateResp = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: opened.sessionId,
      mode: 'date',
      date: '2026-12-21',
      timezone: 'Asia/Shanghai',
    })
    expect(emptyDateResp.statusCode).toBe(404)
    expect(emptyDateResp.parsed.error?.code).toBe('miniapp-locate-date-empty')
  })
})
