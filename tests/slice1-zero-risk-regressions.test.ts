import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeWindowsCredentialStore, ArkmeWindowsSecureValueStore } from '../src/keychain-store.js'
import { registerManagedTurnFunding } from '../src/managed-ai/operation.js'
import { readBoundedResponse } from '../src/openapi-mcp/bounded-response.js'
import { HttpManagedOpenApiControlPlane } from '../src/openapi-mcp/control-plane.js'
import { HttpOpenApiMcpManifestSource } from '../src/openapi-mcp/manifest-source.js'
import { readCloudImage } from '../src/dsh-remote/cloud-images.js'
import { SecretValue } from '../src/secret-value.js'
import { ArkoService } from '../src/services/arko-service.js'
import { LoginDevicesService } from '../src/services/login-devices-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'

const baseConfig: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  audioBaseUrl: 'https://audio.test',
  routePath: '/arkme-self/api',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test',
  interwovenMomentsEnabled: true,
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Slice 1 B4-win: Windows credential UTF-8 capacity calculation', () => {
  it('enforces the 2560-byte limit using UTF-8 instead of UTF-16LE', async () => {
    const writes: string[] = []
    const backend = {
      read: vi.fn(async () => undefined),
      write: vi.fn(async (_service: string, _account: string, payload: string) => {
        writes.push(payload)
      }),
      delete: vi.fn(async () => undefined),
    }
    const secureStore = new ArkmeWindowsSecureValueStore('svc', backend as never)
    // 2000 ASCII chars: 2000 UTF-8 bytes (<= 2560) vs 4000 UTF-16LE bytes (> 2560)
    const ascii2000 = 'a'.repeat(2_000)
    await expect(secureStore.write('k1', ascii2000)).resolves.toBeUndefined()
    expect(writes).toEqual([ascii2000])

    // 900 CJK chars: 2700 UTF-8 bytes (> 2560) vs 1800 UTF-16LE bytes (<= 2560)
    const cjk900 = '中'.repeat(900)
    await expect(secureStore.write('k2', cjk900)).rejects.toThrow('容量限制')

    const credStore = new ArkmeWindowsCredentialStore('svc', backend as never)
    await expect(credStore.write({
      userId: 1,
      accessToken: 'a'.repeat(1_000),
      refreshToken: 'b'.repeat(1_000),
    })).resolves.toBeUndefined()

    await expect(credStore.write({
      userId: 1,
      accessToken: '中'.repeat(900),
      refreshToken: 'b',
    })).rejects.toThrow('容量限制')
  })
})

