import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp as mkdtempAsync, readdir as readdirAsync, rm as rmAsync, stat as statAsync } from 'node:fs/promises'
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
import { projectForwardRecordsPreview } from '../src/forward-records-presentation.js'
import { createArkmeSdk, parseArkmeAssetLink as sdkParseArkmeAssetLink } from '../src/sdk/index.js'
import { chatTimelineItems } from '../src/services/chat-service/timeline-reader.js'
import { FileTransfers } from '../src/services/file-transfers.js'
import { MediaService } from '../src/services/media-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { createArkmeLocalFileHandler } from '../src/rich-media-routes.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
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
  configOverrides: Partial<ArkmeServiceConfig> = {},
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
  const runtime = new ServiceRuntime(createTestConfig(configOverrides), sessionStore, stateStore, fetchImpl)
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

  it('decodes legacy double-encoded sandbox fragments while preserving literal % in single-encoded names', () => {
    const legacyDouble = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/doc.pdf?x-oss-signature=old#arkme_asset=fa_legacy_1&mime=application%252Fpdf&name=50%2525%25E6%258A%2598%25E6%2589%25A3+%2526+%25E8%2580%2583%25E5%258B%25A4+%2528Q4%2529.pdf'
    expect(parseArkmeAssetLink(legacyDouble)).toEqual({
      fileAssetUid: 'fa_legacy_1',
      title: '50%折扣 & 考勤 (Q4).pdf',
      mimeHint: 'application/pdf',
      fileNameHint: '50%折扣 & 考勤 (Q4).pdf',
      rawUrl: legacyDouble,
    })

    const singleWithPercent = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/doc.pdf?x-oss-signature=fresh#arkme_asset=fa_new_1&mime=application%2Fpdf&name=50%25%E6%8A%98%E6%89%A3+%26+%E8%80%83%E5%8B%A4+%28Q4%29.pdf'
    expect(parseArkmeAssetLink(singleWithPercent)).toEqual({
      fileAssetUid: 'fa_new_1',
      title: '50%折扣 & 考勤 (Q4).pdf',
      mimeHint: 'application/pdf',
      fileNameHint: '50%折扣 & 考勤 (Q4).pdf',
      rawUrl: singleWithPercent,
    })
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

  it('bypasses original disk cache and enforces revocation on controlled share grants while direct assets keep caching', async () => {
    const dir = await mkdtempAsync(join(tmpdir(), 'arkme-asset-revoke-'))
    let nowMs = Date.UTC(2026, 11, 28, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    let revoked = false
    let contextResolveCalls = 0
    let ossFetches = 0

    const makeSignedUrl = (path: string, expiresAtMs: number, sig: string) =>
      `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/${path}?Expires=${String(Math.floor(expiresAtMs / 1000))}&x-oss-signature=${sig}`

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/files/assets/context-resolve')) {
        contextResolveCalls += 1
        if (revoked) {
          return new Response(JSON.stringify({ code: 404, msg: '该转发或分享已失效', error_code: 'shared_asset_revoked' }), {
            status: 410,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            file_asset_uid: 'fa_shared_1',
            file_name: 'shared.pdf',
            mime_type: 'application/pdf',
            file_kind: 4,
            size: 9,
            scope_kind: 'copy_link',
            grant_expires_at: nowMs + 600_000,
            download_url: makeSignedUrl('10536/shared.pdf', nowMs + 120_000, 'sig-1'),
            download_url_expires_at: nowMs + 120_000,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      ossFetches += 1
      return new Response('%PDF-1.7\n', { status: 200, headers: { 'content-type': 'application/pdf' } })
    }) as unknown as typeof fetch

    const { media } = createMediaHarness(fetchImpl, 20002, {}, { fileStateDirectory: dir })
    try {
      const resolved = await media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.payloadShared.sigShared#arkme_asset=fa_shared_1',
      })
      const first = await media.fetchMedia(resolved.block.originalRef!)
      expect(first.descriptor.controlledGrant).toBe(true)
      expect(await first.response.text()).toBe('%PDF-1.7\n')
      expect(ossFetches).toBe(1)

      // Auto-preview via files.receive completes into ephemeral .controlled storage (never persisted to state.json).
      const openedPaths: string[] = []
      const controlledFilesOwner = new FileTransfers(dir, {
        currentUser: async () => 20002,
        retainedFileRefs: async () => [],
        validateSource: async () => {},
        upload: async () => { throw new Error('unused') },
        send: async () => { throw new Error('unused') },
        fetchMedia: (ref, signal) => media.fetchMedia(ref, undefined, signal, true),
        verifyControlledMediaAccess: (ref, signal) => media.verifyControlledMediaAccess(ref, signal),
        openPath: async path => { openedPaths.push(path) },
      }, 50 * 1024 * 1024)
      try {
        let rec = await controlledFilesOwner.reception(resolved.block.originalRef!, true)
        for (let i = 0; i < 20 && rec.state === 'receiving'; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 15))
          rec = await controlledFilesOwner.reception(resolved.block.originalRef!, false)
        }
        expect(rec.state).toBe('ready')
        const previewFileRef = rec.file?.fileRef ?? ''
        expect(previewFileRef).toMatch(/^arkme-file-v1\./)

        // Ordinary attachment readLocal (without allowControlled) MUST reject controlled preview refs even while valid.
        await expect(controlledFilesOwner.readLocal(previewFileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
        // Controlled local read & native open succeed while the share is alive.
        const allowedLocal = await controlledFilesOwner.readLocal(previewFileRef, { allowControlled: true })
        expect(allowedLocal.file.fileRef).toBe(previewFileRef)
        await controlledFilesOwner.openLocal(previewFileRef)
        expect(openedPaths.length).toBe(1)

        // Revoke the share IMMEDIATELY WITHOUT calling files.receive again, while the OSS signature is STILL fresh:
        // direct HTTP GET / HEAD / Range via /files/local, readLocal, openLocal, and openLocalFolder MUST all reject and purge disk copies!
        revoked = true
        const localServer = createServer(createArkmeLocalFileHandler(
          { fileReadLocal: (ref: string, signal?: AbortSignal) => controlledFilesOwner.readLocal(ref, { allowControlled: true, ...(signal === undefined ? {} : { signal }) }) } as never,
          { expectedPort: 0, allowNonLoopback: false },
        ))
        await new Promise<void>(resolve => localServer.listen(0, '127.0.0.1', () => resolve()))
        const port = (localServer.address() as { port: number }).port
        const localHandler = createArkmeLocalFileHandler(
          { fileReadLocal: (ref: string, signal?: AbortSignal) => controlledFilesOwner.readLocal(ref, { allowControlled: true, ...(signal === undefined ? {} : { signal }) }) } as never,
          { expectedPort: port, allowNonLoopback: false },
        )
        localServer.removeAllListeners('request')
        localServer.on('request', localHandler)
        try {
          const getRes = await fetch(`http://127.0.0.1:${String(port)}/files/local?ref=${encodeURIComponent(previewFileRef)}`, {
            headers: { host: `127.0.0.1:${String(port)}`, range: 'bytes=0-3' },
          })
          expect(getRes.status).toBe(410)
          const headRes = await fetch(`http://127.0.0.1:${String(port)}/files/local?ref=${encodeURIComponent(previewFileRef)}`, {
            method: 'HEAD',
            headers: { host: `127.0.0.1:${String(port)}` },
          })
          expect(headRes.status).toBe(400)
        } finally {
          localServer.close()
        }
        await expect(controlledFilesOwner.readLocal(previewFileRef, { allowControlled: true })).rejects.toMatchObject({
          code: 'file-ref-invalid',
          retryable: false,
        })
        await expect(controlledFilesOwner.openLocal(previewFileRef)).rejects.toMatchObject({
          code: 'file-ref-invalid',
          retryable: false,
        })
        await expect(controlledFilesOwner.openLocalFolder(previewFileRef)).rejects.toMatchObject({
          code: 'file-ref-invalid',
          retryable: false,
        })
        await expect(media.fetchMedia(resolved.block.originalRef!)).rejects.toMatchObject({
          code: 'media-ref-invalid',
          retryable: false,
        })

        // Simulate restart with a fresh FileTransfers instance loading the same directory:
        // controlled preview files were never written to state.json and .controlled/ is swept on startup.
        const restartedFilesOwner = new FileTransfers(dir, {
          currentUser: async () => 20002,
          retainedFileRefs: async () => [],
          validateSource: async () => {},
          upload: async () => { throw new Error('unused') },
          send: async () => { throw new Error('unused') },
          fetchMedia: (ref, signal) => media.fetchMedia(ref, undefined, signal, true),
          verifyControlledMediaAccess: (ref, signal) => media.verifyControlledMediaAccess(ref, signal),
          openPath: async path => { openedPaths.push(path) },
        }, 50 * 1024 * 1024)
        try {
          await expect(restartedFilesOwner.readLocal(previewFileRef, { allowControlled: true })).rejects.toMatchObject({
            code: 'file-ref-invalid',
          })
          expect(await restartedFilesOwner.files()).toEqual([])
        } finally {
          restartedFilesOwner.dispose()
        }
        expect(contextResolveCalls).toBeGreaterThanOrEqual(4)
      } finally {
        controlledFilesOwner.dispose()
      }
    } finally {
      nowSpy.mockRestore()
      media.dispose()
      await rmAsync(dir, { recursive: true, force: true })
    }
  })

  it('fails closed on controlled media reads during Record 503 outage or account switch (never falls back to stale OSS URL)', async () => {
    let activeUserId = 20002
    let recordMode: 'ok' | '503' | 'switch-midflight' = 'ok'
    let ossFetches = 0
    const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0)

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/files/assets/context-resolve')) {
        if (recordMode === '503') {
          return new Response('service unavailable', { status: 503 })
        }
        if (recordMode === 'switch-midflight') {
          activeUserId = 30003
        }
        return new Response(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            file_asset_uid: 'fa_ctrl_failclosed',
            file_name: 'secret.pdf',
            mime_type: 'application/pdf',
            file_kind: 4,
            size: 9,
            scope_kind: 'copy_link',
            grant_expires_at: nowMs + 600_000,
            download_url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/secret.pdf?Expires=${String(Math.floor((nowMs + 300_000) / 1000))}&x-oss-signature=fresh`,
            download_url_expires_at: nowMs + 300_000,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      ossFetches += 1
      return new Response('%PDF-1.7\n', { status: 200, headers: { 'content-type': 'application/pdf' } })
    }) as unknown as typeof fetch

    const runtime = {
      config: { environment: 'prod', baseUrl: 'https://record.example.com', worldBaseUrl: 'https://world.example.com', fileStateDirectory: undefined },
      requireSession: async () => ({ userId: activeUserId, accessToken: `tok-${String(activeUserId)}`, refreshToken: `ref-${String(activeUserId)}` }),
      authenticatedPost: async <T>(path: string, body: unknown, session: { userId: number; accessToken: string }, signal?: AbortSignal) => {
        const res = await fetchImpl(`https://record.example.com${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessToken}` },
          body: JSON.stringify(body),
          signal,
        })
        if (!res.ok) {
          throw new ArkmePluginError(`http-${String(res.status)}`, `HTTP ${String(res.status)}`, res.status >= 500 || res.status === 429, res.status, { upstreamStatus: res.status })
        }
        const json = await res.json() as { data: T }
        return json.data
      },
      fetchImpl,
      transportFetch: fetchImpl,
      requestJson: async () => ({}),
      stateStore: { uniqueCode: async () => 'k' },
    } as never
    const media = new MediaService(runtime, { fetch: fetchImpl })
    try {
      const resolved = await media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.payloadCtrl.sigCtrl#arkme_asset=fa_ctrl_failclosed',
      })
      const okRes = await media.fetchMedia(resolved.block.originalRef!)
      expect(await okRes.response.text()).toBe('%PDF-1.7\n')
      expect(ossFetches).toBe(1)

      // 1) Transient Record 503 while OSS signature is STILL fresh: MUST fail closed with retryable 502 and 0 OSS bytes fetched!
      recordMode = '503'
      await expect(media.fetchMedia(resolved.block.originalRef!, 'bytes=0-3')).rejects.toMatchObject({
        code: 'media-fetch-failed',
        retryable: true,
        httpStatus: 502,
      })
      await expect(media.verifyControlledMediaAccess(resolved.block.originalRef!)).rejects.toMatchObject({
        code: 'media-fetch-failed',
        retryable: true,
        httpStatus: 502,
      })
      expect(ossFetches).toBe(1)

      // 2) Account switch mid-refresh: MUST fail closed (never return true or serve stale OSS URL)!
      recordMode = 'switch-midflight'
      await expect(media.verifyControlledMediaAccess(resolved.block.originalRef!)).rejects.toMatchObject({
        code: 'asset-link-account-changed',
        retryable: false,
        httpStatus: 409,
      })
      expect(ossFetches).toBe(1)
    } finally {
      media.dispose()
    }
  })

  it('bounds ephemeral controlled preview cache (including native-open copies) by byte budget and preserves files on cancelled reads', async () => {
    const dir = await mkdtempAsync(join(tmpdir(), 'arkme-ctrl-budget-'))
    const payloadA = 'A'.repeat(60)
    const payloadB = 'B'.repeat(60)
    const openedPaths: string[] = []
    const filesOwner = new FileTransfers(dir, {
      currentUser: async () => 20002,
      retainedFileRefs: async () => [],
      validateSource: async () => {},
      upload: async () => { throw new Error('unused') },
      send: async () => { throw new Error('unused') },
      fetchMedia: async ref => {
        const body = ref.endsWith('.a') ? payloadA : payloadB
        return {
          response: new Response(body, { status: 200, headers: { 'content-length': String(body.length) } }),
          descriptor: { fileName: `${ref.slice(-1)}.txt`, mimeType: 'text/plain', size: body.length, controlledGrant: true },
        }
      },
      verifyControlledMediaAccess: async (_ref, signal) => {
        signal?.throwIfAborted()
        return true
      },
      openPath: async path => { openedPaths.push(path) },
    }, 1024, { maxControlledBytes: 120 })
    try {
      const waitReady = async (mediaRef: string) => {
        let rec = await filesOwner.reception(mediaRef, true)
        for (let i = 0; i < 20 && rec.state === 'receiving'; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 10))
          rec = await filesOwner.reception(mediaRef, false)
        }
        expect(rec.state).toBe('ready')
        return rec.file!.fileRef
      }
      const refA = await waitReady('arkme-media-v1.a')
      // Aborting a controlled read must NOT evict/delete the still-authorized preview copy.
      const abortCtrl = new AbortController()
      abortCtrl.abort(new Error('client-cancelled'))
      await expect(filesOwner.readLocal(refA, { allowControlled: true, signal: abortCtrl.signal })).rejects.toThrow('client-cancelled')
      expect((await filesOwner.readLocal(refA, { allowControlled: true })).file.fileRef).toBe(refA)

      // Opening refA natively creates a read-only (0o400) 60B preview copy (total 120B == budget);
      // staging refB (60B) must evict refA, and concurrent receptions + native-open must stay strictly within disk budget!
      await filesOwner.openLocal(refA)
      expect(openedPaths.length).toBe(1)
      const openStat = await statAsync(openedPaths[0]!)
      expect(openStat.mode & 0o222).toBe(0)

      const refB = await waitReady('arkme-media-v1.b')
      await expect(filesOwner.readLocal(refA, { allowControlled: true })).rejects.toMatchObject({ code: 'file-ref-invalid' })
      expect((await filesOwner.readLocal(refB, { allowControlled: true })).file.fileRef).toBe(refB)

      // Concurrent 4x60B controlled receptions under 120B budget must serialize commit & eviction so on-disk bytes stay <= 120B.
      await Promise.all([
        filesOwner.reception('arkme-media-v1.c', true),
        filesOwner.reception('arkme-media-v1.d', true),
        filesOwner.reception('arkme-media-v1.e', true),
        filesOwner.reception('arkme-media-v1.f', true),
      ])
      await filesOwner.settled()
      const dirBytes = async (root: string): Promise<number> => {
        let sum = 0
        for (const entry of await readdirAsync(root, { withFileTypes: true }).catch(() => [])) {
          const full = join(root, entry.name)
          sum += entry.isDirectory() ? await dirBytes(full) : (await statAsync(full)).size
        }
        return sum
      }
      expect(await dirBytes(join(dir, '20002', '.controlled'))).toBeLessThanOrEqual(120)
      const statuses = await Promise.all(['c', 'd', 'e', 'f'].map(tag => filesOwner.reception(`arkme-media-v1.${tag}`, false)))
      const readyRefs = statuses.filter(s => s.state === 'ready' && s.file).map(s => s.file!.fileRef)
      expect(readyRefs.length).toBe(2)
      // Interleaved openLocal on one surviving ref (60B + 60B open copy = 120B) must evict the other ref and stay <= 120B on disk.
      await filesOwner.openLocal(readyRefs[1]!)
      expect(await dirBytes(join(dir, '20002', '.controlled'))).toBeLessThanOrEqual(120)
      await expect(filesOwner.readLocal(readyRefs[0]!, { allowControlled: true })).rejects.toMatchObject({ code: 'file-ref-invalid' })
    } finally {
      filesOwner.dispose()
      await rmAsync(dir, { recursive: true, force: true })
    }
  })

  it('isolates distinct grantTokens for the same fileAssetUid so revoking one never breaks another', async () => {
    let token2Revoked = false
    const seenTokens: string[] = []
    let nowMs = Date.UTC(2026, 11, 28, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/files/assets/context-resolve')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const tok = String(body.grant_token ?? '')
        seenTokens.push(tok)
        if (tok === 'v1.shareTwo.sig2' && token2Revoked) {
          return new Response(JSON.stringify({ code: 404, msg: 'revoked', error_code: 'shared_asset_revoked' }), {
            status: 410,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            file_asset_uid: 'fa_same_img',
            file_name: 'photo.png',
            mime_type: 'image/png',
            file_kind: 1,
            size: 16,
            scope_kind: 'copy_link',
            grant_expires_at: nowMs + 3_600_000,
            download_url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/photo.png?Expires=${String(Math.floor((nowMs + 60_000) / 1000))}&x-oss-signature=sig-${tok}`,
            preview_url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/photo-thumb.png?Expires=${String(Math.floor((nowMs + 60_000) / 1000))}&x-oss-signature=thumb-${tok}`,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('PNGDATA', { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch

    const { media } = createMediaHarness(fetchImpl, 20002)
    try {
      const res1 = await media.resolveAssetLink({ url: 'https://record.example.com/asset/v1.shareOne.sig1#arkme_asset=fa_same_img' })
      const res2 = await media.resolveAssetLink({ url: 'https://record.example.com/asset/v1.shareTwo.sig2#arkme_asset=fa_same_img' })
      expect(res1.block.originalRef).not.toBe(res2.block.originalRef)
      expect(res1.block.mediaRef).not.toBe(res2.block.mediaRef)

      token2Revoked = true
      nowMs += 70_000
      // Token 1 must still refresh with its own token1 credentials, unaffected by token2 revocation.
      const fetched1 = await media.fetchMedia(res1.block.originalRef!)
      expect(await fetched1.response.text()).toBe('PNGDATA')
      expect(seenTokens.at(-1)).toBe('v1.shareOne.sig1')

      // Token 2 must be rejected as revoked.
      await expect(media.fetchMedia(res2.block.originalRef!)).rejects.toMatchObject({ code: 'asset-link-revoked' })
    } finally {
      nowSpy.mockRestore()
      media.dispose()
    }
  })

  it('issues opaque forwardContextRef for forwarded cards and resolves legacy/expired-token links via forward_context', async () => {
    const seenBodies: Array<Record<string, unknown>> = []
    let forwardAuthorized = true
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      seenBodies.push(body)
      if (body.grant_token === 'v1.expiredFwd.sig') {
        return new Response(JSON.stringify({ code: 404, msg: '访问链接已过期', error_code: 'shared_asset_expired' }), {
          status: 410,
          headers: { 'content-type': 'application/json' },
        })
      }
      const fc = body.forward_context as Record<string, unknown> | undefined
      if (!fc || !forwardAuthorized || fc.chat_session_uid !== 'chat-1' || fc.relation_uid !== 'rel-9' || fc.forward_id !== 'fwd-77' || fc.owner_user_id !== 10536) {
        return new Response(JSON.stringify({ code: 403, msg: '暂无权限访问该文件', error_code: 'shared_asset_unauthorized' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({
        code: 0,
        message: 'success',
        data: {
          file_asset_uid: 'fa_fwd_legacy',
          file_name: 'forwarded.xlsx',
          mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          file_kind: 4,
          size: 2048,
          scope_kind: 'forward',
          download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/10536/forwarded.xlsx?x-oss-signature=ok',
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    const { media } = createMediaHarness(fetchImpl, 20002)
    try {
      const preview = projectForwardRecordsPreview(
        {
          render_kind: 'forward_records',
          forward_id: 'fwd-77',
          title: '聊天记录',
          items: [
            {
              owner_id: 10536,
              owner_name: 'Alice',
              source_type: 'agent',
              render_format: 'markdown',
              text: '[📄 报表.xlsx](https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_fwd_legacy)',
            },
          ],
        },
        20002,
        Date.now(),
        media,
        undefined,
        {
          accessRef: 'acc-1',
          chatSessionUid: 'chat-1',
          relationUid: 'rel-9',
          recordOwnerUserId: 10536,
          recordUid: 'rec-1',
          version: 1,
          audienceKey: 'aud',
        },
      )
      const fwdRef = preview?.items[0]?.assetForwardContextRef
      expect(fwdRef).toMatch(/^arkme-fwdctx-v1\./)
      expect(fwdRef).not.toContain('10536')
      expect(fwdRef).not.toContain('fwd-77')

      // 1) Legacy link without grant_token resolves via forward_context.
      const resolvedNoToken = await media.resolveAssetLink({
        url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_fwd_legacy',
        forwardContextRef: fwdRef,
      })
      expect(resolvedNoToken.scopeKind).toBe('forward')
      expect(seenBodies[0]?.forward_context).toEqual({
        chat_session_uid: 'chat-1',
        relation_uid: 'rel-9',
        forward_id: 'fwd-77',
        owner_user_id: 10536,
      })

      // 2) Expired grant_token automatically retries with forward_context when card is still valid.
      const resolvedExpiredToken = await media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.expiredFwd.sig#arkme_asset=fa_fwd_legacy',
        forwardContextRef: fwdRef,
      })
      expect(resolvedExpiredToken.scopeKind).toBe('forward')

      // 3) Revoked / unauthorized forward card is rejected with 403.
      forwardAuthorized = false
      await expect(media.resolveAssetLink({
        url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_fwd_legacy',
        forwardContextRef: fwdRef,
      })).rejects.toMatchObject({ code: 'asset-link-unauthorized', retryable: false, httpStatus: 403 })

      // 4) Ordinary private chat timeline projection (without groupDelegation mediaSource) also emits assetForwardContextRef.
      forwardAuthorized = true
      const privateChatTimeline = await chatTimelineItems(
        {
          runtime: {
            config: { environment: 'prod' },
            stateStore: { uniqueCode: async () => 'test-signing-key' },
          },
          source: {
            chatTimelineItemKey: async () => 'item-key-1',
          },
          senderProfiles: {
            read: async () => new Map(),
          },
          media,
          profile: {
            sealProfileImageRef: async () => undefined,
            cachedMemberProfile: () => undefined,
            ensureMemberProfiles: async () => new Map(),
            cachedPublicProfile: () => undefined,
          },
          callHistory: {
            timelineCallRecord: async () => undefined,
          },
          arko: { currentUserAgentSourceFallback: (_uid: number, src: unknown) => src },
          aiPolish: { timelineAiPolish: () => undefined },
          timelineExtensionProjection: () => ({}),
          timelineMentionTargets: async () => undefined,
          hydrateTimelineExtensionParents: () => {},
          sealMessageActionRef: () => 'action-ref-1',
          messageActionRefPayload: (p: unknown) => p,
          sealChatMemberRef: async () => 'member-ref-1',
        } as never,
        {
          items: [
            {
              relation: {
                record_uid: 'rec-priv-1',
                rel_uid: 'rel-9',
                sender_user_id: 10536,
                attach_at: Date.now(),
              },
              record: {
                status: 1,
                payload: {
                  record_uid: 'rec-priv-1',
                  send_at: Date.now(),
                  content_payload: {
                    render_kind: 'forward_records',
                    forward_id: 'fwd-77',
                    title: '私聊转发记录',
                    items: [
                      {
                        owner_id: 10536,
                        owner_name: 'Alice',
                        source_type: 'agent',
                        render_format: 'markdown',
                        text: '[📄 报表.xlsx](https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_fwd_legacy)',
                      },
                      {
                        owner_id: 0,
                        source_sender_user_id: 10536,
                        owner_name: 'Alice',
                        source_type: 'agent',
                        render_format: 'markdown',
                        text: '[📄 零归属回退发送者.xlsx](https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old2.xlsx#arkme_asset=fa_fwd_legacy)',
                      },
                      {
                        owner_id: 0,
                        owner_name: 'Alice',
                        source_type: 'agent',
                        render_format: 'markdown',
                        text: '[📄 零归属回退外层关系.xlsx](https://record.example.com/asset/v1.bareExpired.sig)',
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
        { userId: 20002, accessToken: 'tok', refreshToken: 'ref' },
        'chat-1',
        'private_chat',
      )
      const privFwdRef = privateChatTimeline[0]?.forwardRecords?.items[0]?.assetForwardContextRef
      const zeroOwnerFallbackSenderRef = privateChatTimeline[0]?.forwardRecords?.items[1]?.assetForwardContextRef
      const zeroOwnerFallbackRelationRef = privateChatTimeline[0]?.forwardRecords?.items[2]?.assetForwardContextRef
      expect(privFwdRef).toMatch(/^arkme-fwdctx-v1\./)
      expect(zeroOwnerFallbackSenderRef).toMatch(/^arkme-fwdctx-v1\./)
      expect(zeroOwnerFallbackRelationRef).toMatch(/^arkme-fwdctx-v1\./)

      const resolvedPriv = await media.resolveAssetLink({
        url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old.xlsx#arkme_asset=fa_fwd_legacy',
        forwardContextRef: privFwdRef,
      })
      expect(resolvedPriv.scopeKind).toBe('forward')

      const resolvedZeroSender = await media.resolveAssetLink({
        url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/old2.xlsx#arkme_asset=fa_fwd_legacy',
        forwardContextRef: zeroOwnerFallbackSenderRef,
      })
      expect(resolvedZeroSender.scopeKind).toBe('forward')

      // Bare fragment-stripped `/asset/v1.<token>` sends forward_context alongside grant_token in primary request
      // so jotmo-record can recover the HMAC-verified FileAssetUID and re-authorize via Path 3 in one round-trip.
      const resolvedBareToken = await media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.bareExpired.sig',
        forwardContextRef: zeroOwnerFallbackRelationRef,
      })
      expect(resolvedBareToken.scopeKind).toBe('forward')
      expect(seenBodies.at(-1)).toMatchObject({
        grant_token: 'v1.bareExpired.sig',
        forward_context: {
          chat_session_uid: 'chat-1',
          relation_uid: 'rel-9',
          forward_id: 'fwd-77',
          owner_user_id: 10536,
        },
      })
    } finally {
      media.dispose()
    }
  })

  it('maps Record HTTP 200 business code 40001 to non-retryable asset-link-invalid and 50001 to retryable 502', async () => {
    let businessCode = 40001
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      code: businessCode,
      message: businessCode === 40001 ? '访问链接无效' : 'server busy',
      data: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch

    const { media } = createMediaHarness(fetchImpl, 10536)
    try {
      await expect(media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.corrupted.sig',
      })).rejects.toMatchObject({
        code: 'asset-link-invalid',
        retryable: false,
        httpStatus: 400,
      })

      businessCode = 50001
      await expect(media.resolveAssetLink({
        url: 'https://record.example.com/asset/v1.corrupted.sig',
      })).rejects.toMatchObject({
        code: 'asset-link-resolve-failed',
        retryable: true,
        httpStatus: 502,
      })
    } finally {
      media.dispose()
    }
  })
})
