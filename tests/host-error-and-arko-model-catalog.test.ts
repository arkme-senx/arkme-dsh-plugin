import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi } from '../src/host-api.js'
import { ArkmeRequestQueueOverflowError, ArkmeStaleRequestError } from '../src/request-coordinator.js'
import { arkoEnsureSession, arkoModelCatalog, arkoPersona, arkoProfile, arkoActivateModel } from '../src/services/arko-service/conversations-and-history.js'
import { ARKO_MODEL_CATALOG_MAX_OPTIONS, arkoModelCatalogFromData, type ArkoServiceHost } from '../src/services/arko-service/shared.js'
import { arkoAsk, arkoPendingTurns, arkoPrepareTurn } from '../src/services/arko-service/turn-execution.js'
import { extractSafeErrorDiagnostic } from '../src/services/service-error.js'
import { ArkmeStateStore } from '../src/state-store.js'

async function postHostApi(
  service: unknown,
  operation: string,
  params: Record<string, unknown> = {},
  extraOptions: Record<string, unknown> = {},
) {
  const server = createServer(createArkmeHostApi(service as never, { expectedPort: 0, allowNonLoopback: false, ...extraOptions }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('test server address missing')
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, params }),
    })
    return { status: response.status, body: await response.json() }
  } finally {
    server.close()
    await once(server, 'close')
  }
}

