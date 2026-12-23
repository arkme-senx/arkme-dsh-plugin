import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import {
  ArkmePluginError,
  ServiceRuntime,
  type ArkmeServiceConfig,
  type StateStore,
} from '../src/services/service.js'

function makeConfig(environment: 'prod' | 'test', deviceBaseUrl?: string): ArkmeServiceConfig {
  return {
    environment,
    authBaseUrl: environment === 'prod' ? 'https://api.jotmo.cc' : 'https://jotmo.senguo.me',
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
    ...(deviceBaseUrl !== undefined ? { deviceBaseUrl } : {}),
    routePath: '/arkme-self/api',
    requestTimeoutMs: 5_000,
    maxTextLength: 20_000,
    geetestCaptchaId: 'captcha-test-id-1234567890',
    interwovenMomentsEnabled: true,
  }
}

function sessionStoreWith(creds: ArkmeSessionCredentials): ArkmeSessionStore {
  let current: ArkmeSessionCredentials | undefined = creds
  return {
    async read() { return current },
    async write(next) { current = next },
    async delete() { current = undefined },
  }
}

describe('ServiceRuntime device firmware HTTP & verified download contract', () => {
  it('routes prod/test device endpoints cleanly, accepts jotmo-device code=0, and surfaces business errors without spurious refresh', async () => {
    const prodRuntime = new ServiceRuntime(makeConfig('prod'), sessionStoreWith({
      userId: 11,
      accessToken: 'tok-prod',
      refreshToken: 'ref-prod',
      expiresAtMillis: Date.now() + 3600_000,
    }), {} as StateStore, vi.fn(async (url, init) => {
      expect(String(url)).toBe('https://device.jotmo.cc/api/v1/device/firmware/usb-plan')
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-prod')
      return new Response(JSON.stringify({ code: 0, message: 'success', data: { environment: 'production', case_id: 'case_e83dc1e3f37c' } }), { status: 200 })
    }) as unknown as typeof fetch)

    const out = await prodRuntime.authenticatedDevicePost<{ environment: string; case_id: string }>('/api/v1/device/firmware/usb-plan', { test: 1 })
    expect(out).toEqual({ environment: 'production', case_id: 'case_e83dc1e3f37c' })

    const fetchMock = vi.fn(async (url) => {
      expect(String(url)).toBe('https://jotmo-device.senguo.me/api/v1/device/firmware/usb-plan')
      return new Response(JSON.stringify({ code: 40302, message: 'device is bound by another user', data: null }), { status: 200 })
    })
    const testRuntime = new ServiceRuntime(makeConfig('test'), sessionStoreWith({
      userId: 11,
      accessToken: 'tok-test',
      refreshToken: 'ref-test',
      expiresAtMillis: Date.now() + 3600_000,
    }), {} as StateStore, fetchMock as unknown as typeof fetch)

    await expect(testRuntime.authenticatedDevicePost('/api/v1/device/firmware/usb-plan', {})).rejects.toMatchObject({
      code: 'arkme-code-40302',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('POSTs opaque download_token to /firmware/usb-download with Bearer auth, enforces octet-stream, bounded size, SHA-256, and bounded timeout even with caller AbortSignal', async () => {
    const payload = Buffer.from('verified-official-firmware-image-bytes')
    const sha256 = createHash('sha256').update(payload).digest('hex')
    let cancelledOversize = false
    let cancelledStall = false

    const fetchImpl = vi.fn(async (url, init) => {
      expect(String(url)).toBe('https://device.jotmo.cc/api/v1/device/firmware/usb-download')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
      const body = JSON.parse(String(init?.body)) as { download_token: string }

      if (body.download_token === 'tok-good') {
        return new Response(payload, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(payload.length),
          },
        })
      }
      if (body.download_token === 'tok-json-err') {
        return new Response(JSON.stringify({ code: 40100, message: 'invalid device proof', data: null }), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        })
      }
      if (body.download_token === 'tok-oversize') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(payload.length + 100))
          },
          cancel() {
            cancelledOversize = true
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      }
      if (body.download_token === 'tok-corrupt') {
        const bad = Buffer.from(payload)
        bad[0] ^= 0xff
        return new Response(bad, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(bad.length),
          },
        })
      }
      if (body.download_token === 'tok-stall-body') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(payload.subarray(0, 4))
          },
          cancel() {
            cancelledStall = true
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      }
      return new Response('', { status: 404 })
    })

    const runtime = new ServiceRuntime(makeConfig('prod'), sessionStoreWith({
      userId: 11,
      accessToken: 'tok',
      refreshToken: 'ref',
      expiresAtMillis: Date.now() + 3600_000,
    }), {} as StateStore, fetchImpl as unknown as typeof fetch)

    // Rejects empty token
    await expect(runtime.downloadVerifiedFirmwareBinary('', payload.length, sha256))
      .rejects.toBeInstanceOf(ArkmePluginError)

    // Succeeds on valid opaque token + octet-stream + exact size + exact SHA-256
    const ok = await runtime.downloadVerifiedFirmwareBinary('tok-good', payload.length, sha256)
    expect(ok.equals(payload)).toBe(true)

    // Surfaces JSON business error envelope cleanly (e.g. expired/held token)
    await expect(runtime.downloadVerifiedFirmwareBinary('tok-json-err', payload.length, sha256))
      .rejects.toMatchObject({ code: 'arkme-code-40100' })

    // Cancels and rejects oversized streaming response before buffering unbounded bytes
    await expect(runtime.downloadVerifiedFirmwareBinary('tok-oversize', payload.length, sha256))
      .rejects.toMatchObject({ code: 'firmware-download-corrupted' })
    expect(cancelledOversize).toBe(true)

    // Rejects SHA-256 mismatch
    await expect(runtime.downloadVerifiedFirmwareBinary('tok-corrupt', payload.length, sha256))
      .rejects.toMatchObject({ code: 'firmware-download-corrupted' })

    // Even when caller passes a long-lived AbortSignal without a deadline, stalled body read MUST time out promptly!
    const callerController = new AbortController()
    await expect(
      runtime.downloadVerifiedFirmwareBinary('tok-stall-body', payload.length, sha256, callerController.signal, 1_000),
    ).rejects.toMatchObject({ code: 'firmware-download-timeout' })
    expect(cancelledStall).toBe(true)
    expect(callerController.signal.aborted).toBe(false)
  })
})
