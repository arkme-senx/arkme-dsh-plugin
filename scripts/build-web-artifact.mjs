import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createGzip } from 'node:zlib'

const execFileAsync = promisify(execFile)

export const webArtifactRequiredEntries = [
  'package.json',
  'pnpm-lock.yaml',
  'cordis.patch.yml',
  'lib/standalone-core.js',
  'lib/standalone-shell.js',
]

const webArtifactTopLevelFiles = [
  { path: 'package.json', required: true },
  { path: 'pnpm-lock.yaml', required: true },
  { path: 'pnpm-workspace.yaml', required: false },
  { path: 'cordis.patch.yml', required: true },
  { path: 'Dockerfile.web.artifact', required: false },
  { path: 'scripts/prepare-build.mjs', required: false },
]

const webArtifactAssetSubpaths = [
  'assets/desktop_call',
  'assets/licenses',
]

function validatePackageManifest(manifest) {
  if (manifest?.name !== '@senguoyun/dsh-arkme') {
    throw new Error('Arkme web artifact package name must be @senguoyun/dsh-arkme')
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('Arkme web artifact package version is missing')
  }
  return { name: manifest.name, version: manifest.version }
}

function validateArchivePath(rawName) {
  const name = rawName.endsWith('/') ? rawName.slice(0, -1) : rawName
  if (name === '' || name.includes('\\') || name.startsWith('/')) {
    throw new Error(`unsafe archive path: ${rawName}`)
  }
  const clean = posix.normalize(name)
  if (clean !== name || clean === '.' || clean === '..' || clean.startsWith('../')) {
    throw new Error(`archive path traversal entry: ${rawName}`)
  }
  return name
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  await new Promise((resolvePromise, reject) => {
    const input = createReadStream(filePath)
    input.on('data', chunk => hash.update(chunk))
    input.on('error', reject)
    input.on('end', resolvePromise)
  })
  return hash.digest('hex')
}

function writeTarString(header, offset, length, value) {
  const encoded = Buffer.from(value)
  if (encoded.length > length) throw new Error(`ustar field is too long: ${value}`)
  encoded.copy(header, offset)
}

function writeTarOctal(header, offset, length, value) {
  const encoded = value.toString(8).padStart(length - 1, '0')
  if (encoded.length >= length) throw new Error(`ustar numeric field is too large: ${value}`)
  writeTarString(header, offset, length, `${encoded}\0`)
}

function splitUstarPath(rawName) {
  const directory = rawName.endsWith('/')
  const name = directory ? rawName.slice(0, -1) : rawName
  if (Buffer.byteLength(name) <= 100) return { name: directory ? `${name}/` : name, prefix: '' }
  for (let index = name.lastIndexOf('/'); index > 0; index = name.lastIndexOf('/', index - 1)) {
    const prefix = name.slice(0, index)
    const suffix = directory ? `${name.slice(index + 1)}/` : name.slice(index + 1)
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(suffix) <= 100) {
      return { name: suffix, prefix }
    }
  }
  throw new Error(`archive path cannot be encoded in ustar header: ${rawName}`)
}

const DETERMINISTIC_MTIME_BASE_SECONDS = 1_577_836_800 // 2020-01-01T00:00:00Z
// Span up to 2038-01-19 (signed 32-bit Unix timestamp safe across all OS/FS, ~5.7e8 distinct values).
const DETERMINISTIC_MTIME_SPAN_SECONDS = 569_646_847

/**
 * Derive a deterministic tar mtime from file content so identical sources remain bit-reproducible
 * while same-size content changes (e.g. swapped chunk hashes in lib/standalone-shell.js) almost
 * certainly get a different mtime and avoid being skipped by `rsync -a` without `--checksum`.
 * (Defense-in-depth alongside passing `--checksum` in downstream rsync pipelines.)
 */
function deterministicContentMtime(fileBytes) {
  const digest = createHash('sha256').update(fileBytes).digest()
  return DETERMINISTIC_MTIME_BASE_SECONDS + (digest.readUInt32BE(0) % DETERMINISTIC_MTIME_SPAN_SECONDS)
}

