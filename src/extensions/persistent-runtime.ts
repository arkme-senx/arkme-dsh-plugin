import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { sha256Hex, unpackArkmeExtension } from './artifact.js'
import { evaluateSandboxedHost } from './host-vm-sandbox.js'
import { normalizeExtensionPublicKeySpki, verifyExtensionResolutionSignature } from './signature.js'
import {
  ARKME_PERSISTENT_BUNDLE_FORMAT_VERSION, quarantinePersistentExtension,
  readPersistentExtensionActivation, type ArkmePersistentInstallation,
} from './persistent-bundle.js'
import { parseExtensionTrustedSigningKeys } from './trusted-signing-keys.js'

type PersistentHandler = (args: unknown) => unknown | Promise<unknown>
const persistentHandlers = new Map<string, Map<string, PersistentHandler>>()
interface PersistentRuntimeRegistration {
  ctx: Context
  installationUrl: URL
  trustedKeys?: ReadonlyMap<string, string>
  fiber?: Fiber
  handlers?: Map<string, PersistentHandler>
  clientActivation?: object
}
export interface PersistentArkmeExtensionRuntimeState {
  version: string
  installationUrl: string
  active: boolean
}
export interface PersistentArkmeExtensionOptions {
  /** Authoritative key ring override (primarily for isolated tests and explicit Host wiring). */
  trustedKeys?: ReadonlyMap<string, string>
  /** Maximum time to wait for Host startup to configure authoritative signing keys before skipping mount without quarantine. */
  trustedKeysReadyTimeoutMs?: number
}
const DEFAULT_TRUSTED_KEYS_READY_TIMEOUT_MS = 10_000
const persistentRegistrations = new Map<string, PersistentRuntimeRegistration>()
const persistentClientActivations = new Map<string, object>()
let configuredTrustedSigningKeys: ReadonlyMap<string, string> | undefined
let resolveTrustedKeysReady: (() => void) | undefined
let trustedKeysReady = new Promise<void>(resolve => { resolveTrustedKeysReady = resolve })

/** Configures the process-wide authoritative signing key ring used when loading persistent extensions. */
export function configurePersistentArkmeTrustedSigningKeys(keys: ReadonlyMap<string, string> | string | undefined): void {
  if (keys === undefined) {
    configuredTrustedSigningKeys = undefined
    trustedKeysReady = new Promise<void>(resolve => { resolveTrustedKeysReady = resolve })
    return
  }
  const parsed = typeof keys === 'string'
    ? parseExtensionTrustedSigningKeys(keys)
    : new Map(keys.entries())
  configuredTrustedSigningKeys = parsed
  const resolve = resolveTrustedKeysReady
  resolveTrustedKeysReady = undefined
  resolve?.()
}

async function waitForAuthoritativeTrustedKeys(
  explicit: ReadonlyMap<string, string> | undefined,
  timeoutMs: number = DEFAULT_TRUSTED_KEYS_READY_TIMEOUT_MS,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (explicit !== undefined) return explicit
  if (configuredTrustedSigningKeys !== undefined) return configuredTrustedSigningKeys
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      trustedKeysReady,
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs))
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  return configuredTrustedSigningKeys
}

function readInstallation(url: URL): ArkmePersistentInstallation {
  const value = JSON.parse(readFileSync(url, 'utf8')) as ArkmePersistentInstallation
  if (value.format_version !== ARKME_PERSISTENT_BUNDLE_FORMAT_VERSION
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.extension_id)
    || value.version.trim() === '' || value.artifact_path.trim() === ''
    || value.trusted_public_key.trim() === '') {
    throw new Error('Arkme persistent extension installation metadata is invalid')
  }
  return { ...value, artifact_path: resolveRuntimeArtifactPath(value, url) }
}

function resolveRuntimeArtifactPath(installation: ArkmePersistentInstallation, installationUrl: URL): string {
  const dshHome = process.env.DSH_HOME?.trim()
  const filename = basename(installation.artifact_path)
  if (dshHome !== undefined && dshHome !== '' && filename !== '' && filename !== '.' && filename !== '..') {
    try {
      const root = realpathSync(join(dshHome, 'arkme-self', 'extensions'))
      const candidate = realpathSync(join(
        root,
        installation.extension_id,
        installation.version,
        filename,
      ))
      const fromRoot = relative(root, candidate)
      if (fromRoot !== '' && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
        && sha256Hex(readFileSync(candidate)) === installation.artifact_sha256) {
        return candidate
      }
    } catch {
      // Custom artifact directories and pre-migration Profiles keep using the signed installation path below.
    }
  }
  return isAbsolute(installation.artifact_path)
    ? installation.artifact_path
    : resolve(dirname(fileURLToPath(installationUrl)), installation.artifact_path)
}

function jsonValue(value: unknown): unknown {
  if (value === undefined) return null
  return JSON.parse(JSON.stringify(value)) as unknown
}

