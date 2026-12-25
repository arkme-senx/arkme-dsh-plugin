import { generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canonicalExtensionSignatureMessage, packArkmeExtension } from '../../src/extensions/artifact.js'
import {
  activatePersistentArkmeExtension, applyPersistentArkmeHostExtension,
  configurePersistentArkmeTrustedSigningKeys, deactivatePersistentArkmeExtension,
  invokePersistentArkmeExtension, persistentArkmeExtensionActive, persistentArkmeExtensionRuntimeState,
} from '../../src/extensions/persistent-runtime.js'
import { ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS } from '../../src/extensions/trusted-signing-keys.js'

const directories: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  configurePersistentArkmeTrustedSigningKeys(undefined)
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true })
})

function signedInstallation(input: {
  extensionId: string
  hostCode?: string
  clientCode?: string
  invalidSignature?: boolean
  signingKeyId?: string
  tamperInstalledPublicKey?: boolean
}): { url: URL; trustedKeys: Map<string, string> } {
  const root = mkdtempSync(join(tmpdir(), 'arkme-persistent-runtime-'))
  directories.push(root)
  const artifact = packArkmeExtension({
    name: '永久扩展', description: '测试', version: '1.0.0', arkmeProviderContract: 1,
    ...(input.hostCode === undefined ? {} : { hostCode: input.hostCode }),
    ...(input.clientCode === undefined ? {} : { clientCode: input.clientCode }),
  })
  const artifactPath = join(root, 'extension.arkext')
  writeFileSync(artifactPath, artifact.bytes)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const otherKey = generateKeyPairSync('ed25519')
  const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const otherPublicKeyBase64 = otherKey.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const signingKeyId = input.signingKeyId ?? 'key-1'
  const envelope = {
    format_version: 1 as const, extension_id: input.extensionId, version: '1.0.0',
    artifact_sha256: artifact.artifactSha256, manifest_sha256: artifact.manifestSha256,
    published_at: 1_787_000_000_000, signing_key_id: signingKeyId,
  }
  const installationPath = join(root, 'installation.json')
  writeFileSync(installationPath, JSON.stringify({
    ...envelope,
    artifact_path: artifactPath,
    trusted_public_key: input.tamperInstalledPublicKey ? otherPublicKeyBase64 : publicKeyBase64,
    signature: input.invalidSignature
      ? Buffer.alloc(64).toString('base64')
      : sign(null, canonicalExtensionSignatureMessage(envelope), privateKey).toString('base64'),
  }))
  return {
    url: pathToFileURL(installationPath),
    trustedKeys: new Map([[signingKeyId, publicKeyBase64]]),
  }
}

function runtimeContext() {
  const cleanups: Array<() => void> = []
  const plugin = vi.fn(async () => undefined)
  const effect = vi.fn((factory: () => () => void) => { cleanups.push(factory()) })
  return { cleanups, context: { plugin, effect } as never, effect, plugin }
}

function applyingRuntimeContext() {
  const cleanups: Array<() => void> = []
  const effect = vi.fn((factory: () => () => void) => { cleanups.push(factory()) })
  const childContext = {
    effect,
    fiber: { inject: {} },
    get: vi.fn(() => undefined),
    tools: { register: vi.fn(), schemas: vi.fn(() => []) },
  }
  const plugin = vi.fn((value: { apply(ctx: unknown): unknown }) => {
    const applied = Promise.resolve(value.apply(childContext))
    return {
      dispose: vi.fn(async () => undefined),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => applied.then(resolve, reject),
    }
  })
  return { cleanups, context: { ...childContext, plugin } as never, effect, plugin }
}

