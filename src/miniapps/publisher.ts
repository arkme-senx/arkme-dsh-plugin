// PARITY_SPEC: docs/feature-parity/creation-context.md (跨端对齐必读：桌面端小程序发布透传统一 creation_context)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：平台能力演进与存量小程序兼容升级契约)
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import type { CreationContext } from '../creation-context.js'
import type {
  MiniAppCapabilityUpgradeOverview,
  MiniAppPendingCapabilityUpgradeSummary,
  MiniAppPlatformCapability,
  MiniAppPlatformCapabilityStatus,
  MiniAppPlatformCapabilityTier,
} from '../extensions/types.js'
export type {
  MiniAppCapabilityUpgradeOverview,
  MiniAppPendingCapabilityUpgradeSummary,
  MiniAppPlatformCapability,
  MiniAppPlatformCapabilityStatus,
  MiniAppPlatformCapabilityTier,
} from '../extensions/types.js'
import {
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  defaultMiniAppGrantRangeForScope,
  type MiniAppManifestV0,
} from './types.js'
import {
  verifyMiniAppDirectory,
  type MiniAppVerificationReport,
} from './validator.js'

export const MINIAPP_PUBLISH_CONTRACT_VERSION = 4 as const
export const MINIAPP_EXECUTION_MODEL = 'arkme-miniapp-webview' as const

const SERVER_ALLOCATED_MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/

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
  upload_method?: string
  upload_headers?: Record<string, string>
}

export interface MiniAppOriginContextInput {
  source_surface: 'desktop_dsh' | 'desktop_arko' | 'mobile_arko'
  conversation_id?: string
  anchor_message_id?: string
  run_uid?: string
  prompt_summary?: string
  context_snapshot_ref?: string
}

export interface MiniAppDerivedFromInput {
  parent_extension_id: string
  parent_version: string
}

export type MiniAppPublishChannel = 'stable' | 'draft'
export type MiniAppVisibility = 'private' | 'team' | 'unlisted' | 'public'

export interface MiniAppPrivatePublishResult {
  publish_session_id: string
  extension_id: string
  version: string
  visibility: MiniAppVisibility
  channel: MiniAppPublishChannel
  artifact_sha256: string
  manifest_sha256: string
  artifact_size: number
  status: string
  execution_state?: string
  audit_status?: string
  audit_risk_level?: string
  audit_reason?: string
  audit_categories?: string[]
  audit_evidence?: string[]
  validation_error_code?: string
  validation_error_message?: string
  error_code?: string
  error_message?: string
  can_resume?: boolean
}

export class MiniAppPublishRejectedError extends Error {
  readonly status: string
  readonly publishSessionId: string
  readonly extensionId: string
  readonly version: string
  readonly errorCode?: string
  readonly auditReason?: string
  readonly auditCategories?: string[]
  readonly auditEvidence?: string[]
  readonly validationErrorMessage?: string

  constructor(input: {
    message: string
    status: string
    publishSessionId: string
    extensionId: string
    version: string
    errorCode?: string
    auditReason?: string
    auditCategories?: string[]
    auditEvidence?: string[]
    validationErrorMessage?: string
  }) {
    super(input.message)
    this.name = 'MiniAppPublishRejectedError'
    this.status = input.status
    this.publishSessionId = input.publishSessionId
    this.extensionId = input.extensionId
    this.version = input.version
    if (input.errorCode !== undefined) this.errorCode = input.errorCode
    if (input.auditReason !== undefined) this.auditReason = input.auditReason
    if (input.auditCategories !== undefined) this.auditCategories = input.auditCategories
    if (input.auditEvidence !== undefined) this.auditEvidence = input.auditEvidence
    if (input.validationErrorMessage !== undefined) this.validationErrorMessage = input.validationErrorMessage
  }
}

export interface MiniAppPublishPublicResult {
  extension_id: string
  version: string
  visibility: MiniAppVisibility
  latest_stable_version?: string
  latest_draft_version?: string
  published: boolean
  audit_status?: string
  audit_risk_level?: string
  audit_reason?: string
  audit_categories?: string[]
  updated_at?: number
}

export interface MiniAppUnpublishResult {
  extension_id: string
  visibility: MiniAppVisibility
  status?: string
  updated_at?: number
}