function verifyAgainstAuthoritativeKeyRing(
  installation: ArkmePersistentInstallation,
  trustedKeys: ReadonlyMap<string, string>,
): void {
  const authoritativeKey = trustedKeys.get(installation.signing_key_id)
  if (authoritativeKey === undefined) {
    throw new Error(`persistent extension signing key "${installation.signing_key_id}" is not trusted`)
  }
  let installedSpki: string
  let authoritativeSpki: string
  try {
    installedSpki = normalizeExtensionPublicKeySpki(installation.trusted_public_key)
    authoritativeSpki = normalizeExtensionPublicKeySpki(authoritativeKey)
  } catch (error) {
    throw new Error('persistent extension signing public key is invalid', { cause: error })
  }
  if (installedSpki !== authoritativeSpki) {
    throw new Error(`persistent extension public key does not match trusted key "${installation.signing_key_id}"`)
  }
  verifyExtensionResolutionSignature({
    extension_id: installation.extension_id,
    version: installation.version,
    artifact_sha256: installation.artifact_sha256,
    manifest_sha256: installation.manifest_sha256,
    published_at: installation.published_at,
    signing_key_id: installation.signing_key_id,
    signature: installation.signature,
  }, trustedKeys)
}

async function mountPersistentArkmeHostExtension(
  installation: ArkmePersistentInstallation,
  registration: PersistentRuntimeRegistration,
  explicitTrustedKeys?: ReadonlyMap<string, string>,
  trustedKeysReadyTimeoutMs?: number,
): Promise<boolean> {
  if (registration.fiber !== undefined || registration.clientActivation !== undefined) return true
  const bytes = new Uint8Array(readFileSync(installation.artifact_path))
  if (sha256Hex(bytes) !== installation.artifact_sha256) throw new Error('persistent extension artifact checksum mismatch')
  const unpacked = unpackArkmeExtension(bytes)
  if (unpacked.manifestSha256 !== installation.manifest_sha256
    || unpacked.manifest.version !== installation.version) {
    throw new Error('persistent extension manifest mismatch')
  }
  const explicit = explicitTrustedKeys ?? registration.trustedKeys
  const waitedForKeys = explicit === undefined && configuredTrustedSigningKeys === undefined
  const trustedKeys = await waitForAuthoritativeTrustedKeys(explicit, trustedKeysReadyTimeoutMs)
  if (persistentRegistrations.get(installation.extension_id) !== registration) return false
  if (trustedKeys === undefined) {
    console.warn(`[arkme-extension:${installation.extension_id}] skipped mount because authoritative signing keys were not configured yet`)
    return false
  }
  if (waitedForKeys) {
    const activation = readPersistentExtensionActivation(registration.installationUrl)
    if (activation.extension_id !== installation.extension_id || !activation.enabled) return false
  }
  if (registration.fiber !== undefined || registration.clientActivation !== undefined) return true
  verifyAgainstAuthoritativeKeyRing(installation, trustedKeys)
  if (unpacked.hostCode === undefined) {
    const activation = {}
    registration.ctx.effect(() => () => {
      if (persistentClientActivations.get(installation.extension_id) === activation) {
        persistentClientActivations.delete(installation.extension_id)
      }
      if (registration.clientActivation === activation) delete registration.clientActivation
    }, `arkme-extension:${installation.extension_id}:client-active-state`)
    persistentClientActivations.set(installation.extension_id, activation)
    registration.clientActivation = activation
    return true
  }
  const handlers = new Map<string, PersistentHandler>()
  persistentHandlers.set(installation.extension_id, handlers)
  registration.handlers = handlers
  const handle = (methodValue: unknown, fnValue: unknown): (() => void) => {
    const method = typeof methodValue === 'string' ? methodValue.trim() : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(method) || typeof fnValue !== 'function') {
      throw new Error('harness.handle(method, fn) received invalid arguments')
    }
    const fn = fnValue as PersistentHandler
    handlers.set(method, fn)
    return () => { if (handlers.get(method) === fn) handlers.delete(method) }
  }
  try {
    const { plugin } = await evaluateSandboxedHost({
      code: unpacked.hostCode,
      contextName: `arkme-persistent:${installation.extension_id}`,
      scopeLabel: 'persistent extension',
      unavailableLabel: 'persistent Arkme extensions',
      consolePrefix: `[arkme-extension:${installation.extension_id}]`,
      filename: `arkme-extension:${installation.extension_id}:host.js`,
      handle,
      serviceNotInjectedMessage: name => `service "${name}" is not injected by this persistent extension`,
      readOnlyMessage: 'persistent extension ctx is read-only',
    })
    const fiber = registration.ctx.plugin(plugin)
    await fiber
    registration.fiber = fiber
    return true
  } catch (error) {
    if (persistentHandlers.get(installation.extension_id) === handlers) persistentHandlers.delete(installation.extension_id)
    delete registration.handlers
    throw error
  }
}

