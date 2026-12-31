// PARITY_SPEC: docs/feature-parity/unified-tag-space-miniapp.md
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  arkmeTagSpaceMiniAppPref,
  isOfficialTagSpaceMiniAppId,
  OFFICIAL_TAG_SPACE_PROD_ID,
  OFFICIAL_TAG_SPACE_TEST_ID,
  resolveTagSpaceMiniAppExtensionId,
} from '../../src/client/tag-space-miniapp-config.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { createArkmeHostApi } from '../../src/host-api.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION } from '../../src/miniapps/types.js'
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
    keyId: 'test-ed25519-tag-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

function buildTagSpaceBundle(options: {
  extensionId: string
  keyPair: ReturnType<typeof makeSignedKeyPair>
  includeTagManage?: boolean
}) {
  const dir = makeTempDir('arkme-tag-space-mp-')
  mkdirSync(dir, { recursive: true })
  const permissions: Array<Record<string, unknown>> = [
    { scope: 'record:read', required: true, default_range: 'all', reason: '读取个人标签' },
    { scope: 'chat:read', required: false, default_range: 'all', reason: '读取私聊群聊标签' },
    { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在会话中打开标签空间' },
  ]
  if (options.includeTagManage !== false) {
    permissions.push({ scope: 'tag:manage', required: false, default_range: 'all', reason: '消除或恢复误识别标签' })
  }
  const manifestObj = {
    format: 'arkme-miniapp',
    format_version: 2,
    name: '标签空间',
    version: '1.1.0',
    min_bridge_version: '2.11.0',
    description: '统一查看与整理多级标签空间',
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '12+',
    display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
    permissions,
    conversation: {
      supported_kinds: ['direct', 'group', 'quick_note'],
      default_mount_mode: 'none',
    },
    allowed_external_urls: [],
  }
  writeFileSync(path.join(dir, 'manifest.json'), Buffer.from(JSON.stringify(manifestObj), 'utf8'))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><h1>Tag Space</h1></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

  const packed = packMiniAppDirectoryToZip(dir)
  const publishedAt = 1798075000000
  const canonical = {
    format_version: 4,
    artifact_kind: 'arkme-miniapp',
    extension_id: options.extensionId,
    version: '1.1.0',
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: packed.artifactSha256,
    manifest_sha256: packed.manifestSha256,
    published_at: publishedAt,
    signing_key_id: options.keyPair.keyId,
  }
  return {
    zipBuffer: packed.zipBytes,
    resolution: {
      extension_id: options.extensionId,
      version: '1.1.0',
      artifact_url: `https://cdn.example.invalid/${options.extensionId}.zip`,
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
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
  arkmeUi.hideTagSpace()
})

describe('Desktop Tag Space v1.1.0 & tag:manage bridge', () => {
  it('advertises bridge 2.15.0 (superset of 2.11.0) and validates tag:manage manifest constraints', () => {
    expect(DESKTOP_MINIAPP_BRIDGE_VERSION).toBe('2.15.0')
    expect(resolveTagSpaceMiniAppExtensionId('prod:11')).toBe(OFFICIAL_TAG_SPACE_PROD_ID)
    expect(resolveTagSpaceMiniAppExtensionId('test:11')).toBe(OFFICIAL_TAG_SPACE_TEST_ID)
    expect(isOfficialTagSpaceMiniAppId(OFFICIAL_TAG_SPACE_PROD_ID, 'prod')).toBe(true)
    expect(arkmeTagSpaceMiniAppPref.isEnabled('prod:11')).toBe(true)

    const valid = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '标签空间',
      version: '1.1.0',
      min_bridge_version: '2.11.0',
      description: '统一查看与整理多级标签空间',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '12+',
      permissions: [
        { scope: 'record:read', required: true, default_range: 'all', reason: '读取个人标签' },
        { scope: 'tag:manage', required: false, default_range: 'all', reason: '消除或恢复误识别标签' },
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在会话中打开' },
      ],
      conversation: { supported_kinds: ['direct', 'group', 'quick_note'], default_mount_mode: 'none' },
      allowed_external_urls: [],
    })
    expect(valid.errors).toEqual([])

    const lowBridge = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '标签空间',
      version: '1.1.0',
      min_bridge_version: '2.10.0',
      description: '统一查看与整理多级标签空间',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '12+',
      permissions: [
        { scope: 'record:read', required: true, default_range: 'all', reason: '读取个人标签' },
        { scope: 'tag:manage', required: false, default_range: 'all', reason: '消除或恢复误识别标签' },
      ],
      allowed_external_urls: [],
    })
    expect(lowBridge.errors.some((e) => e.code === 'manifest_tag_manage_min_bridge_too_low')).toBe(true)

    const strictIsolated = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '隔离标签',
      version: '1.1.0',
      min_bridge_version: '2.11.0',
      privacy_tier: 'strict_isolated',
      description: '强隔离模式下禁止 tag:manage',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '12+',
      permissions: [
        { scope: 'record:read', required: true, default_range: 'all', reason: '读取个人标签' },
        { scope: 'tag:manage', required: false, default_range: 'all', reason: '消除标签' },
      ],
      allowed_external_urls: [],
    })
    expect(strictIsolated.errors.some((e) => e.code === 'manifest_strict_isolated_scope_forbidden')).toBe(true)

    const requiredTagManage = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '标签空间',
      version: '1.1.0',
      min_bridge_version: '2.11.0',
      description: 'tag:manage 必须为可选权限',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '12+',
      permissions: [
        { scope: 'record:read', required: true, default_range: 'all', reason: '读取个人标签' },
        { scope: 'tag:manage', required: true, default_range: 'all', reason: '消除标签' },
      ],
      allowed_external_urls: [],
    })
    expect(requiredTagManage.errors.some((e) => e.code === 'manifest_tag_manage_must_be_optional')).toBe(true)
  })

  it('tracks showTagSpace/hideTagSpace launch params and clears stale params on bare reopen', () => {
    arkmeUi.showTagSpace({ tag: '设计/规范', isSelf: true, entrySource: 'desktop_nav_tags' })
    const snap = arkmeUi.getViewSnapshot()
    expect(snap.tagSpaceOpen).toBe(true)
    expect(snap.tagSpaceLaunchParams).toEqual({
      tag: '设计/规范',
      is_self: 'true',
      entry_source: 'desktop_nav_tags',
    })
    // Subsequent bare showTagSpace() must NOT inherit stale tagSpaceLaunchParams.
    arkmeUi.showTagSpace()
    const snapBare = arkmeUi.getViewSnapshot()
    expect(snapBare.tagSpaceOpen).toBe(true)
    expect(snapBare.tagSpaceLaunchParams).toBeUndefined()
    arkmeUi.hideTagSpace()
    expect(arkmeUi.getViewSnapshot().tagSpaceOpen).toBeUndefined()
  })

  it('dispatches all 6 mp.data.tag.* methods, enforces tag:manage & conversation fence, and allows quick_note record locate without chat:read', async () => {
    const keyPair = makeSignedKeyPair()
    const bundle = buildTagSpaceBundle({ extensionId: OFFICIAL_TAG_SPACE_TEST_ID, keyPair })
    const runtimeCalls: Array<{ operation_id: string; input: Record<string, unknown> }> = []

    const extensionPost = vi.fn(async (apiPath: string) => {
      if (apiPath === '/api/v1/extensions/resolve-install') return bundle.resolution as never
      if (apiPath === '/api/v1/miniapps/grants/list') return { items: [] } as never
      if (apiPath === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') return { ok: true, grant_revision: 1 } as never
      return {} as never
    })
    const runtimeInvoke = vi.fn(async (body: { operation_id: string; input: Record<string, unknown> }) => {
      runtimeCalls.push({ operation_id: body.operation_id, input: body.input })
      return {
        ok: true as const,
        result: {
          items: [{ sequence: 9, chat_session_uid: 'chat_bound_1', text_preview: '#工作 同步' }],
          applied_count: 1,
          has_more: false,
        },
      }
    })

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
      if (target === bundle.resolution.artifact_url) {
        return new Response(new Uint8Array(bundle.zipBuffer), { status: 200 })
      }
      throw new Error(`unexpected fetch: ${target}`)
    }) as unknown as typeof fetch

    const runtime = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory: makeTempDir('arkme-tag-cache-'),
      webPort: 39124,
      environment: 'test',
      currentUserId: async () => 11,
      trustedSigningKeys: { [keyPair.keyId]: keyPair.pubPem },
      extensionPost,
      fetchImpl,
      runtimeInvoke,
    })
    activeRuntimes.push(runtime)

    // 1. Open bound to quick_note WITHOUT chat:read grant (record:read + conversation:mount only).
    const qnSession = await runtime.openCloud({
      extensionId: OFFICIAL_TAG_SPACE_TEST_ID,
      conversationContext: {
        kind: 'quick_note',
        chatSessionUid: '',
        sourceRef: 'self_quick_note',
        title: '快记',
      },
    })
    await runtime.confirmGrants({
      sessionId: qnSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })

    // Without tag:manage, suppress must be denied while listSuppressed succeeds.
    const deniedSuppress = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-1',
        method: 'mp.data.tag.suppress',
        params: { items: [{ scope: 'global_tag', tag_path: 'include' }] },
      },
    })
    expect(deniedSuppress.reply?.result.ok).toBe(false)
    expect(deniedSuppress.reply?.result.error?.code).toBe('permission_denied')

    const okListSuppressed = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-2',
        method: 'mp.data.tag.listSuppressed',
        params: { limit: 20 },
      },
    })
    expect(okListSuppressed.reply?.result.ok).toBe(true)

    // quick_note record locate verification succeeds with record:read (range=all) alone,
    // and rejects narrowed range=topics to prevent cross-topic record probing.
    const qnRecordLocate = await runtime.verifyBoundConversationQuickNoteRecordRead(qnSession.sessionId)
    expect(qnRecordLocate?.context.kind).toBe('quick_note')
    const qnChatLocate = await runtime.verifyBoundConversationChatRead(qnSession.sessionId)
    expect(qnChatLocate).toBeUndefined()

    await runtime.confirmGrants({
      sessionId: qnSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'topics', allowed_topic_uids: ['topic-a'] },
        { scope: 'chat:read', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })
    // Narrowed record:read=topics must be rejected for both quick_note record locate (even when chat:read=all is granted!)
    // and mp.data.tag.listSuppressed.
    expect(await runtime.verifyBoundConversationQuickNoteRecordRead(qnSession.sessionId)).toBeUndefined()
    const deniedTopicsSuppressed = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-2-topics',
        method: 'mp.data.tag.listSuppressed',
        params: { limit: 20 },
      },
    })
    expect(deniedTopicsSuppressed.reply?.result.ok).toBe(false)
    expect(deniedTopicsSuppressed.reply?.result.error?.code).toBe('permission_denied')

    // Host route: resolve-conversation-locate for quick_note mode='record' and group mode='sequence'.
    await runtime.confirmGrants({
      sessionId: qnSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })
    const mockService = {
      personalRecordDetail: vi.fn(async (uid: string) =>
        uid === 'rec-ok-1' ? { itemUid: 'rec-ok-1', status: 1, sendAtMillis: 1700000000000 } : null,
      ),
      readSource: vi.fn(async () => ({
        items: [{ itemUid: 'msg-seq-42', sequence: 42, sendAtMillis: 1700000001000, recordOwnerUserId: 99 }],
      })),
    }
    const hostApiHandler = createArkmeHostApi(
      mockService as never,
      { expectedPort: 39124, miniAppDesktopRuntime: () => runtime },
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
      const parsed = rawBody ? JSON.parse(rawBody) : {}
      return { statusCode, body: parsed }
    }

    const recRes = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: qnSession.sessionId,
      mode: 'record',
      recordUid: 'rec-ok-1',
    })
    expect(recRes.statusCode).toBe(200)
    expect(recRes.body.value).toEqual({ mode: 'record', messageUid: 'rec-ok-1', sendAtMillis: 1700000000000 })
    const seqOnQn = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: qnSession.sessionId,
      mode: 'sequence',
      sequence: 42,
    })
    expect(seqOnQn.statusCode).toBeGreaterThanOrEqual(400)

    // Grant tag:manage -> suppress & restore succeed.
    await runtime.confirmGrants({
      sessionId: qnSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'tag:manage', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })
    const okSuppress = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-3',
        method: 'mp.data.tag.suppress',
        params: { items: [{ scope: 'global_tag', tag_path: 'include' }] },
      },
    })
    expect(okSuppress.reply?.result.ok).toBe(true)

    const okRestore = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-4',
        method: 'mp.data.tag.restore',
        params: { items: [{ scope: 'global_tag', tag_path: 'include', expected_revision: 1 }] },
      },
    })
    expect(okRestore.reply?.result.ok).toBe(true)

    // quick_note must still reject conversationMessages even if chat:read were granted.
    await runtime.confirmGrants({
      sessionId: qnSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'chat:read', range: 'all' },
        { scope: 'tag:manage', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })
    const deniedConvOnQn = await runtime.handleBridgeCall({
      sessionId: qnSession.sessionId,
      envelope: {
        id: 'req-5',
        method: 'mp.data.tag.conversationMessages',
        params: { tag_path: '工作' },
      },
    })
    expect(deniedConvOnQn.reply?.result.ok).toBe(false)
    expect(deniedConvOnQn.reply?.result.error?.code).toBe('permission_denied')

    // 2. Open bound to a group conversation -> conversationMessages enforces fence & strips chat_session_uid.
    const groupSession = await runtime.openCloud({
      extensionId: OFFICIAL_TAG_SPACE_TEST_ID,
      conversationContext: {
        kind: 'group',
        chatSessionUid: 'chat_bound_1',
        sourceRef: 'group_ref_1',
        title: '项目讨论组',
      },
    })
    await runtime.confirmGrants({
      sessionId: groupSession.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'chat:read', range: 'all' },
        { scope: 'tag:manage', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
      ],
    })

    const spoofed = await runtime.handleBridgeCall({
      sessionId: groupSession.sessionId,
      envelope: {
        id: 'req-6',
        method: 'mp.data.tag.conversationMessages',
        params: { tag_path: '工作', chat_session_uid: 'chat_other_99' },
      },
    })
    expect(spoofed.reply?.result.ok).toBe(false)
    expect(spoofed.reply?.result.error?.code).toBe('permission_denied')

    const okConvMsgs = await runtime.handleBridgeCall({
      sessionId: groupSession.sessionId,
      envelope: {
        id: 'req-7',
        method: 'mp.data.tag.conversationMessages',
        params: { tag_path: '工作' },
      },
    })
    expect(okConvMsgs.reply?.result.ok).toBe(true)
    const lastCall = runtimeCalls[runtimeCalls.length - 1]
    expect(lastCall?.operation_id).toBe('queryConversationTagMessages')
    expect(lastCall?.input.chat_session_uid).toBe('chat_bound_1')
    const items = (okConvMsgs.reply?.result.data as { items?: Array<Record<string, unknown>> })?.items ?? []
    expect(items[0]?.chat_session_uid).toBeUndefined()

    // tree/records in a bound conversation do NOT get overwritten with chat_session_uid.
    const okTree = await runtime.handleBridgeCall({
      sessionId: groupSession.sessionId,
      envelope: {
        id: 'req-8',
        method: 'mp.data.tag.tree',
        params: { include_chat: true },
      },
    })
    expect(okTree.reply?.result.ok).toBe(true)
    const treeCall = runtimeCalls[runtimeCalls.length - 1]
    expect(treeCall?.operation_id).toBe('queryTagTree')
    expect(treeCall?.input.chat_session_uid).toBeUndefined()

    // Host route: group mode='sequence' locate succeeds on matching sequence and rejects missing sequence.
    const seqRes = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: groupSession.sessionId,
      mode: 'sequence',
      sequence: 42,
    })
    expect(seqRes.statusCode).toBe(200)
    expect(seqRes.body.value).toEqual({
      mode: 'sequence',
      messageUid: 'msg-seq-42',
      sendAtMillis: 1700000001000,
      recordOwnerUserId: 99,
    })
    const seqMissing = await callHostApi('miniapps.desktop.resolve-conversation-locate', {
      sessionId: groupSession.sessionId,
      mode: 'sequence',
      sequence: 999,
    })
    expect(seqMissing.statusCode).toBe(404)
  })
})
