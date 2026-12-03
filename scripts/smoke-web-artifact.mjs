import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function pickFreePort() {
  return await new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(closeError => {
        if (closeError) reject(closeError)
        else resolvePromise(port)
      })
    })
  })
}

async function waitForHealth(baseUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/arkme-standalone/health`)
      if (response.ok) return await response.json()
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error(`Web artifact smoke health check timed out: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

export async function smokeWebArtifact({
  artifactDirectory = resolve(process.cwd(), 'dist/web-artifacts'),
  nodeModulesDirectory = resolve(process.cwd(), 'node_modules'),
  prodInstall = process.env.ARKME_SMOKE_WEB_PROD_INSTALL === '1',
} = {}) {
  const metadata = JSON.parse(await readFile(join(artifactDirectory, 'web-artifact-metadata.json'), 'utf8'))
  const archivePath = join(artifactDirectory, metadata.file)
  const extractDir = await realpath(await mkdtemp(join(tmpdir(), 'arkme-web-smoke-')))
  const stateDir = join(extractDir, 'state')
  let child
  try {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir])
    const coreSource = await readFile(join(extractDir, 'lib/standalone-core.js'), 'utf8')
    const forbiddenDeepseekImports = [...coreSource.matchAll(/^import(?!\s*\()[\s\S]*?(?:from\s+)?['"](@deepseek-ai\/[^'"]+)['"];?$/gm)]
      .map(match => match[1])
    if (forbiddenDeepseekImports.length > 0) {
      throw new Error(`standalone-core.js must not statically import @deepseek-ai/* packages: ${forbiddenDeepseekImports.join(', ')}`)
    }
    if (prodInstall) {
      const npmExecPath = process.env.npm_execpath
      const useNpmExecPath = typeof npmExecPath === 'string' && /(?:^|[\\/])pnpm(?:\.[cm]?js)?$/i.test(npmExecPath)
      const pnpmCommand = useNpmExecPath ? process.execPath : (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm')
      const pnpmArgs = useNpmExecPath
        ? [npmExecPath, 'install', '--prod', '--frozen-lockfile']
        : ['install', '--prod', '--frozen-lockfile']
      await execFileAsync(pnpmCommand, pnpmArgs, {
        cwd: extractDir,
        env: { ...process.env, ARKME_SKIP_PREPARE_BUILD: 'true' },
        maxBuffer: 10 * 1024 * 1024,
      })
    } else {
      await symlink(nodeModulesDirectory, join(extractDir, 'node_modules'), 'dir')
    }

    const secret = randomBytes(32).toString('hex')
    const port = await pickFreePort()
    const allowedOrigin = `http://127.0.0.1:${port}`
    child = spawn(
      process.execPath,
      [join(extractDir, 'lib/standalone-core.js'), '--web', '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: extractDir,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          ARKME_CORE_ENV: 'prod',
          ARKME_WEB_MODE: '1',
          ARKME_WEB_SECURE_COOKIES: '0',
          ARKME_WEB_ALLOWED_ORIGINS: allowedOrigin,
          ARKME_WEB_COOKIE_SECRET: secret,
          ARKME_STATE_DIR: stateDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    let readyUrl = ''
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for standalone-core ready line. stderr=${stderr}`)), 15_000)
      let buffer = ''
      child.stdout.on('data', chunk => {
        buffer += chunk.toString('utf8')
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (line.startsWith('ARKME_STANDALONE_CORE_READY ')) {
            clearTimeout(timer)
            const payload = JSON.parse(line.slice('ARKME_STANDALONE_CORE_READY '.length))
            readyUrl = String(payload.url || '').replace(/\/+$/, '')
            resolvePromise()
            return
          }
        }
      })
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        reject(new Error(`standalone-core exited early (${code ?? signal}). stderr=${stderr}`))
      })
      child.once('error', error => {
        clearTimeout(timer)
        reject(error)
      })
    })

    if (!readyUrl) throw new Error('standalone-core did not emit a valid ready URL')

    const health = await waitForHealth(readyUrl)
    if (health?.ok !== true || health?.webMode !== true || typeof health?.shellChunkCount !== 'number' || health.shellChunkCount <= 0) {
      throw new Error(`Unexpected web health payload: ${JSON.stringify(health)}`)
    }

    const htmlResponse = await fetch(`${readyUrl}/`)
    if (!htmlResponse.ok) throw new Error(`GET / returned HTTP ${htmlResponse.status}`)
    const html = await htmlResponse.text()
    if (!html.includes('__ARKME_WEB_MODE__') || !html.includes('/arkme-standalone/shell.js')) {
      throw new Error('GET / response missing __ARKME_WEB_MODE__ or /arkme-standalone/shell.js')
    }

    const shellResponse = await fetch(`${readyUrl}/arkme-standalone/shell.js`, {
      headers: { 'Accept-Encoding': 'br' },
    })
    if (!shellResponse.ok) throw new Error(`GET /arkme-standalone/shell.js returned HTTP ${shellResponse.status}`)

    const apiResponse = await fetch(`${readyUrl}/arkme-self/api`, {
      method: 'POST',
      headers: {
        Origin: readyUrl,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operation: 'auth.status' }),
    })
    if (!apiResponse.ok) throw new Error(`POST /arkme-self/api returned HTTP ${apiResponse.status}`)
    const apiPayload = await apiResponse.json()
    if (!apiPayload || apiPayload.ok !== true || typeof apiPayload.value?.status !== 'string') {
      throw new Error(`Unexpected auth.status payload: ${JSON.stringify(apiPayload)}`)
    }
    const setCookie = apiResponse.headers.get('set-cookie') || ''
    if (!/arkme_web_sid_prod=.*httponly/i.test(setCookie)) {
      throw new Error(`Missing HttpOnly arkme_web_sid_prod cookie: ${setCookie}`)
    }

    return { health, version: metadata.version, file: metadata.file }
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM')
      await new Promise(resolvePromise => {
        const timer = setTimeout(resolvePromise, 2_000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolvePromise()
        })
      })
    }
    await rm(extractDir, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  smokeWebArtifact().then(result => {
    process.stdout.write(`Web artifact smoke passed: version=${result.version} file=${result.file} chunks=${result.health.shellChunkCount}\n`)
  }).catch(error => {
    process.stderr.write(`Web artifact smoke failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
