import OSS from 'ali-oss'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import semver from 'semver'

const uploadCredentialsPath = '/api/public/v1/ci/arkme-plugin/runtime/upload-credentials'
const versionsPath = '/api/public/v1/ci/arkme-plugin/runtime/versions'
const defaultPollIntervalMs = 5_000
const defaultPollTimeoutMs = 15 * 60_000
const maxBackendAttempts = 3
const ossUploadTimeoutMs = 5 * 60_000
const sha40Pattern = /^[0-9a-f]{40}$/
const sha256Pattern = /^[0-9a-f]{64}$/
const objectPrefixPattern = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/

function delay(milliseconds) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, milliseconds))
}

function validateBackendOrigin(rawURL) {
  let parsed
  try {
    parsed = new URL(rawURL)
  } catch {
    throw new Error('Backend base URL must be a valid HTTPS origin')
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Backend base URL must be a valid HTTPS origin')
  }
  return parsed.origin
}

function validateSecret(secret) {
  if (typeof secret !== 'string' || secret === '' || secret !== secret.trim() || /\s/.test(secret)) {
    throw new Error('Backend CI secret is missing or invalid')
  }
}

function safeBackendError(response, payload) {
  const code = payload && typeof payload === 'object' && typeof payload.error === 'string'
    ? ` ${payload.error}`
    : ''
  return Object.assign(new Error(`Backend request failed: HTTP ${response.status}${code}`), {
    httpStatus: response.status,
    errorCode: payload && typeof payload === 'object' && typeof payload.error === 'string' ? payload.error : undefined,
  })
}

export async function requestBackendJSON(url, {
  method,
  secret,
  body,
  fetchImpl = globalThis.fetch,
  sleep = delay,
}) {
  validateSecret(secret)
  for (let attempt = 1; attempt <= maxBackendAttempts; attempt += 1) {
    let response
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) {
      if (attempt === maxBackendAttempts) {
        throw new Error(`Backend request failed after ${maxBackendAttempts} attempts`, { cause: error })
      }
      await sleep(1_000 * attempt)
      continue
    }

    let payload
    try {
      payload = await response.json()
    } catch {
      payload = undefined
    }
    if (response.ok) {
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Backend returned an invalid JSON response')
      }
      return payload
    }

    const retryable = response.status === 429 || response.status >= 500
    if (!retryable || attempt === maxBackendAttempts) throw safeBackendError(response, payload)
    await sleep(1_000 * attempt)
  }
  throw new Error('Backend request failed')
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

async function readVerifiedArtifact(artifactDirectory) {
  const directory = resolve(artifactDirectory)
  const metadataPath = join(directory, 'artifact-metadata.json')
  let metadata
  try {
    metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  } catch (error) {
    throw new Error('artifact metadata is missing or invalid', { cause: error })
  }
  if (
    metadata?.schemaVersion !== 1
    || metadata.component !== 'arkme-plugin'
    || metadata.name !== '@senguoyun/dsh-arkme'
    || typeof metadata.version !== 'string'
    || semver.valid(metadata.version) !== metadata.version
    || typeof metadata.file !== 'string'
    || metadata.file !== `dsh-arkme-${metadata.version}.tar.zst`
    || !sha256Pattern.test(metadata.sha256)
    || !Number.isSafeInteger(metadata.size)
    || metadata.size <= 0
  ) {
    throw new Error('artifact metadata is invalid')
  }
  const artifactPath = join(directory, metadata.file)
  const artifactStat = await stat(artifactPath)
  if (!artifactStat.isFile()) throw new Error('runtime artifact is not a regular file')
  if (artifactStat.size !== metadata.size) throw new Error('artifact size does not match metadata')
  if (await sha256File(artifactPath) !== metadata.sha256) throw new Error('artifact SHA-256 does not match metadata')
  return { artifactPath, metadata }
}