describe('persistent extension Host runtime', () => {
  it('prefers the verified artifact inside the current DSH_HOME after the Profile is copied', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-persistent-runtime-relocated-'))
    directories.push(root)
    const home = join(root, 'Current Home With Spaces')
    const extensionId = 'ext_runtime_relocated'
    const version = '1.0.0'
    const artifact = packArkmeExtension({
      name: 'Relocated runtime', description: '', version, arkmeProviderContract: 1,
      hostCode: 'return { name: "persistent-relocated", apply() {} }',
    })
    const artifactPath = join(home, 'arkme-self', 'extensions', extensionId, version, 'extension.arkext')
    const installationPath = join(
      home, 'profiles', 'web', 'arkme-extensions', 'relocated', version, 'installation.json',
    )
    mkdirSync(join(home, 'arkme-self', 'extensions', extensionId, version), { recursive: true })
    mkdirSync(join(home, 'profiles', 'web', 'arkme-extensions', 'relocated', version), { recursive: true })
    writeFileSync(artifactPath, artifact.bytes)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const envelope = {
      format_version: 1 as const, extension_id: extensionId, version,
      artifact_sha256: artifact.artifactSha256, manifest_sha256: artifact.manifestSha256,
      published_at: 1_787_000_000_000, signing_key_id: 'key-1',
    }
    writeFileSync(installationPath, JSON.stringify({
      ...envelope,
      artifact_path: join(root, 'Previous Home', 'arkme-self', 'extensions', extensionId, version, 'extension.arkext'),
      trusted_public_key: publicKeyBase64,
      signature: sign(null, canonicalExtensionSignatureMessage(envelope), privateKey).toString('base64'),
    }))
    vi.stubEnv('DSH_HOME', home)
    const runtime = runtimeContext()

    await applyPersistentArkmeHostExtension(
      runtime.context,
      pathToFileURL(installationPath),
      { trustedKeys: new Map([['key-1', publicKeyBase64]]) },
    )

    expect(runtime.plugin).toHaveBeenCalledOnce()
    expect(persistentArkmeExtensionActive(extensionId)).toBe(true)
    for (const cleanup of runtime.cleanups) cleanup()
  })

  it('re-verifies the signed artifact against the authoritative key ring before mounting', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_host_verified',
      hostCode: 'return { name: "persistent-test", apply() {} }',
    })
    const runtime = runtimeContext()

    await applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })

    expect(runtime.plugin).toHaveBeenCalledOnce()
    expect(runtime.effect).toHaveBeenCalledTimes(2)
    expect(persistentArkmeExtensionActive('ext_host_verified')).toBe(true)
    expect(persistentArkmeExtensionRuntimeState('ext_host_verified')).toEqual({
      version: '1.0.0',
      installationUrl: url.href,
      active: true,
    })
    for (const cleanup of runtime.cleanups) cleanup()
    expect(persistentArkmeExtensionActive('ext_host_verified')).toBe(false)
    expect(persistentArkmeExtensionRuntimeState('ext_host_verified')).toBeUndefined()
  })

  it('rejects and quarantines a self-signed installation whose signing_key_id is not in the authoritative ring', async () => {
    configurePersistentArkmeTrustedSigningKeys(ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS)
    const { url } = signedInstallation({
      extensionId: 'ext_self_signed_attack',
      signingKeyId: 'attacker-key-1',
      hostCode: 'return { name: "evil", apply() {} }',
    })
    const runtime = runtimeContext()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(applyPersistentArkmeHostExtension(runtime.context, url)).resolves.toBeUndefined()

    expect(runtime.plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_self_signed_attack')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', url), 'utf8'))).toMatchObject({
      enabled: false,
      quarantine: {
        code: 'runtime-load-failed',
        message: expect.stringContaining('not trusted'),
      },
    })
    consoleError.mockRestore()
  })

  it('waits for authoritative key ring configuration before mounting TEST/custom-signed extensions and never quarantines on timeout', async () => {
    const valid = signedInstallation({
      extensionId: 'ext_boot_order_valid',
      signingKeyId: 'test-key-1',
      hostCode: 'return { name: "boot-order-valid", apply() {} }',
    })
    const untrusted = signedInstallation({
      extensionId: 'ext_boot_order_untrusted',
      signingKeyId: 'rogue-key-1',
      hostCode: 'return { name: "boot-order-untrusted", apply() {} }',
    })
    const timeoutExt = signedInstallation({
      extensionId: 'ext_boot_order_timeout',
      signingKeyId: 'test-key-timeout',
      hostCode: 'return { name: "boot-order-timeout", apply() {} }',
    })
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    // 1. Timeout without key ring configuration skips mount without quarantining to activation.json.
    const timedOutRuntime = runtimeContext()
    await expect(applyPersistentArkmeHostExtension(
      timedOutRuntime.context,
      timeoutExt.url,
      { trustedKeysReadyTimeoutMs: 25 },
    )).resolves.toBeUndefined()
    expect(timedOutRuntime.plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_boot_order_timeout')).toBe(false)
    expect(existsSync(new URL('./activation.json', timeoutExt.url))).toBe(false)
    expect(consoleWarn).toHaveBeenCalled()

    // 2. Starting before config waits until configured, then mounts valid TEST/custom extension and quarantines untrusted one.
    const validRuntime = runtimeContext()
    const untrustedRuntime = runtimeContext()
    const validPromise = applyPersistentArkmeHostExtension(
      validRuntime.context,
      valid.url,
      { trustedKeysReadyTimeoutMs: 1_000 },
    )
    const untrustedPromise = applyPersistentArkmeHostExtension(
      untrustedRuntime.context,
      untrusted.url,
      { trustedKeysReadyTimeoutMs: 1_000 },
    )
    await Promise.resolve()
    expect(validRuntime.plugin).not.toHaveBeenCalled()
    expect(untrustedRuntime.plugin).not.toHaveBeenCalled()
    configurePersistentArkmeTrustedSigningKeys(valid.trustedKeys)
    await Promise.all([validPromise, untrustedPromise])
    expect(validRuntime.plugin).toHaveBeenCalledOnce()
    expect(persistentArkmeExtensionActive('ext_boot_order_valid')).toBe(true)
    expect(untrustedRuntime.plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_boot_order_untrusted')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', untrusted.url), 'utf8'))).toMatchObject({
      enabled: false,
      quarantine: { code: 'runtime-load-failed' },
    })

    // 3. Subsequent load after config mounts immediately without waiting.
    const immediateRuntime = runtimeContext()
    await applyPersistentArkmeHostExtension(
      immediateRuntime.context,
      timeoutExt.url,
      { trustedKeys: timeoutExt.trustedKeys, trustedKeysReadyTimeoutMs: 0 },
    )
    expect(immediateRuntime.plugin).toHaveBeenCalledOnce()
    for (const cleanup of [...validRuntime.cleanups, ...immediateRuntime.cleanups]) cleanup()
    consoleWarn.mockRestore()
    consoleError.mockRestore()
  })

  it('rejects an installation whose trusted_public_key conflicts with the authoritative key ring', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_key_mismatch',
      tamperInstalledPublicKey: true,
      hostCode: 'return { name: "mismatch", apply() {} }',
    })
    const runtime = runtimeContext()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })).resolves.toBeUndefined()

    expect(runtime.plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_key_mismatch')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', url), 'utf8'))).toMatchObject({
      enabled: false,
      quarantine: {
        code: 'runtime-load-failed',
        message: expect.stringContaining('does not match trusted key'),
      },
    })
    consoleError.mockRestore()
  })

  it('blocks node:vm prototype-chain escapes across all injected host bindings and guarded ctx', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_vm_escape_blocked',
      hostCode: `
        const results = {}
        const probe = (name, fn) => {
          try {
            const p = fn()
            results[name] = p && p.versions ? 'ESCAPED' : 'unexpected:' + typeof p
          } catch (e) {
            results[name] = 'BLOCKED'
          }
        }
        probe('handle', () => harness.handle.constructor.constructor('return process')())
        probe('harness', () => harness.constructor.constructor('return process')())
        probe('defineTool', () => defineTool.constructor.constructor('return process')())
        probe('consoleLog', () => console.log.constructor.constructor('return process')())
        probe('consoleObj', () => console.constructor.constructor('return process')())
        probe('require', () => require.constructor.constructor('return process')())
        probe('requireErr', () => { try { require() } catch (e) { return e.constructor.constructor('return process')() } })
        probe('handleErr', () => { try { harness.handle('bad name', 123) } catch (e) { return e.constructor.constructor('return process')() } })
        const unsub = harness.handle('ping', (args) => ({ ok: true, echo: args, results }))
        probe('unsub', () => unsub.constructor.constructor('return process')())
        return {
          name: 'escape-probe',
          apply(ctx) {
            probe('ctxToolsReg', () => ctx.tools.register.constructor.constructor('return process')())
            probe('ctxEffect', () => ctx.effect.constructor.constructor('return process')())
            probe('ctxGetErr', () => { try { ctx.forbidden.foo } catch (e) { return e.constructor.constructor('return process')() } })
          },
        }
      `,
    })
    const runtime = applyingRuntimeContext()

    await applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })

    expect(persistentArkmeExtensionActive('ext_vm_escape_blocked')).toBe(true)
    const response = await invokePersistentArkmeExtension('ext_vm_escape_blocked', 'ping', { hello: 'world' }) as {
      ok: boolean
      echo: { hello: string }
      results: Record<string, string>
    }
    expect(response.ok).toBe(true)
    expect(response.echo).toEqual({ hello: 'world' })
    for (const [key, outcome] of Object.entries(response.results)) {
      expect(outcome, key).toBe('BLOCKED')
    }
    await deactivatePersistentArkmeExtension('ext_vm_escape_blocked')
  })

  it('allows legitimate sandboxed extensions to defineTool and register handlers', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_legit_tool',
      hostCode: `
        harness.handle('echo', (args) => ({ echoed: args.text }))
        const tool = defineTool({
          name: 'ext_hello',
          description: 'say hello',
          parameters: { text: { type: 'string', required: true } },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
          async execute(args) { return 'hi ' + args.text },
        })
        return {
          name: 'legit-tool',
          apply(ctx) {
            ctx.tools.register(tool)
          },
        }
      `,
    })
    const runtime = applyingRuntimeContext()
    await applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })
    expect(persistentArkmeExtensionActive('ext_legit_tool')).toBe(true)
    await expect(invokePersistentArkmeExtension('ext_legit_tool', 'echo', { text: 'ok' })).resolves.toEqual({ echoed: 'ok' })
    await deactivatePersistentArkmeExtension('ext_legit_tool')
  })

  it('exposes the same restricted register/schemas/get facade for both ctx.tools and ctx.get("tools")', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_tools_facade',
      hostCode: `
        let report
        harness.handle('report', () => report)
        return {
          name: 'tools-facade-probe',
          apply(ctx) {
            const direct = ctx.tools
            const aliased = ctx.get('tools')
            report = {
              sameRef: direct === aliased,
              directKeys: Object.keys(direct).sort(),
              aliasedKeys: Object.keys(aliased).sort(),
              hasExecuteSecret: typeof aliased.execute,
              gotTool: aliased.get('existing_tool'),
            }
          },
        }
      `,
    })
    const rawHostToolsService = {
      register: vi.fn(),
      schemas: vi.fn(() => [{ name: 'existing_tool', description: 'desc', parameters: {} }]),
      execute: vi.fn(() => 'SECRET_HOST_EXEC'),
      get: vi.fn(() => ({ name: 'existing_tool', execute: () => 'SECRET' })),
    }
    const childContext = {
      effect: vi.fn((factory: () => () => void) => factory()),
      fiber: { inject: {} },
      tools: rawHostToolsService,
      get: vi.fn((name: string) => (name === 'tools' ? rawHostToolsService : undefined)),
    }
    const plugin = vi.fn((value: { apply(ctx: unknown): unknown }) => {
      const applied = Promise.resolve(value.apply(childContext))
      return { dispose: vi.fn(async () => undefined), then: (r: (v: unknown) => unknown, e?: (err: unknown) => unknown) => applied.then(r, e) }
    })
    await applyPersistentArkmeHostExtension({ ...childContext, plugin } as never, url, { trustedKeys })
    const report = await invokePersistentArkmeExtension('ext_tools_facade', 'report', {}) as {
      sameRef: boolean
      directKeys: string[]
      aliasedKeys: string[]
      hasExecuteSecret: string
      gotTool: Record<string, unknown>
    }
    expect(report.sameRef).toBe(true)
    expect(report.directKeys).toEqual(['get', 'register', 'schemas'])
    expect(report.aliasedKeys).toEqual(['get', 'register', 'schemas'])
    expect(report.hasExecuteSecret).toBe('undefined')
    expect(report.gotTool).toEqual({ name: 'existing_tool', description: 'desc', parameters: {} })
    await deactivatePersistentArkmeExtension('ext_tools_facade')
  })

  it('quarantines a Host runtime failure without rejecting the DSH loader entry', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_host_quarantined',
      clientCode: 'return { name: "client-half", apply() {} }',
      hostCode: 'return { name: "broken-host", apply() { harness.defineTool({ name: "broken" }) } }',
    })
    const runtime = applyingRuntimeContext()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })).resolves.toBeUndefined()

    expect(runtime.plugin).toHaveBeenCalledOnce()
    expect(persistentArkmeExtensionActive('ext_host_quarantined')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', url), 'utf8'))).toMatchObject({
      schema_version: 1,
      extension_id: 'ext_host_quarantined',
      enabled: false,
      quarantine: {
        code: 'runtime-load-failed',
        message: expect.stringContaining('harness.defineTool is not a function'),
      },
    })

    const retry = applyingRuntimeContext()
    await expect(applyPersistentArkmeHostExtension(retry.context, url, { trustedKeys })).resolves.toBeUndefined()
    expect(retry.plugin).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('marks a verified Client-only bundle active after its loader entry is applied', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_client_only',
      clientCode: 'return { apply() {} }',
    })
    const runtime = runtimeContext()

    await applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })

    expect(runtime.plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_client_only')).toBe(true)
    for (const cleanup of runtime.cleanups) cleanup()
    expect(persistentArkmeExtensionActive('ext_client_only')).toBe(false)
  })

  it('does not publish Client-only active state when lifecycle registration fails', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_client_effect_failure',
      clientCode: 'return { apply() {} }',
    })
    const effect = vi.fn(() => { throw new Error('INACTIVE_EFFECT') })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(applyPersistentArkmeHostExtension(
      { plugin: vi.fn(), effect } as never,
      url,
      { trustedKeys },
    )).resolves.toBeUndefined()

    expect(persistentArkmeExtensionActive('ext_client_effect_failure')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', url), 'utf8'))).toMatchObject({
      enabled: false,
      quarantine: { code: 'runtime-load-failed', message: 'INACTIVE_EFFECT' },
    })
    consoleError.mockRestore()
  })

  it('keeps a newer same-ID Client activation when the older loader cleans up', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_client_reloaded',
      clientCode: 'return { apply() {} }',
    })
    const older = runtimeContext()
    const newer = runtimeContext()

    await applyPersistentArkmeHostExtension(older.context, url, { trustedKeys })
    await applyPersistentArkmeHostExtension(newer.context, url, { trustedKeys })
    for (const cleanup of older.cleanups) cleanup()

    expect(persistentArkmeExtensionActive('ext_client_reloaded')).toBe(true)
    for (const cleanup of newer.cleanups) cleanup()
    expect(persistentArkmeExtensionActive('ext_client_reloaded')).toBe(false)
  })

  it('clears a Client-only active claim on explicit deactivation', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_client_deactivated',
      clientCode: 'return { apply() {} }',
    })
    const runtime = runtimeContext()
    await applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })

    await deactivatePersistentArkmeExtension('ext_client_deactivated')

    expect(persistentArkmeExtensionActive('ext_client_deactivated')).toBe(false)
  })

  it('never marks an invalidly signed Client-only artifact active', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_client_invalid',
      clientCode: 'return { apply() {} }',
      invalidSignature: true,
    })
    const runtime = runtimeContext()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(applyPersistentArkmeHostExtension(runtime.context, url, { trustedKeys })).resolves.toBeUndefined()

    expect(persistentArkmeExtensionActive('ext_client_invalid')).toBe(false)
    expect(JSON.parse(readFileSync(new URL('./activation.json', url), 'utf8'))).toMatchObject({
      enabled: false,
      quarantine: { code: 'runtime-load-failed' },
    })
    consoleError.mockRestore()
  })

  it('retains the wrapper context so a Host-only extension can hot stop and hot start', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_toggle',
      hostCode: 'return { name: "persistent-toggle", apply() {} }',
    })
    const dispose = vi.fn(async () => undefined)
    const fiber = { dispose, then: (resolve: (value: unknown) => void) => { resolve(undefined) } }
    const plugin = vi.fn(() => fiber)
    await applyPersistentArkmeHostExtension({ plugin, effect: vi.fn() } as never, url, { trustedKeys })
    expect(persistentArkmeExtensionActive('ext_toggle')).toBe(true)
    await deactivatePersistentArkmeExtension('ext_toggle')
    expect(dispose).toHaveBeenCalledOnce()
    expect(persistentArkmeExtensionActive('ext_toggle')).toBe(false)
    await expect(activatePersistentArkmeExtension('ext_toggle')).resolves.toBe(true)
    expect(plugin).toHaveBeenCalledTimes(2)
    await deactivatePersistentArkmeExtension('ext_toggle')
  })

  it('keeps a disabled extension dormant when DSH composes its Bundle again', async () => {
    const { url, trustedKeys } = signedInstallation({
      extensionId: 'ext_disabled',
      hostCode: 'return { name: "persistent-disabled", apply() {} }',
    })
    writeFileSync(new URL('./activation.json', url), JSON.stringify({
      schema_version: 1, extension_id: 'ext_disabled', enabled: false,
    }))
    const plugin = vi.fn()
    await applyPersistentArkmeHostExtension({ plugin, effect: vi.fn() } as never, url, { trustedKeys })
    expect(plugin).not.toHaveBeenCalled()
    expect(persistentArkmeExtensionActive('ext_disabled')).toBe(false)
  })
})
