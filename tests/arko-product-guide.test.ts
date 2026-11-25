import { describe, expect, it, vi } from 'vitest'
import {
  buildDesktopClientContext,
  normalizeProductGuideQueryPayload,
} from '../src/arko-product-guide-contract.js'
import { ArkoService } from '../src/services/arko-service.js'
import { ServiceRuntime } from '../src/services/service.js'
import { arkoProductGuideToolModule } from '../src/tools/business/arko/index.js'
import { arkmeToolCatalog } from '../src/tools/registry/catalog.js'
import { businessToolPrompt } from '../src/tools/prompts/business.js'

async function withMockPlatform<T>(platform: NodeJS.Platform, fn: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return await fn()
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  }
}

describe('arko product guide contract and desktop client_context', () => {
  it('builds desktop client_context for macOS and Windows and omits unsupported platforms', () => {
    expect(buildDesktopClientContext({
      platform: 'darwin',
      pluginVersion: '3.0.78',
      hostVersion: '3.0.36',
      buildNumber: '314',
      environment: 'prod',
    })).toEqual({
      platform: 'macos',
      form_factor: 'desktop',
      runtime_flavor: 'desktop_dsh',
      app_version: '3.0.78',
      host_version: '3.0.36',
      build_number: 314,
      channel: 'prod',
    })

    expect(buildDesktopClientContext({
      platform: 'win32',
      pluginVersion: ' 3.0.78 ',
      hostVersion: '3.0.36',
      buildNumber: 0,
      environment: 'test',
    })).toEqual({
      platform: 'windows',
      form_factor: 'desktop',
      runtime_flavor: 'desktop_dsh',
      app_version: '3.0.78',
      host_version: '3.0.36',
      channel: 'internal',
    })

    expect(buildDesktopClientContext({
      platform: 'linux',
      pluginVersion: '3.0.78',
      environment: 'prod',
    })).toBeUndefined()
  })

  it('normalizes and validates product guide query payloads strictly', () => {
    const ctx = buildDesktopClientContext({
      platform: 'darwin',
      pluginVersion: '3.0.78',
      hostVersion: '3.0.36',
      buildNumber: 314,
      environment: 'prod',
    })

    expect(normalizeProductGuideQueryPayload({
      mode: 'lookup',
      keyword: ' 本地缓存清理 ',
      targetFlavor: 'Native_IOS',
    }, ctx)).toEqual({
      mode: 'lookup',
      keyword: '本地缓存清理',
      target_flavor: 'native_ios',
      client_context: ctx,
    })

    expect(normalizeProductGuideQueryPayload({ mode: 'toc' }, ctx)).toEqual({
      mode: 'toc',
      client_context: ctx,
    })

    expect(normalizeProductGuideQueryPayload({ mode: 'whats_new', limit: 3 }, ctx)).toEqual({
      mode: 'whats_new',
      limit: 3,
      client_context: ctx,
    })

    expect(() => normalizeProductGuideQueryPayload({ mode: 'lookup' }, ctx)).toThrow(/lookup/)
    expect(() => normalizeProductGuideQueryPayload({
      mode: 'lookup',
      featureIds: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'],
    }, ctx)).toThrow(/最多支持 5 项/)
    expect(() => normalizeProductGuideQueryPayload({
      mode: 'lookup',
      featureIds: ['a'.repeat(129)],
    }, ctx)).toThrow(/长度不能超过 128 字节/)
    expect(() => normalizeProductGuideQueryPayload({
      mode: 'lookup',
      featureIds: ['缓'.repeat(43)],
    }, ctx)).toThrow(/长度不能超过 128 字节/)
    expect(normalizeProductGuideQueryPayload({
      mode: 'lookup',
      keyword: '缓'.repeat(85),
    }, ctx)).toMatchObject({ mode: 'lookup', keyword: '缓'.repeat(85) })
    expect(() => normalizeProductGuideQueryPayload({
      mode: 'lookup',
      keyword: '缓'.repeat(86),
    }, ctx)).toThrow(/长度不能超过 256 字节/)
    expect(() => normalizeProductGuideQueryPayload({
      mode: 'lookup',
      keyword: '😀'.repeat(65),
    }, ctx)).toThrow(/长度不能超过 256 字节/)
    expect(() => normalizeProductGuideQueryPayload({ mode: 'lookup', keyword: 'cache', targetFlavor: 'bogus' }, ctx)).toThrow(/目标端/)
    expect(() => normalizeProductGuideQueryPayload({ mode: 'whats_new', limit: 9 }, ctx)).toThrow(/limit/)
  })

  it('attaches desktop client_context on darwin, omits it on linux, and passes interactive-read options', async () => {
    const createService = () => {
      const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/qa/new-msg-v2') {
          return { session_id: 88, user_msg_id: 101, assistant_msg_id: 102, run_uid: 'run-pg-1' }
        }
        if (path === '/api/v1/agent/product-guide/query') {
          return {
            ok: true,
            mode: body.mode,
            catalog_version: 'test-hash',
            client_detected: body.client_context !== undefined,
            features: [{ id: 'local_cache_management' }],
          }
        }
        throw new Error(`unexpected path: ${path}`)
      })
      const runtime = {
        config: {
          environment: 'prod',
          appVersion: '3.0.36',
          intelligentBaseUrl: 'https://intelligent.test',
        },
        requireSession: vi.fn(async () => ({ userId: 10001, accessToken: 'tok', refreshToken: 'ref' })),
        authenticatedIntelligentPost: post,
        stateStore: {
          arkoTurn: vi.fn(async () => undefined),
          arkoPendingTurns: vi.fn(async () => []),
          prepareArkoTurn: vi.fn(async () => undefined),
          acknowledgeArkoTurn: vi.fn(async () => undefined),
        },
      }
      const arko = new ArkoService(runtime as never, {} as never, {} as never)
      vi.spyOn(arko as unknown as { authenticatedIntelligentSseEvents: (...args: unknown[]) => Promise<{ events: string[]; timedOut: boolean }> }, 'authenticatedIntelligentSseEvents')
        .mockResolvedValue({ events: [], timedOut: true })
      return { arko, post }
    }

    await withMockPlatform('darwin', async () => {
      const { arko, post } = createService()
      await arko.arkoAsk('本地缓存怎么清理？', {
        sessionId: 88,
        clientTurnUid: '11111111-1111-4111-8111-111111111111',
        waitMillis: 1000,
      })

      const askCall = post.mock.calls.find(([path]) => path === '/api/v1/qa/new-msg-v2')
      expect(askCall).toBeDefined()
      expect(askCall?.[1]).toMatchObject({
        client_context: {
          platform: 'macos',
          form_factor: 'desktop',
          runtime_flavor: 'desktop_dsh',
          host_version: '3.0.36',
          channel: 'prod',
        },
      })

      const guide = await arko.arkoProductGuide({ mode: 'lookup', keyword: '本地缓存清理' })
      expect(guide).toMatchObject({ ok: true, mode: 'lookup', client_detected: true })
      const guideCall = post.mock.calls.find(([path]) => path === '/api/v1/agent/product-guide/query')
      expect(guideCall?.[1]).toMatchObject({
        mode: 'lookup',
        keyword: '本地缓存清理',
        client_context: {
          platform: 'macos',
          form_factor: 'desktop',
          runtime_flavor: 'desktop_dsh',
          host_version: '3.0.36',
          channel: 'prod',
        },
      })
      expect(guideCall?.[4]).toEqual({ lane: 'interactive-read', bypassCache: true, cacheMs: 0 })
    })

    await withMockPlatform('linux', async () => {
      const { arko, post } = createService()
      await arko.arkoAsk('本地缓存怎么清理？', {
        sessionId: 88,
        clientTurnUid: '22222222-2222-4222-8222-222222222222',
        waitMillis: 1000,
      })
      const askCall = post.mock.calls.find(([path]) => path === '/api/v1/qa/new-msg-v2')
      expect(askCall?.[1]).not.toHaveProperty('client_context')

      await arko.arkoProductGuide({ mode: 'toc' })
      const guideCall = post.mock.calls.find(([path]) => path === '/api/v1/agent/product-guide/query')
      expect(guideCall?.[1]).toEqual({ mode: 'toc' })
    })
  })

  it('routes /api/v1/agent/product-guide/query on ServiceRuntime read lane with single-flight and no write cooldown', async () => {
    await withMockPlatform('darwin', async () => {
      let releaseFirst!: () => void
      const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
      let guideCalls = 0
      let writeCalls = 0
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/api/v1/agent/product-guide/query')) {
          guideCalls += 1
          if (guideCalls === 1) {
            await firstGate
            return new Response(JSON.stringify({
              code: 200,
              data: { ok: true, mode: 'toc', toc: [{ id: 'local_cache_management' }] },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          }
          return new Response(JSON.stringify({ code: 503, msg: 'busy' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
          })
        }
        if (url.endsWith('/api/v1/qa/new-msg-v2')) {
          writeCalls += 1
          return new Response(JSON.stringify({
            code: 200,
            data: { session_id: 88, user_msg_id: 101, assistant_msg_id: 102, run_uid: 'run-after-503' },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        throw new Error(`unexpected fetch url: ${url}`)
      })

      const runtime = new ServiceRuntime(
        {
          environment: 'prod',
          appVersion: '3.0.36',
          intelligentBaseUrl: 'https://intelligent.test',
          requestTimeoutMs: 500,
        } as never,
        {
          async read() { return { userId: 10001, accessToken: 'tok', refreshToken: 'ref' } },
          async write() {},
          async clear() {},
        } as never,
        {} as never,
        fetchImpl as unknown as typeof fetch,
      )
      const arko = new ArkoService(runtime, {} as never, {} as never)

      // 1) Concurrent identical product-guide queries coalesce into 1 HTTP request (single-flight).
      const p1 = arko.arkoProductGuide({ mode: 'toc' })
      const p2 = arko.arkoProductGuide({ mode: 'toc' })
      releaseFirst()
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1).toMatchObject({ ok: true, mode: 'toc' })
      expect(r2).toMatchObject({ ok: true, mode: 'toc' })
      expect(guideCalls).toBe(1)

      // 2) A 503 with Retry-After: 30 on product-guide read must NOT publish a service-wide cooldown blocking writes.
      await expect(arko.arkoProductGuide({ mode: 'whats_new' })).rejects.toThrow()
      const startedAt = Date.now()
      const writeRes = await runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/qa/new-msg-v2',
        { session_id: 88, text: 'hello' },
      )
      expect(writeRes).toMatchObject({ run_uid: 'run-after-503' })
      expect(writeCalls).toBe(1)
      expect(Date.now() - startedAt).toBeLessThan(1_000)
    })
  })

  it('registers arkme_product_guide as a pure read-only concurrent tool and mentions it in business prompt', async () => {
    expect(arkoProductGuideToolModule.meta).toEqual({
      id: 'business.arko.product-guide.v1',
      toolName: 'arkme_product_guide',
      kind: 'business',
      phase: 'core',
      effect: 'read',
      profiles: ['business', 'hybrid'],
    })
    expect(arkmeToolCatalog.toolNamesFor('business')).toContain('arkme_product_guide')
    expect(arkmeToolCatalog.toolNamesFor('hybrid')).toContain('arkme_product_guide')
    expect(businessToolPrompt(true)).toContain('arkme_product_guide')

    const arkoProductGuide = vi.fn(async () => ({ ok: true, mode: 'toc', toc: [{ id: 'local_cache_management' }] }))
    const def = arkoProductGuideToolModule.create({ arkoProductGuide } as never)
    expect(def.isConcurrencySafe?.({} as never)).toBe(true)
    const raw = await def.execute({ mode: 'toc' }, { callId: 'call-1', signal: new AbortController().signal } as never)
    expect(arkoProductGuide).toHaveBeenCalledWith({ mode: 'toc' }, expect.any(AbortSignal))
    expect(JSON.parse(String(raw))).toMatchObject({ ok: true, mode: 'toc' })
  })
})