async function readVerifiedWebArtifact(webArtifactDirectory, expectedVersion) {
  const directory = resolve(webArtifactDirectory)
  const metadataPath = join(directory, 'web-artifact-metadata.json')
  let metadata
  try {
    metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  } catch (error) {
    throw new Error('web artifact metadata is missing or invalid', { cause: error })
  }
  if (
    metadata?.schemaVersion !== 1
    || metadata.component !== 'arkme-web'
    || metadata.name !== '@senguoyun/dsh-arkme'
    || typeof metadata.version !== 'string'
    || semver.valid(metadata.version) !== metadata.version
    || metadata.version !== expectedVersion
    || typeof metadata.file !== 'string'
    || metadata.file !== `arkme-web-${metadata.version}.tar.gz`
    || !sha256Pattern.test(metadata.sha256)
    || !Number.isSafeInteger(metadata.size)
    || metadata.size <= 0
  ) {
    throw new Error('web artifact metadata is invalid')
  }
  const artifactPath = join(directory, metadata.file)
  const artifactStat = await stat(artifactPath)
  if (!artifactStat.isFile()) throw new Error('web artifact is not a regular file')
  if (artifactStat.size !== metadata.size) throw new Error('web artifact size does not match metadata')
  if (await sha256File(artifactPath) !== metadata.sha256) throw new Error('web artifact SHA-256 does not match metadata')
  return { artifactPath, metadata }
}

function validatePublishOptions(options) {
  if (!options || typeof options.artifactDirectory !== 'string' || options.artifactDirectory.trim() === '') {
    throw new Error('artifact directory is required')
  }
  const backendBaseURL = validateBackendOrigin(options.backendBaseURL)
  validateSecret(options.secret)
  if (!sha40Pattern.test(options.sourceSHA)) throw new Error('source SHA must be 40 lowercase hexadecimal characters')
  if (typeof options.notes !== 'string') throw new Error('release notes must be a string')
  return { backendBaseURL, harnessVersionCodeRange: validateHarnessVersionCodeRange(options.harnessVersionCodeRange, { required: false }) }
}

function validateHarnessVersionCodeRange(value, { required }) {
  if (value === undefined) {
    if (required) throw new Error('Backend returned an invalid stored harness version code range')
    return undefined
  }
  if (
    value === null || typeof value !== 'object' || Array.isArray(value)
    || !Number.isSafeInteger(value.min) || !Number.isSafeInteger(value.max)
    || value.min <= 0 || value.max < value.min || value.max > 0xffffffff
  ) {
    throw new Error(required ? 'Backend returned an invalid stored harness version code range' : 'harness version code range must have positive inclusive min and max values')
  }
  return { min: value.min, max: value.max }
}

function validateCompatibilitySource(value) {
  if (value === undefined || value === null) return undefined
  if (
    typeof value !== 'object' || Array.isArray(value)
    || typeof value.version_id !== 'string' || value.version_id.trim() === ''
    || !Number.isSafeInteger(value.version_code) || value.version_code <= 0 || value.version_code > 0xffffffff
    || !Number.isSafeInteger(value.revision) || value.revision <= 0
  ) throw new Error('Backend returned an invalid compatibility source')
  return { version_id: value.version_id, version_code: value.version_code, revision: value.revision }
}

function readStoredCompatibility(version) {
  return {
    harnessVersionCodeRange: validateHarnessVersionCodeRange(version?.harness_version_code_range, { required: true }),
    compatibilitySource: validateCompatibilitySource(version?.compatibility_source),
  }
}

function formatCompatibilitySource(source) {
  return source ? `${source.version_id}@${source.version_code}#${source.revision}` : 'none'
}

function validateUploadGrant(grant, expectedObjectSuffix) {
  const credentials = grant?.credentials
  const objectKey = grant?.object_key
  const prefix = typeof objectKey === 'string' && objectKey.endsWith(expectedObjectSuffix)
    ? objectKey.slice(0, -expectedObjectSuffix.length)
    : ''
  if (
    typeof grant?.bucket !== 'string' || grant.bucket === ''
    || typeof grant.upload_endpoint !== 'string' || !grant.upload_endpoint.startsWith('https://')
    || typeof objectKey !== 'string' || objectKey.length > 1023
    || !objectPrefixPattern.test(prefix)
    || typeof credentials?.access_key_id !== 'string' || credentials.access_key_id === ''
    || typeof credentials.access_key_secret !== 'string' || credentials.access_key_secret === ''
    || typeof credentials.security_token !== 'string' || credentials.security_token === ''
  ) {
    throw new Error('Backend returned invalid upload credentials')
  }
  return credentials
}

