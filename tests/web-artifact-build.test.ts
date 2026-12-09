import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { buildWebArtifact, createWebArchive, webArtifactRequiredEntries } from '../scripts/build-web-artifact.mjs'

const execFileAsync = promisify(execFile)
const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

describe('web artifact build', () => {
  it('packs a deterministic tar.gz without node_modules or lib/types and writes metadata + SHA256SUMS', async () => {
    const project = await makeTempDir('arkme-web-src-')
    const out = await makeTempDir('arkme-web-out-')

    await mkdir(join(project, 'lib/standalone-chunks'), { recursive: true })
    await mkdir(join(project, 'lib/types'), { recursive: true })
    await mkdir(join(project, 'assets/desktop_call'), { recursive: true })
    await mkdir(join(project, 'assets/windows'), { recursive: true })
    await mkdir(join(project, 'scripts'), { recursive: true })
    await mkdir(join(project, 'node_modules/some-pkg'), { recursive: true })

    await writeFile(join(project, 'package.json'), JSON.stringify({ name: '@senguoyun/dsh-arkme', version: '3.0.82' }))
    await writeFile(join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    await writeFile(join(project, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    await writeFile(join(project, 'cordis.patch.yml'), 'plugins: {}\n')
    await writeFile(join(project, 'Dockerfile.web.artifact'), 'FROM node:24-bookworm-slim\n')
    await writeFile(join(project, 'scripts/prepare-build.mjs'), 'process.exit(0)\n')
    await writeFile(join(project, 'lib/standalone-core.js'), 'export function startArkmeStandaloneCore() {}\n')
    await writeFile(join(project, 'lib/standalone-shell.js'), 'console.log("shell")\n')
    await writeFile(join(project, 'lib/standalone-chunks/chunk-abc.js'), 'export const x = 1\n')
    await writeFile(join(project, 'lib/types/index.d.ts'), 'export {}\n')
    await writeFile(join(project, 'assets/desktop_call/index.html'), '<html></html>\n')
    await writeFile(join(project, 'assets/windows/arkme-credential-helper.exe'), 'win-exe')
    await writeFile(join(project, 'node_modules/some-pkg/index.js'), 'module.exports = {}\n')

    const result = await buildWebArtifact({ cwd: project, outputDirectory: out })
    expect(result.metadata.component).toBe('arkme-web')
    expect(result.metadata.version).toBe('3.0.82')
    expect(result.metadata.file).toBe('arkme-web-3.0.82.tar.gz')
    expect(result.metadata.requiredEntries).toEqual(webArtifactRequiredEntries)

    const archiveBytes = await readFile(result.artifactPath)
    expect(createHash('sha256').update(archiveBytes).digest('hex')).toBe(result.metadata.sha256)
    expect(archiveBytes.length).toBe(result.metadata.size)

    const { stdout } = await execFileAsync('tar', ['-tzf', result.artifactPath], { encoding: 'utf8' })
    const entries = stdout.trim().split('\n').filter(Boolean)
    expect(entries).toContain('package.json')
    expect(entries).toContain('pnpm-lock.yaml')
    expect(entries).toContain('pnpm-workspace.yaml')
    expect(entries).toContain('cordis.patch.yml')
    expect(entries).toContain('Dockerfile.web.artifact')
    expect(entries).toContain('scripts/prepare-build.mjs')
    expect(entries).toContain('lib/standalone-core.js')
    expect(entries).toContain('lib/standalone-shell.js')
    expect(entries).toContain('lib/standalone-chunks/chunk-abc.js')
    expect(entries).toContain('assets/desktop_call/index.html')
    expect(entries.some(entry => entry.startsWith('node_modules'))).toBe(false)
    expect(entries.some(entry => entry.startsWith('lib/types'))).toBe(false)
    expect(entries.some(entry => entry.startsWith('assets/windows'))).toBe(false)

    const metadataText = JSON.parse(await readFile(join(out, 'web-artifact-metadata.json'), 'utf8'))
    expect(metadataText).toEqual(result.metadata)
    const checksums = await readFile(join(out, 'SHA256SUMS'), 'utf8')
    expect(checksums.trim()).toBe(`${result.metadata.sha256}  arkme-web-3.0.82.tar.gz`)
  })

  it('rejects missing required web entrypoints and symbolic links', async () => {
    const incomplete = await makeTempDir('arkme-web-incomplete-')
    const out = await makeTempDir('arkme-web-incomplete-out-')
    await mkdir(join(incomplete, 'lib'), { recursive: true })
    await writeFile(join(incomplete, 'package.json'), JSON.stringify({ name: '@senguoyun/dsh-arkme', version: '3.0.82' }))
    await writeFile(join(incomplete, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    await writeFile(join(incomplete, 'cordis.patch.yml'), 'plugins: {}\n')
    await writeFile(join(incomplete, 'lib/standalone-core.js'), 'export {}\n')

    await expect(buildWebArtifact({ cwd: incomplete, outputDirectory: out }))
      .rejects.toThrow('required web archive entry is missing: lib/standalone-shell.js')

    const withSymlink = await makeTempDir('arkme-web-symlink-')
    await mkdir(join(withSymlink, 'lib'), { recursive: true })
    await writeFile(join(withSymlink, 'package.json'), JSON.stringify({ name: '@senguoyun/dsh-arkme', version: '3.0.82' }))
    await writeFile(join(withSymlink, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    await writeFile(join(withSymlink, 'cordis.patch.yml'), 'plugins: {}\n')
    await writeFile(join(withSymlink, 'lib/standalone-core.js'), 'export {}\n')
    await writeFile(join(withSymlink, 'lib/standalone-shell.js'), 'console.log(1)\n')
    await symlink(join(withSymlink, 'package.json'), join(withSymlink, 'link.json'))

    await expect(createWebArchive({ stagingDirectory: withSymlink, outputDirectory: out }))
      .rejects.toThrow('web artifact must not contain a symbolic link: link.json')
  })

  it('prunes devDependencies from staged package.json and pnpm-lock.yaml without modifying source files', async () => {
    const project = await makeTempDir('arkme-web-prune-src-')
    const out = await makeTempDir('arkme-web-prune-out-')
    const extract = await makeTempDir('arkme-web-prune-extract-')

    await mkdir(join(project, 'lib'), { recursive: true })
    const originalManifest = {
      name: '@senguoyun/dsh-arkme',
      version: '3.0.99',
      type: 'module',
      dependencies: {},
      devDependencies: {
        '@rolldown/binding-fake': '1.0.0',
      },
    }
    const originalLockfile = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    devDependencies:',
      '      \'@rolldown/binding-fake\':',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      'packages:',
      '  \'@rolldown/binding-fake@1.0.0\':',
      '    resolution: {integrity: sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==}',
      'snapshots:',
      '  \'@rolldown/binding-fake@1.0.0\': {}',
      '',
    ].join('\n')

    await writeFile(join(project, 'package.json'), `${JSON.stringify(originalManifest, null, 2)}\n`)
    await writeFile(join(project, 'pnpm-lock.yaml'), originalLockfile)
    await writeFile(join(project, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    await writeFile(join(project, 'cordis.patch.yml'), 'plugins: {}\n')
    await writeFile(join(project, 'lib/standalone-core.js'), 'export function startArkmeStandaloneCore() {}\n')
    await writeFile(join(project, 'lib/standalone-shell.js'), 'console.log("shell")\n')

    const result = await buildWebArtifact({ cwd: project, outputDirectory: out })

    // Source files in repository root must remain untouched.
    const sourceManifestAfter = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'))
    expect(sourceManifestAfter.devDependencies).toEqual(originalManifest.devDependencies)
    expect(await readFile(join(project, 'pnpm-lock.yaml'), 'utf8')).toBe(originalLockfile)

    // Archived package.json and pnpm-lock.yaml must contain no devDependencies or rolldown entries.
    await execFileAsync('tar', ['-xzf', result.artifactPath, '-C', extract])
    const archivedManifest = JSON.parse(await readFile(join(extract, 'package.json'), 'utf8'))
    expect(archivedManifest.name).toBe('@senguoyun/dsh-arkme')
    expect(archivedManifest.version).toBe('3.0.99')
    expect(archivedManifest.dependencies).toEqual({})
    expect(archivedManifest.devDependencies).toBeUndefined()

    const archivedLockfile = await readFile(join(extract, 'pnpm-lock.yaml'), 'utf8')
    expect(archivedLockfile).not.toContain('@rolldown/binding-fake')
    expect(archivedLockfile).not.toContain('devDependencies')
  })

  it('derives deterministic content-based tar mtime so same-size shell hash swaps are never skipped by rsync -a', async () => {
    const project = await makeTempDir('arkme-web-mtime-src-')
    const out1 = await makeTempDir('arkme-web-mtime-out1-')
    const out2 = await makeTempDir('arkme-web-mtime-out2-')
    const out3 = await makeTempDir('arkme-web-mtime-out3-')
    const extract1 = await makeTempDir('arkme-web-mtime-ext1-')
    const extract3 = await makeTempDir('arkme-web-mtime-ext3-')

    await mkdir(join(project, 'lib'), { recursive: true })
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: '@senguoyun/dsh-arkme', version: '3.0.105' }))
    await writeFile(join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    await writeFile(join(project, 'cordis.patch.yml'), 'plugins: {}\n')
    await writeFile(join(project, 'lib/standalone-core.js'), 'export function startArkmeStandaloneCore() {}\n')
    await writeFile(join(project, 'lib/standalone-shell.js'), 'import "./standalone-chunks/app-AAAAAAAA.js";\n')

    const first = await buildWebArtifact({ cwd: project, outputDirectory: out1 })
    // Touch filesystem mtime without changing content -> archive stays bit-identical.
    await utimes(join(project, 'lib/standalone-shell.js'), new Date('2025-01-01T00:00:00Z'), new Date('2025-01-01T00:00:00Z'))
    const second = await buildWebArtifact({ cwd: project, outputDirectory: out2 })
    expect(second.metadata.sha256).toBe(first.metadata.sha256)

    // Same byte length, swapped 8-char chunk hash -> extracted tar mtime must change!
    await writeFile(join(project, 'lib/standalone-shell.js'), 'import "./standalone-chunks/app-BBBBBBBB.js";\n')
    const third = await buildWebArtifact({ cwd: project, outputDirectory: out3 })
    await execFileAsync('tar', ['-xzf', first.artifactPath, '-C', extract1])
    await execFileAsync('tar', ['-xzf', third.artifactPath, '-C', extract3])

    const stat1 = await stat(join(extract1, 'lib/standalone-shell.js'))
    const stat3 = await stat(join(extract3, 'lib/standalone-shell.js'))
    expect(stat1.size).toBe(stat3.size)
    expect(stat1.mtimeMs).not.toBe(stat3.mtimeMs)
  })
})