function quarantineRuntimeFailure(
  installation: ArkmePersistentInstallation,
  installationUrl: URL,
  error: unknown,
): void {
  try {
    quarantinePersistentExtension(
      dirname(fileURLToPath(installationUrl)),
      installation.extension_id,
      error,
    )
  } catch (quarantineError) {
    console.error(`[arkme-extension:${installation.extension_id}] failed to persist quarantine state`, quarantineError)
  }
  console.error(`[arkme-extension:${installation.extension_id}] disabled after runtime load failure`, error)
}

export async function applyPersistentArkmeHostExtension(
  ctx: Context,
  installationUrl: URL,
  options?: PersistentArkmeExtensionOptions,
): Promise<void> {
  let installation: ArkmePersistentInstallation
  try {
    installation = readInstallation(installationUrl)
  } catch (error) {
    console.error('[arkme-extension:unknown] ignored invalid persistent installation metadata', error)
    return
  }
  const previous = persistentRegistrations.get(installation.extension_id)
  if (previous?.ctx === ctx && previous.installationUrl.href === installationUrl.href) return
  if (previous !== undefined) {
    await deactivatePersistentArkmeExtension(installation.extension_id)
  }
  const registration: PersistentRuntimeRegistration = {
    ctx,
    installationUrl,
    ...(options?.trustedKeys === undefined ? {} : { trustedKeys: new Map(options.trustedKeys.entries()) }),
  }
  persistentRegistrations.set(installation.extension_id, registration)
  try {
    ctx.effect(() => () => {
      if (persistentRegistrations.get(installation.extension_id) !== registration) return
      persistentRegistrations.delete(installation.extension_id)
      persistentHandlers.delete(installation.extension_id)
    }, `arkme-extension:${installation.extension_id}:registration`)
    ctx.effect(() => () => {
      if (persistentHandlers.get(installation.extension_id) === registration.handlers) {
        persistentHandlers.delete(installation.extension_id)
      }
    }, `arkme-extension:${installation.extension_id}:handlers`)
    const activation = readPersistentExtensionActivation(installationUrl)
    if (activation.extension_id !== installation.extension_id) {
      throw new Error('Arkme persistent extension activation identity mismatch')
    }
    if (!activation.enabled) return
    const mounted = await mountPersistentArkmeHostExtension(
      installation,
      registration,
      options?.trustedKeys,
      options?.trustedKeysReadyTimeoutMs,
    )
    if (!mounted && persistentRegistrations.get(installation.extension_id) === registration) {
      persistentRegistrations.delete(installation.extension_id)
    }
  } catch (error) {
    if (persistentRegistrations.get(installation.extension_id) === registration) {
      persistentRegistrations.delete(installation.extension_id)
      if (persistentHandlers.get(installation.extension_id) === registration.handlers) {
        persistentHandlers.delete(installation.extension_id)
      }
      if (persistentClientActivations.get(installation.extension_id) === registration.clientActivation) {
        persistentClientActivations.delete(installation.extension_id)
      }
    }
    quarantineRuntimeFailure(installation, installationUrl, error)
  }
}

export function persistentArkmeExtensionActive(extensionId: string): boolean {
  return persistentRegistrations.get(extensionId)?.fiber !== undefined || persistentClientActivations.has(extensionId)
}

export function persistentArkmeExtensionRuntimeState(
  extensionId: string,
): PersistentArkmeExtensionRuntimeState | undefined {
  const registration = persistentRegistrations.get(extensionId)
  if (registration === undefined) return undefined
  try {
    const installation = readInstallation(registration.installationUrl)
    return {
      version: installation.version,
      installationUrl: registration.installationUrl.href,
      active: registration.fiber !== undefined || registration.clientActivation !== undefined,
    }
  } catch {
    return undefined
  }
}

/** Re-mount a verified Host half when its wrapper is already present in the current DSH process. */
export async function activatePersistentArkmeExtension(
  extensionId: string,
  options?: PersistentArkmeExtensionOptions,
): Promise<boolean> {
  const registration = persistentRegistrations.get(extensionId)
  if (registration === undefined) return false
  const installation = readInstallation(registration.installationUrl)
  try {
    return await mountPersistentArkmeHostExtension(
      installation,
      registration,
      options?.trustedKeys,
      options?.trustedKeysReadyTimeoutMs,
    )
  } catch (error) {
    quarantineRuntimeFailure(installation, registration.installationUrl, error)
    throw error
  }
}

export async function deactivatePersistentArkmeExtension(extensionId: string): Promise<void> {
  const registration = persistentRegistrations.get(extensionId)
  persistentClientActivations.delete(extensionId)
  if (registration === undefined) return
  delete registration.clientActivation
  if (registration.fiber === undefined) return
  const fiber = registration.fiber
  delete registration.fiber
  persistentHandlers.delete(extensionId)
  delete registration.handlers
  await fiber.dispose()
}

export async function invokePersistentArkmeExtension(
  extensionId: string,
  method: string,
  args: unknown,
): Promise<unknown> {
  const handler = persistentHandlers.get(extensionId)?.get(method)
  if (handler === undefined) throw new Error('persistent extension handler is unavailable')
  return jsonValue(await handler(jsonValue(args)))
}