function defaultOSSClient(options) {
  return new OSS(options)
}

function defaultMask(value) {
  process.stdout.write(`::add-mask::${value}\n`)
}

function ossErrorStatus(error) {
  const value = error && typeof error === 'object' ? (error.status ?? error.statusCode) : undefined
  const status = Number(value)
  return Number.isFinite(status) ? status : undefined
}

export async function uploadRuntimeObject(client, objectKey, artifactPath, headers, { sleep = delay, log = () => {} } = {}) {
  for (let attempt = 1; attempt <= maxBackendAttempts; attempt += 1) {
    const startedAt = Date.now()
    const context = `oss_upload attempt=${attempt}/${maxBackendAttempts}`
    log(`${context} timeout_ms=${ossUploadTimeoutMs} status=started`)
    try {
      // Cross-region CI uploads can exceed the SDK's default 60 second timeout.
      const result = await client.put(objectKey, artifactPath, { headers, timeout: ossUploadTimeoutMs })
      log(`${context} status=success elapsed_ms=${Date.now() - startedAt}`)
      return result
    } catch (error) {
      const status = ossErrorStatus(error)
      const code = error && typeof error === 'object' ? error.code : undefined
      if (status === 409 && code === 'FileAlreadyExists') {
        log(`${context} status=already_exists elapsed_ms=${Date.now() - startedAt}`)
        return { alreadyExists: true }
      }
      const retryable = status === undefined || status === -1 || status === -2 || status === 429 || status >= 500
      const retryDelayMs = retryable && attempt < maxBackendAttempts ? 1_000 * attempt : 0
      // Do not serialize SDK errors: they can contain signed request details.
      log(`${context} status=failed elapsed_ms=${Date.now() - startedAt} http_status=${status ?? 'unknown'} retry_in_ms=${retryDelayMs}`)
      if (retryDelayMs === 0) throw error
      await sleep(retryDelayMs)
    }
  }
  throw new Error('OSS upload failed')
}

