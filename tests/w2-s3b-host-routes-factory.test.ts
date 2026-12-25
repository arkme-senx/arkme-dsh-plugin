import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi, dispatchArkmeHostOperation } from '../src/host-api.js'
import { HOST_ROUTE_TABLE, mergeHostRouteTables } from '../src/host-routes/index.js'
import {
  createArkmeTransportFetch,
  projectProviderCapabilities,
  projectProviderFeatureFlags,
  runArkmeRecordingImportRecovery,
} from '../src/platform-runtime-factory.js'
import type { ArkmeProviderCapabilities } from '../src/types.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function baseCapabilities(extra: Partial<ArkmeProviderCapabilities['features']> = {}): ArkmeProviderCapabilities {
  return {
    contractVersion: 1,
    provider: '@senguoyun/dsh-arkme',
    sdk: '@senguoyun/dsh-arkme/sdk',
    environment: 'test',
    features: {
      authStatus: true,
      cachedSnapshot: true,
      remoteRefresh: true,
      search: true,
      createText: true,
      retryOutbox: true,
      revisionPolling: true,
      userProfile: true,
      imageRead: true,
      sourceDirectory: true,
      sourceTimeline: true,
      sourceTextSend: true,
      richContentRead: true,
      richContentSend: true,
      fileUpload: true,
      outgoingCall: true,
      groupMembers: true,
      groupMemberAdd: true,
      userCard: true,
      openPrivateChat: true,
      groupSettings: true,
      ...extra,
    },
    limits: {
      maxTextLength: 20_000,
      maxSearchResults: 30,
      maxSyncPages: 20,
      maxImageBytes: 10_000_000,
      maxUploadBytes: 500_000_000,
    },
  }
}

