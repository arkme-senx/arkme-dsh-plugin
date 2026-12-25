import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  onPackDir: undefined as ((directory: string, signal?: AbortSignal) => Promise<void>) | undefined,
  onReadTarball: undefined as ((path: string, signal?: AbortSignal) => Promise<void>) | undefined,
  onGzipStart: undefined as (() => Promise<void>) | undefined,
}))

vi.mock('../../src/extensions/bundle-artifact.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/extensions/bundle-artifact.js')>()
  return {
    ...actual,
    packLocalNativeBundleDirectoryV3Async: async (directory: string, signal?: AbortSignal) => {
      if (hooks.onPackDir) await hooks.onPackDir(directory, signal)
      return await actual.packLocalNativeBundleDirectoryV3Async(directory, signal)
    },
    readNativeBundleTarballV3Async: async (path: string, signal?: AbortSignal) => {
      if (hooks.onReadTarball) await hooks.onReadTarball(path, signal)
      return await actual.readNativeBundleTarballV3Async(path, signal)
    },
  }
})

import * as bundleArtifact from '../../src/extensions/bundle-artifact.js'
import { ArkmeOwnedExtensionInventory } from '../../src/extensions/owned-inventory.js'
import { ArkmeOwnedExtensionRefs } from '../../src/extensions/owned-refs.js'
import { ArkmeOwnedExtensionStore } from '../../src/extensions/owned-store.js'
import {
  scanOwnedProfileExtensions,
  scanOwnedProfileExtensionsAsync,
} from '../../src/extensions/profile-owned-inventory.js'
import { ServiceRuntime } from '../../src/services/service.js'
import type { ArkmeConfig } from '../../src/config.js'