export async function publishRuntimeArtifact(options, {
  fetchImpl = globalThis.fetch,
  createOSSClient = defaultOSSClient,
  mask = defaultMask,
  sleep = delay,
  pollIntervalMs = defaultPollIntervalMs,
  pollTimeoutMs = defaultPollTimeoutMs,
  log = () => {},
} = {}) {
  const { backendBaseURL, harnessVersionCodeRange } = validatePublishOptions(options)
  const { artifactPath, metadata } = await readVerifiedArtifact(options.artifactDirectory)
  const webBuild = typeof options.webArtifactDirectory === 'string' && options.webArtifactDirectory.trim() !== ''
    ? await readVerifiedWebArtifact(options.webArtifactDirectory, metadata.version)
    : undefined
  const artifact = {
    version: metadata.version,
    source_sha: options.sourceSHA,
    file: metadata.file,
    sha256: metadata.sha256,
    size: metadata.size,
  }
  const webArtifact = webBuild === undefined ? undefined : {
    artifact_kind: 'web',
    version: webBuild.metadata.version,
    source_sha: options.sourceSHA,
    file: webBuild.metadata.file,
    sha256: webBuild.metadata.sha256,
    size: webBuild.metadata.size,
  }
  const request = (path, requestOptions) => requestBackendJSON(`${backendBaseURL}${path}`, {
    ...requestOptions,
    secret: options.secret,
    fetchImpl,
    sleep,
  })

  const expectedObjectSuffix = `/${metadata.version}/${metadata.sha256}/${metadata.file}`
  const grant = await request(uploadCredentialsPath, { method: 'POST', body: artifact })
  const credentials = validateUploadGrant(grant, expectedObjectSuffix)
  for (const value of [credentials.access_key_id, credentials.access_key_secret, credentials.security_token]) mask(value)
  log(`version=${metadata.version} source_sha=${options.sourceSHA} object_key=${grant.object_key} size_bytes=${metadata.size}`)

  const oss = createOSSClient({
    accessKeyId: credentials.access_key_id,
    accessKeySecret: credentials.access_key_secret,
    stsToken: credentials.security_token,
    endpoint: grant.upload_endpoint,
    bucket: grant.bucket,
    secure: true,
    retryMax: 0,
  })
  await uploadRuntimeObject(oss, grant.object_key, artifactPath, {
    'Content-Type': 'application/zstd',
    'x-oss-forbid-overwrite': 'true',
    'x-oss-meta-sha256': metadata.sha256,
    'x-oss-meta-source-sha': options.sourceSHA,
  }, {
    sleep,
    log,
  })

  let uploadedWebArtifact
  let webUploadSkippedReason
  if (webBuild !== undefined && webArtifact !== undefined) {
    const expectedWebSuffix = `/${webBuild.metadata.version}/${webBuild.metadata.sha256}/${webBuild.metadata.file}`
    let webGrant
    try {
      webGrant = await request(uploadCredentialsPath, { method: 'POST', body: webArtifact })
    } catch (error) {
      const unsupportedByOlderBackend = options.requireWebArtifact !== true
        && error
        && typeof error === 'object'
        && error.httpStatus === 400
        && error.errorCode === 'invalid_request'
      if (!unsupportedByOlderBackend) throw error
      webUploadSkippedReason = 'backend_unsupported'
      log('component=arkme-web status=skipped reason=backend_unsupported_400_invalid_request')
    }
    if (webGrant !== undefined) {
      const webCredentials = validateUploadGrant(webGrant, expectedWebSuffix)
      for (const value of [webCredentials.access_key_id, webCredentials.access_key_secret, webCredentials.security_token]) mask(value)
      log(`component=arkme-web version=${webBuild.metadata.version} source_sha=${options.sourceSHA} object_key=${webGrant.object_key} size_bytes=${webBuild.metadata.size}`)
      const webOSS = createOSSClient({
        accessKeyId: webCredentials.access_key_id,
        accessKeySecret: webCredentials.access_key_secret,
        stsToken: webCredentials.security_token,
        endpoint: webGrant.upload_endpoint,
        bucket: webGrant.bucket,
        secure: true,
        retryMax: 0,
      })
      await uploadRuntimeObject(webOSS, webGrant.object_key, webBuild.artifactPath, {
        'Content-Type': 'application/gzip',
        'x-oss-forbid-overwrite': 'true',
        'x-oss-meta-sha256': webBuild.metadata.sha256,
        'x-oss-meta-source-sha': options.sourceSHA,
      }, {
        sleep,
        log,
      })
      uploadedWebArtifact = webArtifact
    }
  }

  const created = await request(versionsPath, {
    method: 'POST',
    body: {
      ...artifact,
      ...(uploadedWebArtifact === undefined ? {} : { web_artifact: uploadedWebArtifact }),
      notes: options.notes.trim(),
      ...(harnessVersionCodeRange === undefined ? {} : { harness_version_code_range: harnessVersionCodeRange }),
    },
  })
  const versionID = created?.version?.id
  if (typeof versionID !== 'string' || versionID === '') throw new Error('Backend returned an invalid version ID')
  const initialCompatibility = readStoredCompatibility(created.version)
  log(`version_id=${versionID} status=${created.version.status} harness_version_code_range=${initialCompatibility.harnessVersionCodeRange.min}-${initialCompatibility.harnessVersionCodeRange.max} compatibility_source=${formatCompatibilitySource(initialCompatibility.compatibilitySource)}`)

  const deadline = Date.now() + pollTimeoutMs
  let current = created.version
  while (current?.status !== 'ready') {
    if (current?.status === 'validation_failed') throw new Error(`runtime validation failed for version ${versionID}`)
    if (Date.now() >= deadline) throw new Error(`runtime validation timed out for version ${versionID}`)
    await sleep(pollIntervalMs)
    current = await request(`${versionsPath}/${encodeURIComponent(versionID)}`, { method: 'GET' })
    log(`version_id=${versionID} status=${current.status}`)
  }

  const storedCompatibility = readStoredCompatibility(current)
  log(`version_id=${versionID} status=${current.status} harness_version_code_range=${storedCompatibility.harnessVersionCodeRange.min}-${storedCompatibility.harnessVersionCodeRange.max} compatibility_source=${formatCompatibilitySource(storedCompatibility.compatibilitySource)}`)

  if (options.verifyStoredNotes && (current.notes !== options.notes.trim() || current.source_revision !== options.sourceSHA)) {
    throw new Error('Stored Runtime notes or source SHA differ from the production release')
  }
  // A previous activation may have succeeded even when its response was lost. Never reactivate it.
  if (options.verifyStoredNotes && Number.isSafeInteger(current.last_activated_version_code) && current.last_activated_version_code > 0) {
    return { version: metadata.version, versionId: versionID, versionCode: current.last_activated_version_code, reused: true, ...storedCompatibility }
  }
  const activation = await request(`${versionsPath}/${encodeURIComponent(versionID)}/activate`, { method: 'POST' })
  if (!Number.isSafeInteger(activation?.version_code)) throw new Error('Backend returned an invalid activation result')
  const webDeploy = activation?.web_deploy && typeof activation.web_deploy === 'object'
    ? activation.web_deploy
    : (webUploadSkippedReason ? { status: 'skipped', error: webUploadSkippedReason } : undefined)
  if (webDeploy) {
    log(`web_deploy status=${webDeploy.status ?? 'unknown'}${webDeploy.http_status ? ` http_status=${webDeploy.http_status}` : ''}${webDeploy.error ? ` error=${webDeploy.error}` : ''}`)
  }
  return {
    version: metadata.version,
    versionId: versionID,
    versionCode: activation.version_code,
    reused: created.reused === true,
    ...storedCompatibility,
    ...(webDeploy === undefined ? {} : { webDeploy }),
  }
}

