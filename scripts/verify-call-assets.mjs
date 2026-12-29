import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = join(repoRoot, 'assets', 'desktop_call')
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))

async function shaFile(absPath) {
  return createHash('sha256').update(await readFile(absPath)).digest('hex')
}

async function verify(name, expected) {
  const value = await shaFile(join(root, name))
  if (value !== expected) throw new Error(`${name} checksum mismatch: expected ${expected}, got ${value}`)
}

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

await verify('bundle.js', manifest.bundleSha256)
if (manifest.localSources && typeof manifest.localSources === 'object') {
  const actualFiles = await collectDesktopCallSources(join(repoRoot, 'tools/desktop-call/src'))
  const expectedFiles = Object.keys(manifest.localSources).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (actualFiles.join('\n') !== expectedFiles.join('\n')) {
    throw new Error(`desktop call source manifest mismatch: expected [${expectedFiles.join(', ')}], got [${actualFiles.join(', ')}]`)
  }
  const digestLines = []
  for (const file of actualFiles) {
    const actualHash = await shaFile(join(repoRoot, file))
    if (actualHash !== manifest.localSources[file]) {
      throw new Error(`${file} checksum mismatch: expected ${manifest.localSources[file]}, got ${actualHash}`)
    }
    digestLines.push(`${file}:${actualHash}`)
  }
  const combinedHash = createHash('sha256').update(digestLines.join('\n') + '\n').digest('hex')
  if (combinedHash !== manifest.localSourceSha256) {
    throw new Error(`localSourceSha256 combined checksum mismatch: expected ${manifest.localSourceSha256}, got ${combinedHash}`)
  }
} else {
  await verify('../../' + manifest.localSource, manifest.localSourceSha256)
}
await verify('../../tools/desktop-call/src/im-bridge.js', manifest.imBridgeSha256)
await verify('../../tools/desktop-call/package-lock.json', manifest.buildLockSha256)
await verify('call-linear-strong.svg', manifest.iconSha256)
if (manifest.outgoingOnly !== false || manifest.supportsIncoming !== true) throw new Error('desktop call assets must support incoming invitations')
console.log('desktop call assets verified')
