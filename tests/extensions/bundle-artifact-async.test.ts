import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  packLocalNativeBundleDirectoryV3,
  packLocalNativeBundleDirectoryV3Async,
  readNativeBundleTarballV3,
  readNativeBundleTarballV3Async,
} from '../../src/extensions/bundle-artifact.js'
import { ArkmeOwnedExtensionStore } from '../../src/extensions/owned-store.js'
import {
  scanOwnedProfileExtensions,
  scanOwnedProfileExtensionsAsync,
} from '../../src/extensions/profile-owned-inventory.js'

const tempDirs: string[] = []

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`)
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('async native V3 bundle packing and profile inventory scan', () => {
  it('produces byte-for-byte identical tarballs and inventory projections as the sync paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-async-'))
    tempDirs.push(root)
    const profile = join(root, 'profiles', 'web')
    const bundleDir = join(root, 'my-bundle')
    const name = 'async-test-bundle'
    const prefix = createHash('sha256').update(name).digest('hex').slice(0, 16)
    writeJson(join(bundleDir, 'package.json'), {
      name,
      version: '1.2.3',
      description: 'async bundle test',
      files: ['lib', 'cordis.patch.yml'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    })
    mkdirSync(join(bundleDir, 'lib'), { recursive: true })
    writeFileSync(join(bundleDir, 'lib', 'index.js'), `export const payload = ${JSON.stringify('x'.repeat(20_000))}\n`)
    writeFileSync(join(bundleDir, 'cordis.patch.yml'), `- insert:\n    - id: arkme-${prefix}-main\n      name: '${name}'\n`)

    const syncPacked = packLocalNativeBundleDirectoryV3(bundleDir)
    const asyncPacked = await packLocalNativeBundleDirectoryV3Async(bundleDir)

    expect(Buffer.from(asyncPacked.bundle.bytes).equals(Buffer.from(syncPacked.bundle.bytes))).toBe(true)
    expect(asyncPacked.bundle.bundleSha256).toBe(syncPacked.bundle.bundleSha256)
    expect(asyncPacked.source.sourceSha256).toBe(syncPacked.source.sourceSha256)

    const tgzPath = join(root, 'bundle.tgz')
    writeFileSync(tgzPath, asyncPacked.bundle.bytes)
    const syncRead = readNativeBundleTarballV3(tgzPath)
    const asyncRead = await readNativeBundleTarballV3Async(tgzPath)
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
})
