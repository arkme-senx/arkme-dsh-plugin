#!/usr/bin/env node
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsdown'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = path.join(rootDir, 'packages', 'jotmo-miniapp')
const distDir = path.join(pkgDir, 'dist')

rmSync(distDir, { recursive: true, force: true })
mkdirSync(distDir, { recursive: true })

await build({
  config: false,
  entry: {
    cli: path.join(rootDir, 'src', 'miniapps', 'cli.ts'),
    index: path.join(rootDir, 'src', 'miniapps', 'external-index.ts'),
  },
  outDir: distDir,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  fixedExtension: true,
  dts: true,
  clean: false,
  deps: {
    alwaysBundle: ['semver'],
  },
  outputOptions: {
    banner: (chunk) => (chunk.name === 'cli' ? '#!/usr/bin/env node\n' : ''),
  },
})

chmodSync(path.join(distDir, 'cli.mjs'), 0o755)
copyFileSync(
  path.join(rootDir, 'src', 'miniapps', 'sdk-types.generated.d.ts'),
  path.join(distDir, 'sdk.d.ts'),
)

const built = await import(path.join(distDir, 'index.mjs'))
writeFileSync(path.join(pkgDir, 'SKILL.md'), built.EXTERNAL_AGENT_MINIAPP_SKILL_MD, 'utf8')

console.log(`Built @senguoyun/jotmo-miniapp into ${pkgDir}`)
