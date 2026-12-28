import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sha = async path => createHash('sha256').update(await readFile(join(root, path))).digest('hex')

async function collectDesktopCallSources(dir, prefix = 'tools/desktop-call/src') {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const rel = posix.join(prefix, entry.name)
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectDesktopCallSources(full, rel))
    } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
      files.push(rel)
    }
  }
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

execFileSync('npm', ['run', 'build'], { cwd: join(root, 'tools/desktop-call'), stdio: 'inherit' })
const path = join(root, 'assets/desktop_call/manifest.json')
const manifest = JSON.parse(await readFile(path, 'utf8'))
const sourceFiles = await collectDesktopCallSources(join(root, 'tools/desktop-call/src'))
const localSources = {}
for (const file of sourceFiles) {
  localSources[file] = await sha(file)
}
const combinedHash = createHash('sha256')
  .update(sourceFiles.map(file => `${file}:${localSources[file]}`).join('\n') + '\n')
  .digest('hex')

manifest.bundleSha256 = await sha('assets/desktop_call/bundle.js')
manifest.localSource = 'tools/desktop-call/src/index.js'
manifest.localSources = localSources
manifest.localSourceSha256 = combinedHash
manifest.imBridgeSha256 = localSources['tools/desktop-call/src/im-bridge.js'] ?? await sha('tools/desktop-call/src/im-bridge.js')
manifest.buildLockSha256 = await sha('tools/desktop-call/package-lock.json')
await writeFile(path, JSON.stringify(manifest, null, 2) + '\n')
const htmlPath = join(root, 'assets/desktop_call/index.html')
const html = await readFile(htmlPath, 'utf8')
await writeFile(htmlPath, html.replace(/bundle\.js\?v=[a-f0-9]+/g, `bundle.js?v=${manifest.bundleSha256}`))