export function readHarnessVersionCodeRangeFromEnvironment(environment) {
  const raw = environment.ARKME_HARNESS_VERSION_CODE_RANGE
  if (raw === undefined || raw === '') return undefined
  try {
    return validateHarnessVersionCodeRange(JSON.parse(raw), { required: false })
  } catch (error) {
    throw new Error('ARKME_HARNESS_VERSION_CODE_RANGE must be JSON such as {"min":1,"max":2}', { cause: error })
  }
}

async function main() {
  const result = await publishRuntimeArtifact({
    artifactDirectory: process.env.ARKME_RUNTIME_ARTIFACT_DIR || 'dist/runtime-artifacts',
    webArtifactDirectory: process.env.ARKME_WEB_ARTIFACT_DIR || undefined,
    backendBaseURL: process.env.ARKME_BACKEND_BASE_URL,
    secret: process.env.ARKME_CI_TRIGGER_SECRET,
    sourceSHA: process.env.ARKME_RELEASE_SOURCE_SHA,
    notes: process.env.ARKME_RELEASE_NOTES || '',
    harnessVersionCodeRange: readHarnessVersionCodeRangeFromEnvironment(process.env),
  }, { log: message => process.stdout.write(`${message}\n`) })
  if (result.webDeploy?.status === 'failed') {
    process.stdout.write(`::warning::Web deploy Jenkins webhook failed (${result.webDeploy.error || 'unknown'}); desktop runtime v${result.version} was activated.\n`)
  }
  process.stdout.write(`Published runtime version=${result.version} source_sha=${process.env.ARKME_RELEASE_SOURCE_SHA} version_id=${result.versionId} version_code=${result.versionCode}${result.webDeploy ? ` web_deploy=${result.webDeploy.status}` : ''}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
