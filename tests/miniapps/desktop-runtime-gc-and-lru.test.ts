import { generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopChatArchiveBridge } from '../../src/miniapps/chat-import-host-bridge.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { pruneCacheDirectories, touchCacheDirectoryAsync } from '../../src/miniapps/desktop-runtime/bundle-store.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'

const tempDirs: string[] = []
const runtimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeExtId(index: number): string {
  return `mp-${index.toString(16).padStart(32, '0')}`
}

function makeBundleDir(cacheDir: string, dirName: string, payloadBytes: number, mtimeSec: number): string {
  const dir = path.join(cacheDir, dirName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), '{}')
  writeFileSync(path.join(dir, 'bundle.bin'), Buffer.alloc(payloadBytes, 0x61))
  const t = new Date(mtimeSec * 1000)
  utimesSync(dir, t, t)
  return dir
}

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'gc-lru-test-key-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

function buildSignedBundle(extensionId: string, version: string, extraPaddingBytes = 0) {
  const srcDir = makeTempDir('arkme-gc-src-')
  const manifestObj = {
    format: 'arkme-miniapp',
    format_version: 2,
    name: `GC Test ${version}`,
    version,
    min_bridge_version: '2.0.0',
    description: 'cache GC integration test',
    entry: 'index.html',
    icon: 'icon.png',
    allowed_external_urls: [],
    permissions: [],
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj))
  writeFileSync(path.join(srcDir, 'manifest.json'), manifestBytes)
  writeFileSync(path.join(srcDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  writeFileSync(path.join(srcDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  if (extraPaddingBytes > 0) {
    writeFileSync(path.join(srcDir, 'data.json'), JSON.stringify({ pad: 'x'.repeat(extraPaddingBytes) }))
  }
  const packed = packMiniAppDirectoryToZip(srcDir)
  return {
    extensionId,
    version,
    zipBuffer: packed.zipBytes,
    artifactSha256: packed.artifactSha256,
    manifestSha256: packed.manifestSha256,
  }
}

function makeLocalAppDir(options?: { withActivity?: boolean; withConversationMount?: boolean; withDelete?: boolean }): string {
  const dir = makeTempDir('arkme-lru-app-')
  const permissions: Array<{ scope: string; required: boolean; default_range: string; reason: string }> = []
  if (options?.withDelete) {
    permissions.push({ scope: 'arrangement:delete', required: false, default_range: 'all', reason: 'delete test' })
  }
  if (options?.withActivity) {
    permissions.push({ scope: 'activity:write', required: false, default_range: 'all', reason: 'activity test' })
  }
  if (options?.withConversationMount) {
    permissions.push({ scope: 'conversation:mount', required: true, default_range: 'conversation', reason: 'mount test' })
  }
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: 'LRU App',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: 'session LRU eviction test',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      ...(options?.withConversationMount ? { conversation: { supported_kinds: ['direct'] } } : {}),
    permissions,
    }),
  )
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  return dir
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('desktop-runtime cacheDir quota LRU GC', () => {
  it('evicts oldest unpacked directories by entry count and byte quota while protecting grants, non-bundle dirs, symlinks, active sessions, and TOCTOU targets', async () => {
    const cacheDir = makeTempDir('arkme-gc-cache-')
    const outsideDir = makeTempDir('arkme-gc-outside-')
    const outsideSecret = path.join(outsideDir, 'keep.txt')
    writeFileSync(outsideSecret, 'never delete')

    const grantsPath = path.join(cacheDir, 'grants-v1.json')
    writeFileSync(grantsPath, '{"version":1}')
    const tmpPath = path.join(cacheDir, 'grants-v1.json.123.tmp')
    writeFileSync(tmpPath, '{}')
    const userDir = path.join(cacheDir, 'custom-user-dir')
    mkdirSync(userDir, { recursive: true })
    writeFileSync(path.join(userDir, 'note.txt'), 'keep me')
    const symlinkName = `${makeExtId(99)}-1.0.0-aaaaaaaaaaaa`
    symlinkSync(outsideDir, path.join(cacheDir, symlinkName))

    const d1Name = `${makeExtId(1)}-1.0.0-111111111111`
    const d2Name = `${makeExtId(2)}-1.0.0-222222222222`
    const d3Name = `sys-contacts-${makeExtId(3)}-1.0.0-333333333333`
    const d4Name = `${makeExtId(4)}-1.0.0-444444444444`

    const d1 = makeBundleDir(cacheDir, d1Name, 1024, 100) // oldest, protected
    const d2 = makeBundleDir(cacheDir, d2Name, 1024, 200) // second oldest, evictable
    const d3 = makeBundleDir(cacheDir, d3Name, 1024, 300) // third oldest, evictable
    const d4 = makeBundleDir(cacheDir, d4Name, 1024, 400) // newest

    // Entry-count eviction: protect d1 (active session / extracting), maxEntries = 2 -> evict oldest 2 evictable dirs.
    // Simulate d2 becoming protected right before deletion (TOCTOU guard) on the second check!
    // So d1 & d2 survive while d3 and d4 are evicted to reach maxEntries=2.
    let checks = 0
    const resEntries = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 2,
      maxBytes: 1024 * 1024,
      getProtectedDirs: () => {
        checks += 1
        return checks >= 2 ? [d1, d2] : [d1]
      },
    })
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)
    expect(existsSync(d3)).toBe(false)
    expect(existsSync(d4)).toBe(false)
    expect(resEntries.removed).toEqual([d3Name, d4Name])
    expect(existsSync(grantsPath)).toBe(true)
    expect(existsSync(tmpPath)).toBe(true)
    expect(existsSync(userDir)).toBe(true)
    expect(existsSync(outsideSecret)).toBe(true)

    // Byte-quota eviction + touchCacheDirectoryAsync recency refresh:
    // Add d5 (newer than original d2=200), then refresh d2 so d2 becomes newer than d5.
    // maxBytes=2200 keeps d1 (protected) + refreshed d2, evicting d5!
    const d5Name = `${makeExtId(5)}-1.0.0-555555555555`
    const d5 = makeBundleDir(cacheDir, d5Name, 1024, 500)
    await touchCacheDirectoryAsync(d2)
    expect(statSync(d2).mtimeMs).toBeGreaterThan(statSync(d5).mtimeMs)

    const resBytes = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 10,
      maxBytes: 2200,
      getProtectedDirs: () => [d1],
    })
    expect(resBytes.removed).toEqual([d5Name])
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)
    expect(existsSync(d5)).toBe(false)
    expect(existsSync(grantsPath)).toBe(true)
    expect(existsSync(outsideSecret)).toBe(true)
  })

  it('automatically prunes old unpacked cloud bundles after openCloud while keeping the active session rootDir and grants-v1.json', async () => {
    const cacheDir = makeTempDir('arkme-gc-rt-cache-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(10), '1.0.0', 2048)
    const b2 = buildSignedBundle(makeExtId(11), '1.0.0', 2048)
    const b3 = buildSignedBundle(makeExtId(12), '1.0.0', 2048)
    const bundles = new Map([b1, b2, b3].map((b) => [b.extensionId, b]))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          const extId = String(body.extension_id ?? '')
          const b = bundles.get(extId)!
          const publishedAt = 1735000000
          const envelope = {
            format_version: 4,
            artifact_kind: 'arkme-miniapp',
            extension_id: b.extensionId,
            version: b.version,
            execution_model: 'arkme-miniapp-webview',
            artifact_sha256: b.artifactSha256,
            manifest_sha256: b.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
          }
          return {
            extension_id: b.extensionId,
            version: b.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://example.invalid/${b.extensionId}.zip`,
            artifact_sha256: b.artifactSha256,
            manifest_sha256: b.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
            signature: key.signEnvelope(envelope),
          } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 42,
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 2,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const extId = path.basename(String(url), '.zip')
        const b = bundles.get(extId)!
        return new Response(new Uint8Array(b.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(runtime)

    writeFileSync(path.join(cacheDir, 'grants-v1.json'), '{"version":1,"records":[]}')

    const s1 = await runtime.openCloud({ extensionId: b1.extensionId })
    // Destroy s1 so its unpacked directory is eligible for eviction once quota exceeds 2
    runtime.destroySession(s1.sessionId)
    await new Promise((r) => setTimeout(r, 20))

    const s2 = await runtime.openCloud({ extensionId: b2.extensionId })
    await new Promise((r) => setTimeout(r, 20))
    const s3 = await runtime.openCloud({ extensionId: b3.extensionId })

    // close() waits for the single-flight async cache prune to settle cleanly
    await runtime.close()
    runtimes.pop()

    const dirs = readdirSync(cacheDir).filter((name) => name.startsWith('mp-'))
    expect(dirs.length).toBe(2)
    expect(dirs).toContain(`${b2.extensionId}-${b2.version}-${b2.artifactSha256.slice(0, 12)}`)
    expect(dirs).toContain(`${b3.extensionId}-${b3.version}-${b3.artifactSha256.slice(0, 12)}`)
    expect(dirs).not.toContain(`${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`)
    expect(existsSync(path.join(cacheDir, 'grants-v1.json'))).toBe(true)
    expect(s2.sessionId).not.toBe(s3.sessionId)
  })
})

describe('desktop-runtime sessions LRU eviction closure', () => {
  it('fully finalizes activities, closes visits, clears pending confirmations, aborts in-flight archive media, and resets latestSessionId when >24 sessions evict the oldest session', async () => {
    const closeCalls: Array<{ sessionId?: string }> = []
    const finalizedSummaries: Array<{ activityId?: string; metrics?: Record<string, unknown> }> = []
    let mediaAborted = false
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 7,
      webPort: 18999,
      activityLedger: {
        recordMiniAppOpen: vi.fn(() => true),
        recordMiniAppClose: vi.fn((input) => {
          closeCalls.push(input)
          return true
        }),
        recordMiniAppActivitySummary: vi.fn((input) => {
          finalizedSummaries.push(input)
          return true
        }),
        discardOpenActivityActions: vi.fn(),
        syncPolicy: vi.fn(async () => ({ enabled: true, policyVersion: 1, actions: {} } as never)),
      },
      chatArchiveBridge: {
        queryDingtalkArchive: async () => ({ items: [] }),
        manageDingtalkArchive: async () => ({}),
        queryWechatImport: async () => ({ items: [] }),
        manageWechatImport: async () => ({}),
        readArchiveMedia: async (_opaqueRef, signal) => {
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              mediaAborted = true
              resolve()
              return
            }
            signal?.addEventListener('abort', () => {
              mediaAborted = true
              resolve()
            }, { once: true })
          })
          return { data: Buffer.from([1, 2, 3]), mimeType: 'image/png' }
        },
      },
    })
    runtimes.push(runtime)

    const primaryDir = makeLocalAppDir({ withActivity: true, withDelete: true })
    const convDir = makeLocalAppDir({ withConversationMount: true })

    // Session #1 becomes latestSessionId
    const s1 = await runtime.openLocal({ distDir: primaryDir, extensionId: makeExtId(100) })
    await runtime.confirmGrants({
      sessionId: s1.sessionId,
      grants: [
        { scope: 'activity:write', range: 'all' },
        { scope: 'arrangement:delete', range: 'all' },
      ],
    })
    expect(runtime.getLatestSession()?.sessionId).toBe(s1.sessionId)
    runtime.openUsageSession({ sessionId: s1.sessionId, visitId: 'visit-s1' })

    // Start an open activity belonging to s1 (must be finalized on LRU eviction)
    const beginRes = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      visitId: 'visit-s1',
      envelope: {
        v: 1,
        type: 'request',
        id: 'act-1',
        source: 'web',
        target: 'host',
        method: 'mp.activity.begin',
        params: { kind: 'practice', target_name: 'LRU Test' },
      },
    })
    const beginData = (beginRes.reply?.result as { ok: boolean; data?: { activity_id?: string } })
    expect(beginData.ok).toBe(true)
    const startedActivityId = beginData.data?.activity_id
    expect(startedActivityId).toBeTruthy()

    // Create a pending confirmation belonging to s1
    const confirmPromptRes = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'del-1',
        source: 'web',
        target: 'host',
        method: 'mp.data.arrangement.delete',
        params: { arrangement_uid: 'arr_1' },
      },
    })
    const pendingToken = confirmPromptRes.confirmation?.token
    expect(confirmPromptRes.requiresConfirmation).toBe(true)
    expect(pendingToken).toBeTruthy()

    const internalConfirmations = (runtime as unknown as { pendingConfirmations: Map<string, { sessionId: string }> }).pendingConfirmations
    const internalRefreshMap = (runtime as unknown as { lastSurfaceRefreshAtBySession: Map<string, number> }).lastSurfaceRefreshAtBySession
    const internalSessions = (runtime as unknown as { sessions: Map<string, { archiveMediaRefs: Map<string, { opaqueRef: string }>; lifecycleController: AbortController }> }).sessions
    internalRefreshMap.set(s1.sessionId, Date.now())
    const s1Internal = internalSessions.get(s1.sessionId)!
    const archiveKey = 'archive_1111111111111111'
    s1Internal.archiveMediaRefs.set(archiveKey, { opaqueRef: 'opaque-1' })

    expect(internalConfirmations.has(pendingToken!)).toBe(true)
    expect(internalRefreshMap.has(s1.sessionId)).toBe(true)
    expect(s1Internal.lifecycleController.signal.aborted).toBe(false)

    // Start an in-flight proxied archive media request on s1
    const inFlightMedia = fetch(new URL(`./_media/${archiveKey}`, s1.previewUrl))
    await new Promise((r) => setTimeout(r, 20))

    // Open 24 more excluded sessions so s1 is evicted on the 25th session
    const convSessions = []
    for (let i = 1; i <= 24; i += 1) {
      convSessions.push(
        await runtime.openLocal({
          distDir: convDir,
          extensionId: makeExtId(200 + i),
          conversationContext: { kind: 'direct', chatSessionUid: `chat_${i}`, titleHint: `Chat ${i}` },
        }),
      )
    }

    const mediaResp = await inFlightMedia
    expect(mediaResp.status).toBe(404)
    expect(mediaAborted).toBe(true)
    expect(s1Internal.lifecycleController.signal.aborted).toBe(true)
    expect(runtime.hasSession(s1.sessionId)).toBe(false)
    expect(runtime.getLatestSession()).toBeUndefined()
    expect(closeCalls.some((c) => c.sessionId === 'visit-s1')).toBe(true)
    expect(finalizedSummaries.some((s) => s.activityId === startedActivityId && s.metrics?.status === 'abandoned')).toBe(true)
    expect(convSessions.every((s) => runtime.hasSession(s.sessionId))).toBe(true)

    // Calling handleBridgeCall with s1's old confirmation token must fail closed (session gone)
    const afterEvict = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      confirmationToken: pendingToken,
      envelope: {
        v: 1,
        type: 'request',
        id: 'del-2',
        source: 'web',
        target: 'host',
        method: 'mp.data.arrangement.delete',
        params: { arrangement_uid: 'arr_1' },
      },
    })
    expect((afterEvict.reply?.result as { ok: boolean }).ok).toBe(false)

    // Pending confirmation & surface refresh maps must not retain evicted session entries
    expect(internalConfirmations.has(pendingToken!)).toBe(false)
    expect(internalRefreshMap.has(s1.sessionId)).toBe(false)
  })

  it('refreshes LRU recency on openUsageSession so an active older session survives eviction of an idle newer session', async () => {
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 7,
      webPort: 18999,
    })
    runtimes.push(runtime)

    const dir = makeLocalAppDir()
    const s1 = await runtime.openLocal({ distDir: dir, extensionId: makeExtId(301) })
    const s2 = await runtime.openLocal({ distDir: dir, extensionId: makeExtId(302) })
    // Touch s1 so s2 becomes the LRU candidate
    runtime.openUsageSession({ sessionId: s1.sessionId, visitId: 'touch-s1' })
    for (let i = 3; i <= 25; i += 1) {
      await runtime.openLocal({ distDir: dir, extensionId: makeExtId(300 + i) })
    }
    expect(runtime.hasSession(s1.sessionId)).toBe(true)
    expect(runtime.hasSession(s2.sessionId)).toBe(false)
  })
})