describe('W2-S3b unified capability projection', () => {
  it('projects exact feature flags without undefined own properties', () => {
    const webFlags = projectProviderFeatureFlags({
      externalAiGrants: true,
      accountSessions: true,
      localRecorders: false,
      teamService: true,
    })
    expect(webFlags).toEqual({
      externalAiGrantsV1: true,
      dshAccountSessions: true,
      teamDirectory: true,
      teamMembers: true,
      teamGovernance: true,
    })
    expect('localRecorders' in webFlags).toBe(false)

    const desktopFlags = projectProviderFeatureFlags({
      externalAiGrants: true,
      accountSessions: false,
      localRecorders: true,
      teamService: false,
    })
    expect(desktopFlags).toEqual({
      externalAiGrantsV1: true,
      localRecorders: true,
    })
    expect('dshAccountSessions' in desktopFlags).toBe(false)
    expect('teamDirectory' in desktopFlags).toBe(false)
  })

  it('deletes explicitly false capabilities when projecting an existing capability snapshot', () => {
    const initial = baseCapabilities({
      dshAccountSessions: true,
      localRecorders: true,
      teamDirectory: true,
      teamMembers: true,
      teamGovernance: true,
    })
    const webProjected = projectProviderCapabilities(initial, {
      externalAiGrants: true,
      accountSessions: true,
      localRecorders: false,
      teamService: false,
    })
    expect(webProjected.features.externalAiGrantsV1).toBe(true)
    expect(webProjected.features.dshAccountSessions).toBe(true)
    expect(webProjected.features.localRecorders).toBeUndefined()
    expect('localRecorders' in webProjected.features).toBe(false)
    expect('teamDirectory' in webProjected.features).toBe(false)
    expect('teamMembers' in webProjected.features).toBe(false)
    expect('teamGovernance' in webProjected.features).toBe(false)
  })

  it('keeps Host API provider.capabilities aligned with localRecorder/accountSessions/teamService presence', async () => {
    const service = {
      providerCapabilities: () => baseCapabilities(),
    }
    const desktop = await dispatchArkmeHostOperation(
      service as never,
      'provider.capabilities',
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {} as never,
      undefined,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {} as never,
    ) as ArkmeProviderCapabilities
    expect(desktop.features).toMatchObject({
      externalAiGrantsV1: true,
      dshAccountSessions: true,
      localRecorders: true,
      teamDirectory: true,
      teamMembers: true,
      teamGovernance: true,
    })

    const server = createServer(createArkmeHostApi(service as never, {
      expectedPort: 0,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'provider.capabilities' }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { ok: boolean; value: ArkmeProviderCapabilities }
      expect(body.ok).toBe(true)
      expect(body.value.features.externalAiGrantsV1).toBe(true)
      expect(body.value.features.localRecorders).toBeUndefined()
      expect(body.value.features.dshAccountSessions).toBeUndefined()
      expect(body.value.features.teamDirectory).toBeUndefined()
    } finally {
      await new Promise<void>(resolve => { server.close(() => { resolve() }) })
    }
  })
})

describe('W2-S3b shared platform runtime factory', () => {
  it('stays decoupled from Cordis, DSH LLM, and login-shell PATH hydration', () => {
    const factorySource = readFileSync(join(root, 'src/platform-runtime-factory.ts'), 'utf8')
    expect(factorySource).not.toContain('login-shell-path')
    expect(factorySource).not.toContain('hydrateDshProcessPath')
    expect(factorySource).not.toContain('@deepseek-ai/cordis')
    expect(factorySource).not.toContain('@deepseek-ai/dsh-llm')
  })

  it('selects injected, global-mocked, or pooled fetch modes deterministically', () => {
    const injected = vi.fn(async () => new Response('ok')) as unknown as typeof fetch
    const injectedHandle = createArkmeTransportFetch(injected)
    expect(injectedHandle.transportMode).toBe('injected')
    expect(injectedHandle.fetchImpl).toBe(injected)
    expect(injectedHandle.ownedPooledFetch).toBeUndefined()

    const fakePool = Object.assign(vi.fn(async () => new Response('pooled')), { dispose: vi.fn() }) as never
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = vi.fn(async () => new Response('mock')) as unknown as typeof fetch
      const mockedHandle = createArkmeTransportFetch(undefined, () => fakePool)
      expect(mockedHandle.transportMode).toBe('global')
      expect(mockedHandle.ownedPooledFetch).toBeUndefined()

      globalThis.fetch = (async () => new Response('plain')) as unknown as typeof fetch
      const pooledHandle = createArkmeTransportFetch(undefined, () => fakePool)
      expect(pooledHandle.transportMode).toBe('pooled')
      expect(pooledHandle.ownedPooledFetch).toBe(fakePool)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('protects active recording import handles during recovery and honors abort signal', async () => {
    const stateDirectory = mkdtempSync(join(tmpdir(), 'arkme-w2s3b-recovery-'))
    tempDirs.push(stateDirectory)
    const importDir = join(stateDirectory, 'recording-imports')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(importDir, { recursive: true })
    const activeHandle = join(importDir, 'active.wav')
    const staleHandle = join(importDir, 'stale.wav')
    writeFileSync(activeHandle, 'active')
    writeFileSync(staleHandle, 'stale')

    const resumeRecordingImports = vi.fn(async () => undefined)
    let capturedScavenge: Promise<void> | undefined
    await runArkmeRecordingImportRecovery({
      stateDirectory,
      stateStore: {
        listAllRecordingImportJobs: async () => [
          { phase: 'uploading', sourceHandle: activeHandle },
          { phase: 'accepted', sourceHandle: staleHandle },
        ] as never,
      },
      service: { resumeRecordingImports },
      onScavengePromise: p => { capturedScavenge = p },
    })
    expect(capturedScavenge).toBeDefined()
    expect(resumeRecordingImports).toHaveBeenCalledTimes(1)

    const abortedResume = vi.fn(async () => undefined)
    const controller = new AbortController()
    controller.abort()
    await runArkmeRecordingImportRecovery({
      stateDirectory,
      stateStore: { listAllRecordingImportJobs: vi.fn(async () => []) },
      service: { resumeRecordingImports: abortedResume },
      signal: controller.signal,
    })
    expect(abortedResume).not.toHaveBeenCalled()
  })
})

describe('W2-S3b modular host route table', () => {
  it('throws when duplicate operation keys are registered across tables', () => {
    expect(() => mergeHostRouteTables(
      { 'dup.op': () => 1 },
      { 'dup.op': () => 2 },
    )).toThrow('Duplicate Host route operation: dup.op')
  })

  it('rejects prototype keys and preserves migration/device-lock/team.app guards', async () => {
    expect(Object.getPrototypeOf(HOST_ROUTE_TABLE)).toBeNull()
    expect(Object.keys(HOST_ROUTE_TABLE).length).toBeGreaterThanOrEqual(840)

    const hostLines = readFileSync(join(root, 'src/host-api.ts'), 'utf8').split('\n').length
    expect(hostLines).toBeLessThan(800)

    await expect(dispatchArkmeHostOperation({} as never, 'toString' as never, {}))
      .rejects.toMatchObject({ code: 'operation-unknown', httpStatus: 404 })
    await expect(dispatchArkmeHostOperation({} as never, 'constructor' as never, {}))
      .rejects.toMatchObject({ code: 'operation-unknown', httpStatus: 404 })
    await expect(dispatchArkmeHostOperation({} as never, 'device.lock.lock', { extra: true }))
      .rejects.toMatchObject({ code: 'invalid-params', httpStatus: 400 })
    await expect(dispatchArkmeHostOperation({} as never, 'app.migration.status', {}))
      .rejects.toMatchObject({ code: 'migration-unavailable', httpStatus: 503 })

    const executeTeamApp = vi.fn(async () => ({ ok: true }))
    await expect(dispatchArkmeHostOperation({ executeTeamApp } as never, 'team.app.group.context', { id: 'g1' }))
      .resolves.toEqual({ ok: true })
    expect(executeTeamApp).toHaveBeenCalledWith('team.app.group.context', { id: 'g1' }, undefined)
  })
})