export interface MiniAppDetailResult {
  extension_id: string
  name: string
  description?: string
  visibility: MiniAppVisibility
  status?: string
  ownership_type?: 'personal' | 'team'
  release_state?: 'private' | 'team' | 'public' | 'offline' | 'pending_review' | 'audit_rejected' | 'suspended' | 'trashed' | 'revoked' | 'deleted' | string
  latest_version?: string
  latest_draft_version?: string
  created_at?: number
  updated_at?: number
  is_owner?: boolean
  publisher_type?: string
  publisher_team_id?: number
  can_manage_team?: boolean
  can_update_team?: boolean
  can_read_source?: boolean
  can_edit_metadata?: boolean
  can_manage_media?: boolean
  can_push_draft?: boolean
  can_publish_team?: boolean
  can_publish_public?: boolean
  can_unpublish?: boolean
  can_rotate_share?: boolean
  can_trash?: boolean
  can_restore?: boolean
  can_purge?: boolean
  can_customize?: boolean
  author?: Record<string, unknown>
  author_status?: string
  derived_from?: Record<string, unknown>
  derivatives_count?: number
  installers_count?: number
  origin_context?: Record<string, unknown>
  creation_context?: CreationContext
  version_origin_contexts?: Array<Record<string, unknown>>
  platform_capabilities?: MiniAppPlatformCapability[]
  pending_capability_upgrades?: string[]
}

export type MiniAppAuthedPost = <T>(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  options?: { headers?: Record<string, string> },
) => Promise<T>

/**
 * Produces the canonical OpenSpec §4.1 `manifest.json` object packaged inside the
 * Contract v4 ZIP archive for `jotmo-extension-publish` and iOS (zero lossy translation:
 * preserves colon-notation permissions, per-permission `default_range`, `reason`, `display`,
 * `storage`, and independent `arrangement:delete`).
 */
