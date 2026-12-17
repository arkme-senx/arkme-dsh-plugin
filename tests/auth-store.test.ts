import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeAuthSnapshot, ArkmeClientConfig } from '../src/types.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))

import { callArkme } from '../src/client/api.js'
import { ArkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import { reconcileSelfPrivacyHostState, reconcileSelfPrivacyNetworkEpoch, resetSelfPrivacyForProviderInstanceChange } from '../src/client/self-privacy-coordinator.js'
import { createArkmeProviderInstanceGuard } from '../src/client/provider-instance-runtime.js'

const config: ArkmeClientConfig = {
  captchaId: 'captcha-id',
  environment: 'prod',
  testLoginEnabled: false,
  jiwoScanLoginEnabled: false,
  callAssetBasePath: '/arkme-self/api/call',
  voiceprintEnrollmentPath: '/voiceprint',
  recordingImportPath: '/arkme-self/api/recording/import',
  mediaPath: '/arkme-self/api/media',
  shareWebsite: 'https://app.arkme.ai',
  recordingWorkbenchEnabled: true,
}

function deferred<T>(): {
  promise: Promise<T>
  resolve(value: T): void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}

describe('ArkmeAuthStore', () => {
  beforeEach(() => {
    vi.mocked(callArkme).mockReset()
    arkmeSelfPrivacyAuthority.reset()
  })

  it('keeps cancellation feedback through login view remount and automatic QR login', async () => {
    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'logged-out', environment: 'prod', cancellationNotice: 'done' })
    store.setAuth({ status: 'pending', environment: 'prod', attemptId: 'qr' })
    expect(store.getSnapshot().auth?.cancellationNotice).toBe('done')
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 7 })
    expect(store.getSnapshot().auth?.cancellationNotice).toBeUndefined()
  })

  it('does not let a stale auth refresh replace a newer pending QR login', async () => {
    const statusResponse = deferred<ArkmeAuthSnapshot>()
    vi.mocked(callArkme).mockImplementation(async method => {
      if (method === 'auth.status') return await statusResponse.promise
      if (method === 'auth.config') return config
      throw new Error(`unexpected method ${method}`)
    })
    const store = new ArkmeAuthStore()
    const refresh = store.refresh()
    const pending: ArkmeAuthSnapshot = {
      status: 'pending',
      environment: 'prod',
      attemptId: 'fresh-attempt',
      qrContent: 'weixin://fresh-qr',
      expiresAtMillis: 1_800_000_000_000,
    }

    store.setAuth(pending)
    statusResponse.resolve({ status: 'logged-out', environment: 'prod' })

    await expect(refresh).resolves.toEqual(pending)
    expect(store.getSnapshot().auth).toEqual(pending)
    expect(store.getSnapshot().config).toEqual(config)
    expect(store.getSnapshot().busy).toBe(false)
  })

  it('preserves an active pending QR login when auth refresh starts afterward', async () => {
    vi.mocked(callArkme).mockImplementation(async method => {
      if (method === 'auth.status') return { status: 'logged-out', environment: 'prod' }
      if (method === 'auth.config') return config
      throw new Error(`unexpected method ${method}`)
    })
    const store = new ArkmeAuthStore()
    const pending: ArkmeAuthSnapshot = {
      status: 'pending',
      environment: 'prod',
      attemptId: 'active-attempt',
      qrContent: 'weixin://active-qr',
      expiresAtMillis: 1_800_000_000_000,
    }
    store.setAuth(pending)

    await expect(store.refresh()).resolves.toEqual(pending)
    expect(store.getSnapshot().auth).toEqual(pending)
  })

  it('discards a late pre-restart logged-out auth.status response after Host restart establishes new privacy authority and re-queries the current Host', async () => {
    const oldConfigDeferred = deferred<ArkmeClientConfig>()
    let statusCalls = 0
    vi.mocked(callArkme).mockImplementation(async method => {
      if (method === 'auth.status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return { status: 'logged-out', environment: 'prod' }
        }
        return {
          status: 'authenticated',
          environment: 'prod',
          userId: 42,
          selfPrivacy: { accountScope: 'prod:42', epoch: '0:0:1', fresh: true, unverified: false },
        }
      }
      if (method === 'auth.config') {
        return statusCalls === 1 ? await oldConfigDeferred.promise : { ...config, captchaId: 'new-host-captcha' }
      }
      throw new Error(`unexpected method ${method}`)
    })

    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 42 })

    // 1) Old Host auth.status returns logged-out while auth.config is still in flight.
    const oldRefresh = store.refresh()
    await vi.waitFor(() => { expect(statusCalls).toBe(1) })

    // 2) Host restarts: WS baseline resets instance boundary and establishes new Host epoch 0:0:1 (without bumping authGeneration).
    resetSelfPrivacyForProviderInstanceChange()
    expect(reconcileSelfPrivacyHostState({
      accountScope: 'prod:42', epoch: '0:0:1', fresh: true, unverified: false,
    }, { userId: 42 })).toMatchObject({ accepted: true, hardInvalidated: false })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)

    // 3) Old Host's auth.config now resolves -> stale logged-out batch MUST be discarded without calling reset() or publishing logged-out,
    // and store MUST re-query the current Host cleanly.
    oldConfigDeferred.resolve({ ...config, captchaId: 'old-host-captcha' })
    const result = await oldRefresh

    expect(statusCalls).toBe(2)
    expect(result).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42 })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42 })
    expect(store.getSnapshot().config?.captchaId).toBe('new-host-captcha')
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:0', false)).toBe(false)
  })

  it('rejects a late pre-restart logged-out auth.status response when the new Host directory returns first and provider.instance probe settles last', async () => {
    const oldConfigDeferred = deferred<ArkmeClientConfig>()
    const probeDeferred = deferred<string>()
    let statusCalls = 0
    vi.mocked(callArkme).mockImplementation(async method => {
      if (method === 'provider.instance') return { instanceId: 'host-new' }
      if (method === 'auth.status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return { status: 'logged-out', environment: 'prod', providerInstanceId: 'host-old' }
        }
        return {
          status: 'authenticated',
          environment: 'prod',
          userId: 42,
          providerInstanceId: 'host-new',
          selfPrivacy: { accountScope: 'prod:42', epoch: '0:0:1', fresh: true, unverified: false },
        }
      }
      if (method === 'auth.config') {
        return statusCalls === 1 ? await oldConfigDeferred.promise : { ...config, captchaId: 'host-new-captcha' }
      }
      throw new Error(`unexpected method ${method}`)
    })

    const onInvalidate = vi.fn((instanceId: string) => { resetSelfPrivacyForProviderInstanceChange(instanceId) })
    const probeGuard = createArkmeProviderInstanceGuard({
      loadInstance: () => probeDeferred.promise,
      onInvalidate,
    })

    // Seed old Host instance as observed before restart.
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-old')
    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 42 })

    // 1) Old Host auth.status returns logged-out while auth.config is still in flight; provider.instance probe is still pending.
    const oldRefresh = store.refresh()
    const pendingProbe = probeGuard()
    await vi.waitFor(() => { expect(statusCalls).toBe(1) })

    // 2) Host restarts to host-new; NEW Host directory returns FIRST (before probe settles) and establishes 0:0:1!
    expect(reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:1', {
      userId: 42,
      providerInstanceId: 'host-new',
    })).toMatchObject({ accepted: true })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)

    // 3) Old Host auth.config settles SECOND -> stale logged-out batch MUST be discarded and re-queried against host-new!
    oldConfigDeferred.resolve({ ...config, captchaId: 'host-old-captcha' })
    const result = await oldRefresh
    expect(statusCalls).toBe(2)
    expect(result).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-new' })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42 })
    expect(store.getSnapshot().config?.captchaId).toBe('host-new-captcha')

    // 4) Active provider.instance probe settles LAST with host-new -> deduplicated by instanceId, MUST NOT wipe 0:0:1!
    probeDeferred.resolve('host-new')
    await pendingProbe
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:0', false)).toBe(false)
  })

  it('drops a Host B logged-out refresh when directory confirms Host B then Host C while provider.instance probe is still in flight', async () => {
    const probeDeferred = deferred<{ instanceId: string }>()
    let statusCalls = 0
    vi.mocked(callArkme).mockImplementation(async method => {
      if (method === 'provider.instance') return await probeDeferred.promise
      if (method === 'auth.status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return { status: 'logged-out', environment: 'prod', providerInstanceId: 'host-b' }
        }
        return {
          status: 'authenticated',
          environment: 'prod',
          userId: 42,
          providerInstanceId: 'host-c',
          selfPrivacy: { accountScope: 'prod:42', epoch: '0:0:1', fresh: true, unverified: false },
        }
      }
      if (method === 'auth.config') {
        return { ...config, captchaId: statusCalls === 1 ? 'host-b-captcha' : 'host-c-captcha' }
      }
      throw new Error(`unexpected method ${method}`)
    })

    // Host A is initially observed and authenticated.
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-a')
    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-a' })

    // 1) Refresh gets a logged-out response from Host B and suspends waiting on provider.instance probe.
    const refreshPromise = store.refresh()
    await vi.waitFor(() => { expect(statusCalls).toBe(1) })
    await vi.waitFor(() => {
      expect(vi.mocked(callArkme).mock.calls.some(([method]) => method === 'provider.instance')).toBe(true)
    })

    // 2) While probe is still suspended, directory confirms Host B then Host C (retiring Host B) with verified epoch 0:0:1.
    expect(reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:0', { userId: 42, providerInstanceId: 'host-b' })).toMatchObject({ accepted: true })
    expect(reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:1', { userId: 42, providerInstanceId: 'host-c' })).toMatchObject({ accepted: true })
    expect(arkmeSelfPrivacyAuthority.isRetiredProviderInstance('host-b')).toBe(true)
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-c')

    // 3) Stale provider.instance probe returns Host B -> MUST NOT commit Host B's logged-out or wipe Host C's 0:0:1!
    probeDeferred.resolve({ instanceId: 'host-b' })
    const result = await refreshPromise
    expect(result).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-c' })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-c' })
    expect(store.getSnapshot().config?.captchaId).toBe('host-c-captcha')
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-c')
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:0', false)).toBe(false)
  })

  it('rejects stale-instance snapshots in setAuth and preserves process providerInstanceId anchors across local synthetic logouts', () => {
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-old')
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-new')
    expect(reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:1', { userId: 42, providerInstanceId: 'host-new' })).toMatchObject({ accepted: true })

    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-new' })

    // 1) Retired Host logged-out passed to setAuth MUST be ignored without clearing host-new privacy authority.
    store.setAuth({ status: 'logged-out', environment: 'prod', providerInstanceId: 'host-old' })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', userId: 42, providerInstanceId: 'host-new' })
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-new')
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)

    // 2) Unknown mismatched Host logged-out passed to setAuth MUST also be rejected synchronously without wiping host-new authority.
    store.setAuth({ status: 'logged-out', environment: 'prod', providerInstanceId: 'host-stranger' })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', userId: 42, providerInstanceId: 'host-new' })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)

    // 3) Local synthetic logged-out (without providerInstanceId, e.g. cancel pending / account cancellation)
    // clears account epochs while PRESERVING observedProviderInstanceId and retiredProviderInstanceIds!
    store.setAuth({ status: 'logged-out', environment: 'prod' })
    expect(store.getSnapshot().auth).toMatchObject({ status: 'logged-out', environment: 'prod' })
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-new')
    expect(arkmeSelfPrivacyAuthority.isRetiredProviderInstance('host-old')).toBe(true)
    expect(arkmeSelfPrivacyAuthority.observeProviderInstance('host-old')).toEqual({ changed: false, stale: true })
  })

  it('rejects a delayed old-Host cancellation receipt carrying a retired providerInstanceId without clearing the new Host session', async () => {
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-old')
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-new')
    expect(reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:1', { userId: 42, providerInstanceId: 'host-new' })).toMatchObject({ accepted: true })

    const store = new ArkmeAuthStore()
    store.setAuth({ status: 'authenticated', environment: 'prod', userId: 42, providerInstanceId: 'host-new' })

    // Delayed cancellation receipt from retired host-old MUST be rejected by acceptHostAuthSnapshot!
    const accepted = store.acceptHostAuthSnapshot({
      status: 'logged-out',
      environment: 'prod',
      cancellationNotice: 'done',
      providerInstanceId: 'host-old',
    })
    expect(accepted).toBe(false)
    expect(store.getSnapshot().auth).toMatchObject({ status: 'authenticated', userId: 42, providerInstanceId: 'host-new' })
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-new')
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('prod:42', '0:0:1', false)).toBe(true)
  })
})
