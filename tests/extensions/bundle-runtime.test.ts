import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyArkmeBundleHostExtension, invokeArkmeBundle } from '../../src/extensions/bundle-runtime.js'

const directories: string[] = []
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }) })

describe('Arkme sandboxed Bundle Host runtime', () => {
  it('mounts the packaged Cordis source through the guarded runtime without an external artifact path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-runtime-'))
    directories.push(root)
    const sourcePath = join(root, 'source.json')
    writeFileSync(sourcePath, JSON.stringify({
      format: 'arkme-cordis-source',
      formatVersion: 1,
      name: '测试 Bundle',
      description: '',
      hostCode: 'return { name: "bundle-test", apply() {} }',
    }))
    const plugin = vi.fn(async () => undefined)
    const effect = vi.fn(() => undefined)

    await applyArkmeBundleHostExtension(
      { plugin, effect } as never,
      pathToFileURL(sourcePath),
      '@arkme-generated/test-bundle',
    )

    expect(plugin).toHaveBeenCalledOnce()
    expect(effect).toHaveBeenCalledTimes(2)
  })

  it('blocks node:vm prototype-chain escapes in sandboxed Bundle Host code', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-escape-'))
    directories.push(root)
    const sourcePath = join(root, 'source.json')
    writeFileSync(sourcePath, JSON.stringify({
      format: 'arkme-cordis-source',
      formatVersion: 1,
      name: '逃逸测试',
      description: '',
      hostCode: `
        const outcomes = {}
        const attempt = (key, fn) => {
          try {
            const p = fn()
            outcomes[key] = p && p.versions ? 'ESCAPED' : 'unexpected'
          } catch {
            outcomes[key] = 'BLOCKED'
          }
        }
        attempt('handle', () => harness.handle.constructor.constructor('return process')())
        attempt('defineTool', () => defineTool.constructor.constructor('return process')())
        attempt('consoleLog', () => console.log.constructor.constructor('return process')())
        attempt('thrown', () => { try { fetch('https://example.com') } catch (e) { return e.constructor.constructor('return process')() } })
        harness.handle('probe', () => outcomes)
        return { name: 'escape-bundle', apply() {} }
      `,
    }))
    const plugin = vi.fn(async (value: { apply(ctx: unknown): unknown }) => {
      await value.apply({ fiber: { inject: {} }, get: vi.fn(() => undefined), effect: vi.fn() })
    })
    await applyArkmeBundleHostExtension(
      { plugin, effect: vi.fn() } as never,
      pathToFileURL(sourcePath),
      '@arkme-generated/escape-bundle',
    )
    const outcomes = await invokeArkmeBundle('@arkme-generated/escape-bundle', 'probe', {}) as Record<string, string>
    expect(outcomes).toEqual({
      handle: 'BLOCKED',
      defineTool: 'BLOCKED',
      consoleLog: 'BLOCKED',
      thrown: 'BLOCKED',
    })
  })

  it('returns the same restricted tools facade for ctx.tools and ctx.get("tools")', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arkme-bundle-tools-facade-'))
    directories.push(root)
    const sourcePath = join(root, 'source.json')
    writeFileSync(sourcePath, JSON.stringify({
      format: 'arkme-cordis-source',
      formatVersion: 1,
      name: '工具门面测试',
      description: '',
      hostCode: `
        let info
        harness.handle('info', () => info)
        return {
          name: 'bundle-tools-facade',
          apply(ctx) {
            info = {
              same: ctx.tools === ctx.get('tools'),
              keys: Object.keys(ctx.get('tools')).sort(),
              hasExec: typeof ctx.get('tools').execute,
              got: ctx.get('tools').get('sample'),
            }
          },
        }
      `,
    }))
    const rawTools = {
      register: vi.fn(),
      schemas: vi.fn(() => [{ name: 'sample', description: 'ok', parameters: {} }]),
      execute: vi.fn(() => 'FORBIDDEN'),
    }
    const plugin = vi.fn((value: { apply(ctx: unknown): unknown }) => {
      const applied = Promise.resolve(value.apply({
        fiber: { inject: {} },
        tools: rawTools,
        get: vi.fn((name: string) => (name === 'tools' ? rawTools : undefined)),
        effect: vi.fn(),
      }))
      return { dispose: vi.fn(async () => undefined), then: (r: (v: unknown) => unknown, e?: (err: unknown) => unknown) => applied.then(r, e) }
    })
    await applyArkmeBundleHostExtension({ plugin, effect: vi.fn() } as never, pathToFileURL(sourcePath), '@arkme-generated/tools-facade')
    await expect(invokeArkmeBundle('@arkme-generated/tools-facade', 'info', {})).resolves.toEqual({
      same: true,
      keys: ['get', 'register', 'schemas'],
      hasExec: 'undefined',
      got: { name: 'sample', description: 'ok', parameters: {} },
    })
  })
})