function makeModelCatalogPayload(count: number): Record<string, unknown> {
  const items = Array.from({ length: count }, (_, index) => ({
    route_key: index === 0 ? 'managed-ai/deepseek-v4-flash' : `platform-key/bailian/model-${index}`,
    display_name: `Model ${index}`,
    provider: index === 0 ? 'managed-ai' : 'platform-key',
    description: 'desc',
    cost_description: 'cost',
    recommended: index === 0,
    selected: index === 0,
  }))
  return {
    default_route_key: 'managed-ai/deepseek-v4-flash',
    effective_route_key: 'managed-ai/deepseek-v4-flash',
    selection_source: 'default',
    cloud_workspace_supported: true,
    execution_modes_supported: true,
    items,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('host-api boundary error normalization and safe 500 diagnostics', () => {
  it('maps ArkmeRequestQueueOverflowError to 503 arkme-request-queue-full without internal-error noise', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await postHostApi({
      arkoEnsureSession: async () => { throw new ArkmeRequestQueueOverflowError('write', 'intelligent') },
    }, 'arko.session')
    expect(result.status).toBe(503)
    expect(result.body).toEqual({
      ok: false,
      error: {
        code: 'arkme-request-queue-full',
        message: '当前请求较多，请稍后重试',
        retryable: true,
      },
    })
    expect(errSpy).not.toHaveBeenCalled()
  })

  it('maps ArkmeStaleRequestError to 409 arkme-stale-request and AbortError to 409 arkme-request-aborted', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stale = await postHostApi({
      arkoEnsureSession: async () => { throw new ArkmeStaleRequestError() },
    }, 'arko.session')
    expect(stale.status).toBe(409)
    expect(stale.body).toEqual({
      ok: false,
      error: {
        code: 'arkme-stale-request',
        message: '登录账号已变化，请重新操作',
        retryable: false,
      },
    })

    const aborted = await postHostApi({
      arkoEnsureSession: async () => {
        const err = new Error('aborted upstream')
        err.name = 'AbortError'
        throw err
      },
    }, 'arko.session')
    expect(aborted.status).toBe(409)
    expect(aborted.body).toEqual({
      ok: false,
      error: {
        code: 'arkme-request-aborted',
        message: '请求已取消，请重试',
        retryable: true,
      },
    })
    const domAborted = await postHostApi({
      arkoEnsureSession: async () => {
        throw new DOMException('The operation was aborted', 'AbortError')
      },
    }, 'arko.session')
    expect(domAborted.status).toBe(409)
    expect(domAborted.body).toEqual({
      ok: false,
      error: {
        code: 'arkme-request-aborted',
        message: '请求已取消，请重试',
        retryable: true,
      },
    })
    expect(errSpy).not.toHaveBeenCalled()
  })

  it('logs sanitized metadata on unknown 500 internal-error without leaking secrets, message, or full host paths', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const secretError = Object.assign(
      new TypeError('Bearer sk-secret-token-999 failed at /Users/private-user/secret/state.json'),
      { code: 'ERR_SQLITE_BUSY' },
    )
    const result = await postHostApi({
      arkoEnsureSession: async () => { throw secretError },
    }, 'arko.session')
    expect(result.status).toBe(500)
    expect(result.body).toEqual({
      ok: false,
      error: {
        code: 'internal-error',
        message: 'Arkme 插件处理失败',
        retryable: true,
      },
    })
    expect(errSpy).toHaveBeenCalledTimes(1)
    const [label, payload] = errSpy.mock.calls[0]!
    expect(label).toBe('dsh-arkme: host_api_internal_error')
    expect(payload).toMatchObject({
      operation: 'arko.session',
      httpStatus: 500,
      errorName: 'TypeError',
      errorCode: 'ERR_SQLITE_BUSY',
    })
    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('sk-secret-token-999')
    expect(serialized).not.toContain('/Users/private-user')
    expect(serialized).not.toContain('Bearer')
  })

  it('strips multi-line error messages, forged frames, non-whitelisted codes, and host paths in extractSafeErrorDiagnostic', () => {
    const injected = Object.assign(
      new Error('failed\nBearer sk-secret-token.js:123\n    at fake (/tmp/src/sk-leaked.js:9:1)'),
      { code: 'token=abc123 invalid space' },
    )
    injected.stack = [
      'Error: failed',
      'Bearer sk-secret-token.js:123',
      '    at fake (/tmp/src/sk-leaked.js:9:1)',
      '    at realHandler (/Users/someone/secret/src/host-api.ts:123:4)',
    ].join('\n')
    const diag = extractSafeErrorDiagnostic(injected)
    expect(diag).toEqual({
      errorName: 'Error',
      stackFrame: 'host-api.ts:123',
    })
    expect(JSON.stringify(diag)).not.toContain('sk-secret-token')
    expect(JSON.stringify(diag)).not.toContain('sk-leaked')
    expect(JSON.stringify(diag)).not.toContain('/Users/someone')

    const nonSrcOnly = new Error('boom\n    at secret.js:99:1')
    nonSrcOnly.stack = 'Error: boom\n    at secret.js:99:1\n    at internal (node:internal/process:10:2)'
    expect(extractSafeErrorDiagnostic(nonSrcOnly)).toEqual({ errorName: 'Error' })
  })

  it('redacts unregistered caller-supplied operation names to unknown on pre-route 500 errors (R2-F4)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res1 = await postHostApi(
      {},
      'miniapps.desktop.Bearer-sk-secret-999',
      {},
      { miniAppDesktopRuntime: () => { throw new Error('runtime factory failed') } },
    )
    expect(res1.status).toBe(500)
    expect(errSpy).toHaveBeenCalledTimes(1)
    const [, payload1] = errSpy.mock.calls[0]!
    expect(payload1).toMatchObject({ operation: 'unknown', httpStatus: 500, errorName: 'Error' })
    expect(JSON.stringify(payload1)).not.toContain('sk-secret-999')

    const res2 = await postHostApi(
      {},
      'custom.unregistered.secret-op',
      {},
      { accountSessions: () => { throw new Error('sessions factory failed') } },
    )
    expect(res2.status).toBe(500)
    expect(errSpy).toHaveBeenCalledTimes(2)
    const [, payload2] = errSpy.mock.calls[1]!
    expect(payload2).toMatchObject({ operation: 'unknown', httpStatus: 500, errorName: 'Error' })
    expect(JSON.stringify(payload2)).not.toContain('secret-op')
  })

  it('does not write a response or log a 500 internal error when the client disconnects before handler rejects', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let rejectHandler!: (error: unknown) => void
    let handlerStarted!: () => void
    const started = new Promise<void>(resolve => { handlerStarted = resolve })
    const server = createServer(createArkmeHostApi({
      arkoEnsureSession: async () => {
        handlerStarted()
        return await new Promise((_, reject) => { rejectHandler = reject })
      },
    } as never, { expectedPort: 0, allowNonLoopback: false }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    try {
      const abortController = new AbortController()
      const fetchPromise = fetch(`http://127.0.0.1:${address.port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'arko.session', params: {} }),
        signal: abortController.signal,
      }).catch(() => undefined)
      await started
      abortController.abort()
      await fetchPromise
      await new Promise(resolve => setTimeout(resolve, 40))
      rejectHandler(new Error('unexpected failure after disconnect'))
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(errSpy).not.toHaveBeenCalled()
    } finally {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    }
  })
})

describe('Arko read-lane opt-in and model catalog 1024 guard', () => {
  it('routes pure read Arko POST endpoints onto interactive-read while leaving mutations on default write lane', async () => {
    const post = vi.fn(async (path: string) => {
      if (path === '/api/v1/agent/model/list' || path === '/api/v1/agent/model/activate') {
        return makeModelCatalogPayload(2)
      }
      if (path === '/api/v1/qa/latest-session') return { id: 88, name: 'Arko' }
      if (path === '/api/v1/agent/profile/query') {
        return { version: 1, display_name: 'Arko', thinking_mode: 'auto', persona_prompt: 'p', persona_version: 'v1' }
      }
      return {}
    })
    const host = {
      runtime: {
        requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
        authenticatedIntelligentPost: post,
      },
      cacheArkoProfileDisplayName: vi.fn(() => 'Arko'),
      arkoCreateSession: vi.fn(),
    } as unknown as ArkoServiceHost

    const signal = new AbortController().signal
    await arkoModelCatalog(host, signal)
    await arkoEnsureSession(host, signal)
    await arkoProfile(host, signal)
    await arkoPersona(host, signal)
    await arkoActivateModel(host, 'managed-ai/deepseek-v4-flash', signal)

    expect(post).toHaveBeenNthCalledWith(1, '/api/v1/agent/model/list', {}, expect.anything(), signal, { lane: 'interactive-read', bypassCache: true })
    expect(post).toHaveBeenNthCalledWith(2, '/api/v1/qa/latest-session', { type: 2 }, expect.anything(), signal, { lane: 'interactive-read', bypassCache: true })
    expect(post).toHaveBeenNthCalledWith(3, '/api/v1/agent/profile/query', {}, expect.anything(), signal, { lane: 'interactive-read', bypassCache: true })
    expect(post).toHaveBeenNthCalledWith(4, '/api/v1/agent/profile/query', { prompt: 'desktop' }, expect.anything(), signal, { lane: 'interactive-read', bypassCache: true })
    expect(post).toHaveBeenNthCalledWith(5, '/api/v1/agent/model/activate', { route_key: 'managed-ai/deepseek-v4-flash' }, expect.anything(), signal)
  })

  it('accepts 257..1024 models and rejects >1024 with a safe warning log instead of silent truncation', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const catalog257 = arkoModelCatalogFromData(makeModelCatalogPayload(257))
    expect(catalog257.options).toHaveLength(257)
    const catalogMax = arkoModelCatalogFromData(makeModelCatalogPayload(ARKO_MODEL_CATALOG_MAX_OPTIONS))
    expect(catalogMax.options).toHaveLength(1024)
    expect(warnSpy).not.toHaveBeenCalled()

    const oversizedWithMalformed = {
      default_route_key: 'managed-ai/deepseek-v4-flash',
      effective_route_key: 'managed-ai/deepseek-v4-flash',
      selection_source: 'default',
      items: Array.from({ length: ARKO_MODEL_CATALOG_MAX_OPTIONS + 1 }, () => ({ route_key: 'INVALID ROUTE WITH SPACE' })),
    }
    expect(() => arkoModelCatalogFromData(oversizedWithMalformed))
      .toThrowError(/Arko 模型目录响应无效/)
    expect(warnSpy).toHaveBeenCalledWith('dsh-arkme: arko_model_catalog_limit_exceeded', {
      count: 1025,
      limit: 1024,
    })
  })
})

describe('Arko recovery stateStore error typing without silent wipe', () => {
  it('preserves corrupted state.json on disk across restarts when mapping to 409 arko-recovery-corrupted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-recovery-corrupt-'))
    try {
      const statePath = join(dir, 'state.json')
      const corruptedContent = JSON.stringify({
        arkoTurnsByUser: {
          '11': {
            'bad-uid': { turn: { userId: 11, sessionId: -1, text: '' } },
          },
        },
      })
      writeFileSync(statePath, corruptedContent, 'utf8')
      const store = new ArkmeStateStore(dir)
      const host = {
        runtime: {
          requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
          stateStore: store,
        },
      } as unknown as ArkoServiceHost

      await expect(arkoPendingTurns(host, 11)).rejects.toMatchObject({
        code: 'arko-recovery-corrupted',
        httpStatus: 409,
        retryable: false,
      })
      expect(readFileSync(statePath, 'utf8')).toBe(corruptedContent)

      const reopened = new ArkmeStateStore(dir)
      await expect(arkoPendingTurns({
        runtime: {
          requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
          stateStore: reopened,
        },
      } as unknown as ArkoServiceHost, 11)).rejects.toMatchObject({
        code: 'arko-recovery-corrupted',
        httpStatus: 409,
        retryable: false,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('maps corrupted recovery state errors to typed 409 ArkmePluginError and preserves stored records', async () => {
    const acknowledgeArkoTurn = vi.fn()
    const host = {
      runtime: {
        requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
        stateStore: {
          arkoPendingTurns: vi.fn(async () => { throw new Error('Arko 发送恢复数据损坏') }),
          arkoTurn: vi.fn(async () => { throw new Error('Arko 发送恢复数据损坏') }),
          prepareArkoTurn: vi.fn(async () => { throw new Error('Arko 待确认消息过多，请先处理原消息') }),
          acknowledgeArkoTurn,
        },
      },
    } as unknown as ArkoServiceHost

    await expect(arkoPendingTurns(host, 11)).rejects.toMatchObject({
      code: 'arko-recovery-corrupted',
      httpStatus: 409,
      retryable: false,
    })
    await expect(arkoAsk(host, 'hello')).rejects.toMatchObject({
      code: 'arko-recovery-corrupted',
      httpStatus: 409,
      retryable: false,
    })
    await expect(arkoPrepareTurn(host, {
      userId: 11,
      sessionId: 88,
      clientTurnUid: '11111111-1111-4111-8111-111111111111',
      text: 'hi',
      createdAtMillis: Date.now(),
      localUserMessageId: 'u1',
      localAssistantMessageId: 'a1',
    })).rejects.toMatchObject({
      code: 'arko-pending-limit',
      httpStatus: 409,
      retryable: false,
    })
    expect(acknowledgeArkoTurn).not.toHaveBeenCalled()
  })

  it('maps pending-turn limit errors on direct image and file arkoAsk pre-persistence to 409 arko-pending-limit (R4-F3)', async () => {
    const fileRef = 'arkme-file-v1.11111111-1111-4111-8111-111111111111'
    const baseHost = {
      runtime: {
        requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
        stateStore: {
          arkoTurn: vi.fn(async () => undefined),
          prepareArkoTurn: vi.fn(async () => { throw new Error('Arko 待确认消息过多，请先处理原消息') }),
        },
      },
      arkoEnsureSession: vi.fn(async () => ({ sessionId: 88, name: 'Arko', created: false })),
      arkoModelCatalog: vi.fn(async () => ({
        defaultRouteKey: 'managed-ai/deepseek-v4-flash',
        effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
        selectionSource: 'default',
        options: [{
          routeKey: 'managed-ai/deepseek-v4-flash',
          displayName: 'DeepSeek',
          provider: 'managed-ai',
          description: '',
          recommended: true,
          selected: true,
          imageInput: { protocolVersion: 1, maxImages: 9, maxImageBytes: 20_000_000, maxTotalBytes: 180_000_000, mimeTypes: ['image/png'] },
        }],
      })),
      images: {
        read: vi.fn(async (ref: string) => ({
          file: ref === fileRef
            ? { fileRef: ref, fileName: 'doc.pdf', mimeType: 'application/pdf', size: 128 }
            : { fileRef: ref, fileName: 'pic.png', mimeType: 'image/png', size: 128 },
        })),
        withReferences: vi.fn(async (_refs: readonly string[], _userId: number, persist: () => Promise<unknown>) => await persist()),
        upload: vi.fn(async () => []),
      },
    } as unknown as ArkoServiceHost

    await expect(arkoAsk(baseHost, '看图', {
      sessionId: 88,
      imageFileRefs: ['arkme-file-v1.22222222-2222-4222-8222-222222222222'],
    })).rejects.toMatchObject({
      code: 'arko-pending-limit',
      httpStatus: 409,
      retryable: false,
    })

    await expect(arkoAsk(baseHost, '看文件', {
      sessionId: 88,
      inputFileRef: fileRef,
    })).rejects.toMatchObject({
      code: 'arko-pending-limit',
      httpStatus: 409,
      retryable: false,
    })
  })
})