describe('chat-import-host-bridge messages keyword scan paging', () => {
  it('uses fixed whole-page scanLimit (>=50) instead of degrading to limit=remaining and preserves next_cursor without dropping matches', async () => {
    const recordedCalls: Array<{ limit?: number; cursor?: string }> = []
    // 4 pages of 50 messages each; matches at idx 2, 70, 120, 170
    const totalPages = 4
    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op !== 'messages') throw new Error(`unexpected op ${input.op}`)
        recordedCalls.push({
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        })
        const pageIdx = input.cursor ? Number(input.cursor.replace('p', '')) : 0
        const start = pageIdx * 50
        const messages = Array.from({ length: 50 }, (_, offset) => {
          const globalIdx = start + offset
          const isMatch = globalIdx === 2 || globalIdx === 70 || globalIdx === 120 || globalIdx === 170
          return {
            messageRef: `m-${globalIdx}`,
            senderName: isMatch ? 'TargetUser' : 'Other',
            content: isMatch ? `hit-${globalIdx}` : `noise-${globalIdx}`,
          }
        })
        const hasMore = pageIdx + 1 < totalPages
        return {
          messages,
          hasMore,
          ...(hasMore ? { nextCursor: `p${pageIdx + 1}` } : {}),
        } as never
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: new Uint8Array(), mediaType: 'image/png' }),
    })

    const first = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'hit-', page_size: 3 },
      () => undefined,
    )
    expect(recordedCalls.length).toBe(3)
    expect(recordedCalls.every((c) => c.limit === 50)).toBe(true)
    expect((first.items as Array<{ content: string }>).map((m) => m.content)).toEqual(['hit-2', 'hit-70', 'hit-120'])
    expect(first.has_more).toBe(true)
    expect(first.next_cursor).toBe('p3')

    const second = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'hit-', page_size: 3, cursor: String(first.next_cursor) },
      () => undefined,
    )
    expect(recordedCalls[3]).toEqual({ limit: 50, cursor: 'p3' })
    expect((second.items as Array<{ content: string }>).map((m) => m.content)).toEqual(['hit-170'])
    expect(second.has_more).toBe(false)
    expect(second.next_cursor).toBeUndefined()
  })

  it('marks truncated=true and preserves next_cursor when 10-page scan cap is hit before matching page_size', async () => {
    const recordedLimits: number[] = []
    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op !== 'messages') throw new Error(`unexpected op ${input.op}`)
        recordedLimits.push(Number(input.limit))
        const pageIdx = input.cursor ? Number(input.cursor.replace('p', '')) : 0
        return {
          messages: Array.from({ length: 50 }, (_, i) => ({
            messageRef: `m-${pageIdx}-${i}`,
            senderName: 'Other',
            content: 'no match here',
          })),
          hasMore: true,
          nextCursor: `p${pageIdx + 1}`,
        } as never
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: new Uint8Array(), mediaType: 'image/png' }),
    })

    const res = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'needle', page_size: 2 },
      () => undefined,
    )
    expect(recordedLimits).toHaveLength(10)
    expect(recordedLimits.every((l) => l === 50)).toBe(true)
    expect(res.items).toEqual([])
    expect(res.has_more).toBe(true)
    expect(res.next_cursor).toBe('p10')
    expect(res.truncated).toBe(true)
  })
})
