import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  publishRuntimeArtifact,
  readHarnessVersionCodeRangeFromEnvironment,
  requestBackendJSON,
  uploadRuntimeObject,
} from '../scripts/publish-runtime-artifact.mjs'

const roots: string[] = []
const sourceSHA = '0123456789012345678901234567890123456789'

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function artifactFixture() {
  const root = await mkdtemp(join(tmpdir(), 'arkme-runtime-publisher-'))
  roots.push(root)
  const version = '0.1.35-pre.128'
  const file = `dsh-arkme-${version}.tar.zst`
  const bytes = Buffer.from('runtime-artifact')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, file), bytes)
  await writeFile(join(root, 'artifact-metadata.json'), JSON.stringify({
    schemaVersion: 1,
    component: 'arkme-plugin',
    name: '@senguoyun/dsh-arkme',
    version,
    file,
    sha256,
    size: bytes.length,
    unpackedSize: 100,
    requiredEntries: ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/client.js'],
  }))
  return { root, version, file, sha256 }
}

describe('runtime artifact publisher', () => {
  it.each(['fresh', 'activated', 'mismatch'])('verifies persisted production notes before activation: %s', async state => {
    const fixture = await artifactFixture()
    const notes = '1. 新增聊天记录导出。\n2. 修复录音中断问题。'
    const objectKey = `app/arkme/prod/plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    const stored = { id: 'version-1', status: 'ready', notes: state === 'mismatch' ? 'wrong' : notes, source_revision: sourceSHA,
      last_activated_version_code: state === 'activated' ? 42 : 0, harness_version_code_range: { min: 4, max: 9 } }
    const responses = [
      { bucket: 'arkme-release-bucket', upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', object_key: objectKey,
        credentials: { access_key_id: 'test-ak', access_key_secret: 'test-sk', security_token: 'test-token' } },
      { version: stored },
      { version_code: 43 },
    ]
    const calls: Array<{ url: string; body: any }> = []
    const promise = publishRuntimeArtifact({ artifactDirectory: fixture.root, backendBaseURL: 'https://backend.example.com',
      secret: 'test-secret', sourceSHA, notes, verifyStoredNotes: true,
    }, { fetchImpl: async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : undefined })
      return new Response(JSON.stringify(responses.shift()))
    }, createOSSClient: () => ({ put: async () => ({}) }), mask: () => {} })
    if (state === 'mismatch') await expect(promise).rejects.toThrow('Stored Runtime notes')
    else expect(await promise).toMatchObject({ versionCode: state === 'activated' ? 42 : 43 })
    expect(calls[1].body.notes).toBe(notes)
    expect(calls.filter(call => call.url.endsWith('/activate'))).toHaveLength(state === 'fresh' ? 1 : 0)
  })

  it('reads an optional release range from the publishing environment', () => {
    expect(readHarnessVersionCodeRangeFromEnvironment({})).toBeUndefined()
    for (const invalid of ['null', '{}', '{"min":1}', '{"min":4,"max":2}']) {
      expect(() => readHarnessVersionCodeRangeFromEnvironment({ ARKME_HARNESS_VERSION_CODE_RANGE: invalid })).toThrow()
    }
    expect(readHarnessVersionCodeRangeFromEnvironment({ ARKME_HARNESS_VERSION_CODE_RANGE: '{"min":4,"max":9}' })).toEqual({ min: 4, max: 9 })
    expect(() => readHarnessVersionCodeRangeFromEnvironment({ ARKME_HARNESS_VERSION_CODE_RANGE: '4-9' })).toThrow('ARKME_HARNESS_VERSION_CODE_RANGE must be JSON')
  })

  it('gets exact-object STS, uploads, creates, polls, and activates without exposing credentials', async () => {
    const fixture = await artifactFixture()
    const calls: Array<{ url: string; init: RequestInit; body: unknown }> = []
    const objectKey = `app/arkme/test/plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    const responses = [
      {
        bucket: 'arkme-release-bucket',
        upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        object_key: objectKey,
        public_url: `https://d.jiwo.cc/${objectKey}`,
        credentials: {
          expiration: '2026-08-31T12:00:00Z',
          access_key_id: 'temporary-ak',
          access_key_secret: 'temporary-sk',
          security_token: 'temporary-token',
        },
      },
      { version: { id: 'version-1', status: 'validating', harness_version_code_range: { min: 4, max: 9 } }, reused: false },
      { id: 'version-1', status: 'ready', harness_version_code_range: { min: 4, max: 9 }, compatibility_source: { version_id: 'source-1', version_code: 3, revision: 2 } },
      { component: 'arkme-plugin', version_id: 'version-1', version_code: 9, already_current: false },
    ]
    const fetchImpl = async (url: string | URL | Request, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ url: String(url), init, body })
      return new Response(JSON.stringify(responses.shift()), { status: init.method === 'POST' ? 201 : 200 })
    }
    const uploads: unknown[] = []
    const masks: string[] = []

    const logs: string[] = []
    const result = await publishRuntimeArtifact({
      artifactDirectory: fixture.root,
      backendBaseURL: 'https://backend.example.com',
      secret: 'publisher-secret',
      sourceSHA,
      notes: 'pre-release build',
      harnessVersionCodeRange: { min: 4, max: 9 },
    }, {
      fetchImpl,
      createOSSClient: clientOptions => ({
        put: async (key, filePath, uploadOptions) => uploads.push({
          client: {
            bucket: clientOptions.bucket,
            endpoint: clientOptions.endpoint,
            hasCredentials: Boolean(clientOptions.accessKeyId && clientOptions.accessKeySecret && clientOptions.stsToken),
            retryMax: clientOptions.retryMax,
          },
          key,
          filePath,
          upload: uploadOptions,
        }),
      }),
      mask: value => masks.push(value),
      sleep: async () => {},
      log: message => logs.push(message),
    })

    expect(result).toEqual({ version: fixture.version, versionId: 'version-1', versionCode: 9, reused: false, harnessVersionCodeRange: { min: 4, max: 9 }, compatibilitySource: { version_id: 'source-1', version_code: 3, revision: 2 } })
    expect(calls.map(call => call.url)).toEqual([
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/upload-credentials',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions/version-1',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions/version-1/activate',
    ])
    expect(calls[0].body).toEqual({
      version: fixture.version,
      source_sha: sourceSHA,
      file: fixture.file,
      sha256: fixture.sha256,
      size: 16,
    })
    expect(calls[1].body).toEqual({ ...calls[0].body as object, notes: 'pre-release build', harness_version_code_range: { min: 4, max: 9 } })
    expect(calls.every(call => new Headers(call.init.headers).get('Authorization') === 'Bearer publisher-secret')).toBe(true)
    expect(masks).toEqual(['temporary-ak', 'temporary-sk', 'temporary-token'])
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toMatchObject({
      client: { hasCredentials: true, retryMax: 0 },
      key: objectKey,
      upload: { timeout: 300_000, headers: {
        'Content-Type': 'application/zstd',
        'x-oss-forbid-overwrite': 'true',
        'x-oss-meta-sha256': fixture.sha256,
        'x-oss-meta-source-sha': sourceSHA,
      } },
    })
    expect(JSON.stringify({ calls, uploads })).not.toContain('temporary-sk')
    expect(logs).toContain(`version=${fixture.version} source_sha=${sourceSHA} object_key=${objectKey} size_bytes=16`)
    expect(logs).toContain('oss_upload attempt=1/3 timeout_ms=300000 status=started')
    expect(logs.some(message => /oss_upload attempt=1\/3 status=success elapsed_ms=\d+/.test(message))).toBe(true)
    expect(logs.join(' ')).not.toMatch(/temporary-ak|temporary-sk|temporary-token|publisher-secret/)
    expect(logs).toContain('version_id=version-1 status=validating harness_version_code_range=4-9 compatibility_source=none')
    expect(logs).toContain('version_id=version-1 status=ready harness_version_code_range=4-9 compatibility_source=source-1@3#2')
  })

  it('omits a range so Backend can inherit it, then rejects an invalid stored range before activation', async () => {
    const fixture = await artifactFixture()
    const objectKey = `app/arkme/test/plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    const calls: string[] = []
    let createBody: Record<string, unknown> | undefined
    const responses = [
      { bucket: 'arkme-release-bucket', upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', object_key: objectKey, credentials: { access_key_id: 'temporary-ak', access_key_secret: 'temporary-sk', security_token: 'temporary-token' } },
      { version: { id: 'version-1', status: 'validating', harness_version_code_range: { min: 4, max: 9 } }, reused: false },
      { id: 'version-1', status: 'ready', harness_version_code_range: { min: 0, max: 9 } },
    ]
    await expect(publishRuntimeArtifact({
      artifactDirectory: fixture.root, backendBaseURL: 'https://backend.example.com', secret: 'publisher-secret', sourceSHA, notes: '',
    }, {
      fetchImpl: async (url: string | URL | Request, init: RequestInit = {}) => {
        calls.push(`${init.method} ${String(url)}`)
        if (String(url).endsWith('/runtime/versions') && init.method === 'POST' && typeof init.body === 'string') createBody = JSON.parse(init.body)
        return new Response(JSON.stringify(responses.shift()), { status: init.method === 'POST' ? 201 : 200 })
      },
      createOSSClient: () => ({ put: async () => ({}) }), mask: () => {}, sleep: async () => {},
    })).rejects.toThrow('Backend returned an invalid stored harness version code range')
    expect(calls).toEqual([
      'POST https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/upload-credentials',
      'POST https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions',
      'GET https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions/version-1',
    ])
    expect(createBody).not.toHaveProperty('harness_version_code_range')
  })

  it('rejects a changed artifact before requesting credentials', async () => {
    const fixture = await artifactFixture()
    await writeFile(join(fixture.root, fixture.file), 'changed')
    let fetchCalls = 0

    await expect(publishRuntimeArtifact({
      artifactDirectory: fixture.root,
      backendBaseURL: 'https://backend.example.com',
      secret: 'publisher-secret',
      sourceSHA,
      notes: 'pre-release build',
    }, {
      fetchImpl: async () => {
        fetchCalls += 1
        throw new Error('must not call Backend')
      },
      createOSSClient: () => { throw new Error('must not create OSS client') },
      mask: () => {},
      sleep: async () => {},
    })).rejects.toThrow('artifact size does not match metadata')
    expect(fetchCalls).toBe(0)
  })

  it('rejects an unsafe object prefix returned by Backend before uploading', async () => {
    const fixture = await artifactFixture()
    const unsafeObjectKey = `app/arkme/../plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    let ossClients = 0

    await expect(publishRuntimeArtifact({
      artifactDirectory: fixture.root,
      backendBaseURL: 'https://backend.example.com',
      secret: 'publisher-secret',
      sourceSHA,
      notes: 'pre-release build',
    }, {
      fetchImpl: async () => new Response(JSON.stringify({
        bucket: 'arkme-release-bucket',
        upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        object_key: unsafeObjectKey,
        public_url: `https://d.jiwo.cc/${unsafeObjectKey}`,
        credentials: {
          expiration: '2026-08-31T12:00:00Z',
          access_key_id: 'temporary-ak',
          access_key_secret: 'temporary-sk',
          security_token: 'temporary-token',
        },
      }), { status: 200 }),
      createOSSClient: () => {
        ossClients += 1
        throw new Error('must not create OSS client')
      },
      mask: () => {},
      sleep: async () => {},
    })).rejects.toThrow('Backend returned invalid upload credentials')
    expect(ossClients).toBe(0)
  })

  it('retries network and 5xx failures but not authorization failures', async () => {
    let attempts = 0
    const recovered = await requestBackendJSON('https://backend.example.com/path', {
      method: 'GET', secret: 'secret', fetchImpl: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('network unavailable')
        if (attempts === 2) return new Response('{}', { status: 503 })
        return new Response('{"ok":true}', { status: 200 })
      }, sleep: async () => {},
    })
    expect(recovered).toEqual({ ok: true })
    expect(attempts).toBe(3)

    let unauthorizedAttempts = 0
    await expect(requestBackendJSON('https://backend.example.com/path', {
      method: 'GET', secret: 'secret', fetchImpl: async () => {
        unauthorizedAttempts += 1
        return new Response('{"error":"unauthorized"}', { status: 401 })
      }, sleep: async () => {},
    })).rejects.toThrow('HTTP 401 unauthorized')
    expect(unauthorizedAttempts).toBe(1)
  })

  it('retries retryable OSS failures and treats an immutable existing object as idempotent', async () => {
    let attempts = 0
    const client = {
      put: async () => {
        attempts += 1
        if (attempts < 3) throw Object.assign(new Error('temporarily unavailable'), { status: 503 })
        return { ok: true }
      },
    }
    await uploadRuntimeObject(client, 'object-key', '/artifact.tar.zst', {}, { sleep: async () => {} })
    expect(attempts).toBe(3)

    let existingAttempts = 0
    await expect(uploadRuntimeObject({
      put: async () => {
        existingAttempts += 1
        throw Object.assign(new Error('already exists'), { status: 409, code: 'FileAlreadyExists' })
      },
    }, 'object-key', '/artifact.tar.zst', {}, { sleep: async () => {} })).resolves.toEqual({ alreadyExists: true })
    expect(existingAttempts).toBe(1)

    let forbiddenAttempts = 0
    await expect(uploadRuntimeObject({
      put: async () => {
        forbiddenAttempts += 1
        throw Object.assign(new Error('forbidden'), { status: 403 })
      },
    }, 'object-key', '/artifact.tar.zst', {}, { sleep: async () => {} })).rejects.toThrow('forbidden')
    expect(forbiddenAttempts).toBe(1)
  })

  it('allows uploads taking longer than the former 60 second timeout', async () => {
    vi.useFakeTimers()
    const logs: string[] = []
    const upload = uploadRuntimeObject({
      put: async (_key, _path, options) => {
        await new Promise(resolve => setTimeout(resolve, 90_000))
        if ((options.timeout ?? 60_000) < 90_000) throw new Error('upload timed out')
        return { ok: true }
      },
    }, 'object-key', '/artifact.tar.zst', {}, { log: message => logs.push(message) })
    await Promise.all([
      expect(upload).resolves.toEqual({ ok: true }),
      vi.advanceTimersByTimeAsync(300_000),
    ])
    expect(logs).toContain('oss_upload attempt=1/3 status=success elapsed_ms=90000')
  })

  it('logs each timeout and backoff, stops after three failures, and preserves the error', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const logs: string[] = []
    const waits: number[] = []
    let attempts = 0
    const error = Object.assign(new Error('sensitive SDK diagnostics'), { name: 'ResponseTimeoutError', status: -1 })
    await expect(uploadRuntimeObject({
      put: async () => {
        attempts += 1
        vi.setSystemTime(Date.now() + 300_000)
        throw error
      },
    }, 'object-key', '/artifact.tar.zst', {}, {
      log: message => logs.push(message),
      sleep: async milliseconds => { waits.push(milliseconds) },
    })).rejects.toBe(error)
    expect(attempts).toBe(3)
    expect(waits).toEqual([1_000, 2_000])
    expect(logs).toEqual([
      'oss_upload attempt=1/3 timeout_ms=300000 status=started',
      'oss_upload attempt=1/3 status=failed elapsed_ms=300000 http_status=-1 retry_in_ms=1000',
      'oss_upload attempt=2/3 timeout_ms=300000 status=started',
      'oss_upload attempt=2/3 status=failed elapsed_ms=300000 http_status=-1 retry_in_ms=2000',
      'oss_upload attempt=3/3 timeout_ms=300000 status=started',
      'oss_upload attempt=3/3 status=failed elapsed_ms=300000 http_status=-1 retry_in_ms=0',
    ])
    expect(logs.join(' ')).not.toContain(error.message)
  })

  it('uploads sibling web tar.gz artifact, sends web_artifact on create, and surfaces web_deploy from activate', async () => {
    const fixture = await artifactFixture()
    const webDir = await mkdtemp(join(tmpdir(), 'arkme-web-publisher-'))
    roots.push(webDir)
    const webFile = `arkme-web-${fixture.version}.tar.gz`
    const webBytes = Buffer.from('web-artifact-gzip-bytes')
    const webSha256 = createHash('sha256').update(webBytes).digest('hex')
    await writeFile(join(webDir, webFile), webBytes)
    await writeFile(join(webDir, 'web-artifact-metadata.json'), JSON.stringify({
      schemaVersion: 1,
      component: 'arkme-web',
      name: '@senguoyun/dsh-arkme',
      version: fixture.version,
      file: webFile,
      sha256: webSha256,
      size: webBytes.length,
      unpackedSize: 200,
      requiredEntries: ['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'lib/standalone-core.js', 'lib/standalone-shell.js'],
    }))

    const pluginKey = `app/arkme/test/plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    const webKey = `app/arkme/test/web/${fixture.version}/${webSha256}/${webFile}`
    const responses = [
      {
        bucket: 'arkme-release-bucket',
        upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        object_key: pluginKey,
        public_url: `https://d.jiwo.cc/${pluginKey}`,
        credentials: { access_key_id: 'ak-plugin', access_key_secret: 'sk-plugin', security_token: 'tok-plugin' },
      },
      {
        bucket: 'arkme-release-bucket',
        upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        object_key: webKey,
        public_url: `https://d.jiwo.cc/${webKey}`,
        credentials: { access_key_id: 'ak-web', access_key_secret: 'sk-web', security_token: 'tok-web' },
      },
      { version: { id: 'version-web-1', status: 'validating', harness_version_code_range: { min: 4, max: 9 } }, reused: false },
      { id: 'version-web-1', status: 'ready', harness_version_code_range: { min: 4, max: 9 } },
      { component: 'arkme-plugin', version_id: 'version-web-1', version_code: 10, already_current: false, web_deploy: { status: 'triggered', http_status: 201 } },
    ]
    const calls: Array<{ url: string; body: any }> = []
    const uploads: Array<{ key: string; contentType: string }> = []
    const masks: string[] = []
    const logs: string[] = []

    const result = await publishRuntimeArtifact({
      artifactDirectory: fixture.root,
      webArtifactDirectory: webDir,
      backendBaseURL: 'https://backend.example.com',
      secret: 'publisher-secret',
      sourceSHA,
      notes: 'plugin + web release',
      harnessVersionCodeRange: { min: 4, max: 9 },
    }, {
      fetchImpl: async (url, init = {}) => {
        calls.push({ url: String(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
        return new Response(JSON.stringify(responses.shift()), { status: 200 })
      },
      createOSSClient: () => ({
        put: async (key, _filePath, uploadOptions) => {
          uploads.push({ key, contentType: uploadOptions.headers['Content-Type'] })
          return {}
        },
      }),
      mask: value => masks.push(value),
      sleep: async () => {},
      log: message => logs.push(message),
    })

    expect(result.versionCode).toBe(10)
    expect(result.webDeploy).toEqual({ status: 'triggered', http_status: 201 })
    expect(calls.map(c => c.url)).toEqual([
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/upload-credentials',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/upload-credentials',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions/version-web-1',
      'https://backend.example.com/api/public/v1/ci/arkme-plugin/runtime/versions/version-web-1/activate',
    ])
    expect(calls[1].body).toEqual({
      artifact_kind: 'web',
      version: fixture.version,
      source_sha: sourceSHA,
      file: webFile,
      sha256: webSha256,
      size: webBytes.length,
    })
    expect(calls[2].body.web_artifact).toEqual(calls[1].body)
    expect(uploads).toEqual([
      { key: pluginKey, contentType: 'application/zstd' },
      { key: webKey, contentType: 'application/gzip' },
    ])
    expect(masks).toEqual(['ak-plugin', 'sk-plugin', 'tok-plugin', 'ak-web', 'sk-web', 'tok-web'])
    expect(logs).toContain('web_deploy status=triggered http_status=201')
  })

  it('falls back to desktop-only release when an older backend rejects web upload-credentials with 400 invalid_request', async () => {
    const fixture = await artifactFixture()
    const webDir = await mkdtemp(join(tmpdir(), 'arkme-web-fallback-'))
    roots.push(webDir)
    const webFile = `arkme-web-${fixture.version}.tar.gz`
    const webBytes = Buffer.from('web-artifact-gzip-bytes')
    const webSha256 = createHash('sha256').update(webBytes).digest('hex')
    await writeFile(join(webDir, webFile), webBytes)
    await writeFile(join(webDir, 'web-artifact-metadata.json'), JSON.stringify({
      schemaVersion: 1,
      component: 'arkme-web',
      name: '@senguoyun/dsh-arkme',
      version: fixture.version,
      file: webFile,
      sha256: webSha256,
      size: webBytes.length,
      unpackedSize: 200,
      requiredEntries: ['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'lib/standalone-core.js', 'lib/standalone-shell.js'],
    }))

    const pluginKey = `app/arkme/prod/plugin/${fixture.version}/${fixture.sha256}/${fixture.file}`
    const calls: Array<{ url: string; body: any }> = []
    let uploadCount = 0
    const responses = [
      new Response(JSON.stringify({
        bucket: 'arkme-release-bucket',
        upload_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        object_key: pluginKey,
        credentials: { access_key_id: 'ak', access_key_secret: 'sk', security_token: 'tok' },
      }), { status: 200 }),
      new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 }),
      new Response(JSON.stringify({ version: { id: 'version-fallback', status: 'ready', harness_version_code_range: { min: 4, max: 9 } }, reused: false }), { status: 201 }),
      new Response(JSON.stringify({ component: 'arkme-plugin', version_id: 'version-fallback', version_code: 11, already_current: false }), { status: 200 }),
    ]

    const result = await publishRuntimeArtifact({
      artifactDirectory: fixture.root,
      webArtifactDirectory: webDir,
      backendBaseURL: 'https://backend.example.com',
      secret: 'publisher-secret',
      sourceSHA,
      notes: 'prod release before backend upgrade',
      harnessVersionCodeRange: { min: 4, max: 9 },
    }, {
      fetchImpl: async (url, init = {}) => {
        calls.push({ url: String(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
        return responses.shift()!
      },
      createOSSClient: () => ({ put: async () => { uploadCount += 1; return {} } }),
      mask: () => {},
      sleep: async () => {},
    })

    expect(result.versionCode).toBe(11)
    expect(result.webDeploy).toEqual({ status: 'skipped', error: 'backend_unsupported' })
    expect(uploadCount).toBe(1)
    expect(calls[2].body).not.toHaveProperty('web_artifact')
  })

})
