import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp as mkdtempAsync, rm as rmAsync } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import {
  cleanArkmeAssetDisplayTitle,
  normalizeArkmeAssetLinkResolveInput,
  parseArkmeAssetLink,
} from '../src/arkme-asset-link.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { createArkmeSdk, parseArkmeAssetLink as sdkParseArkmeAssetLink } from '../src/sdk/index.js'
import { FileTransfers } from '../src/services/file-transfers.js'
import { MediaService } from '../src/services/media-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import { createArkmeCoreToolDefinitions } from '../src/tools/index.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)))

function createTestConfig(overrides: Partial<ArkmeServiceConfig> = {}): ArkmeServiceConfig {
  return {
    environment: 'prod',
    authBaseUrl: 'https://auth.example.com',
    recordBaseUrl: 'https://record.example.com',
    chatBaseUrl: 'https://chat.example.com',
    worldBaseUrl: 'https://world.example.com',
    relationBaseUrl: 'https://relation.example.com',
    intelligentBaseUrl: 'https://intelligent.example.com',
    audioBaseUrl: 'https://audio.example.com',
    routePath: '/arkme-self/api',
    requestTimeoutMs: 5_000,
    maxTextLength: 20_000,
    geetestCaptchaId: 'test',
    interwovenMomentsEnabled: true,
    ...overrides,
  }
}

function createMemorySessionStore(initial: ArkmeSessionCredentials | undefined): ArkmeSessionStore & {
  current: ArkmeSessionCredentials | undefined
} {
  const store = {
    current: initial,
    async read() { return store.current },
    async write(credentials: ArkmeSessionCredentials) { store.current = credentials },
    async delete() { store.current = undefined },
  }
  return store
}

function createMediaHarness(
  fetchImpl: typeof fetch,
  initialUserId = 10536,
  stateStoreOverrides: Partial<StateStore> = {},
) {
  const sessionStore = createMemorySessionStore({
    userId: initialUserId,
    accessToken: `access-token-${String(initialUserId)}`,
    refreshToken: `refresh-token-${String(initialUserId)}`,
  })
  const saveMediaRefRecoveries = vi.fn(async () => {})
  const stateStore = {
    saveMediaRefRecoveries,
    ...stateStoreOverrides,
  } as unknown as StateStore
  const runtime = new ServiceRuntime(createTestConfig(), sessionStore, stateStore, fetchImpl)
  const profile = new ProfileService(runtime)
  const media = new MediaService(
    runtime,
    profile,
    { openWorldImageRef: async () => { throw new Error('unused') } },
    { recordUid: () => '' },
  )
  return { runtime, media, sessionStore, saveMediaRefRecoveries }
}

describe('parseArkmeAssetLink & normalizeArkmeAssetLinkResolveInput', () => {
  it('parses sandbox #arkme_asset links with mime, name (+ spaces and percent-encoding), and icon prefix', () => {
    const url = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/a.xlsx?x-oss-signature=old#arkme_asset=fa_req-xlsx-1&mime=application%2Fvnd.openxmlformats-officedocument.spreadsheetml.sheet&name=Q4+%E6%8A%A5%E8%A1%A8%26%E6%98%8E%E7%BB%86.xlsx'
    const parsed = parseArkmeAssetLink(url, '📄 Q4 报表.xlsx')
    expect(parsed).toEqual({
      fileAssetUid: 'fa_req-xlsx-1',
      title: 'Q4 报表.xlsx',
      mimeHint: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileNameHint: 'Q4 报表&明细.xlsx',
      rawUrl: url,
    })
    expect(sdkParseArkmeAssetLink(url, '📄 Q4 报表.xlsx')).toEqual(parsed)
  })

  it('parses controlled /asset/v1.<payload>.<sig> share links with or without #arkme_asset fragment', () => {
    const token = 'v1.eyJ2IjoxLCJvIjoxMDUzNiwiYSI6ImZhXzEiLCJzayI6ImZvcndhcmQiLCJleHAiOjE5MDAwMDAwMDB9.sig_abc123'
    const tokenOnlyUrl = `https://app.arkme.ai/asset/${token}`
    expect(parseArkmeAssetLink(tokenOnlyUrl, '🎬 导出视频.mp4')).toEqual({
      grantToken: token,
      title: '导出视频.mp4',
      rawUrl: tokenOnlyUrl,
    })

    const combinedUrl = `https://jiwo.cc/asset/${token}#arkme_asset=fa_1&name=demo.mp4`
    expect(parseArkmeAssetLink(combinedUrl)).toEqual({
      fileAssetUid: 'fa_1',
      grantToken: token,
      title: 'demo.mp4',
      fileNameHint: 'demo.mp4',
      rawUrl: combinedUrl,
    })
  })

  it('rejects non-http(s) schemes, credentials in URL, invalid uid/token, and conflicting url/explicit inputs', () => {
    expect(parseArkmeAssetLink('javascript:alert(1)#arkme_asset=fa_1')).toBeUndefined()
    expect(parseArkmeAssetLink('https://user:pass@example.com/a#arkme_asset=fa_1')).toBeUndefined()
    expect(parseArkmeAssetLink('https://example.com/a#arkme_asset=../etc/passwd')).toBeUndefined()
    expect(parseArkmeAssetLink('https://example.com/asset/v1.only-two-parts')).toBeUndefined()
    expect(cleanArkmeAssetDisplayTitle('📄 🎬  report.pdf')).toBe('report.pdf')

    const conflict = normalizeArkmeAssetLinkResolveInput({
      url: 'https://example.com/a#arkme_asset=fa_1',
      fileAssetUid: 'fa_2',
    })
    expect(conflict.ok).toBe(false)
  })
})

