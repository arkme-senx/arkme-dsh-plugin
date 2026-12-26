import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { ArkmeOwnedExtensionStore } from './owned-store.js'
import {
  ArkmeBundleArtifactError,
  packLocalNativeBundleDirectoryV3,
  packLocalNativeBundleDirectoryV3Async,
  readNativeBundleTarballV3,
  readNativeBundleTarballV3Async,
  type ArkmeNativeBundlePublishSource,
} from './bundle-artifact.js'
import type { ArkmeOwnedProfileTarget } from './owned-refs.js'

export interface OwnedProfileExtension {
  sourceKey: string
  packageName: string
  version?: string
  name: string
  description: string
  active: boolean
  halves: { host: boolean; client: boolean }
  extensionId?: string
  publishable: boolean
  publishReason?: string
  artifactContractVersion?: 3
  target?: ArkmeOwnedProfileTarget
}

export interface OwnedProfileInventoryResult {
  items: OwnedProfileExtension[]
  invalidEntries: number
}

interface PackageManifest {
  name?: unknown
  version?: unknown
  description?: unknown
  dsh?: {
    bundle?: { patch?: unknown }
    client?: unknown
  }
}

export interface ScanOwnedProfileExtensionsInput {
  profileDirectory: string
  profileName: string
  userId: number
  cloudOwnedExtensionIds: ReadonlySet<string>
  store: ArkmeOwnedExtensionStore
  signal?: AbortSignal
}

function throwIfScanAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    const reason = signal.reason
    if (reason instanceof Error && reason.name === 'AbortError') throw reason
    const error = new Error(typeof reason === 'string' && reason !== '' ? reason : 'The operation was aborted.')
    error.name = 'AbortError'
    throw error
  }
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true
    || (error instanceof Error && error.name === 'AbortError')
}

interface OwnedProfileCandidate {
  localSource:
    | { kind: 'profile-directory' | 'profile-tarball'; path: string }
    | { kind: 'profile-installed'; path: string }
  manifest: PackageManifest | undefined
  sourceKey: string
  packageName: string
  extensionId: string | undefined
  specDigest: string
  active: boolean
  publishable: boolean
  publishReason: string | undefined
  version: string | undefined
}

function collectOwnedProfileCandidates(input: ScanOwnedProfileExtensionsInput): {
  candidates: OwnedProfileCandidate[]
  invalidEntries: number
} | undefined {
  const profileManifest = readJson(join(input.profileDirectory, 'package.json')) as {
    dependencies?: Record<string, unknown>
    dsh?: { profile?: { bundles?: unknown } }
  } | undefined
  if (profileManifest === undefined) return undefined
  const dependencies = profileManifest.dependencies ?? {}
  const bundles = new Set(Array.isArray(profileManifest.dsh?.profile?.bundles)
    ? profileManifest.dsh.profile.bundles.filter((value): value is string => typeof value === 'string')
    : [])
  const candidates: OwnedProfileCandidate[] = []
  let invalidEntries = 0
  for (const [packageName, rawSpec] of Object.entries(dependencies)) {
    if (packageName.startsWith('@deepseek-ai/') || packageName === '@senguoyun/dsh-arkme') continue
    if (typeof rawSpec !== 'string') continue
    try {
      const localSource = rawSpec.startsWith('link:') || rawSpec.startsWith('file:')
        ? resolveLocalSource(input.profileDirectory, rawSpec)
        : resolveInstalledSource(input.profileDirectory, packageName)
      if (localSource === undefined) continue
      const manifest = localSource.kind === 'profile-directory' || localSource.kind === 'profile-installed'
        ? readJson(join(localSource.path, 'package.json')) as PackageManifest | undefined
        : undefined
      if (localSource.kind === 'profile-directory' || localSource.kind === 'profile-installed') {
        if (manifest?.name !== packageName || typeof manifest.dsh?.bundle?.patch !== 'string') throw new Error('manifest invalid')
        const patchPath = realpathSync(join(localSource.path, manifest.dsh.bundle.patch))
        if (!isInside(localSource.path, patchPath) || !statSync(patchPath).isFile()) throw new Error('patch invalid')
      }
      const sourceKey = `${input.profileName}\0${packageName}`
      const extensionId = packageName.startsWith('@arkme-local/ext-') && localSource.kind === 'profile-directory'
        ? extensionIdFromInstallation(localSource.path)
        : undefined
      if (packageName.startsWith('@arkme-local/ext-')
        && (extensionId === undefined || !input.cloudOwnedExtensionIds.has(extensionId))) continue
      const owner = input.store.owner('profile', sourceKey)
      if (owner !== undefined && owner !== input.userId) continue
      const specDigest = createHash('sha256').update(rawSpec).digest('hex')
      input.store.claim('profile', sourceKey, input.userId, specDigest)
      const publishable = !packageName.startsWith('@arkme-local/ext-')
      candidates.push({
        localSource,
        manifest,
        sourceKey,
        packageName,
        extensionId,
        specDigest,
        active: bundles.has(packageName),
        publishable,
        publishReason: publishable ? undefined : 'market-installation',
        version: typeof manifest?.version === 'string' && manifest.version.trim() !== '' ? manifest.version : undefined,
      })
    } catch {
      invalidEntries += 1
    }
  }
  return { candidates, invalidEntries }
}

