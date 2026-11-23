import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import {
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  type MiniAppManifestV0,
  type MiniAppPermissionScope,
} from './types.js'
import {
  isValidMiniAppExtensionID,
  verifyMiniAppDirectory,
  type MiniAppVerificationReport,
} from './validator.js'

export const MINIAPP_PUBLISH_CONTRACT_VERSION = 4 as const
export const MINIAPP_EXECUTION_MODEL = 'arkme-miniapp-webview' as const

export interface MiniAppPackedArtifact {
  zipBytes: Uint8Array
  artifactSize: number
  artifactSha256: string
  manifestSha256: string
  serverManifestJSON: string
  sourceManifest: MiniAppManifestV0
  filePaths: string[]
  verification: MiniAppVerificationReport
}

export interface MiniAppPublishSessionResponse {
  publish_session_id: string
  extension_id: string
  version: string
  upload_url: string
  upload_headers?: Record<string, string>
}

export interface MiniAppPrivatePublishResult {
  publish_session_id: string
  extension_id: string
  version: string
  visibility: 'private' | 'unlisted' | 'public'
  artifact_sha256: string
  manifest_sha256: string
  artifact_size: number
  status: string
}

export type MiniAppAuthedPost = <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>

function toServerDotPermission(scope: MiniAppPermissionScope): string | null {
  switch (scope) {
    case 'arrangement:read': return 'arrangement.read'
    case 'arrangement:write':
    case 'arrangement:delete': return 'arrangement.write'
    case 'storage:private': return 'storage.private'
    case 'media:pick': return 'media.pickImage'
    case 'ai:complete': return 'ai.complete'
    case 'quick_note:read': return 'record.read'
    case 'person:read': return 'people.read'
    default: return null
  }
}

/**
 * Translates a validated DSH `MiniAppManifestV0` into the Contract v4 wire manifest
 * validated by `jotmo-extension-publish` (`internal/extension/miniapp_models.go`).
 */
export function buildServerContractManifest(manifest: MiniAppManifestV0): Record<string, unknown> {
  const required = new Set<string>()
  const optional = new Set<string>()
  let defaultScope = 'created_by_app'

  for (const entry of manifest.permissions) {
    const token = toServerDotPermission(entry.scope)
    if (!token) continue
    if (entry.required) {
      required.add(token)
    } else if (!required.has(token)) {
      optional.add(token)
    }
    if (entry.default_range && defaultScope === 'created_by_app') {
      defaultScope = entry.default_range === 'all' ? 'all' : 'created_by_app'
    }
  }

  return {
    schema_version: 1,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    entry: manifest.entry,
    icon: manifest.icon,
    min_host_version: manifest.min_bridge_version,
    age_rating: '4+',
    storage_schema_version: manifest.storage?.schema_version ?? 1,
    permissions: {
      required: [...required].sort(),
      ...(optional.size > 0 ? { optional: [...optional].sort() } : {}),
      default_scope: defaultScope,
    },
  }
}