describe('Slice 1 B10: response body cancellation & resource disposal', () => {
  it('extensionRuntimeInvoke cancels 401 response body before retry and passes timeout signal', async () => {
    const cancel401 = vi.fn(async () => undefined)
    const signals: AbortSignal[] = []
    let call = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      call += 1
      if (call === 1) {
        return {
          status: 401,
          ok: false,
          body: { cancel: cancel401 },
          text: async () => '',
        } as unknown as Response
      }
      return new Response(JSON.stringify({ ok: true, result: { done: true } }), { status: 200 })
    }))

    let token = 'tok-1'
    const sessions = {
      read: async () => ({ userId: 42, accessToken: token, refreshToken: 'ref-1' }),
      write: vi.fn(async next => { token = next.accessToken }),
      delete: vi.fn(),
    }
    const runtime = new ServiceRuntime(baseConfig, sessions, { uniqueCode: async () => 'secret' } as StateStore)
    vi.spyOn(runtime, 'refreshAccessToken').mockResolvedValue({ userId: 42, accessToken: 'tok-2', refreshToken: 'ref-1' })

    try {
      const res = await runtime.extensionRuntimeInvoke({ action: 'ping' })
      expect(res).toEqual({ ok: true, result: { done: true } })
      expect(cancel401).toHaveBeenCalledOnce()
      expect(signals).toHaveLength(2)
      expect(signals[0]?.aborted).toBe(false)
    } finally {
      runtime.dispose()
    }
  })

  it('registerManagedTurnFunding cancels close response body on both ok and non-ok responses', async () => {
    const cancelOk = vi.fn(async () => undefined)
    const cancelErr = vi.fn(async () => undefined)
    let attempt = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempt += 1
      return {
        ok: attempt === 1,
        status: attempt === 1 ? 200 : 500,
        body: { cancel: attempt === 1 ? cancelOk : cancelErr },
      } as unknown as Response
    }))

    const sessions = new Map<string, unknown>()
    const ctx = new Context()
    ctx.provide('sessions', { get: (id: string) => sessions.get(id) } as never)
    const funding = registerManagedTurnFunding(ctx, 'https://intelligent.test')
    try {
      const events = [{ seq: 1, type: 'turn/start', time: 10, data: { turn: 't1' } }]
      const session = { id: 'sess-1', events }
      sessions.set('sess-1', session)

      funding.prepare({ sessionId: 'sess-1', purpose: 'chat' } as never, 'bearer-1')
      await funding.ended(session as never, { seq: 2, type: 'turn/end', time: 20, data: { turn: 't1' } } as never)
      expect(cancelOk).toHaveBeenCalledOnce()

      funding.prepare({ sessionId: 'sess-1', purpose: 'chat' } as never, 'bearer-2')
      await funding.ended(session as never, { seq: 2, type: 'turn/end', time: 20, data: { turn: 't1' } } as never)
      expect(cancelErr).toHaveBeenCalledOnce()
    } finally {
      funding.dispose()
    }
  })

  it('OpenAPI MCP control-plane, manifest-source, and bounded-response cancel unconsumed/oversized bodies', async () => {
    const cancelOversize = vi.fn(async () => undefined)
    await expect(readBoundedResponse({
      headers: new Headers({ 'content-length': String(100 * 1024) }),
      body: { cancel: cancelOversize },
    } as unknown as Response)).rejects.toThrow('exceeds')
    expect(cancelOversize).toHaveBeenCalledOnce()

    const cancelReaderErr = vi.fn(async () => undefined)
    const releaseLock = vi.fn()
    await expect(readBoundedResponse({
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: vi.fn().mockRejectedValueOnce(new Error('read-boom')),
          cancel: cancelReaderErr,
          releaseLock,
        }),
      },
    } as unknown as Response)).rejects.toThrow('read-boom')
    expect(cancelReaderErr).toHaveBeenCalledOnce()
    expect(releaseLock).toHaveBeenCalledOnce()

    const cancel401 = vi.fn(async () => undefined)
    const controlPlane = new HttpManagedOpenApiControlPlane('https://cp.test', vi.fn(async () => ({
      status: 401,
      ok: false,
      body: { cancel: cancel401 },
    } as unknown as Response)), 5_000)
    await expect(controlPlane.disconnect(new SecretValue('key'), new AbortController().signal))
      .rejects.toThrow('失效')
    expect(cancel401).toHaveBeenCalledOnce()

    const cancel503 = vi.fn(async () => undefined)
    const manifestSource = new HttpOpenApiMcpManifestSource('https://cp.test', vi.fn(async () => ({
      status: 503,
      ok: false,
      body: { cancel: cancel503 },
    } as unknown as Response)), 5_000)
    await expect(manifestSource.read(new AbortController().signal)).rejects.toThrow('暂时不可用')
    expect(cancel503).toHaveBeenCalledOnce()
  })

  it('readCloudImage cancels non-ok response body', async () => {
    const cancelDownload = vi.fn(async () => undefined)
    const digest = 'sha256:' + 'a'.repeat(64)
    const requester = {
      post: vi.fn(async () => ({
        ready: true,
        attachment_id: digest,
        media_type: 'image/png',
        bytes: 10,
        width: 1,
        height: 1,
        download_url: 'https://oss.example/img.png',
      })),
    }
    await expect(readCloudImage(
      requester as never,
      { runtime: 'r1', session: 's1' },
      digest,
      new AbortController().signal,
      vi.fn(async () => ({
        ok: false,
        status: 403,
        body: { cancel: cancelDownload },
      } as unknown as Response)),
    )).rejects.toThrow('下载失败')
    expect(cancelDownload).toHaveBeenCalledOnce()
  })

  it('LoginDevicesService cancels 401 response body before refreshing token', async () => {
    const cancel401 = vi.fn(async () => undefined)
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return {
          status: 401,
          ok: false,
          body: { cancel: cancel401 },
          text: async () => '',
        } as unknown as Response
      }
      return new Response(JSON.stringify({ code: 200, data: { ok: true } }), { status: 200 })
    }) as unknown as typeof fetch
    const runtime = new ServiceRuntime(baseConfig, {
      read: async () => ({ userId: 42, accessToken: 'old', refreshToken: 'ref' }),
      write: async () => {},
      delete: async () => {},
    }, { uniqueCode: async () => 'secret' } as StateStore, fetchImpl)
    vi.spyOn(runtime, 'refreshAccessToken').mockResolvedValue({ userId: 42, accessToken: 'new', refreshToken: 'ref' })
    const service = new LoginDevicesService(runtime)
    try {
      const result = await service.systemAccountTransport({
        action: 'post',
        target: 'auth',
        path: '/api/v1/devices/test',
        rawJson: true,
      }, () => undefined)
      expect(result.status).toBe(200)
      expect(cancel401).toHaveBeenCalledOnce()
    } finally {
      runtime.dispose()
    }
  })

  it('ArkoService SSE reader cancels 401/non-2xx response bodies', async () => {
    const cancel401 = vi.fn(async () => undefined)
    const cancel500 = vi.fn(async () => undefined)
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) return { status: 401, ok: false, body: { cancel: cancel401 } } as unknown as Response
      return { status: 500, ok: false, body: { cancel: cancel500 } } as unknown as Response
    }) as unknown as typeof fetch
    const runtime = new ServiceRuntime(baseConfig, {
      read: async () => ({ userId: 42, accessToken: 'old', refreshToken: 'ref' }),
      write: async () => {},
      delete: async () => {},
    }, { uniqueCode: async () => 'secret' } as StateStore, fetchImpl)
    vi.spyOn(runtime, 'refreshAccessToken').mockResolvedValue({ userId: 42, accessToken: 'new', refreshToken: 'ref' })
    const arko = new ArkoService(runtime, {} as never, {} as never)
    try {
      await expect((arko as unknown as {
        authenticatedIntelligentSseEvents: (p: string, q: Record<string, string>, w: number) => Promise<unknown>
      }).authenticatedIntelligentSseEvents('/api/v1/arko/stream', {}, 1_000)).rejects.toThrow('HTTP 500')
      expect(cancel401).toHaveBeenCalledOnce()
      expect(cancel500).toHaveBeenCalledOnce()
    } finally {
      runtime.dispose()
    }
  })

  it('MediaService.dispose() destroys cached entry.client.agent and entry.wechatImportClient.agent', () => {
    const runtime = new ServiceRuntime(baseConfig, {
      read: async () => undefined,
      write: async () => {},
      delete: async () => {},
    }, { uniqueCode: async () => 'secret' } as StateStore)
    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    const destroyClient = vi.fn()
    const destroyWechat = vi.fn()
    ;(media as unknown as {
      ossCredentialCache: Map<string, { client?: unknown; wechatImportClient?: unknown }>
    }).ossCredentialCache.set('42:ref', {
      client: { agent: { destroy: destroyClient } },
      wechatImportClient: { agent: { destroy: destroyWechat } },
    })
    media.dispose()
    expect(destroyClient).toHaveBeenCalledOnce()
    expect(destroyWechat).toHaveBeenCalledOnce()
    runtime.dispose()
  })
})
