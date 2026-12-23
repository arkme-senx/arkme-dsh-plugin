import { createHash } from 'node:crypto'
import { describe, expect, it, test } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArkmeDesktopMiniAppRuntime, injectDesktopPreviewHead } from '../src/miniapps/desktop-runtime.js'
import {
  buildInitialSelectedGrants,
  getMiniAppGrantScopeLabel,
  isAllOnlyGrantScope,
  isStrictIsolatedMiniAppSession,
  shouldMountMiniAppFloatingArko,
  shouldPreferMiniAppInHostTaskForm,
} from '../src/client/ArkmeMiniAppPlayerModal.js'
import { isMiniAppAllOnlyGrantScope } from '../src/miniapps/types.js'
import { DesktopImportJobManager } from '../src/miniapps/desktop-import-job-manager.js'
import { verifyMiniAppDirectory } from '../src/miniapps/validator.js'
import { auditMiniAppDirectory } from '../src/miniapps/audit.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
)

function makeMiniAppDir(manifest: Record<string, unknown>, appJs: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-chat-import-test-'))
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body><div id="app"></div><script src="./assets/app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), TINY_PNG)
  writeFileSync(path.join(dir, 'assets/app.js'), appJs)
  return dir
}

test('validator & audit enforce strict_isolated and chat-import mutual exclusion / bridge 2.5.0', async () => {
  const validDingDir = makeMiniAppDir(
    {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '钉钉聊天记录导入',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '安全导入与查阅钉钉聊天记录',
      entry: 'index.html',
      icon: 'icon.png',
      privacy_tier: 'strict_isolated',
      allowed_external_urls: [],
      display: { layout: 'responsive', ui_kit: 'arkme-v1', allow_selection: true },
      permissions: [
        { scope: 'dingtalk_archive:read', required: true, default_range: 'all', reason: '只读查阅个人钉钉聊天档案' },
      ],
    },
    'window.mp.data.dingtalkArchive.query({ action: "summary" });',
  )
  const mixedDir = makeMiniAppDir(
    {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '冲突导入',
      version: '1.0.0',
      min_bridge_version: '2.4.0',
      description: '测试微信钉钉权限互斥与低版本桥接拦截',
      entry: 'index.html',
      icon: 'icon.png',
      privacy_tier: 'strict_isolated',
      allowed_external_urls: [],
      permissions: [
        { scope: 'dingtalk_archive:read', required: true, default_range: 'all', reason: '只读查阅钉钉聊天档案' },
        { scope: 'wechat_import:read', required: true, default_range: 'all', reason: '只读查阅微信聊天档案' },
        { scope: 'activity:write', required: false, default_range: 'all', reason: '不应允许活动足迹' },
      ],
    },
    'window.mp.data.dingtalkArchive.query({ action: "summary" });',
  )
  try {
    const okReport = verifyMiniAppDirectory(validDingDir)
    expect(okReport.ok, JSON.stringify(okReport.errors)).toBe(true)
    expect(okReport.stats.detectedScopes).toContain('dingtalk_archive:read')

    const audit = await auditMiniAppDirectory(validDingDir, { staticOnly: true })
    expect(audit.issues.some((i) => i.code === 'upgrade_activity_semantic_v1')).toBe(false)
    expect(audit.capabilityHints?.some((h) => h.capabilityId === 'strict_isolated_v1' && h.status === 'supported')).toBe(true)

    const badReport = verifyMiniAppDirectory(mixedDir)
    expect(badReport.ok).toBe(false)
    const codes = new Set(badReport.errors.map((e) => e.code))
    expect(codes.has('manifest_strict_isolated_min_bridge_too_low')).toBe(true)
    expect(codes.has('manifest_strict_isolated_scope_forbidden')).toBe(true)
    expect(codes.has('manifest_chat_import_sources_mutually_exclusive')).toBe(true)

    // Regression: Desktop consent modal must recognize all chat-import scopes as all-only so
    // initial grant selection submits range="all" instead of failing with created_by_app.
    for (const scope of [
      'dingtalk_archive:read',
      'dingtalk_archive:manage',
      'dingtalk_archive:bind',
      'dingtalk_archive:bound_read',
      'wechat_import:read',
      'wechat_import:manage',
      'system:account.devices',
      'system:contacts',
    ]) {
      expect(isAllOnlyGrantScope(scope), `${scope} must be all-only`).toBe(true)
      expect(isAllOnlyGrantScope(scope)).toBe(isMiniAppAllOnlyGrantScope(scope))
    }
    expect(isStrictIsolatedMiniAppSession({ privacyTier: 'strict_isolated' })).toBe(true)
    expect(isStrictIsolatedMiniAppSession({ privacyTier: 'standard' })).toBe(false)
    expect(isStrictIsolatedMiniAppSession({})).toBe(false)
    expect(shouldMountMiniAppFloatingArko({ privacyTier: 'strict_isolated' })).toBe(false)
    expect(shouldMountMiniAppFloatingArko({ privacyTier: 'standard' })).toBe(true)
    expect(
      shouldPreferMiniAppInHostTaskForm({
        session: { privacyTier: 'strict_isolated' },
        floatingArkoEligible: true,
        hasPendingConfirm: false,
      }),
    ).toBe(false)
    expect(
      shouldPreferMiniAppInHostTaskForm({
        session: { privacyTier: 'standard' },
        floatingArkoEligible: true,
        hasPendingConfirm: false,
      }),
    ).toBe(true)
    for (const chatScope of [
      'wechat_import:read',
      'wechat_import:manage',
      'dingtalk_archive:read',
      'dingtalk_archive:manage',
      'dingtalk_archive:bind',
      'dingtalk_archive:bound_read',
    ]) {
      const label = getMiniAppGrantScopeLabel(chatScope)
      expect(label?.title, `${chatScope} must have localized title`).toBeTruthy()
      expect(label?.title).not.toBe(chatScope)
      expect(label?.disclosure, `${chatScope} must have localized disclosure`).toBeTruthy()
    }
    const initDing = buildInitialSelectedGrants({
      sessionId: 's-ding',
      sourceKind: 'cloud',
      extensionId: 'mp-c19d971b3a0b4bbeb4f7a7ec0d4f2005',
      name: '钉钉聊天记录导入',
      description: '',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:18999/index.html',
      privacyTier: 'strict_isolated',
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [
        { scope: 'dingtalk_archive:read', default_range: 'all', reason: 'read', required: true },
        { scope: 'dingtalk_archive:manage', default_range: 'all', reason: 'manage', required: false },
      ],
      createdAt: Date.now(),
    })
    expect(initDing['dingtalk_archive:read']).toEqual({ enabled: true, range: 'all' })
    expect(initDing['dingtalk_archive:manage']).toEqual({ enabled: false, range: 'all' })

    const initWechat = buildInitialSelectedGrants({
      sessionId: 's-wx',
      sourceKind: 'cloud',
      extensionId: 'mp-b8c2d6cd05f44cc7a131f51d16b4d58b',
      name: '微信聊天记录导入',
      description: '',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:18999/index.html',
      privacyTier: 'standard',
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [
        { scope: 'wechat_import:read', default_range: 'all', reason: 'read', required: true },
        { scope: 'wechat_import:manage', default_range: 'all', reason: 'manage', required: false },
      ],
      createdAt: Date.now(),
    })
    expect(initWechat['wechat_import:read']).toEqual({ enabled: true, range: 'all' })
    expect(initWechat['wechat_import:manage']).toEqual({ enabled: false, range: 'all' })
  } finally {
    rmSync(validDingDir, { recursive: true, force: true })
    rmSync(mixedDir, { recursive: true, force: true })
  }
})