// Standard IEEE 802.3 CRC-32 lookup table (zero external dependencies)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildDeterministicZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name))
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of sorted) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.from(entry.data)
    const compressed = rawBuf.length > 0 ? deflateRawSync(rawBuf, { level: 9 }) : rawBuf
    const useDeflate = compressed.length < rawBuf.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? compressed : rawBuf
    const checksum = crc32(rawBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(rawBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, payload)

    const cdHeader = Buffer.alloc(46)
    cdHeader.writeUInt32LE(0x02014b50, 0)
    cdHeader.writeUInt16LE((3 << 8) | 20, 4) // Unix host OS
    cdHeader.writeUInt16LE(20, 6)
    cdHeader.writeUInt16LE(0, 8)
    cdHeader.writeUInt16LE(method, 10)
    cdHeader.writeUInt16LE(0, 12)
    cdHeader.writeUInt16LE(0, 14)
    cdHeader.writeUInt32LE(checksum, 16)
    cdHeader.writeUInt32LE(payload.length, 20)
    cdHeader.writeUInt32LE(rawBuf.length, 24)
    cdHeader.writeUInt16LE(nameBuf.length, 28)
    cdHeader.writeUInt16LE(0, 30)
    cdHeader.writeUInt16LE(0, 32)
    cdHeader.writeUInt16LE(0, 34)
    cdHeader.writeUInt16LE(0, 36)
    cdHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38) // regular file mode
    cdHeader.writeUInt32LE(offset, 42)

    centralParts.push(cdHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + payload.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(sorted.length, 8)
  eocd.writeUInt16LE(sorted.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return new Uint8Array(Buffer.concat([...localParts, centralBuf, eocd]))
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * Verifies a built MiniApp `dist/` directory and packs it into a deterministic,
 * Contract v4 ZIP archive ready for `jotmo-extension-publish` (`T-P1-15`).
 */
export function packMiniAppDirectoryToZip(distDir: string): MiniAppPackedArtifact {
  const verification = verifyMiniAppDirectory(distDir)
  if (!verification.ok) {
    const summary = verification.errors.map((e) => `${e.code}: ${e.message}`).join('; ')
    throw new Error(`MiniApp verification failed before packaging: ${summary}`)
  }

  const sourceManifest = JSON.parse(readFileSync(path.join(distDir, 'manifest.json'), 'utf8')) as MiniAppManifestV0
  const serverManifestObj = buildServerContractManifest(sourceManifest)
  const serverManifestJSON = JSON.stringify(serverManifestObj)
  const manifestBytes = new Uint8Array(Buffer.from(serverManifestJSON, 'utf8'))

  const entries: Array<{ name: string; data: Uint8Array }> = []
  const walk = (dir: string, prefix: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name
      const full = path.join(dir, item.name)
      const st = lstatSync(full)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        walk(full, rel)
      } else if (rel === 'manifest.json') {
        entries.push({ name: 'manifest.json', data: manifestBytes })
      } else {
        entries.push({ name: rel, data: new Uint8Array(readFileSync(full)) })
      }
    }
  }
  walk(distDir, '')

  const zipBytes = buildDeterministicZip(entries)
  if (zipBytes.byteLength > ARKME_MINIAPP_LIMITS.maxArchiveBytes) {
    throw new Error(
      `MiniApp ZIP size (${zipBytes.byteLength} bytes) exceeds ${ARKME_MINIAPP_LIMITS.maxArchiveBytes} bytes (2 MiB) limit`,
    )
  }

  return {
    zipBytes,
    artifactSize: zipBytes.byteLength,
    artifactSha256: sha256Hex(zipBytes),
    manifestSha256: sha256Hex(manifestBytes),
    serverManifestJSON,
    sourceManifest,
    filePaths: entries.map((e) => e.name).sort(),
    verification,
  }
}

/**
 * One-click `private` (or `unlisted`/`public`) MiniApp publisher targeting
 * `jotmo-extension-publish` Contract v4 (`T-P1-15`).
 */
export class MiniAppPublishClient {
  constructor(
    private readonly post: MiniAppAuthedPost,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async publishDirectory(options: {
    distDir: string
    extensionId?: string
    visibility?: 'private' | 'unlisted' | 'public'
    changelog?: string
    idempotencyKey?: string
    signal?: AbortSignal
  }): Promise<MiniAppPrivatePublishResult> {
    const packed = packMiniAppDirectoryToZip(options.distDir)
    const visibility = options.visibility ?? 'private'
    const idempotencyKey = options.idempotencyKey ?? `miniapp-${randomUUID()}`

    const session = await this.post<MiniAppPublishSessionResponse>(
      '/api/v1/extensions/publish-session/create',
      {
        artifact_contract_version: MINIAPP_PUBLISH_CONTRACT_VERSION,
        artifact_kind: ARKME_MINIAPP_FORMAT,
        execution_model: MINIAPP_EXECUTION_MODEL,
        ...(options.extensionId ? { extension_id: options.extensionId } : {}),
        name: packed.sourceManifest.name,
        description: packed.sourceManifest.description,
        version: packed.sourceManifest.version,
        visibility,
        ...(options.changelog ? { changelog: options.changelog } : {}),
        artifact_size: packed.artifactSize,
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        idempotency_key: idempotencyKey,
      },
      options.signal,
    )

    if (!isValidMiniAppExtensionID(session.extension_id)) {
      throw new Error(`Publish service returned invalid RFC 1123 extension_id: ${session.extension_id}`)
    }

    const uploadResp = await this.fetchImpl(session.upload_url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/zip',
        ...(session.upload_headers ?? {}),
      },
      body: packed.zipBytes as unknown as BodyInit,
      signal: options.signal,
    })
    if (!uploadResp.ok) {
      throw new Error(`MiniApp ZIP upload failed with HTTP ${uploadResp.status}`)
    }

    const completed = await this.post<{ status?: string; extension_id?: string; version?: string }>(
      '/api/v1/extensions/publish-session/complete',
      { publish_session_id: session.publish_session_id },
      options.signal,
    )

    return {
      publish_session_id: session.publish_session_id,
      extension_id: completed.extension_id || session.extension_id,
      version: completed.version || packed.sourceManifest.version,
      visibility,
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      artifact_size: packed.artifactSize,
      status: completed.status || 'published',
    }
  }
}