function ustarHeader({ name, mode, size, typeflag, mtime = DETERMINISTIC_MTIME_BASE_SECONDS }) {
  const header = Buffer.alloc(512, 0)
  const split = splitUstarPath(name)
  writeTarString(header, 0, 100, split.name)
  writeTarOctal(header, 100, 8, mode)
  writeTarOctal(header, 108, 8, 0)
  writeTarOctal(header, 116, 8, 0)
  writeTarOctal(header, 124, 12, size)
  writeTarOctal(header, 136, 12, mtime)
  header.fill(0x20, 148, 156)
  header[156] = typeflag.charCodeAt(0)
  writeTarString(header, 257, 6, 'ustar\0')
  writeTarString(header, 263, 2, '00')
  writeTarOctal(header, 329, 8, 0)
  writeTarOctal(header, 337, 8, 0)
  if (split.prefix !== '') writeTarString(header, 345, 155, split.prefix)
  let checksum = 0
  for (let index = 0; index < header.length; index += 1) checksum += header[index]
  writeTarString(header, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `)
  return header
}

async function collectEntries(rootDirectory) {
  const entries = []
  let unpackedSize = 0
  const files = new Set()

  async function visit(directory, prefix = '') {
    const children = (await readdir(directory, { withFileTypes: true }))
      .sort((left, right) => left.name.localeCompare(right.name))
    for (const child of children) {
      const relativePath = prefix === '' ? child.name : `${prefix}/${child.name}`
      validateArchivePath(relativePath)
      if (relativePath === 'node_modules' || relativePath.startsWith('node_modules/')) {
        throw new Error(`web artifact must not contain node_modules: ${relativePath}`)
      }
      const absolutePath = join(directory, child.name)
      const info = await lstat(absolutePath)
      if (info.isSymbolicLink()) {
        throw new Error(`web artifact must not contain a symbolic link: ${relativePath}`)
      }
      if (info.isDirectory()) {
        entries.push({ type: 'dir', relativePath: `${relativePath}/`, mode: 0o755, size: 0 })
        await visit(absolutePath, relativePath)
      } else if (info.isFile()) {
        files.add(relativePath)
        unpackedSize += info.size
        entries.push({
          type: 'file',
          relativePath,
          absolutePath,
          mode: (info.mode & 0o111) ? 0o755 : 0o644,
          size: info.size,
        })
      } else {
        throw new Error(`web artifact entry must be a regular file or directory: ${relativePath}`)
      }
    }
  }

  await visit(rootDirectory)
  for (const required of webArtifactRequiredEntries) {
    if (!files.has(required)) throw new Error(`required web archive entry is missing: ${required}`)
  }
  return { entries, unpackedSize }
}

async function writeDeterministicTar(entries, tarPath) {
  const handle = await open(tarPath, 'w')
  try {
    for (const entry of entries) {
      if (entry.type === 'dir') {
        await handle.write(ustarHeader({ name: entry.relativePath, mode: entry.mode, size: 0, typeflag: '5' }))
        continue
      }
      const fileBytes = await readFile(entry.absolutePath)
      if (fileBytes.length !== entry.size) {
        throw new Error(`archive entry size changed while packing: ${entry.relativePath}`)
      }
      await handle.write(ustarHeader({
        name: entry.relativePath,
        mode: entry.mode,
        size: entry.size,
        typeflag: '0',
        mtime: deterministicContentMtime(fileBytes),
      }))
      if (fileBytes.length > 0) await handle.write(fileBytes)
      const remainder = fileBytes.length % 512
      if (remainder !== 0) await handle.write(Buffer.alloc(512 - remainder, 0))
    }
    await handle.write(Buffer.alloc(1024, 0))
  } finally {
    await handle.close()
  }
}

async function copyIfPresent(source, destination) {
  try {
    await lstat(source)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return false
    throw error
  }
  await mkdir(posix.dirname(destination), { recursive: true }).catch(async () => {
    await mkdir(resolve(destination, '..'), { recursive: true })
  })
  await cp(source, destination, { recursive: true, dereference: false })
  return true
}

async function copyLibWithoutTypes(sourceLib, destinationLib) {
  await mkdir(destinationLib, { recursive: true })
  const children = await readdir(sourceLib, { withFileTypes: true })
  for (const child of children) {
    if (child.name === 'types') continue
    const sourcePath = join(sourceLib, child.name)
    const destinationPath = join(destinationLib, child.name)
    await cp(sourcePath, destinationPath, { recursive: true, dereference: false })
  }
}

export async function createWebArchive({ stagingDirectory, outputDirectory }) {
  const canonicalStaging = resolve(stagingDirectory)
  const canonicalOutput = resolve(outputDirectory)
  const manifest = validatePackageManifest(JSON.parse(await readFile(join(canonicalStaging, 'package.json'), 'utf8')))
  const { entries, unpackedSize } = await collectEntries(canonicalStaging)
  const artifactName = `arkme-web-${manifest.version}.tar.gz`

  await mkdir(canonicalOutput, { recursive: true })
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'arkme-web-pack-'))
  try {
    const tarPath = join(temporaryDirectory, `arkme-web-${manifest.version}.tar`)
    const temporaryArtifactPath = join(temporaryDirectory, artifactName)
    await writeDeterministicTar(entries, tarPath)
    await pipeline(
      createReadStream(tarPath),
      createGzip({ level: 9 }),
      createWriteStream(temporaryArtifactPath),
    )

    const artifactStat = await stat(temporaryArtifactPath)
    const sha256 = await sha256File(temporaryArtifactPath)
    const metadata = {
      schemaVersion: 1,
      component: 'arkme-web',
      name: manifest.name,
      version: manifest.version,
      file: artifactName,
      sha256,
      size: artifactStat.size,
      unpackedSize,
      requiredEntries: webArtifactRequiredEntries,
    }

    const temporaryMetadataPath = join(temporaryDirectory, 'web-artifact-metadata.json')
    const temporaryChecksumsPath = join(temporaryDirectory, 'SHA256SUMS')
    await writeFile(temporaryMetadataPath, `${JSON.stringify(metadata, null, 2)}\n`)
    await writeFile(temporaryChecksumsPath, `${sha256}  ${artifactName}\n`)

    const artifactPath = join(canonicalOutput, artifactName)
    await rename(temporaryArtifactPath, artifactPath)
    await rename(temporaryMetadataPath, join(canonicalOutput, 'web-artifact-metadata.json'))
    await rename(temporaryChecksumsPath, join(canonicalOutput, 'SHA256SUMS'))
    return { artifactPath, metadata }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
}

export function parseWebArtifactArgs(args, cwd = process.cwd()) {
  let outputDirectory = resolve(cwd, 'dist/web-artifacts')
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument !== '--output-dir') throw new Error(`unknown argument: ${argument}`)
    const value = args[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error('--output-dir requires a path')
    outputDirectory = resolve(cwd, value)
    index += 1
  }
  return { outputDirectory }
}

export function resolvePnpmInvocation(args, env = process.env) {
  const npmExecPath = env.npm_execpath
  if (typeof npmExecPath === 'string' && /(?:^|[\\/])pnpm(?:\.[cm]?js)?$/i.test(npmExecPath)) {
    return { command: process.execPath, args: [npmExecPath, ...args] }
  }
  return { command: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args }
}

export async function pruneStagingToProdOnly(stagingDirectory, { env = process.env } = {}) {
  const manifestPath = join(stagingDirectory, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const devDeps = manifest?.devDependencies
  if (!devDeps || typeof devDeps !== 'object' || Object.keys(devDeps).length === 0) {
    return { pruned: false, removedDevDependencyCount: 0 }
  }

  const removedDevDependencyCount = Object.keys(devDeps).length
  const prodManifest = { ...manifest }
  delete prodManifest.devDependencies
  await writeFile(manifestPath, `${JSON.stringify(prodManifest, null, 2)}\n`)

  const invocation = resolvePnpmInvocation(
    [
      'install',
      '--lockfile-only',
      '--offline',
      '--ignore-scripts',
      '--config.trustLockfile=true',
      '--config.minimumReleaseAge=0',
    ],
    env,
  )
  await execFileAsync(invocation.command, invocation.args, {
    cwd: stagingDirectory,
    env: {
      ...env,
      ARKME_SKIP_PREPARE_BUILD: 'true',
    },
    maxBuffer: 10 * 1024 * 1024,
  })
  // Ensure pnpm --lockfile-only never leaves an empty node_modules directory in staging.
  await rm(join(stagingDirectory, 'node_modules'), { recursive: true, force: true })
  return { pruned: true, removedDevDependencyCount }
}

export async function buildWebArtifact({ cwd = process.cwd(), outputDirectory = resolve(cwd, 'dist/web-artifacts') } = {}) {
  const canonicalCwd = resolve(cwd)
  validatePackageManifest(JSON.parse(await readFile(join(canonicalCwd, 'package.json'), 'utf8')))

  const stagingDirectory = await mkdtemp(join(tmpdir(), 'arkme-web-stage-'))
  try {
    for (const item of webArtifactTopLevelFiles) {
      const sourcePath = join(canonicalCwd, item.path)
      const destinationPath = join(stagingDirectory, item.path)
      const copied = await copyIfPresent(sourcePath, destinationPath)
      if (!copied && item.required) {
        throw new Error(`required web artifact source file is missing: ${item.path}`)
      }
    }

    await pruneStagingToProdOnly(stagingDirectory)

    const sourceLib = join(canonicalCwd, 'lib')
    await stat(sourceLib)
    await copyLibWithoutTypes(sourceLib, join(stagingDirectory, 'lib'))

    for (const assetSubpath of webArtifactAssetSubpaths) {
      await copyIfPresent(join(canonicalCwd, assetSubpath), join(stagingDirectory, assetSubpath))
    }

    return await createWebArchive({ stagingDirectory, outputDirectory })
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true })
  }
}

async function main() {
  const { outputDirectory } = parseWebArtifactArgs(process.argv.slice(2))
  const result = await buildWebArtifact({ cwd: process.cwd(), outputDirectory })
  process.stdout.write(`Arkme web artifact: ${result.artifactPath}\n`)
  process.stdout.write(`SHA-256: ${result.metadata.sha256}\n`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`Arkme web artifact build failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