function finalizeCandidate(
  candidate: OwnedProfileCandidate,
  source: ArkmeNativeBundlePublishSource | undefined,
  error: unknown,
): OwnedProfileExtension {
  let { publishable, publishReason, version } = candidate
  if (publishable) {
    if (error !== undefined || source === undefined) {
      publishable = false
      publishReason = error instanceof ArkmeBundleArtifactError ? error.code : 'bundle-validation-failed'
    } else if (source.bundle.packageName !== candidate.packageName) {
      publishable = false
      publishReason = 'bundle-validation-failed'
    } else {
      version = source.bundle.version
    }
  }
  return {
    sourceKey: candidate.sourceKey,
    packageName: candidate.packageName,
    ...(version === undefined ? {} : { version }),
    name: candidate.packageName,
    description: typeof candidate.manifest?.description === 'string' ? candidate.manifest.description : '',
    active: candidate.active,
    halves: { host: true, client: candidate.manifest?.dsh?.client !== undefined },
    artifactContractVersion: 3,
    publishable,
    ...(publishReason === undefined ? {} : { publishReason }),
    ...(publishable ? {
      target: {
        kind: candidate.localSource.kind,
        sourceKey: candidate.sourceKey,
        packageName: candidate.packageName,
        sourcePath: candidate.localSource.path,
        specDigest: candidate.specDigest,
      },
    } : {}),
    ...(candidate.extensionId === undefined ? {} : { extensionId: candidate.extensionId }),
  }
}

/** Read account-owned local Bundle dependencies without enumerating installation-owned DSH bundles. */
export function scanOwnedProfileExtensions(input: ScanOwnedProfileExtensionsInput): OwnedProfileInventoryResult {
  const collected = collectOwnedProfileCandidates(input)
  if (collected === undefined) return { items: [], invalidEntries: 1 }
  const items = collected.candidates.map(candidate => {
    if (!candidate.publishable) return finalizeCandidate(candidate, undefined, undefined)
    try {
      const source = candidate.localSource.kind === 'profile-tarball'
        ? readNativeBundleTarballV3(candidate.localSource.path)
        : packLocalNativeBundleDirectoryV3(candidate.localSource.path)
      return finalizeCandidate(candidate, source, undefined)
    } catch (error) {
      return finalizeCandidate(candidate, undefined, error)
    }
  })
  return { items, invalidEntries: collected.invalidEntries }
}

/** Async variant executing gzip/gunzip validation on libuv worker threads instead of blocking the Node Host event loop. */
export async function scanOwnedProfileExtensionsAsync(
  input: ScanOwnedProfileExtensionsInput,
): Promise<OwnedProfileInventoryResult> {
  throwIfScanAborted(input.signal)
  const collected = collectOwnedProfileCandidates(input)
  if (collected === undefined) return { items: [], invalidEntries: 1 }
  const items: OwnedProfileExtension[] = []
  for (const candidate of collected.candidates) {
    throwIfScanAborted(input.signal)
    if (!candidate.publishable) {
      items.push(finalizeCandidate(candidate, undefined, undefined))
      continue
    }
    try {
      const source = candidate.localSource.kind === 'profile-tarball'
        ? await readNativeBundleTarballV3Async(candidate.localSource.path, input.signal)
        : await packLocalNativeBundleDirectoryV3Async(candidate.localSource.path, input.signal)
      throwIfScanAborted(input.signal)
      items.push(finalizeCandidate(candidate, source, undefined))
    } catch (error) {
      if (isAbortError(error, input.signal)) throw error
      items.push(finalizeCandidate(candidate, undefined, error))
    }
  }
  return { items, invalidEntries: collected.invalidEntries }
}

function resolveLocalSource(
  profileDirectory: string,
  spec: string,
): { kind: 'profile-directory' | 'profile-tarball'; path: string } | undefined {
  const raw = spec.slice(spec.indexOf(':') + 1)
  if (raw === '') throw new Error('empty local spec')
  const target = isAbsolute(raw) ? raw : resolve(profileDirectory, raw)
  if (!existsSync(target)) throw new Error('local spec does not exist')
  if (!statSync(target).isDirectory()) {
    if (spec.startsWith('file:') && statSync(target).isFile() && target.toLowerCase().endsWith('.tgz')) {
      return { kind: 'profile-tarball', path: realpathSync(target) }
    }
    throw new Error('local spec is not a directory')
  }
  return { kind: 'profile-directory', path: realpathSync(target) }
}

function resolveInstalledSource(
  profileDirectory: string,
  packageName: string,
): { kind: 'profile-installed'; path: string } | undefined {
  const target = join(profileDirectory, 'node_modules', ...packageName.split('/'))
  if (!existsSync(target) || !statSync(target).isDirectory()) return undefined
  return { kind: 'profile-installed', path: realpathSync(target) }
}

function extensionIdFromInstallation(packageDirectory: string): string | undefined {
  const installation = readJson(join(packageDirectory, 'installation.json')) as { extension_id?: unknown } | undefined
  const extensionId = installation?.extension_id
  return typeof extensionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(extensionId) ? extensionId : undefined
}

function isInside(root: string, target: string): boolean {
  const pathFromRoot = relative(realpathSync(root), target)
  return pathFromRoot !== '' && !pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot)
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')) as unknown } catch { return undefined }
}
