import { readFileSync } from 'node:fs'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { evaluateSandboxedHost } from './host-vm-sandbox.js'

interface ArkmeCordisSource {
  format: 'arkme-cordis-source'
  formatVersion: 1
  name: string
  description: string
  hostCode?: string
  clientCode?: string
}

type BundleHandler = (args: unknown) => unknown | Promise<unknown>
const bundleHandlers = new Map<string, Map<string, BundleHandler>>()
const bundleFibers = new Map<string, Fiber>()

function readSource(url: URL): ArkmeCordisSource {
  const value = JSON.parse(readFileSync(url, 'utf8')) as Partial<ArkmeCordisSource>
  if (value.format !== 'arkme-cordis-source' || value.formatVersion !== 1
    || typeof value.name !== 'string' || typeof value.description !== 'string'
    || (value.hostCode !== undefined && typeof value.hostCode !== 'string')
    || (value.clientCode !== undefined && typeof value.clientCode !== 'string')) {
    throw new Error('Arkme Bundle source descriptor is invalid')
  }
  return value as ArkmeCordisSource
}

function safePackageName(value: string): string {
  const normalized = value.trim()
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(normalized)) {
    throw new Error('Arkme Bundle package name is invalid')
  }
  return normalized
}

function jsonValue(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value)) as unknown
}

export async function applyArkmeBundleHostExtension(ctx: Context, sourceUrl: URL, packageNameValue: string): Promise<void> {
  const packageName = safePackageName(packageNameValue)
  const source = readSource(sourceUrl)
  if (source.hostCode === undefined) return
  const handlers = new Map<string, BundleHandler>()
  bundleHandlers.set(packageName, handlers)
  const handle = (methodValue: unknown, fnValue: unknown): (() => void) => {
    const method = typeof methodValue === 'string' ? methodValue.trim() : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(method) || typeof fnValue !== 'function') {
      throw new Error('harness.handle(method, fn) received invalid arguments')
    }
    const fn = fnValue as BundleHandler
    handlers.set(method, fn)
    return () => { if (handlers.get(method) === fn) handlers.delete(method) }
  }
  ctx.effect(() => () => {
    if (bundleHandlers.get(packageName) === handlers) bundleHandlers.delete(packageName)
  }, `arkme-bundle:${packageName}:handlers`)
  const { plugin } = await evaluateSandboxedHost({
    code: source.hostCode,
    contextName: `arkme-bundle:${packageName}`,
    scopeLabel: 'Arkme Bundle',
    unavailableLabel: 'Arkme sandboxed Bundles',
    consolePrefix: `[arkme-bundle:${packageName}]`,
    filename: `arkme-bundle:${packageName}:host.js`,
    handle,
    serviceNotInjectedMessage: name => `service "${name}" is not injected by this Bundle`,
    readOnlyMessage: 'Arkme Bundle ctx is read-only',
  })
  const fiber = ctx.plugin(plugin)
  await fiber
  bundleFibers.set(packageName, fiber)
  ctx.effect(() => () => {
    if (bundleFibers.get(packageName) === fiber) bundleFibers.delete(packageName)
  }, `arkme-bundle:${packageName}:active-state`)
}

export function arkmeBundleActive(packageName: string): boolean {
  return bundleFibers.has(packageName)
}

export async function deactivateArkmeBundle(packageName: string): Promise<void> {
  const fiber = bundleFibers.get(packageName)
  if (fiber === undefined) return
  bundleFibers.delete(packageName)
  await fiber.dispose()
}

export async function invokeArkmeBundle(packageName: string, method: string, args: unknown): Promise<unknown> {
  const handler = bundleHandlers.get(packageName)?.get(method)
  if (handler === undefined) throw new Error('Arkme Bundle handler is unavailable')
  return jsonValue(await handler(jsonValue(args)))
}