describe('MediaService.resolveAssetLink (single Host owner)', () => {
  it('resolves own asset via context-resolve, returns only opaque refs (never raw OSS URL), and re-signs on expiry without SQLite token persistence', async () => {
    let resolveCount = 0
    let ossFetchCount = 0
    const grantToken = 'v1.eyJ2IjoxLCJvIjoyMDAxLCJhIjoiZmFfMSIsInNrIjoiZm9yd2FyZCIsImV4cCI6MTkwMDAwMDAwMH0.sig_xyz'
    const expiredOssUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/docs/report.xlsx?x-oss-date=20200101T000000Z&x-oss-expires=600&x-oss-signature=expired_sig'
    const freshOssUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/docs/report.xlsx?x-oss-date=20990101T000000Z&x-oss-expires=3600&x-oss-signature=fresh_sig'

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === 'https://record.example.com/api/v1/files/assets/context-resolve') {
        resolveCount += 1
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        expect(body).toEqual({ file_asset_uid: 'fa_report_1', grant_token: grantToken })
        return new Response(JSON.stringify({
          code: 0,
          message: 'ok',
          data: {
            file_asset_uid: 'fa_report_1',
            file_name: 'Q4报告.xlsx',
            mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            file_kind: 4,
            size: 16,
            download_url: resolveCount === 1 ? expiredOssUrl : freshOssUrl,
            download_url_expires_at: Date.now() + 3600_000,
            scope_kind: 'forward',
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === freshOssUrl) {
        ossFetchCount += 1
        return new Response('xlsx-binary-data', {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        })
      }
      throw new Error(`unexpected fetch: ${url}`)
    }

    const { media, saveMediaRefRecoveries } = createMediaHarness(fetchImpl)
    try {
      const resolved = await media.resolveAssetLink({
        url: `https://app.arkme.ai/asset/${grantToken}#arkme_asset=fa_report_1`,
      })

      expect(resolved.fileAssetUid).toBe('fa_report_1')
      expect(resolved.scopeKind).toBe('forward')
      expect(resolved.block.kind).toBe('file')
      expect(resolved.block.fileName).toBe('Q4报告.xlsx')
      expect(resolved.block.originalRef).toMatch(/^arkme-media-v1\./)
      expect(resolved.block.mediaRef).toBe(resolved.block.originalRef)

      // Security boundary: serialized response must never leak signed OSS URLs, signatures, or grantToken.
      const serialized = JSON.stringify(resolved)
      expect(serialized).not.toContain('oss-cn-hangzhou')
      expect(serialized).not.toContain('x-oss-signature')
      expect(serialized).not.toContain(grantToken)

      // grantToken-bearing asset_link descriptors are never persisted into SQLite media_ref_recovery.
      await media.flushPendingMediaRefRecovery()
      expect(saveMediaRefRecoveries).not.toHaveBeenCalled()

      // Fetching media after the first signed URL is expired proactively refreshes via context-resolve!
      const fetched = await media.fetchMedia(resolved.block.originalRef!, undefined, undefined, true)
      expect(await fetched.response.text()).toBe('xlsx-binary-data')
      expect(resolveCount).toBe(2)
      expect(ossFetchCount).toBe(1)
    } finally {
      media.dispose()
    }
  })

  it('maps 403/404/410 structured errors accurately without misclassifying 403 as session expiry or falling back on shared_asset_not_found', async () => {
    const calledPaths: string[] = []
    let mode: 'unauthorized' | 'expired' | 'revoked' | 'not_found' | 'legacy_404' | 'evil_host' = 'unauthorized'

    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      calledPaths.push(url.pathname)
      if (url.pathname === '/api/v1/files/assets/context-resolve') {
        if (mode === 'unauthorized') {
          return new Response(JSON.stringify({ code: 403, msg: '暂无权限访问该文件', error_code: 'shared_asset_unauthorized' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'expired') {
          return new Response(JSON.stringify({ code: 404, msg: '访问链接已过期', error_code: 'shared_asset_expired' }), {
            status: 410,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'revoked') {
          return new Response(JSON.stringify({ code: 404, msg: '该转发或分享已失效', error_code: 'shared_asset_revoked' }), {
            status: 410,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'not_found') {
          return new Response(JSON.stringify({ code: 404, msg: '文件不存在或已被删除', error_code: 'shared_asset_not_found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'legacy_404') {
          return new Response('404 page not found', { status: 404 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            file_asset_uid: 'fa_evil',
            file_name: 'evil.pdf',
            mime_type: 'application/pdf',
            file_kind: 4,
            size: 10,
            download_url: 'https://evil.example.com/secret.pdf',
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.pathname === '/api/v1/files/assets/query') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              file_asset_uid: 'fa_legacy',
              status: 'ready',
              file_name: 'legacy.pdf',
              mime_type: 'application/pdf',
              file_kind: 4,
              size: 42,
              download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/legacy.pdf?x-oss-signature=ok',
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      throw new Error(`unexpected path: ${url.pathname}`)
    }

    const { media } = createMediaHarness(fetchImpl)
    try {
      mode = 'unauthorized'
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_1' })).rejects.toMatchObject({
        code: 'asset-link-unauthorized',
        httpStatus: 403,
        message: '暂无权限访问该文件',
      })
      // Must NOT have called auth token refresh on business 403.
      expect(calledPaths).toEqual(['/api/v1/files/assets/context-resolve'])

      mode = 'expired'
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_1' })).rejects.toMatchObject({
        code: 'asset-link-expired',
        httpStatus: 410,
      })

      mode = 'revoked'
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_1' })).rejects.toMatchObject({
        code: 'asset-link-revoked',
        httpStatus: 410,
      })

      calledPaths.length = 0
      mode = 'not_found'
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_deleted' })).rejects.toMatchObject({
        code: 'asset-link-not-found',
        httpStatus: 404,
      })
      // Definite shared_asset_not_found must NOT fall back to /assets/query.
      expect(calledPaths).toEqual(['/api/v1/files/assets/context-resolve'])

      calledPaths.length = 0
      mode = 'legacy_404'
      const fallback = await media.resolveAssetLink({ fileAssetUid: 'fa_legacy' })
      expect(fallback.fileAssetUid).toBe('fa_legacy')
      expect(fallback.block.fileName).toBe('legacy.pdf')
      expect(calledPaths).toEqual(['/api/v1/files/assets/context-resolve', '/api/v1/files/assets/query'])

      mode = 'evil_host'
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_evil' })).rejects.toMatchObject({
        code: 'media-host-rejected',
        httpStatus: 403,
      })
    } finally {
      media.dispose()
    }
  })

  it('rejects with asset-link-account-changed if active session switches mid-flight', async () => {
    let switchSession: (() => void) | undefined
    const fetchImpl: typeof fetch = async () => {
      switchSession?.()
      return new Response(JSON.stringify({
        code: 0,
        data: {
          file_asset_uid: 'fa_race',
          file_name: 'race.pdf',
          mime_type: 'application/pdf',
          file_kind: 4,
          size: 5,
          download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/race.pdf?x-oss-signature=ok',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const { media, runtime } = createMediaHarness(fetchImpl, 10536)
    switchSession = () => {
      void runtime.writeSession({
        userId: 99999,
        accessToken: 'other-access',
        refreshToken: 'other-refresh',
      })
    }
    try {
      await expect(media.resolveAssetLink({ fileAssetUid: 'fa_race' })).rejects.toMatchObject({
        code: 'asset-link-account-changed',
        httpStatus: 409,
      })
    } finally {
      media.dispose()
    }
  })
})

describe('Host route + SDK + external consumer + DSH Tool parity', () => {
  it('serves files.asset.resolve over Host API, enforces SDK capability gate, and bridges arkme_file_resolve_asset -> arkme_file_receive', async () => {
    const dir = await mkdtempAsync(join(tmpdir(), 'arkme asset link '))
    const freshOssUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/42/report.md?x-oss-date=20990101T000000Z&x-oss-expires=3600&x-oss-signature=secret_sig'
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url === 'https://record.example.com/api/v1/files/assets/context-resolve') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            file_asset_uid: 'fa_doc_42',
            file_name: '周报.md',
            mime_type: 'text/markdown',
            file_kind: 4,
            size: 12,
            download_url: freshOssUrl,
            download_url_expires_at: Date.now() + 3600_000,
            scope_kind: 'direct',
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === freshOssUrl) {
        return new Response('# Hello Arko', { status: 200, headers: { 'Content-Type': 'text/markdown' } })
      }
      throw new Error(`unexpected fetch: ${url}`)
    }

    const { media } = createMediaHarness(fetchImpl, 42)
    const filesOwner = new FileTransfers(dir, {
      currentUser: async () => 42,
      retainedFileRefs: async () => [],
      validateSource: async () => {},
      upload: async () => { throw new Error('unused') },
      send: async () => { throw new Error('unused') },
      fetchMedia: (mediaRef, _range, signal, originalOnly) => media.fetchMedia(mediaRef, undefined, signal, originalOnly),
    }, 1024 * 1024)

    let featureEnabled = true
    const facade = {
      providerCapabilities: () => ({
        contractVersion: 1,
        provider: '@senguoyun/dsh-arkme',
        sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'prod',
        features: {
          ...(featureEnabled ? { assetLinkResolve: true } : {}),
        },
        limits: {},
      }),
      resolveAssetLink: (input: Parameters<MediaService['resolveAssetLink']>[0], signal?: AbortSignal) =>
        media.resolveAssetLink(input, signal),
      fileReceive: (mediaRef: string, start?: boolean) => filesOwner.reception(mediaRef, start),
      fileCapabilities: () => filesOwner.capabilities(),
      fileSessionUser: async () => 42,
      fileList: () => filesOwner.files(),
      fileOpenLocal: (ref: string) => filesOwner.openLocal(ref),
      fileSearch: async () => ({ items: [], nextCursor: '' }),
      fileStageBytes: (b64: string, meta: { fileName: string; mimeType: string }) => filesOwner.stageBytes(b64, meta),
      fileStageSnapshotCreate: () => { throw new Error('unused') },
      fileStageSnapshotCommit: () => { throw new Error('unused') },
      fileStageSnapshotDiscard: async () => {},
      fileRemove: (ref: string) => filesOwner.remove(ref),
      fileSend: () => { throw new Error('unused') },
      fileSendTasks: () => filesOwner.tasks(),
      fileSendRetry: () => { throw new Error('unused') },
      fileSendDiscard: async () => {},
      fileSendReconcile: () => { throw new Error('unused') },
    }

    const options = { expectedPort: 0, allowNonLoopback: false }
    const api = createArkmeHostApi(facade as never, options)
    const server = createServer((req, res) => { void api(req, res) })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address !== 'object') throw new Error('missing server address')
    options.expectedPort = address.port
    const base = `http://127.0.0.1:${address.port}`

    try {
      const sdk = createArkmeSdk({ fetchImpl: (url, init) => fetch(new URL(String(url), base), init) })
      const resolved = await sdk.resolveAssetLink('https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.md?x-oss-signature=old#arkme_asset=fa_doc_42')
      expect(resolved.fileAssetUid).toBe('fa_doc_42')
      expect(resolved.block.originalRef).toMatch(/^arkme-media-v1\./)
      expect(JSON.stringify(resolved)).not.toContain('secret_sig')

      // Unsupported older provider fails cleanly with upgrade message.
      featureEnabled = false
      const legacySdk = createArkmeSdk({ fetchImpl: (url, init) => fetch(new URL(String(url), base), init) })
      await expect(legacySdk.resolveAssetLink({ fileAssetUid: 'fa_doc_42' })).rejects.toThrow('不支持文件资产链接解析')
      featureEnabled = true

      // DSH Tool parity: arkme_file_resolve_asset -> arkme_file_receive
      const defs = createArkmeCoreToolDefinitions(facade as never, 'business')
      const resolveTool = defs.find(def => def.name === 'arkme_file_resolve_asset')
      const receiveTool = defs.find(def => def.name === 'arkme_file_receive')
      expect(resolveTool).toBeDefined()
      expect(receiveTool).toBeDefined()

      const resolveOut = await resolveTool!.execute(
        { url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.md?x-oss-signature=old#arkme_asset=fa_doc_42' } as never,
        { callId: 'call-1', signal: new AbortController().signal } as never,
      )
      const resolveText = typeof resolveOut === 'string' ? resolveOut : JSON.stringify(resolveOut)
      expect(resolveText).toContain('fa_doc_42')
      expect(resolveText).toContain('arkme-media-v1.')
      expect(resolveText).not.toContain('secret_sig')
      expect(resolveText).not.toContain(dir)

      const refMatch = /"original_ref":\s*"(arkme-media-v1\.[^"]+)"/.exec(resolveText)
      expect(refMatch).not.toBeNull()
      const originalRef = refMatch![1]!

      // Start reception using the opaque original_ref returned by arkme_file_resolve_asset
      let receptionText = ''
      for (let i = 0; i < 20; i += 1) {
        const out = await receiveTool!.execute(
          { original_ref: originalRef, start: i === 0 } as never,
          { callId: `call-recv-${String(i)}`, signal: new AbortController().signal } as never,
        )
        receptionText = typeof out === 'string' ? out : JSON.stringify(out)
        if (receptionText.includes('"state": "ready"')) break
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      expect(receptionText).toContain('"state": "ready"')
      expect(receptionText).toContain('arkme-file-v1.')
      expect(receptionText).not.toContain(dir)
    } finally {
      server.close()
      media.dispose()
      await rmAsync(dir, { recursive: true, force: true })
    }
  })

  it('compiles an external TypeScript SDK consumer without importing private plugin internals', () => {
    const tsconfigRaw = ts.readConfigFile(join(ROOT_DIR, 'tsconfig.json'), p => readFileSync(p, 'utf8'))
    const parsedConfig = ts.parseJsonConfigFileContent(tsconfigRaw.config, ts.sys, ROOT_DIR)
    const consumerPath = join(ROOT_DIR, 'src/__virtual_asset_link_consumer__.ts')
    const consumerSource = `
      import {
        createArkmeSdk,
        parseArkmeAssetLink,
        type ArkmeAssetLinkResolveInput,
        type ArkmeResolvedAssetLink,
      } from './sdk/index.js'

      export async function openAssetFromExternalPlugin(url: string): Promise<ArkmeResolvedAssetLink | undefined> {
        const parsed = parseArkmeAssetLink(url)
        if (!parsed) return undefined
        const sdk = createArkmeSdk()
        const input: ArkmeAssetLinkResolveInput = {
          url: parsed.rawUrl,
          ...(parsed.fileNameHint ? { fileNameHint: parsed.fileNameHint } : {}),
        }
        return await sdk.resolveAssetLink(input)
      }
    `
    const host = ts.createCompilerHost(parsedConfig.options)
    const origGetSourceFile = host.getSourceFile.bind(host)
    const origFileExists = host.fileExists.bind(host)
    host.fileExists = fileName => fileName === consumerPath || origFileExists(fileName)
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
      if (fileName === consumerPath) {
        return ts.createSourceFile(fileName, consumerSource, languageVersion, true)
      }
      return origGetSourceFile(fileName, languageVersion, onError, shouldCreate)
    }
    const program = ts.createProgram([consumerPath], { ...parsedConfig.options, noEmit: true }, host)
    const diagnostics = ts.getPreEmitDiagnostics(program, program.getSourceFile(consumerPath))
    expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  })
})
