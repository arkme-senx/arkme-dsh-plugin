import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARKME_MINIAPP_AI_SLOTS,
  ARKME_MINIAPP_ALLOWED_EXTENSIONS,
  ARKME_MINIAPP_LIMITS,
  ARKME_MINIAPP_PIPELINE_STEP_KINDS,
  JOTMO_MINIAPP_OAUTH_CLIENT_NAME,
  JOTMO_MINIAPP_OAUTH_SCOPE,
  JotmoMiniAppOpenAPIClient,
  applyDeterministicManifestFixes,
  defaultMiniAppGrantRangeForScope,
  extractMiniAppScopesFromCode,
  isValidMiniAppGrantRangeForScope,
  packMiniAppDirectoryToZip,
  parseCliArgs,
  runCli,
  validateMiniAppArchiveEntry,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
  writeMiniAppTemplateProject,
} from '../../src/miniapps/external-index.js'
import { buildDesktopAppShellBaselineCSS } from '../../src/miniapps/desktop-runtime.js'
import { writeZeroBuildMiniAppTemplate } from '../../src/miniapps/cli.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('@senguoyun/jotmo-miniapp Wave A alignment & CLI workflow', () => {
  it('aligns Wave A limits (4 MiB / 12 MiB), audio/woff2 extensions, and 22 permission scopes with server', () => {
    expect(ARKME_MINIAPP_LIMITS.maxArchiveBytes).toBe(4 * 1024 * 1024)
    expect(ARKME_MINIAPP_LIMITS.maxExtractedBytes).toBe(12 * 1024 * 1024)
    for (const ext of ['mp3', 'm4a', 'wav', 'ogg', 'woff2']) {
      expect(ARKME_MINIAPP_ALLOWED_EXTENSIONS.has(ext)).toBe(true)
      expect(validateMiniAppArchiveEntry({
        rawPath: `assets/sample.${ext}`,
        isDirectory: false,
        isSymlink: false,
        uncompressedBytes: 1024,
        runningBytes: 0,
        runningFiles: 0,
      })).toBeNull()
    }
    expect(validateMiniAppArchiveEntry({
      rawPath: 'assets/font.ttf',
      isDirectory: false,
      isSymlink: false,
      uncompressedBytes: 1024,
      runningBytes: 0,
      runningFiles: 0,
    })?.code).toBe('archive_disallowed_extension')

    const scopes = extractMiniAppScopesFromCode(`
      window.mp.data.stats.summary({});
      window.mp.data.calendar.buckets({});
      window.mp.data.recording.query({});
      window.mp.data.call.transcript({});
      window.mp.data.chat.stats({});
      window.mp.ai.embed({});
      window.mp.ai.multimodalComplete({});
      window.mp.ai.media.submit({});
      window.mp.pipeline.trigger({});
    `)
    expect(scopes).toEqual([
      'ai:embed',
      'ai:media_gen',
      'ai:multimodal',
      'call:read',
      'chat:read',
      'pipeline:run',
      'record:read',
      'recording:read',
    ])
  })

  it('runs init -> verify --fix -> pack -> skill install in an isolated directory with zero internal repo deps', async () => {
    const workDir = makeTempDir('jotmo-miniapp-cli-')
    const capture = async (argv: string[]) => {
      const out: string[] = []
      const err: string[] = []
      const code = await runCli(argv, {
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
        cwd: () => workDir,
      })
      return { code, stdout: out.join('\n'), stderr: err.join('\n') }
    }

    const initRes = await capture(['init', 'caffeine', '--template', 'zero-build', '--name', '咖啡因记录', '--desc', '记录每日咖啡因摄入', '--json'])
    expect(initRes.code).toBe(0)
    const initJson = JSON.parse(initRes.stdout)
    expect(initJson.ok).toBe(true)

    // Inject a self-declared id to prove --fix self-heals deterministically
    const manifestPath = path.join(workDir, 'caffeine', 'manifest.json')
    const brokenManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    brokenManifest.id = 'forged-id'
    writeFileSync(manifestPath, JSON.stringify(brokenManifest, null, 2))

    const badVerify = await capture(['verify', 'caffeine', '--json'])
    expect(badVerify.code).toBe(1)
    expect(JSON.parse(badVerify.stdout).errors.some((e: { code: string }) => e.code === 'manifest_forbids_self_id')).toBe(true)

    const fixedVerify = await capture(['verify', 'caffeine', '--fix', '--json'])
    expect(fixedVerify.code).toBe(0)
    const fixedJson = JSON.parse(fixedVerify.stdout)
    expect(fixedJson.ok).toBe(true)
    expect(fixedJson.applied_fixes.length).toBeGreaterThan(0)

    const packRes = await capture(['pack', 'caffeine', '--out', 'out/caffeine.zip', '--json'])
    expect(packRes.code).toBe(0)
    const packJson = JSON.parse(packRes.stdout)
    expect(packJson.ok).toBe(true)
    expect(packJson.artifact_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(packJson.manifest_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(existsSync(path.join(workDir, 'out', 'caffeine.zip'))).toBe(true)

    const skillRes = await capture(['skill', 'install', '--target', 'claude', '--json'])
    expect(skillRes.code).toBe(0)
    const skillPath = path.join(workDir, '.claude', 'skills', 'jotmo-miniapp-developer', 'SKILL.md')
    expect(existsSync(skillPath)).toBe(true)
    expect(readFileSync(skillPath, 'utf8')).toContain('miniapps:author')
  })

  it('completes OAuth 2.1 PKCE login (miniapps:author) and publishes without leaking Authorization header to presigned PUT', async () => {
    const workDir = makeTempDir('jotmo-miniapp-oauth-')
    const credsPath = path.join(workDir, 'auth.json')
    const appDir = path.join(workDir, 'demo-app')

    await runCli(['init', 'demo-app', '--template', 'zero-build', '--name', '极简计时', '--desc', '离线专注计时器'], {
      stdout: () => {},
      stderr: () => {},
      cwd: () => workDir,
    })

    let registeredClientName = ''
    let requestedScope = ''
    let uploadedBytes: Buffer | null = null
    let uploadSawAuthorization = false
    let mcpAuthHeader = ''
    let serverPort = 0

    const mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${serverPort}`)
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      const rawBody = Buffer.concat(chunks)

      if (url.pathname === '/oauth/register' && req.method === 'POST') {
        const body = JSON.parse(rawBody.toString('utf8')) as { client_name: string }
        registeredClientName = body.client_name
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ client_id: 'cli_client_123456789012345678901234567890123' }))
        return
      }
      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          access_token: 'wb_access_mock_token',
          refresh_token: 'wb_refresh_mock_token',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: JOTMO_MINIAPP_OAUTH_SCOPE,
        }))
        return
      }
      if (url.pathname === '/upload/mock.zip' && req.method === 'PUT') {
        uploadSawAuthorization = req.headers.authorization !== undefined
        uploadedBytes = rawBody
        res.writeHead(204)
        res.end()
        return
      }
      if (url.pathname === '/mcp' && req.method === 'POST') {
        mcpAuthHeader = String(req.headers.authorization || '')
        const rpc = JSON.parse(rawBody.toString('utf8')) as { id: number; params: { name: string; arguments: Record<string, unknown> } }
        const toolName = rpc.params.name
        let structuredContent: Record<string, unknown> = {}
        if (toolName === 'create_miniapp_publish_session') {
          structuredContent = {
            publish_session_id: 'pub_cli_1',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: rpc.params.arguments.version,
            visibility: 'private',
            channel: 'stable',
            status: 'uploading',
            idempotent_replay: false,
            artifact_upload: {
              url: `http://127.0.0.1:${serverPort}/upload/mock.zip`,
              method: 'PUT',
              headers: { 'Content-Type': 'application/zip' },
              expires_at: '2030-01-01T00:00:00Z',
            },
          }
        } else if (toolName === 'complete_miniapp_publish_session') {
          structuredContent = {
            publish_session_id: 'pub_cli_1',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: '0.1.0',
            status: 'published',
            execution_state: 'published',
            can_resume: false,
            next_step_hint: '已私有发布，请在即我 App 查看',
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent } }))
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()))
    const addr = mockServer.address()
    if (!addr || typeof addr === 'string') throw new Error('expected port')
    serverPort = addr.port

    try {
      const client = new JotmoMiniAppOpenAPIClient({
        baseUrl: `http://127.0.0.1:${serverPort}`,
        credentialsPath: credsPath,
      })

      const creds = await client.loginWithOAuth({
        openBrowser: false,
        onAuthUrl: (authUrl) => {
          const parsed = new URL(authUrl)
          requestedScope = parsed.searchParams.get('scope') || ''
          const redirect = new URL(parsed.searchParams.get('redirect_uri')!)
          redirect.searchParams.set('code', 'wb_code_mock')
          redirect.searchParams.set('state', parsed.searchParams.get('state')!)
          void fetch(redirect.toString())
        },
      })

      expect(registeredClientName).toBe(JOTMO_MINIAPP_OAUTH_CLIENT_NAME)
      expect(requestedScope).toBe(JOTMO_MINIAPP_OAUTH_SCOPE)
      expect(creds.scope).toBe(JOTMO_MINIAPP_OAUTH_SCOPE)

      const publishResult = await client.publishDirectory({ distDir: appDir })
      expect(publishResult.ok).toBe(true)
      expect(publishResult.extension_id).toBe('mp-0123456789abcdef0123456789abcdef')
      expect(mcpAuthHeader).toBe('Bearer wb_access_mock_token')
      expect(uploadSawAuthorization).toBe(false)
      expect(uploadedBytes).not.toBeNull()
      expect(createHash('sha256').update(uploadedBytes!).digest('hex')).toBe(publishResult.artifact_sha256)
    } finally {
      mockServer.close()
    }
  })

  it('preserves Manifest v2 fields (format_version=2, ai, pipelines), per-scope ranges, 24-perm cap, and multimodal detection (F1/F3/F7/F11)', () => {
    const workDir = makeTempDir('jotmo-miniapp-v2-')
    writeFileSync(path.join(workDir, 'index.html'), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(workDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    mkdirSync(path.join(workDir, 'assets'), { recursive: true })
    writeFileSync(
      path.join(workDir, 'assets', 'app.js'),
      `
        export async function run(mp) {
          await mp.storage.get({ keys: ['k'] });
          await mp.ai.complete({ slot: 'multimodal.understand', prompt: 'describe', attachments: [{ type: 'image' }] });
          await mp.ai.embed({ texts: ['hello'] });
          await mp.data.chat.listConversations({});
          await mp.pipeline.getStatus({});
        }
      `,
    )

    // F7: pure multimodal mp.ai.complete detects ONLY ai:multimodal (not ai:complete); empty attachments detects ai:complete.
    expect(
      extractMiniAppScopesFromCode(`mp.ai.complete({ slot: "multimodal.understand", prompt: "x" })`),
    ).toEqual(['ai:multimodal'])
    expect(
      extractMiniAppScopesFromCode(`mp.ai.complete({ prompt: "x", attachments: [{ type: "image" }] })`),
    ).toEqual(['ai:multimodal'])
    expect(
      extractMiniAppScopesFromCode(`mp.ai.complete({ prompt: "x", attachments: [] })`),
    ).toEqual(['ai:complete'])

    // F3: per-scope default_range validation & normalization
    expect(isValidMiniAppGrantRangeForScope('chat:read', 'selected_chats')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('ai:embed', 'created_by_app')).toBe(false)
    expect(defaultMiniAppGrantRangeForScope('chat:read')).toBe('selected_chats')
    expect(defaultMiniAppGrantRangeForScope('ai:embed')).toBe('all')

    const v2Manifest = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: 'V2 管线测试',
      version: '2.0.0',
      min_bridge_version: '2.0.0',
      description: '验证 Manifest v2 与多模态及聊天细粒度范围',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '9+',
      storage: { schema_version: 2 },
      permissions: [
        { scope: 'storage:private', required: true, reason: '保存本地集合数据' },
        { scope: 'ai:multimodal', required: true, reason: '理解所选图片内容' },
        { scope: 'ai:embed', required: true, reason: '生成检索向量索引' },
        { scope: 'chat:read', required: true, default_range: 'selected_chats', reason: '分析用户所选会话' },
        { scope: 'pipeline:run', required: true, default_range: 'all', reason: '运行后台增量管线' },
      ],
      ai: { required_slots: ['multimodal.understand', 'embedding'] },
      pipelines: [
        {
          id: 'daily_digest',
          name: '每日摘要管线',
          triggers: [{ type: 'manual_backfill', default_lookback_days: 7 }],
          steps: [
            { id: 'fetch', kind: 'fetch_source', sources: ['chat'] },
            { id: 'extract', kind: 'llm_extract', slot: 'text.balanced' },
          ],
        },
      ],
      allowed_external_urls: [],
    }
    writeFileSync(path.join(workDir, 'manifest.json'), JSON.stringify(v2Manifest, null, 2))

    const packed = packMiniAppDirectoryToZip(workDir)
    const serialized = JSON.parse(packed.serverManifestJSON)
    expect(serialized.format_version).toBe(2)
    expect(serialized.age_rating).toBe('9+')
    expect(serialized.ai).toEqual({ required_slots: ['multimodal.understand', 'embedding'] })
    expect(serialized.pipelines).toEqual(v2Manifest.pipelines)
    expect(serialized.permissions.find((p: { scope: string }) => p.scope === 'ai:embed').default_range).toBe('all')
    expect(serialized.permissions.find((p: { scope: string }) => p.scope === 'ai:multimodal').default_range).toBe('all')
    expect(serialized.permissions.find((p: { scope: string }) => p.scope === 'chat:read').default_range).toBe('selected_chats')

    // R3-F1: pipeline steps MUST use `kind` from server allowlist (rejects legacy `type` and unknown kinds)
    expect(
      validateMiniAppManifest({
        ...v2Manifest,
        pipelines: [{
          id: 'daily_digest',
          name: '每日摘要管线',
          triggers: [{ type: 'manual_backfill' }],
          steps: [{ id: 'extract', type: 'ai.extract' }],
        }],
      }).errors.some((e) => e.code === 'manifest_pipeline_invalid'),
    ).toBe(true)
    for (const kind of ARKME_MINIAPP_PIPELINE_STEP_KINDS) {
      const step = kind === 'fetch_source' ? { id: 's1', kind, sources: ['chat'] } : { id: 's1', kind }
      expect(
        validateMiniAppManifest({
          ...v2Manifest,
          pipelines: [{
            id: 'daily_digest',
            name: '每日摘要管线',
            triggers: [{ type: 'manual_backfill' }],
            steps: [step],
          }],
        }).errors,
      ).toEqual([])
    }

    // R3-F2: AI slots MUST match exact 9 server ValidMiniAppAISlot constants (rejects stale/unknown slots)
    expect(
      validateMiniAppManifest({
        ...v2Manifest,
        ai: { required_slots: [...ARKME_MINIAPP_AI_SLOTS] },
      }).errors,
    ).toEqual([])
    for (const badSlot of ['text.structured', 'embedding.default', 'media.image_gen', 'media.audio_tts']) {
      expect(
        validateMiniAppManifest({
          ...v2Manifest,
          ai: { required_slots: [badSlot] },
        }).errors.some((e) => e.code === 'manifest_ai_slot_invalid'),
      ).toBe(true)
    }

    // F6: pipeline missing triggers or steps MUST fail validation locally
    expect(
      validateMiniAppManifest({ ...v2Manifest, pipelines: [{ id: 'daily_digest', name: '每日摘要管线' }] }).errors.some(
        (e) => e.code === 'manifest_pipeline_invalid',
      ),
    ).toBe(true)

    // F4: semantic.search bridge path (standard + optional chaining) extracts exact read scopes
    expect(
      extractMiniAppScopesFromCode(`mp.data.semantic.search({ query: "hi", sources: ["recording", "chat"] })`),
    ).toEqual(['chat:read', 'recording:read'])
    expect(
      extractMiniAppScopesFromCode(`window.mp?.data?.semantic?.search?.({ query: "hi", sources: ['record'] })`),
    ).toEqual(['record:read'])

    // --fix repairs invalid ai:embed default_range="created_by_app" -> "all"
    const badRangeManifest = { ...v2Manifest, permissions: v2Manifest.permissions.map((p) => (p.scope === 'ai:embed' ? { ...p, default_range: 'created_by_app' } : p)) }
    writeFileSync(path.join(workDir, 'manifest.json'), JSON.stringify(badRangeManifest, null, 2))
    const badReport = verifyMiniAppDirectory(workDir)
    expect(badReport.ok).toBe(false)
    expect(applyDeterministicManifestFixes(path.join(workDir, 'manifest.json'), badReport)).toContain('manifest_permission_range')
    expect(verifyMiniAppDirectory(workDir).ok).toBe(true)

    // F11: 22 valid scopes accepted, >24 rejected
    const all22 = [
      'arrangement:read', 'arrangement:write', 'arrangement:delete', 'storage:private',
      'media:pick', 'media:camera', 'media:microphone', 'ai:complete', 'ai:embed',
      'ai:multimodal', 'ai:media_gen', 'pipeline:run', 'topic:read', 'record:read',
      'record:write', 'quick_note:read', 'quick_note:write', 'person:read',
      'recording:read', 'call:read', 'chat:read', 'notification:send',
    ] as const
    const perms22 = all22.map((scope) => ({
      scope,
      required: scope === 'notification:send' ? false : true,
      default_range: defaultMiniAppGrantRangeForScope(scope),
      reason: `用于测试权限 ${scope}`,
    }))
    expect(validateMiniAppManifest({ ...v2Manifest, permissions: perms22 }).errors).toEqual([])
    expect(validateMiniAppManifest({ ...v2Manifest, permissions: [...perms22, ...perms22.slice(0, 3)] }).errors.some((e) => e.code === 'manifest_permissions')).toBe(true)
  })

  it('prevents init overwrite without --force, parses boolean flags cleanly, uses valid storage contract, and emits auth URL in --no-open --json (F2/F5/F9/F10)', async () => {
    // F10: boolean flags never swallow positional args
    const parsed1 = parseCliArgs(['verify', '--fix', './dist', '--json'])
    expect(parsed1.command).toBe('verify')
    expect(parsed1.positionals).toEqual(['./dist'])
    expect(parsed1.flags).toEqual({ fix: true, json: true })

    const parsed2 = parseCliArgs(['--json', 'verify', './dist'])
    expect(parsed2.command).toBe('verify')
    expect(parsed2.positionals).toEqual(['./dist'])
    expect(parsed2.flags).toEqual({ json: true })

    // F5 + F2: init refuses overwrite unless --force; zero-build template uses Record<string, string> storage contract
    const workDir = makeTempDir('jotmo-miniapp-init-guard-')
    const capture = async (argv: string[]) => {
      const out: string[] = []
      const err: string[] = []
      const code = await runCli(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: () => workDir })
      return { code, stdout: out.join('\n'), stderr: err.join('\n') }
    }
    expect((await capture(['init', 'app', '--name', '原名', '--desc', '原始说明文字'])).code).toBe(0)
    const appJs = readFileSync(path.join(workDir, 'app', 'assets', 'app.js'), 'utf8')
    expect(appJs).toContain('res?.items?.count')
    expect(appJs).toContain('items: { count: String(nextCount) }')

    const secondInit = await capture(['init', 'app', '--name', '覆盖名', '--desc', '试图覆盖说明', '--json'])
    expect(secondInit.code).toBe(1)
    expect(JSON.parse(secondInit.stdout).ok).toBe(false)
    expect(JSON.parse(readFileSync(path.join(workDir, 'app', 'manifest.json'), 'utf8')).name).toBe('原名')

    const forcedInit = await capture(['init', '--force', 'app', '--name', '覆盖名', '--desc', '显式强制覆盖'])
    expect(forcedInit.code).toBe(0)
    expect(JSON.parse(readFileSync(path.join(workDir, 'app', 'manifest.json'), 'utf8')).name).toBe('覆盖名')
  })

  it('serializes concurrent OAuth refresh calls so single-use refresh tokens are never rotated twice (F4)', async () => {
    const workDir = makeTempDir('jotmo-miniapp-refresh-')
    const credsPath = path.join(workDir, 'auth.json')
    let refreshCount = 0
    let activeRefreshToken = 'wb_refresh_initial'
    let serverPort = 0

    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${serverPort}`)
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const raw = Buffer.concat(chunks).toString('utf8')

      if (url.pathname === '/oauth/token') {
        refreshCount++
        await new Promise((r) => setTimeout(r, 40))
        const params = new URLSearchParams(raw)
        if (params.get('refresh_token') !== activeRefreshToken) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant' }))
          return
        }
        activeRefreshToken = `wb_refresh_next_${refreshCount}`
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          access_token: `wb_access_fresh_${refreshCount}`,
          refresh_token: activeRefreshToken,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: JOTMO_MINIAPP_OAUTH_SCOPE,
        }))
        return
      }
      if (url.pathname === '/mcp') {
        const rpc = JSON.parse(raw) as { id: number }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { ok: true, auth: req.headers.authorization } } }))
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('expected port')
    serverPort = addr.port

    try {
      const baseUrl = `http://127.0.0.1:${serverPort}`
      writeFileSync(credsPath, JSON.stringify({
        base_url: baseUrl,
        client_id: 'cli_client_123456789012345678901234567890123',
        access_token: 'wb_access_expired',
        refresh_token: activeRefreshToken,
        scope: JOTMO_MINIAPP_OAUTH_SCOPE,
        expires_at: Date.now() - 10_000,
      }))

      // Test BOTH same-instance AND two separate client instances racing on the same auth.json!
      const c1 = new JotmoMiniAppOpenAPIClient({ baseUrl, credentialsPath: credsPath })
      const c2 = new JotmoMiniAppOpenAPIClient({ baseUrl, credentialsPath: credsPath })
      const results = await Promise.all([c1.whoami(), c1.getContract(), c2.whoami()])
      expect(refreshCount).toBe(1)
      for (const r of results) {
        expect(r.auth).toBe('Bearer wb_access_fresh_1')
      }
    } finally {
      srv.close()
    }
  })

  it('serializes logout against in-flight OAuth refresh so revoked credentials are never recreated (F1)', async () => {
    const workDir = makeTempDir('jotmo-miniapp-logout-race-')
    const credsPath = path.join(workDir, 'auth.json')
    let revokedToken = ''
    let serverPort = 0

    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${serverPort}`)
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const raw = Buffer.concat(chunks).toString('utf8')

      if (url.pathname === '/oauth/token') {
        await new Promise((r) => setTimeout(r, 80))
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          access_token: 'wb_access_rotated',
          refresh_token: 'wb_refresh_rotated',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: JOTMO_MINIAPP_OAUTH_SCOPE,
        }))
        return
      }
      if (url.pathname === '/oauth/revoke') {
        revokedToken = new URLSearchParams(raw).get('token') || ''
        res.writeHead(200).end()
        return
      }
      if (url.pathname === '/mcp') {
        const rpc = JSON.parse(raw) as { id: number }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { ok: true } } }))
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('expected port')
    serverPort = addr.port

    try {
      const baseUrl = `http://127.0.0.1:${serverPort}`
      writeFileSync(credsPath, JSON.stringify({
        base_url: baseUrl,
        client_id: 'cli_client_123456789012345678901234567890123',
        access_token: 'wb_access_old',
        refresh_token: 'wb_refresh_old',
        scope: JOTMO_MINIAPP_OAUTH_SCOPE,
        expires_at: Date.now() - 10_000,
      }))

      const c1 = new JotmoMiniAppOpenAPIClient({ baseUrl, credentialsPath: credsPath })
      const c2 = new JotmoMiniAppOpenAPIClient({ baseUrl, credentialsPath: credsPath })
      const refreshReq = c1.whoami()
      await new Promise((r) => setTimeout(r, 20))
      const logoutRes = await c2.logout()
      await refreshReq

      expect(logoutRes.cleared).toBe(true)
      expect(revokedToken).toBe('wb_refresh_rotated')
      expect(existsSync(credsPath)).toBe(false)
    } finally {
      srv.close()
    }
  })

  it('resumes a validating idempotent-replay session via status -> resume instead of complete (F5)', async () => {
    const workDir = makeTempDir('jotmo-miniapp-resume-')
    const appDir = path.join(workDir, 'demo')
    await runCli(['init', 'demo', '--template', 'zero-build', '--name', '恢复测试', '--desc', '验证幂等重放走恢复路径'], {
      stdout: () => {},
      stderr: () => {},
      cwd: () => workDir,
    })

    const calledTools: string[] = []
    let serverPort = 0
    const srv = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id: number; params: { name: string } }
      const toolName = rpc.params.name
      calledTools.push(toolName)
      let structuredContent: Record<string, unknown> = {}
      if (toolName === 'create_miniapp_publish_session') {
        structuredContent = {
          publish_session_id: 'pub_resume_1',
          extension_id: 'mp-0123456789abcdef0123456789abcdef',
          version: '0.1.0',
          visibility: 'private',
          channel: 'stable',
          status: 'validating',
          idempotent_replay: true,
        }
      } else if (toolName === 'get_miniapp_publish_status') {
        structuredContent = {
          publish_session_id: 'pub_resume_1',
          extension_id: 'mp-0123456789abcdef0123456789abcdef',
          version: '0.1.0',
          status: 'validating',
          execution_state: 'interrupted',
          can_resume: true,
        }
      } else if (toolName === 'resume_miniapp_publish_session') {
        structuredContent = {
          publish_session_id: 'pub_resume_1',
          extension_id: 'mp-0123456789abcdef0123456789abcdef',
          version: '0.1.0',
          status: 'published',
          execution_state: 'published',
          can_resume: false,
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent } }))
    })

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('expected port')
    serverPort = addr.port

    try {
      const client = new JotmoMiniAppOpenAPIClient({
        baseUrl: `http://127.0.0.1:${serverPort}`,
        apiKey: 'arkme_test_key',
      })
      const result = await client.publishDirectory({ distDir: appDir })
      expect(result.ok).toBe(true)
      expect(calledTools).toEqual([
        'create_miniapp_publish_session',
        'get_miniapp_publish_status',
        'resume_miniapp_publish_session',
      ])
      expect(calledTools).not.toContain('complete_miniapp_publish_session')
    } finally {
      srv.close()
    }
  })

  it('keeps react-vite template verify-bundle.mjs aligned with Wave A / Stage 4 rules (F12)', () => {
    const projDir = makeTempDir('jotmo-miniapp-template-parity-')
    writeMiniAppTemplateProject(projDir, { name: '模板一致性', description: '验证模板脚本与 CLI 校验一致' })
    const distDir = path.join(projDir, 'dist')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(distDir, 'icon.png'), readFileSync(path.join(projDir, 'public', 'icon.png')))
    writeFileSync(path.join(distDir, 'assets', 'bgm.mp3'), Buffer.from('ID3mock'))
    writeFileSync(path.join(distDir, 'assets', 'font.woff2'), Buffer.from('wOF2mock'))
    writeFileSync(path.join(distDir, 'assets', 'app.js'), `mp.ai.complete({ slot: 'multimodal.understand', prompt: 'hi' }); mp.data.chat.listConversations({});`)
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '模板一致性',
        version: '1.0.0',
        min_bridge_version: '2.0.0',
        description: '验证模板脚本与 CLI 校验一致',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [
          { scope: 'ai:multimodal', required: true, default_range: 'all', reason: '图片多模态理解' },
          { scope: 'chat:read', required: true, default_range: 'selected_chats', reason: '读取所选会话' },
        ],
        allowed_external_urls: [],
      }),
    )
    expect(verifyMiniAppDirectory(distDir).ok).toBe(true)
    const out = execFileSync(process.execPath, [path.join(projDir, 'scripts', 'verify-bundle.mjs'), distDir], { encoding: 'utf8' })
    expect(out).toContain('[verify-bundle] OK')
  })

  it('validates display escape hatches, emits non-blocking mobile UX warnings, and aligns desktop preview baseline CSS', () => {
    const distDir = makeTempDir('jotmo-miniapp-mobile-ux-')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>')
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    writeFileSync(path.join(distDir, 'assets', 'app.js'), 'export const ok = true;')
    writeFileSync(path.join(distDir, 'assets', 'style.css'), 'body { min-width: 600px; } input { font-size: 14px; }')
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '体验校验测试',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证移动端非阻断体验告警',
        entry: 'index.html',
        icon: 'icon.png',
        display: { theme: 'auto', horizontal_scroll: false, allow_selection: false, allow_zoom: false },
        permissions: [],
        allowed_external_urls: [],
      }),
    )

    const report = verifyMiniAppDirectory(distDir)
    expect(report.ok).toBe(true)
    const warnCodes = report.warnings.map((w) => w.code)
    expect(warnCodes).toContain('mobile_viewport_missing')
    expect(warnCodes).toContain('mobile_input_font_too_small')
    expect(warnCodes).toContain('mobile_fixed_wide_body')

    // Escape hatches suppress wide-body / small-input warnings and unlock desktop preview CSS.
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '宽画布阅读器',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证显式逃生舱不误报',
        entry: 'index.html',
        icon: 'icon.png',
        display: { horizontal_scroll: true, allow_selection: true, allow_zoom: true },
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    const unlockedReport = verifyMiniAppDirectory(distDir)
    expect(unlockedReport.ok).toBe(true)
    expect(unlockedReport.warnings.map((w) => w.code)).not.toContain('mobile_fixed_wide_body')
    expect(unlockedReport.warnings.map((w) => w.code)).not.toContain('mobile_input_font_too_small')

    // Invalid display boolean fails fast.
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '非法配置',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证非法 display 类型拒检',
        entry: 'index.html',
        icon: 'icon.png',
        display: { horizontal_scroll: 'yes' },
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    const badReport = verifyMiniAppDirectory(distDir)
    expect(badReport.ok).toBe(false)
    expect(badReport.errors.some((e) => e.code === 'manifest_display_invalid')).toBe(true)

    const defaultCss = buildDesktopAppShellBaselineCSS()
    expect(defaultCss).toContain('@layer arkme-baseline{')
    expect(defaultCss).toContain(':where(html, body)')
    expect(defaultCss).toContain('overflow-x:clip')
    expect(defaultCss).toContain('-webkit-user-select:none')
    expect(defaultCss).toContain('[data-selectable]')
    expect(defaultCss).toContain('font-size:16px')
    expect(defaultCss).not.toContain('!important')

    const unlockedCss = buildDesktopAppShellBaselineCSS({
      horizontal_scroll: true,
      allow_selection: true,
      allow_zoom: true,
    })
    expect(unlockedCss).not.toContain('overflow-x:clip')
    expect(unlockedCss).not.toContain('-webkit-user-select:none')
    expect(unlockedCss).not.toContain('font-size:16px')

    // Linear-time CSS scanner: huge repeated comments must stay O(N) (<150ms) and avoid false positives
    // on max-width, descendant/sibling selectors, CSS custom properties, and desktop @media breakpoints.
    writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '合法响应式测试',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '验证 CSS 体验扫描线性性能与零误报',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [],
        allowed_external_urls: [],
      }),
    )
    writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><script type="module" src="./assets/app.js"></script></body></html>',
    )
    const trickyCss = [
      `/* ${'input '.repeat(16000)} body { width: 999px; } */`,
      ':root { --input-font-size: 12px; }',
      'body { max-width: 680px; margin: 0 auto; }',
      'body .modal { width: 640px; }',
      'input + label { font-size: 12px; }',
      '@media (min-width: 768px) { body { width: 720px; } }',
    ].join('\n')
    writeFileSync(path.join(distDir, 'assets', 'style.css'), trickyCss)
    const t0 = performance.now()
    const cleanReport = verifyMiniAppDirectory(distDir)
    const elapsedMs = performance.now() - t0
    expect(cleanReport.ok).toBe(true)
    expect(cleanReport.warnings).toEqual([])
    expect(elapsedMs).toBeLessThan(200)

    // Verify true positive on >430px (e.g. 480px) fixed body width.
    writeFileSync(path.join(distDir, 'assets', 'style.css'), 'body { width: 480px; }')
    const wide480 = verifyMiniAppDirectory(distDir)
    expect(wide480.ok).toBe(true)
    expect(wide480.warnings.map((w) => w.code)).toContain('mobile_fixed_wide_body')

    // F2 + F3 linear-time ReDoS regression: unclosed repeated <meta tags and deeply nested @layer blocks stay strictly O(N).
    writeFileSync(path.join(distDir, 'index.html'), `${'<meta '.repeat(40_000)}<script type="module" src="./assets/app.js"></script>`)
    writeFileSync(path.join(distDir, 'assets', 'style.css'), `${'@layer a{'.repeat(20_000)}${'}'.repeat(20_000)}`)
    const tLin = performance.now()
    const linReport = verifyMiniAppDirectory(distDir)
    const linMs = performance.now() - tLin
    expect(linReport.ok).toBe(true)
    expect(linReport.warnings.map((w) => w.code)).toContain('mobile_viewport_missing')
    expect(linMs).toBeLessThan(200)

    // F4: starter templates must not hardcode root overflow-x clipping so manifest.display.horizontal_scroll works alone.
    const tplDir = makeTempDir('jotmo-miniapp-tpl-escape-')
    writeMiniAppTemplateProject(tplDir, { name: '模板横滚测试', description: '验证模板不锁死根横滚' })
    const reactThemeCss = readFileSync(path.join(tplDir, 'src', 'styles', 'theme.css'), 'utf8')
    expect(reactThemeCss).not.toContain('overflow-x:')
    expect(reactThemeCss).not.toContain('max-width: 100%')
    const zeroDir = makeTempDir('jotmo-miniapp-zero-escape-')
    writeZeroBuildMiniAppTemplate(zeroDir, { name: '零构建横滚测试', description: '验证零构建模板不锁死根横滚' })
    const zeroCss = readFileSync(path.join(zeroDir, 'assets', 'style.css'), 'utf8')
    expect(zeroCss).not.toContain('overflow-x:')
    expect(zeroCss).not.toContain('max-width: 100%')
  })

  it('uses environment-matched page_deeplink_template fallback on TEST --base-url and never forges prod URLs on custom origins (R2 F6)', async () => {
    const workDir = makeTempDir('jotmo-miniapp-cli-deeplink-env-')
    writeZeroBuildMiniAppTemplate(workDir, { name: '深链环境测试', description: '验证 CLI 非生产环境深链模板回退' })
    const prevKey = process.env.JOTMO_API_KEY
    process.env.JOTMO_API_KEY = 'ak_test_dummy_key_123456'

    const makePublishFetch = () => (async (_input: string | URL | Request, init?: RequestInit) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : ''
      const rpc = bodyStr ? (JSON.parse(bodyStr) as { id?: number; params?: { name?: string } }) : {}
      const toolName = rpc.params?.name ?? ''
      if (toolName === 'create_miniapp_publish_session') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id ?? 1,
          result: {
            structuredContent: {
              publish_session_id: 'ps_test_1',
              extension_id: 'mp-11112222333344445555666677778888',
              version: '0.1.0',
              visibility: 'private',
              channel: 'stable',
              status: 'uploading',
              idempotent_replay: false,
              artifact_upload: {
                url: 'https://upload.example.test/put',
                method: 'PUT',
                headers: { 'Content-Type': 'application/zip' },
                expires_at: '2030-01-01T00:00:00Z',
              },
            },
          },
        }), { status: 200 })
      }
      if (toolName === 'complete_miniapp_publish_session') {
        // Deliberately omit page_deeplink_template from upstream response to test CLI fallback logic
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id ?? 2,
          result: {
            structuredContent: {
              publish_session_id: 'ps_test_1',
              extension_id: 'mp-11112222333344445555666677778888',
              version: '0.1.0',
              visibility: 'private',
              channel: 'stable',
              status: 'published',
              execution_state: 'published',
              can_resume: false,
              next_step_hint: '测试发布完成',
            },
          },
        }), { status: 200 })
      }
      // Binary PUT upload
      return new Response('', { status: 200 })
    }) as unknown as typeof fetch

    try {
      const testOut: string[] = []
      const testCode = await runCli(
        ['publish', workDir, '--base-url', 'https://jotmo-openapi.senguo.me', '--json'],
        { stdout: s => testOut.push(s), stderr: () => undefined, cwd: () => workDir, fetchImpl: makePublishFetch() },
      )
      expect(testCode).toBe(0)
      const testJson = JSON.parse(testOut.join('\n')) as Record<string, unknown>
      expect(testJson.page_deeplink_template).toBe(
        'https://jotmo-app.senguo.me/app/miniapp/mp-11112222333344445555666677778888?page=<route>&conversation_id=<id>',
      )

      const customOut: string[] = []
      const customCode = await runCli(
        ['publish', workDir, '--base-url', 'http://127.0.0.1:18080', '--json'],
        { stdout: s => customOut.push(s), stderr: () => undefined, cwd: () => workDir, fetchImpl: makePublishFetch() },
      )
      expect(customCode).toBe(0)
      const customJson = JSON.parse(customOut.join('\n')) as Record<string, unknown>
      expect(customJson.page_deeplink_template).toBeUndefined()
    } finally {
      if (prevKey === undefined) delete process.env.JOTMO_API_KEY
      else process.env.JOTMO_API_KEY = prevKey
    }
  })
})
