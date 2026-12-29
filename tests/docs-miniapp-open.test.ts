import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arkmeDocsBrowserPref } from '../src/client/docs-browser-pref.js'
import { verifyMiniAppResolutionSignature } from '../src/miniapps/desktop-runtime/bundle-store.js'
import { ARKME_MINIAPP_FORMAT } from '../src/miniapps/types.js'

const callArkmeMock = vi.fn()
const authSnapshotMock = vi.fn()
const engineStateMock = vi.fn()

vi.mock('../src/client/api.js', () => ({
  callArkme: (...args: unknown[]) => callArkmeMock(...args),
}))
vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => authSnapshotMock(),
  },
}))
vi.mock('../src/client/desktop-engine-store.js', () => ({
  getDesktopDshEngineState: () => engineStateMock(),
}))

import { openDocsTarget } from '../src/client/docs-open.js'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(k: string) { return store.get(k) ?? null },
    key(i: number) { return [...store.keys()][i] ?? null },
    removeItem(k: string) { store.delete(k) },
    setItem(k: string, v: string) { store.set(k, v) },
  }
}

describe('Desktop Docs System MiniApp open flow & signature verification', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    callArkmeMock.mockReset()
    authSnapshotMock.mockReturnValue({
      auth: { status: 'authenticated', environment: 'prod', userId: 11 },
    })
    engineStateMock.mockReturnValue({ runtimeMode: 'desktop-upright' })
    arkmeDocsBrowserPref.resetForTest()
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window
    } else {
      ;(globalThis as Record<string, unknown>).window = originalWindow
    }
    arkmeDocsBrowserPref.resetForTest()
  })

  it('defaults to opening Docs in Desktop singleton MiniApp window when bridge is present', async () => {
    const openSpy = vi.fn(async () => ({ ok: true, reused: false }))
    const storage = createMemoryStorage()
    ;(globalThis as Record<string, unknown>).window = {
      localStorage: storage,
      arkmeDocsMiniApp: {
        version: 1,
        open: openSpy,
        close: vi.fn(async () => ({ ok: true })),
        onOpenInBrowser: vi.fn(() => () => {}),
      },
    }
    callArkmeMock.mockResolvedValue({
      url: 'https://docs.jotmo.cc/sso?dsh_handoff=1&handoff_origin=http%3A%2F%2F127.0.0.1%3A4173&handoff_nonce=n1&return_to=%2F%3Fnode%3Dnd_1',
      openedInBrowser: false,
    })

    const res = await openDocsTarget({ nodeId: 'nd_1' })
    expect(callArkmeMock).toHaveBeenCalledWith('docs.open', { nodeId: 'nd_1', openInBrowser: false })
    expect(openSpy).toHaveBeenCalledWith({
      accountKey: 'prod:11',
      startUrl: 'https://docs.jotmo.cc/sso?dsh_handoff=1&handoff_origin=http%3A%2F%2F127.0.0.1%3A4173&handoff_nonce=n1&return_to=%2F%3Fnode%3Dnd_1',
      returnPath: '/?node=nd_1',
    })
    expect(res?.openedInBrowser).toBe(false)

    // When bridge.open returns { ok: false }, openDocsTarget MUST fail visibly rather than silently succeed.
    openSpy.mockResolvedValueOnce({ ok: false, reused: false })
    await expect(openDocsTarget({ nodeId: 'nd_fail' })).rejects.toThrow('打开即我文档窗口未完成')
  })

  it('respects forceExternalBrowser and per-account alwaysOpenInBrowser toggle', async () => {
    const openSpy = vi.fn(async () => ({ ok: true, reused: false }))
    const storage = createMemoryStorage()
    ;(globalThis as Record<string, unknown>).window = {
      localStorage: storage,
      arkmeDocsMiniApp: {
        version: 1,
        open: openSpy,
        close: vi.fn(async () => ({ ok: true })),
        onOpenInBrowser: vi.fn(() => () => {}),
      },
    }
    callArkmeMock.mockResolvedValue({ url: 'https://docs.jotmo.cc/?node=nd_2', openedInBrowser: true })

    await openDocsTarget({ path: '/?node=nd_2' }, { forceExternalBrowser: true })
    expect(openSpy).not.toHaveBeenCalled()
    expect(callArkmeMock).toHaveBeenCalledWith('docs.open', { path: '/?node=nd_2' })

    arkmeDocsBrowserPref.setAlwaysOpenInBrowser('prod:11', true)
    expect(arkmeDocsBrowserPref.alwaysOpenInBrowser('prod:11')).toBe(true)
    expect(arkmeDocsBrowserPref.alwaysOpenInBrowser('prod:22')).toBe(false)

    await openDocsTarget({ path: '/?node=nd_3' })
    expect(openSpy).not.toHaveBeenCalled()
    expect(callArkmeMock).toHaveBeenLastCalledWith('docs.open', { path: '/?node=nd_3' })
  })

  it('verifies Ed25519 signature for arkme-system-online-web and rejects non-system fail closed', () => {
    const sysPair = generateKeyPairSync('ed25519')
    const commPair = generateKeyPairSync('ed25519')
    const sysPub = sysPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const commPub = commPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

    const artifactSha = 'a'.repeat(64)
    const manifestSha = 'b'.repeat(64)
    const payload = {
      format_version: 4,
      artifact_kind: ARKME_MINIAPP_FORMAT,
      extension_id: 'mp-0123456789abcdef0123456789abcdef',
      version: '1.0.0',
      execution_model: 'arkme-system-online-web',
      artifact_sha256: artifactSha,
      manifest_sha256: manifestSha,
      published_at: 1735400000,
      signing_key_id: 'sys-key-1',
      trust_tier: 'system',
      system_slug: 'docs',
    }
    const sig = sign(null, Buffer.from(JSON.stringify(payload), 'utf8'), sysPair.privateKey).toString('base64')

    const verified = verifyMiniAppResolutionSignature(
      {
        extension_id: payload.extension_id,
        version: payload.version,
        execution_model: payload.execution_model,
        artifact_sha256: artifactSha,
        manifest_sha256: manifestSha,
        published_at: payload.published_at,
        signing_key_id: payload.signing_key_id,
        signature: sig,
        trust_tier: 'system',
        system_slug: 'docs',
      },
      new Map([['comm-key-1', commPub]]),
      { systemKeys: new Map([['sys-key-1', sysPub]]) },
    )
    expect(verified).toEqual({ trustTier: 'system', systemSlug: 'docs' })

    // Non-system package claiming arkme-system-online-web MUST fail closed.
    const commPayload = {
      format_version: 4,
      artifact_kind: ARKME_MINIAPP_FORMAT,
      extension_id: 'mp-fedcba9876543210fedcba9876543210',
      version: '1.0.0',
      execution_model: 'arkme-system-online-web',
      artifact_sha256: artifactSha,
      manifest_sha256: manifestSha,
      published_at: 1735400000,
      signing_key_id: 'comm-key-1',
    }
    const commSig = sign(null, Buffer.from(JSON.stringify(commPayload), 'utf8'), commPair.privateKey).toString('base64')
    expect(() => verifyMiniAppResolutionSignature(
      {
        ...commPayload,
        signature: commSig,
      },
      new Map([['comm-key-1', commPub]]),
      { systemKeys: new Map([['sys-key-1', sysPub]]) },
    )).toThrow('仅官方系统小程序允许使用 arkme-system-online-web 执行模型')
  })
})