test('Desktop runtime enforces strict_isolated activity suppression, AI block, _media/archive proxy, and account-switch purge', async () => {
  const dir = makeMiniAppDir(
    {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '钉钉聊天记录导入',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '桌面严格隔离测试',
      entry: 'index.html',
      icon: 'icon.png',
      privacy_tier: 'strict_isolated',
      allowed_external_urls: [],
      display: { layout: 'responsive', ui_kit: 'arkme-v1', allow_selection: true },
      permissions: [
        { scope: 'dingtalk_archive:read', required: true, default_range: 'all', reason: '只读查阅钉钉聊天档案' },
      ],
    },
    'window.mp.data.dingtalkArchive.query({ action: "summary" });',
  )
  let openCount = 0
  let closeCount = 0
  let activeUid = 11
  let aborted = false
  const runtime = new ArkmeDesktopMiniAppRuntime({
    extensionPost: async () => ({ allowed: true }) as never,
    runtimeInvoke: async () => ({ ok: true, result: {} }),
    currentUserId: async () => activeUid,
    webPort: 18999,
    activityLedger: {
      recordMiniAppOpen: () => { openCount += 1; return true },
      recordMiniAppClose: () => { closeCount += 1; return true },
    },
    chatArchiveBridge: {
      async queryDingtalkArchive(action, _params, registerMediaRef) {
        expect(action).toBe('messages')
        const url = registerMediaRef('opaque-ding-img-1', 'photo.png')
        return { items: [{ mid: 'm1', attachments: [{ preview_url: url }] }] }
      },
      async manageDingtalkArchive() { return { ok: true } },
      async queryWechatImport() { return { items: [] } },
      async manageWechatImport() { return { ok: true } },
      async readArchiveMedia(opaqueRef) {
        expect(opaqueRef).toBe('opaque-ding-img-1')
        return { data: TINY_PNG, mimeType: 'image/png' }
      },
      abortAllImportJobsForAccountSwitch() { aborted = true },
    },
  })
  try {
    const html = injectDesktopPreviewHead('<html><head></head><body></body></html>', undefined, 'light', 'strict_isolated')
    expect(html).toContain('data-sensitive="true"')
    expect(html).toContain('data-sentry-block="true"')

    const session = await runtime.openLocal({ distDir: dir })
    expect(session.privacyTier).toBe('strict_isolated')
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'v1' })
    runtime.closeSession({ sessionId: session.sessionId, visitId: 'v1' })
    expect(openCount).toBe(0)
    expect(closeCount).toBe(0)

    await expect(
      runtime.confirmGrants({
        sessionId: session.sessionId,
        grants: [
          { scope: 'dingtalk_archive:read', range: 'all' },
          { scope: 'activity:write', range: 'all' },
        ],
      }),
    ).rejects.toThrow(/未在小程序 manifest\.json 中声明/)

    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: Object.entries(buildInitialSelectedGrants(session))
        .filter(([, sel]) => sel.enabled)
        .map(([scope, sel]) => ({ scope, range: sel.range })),
    })
    const aiRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r1', method: 'mp.ai.complete', params: {} },
    })
    expect(aiRes.reply?.result?.ok).toBe(false)
    expect(aiRes.reply?.result?.error?.code).toBe('permission_denied')

    // Unsigned local sessions must fail closed on mp.importJob.* (only signed cloud official MiniApps permitted).
    const localImportRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r1b', method: 'mp.importJob.list', params: { source: 'dingtalk' } },
    })
    expect(localImportRes.reply?.result?.ok).toBe(false)
    expect(localImportRes.reply?.result?.error?.code).toBe('permission_denied')

    const msgRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r2', method: 'mp.data.dingtalkArchive.query', params: { action: 'messages', params: {} } },
    })
    expect(msgRes.reply?.result?.ok).toBe(true)
    const data = msgRes.reply?.result?.data as { items: Array<{ attachments: Array<{ preview_url: string }> }> }
    const relUrl = data.items[0]!.attachments[0]!.preview_url
    expect(relUrl).toMatch(/^\.\/_media\/archive_[a-f0-9]+$/)

    // Fetch proxied archive media over isolated loopback server
    const mediaUrl = new URL(relUrl, session.previewUrl).toString()
    const okResp = await fetch(mediaUrl)
    expect(okResp.status).toBe(200)
    expect(okResp.headers.get('content-type')).toBe('image/png')
    expect(okResp.headers.get('x-content-type-options')).toBe('nosniff')
    expect(okResp.headers.get('cache-control')).toBe('no-store')

    // Switch account -> fail closed 404 before purge, and purge deletes session + aborts imports
    activeUid = 22
    const mismatchResp = await fetch(mediaUrl)
    expect(mismatchResp.status).toBe(404)

    runtime.purgeSessionsForAccountSwitch()
    expect(aborted).toBe(true)
    const afterPurge = await fetch(mediaUrl)
    expect(afterPurge.status).toBe(404)
  } finally {
    await runtime.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('DesktopImportJobManager Phase 2 local import engine', () => {
  it('preflights DingTalk migration dir with SHA-256 verification, uploads parts+files, verifies, and wipes on account switch', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dt-import-job-'))
    try {
      const scope = '1'.repeat(64)
      const cid = '2'.repeat(64)
      const mid = '3'.repeat(64)
      const assetBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
      const assetSha = createHash('sha256').update(assetBytes).digest('hex')
      mkdirSync(path.join(dir, 'parts'), { recursive: true })
      mkdirSync(path.join(dir, 'files', assetSha.slice(0, 2)), { recursive: true })
      writeFileSync(path.join(dir, 'files', assetSha.slice(0, 2), assetSha), assetBytes)

      const partPayload = Buffer.from(
        JSON.stringify([
          {
            cid,
            mid,
            chat: '产品群',
            kind: 'group',
            sent_at: 1700000000000,
            typ: 'image',
            sender: '张三',
            sender_key: '4'.repeat(64),
            text: '',
            display: 'media',
            assets: [{ sha256: assetSha, size: assetBytes.length, name: 'photo.png', gap: '' }],
          },
        ]),
        'utf8',
      )
      const partSha = createHash('sha256').update(partPayload).digest('hex')
      writeFileSync(path.join(dir, 'parts', '0.json'), partPayload)
      writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          version: 1,
          source: 'dingtalk',
          scope,
          cutoff: '2026-12-23T00:00:00Z',
          gaps: 0,
          parts: [{ path: 'parts/0.json', sha256: partSha, count: 1, cid, chat: '产品群', kind: 'group' }],
        }),
      )

      const calls: string[] = []
      const updates: string[] = []
      let currentUid: number | undefined = 11
      const manager = new DesktopImportJobManager({
        currentUserId: () => currentUid,
        authenticatedDataPost: async <T>(pathName: string, body: Record<string, unknown>): Promise<T> => {
          calls.push(pathName)
          if (pathName === '/api/v1/import/dingtalk/capabilities') return { status_batch_size: 16 } as T
          if (pathName === '/api/v1/import/dingtalk/init') return { batch_id: 'dt-batch-1', status: 'uploading' } as T
          if (pathName === '/api/v1/import/dingtalk/status') return { status: 'uploading', indices: [], files_uploaded: false, received: 0 } as T
          if (pathName === '/api/v1/import/dingtalk/part') return { index: body.index } as T
          if (pathName === '/api/v1/import/dingtalk/file-status-batch') return { offsets: [0] } as T
          if (pathName === '/api/v1/import/dingtalk/file') return { offset: assetBytes.length } as T
          if (pathName === '/api/v1/import/dingtalk/finish') return { status: 'completed', verified: 1, verified_files: 1 } as T
          throw new Error(`unexpected ${pathName}`)
        },
        onProgress: (p) => updates.push(p.state),
      })

      const preflight = await manager.pickDirectory('dingtalk', dir)
      expect(preflight).not.toBeNull()
      expect(preflight!.directoryLabel).not.toContain(os.tmpdir())
      expect(preflight!.totalMessages).toBe(1)
      expect(preflight!.totalFiles).toBe(1)
      expect(preflight!.totalBytes).toBe(assetBytes.length)

      await manager.start({ source: 'dingtalk', jobId: preflight!.jobId, selectedChatIds: [cid], includeFiles: true })
      for (let i = 0; i < 40; i += 1) {
        const list = manager.list('dingtalk')
        if (list[0]?.state === 'completed') break
        await new Promise((r) => setTimeout(r, 15))
      }
      const done = manager.list('dingtalk')[0]
      expect(done?.state).toBe('completed')
      expect(done?.verifiedMessages).toBe(1)
      expect(done?.verifiedFiles).toBe(1)
      expect(calls).toContain('/api/v1/import/dingtalk/part')
      expect(calls).toContain('/api/v1/import/dingtalk/file')
      expect(calls).toContain('/api/v1/import/dingtalk/finish')
      expect(updates).toContain('completed')

      // Account switch wipes all jobs immediately
      currentUid = 22
      expect(manager.list('dingtalk')).toEqual([])
      manager.abortAllForAccountSwitch()
      currentUid = 11
      expect(manager.list('dingtalk')).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preflights and uploads WeChat JSON backup batches', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wx-import-job-'))
    try {
      const jsonPath = path.join(dir, 'wechat-export.json')
      writeFileSync(
        jsonPath,
        JSON.stringify([
          { import_session_key: 'wx_friend_1', ext_chat_name: '老王', text_content: '明天见', send_at_utc: 1700000000, msg_type: 1 },
          { import_session_key: 'wx_friend_1', ext_chat_name: '老王', text_content: '好的', send_at_utc: 1700000060, msg_type: 1 },
        ]),
      )
      const calls: string[] = []
      const manager = new DesktopImportJobManager({
        currentUserId: () => 11,
        authenticatedDataPost: async <T>(pathName: string): Promise<T> => {
          calls.push(pathName)
          if (pathName === '/api/v1/import/init') return { batch_id: 'wx-b1' } as T
          if (pathName === '/api/v1/import/batch') return { success_count: 2 } as T
          if (pathName === '/api/v1/import/finish') return { total_success: 2 } as T
          throw new Error(`unexpected ${pathName}`)
        },
      })
      const preflight = await manager.pickPackage('wechat', jsonPath)
      expect(preflight?.totalMessages).toBe(2)
      expect(preflight?.chats[0]?.name).toBe('老王')
      await manager.start({ source: 'wechat', jobId: preflight!.jobId, selectedChatIds: ['wx_friend_1'], includeFiles: false })
      for (let i = 0; i < 40; i += 1) {
        if (manager.list('wechat')[0]?.state === 'completed') break
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(manager.list('wechat')[0]?.state).toBe('completed')
      expect(calls).toEqual(['/api/v1/import/init', '/api/v1/import/batch', '/api/v1/import/finish'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('guards symlink escape, tampered asset SHA-256, non-advancing offset, pause/resume race, and selection change reset', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dt-import-hardening-'))
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'dt-import-outside-'))
    try {
      const scope = 'a'.repeat(64)
      const cid = 'b'.repeat(64)
      const mid = 'c'.repeat(64)
      const assetBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6])
      const assetSha = createHash('sha256').update(assetBytes).digest('hex')
      mkdirSync(path.join(dir, 'parts'), { recursive: true })
      mkdirSync(path.join(dir, 'files', assetSha.slice(0, 2)), { recursive: true })
      const assetPath = path.join(dir, 'files', assetSha.slice(0, 2), assetSha)
      writeFileSync(assetPath, assetBytes)

      const outsidePart = path.join(outsideDir, 'evil.json')
      const partPayload = Buffer.from(
        JSON.stringify([
          { cid, mid, chat: '群', kind: 'group', sent_at: 1700000000000, typ: 'image', sender: 'U', text: '', display: 'media', assets: [{ sha256: assetSha, size: assetBytes.length, name: 'x.png' }] },
        ]),
        'utf8',
      )
      const partSha = createHash('sha256').update(partPayload).digest('hex')
      writeFileSync(outsidePart, partPayload)
      symlinkSync(outsidePart, path.join(dir, 'parts', '0.json'))
      writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          version: 1,
          source: 'dingtalk',
          scope,
          cutoff: '2026-12-23T00:00:00Z',
          gaps: 0,
          parts: [{ path: 'parts/0.json', sha256: partSha, count: 1, cid, chat: '群', kind: 'group' }],
        }),
      )

      const manager = new DesktopImportJobManager({
        currentUserId: () => 11,
        authenticatedDataPost: async <T>(pathName: string): Promise<T> => {
          if (pathName === '/api/v1/import/dingtalk/capabilities') return { status_batch_size: 1 } as T
          if (pathName === '/api/v1/import/dingtalk/init') return { batch_id: 'dt-b2', status: 'uploading' } as T
          if (pathName === '/api/v1/import/dingtalk/status') return { status: 'uploading', indices: [0], files_uploaded: false, received: 1 } as T
          if (pathName === '/api/v1/import/dingtalk/file-status') return { offset: 0 } as T
          // Simulate buggy server returning non-advancing offset=0 -> must fail fast!
          if (pathName === '/api/v1/import/dingtalk/file') return { offset: 0 } as T
          throw new Error(`unexpected ${pathName}`)
        },
      })

      // Symlink escaping root must be rejected
      await expect(manager.pickDirectory('dingtalk', dir)).rejects.toThrow(/符号链接/)

      // Replace symlink with real file -> preflight succeeds, then non-advancing offset fails fast
      rmSync(path.join(dir, 'parts', '0.json'))
      writeFileSync(path.join(dir, 'parts', '0.json'), partPayload)
      const preflight = await manager.pickDirectory('dingtalk', dir)
      expect(preflight?.totalFiles).toBe(1)

      await manager.start({ source: 'dingtalk', jobId: preflight!.jobId, selectedChatIds: [cid], includeFiles: true })
      for (let i = 0; i < 40; i += 1) {
        if (manager.list('dingtalk')[0]?.state === 'failed') break
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(manager.list('dingtalk')[0]?.state).toBe('failed')
      expect(manager.list('dingtalk')[0]?.errorMessage).toMatch(/偏移未推进/)

      // Tamper local asset bytes -> SHA-256 verification before upload rejects it
      writeFileSync(assetPath, Buffer.alloc(assetBytes.length, 0xff))
      await manager.start({ source: 'dingtalk', jobId: preflight!.jobId, selectedChatIds: [cid], includeFiles: true })
      for (let i = 0; i < 40; i += 1) {
        if (manager.list('dingtalk')[0]?.state === 'failed') break
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(manager.list('dingtalk')[0]?.errorMessage).toMatch(/SHA-256/)

      // Pause/resume & selection change reset on WeChat job
      const wxJson = path.join(dir, 'wx.json')
      writeFileSync(
        wxJson,
        JSON.stringify([
          { import_session_key: 'c1', ext_chat_name: 'A', text_content: 'hi', send_at_utc: 1700000000, msg_type: 1 },
          { import_session_key: 'c2', ext_chat_name: 'B', text_content: 'yo', send_at_utc: 1700000010, msg_type: 1 },
        ]),
      )
      let initCount = 0
      const emitted: Array<{ state: string; batchId?: string }> = []
      const wxMgr = new DesktopImportJobManager({
        currentUserId: () => 11,
        authenticatedDataPost: async <T>(pathName: string, _body: Record<string, unknown>, signal?: AbortSignal): Promise<T> => {
          if (pathName === '/api/v1/import/init') {
            initCount += 1
            return { batch_id: `wx-batch-${initCount}` } as T
          }
          if (pathName === '/api/v1/import/batch') {
            if (initCount === 1) {
              await new Promise((_res, rej) => {
                signal?.addEventListener('abort', () => {
                  const e = new Error('aborted')
                  e.name = 'AbortError'
                  rej(e)
                })
              })
            }
            return { success_count: 1 } as T
          }
          if (pathName === '/api/v1/import/finish') return { total_success: 2, total_duplicate: 0, total_existing: 0, total_failed: 0 } as T
          throw new Error(`unexpected ${pathName}`)
        },
        onProgress: (p) => emitted.push({ state: p.state, ...(p.batchId ? { batchId: p.batchId } : {}) }),
      })
      const wxPre = await wxMgr.pickPackage('wechat', wxJson)
      await wxMgr.start({ source: 'wechat', jobId: wxPre!.jobId, selectedChatIds: ['c1'] })
      await new Promise((r) => setTimeout(r, 20))
      wxMgr.pause(wxPre!.jobId)
      // Change selection -> must reset batchId and trigger a fresh init without stale paused overwrite!
      await wxMgr.start({ source: 'wechat', jobId: wxPre!.jobId, selectedChatIds: ['c1', 'c2'] })
      for (let i = 0; i < 40; i += 1) {
        if (wxMgr.list('wechat')[0]?.state === 'completed') break
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(wxMgr.list('wechat')[0]?.state).toBe('completed')
      expect(wxMgr.list('wechat')[0]?.batchId).toBe('wx-batch-2')
      expect(initCount).toBe(2)
      expect(emitted[emitted.length - 1]?.state).toBe('completed')

      // Empty selectedChatIds must be rejected (never silently fall back to importing all chats)
      const wxPre2 = await wxMgr.pickPackage('wechat', wxJson)
      await expect(
        wxMgr.start({ source: 'wechat', jobId: wxPre2!.jobId, selectedChatIds: [] }),
      ).rejects.toThrow(/至少选择一个/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})