export function buildServerContractManifest(manifest: MiniAppManifestV0): Record<string, unknown> {
  const formatVersion = manifest.format_version === 2 ? 2 : 1
  return {
    format: ARKME_MINIAPP_FORMAT,
    format_version: formatVersion,
    name: manifest.name,
    version: manifest.version,
    min_bridge_version: manifest.min_bridge_version,
    description: manifest.description,
    entry: manifest.entry,
    icon: manifest.icon,
    ...(manifest.miniapp_kind ? { miniapp_kind: manifest.miniapp_kind } : {}),
    age_rating: manifest.age_rating ?? '4+',
    ...(manifest.privacy_tier ? { privacy_tier: manifest.privacy_tier } : {}),
    ...(manifest.display ? { display: manifest.display } : {}),
    ...(manifest.room ? { room: manifest.room } : {}),
    ...(manifest.conversation ? { conversation: manifest.conversation } : {}),
    ...(manifest.team_storage ? { team_storage: manifest.team_storage } : {}),
    ...(manifest.team_data_mounts && manifest.team_data_mounts.length > 0 ? { team_data_mounts: manifest.team_data_mounts } : {}),
    storage: {
      schema_version: manifest.storage?.schema_version ?? 1,
    },
    permissions: manifest.permissions.map((entry) => ({
      scope: entry.scope,
      required: entry.required,
      default_range: entry.default_range ?? defaultMiniAppGrantRangeForScope(entry.scope),
      reason: entry.reason,
    })),
    ...(manifest.activity_spec ? { activity_spec: manifest.activity_spec } : {}),
    ...(manifest.ai ? { ai: manifest.ai } : {}),
    ...(manifest.pipelines && manifest.pipelines.length > 0 ? { pipelines: manifest.pipelines } : {}),
    allowed_external_urls: [],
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

function hasNonASCII(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true
  }
  return false
}

function buildDeterministicZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  // Deterministic locale-independent UTF-8 code-unit order
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  // Valid DOS date 1980-01-01 (0x0021) and time 00:00:00 (0x0000) for reproducible builds
  const dosTime = 0x0000
  const dosDate = 0x0021

  for (const entry of sorted) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.from(entry.data)
    const compressed = rawBuf.length > 0 ? deflateRawSync(rawBuf, { level: 9 }) : rawBuf
    const useDeflate = compressed.length < rawBuf.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? compressed : rawBuf
    const checksum = crc32(rawBuf)
    const gpFlags = hasNonASCII(entry.name) ? 0x0800 : 0x0000

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(gpFlags, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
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
    cdHeader.writeUInt16LE(gpFlags, 8)
    cdHeader.writeUInt16LE(method, 10)
    cdHeader.writeUInt16LE(dosTime, 12)
    cdHeader.writeUInt16LE(dosDate, 14)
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

function validateUploadURL(rawUrl: string): URL {
  const parsed = new URL(rawUrl)
  const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error(`Refusing insecure upload URL protocol: ${parsed.protocol}`)
  }
  return parsed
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
      `MiniApp ZIP size (${zipBytes.byteLength} bytes) exceeds ${ARKME_MINIAPP_LIMITS.maxArchiveBytes} bytes (4 MiB) limit`,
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

interface MiniAppPublishCompletionReceipt {
  publish_session_id?: string
  status?: string
  execution_state?: string
  extension_id?: string
  version?: string
  audit_status?: string
  audit_risk_level?: string
  audit_reason?: string
  audit_categories?: string[]
  audit_evidence?: string[]
  validation_error_code?: string
  validation_error_message?: string
  error_code?: string
  error_message?: string
  can_resume?: boolean
}

const MINIAPP_PUBLISH_POLL_INTERVAL_MS = 2_000
const MINIAPP_PUBLISH_MAX_POLL_READS = 50
const MINIAPP_PUBLISH_TERMINAL_FAILURE_STATUSES = new Set(['audit_rejected', 'rejected', 'expired', 'revoked'])

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('MiniApp publish polling aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('MiniApp publish polling aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function formatMiniAppPublishFailureMessage(receipt: MiniAppPublishCompletionReceipt): string {
  const status = receipt.status ?? ''
  const reason = [
    receipt.audit_reason,
    receipt.validation_error_message,
    receipt.error_message,
  ].find((v) => typeof v === 'string' && v.trim() !== '')?.trim()
  const evidenceSuffix = Array.isArray(receipt.audit_evidence) && receipt.audit_evidence.length > 0
    ? `（证据：${receipt.audit_evidence.slice(0, 3).join('；')}）`
    : ''
  if (status === 'audit_rejected') {
    return reason
      ? `小程序上架安全审核未通过：${reason}${evidenceSuffix}。请根据原因修改代码并重新校验后再发布。`
      : '小程序上架安全审核未通过，请检查代码是否违反离线沙箱与 SDK 规范后重新发布。'
  }
  if (status === 'rejected') {
    return reason
      ? `小程序发布校验未通过：${reason}。请修复后重新发布。`
      : '小程序发布校验未通过，请修复后重新发布。'
  }
  if (status === 'expired' || receipt.execution_state === 'expired') {
    return '小程序发布会话已过期，请重新发布。'
  }
  if (status === 'revoked') {
    return reason ? `小程序版本已被撤销：${reason}` : '小程序版本已被撤销。'
  }
  return reason
    ? `小程序发布未完成（${status || receipt.execution_state || 'failed'}）：${reason}`
    : `小程序发布未完成（${status || receipt.execution_state || 'failed'}），请重试。`
}

/**
 * One-click `private` MiniApp publisher targeting `jotmo-extension-publish` Contract v4 (`T-P1-15`).
 */
export class MiniAppPublishClient {
  constructor(
    private readonly post: MiniAppAuthedPost,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly pollOptions: { intervalMs?: number; maxReads?: number } = {},
  ) {}

  async publishDirectory(options: {
    distDir: string
    extensionId?: string
    visibility?: MiniAppVisibility
    channel?: MiniAppPublishChannel
    publisherType?: 'person' | 'team'
    teamId?: number
    derivedFrom?: MiniAppDerivedFromInput
    originContext?: MiniAppOriginContextInput
    creationContext?: CreationContext
    changelog?: string
    idempotencyKey?: string
    signal?: AbortSignal
  }): Promise<MiniAppPrivatePublishResult> {
    const packed = packMiniAppDirectoryToZip(options.distDir)
    const visibility = options.visibility ?? 'private'
    const channel: MiniAppPublishChannel = options.channel ?? 'stable'
    const derivedFrom = options.derivedFrom
    if (derivedFrom) {
      if (options.extensionId) {
        throw new Error('Remix 改版创建新小程序时不能同时指定 extension_id')
      }
      if (channel === 'draft') {
        throw new Error('Remix 改版创建新小程序不能使用 draft 频道')
      }
      if (!SERVER_ALLOCATED_MINIAPP_ID_RE.test(derivedFrom.parent_extension_id) || !derivedFrom.parent_version.trim()) {
        throw new Error('derived_from 必须包含有效的 parent_extension_id (mp-<32hex>) 与 parent_version')
      }
    }
    if (channel === 'draft' && !options.extensionId) {
      throw new Error('发布预览草稿（channel="draft"）必须指定已存在的 extension_id')
    }
    if (options.publisherType === 'team' && (!Number.isSafeInteger(options.teamId) || (options.teamId ?? 0) <= 0)) {
      throw new Error('直接创建团队归属小程序（publisher_type="team"）必须指定有效的 team_id')
    }
    const derivedKey = derivedFrom ? `${derivedFrom.parent_extension_id}@${derivedFrom.parent_version.trim()}` : 'root'
    // Preserve exact legacy idempotency seed for ALL personal publish paths (stable, draft, and Remix)
    // so retries across plugin upgrades resume the exact same publish session; only append team dimension
    // when explicitly publishing under `publisherType === 'team'`.
    const baseSeed = channel === 'stable' && !derivedFrom
      ? `${options.extensionId ?? 'new'}|${packed.sourceManifest.version}|${packed.artifactSha256}`
      : `${options.extensionId ?? 'new'}|${channel}|${derivedKey}|${packed.sourceManifest.version}|${packed.artifactSha256}`
    const idempotencySeed = options.publisherType === 'team'
      ? `${baseSeed}|team:${options.teamId}`
      : baseSeed
    const defaultIdempotencyKey = `miniapp-${sha256Hex(idempotencySeed).slice(0, 32)}`
    const idempotencyKey = options.idempotencyKey ?? defaultIdempotencyKey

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
        ...(channel !== 'stable' ? { channel } : {}),
        ...(options.publisherType === 'team' && options.teamId ? { publisher_type: 'team', team_id: options.teamId } : {}),
        ...(derivedFrom ? {
          derived_from: {
            parent_extension_id: derivedFrom.parent_extension_id,
            parent_version: derivedFrom.parent_version.trim(),
          },
        } : {}),
        ...(options.originContext ? { origin_context: options.originContext } : {}),
        ...(options.creationContext ? { creation_context: options.creationContext } : {}),
        ...(options.changelog ? { changelog: options.changelog } : {}),
        artifact_size: packed.artifactSize,
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        idempotency_key: idempotencyKey,
      },
      options.signal,
    )

    if (!SERVER_ALLOCATED_MINIAPP_ID_RE.test(session.extension_id)) {
      throw new Error(`Publish service returned invalid miniapp extension_id (expected mp-<32hex>): ${session.extension_id}`)
    }

    validateUploadURL(session.upload_url)
    const uploadMethod = (session.upload_method ?? 'PUT').toUpperCase()
    const uploadResp = await this.fetchImpl(session.upload_url, {
      method: uploadMethod,
      headers: {
        'Content-Type': 'application/zip',
        ...(session.upload_headers ?? {}),
      },
      body: packed.zipBytes as unknown as BodyInit,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    })
    if (!uploadResp.ok) {
      throw new Error(`MiniApp ZIP upload failed with HTTP ${uploadResp.status}`)
    }

    let completed = await this.post<MiniAppPublishCompletionReceipt>(
      '/api/v1/extensions/publish-session/complete',
      { publish_session_id: session.publish_session_id },
      options.signal,
    )

    // Gateway waits up to 2s and returns HTTP 202 with status=validating & execution_state=running
    // while async AI safety audit executes. Poll durable status until terminal settlement so
    // callers never mistake an in-flight or rejected audit for a published MiniApp.
    const intervalMs = this.pollOptions.intervalMs ?? MINIAPP_PUBLISH_POLL_INTERVAL_MS
    const maxReads = this.pollOptions.maxReads ?? MINIAPP_PUBLISH_MAX_POLL_READS
    for (
      let reads = 0;
      reads < maxReads
      && completed.status !== 'published'
      && (completed.execution_state === 'running' || (completed.status === 'validating' && completed.execution_state === undefined));
      reads += 1
    ) {
      await sleepWithAbort(intervalMs, options.signal)
      const polled = await this.post<MiniAppPublishCompletionReceipt>(
        '/api/v1/extensions/publish-session/status',
        { publish_session_id: session.publish_session_id },
        options.signal,
      )
      completed = { ...completed, ...polled }
    }

    const finalStatus = completed.status || 'validating'
    const finalExecutionState = completed.execution_state
    const isFailure = MINIAPP_PUBLISH_TERMINAL_FAILURE_STATUSES.has(finalStatus)
      || finalExecutionState === 'failed'
      || finalExecutionState === 'interrupted'
      || finalExecutionState === 'expired'
    if (isFailure) {
      throw new MiniAppPublishRejectedError({
        message: formatMiniAppPublishFailureMessage(completed),
        status: finalStatus,
        publishSessionId: session.publish_session_id,
        extensionId: completed.extension_id || session.extension_id,
        version: completed.version || packed.sourceManifest.version,
        ...(completed.error_code !== undefined ? { errorCode: completed.error_code } : {}),
        ...(completed.audit_reason !== undefined ? { auditReason: completed.audit_reason } : {}),
        ...(completed.audit_categories !== undefined ? { auditCategories: completed.audit_categories } : {}),
        ...(completed.audit_evidence !== undefined ? { auditEvidence: completed.audit_evidence } : {}),
        ...(completed.validation_error_message !== undefined ? { validationErrorMessage: completed.validation_error_message } : {}),
      })
    }

    return {
      publish_session_id: session.publish_session_id,
      extension_id: completed.extension_id || session.extension_id,
      version: completed.version || packed.sourceManifest.version,
      visibility,
      channel,
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      artifact_size: packed.artifactSize,
      status: finalStatus,
      ...(finalExecutionState !== undefined ? { execution_state: finalExecutionState } : {}),
      ...(completed.audit_status !== undefined ? { audit_status: completed.audit_status } : {}),
      ...(completed.audit_risk_level !== undefined ? { audit_risk_level: completed.audit_risk_level } : {}),
      ...(completed.audit_reason !== undefined ? { audit_reason: completed.audit_reason } : {}),
      ...(completed.audit_categories !== undefined ? { audit_categories: completed.audit_categories } : {}),
      ...(completed.audit_evidence !== undefined ? { audit_evidence: completed.audit_evidence } : {}),
      ...(completed.validation_error_code !== undefined ? { validation_error_code: completed.validation_error_code } : {}),
      ...(completed.validation_error_message !== undefined ? { validation_error_message: completed.validation_error_message } : {}),
      ...(completed.error_code !== undefined ? { error_code: completed.error_code } : {}),
      ...(completed.error_message !== undefined ? { error_message: completed.error_message } : {}),
      ...(completed.can_resume !== undefined ? { can_resume: completed.can_resume } : {}),
    }
  }

  async getDetail(extensionId: string, signal?: AbortSignal): Promise<MiniAppDetailResult> {
    if (!SERVER_ALLOCATED_MINIAPP_ID_RE.test(extensionId)) {
      throw new Error(`extension_id 格式无效（应为 mp-<32位小写十六进制>）：${extensionId}`)
    }
    return this.post<MiniAppDetailResult>('/api/v1/miniapps/detail', { extension_id: extensionId }, signal)
  }

  async publishPublic(options: {
    extensionId: string
    version?: string
    name?: string
    description?: string
    ageRating?: string
    publisherType?: 'person' | 'team'
    teamId?: number
    showCreationContext?: boolean
    selectedContextMessageIds?: readonly string[]
    signal?: AbortSignal
  }): Promise<MiniAppPublishPublicResult> {
    if (!SERVER_ALLOCATED_MINIAPP_ID_RE.test(options.extensionId)) {
      throw new Error(`extension_id 格式无效（应为 mp-<32位小写十六进制>）：${options.extensionId}`)
    }
    return this.post<MiniAppPublishPublicResult>(
      '/api/v1/miniapps/visibility/publish',
      {
        extension_id: options.extensionId,
        ...(options.version?.trim() ? { version: options.version.trim() } : {}),
        ...(options.name?.trim() ? { name: options.name.trim() } : {}),
        ...(options.description?.trim() ? { description: options.description.trim() } : {}),
        ...(options.ageRating?.trim() ? { age_rating: options.ageRating.trim() } : {}),
        ...(options.publisherType ? { publisher_type: options.publisherType } : {}),
        ...(options.teamId && options.teamId > 0 ? { team_id: options.teamId } : {}),
        ...(options.showCreationContext !== undefined ? { show_creation_context: options.showCreationContext } : {}),
        ...(options.selectedContextMessageIds !== undefined
          ? { selected_context_message_ids: [...options.selectedContextMessageIds] }
          : {}),
      },
      options.signal,
    )
  }

  async unpublishToPrivate(options: {
    extensionId: string
    signal?: AbortSignal
  }): Promise<MiniAppUnpublishResult> {
    if (!SERVER_ALLOCATED_MINIAPP_ID_RE.test(options.extensionId)) {
      throw new Error(`extension_id 格式无效（应为 mp-<32位小写十六进制>）：${options.extensionId}`)
    }
    return this.post<MiniAppUnpublishResult>(
      '/api/v1/miniapps/visibility/unpublish',
      { extension_id: options.extensionId },
      options.signal,
    )
  }
}