const tempDirs: string[] = []

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`)
}

function makeBundleDir(root: string, name: string, payloadBytes = 20_000): string {
  const bundleDir = join(root, name)
  const prefix = createHash('sha256').update(name).digest('hex').slice(0, 16)
  writeJson(join(bundleDir, 'package.json'), {
    name,
    version: '1.2.3',
    description: `${name} test`,
    files: ['lib', 'cordis.patch.yml'],
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  })
  mkdirSync(join(bundleDir, 'lib'), { recursive: true })
  writeFileSync(join(bundleDir, 'lib', 'index.js'), `export const payload = ${JSON.stringify('x'.repeat(payloadBytes))}\n`)
  writeFileSync(join(bundleDir, 'cordis.patch.yml'), `- insert:\n    - id: arkme-${prefix}-main\n      name: '${name}'\n`)
  return bundleDir
}

afterEach(() => {
  hooks.onPackDir = undefined
  hooks.onReadTarball = undefined
  hooks.onGzipStart = undefined
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('async native V3 bundle packing and profile inventory scan', () => {
  it('produces byte-for-byte identical tarballs and inventory projections as the sync paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-async-'))
    tempDirs.push(root)
    const profile = join(root, 'profiles', 'web')
    const name = 'async-test-bundle'
    const bundleDir = makeBundleDir(root, name)

    const syncPacked = bundleArtifact.packLocalNativeBundleDirectoryV3(bundleDir)
    const asyncPacked = await bundleArtifact.packLocalNativeBundleDirectoryV3Async(bundleDir)

    expect(Buffer.from(asyncPacked.bundle.bytes).equals(Buffer.from(syncPacked.bundle.bytes))).toBe(true)
    expect(asyncPacked.bundle.bundleSha256).toBe(syncPacked.bundle.bundleSha256)
    expect(asyncPacked.source.sourceSha256).toBe(syncPacked.source.sourceSha256)

    const tgzPath = join(root, 'bundle.tgz')
    writeFileSync(tgzPath, asyncPacked.bundle.bytes)
    const syncRead = bundleArtifact.readNativeBundleTarballV3(tgzPath)
    const asyncRead = await bundleArtifact.readNativeBundleTarballV3Async(tgzPath)
    expect(Buffer.from(asyncRead.bundle.bytes).equals(Buffer.from(syncRead.bundle.bytes))).toBe(true)
    expect(asyncRead.bundle.bundleSha256).toBe(syncRead.bundle.bundleSha256)

    writeJson(join(profile, 'package.json'), {
      name: 'dsh-profile-web',
      dependencies: { [name]: `link:${bundleDir}` },
      dsh: { profile: { bundles: [name] } },
    })
    const syncStore = new ArkmeOwnedExtensionStore(join(root, 'state-sync'))
    const asyncStore = new ArkmeOwnedExtensionStore(join(root, 'state-async'))
    try {
      const syncResult = scanOwnedProfileExtensions({
        profileDirectory: profile, profileName: 'web', userId: 7, cloudOwnedExtensionIds: new Set(), store: syncStore,
      })
      const asyncResult = await scanOwnedProfileExtensionsAsync({
        profileDirectory: profile, profileName: 'web', userId: 7, cloudOwnedExtensionIds: new Set(), store: asyncStore,
      })
      expect(asyncResult).toEqual(syncResult)
    } finally {
      syncStore.close()
      asyncStore.close()
    }
  })

  it('aborts publish for both directory and tarball bundles when account switches during async packing (R1-001)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-account-switch-'))
    tempDirs.push(root)
    const dirName = 'dir-bundle'
    const dirPath = makeBundleDir(root, dirName, 1_000)
    const tgzSrcPath = makeBundleDir(root, 'tgz-source', 1_000)
    const tgzSource = bundleArtifact.packLocalNativeBundleDirectoryV3(tgzSrcPath)
    const tgzPath = join(root, 'tgz-bundle.tgz')
    writeFileSync(tgzPath, tgzSource.bundle.bytes)

    const profile = join(root, 'profiles', 'web')
    writeJson(join(profile, 'package.json'), {
      name: 'dsh-profile-web',
      dependencies: {
        [dirName]: `link:${dirPath}`,
        'tgz-source': `file:${tgzPath}`,
      },
      dsh: { profile: { bundles: [dirName] } },
    })

    const runCase = async (kind: 'dir' | 'tgz') => {
      const store = new ArkmeOwnedExtensionStore(join(root, `state-${kind}`))
      const refs = new ArkmeOwnedExtensionRefs()
      let currentUser = 7
      const publishBundle = vi.fn()
      const inventory = new ArkmeOwnedExtensionInventory({
        hostInstanceId: 'inst-1',
        profileDirectory: profile,
        profileName: 'web',
        store,
        refs,
        providerState: async () => ({ authStatus: 'authenticated', userId: currentUser }),
        cloudList: async () => ({ items: [], total: 0 }),
        runner: { inventory: () => [], inspectPackage: () => { throw new Error('unused') } },
        agents: { get: () => undefined },
        publish: async () => { throw new Error('unused') },
        publishBundle,
      })

      try {
        const listed = await inventory.list()
        const targetName = kind === 'dir' ? dirName : 'tgz-source'
        const item = listed.items.find(row => row.persisted?.packageName === targetName)!
        expect(item.publish.allowed).toBe(true)

        if (kind === 'dir') {
          hooks.onPackDir = async () => { currentUser = 99 }
        } else {
          hooks.onReadTarball = async () => { currentUser = 99 }
        }

        await expect(inventory.publish({
          ownedRef: item.ownedRef,
          name: targetName,
          description: 'desc',
          version: '1.2.3',
          visibility: 'private',
          clientMutationId: `mut-${kind}`,
        })).rejects.toMatchObject({ code: 'extension-account-changed' })

        hooks.onPackDir = undefined
        hooks.onReadTarball = undefined
        expect(publishBundle).not.toHaveBeenCalled()
        expect(store.cloudLink('profile', `web\0${targetName}`, 7)).toBeUndefined()
      } finally {
        store.close()
      }
    }

    await runCase('dir')
    await runCase('tgz')
  })

  it('rejects extensionPost when expectedUserId changes before dispatch or after token refresh (R1-001)', async () => {
    let sessionUser = 7
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 401, message: 'expired' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }))
    const runtime = new ServiceRuntime(
      {
        environment: 'test',
        extensionPublishBaseUrl: 'https://ext.example.com',
        requestTimeoutMs: 5_000,
      } as ArkmeConfig,
      {
        read: async () => ({ userId: sessionUser, accessToken: 'tok-a', refreshToken: 'rt-a' }),
        write: async () => undefined,
        clear: async () => undefined,
      } as never,
      {} as never,
      fetchMock as unknown as typeof fetch,
    )

    // Pre-dispatch mismatch: 0 HTTP requests!
    sessionUser = 99
    await expect(runtime.extensionPost('/api/v1/extensions/publish-session/create', {}, undefined, { expectedUserId: 7 }))
      .rejects.toMatchObject({ code: 'extension-account-changed' })
    expect(fetchMock).not.toHaveBeenCalled()

    // Post-refresh mismatch: refresh returns user 99 -> second POST never fires!
    sessionUser = 7
    vi.spyOn(runtime, 'refreshAccessToken').mockResolvedValueOnce({
      userId: 99,
      accessToken: 'tok-b',
      refreshToken: 'rt-b',
    } as never)
    await expect(runtime.extensionPost('/api/v1/extensions/publish-session/create', {}, undefined, { expectedUserId: 7 }))
      .rejects.toMatchObject({ code: 'extension-account-changed' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rethrows AbortError immediately without reading later candidates and aborts queued tarball reads cleanly (R1-008)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-abort-cap-'))
    tempDirs.push(root)
    const dirA = makeBundleDir(root, 'cap-a', 1_000)
    const dirB = makeBundleDir(root, 'cap-b', 1_000)
    const dirC = makeBundleDir(root, 'cap-c', 1_000)
    const dirD = makeBundleDir(root, 'cap-d', 1_000)
    const profile = join(root, 'profiles', 'web')
    writeJson(join(profile, 'package.json'), {
      name: 'dsh-profile-web',
      dependencies: {
        'cap-a': `link:${dirA}`,
        'cap-b': `link:${dirB}`,
        'cap-c': `link:${dirC}`,
        'cap-d': `link:${dirD}`,
      },
      dsh: { profile: { bundles: [] } },
    })

    // Part 1: Pre-aborted signal rejects before touching disk.
    const tgzBytes = bundleArtifact.packLocalNativeBundleDirectoryV3(dirA).bundle.bytes
    const tgzPath = join(root, 'cap-a.tgz')
    writeFileSync(tgzPath, tgzBytes)
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(bundleArtifact.readNativeBundleTarballV3Async(tgzPath, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' })

    // Part 2: Cancelling scanOwnedProfileExtensionsAsync during candidate 1 rethrows AbortError and skips candidates 2-4.
    const store = new ArkmeOwnedExtensionStore(join(root, 'state-abort'))
    const controller = new AbortController()
    const visited: string[] = []
    hooks.onPackDir = async directory => {
      visited.push(directory)
      if (visited.length === 1) {
        controller.abort()
      }
    }
    try {
      await expect(scanOwnedProfileExtensionsAsync({
        profileDirectory: profile,
        profileName: 'web',
        userId: 7,
        cloudOwnedExtensionIds: new Set(),
        store,
        signal: controller.signal,
      })).rejects.toMatchObject({ name: 'AbortError' })
      expect(visited).toEqual([realpathSync(dirA)])
      expect(bundleArtifact.ASYNC_NATIVE_BUNDLE_V3_CONCURRENCY).toBe(2)
    } finally {
      store.close()
    }
  })
})
