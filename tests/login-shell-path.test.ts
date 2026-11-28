import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  discoverCommonToolchainDirs,
  hydrateDshProcessPath,
  mergeLoginShellPath,
} from '../src/login-shell-path.js'

describe('DSH login-shell PATH hydration', () => {
  it('places user toolchain dirs ahead of system dirs and moves bundled harness .bin to fallback end', () => {
    const bundled = '/Users/dev/Library/Application Support/Arkme Harness/runtime-manager/electron-v1/releases/r1/harness/node_modules/.bin'
    const merged = mergeLoginShellPath({
      currentPath: `${bundled}:${bundled}:/usr/bin:/bin:/usr/sbin:/sbin`,
      loginShellPath: '/Users/dev/.local/toolchains/node-current/bin:/opt/homebrew/bin:/usr/bin:/bin',
      fallbackDirs: ['/usr/local/bin'],
      delimiter: ':',
    })
    const parts = merged.split(':')
    expect(parts.indexOf('/Users/dev/.local/toolchains/node-current/bin')).toBe(0)
    expect(parts.indexOf('/opt/homebrew/bin')).toBe(1)
    expect(parts.indexOf('/usr/local/bin')).toBe(2)
    expect(parts.indexOf('/usr/bin')).toBeGreaterThan(parts.indexOf('/usr/local/bin'))
    expect(parts.at(-1)).toBe(bundled)
    // Deduplicated
    expect(parts.filter((p) => p === bundled)).toHaveLength(1)
  })

  it('hydrates process env PATH using probed login shell and falls back cleanly on probe failure', async () => {
    const env: NodeJS.ProcessEnv = {
      HOME: '/Users/dev',
      SHELL: '/bin/zsh',
      PATH: '/Users/dev/Library/Application Support/Arkme Harness/r1/harness/node_modules/.bin:/usr/bin:/bin',
    }
    const result = await hydrateDshProcessPath({
      platform: 'darwin',
      env,
      homeDir: '/Users/dev',
      probeShellImpl: async () => undefined,
      existsSyncImpl: (p) => p === '/Users/dev/.local/toolchains/node-current/bin' || p === '/opt/homebrew/bin',
      readdirSyncImpl: () => [],
    })
    expect(result).toBe(env.PATH)
    expect(env.PATH).toContain('/Users/dev/.local/toolchains/node-current/bin')
    expect(env.PATH).toContain('/opt/homebrew/bin')
    expect(env.PATH!.indexOf('/Users/dev/.local/toolchains/node-current/bin'))
      .toBeLessThan(env.PATH!.indexOf('/harness/node_modules/.bin'))
  })

  it('discovers newest nvm node bin when present on disk', () => {
    const dirs = discoverCommonToolchainDirs(
      '/Users/dev',
      'darwin',
      (p) => p === '/Users/dev/.nvm/versions/node' || p === '/Users/dev/.nvm/versions/node/v22.12.0/bin',
      () => ['v18.20.0', 'v22.12.0', 'v20.11.0'],
    )
    expect(dirs[0]).toBe('/Users/dev/.nvm/versions/node/v22.12.0/bin')
  })

  it('never runs in standalone-core so desktop cold start stays decoupled from DSH', () => {
    const standaloneSource = readFileSync(path.resolve('src/standalone-core.ts'), 'utf8')
    expect(standaloneSource).not.toContain('login-shell-path')
    expect(standaloneSource).not.toContain('hydrateDshProcessPath')
  })
})
