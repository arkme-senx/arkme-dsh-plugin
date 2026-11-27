// PARITY_SPEC: docs/feature-parity/miniapp-ai-pipelines-v2.md (跨端对齐必读：Stage 4 SDK、静态校验与桌面预览授权契约)
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import {
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  type MiniAppAIDecl,
  type MiniAppEvidenceKind,
  type MiniAppFormatVersion,
  type MiniAppManifestV0,
  type MiniAppPermissionRange,
  type MiniAppPipelineDecl,
  type MiniAppPipelineSetting,
} from './types.js'
import {
  LOCAL_EMBEDDING_DIMENSIONS,
  cosineSimilarity,
  decodeFloat32Base64,
  embedTextDeterministic,
} from './mock-bridge.js'
import type { MiniAppAuthedPost } from './publisher.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const SESSION_ID_RE = /^[a-f0-9]{24,64}$/
const SHA256_RE = /^[a-f0-9]{64}$/
const MAX_ZIP_FILES = 200
const MAX_ZIP_EXTRACTED_BYTES = 6 * 1024 * 1024
const BATCH_CONFIRM_THRESHOLD = 5
const CONFIRMATION_TTL_MS = 60_000

export interface DesktopMiniAppRuntimeInvokeResult {
  ok: true
  result: unknown
}

export interface DesktopMiniAppRuntimeInvokeError {
  ok: false
  code: string
  message: string
  retry_after_ms?: number
}

export type DesktopMiniAppRuntimeInvoke = (
  body: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<DesktopMiniAppRuntimeInvokeResult | DesktopMiniAppRuntimeInvokeError>

export interface DesktopMiniAppGrantInput {
  scope: string
  range: MiniAppPermissionRange
  allowed_topic_uids?: string[]
  allowed_chat_session_uids?: string[]
}

export interface DesktopMiniAppConfirmationPrompt {
  token: string
  operation: string
  title: string
  summary: string
  itemCount: number
  isDestructive: boolean
}

export interface DesktopMiniAppBridgeCallResult {
  requiresConfirmation?: true
  confirmation?: DesktopMiniAppConfirmationPrompt
  reply?: Record<string, unknown>
}

export interface DesktopMiniAppSessionSummary {
  sessionId: string
  sourceKind: 'local' | 'cloud'
  extensionId: string
  name: string
  description: string
  version: string
  formatVersion?: MiniAppFormatVersion
  entry: string
  previewUrl: string
  storageSchemaVersion: number
  grantsConfirmed: boolean
  grantedPermissions: DesktopMiniAppGrantInput[]
  permissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  ai?: MiniAppAIDecl
  pipelines?: MiniAppPipelineDecl[]
  modelOverrides?: Record<string, string>
  pipelineSettings?: Record<string, MiniAppPipelineSetting>
  createdAt: number
}

interface PendingConfirmation {
  token: string
  sessionId: string
  method: string
  payloadHash: string
  expiresAt: number
}

interface DesktopMiniAppSessionInternal extends DesktopMiniAppSessionSummary {
  rootDir: string
  webSha256: string
  installationId: string
  shareRef?: string
  localKV: Map<string, string>
  localCollections: Map<string, {
    collection: string
    doc_id: string
    version: number
    seq: number
    sort_key?: string | undefined
    tags?: string[] | undefined
    summary?: string | undefined
    payload?: Record<string, unknown> | undefined
    vector_hash?: string | undefined
    vector?: Float32Array | undefined
    deleted: boolean
    updated_at: number
  }>
  localCollectionSeq: number
}

export interface ArkmeDesktopMiniAppRuntimeOptions {
  extensionPost: MiniAppAuthedPost
  runtimeInvoke: DesktopMiniAppRuntimeInvoke
  currentUserId: () => Promise<number | undefined>
  /** DSH host web port — used ONLY for CSP `frame-ancestors`; preview server ALWAYS binds its own isolated port. */
  webPort: number
  /** JSON map or Record of trusted Ed25519 public keys (`signing_key_id -> base64/PEM`). */
  trustedSigningKeys?: string | Readonly<Record<string, string>>
  cacheDirectory?: string
  fetchImpl?: typeof fetch
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

const VALID_EVIDENCE_KINDS = new Set<MiniAppEvidenceKind>([
  'record',
  'recording',
  'call',
  'chat_message',
  'arrangement',
])

const ALL_ONLY_GRANT_SCOPES = new Set([
  'person:read',
  'recording:read',
  'call:read',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
])

const VALID_CHAT_RANGES = new Set<MiniAppPermissionRange>([
  'selected_chats',
  'direct_only',
  'group_only',
  'all',
])

const SEMANTIC_SOURCE_TO_SCOPE: Record<string, string> = {
  record: 'record:read',
  recording: 'recording:read',
  chat: 'chat:read',
}

function defaultRangeForManifestScope(scope: string, explicit?: string): string {
  if (explicit && explicit.trim() !== '') return explicit.trim()
  if (scope === 'chat:read') return 'selected_chats'
  if (ALL_ONLY_GRANT_SCOPES.has(scope)) return 'all'
  return 'created_by_app'
}

function isMultimodalCompleteParams(method: string, params: Record<string, unknown>): boolean {
  if (method === 'mp.ai.multimodalComplete') return true
  if (typeof params.slot === 'string' && params.slot.trim() === 'multimodal.understand') return true
  if (Array.isArray(params.attachments) && params.attachments.length > 0) return true
  return false
}

const METHOD_TO_OPERATION_ID: Record<string, string> = {
  'mp.ai.complete': 'aiComplete',
  'mp.ai.multimodalComplete': 'aiMultimodalComplete',
  'mp.ai.embed': 'aiEmbed',
  'mp.data.topic.list': 'listRecordContainers',
  'mp.data.topic.resolve': 'resolveRecordContainers',
  'mp.data.record.query': 'queryRecordsTimeline',
  'mp.data.record.search': 'searchRecords',
  'mp.data.record.batchGet': 'batchGetRecords',
  'mp.data.record.create': 'createRecords',
  'mp.data.person.resolve': 'resolvePeople',
  'mp.data.arrangement.query': 'queryArrangements',
  'mp.data.arrangement.batchGet': 'batchGetArrangements',
  'mp.data.arrangement.create': 'createArrangements',
  'mp.data.arrangement.update': 'updateArrangements',
  'mp.data.arrangement.transition': 'transitionArrangements',
  'mp.data.arrangement.delete': 'deleteArrangements',
  'mp.data.semantic.search': 'semanticSearch',
  'mp.data.recording.query': 'queryRecordings',
  'mp.data.recording.batchGet': 'batchGetRecordings',
  'mp.data.recording.transcript': 'queryRecordingTranscript',
  'mp.data.recording.summaries': 'queryRecordingSummaries',
  'mp.data.recording.summaryRead': 'readRecordingSummary',
  'mp.data.recording.resolveSpeakers': 'resolveRecordingSpeakers',
  'mp.data.call.query': 'queryCalls',
  'mp.data.call.batchGet': 'batchGetCalls',
  'mp.data.call.transcript': 'queryCallTranscript',
  'mp.data.chat.listConversations': 'listChatConversations',
  'mp.data.chat.queryConversations': 'queryChatConversations',
  'mp.data.chat.resolveConversations': 'resolveChatConversations',
  'mp.data.chat.queryMessages': 'queryChatMessages',
  'mp.data.chat.searchMessages': 'searchChatMessages',
  'mp.data.chat.batchGetMessages': 'batchGetChatMessages',
  'mp.data.chat.readContext': 'readChatMessageContext',
  'mp.data.chat.listMembers': 'listChatMembers',
  'mp.data.chat.listMessageSources': 'listChatMessageSources',
  'mp.data.chat.readMessageChanges': 'readChatMessageChanges',
  'mp.data.chat.readMessageContent': 'readChatMessageContent',
  'mp.pipeline.list': 'listMiniAppPipelines',
  'mp.pipeline.trigger': 'triggerMiniAppPipeline',
  'mp.pipeline.cancel': 'cancelMiniAppPipeline',
  'mp.pipeline.getStatus': 'getMiniAppPipelineStatus',
}

const METHOD_TO_REQUIRED_SCOPE: Record<string, string> = {
  'mp.storage.get': 'storage:private',
  'mp.storage.set': 'storage:private',
  'mp.storage.remove': 'storage:private',
  'mp.storage.listKeys': 'storage:private',
  'mp.storage.getMeta': 'storage:private',
  'mp.storage.commitMigration': 'storage:private',
  'mp.collection.upsert': 'storage:private',
  'mp.collection.delete': 'storage:private',
  'mp.collection.query': 'storage:private',
  'mp.collection.sync': 'storage:private',
  'mp.collection.vectorSearch': 'storage:private',
  'mp.collection.beginMigration': 'storage:private',
  'mp.collection.commitMigration': 'storage:private',
  'mp.collection.abortMigration': 'storage:private',
  'mp.media.pickImage': 'media:pick',
  'mp.media.pickVideo': 'media:pick',
  'mp.media.takePhoto': 'media:camera',
  'mp.media.scanCode': 'media:camera',
  'mp.media.recordAudio': 'media:microphone',
  'mp.ai.complete': 'ai:complete',
  'mp.ai.multimodalComplete': 'ai:multimodal',
  'mp.ai.embed': 'ai:embed',
  'mp.data.topic.list': 'topic:read',
  'mp.data.topic.resolve': 'topic:read',
  'mp.data.record.query': 'record:read',
  'mp.data.record.search': 'record:read',
  'mp.data.record.batchGet': 'record:read',
  'mp.data.record.create': 'record:write',
  'mp.data.person.resolve': 'person:read',
  'mp.data.arrangement.query': 'arrangement:read',
  'mp.data.arrangement.batchGet': 'arrangement:read',
  'mp.data.arrangement.create': 'arrangement:write',
  'mp.data.arrangement.update': 'arrangement:write',
  'mp.data.arrangement.transition': 'arrangement:write',
  'mp.data.arrangement.delete': 'arrangement:delete',
  'mp.data.recording.query': 'recording:read',
  'mp.data.recording.batchGet': 'recording:read',
  'mp.data.recording.transcript': 'recording:read',
  'mp.data.recording.summaries': 'recording:read',
  'mp.data.recording.summaryRead': 'recording:read',
  'mp.data.recording.resolveSpeakers': 'recording:read',
  'mp.data.call.query': 'call:read',
  'mp.data.call.batchGet': 'call:read',
  'mp.data.call.transcript': 'call:read',
  'mp.data.chat.listConversations': 'chat:read',
  'mp.data.chat.queryConversations': 'chat:read',
  'mp.data.chat.resolveConversations': 'chat:read',
  'mp.data.chat.queryMessages': 'chat:read',
  'mp.data.chat.searchMessages': 'chat:read',
  'mp.data.chat.batchGetMessages': 'chat:read',
  'mp.data.chat.readContext': 'chat:read',
  'mp.data.chat.listMembers': 'chat:read',
  'mp.data.chat.listMessageSources': 'chat:read',
  'mp.data.chat.readMessageChanges': 'chat:read',
  'mp.data.chat.readMessageContent': 'chat:read',
  'mp.pipeline.list': 'pipeline:run',
  'mp.pipeline.trigger': 'pipeline:run',
  'mp.pipeline.cancel': 'pipeline:run',
  'mp.pipeline.getStatus': 'pipeline:run',
}

const DESKTOP_UNSUPPORTED_MEDIA_MESSAGES: Record<string, string> = {
  'mp.media.pickImage': '桌面端预览暂不支持系统相册选图（mp.media.pickImage），请在即我 iOS App 真机体验',
  'mp.media.pickVideo': '桌面端预览暂不支持系统视频选取（mp.media.pickVideo），请在即我 iOS App 真机体验',
  'mp.media.takePhoto': '桌面端预览不支持移动端相机拍照（mp.media.takePhoto），请在即我 iOS App 真机体验',
  'mp.media.recordAudio': '桌面端预览不支持移动端语音录制与转写（mp.media.recordAudio），请在即我 iOS App 真机体验',
  'mp.media.scanCode': '桌面端预览不支持移动端扫码（mp.media.scanCode），请在即我 iOS App 真机体验',
}

/** Aligned with `arkme.theme.v1` (`MiniAppThemeBridge.swift`). */
const DEFAULT_THEME_TOKENS = {
  page: '#F7F8FA',
  surface: '#FFFFFF',
  primary_text: '#181A1F',
  secondary_text: '#6B7280',
  tertiary_text: '#9CA3AF',
  chip: '#EEF0F6',
  border: '#E5E7EB',
  accent: '#5B6FE6',
  corner_radius: 12,
  is_dark: false,
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function sanitizeRelativeEntryPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normalized === '' || normalized.includes('\0') || normalized.startsWith('/')) {
    throw new Error(`非法包内路径: ${rawPath}`)
  }
  const parts = normalized.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`非法包内路径穿越: ${rawPath}`)
  }
  return normalized
}

function parseTrustedKeys(input: string | Readonly<Record<string, string>> | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  if (!input) return out
  let obj: Record<string, unknown>
  if (typeof input === 'string') {
    if (input.trim() === '') return out
    const parsed = JSON.parse(input) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
    obj = parsed as Record<string, unknown>
  } else {
    obj = input as Record<string, unknown>
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim() !== '') {
      out.set(k.trim(), v.trim())
    }
  }
  return out
}

function decodeEd25519PublicKey(value: string) {
  if (value.includes('BEGIN PUBLIC KEY')) return createPublicKey(value)
  const decoded = Buffer.from(value, 'base64')
  if (decoded.byteLength === 32) {
    return createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: decoded.toString('base64url') },
      format: 'jwk',
    })
  }
  return createPublicKey({ key: decoded, format: 'der', type: 'spki' })
}

/**
 * Verifies Contract v4 Ed25519 signature for `arkme-miniapp` cloud packages,
 * matching iOS `MiniAppSignatureVerifier` and `jotmo-extension-publish` signer.
 */
export function verifyMiniAppResolutionSignature(
  resolution: {
    extension_id: string
    version: string
    artifact_sha256: string
    manifest_sha256: string
    published_at: number
    signing_key_id: string
    signature: string
  },
  trustedKeys: ReadonlyMap<string, string>,
): void {
  if (
    !MINIAPP_ID_RE.test(resolution.extension_id) ||
    resolution.version.trim() === '' ||
    !SHA256_RE.test(resolution.artifact_sha256) ||
    !SHA256_RE.test(resolution.manifest_sha256) ||
    !Number.isSafeInteger(resolution.published_at) ||
    resolution.published_at <= 0 ||
    resolution.signing_key_id.trim() === '' ||
    resolution.signature.trim() === ''
  ) {
    throw new Error('小程序签名信封字段不完整或格式无效')
  }
  const keyMaterial = trustedKeys.get(resolution.signing_key_id)
  if (!keyMaterial) {
    throw new Error(`不信任的小程序签名密钥：${resolution.signing_key_id}`)
  }
  const canonical = JSON.stringify({
    format_version: 4,
    artifact_kind: ARKME_MINIAPP_FORMAT,
    extension_id: resolution.extension_id,
    version: resolution.version,
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: resolution.artifact_sha256,
    manifest_sha256: resolution.manifest_sha256,
    published_at: resolution.published_at,
    signing_key_id: resolution.signing_key_id,
  })
  let valid = false
  try {
    valid = verifySignature(
      null,
      Buffer.from(canonical, 'utf8'),
      decodeEd25519PublicKey(keyMaterial),
      Buffer.from(resolution.signature, 'base64'),
    )
  } catch {
    valid = false
  }
  if (!valid) {
    throw new Error('小程序安装包 Ed25519 签名校验失败')
  }
}

/**
 * Pure Node.js safe ZIP extractor (STORED + DEFLATED) with zip-slip, symlink,
 * file-count, and uncompressed-size limits.
 */
export function extractMiniAppZipSafely(zipBuffer: Buffer, destDir: string): string[] {
  let eocdOffset = -1
  const minOffset = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('小程序安装包 ZIP 格式无效（缺少 EOCD 记录）')
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  if (totalEntries > MAX_ZIP_FILES) {
    throw new Error(`小程序安装包文件数超限: ${totalEntries} > ${MAX_ZIP_FILES}`)
  }

  mkdirSync(destDir, { recursive: true })
  const realDest = realpathSync(destDir)
  const extracted: string[] = []
  let totalBytes = 0
  let cursor = cdOffset

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('小程序安装包中央目录损坏')
    }
    const method = zipBuffer.readUInt16LE(cursor + 10)
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20)
    const nameLen = zipBuffer.readUInt16LE(cursor + 28)
    const extraLen = zipBuffer.readUInt16LE(cursor + 30)
    const commentLen = zipBuffer.readUInt16LE(cursor + 32)
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42)
    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    const unixMode = (externalAttr >>> 16) & 0o170000
    if (unixMode === 0o120000) {
      throw new Error(`小程序安装包禁止包含符号链接: ${rawName}`)
    }
    if (rawName.endsWith('/')) continue

    const relPath = sanitizeRelativeEntryPath(rawName)
    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`小程序安装包本地文件头损坏: ${relPath}`)
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)

    let content: Buffer
    if (method === 0) {
      content = compressed
    } else if (method === 8) {
      content = inflateRawSync(compressed)
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method}): ${relPath}`)
    }

    totalBytes += content.byteLength
    if (totalBytes > MAX_ZIP_EXTRACTED_BYTES) {
      throw new Error(`小程序解压总大小超限 (> ${MAX_ZIP_EXTRACTED_BYTES} bytes)`)
    }

    const outPath = path.resolve(realDest, relPath)
    const relCheck = path.relative(realDest, outPath)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error(`小程序安装包路径越界: ${rawName}`)
    }
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, content)
    extracted.push(relPath)
  }

  return extracted
}

function buildDesktopBridgeScript(sessionId: string): string {
  return `(function () {
  if (typeof window === 'undefined') return;
  if (window.__ARKME_DESKTOP_MP_INSTALLED__) return;
  window.__ARKME_DESKTOP_MP_INSTALLED__ = true;

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var MAX_STORAGE_BATCH_KEYS = 20;
  var MAX_STORAGE_BATCH_BYTES = 192 * 1024;
  var DEFAULT_TIMEOUT_MS = 15000;
  var AI_TIMEOUT_MS = 95000;
  var VECTOR_TIMEOUT_MS = 30000;
  var MODAL_TIMEOUT_MS = 120000;
  var MAX_RATE_LIMIT_RETRIES = 2;

  var pending = new Map();
  var listeners = new Map();
  var seq = 0;
  var epoch = Math.random().toString(36).slice(2, 8);
  var externalReceiver = typeof window.__ARKME_BRIDGE_RECEIVE__ === 'function' ? window.__ARKME_BRIDGE_RECEIVE__ : null;
  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function byteLength(str) {
    if (encoder) return encoder.encode(str).byteLength;
    return unescape(encodeURIComponent(str)).length;
  }

  function notifyParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, '*');
      }
    } catch (_) {}
  }

  function makeBridgeError(code, message, meta) {
    var err = new Error(message || 'Bridge call failed');
    err.name = 'MiniAppBridgeError';
    err.code = code || 'upstream_unavailable';
    err.meta = meta || {};
    return err;
  }

  var pendingDataChangedOrder = [];
  var pendingDataChangedByCategory = Object.create(null);

  function clonePayload(entry) {
    var out = Object.assign({}, entry);
    if (Array.isArray(entry.collections)) out.collections = entry.collections.slice();
    if (Array.isArray(entry.entity_uids)) out.entity_uids = entry.entity_uids.slice();
    return out;
  }

  function mergeUniqueStrings(a, b) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < a.length; i += 1) {
      if (typeof a[i] === 'string' && !seen[a[i]]) { seen[a[i]] = true; out.push(a[i]); }
    }
    for (var j = 0; j < b.length; j += 1) {
      if (typeof b[j] === 'string' && !seen[b[j]]) { seen[b[j]] = true; out.push(b[j]); }
    }
    return out;
  }

  function mergePendingDataChanged(next) {
    if (!next || typeof next !== 'object') return;
    var cat = (typeof next.category === 'string' && next.category.trim() !== '') ? next.category.trim() : 'unknown';
    var existing = pendingDataChangedByCategory[cat];
    if (cat === 'collection') {
      var nextCols = Array.isArray(next.collections) ? next.collections : (Array.isArray(next.entity_uids) ? next.entity_uids : []);
      var nextSeq = typeof next.latest_seq === 'number' && isFinite(next.latest_seq) ? next.latest_seq : 0;
      var nextFull = next.full_resync_required === true;
      if (!existing) {
        pendingDataChangedOrder.push(cat);
        var created = Object.assign({}, next, {
          category: 'collection',
          collections: mergeUniqueStrings(nextCols, []),
          entity_uids: mergeUniqueStrings(nextCols, []),
          latest_seq: nextSeq
        });
        if (nextFull) created.full_resync_required = true;
        else delete created.full_resync_required;
        pendingDataChangedByCategory[cat] = created;
        return;
      }
      var mergedCols = mergeUniqueStrings(existing.collections || [], nextCols);
      var mergedFull = existing.full_resync_required === true || nextFull;
      var mergedSeq = nextFull ? nextSeq : Math.max(existing.latest_seq || 0, nextSeq);
      var updated = Object.assign({}, existing, next, {
        category: 'collection',
        collections: mergedCols,
        entity_uids: mergedCols.slice(),
        latest_seq: mergedSeq
      });
      if (mergedFull) updated.full_resync_required = true;
      else delete updated.full_resync_required;
      pendingDataChangedByCategory[cat] = updated;
      return;
    }

    var nextUids = Array.isArray(next.entity_uids) ? next.entity_uids : [];
    if (!existing) {
      pendingDataChangedOrder.push(cat);
      var nonCol = Object.assign({}, next);
      if (typeof next.category === 'string' && next.category.trim() !== '') nonCol.category = cat;
      if (Array.isArray(next.entity_uids)) nonCol.entity_uids = mergeUniqueStrings(nextUids, []);
      pendingDataChangedByCategory[cat] = nonCol;
      return;
    }
    var mergedUids = mergeUniqueStrings(existing.entity_uids || [], nextUids);
    var updatedNonCol = Object.assign({}, existing, next);
    if (typeof next.category === 'string' && next.category.trim() !== '') updatedNonCol.category = cat;
    if (mergedUids.length > 0 || Array.isArray(existing.entity_uids) || Array.isArray(next.entity_uids)) {
      updatedNonCol.entity_uids = mergedUids;
    }
    pendingDataChangedByCategory[cat] = updatedNonCol;
  }

  function snapshotPendingDataChanged() {
    var list = [];
    for (var i = 0; i < pendingDataChangedOrder.length; i += 1) {
      var entry = pendingDataChangedByCategory[pendingDataChangedOrder[i]];
      if (entry) list.push(clonePayload(entry));
    }
    return list;
  }

  function clearPendingDataChanged() {
    pendingDataChangedOrder = [];
    pendingDataChangedByCategory = Object.create(null);
  }

  function handleIncoming(msg) {
    if (!msg || msg.v !== 1 || msg.source !== 'host') return;
    if (msg.type === 'event' || msg.type === 'capabilities') {
      var name = msg.type === 'event' ? (msg.event || msg.method || '') : (msg.method || 'capabilities.changed');
      var data = msg.type === 'event' ? (msg.payload || msg.params || {}) : (msg.params || {});
      var set = listeners.get(name);
      if (!set || set.size === 0) {
        if (msg.type === 'event' && name === 'data.changed') {
          mergePendingDataChanged(data);
        }
        return;
      }
      set.forEach(function (fn) { try { fn(data); } catch (_) {} });
      return;
    }
    if (msg.type === 'response' && msg.id) {
      var entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.result && msg.result.ok) {
        entry.resolve(msg.result.data);
      } else {
        var e = msg.result && msg.result.error;
        entry.reject(makeBridgeError(
          e && e.code ? e.code : 'upstream_unavailable',
          e && e.message ? e.message : 'Bridge call failed',
          (msg.result && msg.result.meta) || {}
        ));
      }
    }
  }

  function dispatch(raw) {
    var msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    try { handleIncoming(msg); } catch (_) {}
    if (typeof externalReceiver === 'function') {
      try { externalReceiver(msg); } catch (_) {}
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.__arkme_miniapp_bridge_res__ !== true || data.sessionId !== SESSION_ID) return;
    if (data.reply) dispatch(data.reply);
  });

  try {
    Object.defineProperty(window, '__ARKME_BRIDGE_RECEIVE__', {
      configurable: true,
      enumerable: true,
      get: function () { return dispatch; },
      set: function (fn) {
        externalReceiver = typeof fn === 'function' ? fn : null;
        if (externalReceiver && pendingDataChangedOrder.length > 0) {
          var replays = snapshotPendingDataChanged();
          for (var i = 0; i < replays.length; i += 1) {
            try {
              externalReceiver({
                v: 1,
                type: 'event',
                source: 'host',
                target: 'web',
                event: 'data.changed',
                payload: replays[i]
              });
            } catch (_) {}
          }
        }
      }
    });
  } catch (_) {
    window.__ARKME_BRIDGE_RECEIVE__ = dispatch;
  }

  function postEnvelope(rawOrObj) {
    var envelope = typeof rawOrObj === 'string' ? JSON.parse(rawOrObj) : rawOrObj;
    var startedAt = Date.now();
    var method = envelope && envelope.method ? String(envelope.method) : (envelope && envelope.type ? String(envelope.type) : 'unknown');

    if (!window.parent || window.parent === window) {
      if (envelope && envelope.id) {
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: 'MiniApp must run inside Arkme Desktop Player' }, meta: {} }
          });
        });
      }
      return;
    }

    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.toast' ||
      method === 'mp.ui.setTitle' ||
      method === 'mp.ui.close' ||
      method === 'mp.ui.shareMiniApp' ||
      method === 'mp.ui.saveImage' ||
      method === 'mp.ui.openEvidence'
    )) {
      var params = envelope.params || {};
      if (method === 'mp.ui.openEvidence') {
        var evKind = typeof params.kind === 'string' ? params.kind.trim() : '';
        var evUid = typeof params.uid === 'string' ? params.uid.trim() : '';
        var validEv = evKind === 'record' || evKind === 'recording' || evKind === 'call' || evKind === 'chat_message' || evKind === 'arrangement';
        if (!validEv || !evUid) {
          notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: false, code: 'invalid_request', message: 'Invalid evidence target', durationMs: Date.now() - startedAt });
          Promise.resolve().then(function () {
            dispatch({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
              result: { ok: false, data: null, error: { code: 'invalid_request', message: 'mp.ui.openEvidence requires valid kind and non-empty uid' }, meta: {} }
            });
          });
          return;
        }
      }
      notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: params });
      var data = method === 'mp.ui.toast' ? { shown: true }
        : method === 'mp.ui.setTitle' ? { title: String(params.title || '') }
        : method === 'mp.ui.close' ? { closed: true }
        : method === 'mp.ui.saveImage' ? { saved: true }
        : method === 'mp.ui.openEvidence' ? Object.assign(
            { opened: true, kind: String(params.kind).trim(), uid: String(params.uid).trim(), preview_mode: 'desktop' },
            typeof params.sub_anchor === 'string' && params.sub_anchor.trim()
              ? { sub_anchor: params.sub_anchor.trim() }
              : (params.sub_anchor && typeof params.sub_anchor === 'object' && !Array.isArray(params.sub_anchor)
                ? { sub_anchor: params.sub_anchor }
                : {})
          )
        : { shared: true };
      notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
      Promise.resolve().then(function () {
        dispatch({
          v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
          result: { ok: true, data: data, error: null, meta: {} }
        });
      });
      return;
    }

    notifyParent({
      __arkme_miniapp_bridge_req__: true,
      sessionId: SESSION_ID,
      envelope: envelope,
      startedAt: startedAt
    });
  }

  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.ArkmeMiniAppBridge = {
    postMessage: function (payload) { postEnvelope(payload); }
  };

  function defaultTimeoutFor(method) {
    if (method === 'mp.ai.complete' || method === 'mp.ai.multimodalComplete') return AI_TIMEOUT_MS;
    if (method === 'mp.ai.embed' || method === 'mp.collection.vectorSearch' || method === 'mp.data.semantic.search') return VECTOR_TIMEOUT_MS;
    if (
      method.indexOf('mp.media.') === 0 ||
      method === 'mp.data.arrangement.delete' ||
      method === 'mp.data.arrangement.update' ||
      method === 'mp.data.arrangement.transition' ||
      method === 'mp.data.record.create' ||
      method === 'mp.pipeline.trigger'
    ) return MODAL_TIMEOUT_MS;
    return DEFAULT_TIMEOUT_MS;
  }

  function callOnce(method, params, timeoutMs) {
    seq += 1;
    var id = 'mp_desktop_' + epoch + '_' + seq;
    var waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : defaultTimeoutFor(method);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(makeBridgeError('timeout', 'Bridge request timed out: ' + method, {}));
      }, waitMs);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      postEnvelope({
        v: 1, type: 'request', id: id, source: 'web', target: 'host',
        method: method, params: params === undefined ? {} : params
      });
    });
  }

  function call(method, params, timeoutMs) {
    var attempt = 0;
    function run() {
      return callOnce(method, params, timeoutMs).catch(function (err) {
        if (err && err.code === 'rate_limited' && attempt < MAX_RATE_LIMIT_RETRIES) {
          attempt += 1;
          var rawDelay = err.meta && typeof err.meta.retry_after_ms === 'number' ? err.meta.retry_after_ms : 1000;
          var delay = Math.min(Math.max(0, rawDelay), 60000);
          return new Promise(function (r) { setTimeout(r, delay); }).then(run);
        }
        throw err;
      });
    }
    return run();
  }

  function onEvent(eventName, listener) {
    if (typeof listener !== 'function') return function () {};
    var set = listeners.get(eventName);
    if (!set) { set = new Set(); listeners.set(eventName, set); }
    set.add(listener);
    if (eventName === 'data.changed' && pendingDataChangedOrder.length > 0) {
      var replays = snapshotPendingDataChanged();
      clearPendingDataChanged();
      Promise.resolve().then(function () {
        if (!set.has(listener)) return;
        for (var i = 0; i < replays.length; i += 1) {
          if (!set.has(listener)) return;
          try { listener(replays[i]); } catch (_) {}
        }
      });
    }
    return function () { set.delete(listener); };
  }

  function ready() { postEnvelope({ v: 1, type: 'ready', source: 'web', target: 'host' }); }

  function storageGet(params) {
    var keys = Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []);
    var merged = {};
    function fetchChunk(chunk) {
      if (chunk.length === 0) return Promise.resolve();
      return call('mp.storage.get', { keys: chunk }).then(function (res) {
        if (res && res.items && typeof res.items === 'object') Object.assign(merged, res.items);
      });
    }
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) { chain = chain.then(function () { return fetchChunk(slice); }); })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return { items: merged }; });
  }

  function storageSet(params, maybeValue) {
    var itemsObj = typeof params === 'string' && typeof maybeValue === 'string'
      ? (function () { var o = {}; o[params] = maybeValue; return o; })()
      : (params && params.items && typeof params.items === 'object' ? params.items : {});
    var entries = Object.entries(itemsObj);
    var batch = {};
    var count = 0;
    var bytes = 2;
    var batches = [];
    for (var i = 0; i < entries.length; i += 1) {
      var k = entries[i][0];
      var v = entries[i][1];
      var entryBytes = byteLength(JSON.stringify(k)) + byteLength(JSON.stringify(v)) + 2;
      if (count > 0 && (count >= MAX_STORAGE_BATCH_KEYS || bytes + entryBytes > MAX_STORAGE_BATCH_BYTES)) {
        batches.push(batch); batch = {}; count = 0; bytes = 2;
      }
      batch[k] = v; count += 1; bytes += entryBytes;
    }
    if (count > 0) batches.push(batch);
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    batches.forEach(function (b) {
      chain = chain.then(function () {
        return call('mp.storage.set', { items: b }).then(function (res) { latest = res || latest; });
      });
    });
    return chain.then(function () { return latest; });
  }

  if (!window.mp) {
    window.mp = {
      call: call,
      ready: ready,
      onEvent: onEvent,
      capabilities: function () { return call('__bridge.capabilities.get', {}); },
      ui: {
        toast: function (p) { return call('mp.ui.toast', typeof p === 'string' ? { message: p } : (p || {})); },
        setTitle: function (p) { return call('mp.ui.setTitle', typeof p === 'string' ? { title: p } : (p || {})); },
        getTheme: function () { return call('mp.ui.getTheme', {}); },
        shareMiniApp: function () { return call('mp.ui.shareMiniApp', {}); },
        saveImage: function (p) { return call('mp.ui.saveImage', p || {}); },
        openEvidence: function (p) { return call('mp.ui.openEvidence', p || {}); },
        close: function () { return call('mp.ui.close', {}); }
      },
      media: {
        pickImage: function () { return call('mp.media.pickImage', {}); },
        takePhoto: function () { return call('mp.media.takePhoto', {}); },
        recordAudio: function (p) { return call('mp.media.recordAudio', p || {}); },
        scanCode: function () { return call('mp.media.scanCode', {}); },
        pickVideo: function (p) { return call('mp.media.pickVideo', p || {}); }
      },
      storage: {
        get: storageGet,
        set: storageSet,
        remove: function (p) { return call('mp.storage.remove', Array.isArray(p) ? { keys: p } : (p || {})); },
        listKeys: function (p) { return call('mp.storage.listKeys', p || {}); },
        getMeta: function () { return call('mp.storage.getMeta', {}); },
        commitMigration: function (p) { return call('mp.storage.commitMigration', p || {}); }
      },
      collection: {
        upsert: function (p) { return call('mp.collection.upsert', p || {}); },
        delete: function (p) { return call('mp.collection.delete', p || {}); },
        query: function (p) { return call('mp.collection.query', p || {}); },
        sync: function (p) { return call('mp.collection.sync', p || {}); },
        vectorSearch: function (p) { return call('mp.collection.vectorSearch', p || {}); },
        beginMigration: function (p) { return call('mp.collection.beginMigration', p || {}); },
        commitMigration: function (p) { return call('mp.collection.commitMigration', p || {}); },
        abortMigration: function (p) { return call('mp.collection.abortMigration', p || {}); },
        resync: function (p) {
          var opts = p || {};
          var col = typeof opts.collection === 'string' ? opts.collection.trim() : '';
          if (!col) {
            return Promise.reject({ code: 'invalid_request', message: 'collection is required for mp.collection.resync()' });
          }
          var limit = opts.limit || 100;
          var initialAnchor = typeof opts.anchor_seq === 'number' ? opts.anchor_seq : null;
          function runPass(attempt, explicitAnchor) {
            var byId = Object.create(null);
            var storedSchemaVersion = 0;
            var initPromise = explicitAnchor !== null
              ? Promise.resolve({ latest_seq: explicitAnchor })
              : call('mp.collection.sync', { collection: col, since_seq: 0, limit: 1 });
            return initPromise.then(function (headRes) {
              var anchor = (headRes && typeof headRes.latest_seq === 'number') ? headRes.latest_seq : 0;
              storedSchemaVersion = (headRes && typeof headRes.stored_schema_version === 'number') ? headRes.stored_schema_version : 0;
              function pullQuery(cursor) {
                var q = { collection: col, limit: limit };
                if (cursor) q.cursor = cursor;
                return call('mp.collection.query', q).then(function (qRes) {
                  if (qRes && typeof qRes.stored_schema_version === 'number') storedSchemaVersion = qRes.stored_schema_version;
                  var items = (qRes && Array.isArray(qRes.items)) ? qRes.items : [];
                  for (var i = 0; i < items.length; i++) byId[items[i].doc_id] = items[i];
                  if (qRes && qRes.has_more && qRes.next_cursor) return pullQuery(qRes.next_cursor);
                  return anchor;
                });
              }
              function catchUp(sinceSeq) {
                return call('mp.collection.sync', { collection: col, since_seq: sinceSeq, limit: limit }).then(function (sRes) {
                  if (sRes && sRes.full_resync_required) {
                    if (attempt < 2) {
                      var nextAnchor = (typeof sRes.latest_seq === 'number') ? sRes.latest_seq : null;
                      return runPass(attempt + 1, nextAnchor);
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'collection reset during resync; please retry' });
                  }
                  var items = (sRes && Array.isArray(sRes.items)) ? sRes.items : [];
                  var nextSince = sinceSeq;
                  for (var i = 0; i < items.length; i++) {
                    var doc = items[i];
                    if (doc.deleted) delete byId[doc.doc_id]; else byId[doc.doc_id] = doc;
                    if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq;
                  }
                  if (sRes && sRes.has_more && nextSince > sinceSeq) return catchUp(nextSince);
                  var finalSeq = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : nextSince;
                  var list = [];
                  for (var k in byId) if (Object.prototype.hasOwnProperty.call(byId, k)) list.push(byId[k]);
                  return { items: list, latest_seq: finalSeq, stored_schema_version: storedSchemaVersion };
                });
              }
              return pullQuery('').then(function (a) { return catchUp(a); });
            });
          }
          return runPass(0, initialAnchor);
        }
      },
      ai: {
        complete: function (p) { return call('mp.ai.complete', p || {}); },
        embed: function (p) { return call('mp.ai.embed', p || {}); }
      },
      data: {
        topic: {
          list: function (p) { return call('mp.data.topic.list', p || {}); },
          resolve: function (p) { return call('mp.data.topic.resolve', p || {}); }
        },
        record: {
          query: function (p) { return call('mp.data.record.query', p || {}); },
          search: function (p) { return call('mp.data.record.search', p || {}); },
          batchGet: function (p) { return call('mp.data.record.batchGet', p || {}); },
          create: function (p) { return call('mp.data.record.create', p || {}); }
        },
        person: {
          resolve: function (p) { return call('mp.data.person.resolve', p || {}); }
        },
        arrangement: {
          query: function (p) { return call('mp.data.arrangement.query', p || {}); },
          batchGet: function (p) { return call('mp.data.arrangement.batchGet', p || {}); },
          create: function (p) { return call('mp.data.arrangement.create', p || {}); },
          update: function (p) { return call('mp.data.arrangement.update', p || {}); },
          transition: function (p) { return call('mp.data.arrangement.transition', p || {}); },
          delete: function (p) { return call('mp.data.arrangement.delete', p || {}); }
        },
        semantic: {
          search: function (p) { return call('mp.data.semantic.search', p || {}); }
        },
        recording: {
          query: function (p) { return call('mp.data.recording.query', p || {}); },
          batchGet: function (p) { return call('mp.data.recording.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.recording.transcript', p || {}); },
          summaries: function (p) { return call('mp.data.recording.summaries', p || {}); },
          summaryRead: function (p) { return call('mp.data.recording.summaryRead', p || {}); },
          resolveSpeakers: function (p) { return call('mp.data.recording.resolveSpeakers', p || {}); }
        },
        call: {
          query: function (p) { return call('mp.data.call.query', p || {}); },
          batchGet: function (p) { return call('mp.data.call.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.call.transcript', p || {}); }
        },
        chat: {
          listConversations: function (p) { return call('mp.data.chat.listConversations', p || {}); },
          queryConversations: function (p) { return call('mp.data.chat.queryConversations', p || {}); },
          resolveConversations: function (p) { return call('mp.data.chat.resolveConversations', p || {}); },
          queryMessages: function (p) { return call('mp.data.chat.queryMessages', p || {}); },
          searchMessages: function (p) { return call('mp.data.chat.searchMessages', p || {}); },
          batchGetMessages: function (p) { return call('mp.data.chat.batchGetMessages', p || {}); },
          readContext: function (p) { return call('mp.data.chat.readContext', p || {}); },
          listMembers: function (p) { return call('mp.data.chat.listMembers', p || {}); },
          listMessageSources: function (p) { return call('mp.data.chat.listMessageSources', p || {}); },
          readMessageChanges: function (p) { return call('mp.data.chat.readMessageChanges', p || {}); },
          readMessageContent: function (p) { return call('mp.data.chat.readMessageContent', p || {}); }
        }
      },
      pipeline: {
        list: function () { return call('mp.pipeline.list', {}); },
        trigger: function (p) { return call('mp.pipeline.trigger', p || {}); },
        cancel: function (p) { return call('mp.pipeline.cancel', p || {}); },
        getStatus: function (p) { return call('mp.pipeline.getStatus', p || {}); }
      }
    };
  }
})();`
}

function injectDesktopPreviewHead(html: string): string {
  const themeStyle = `<style data-arkme-theme="v1">:root{--arkme-page:${DEFAULT_THEME_TOKENS.page};--arkme-surface:${DEFAULT_THEME_TOKENS.surface};--arkme-primary-text:${DEFAULT_THEME_TOKENS.primary_text};--arkme-secondary-text:${DEFAULT_THEME_TOKENS.secondary_text};--arkme-tertiary-text:${DEFAULT_THEME_TOKENS.tertiary_text};--arkme-chip:${DEFAULT_THEME_TOKENS.chip};--arkme-border:${DEFAULT_THEME_TOKENS.border};--arkme-accent:${DEFAULT_THEME_TOKENS.accent};--arkme-corner-radius:${DEFAULT_THEME_TOKENS.corner_radius}px;}</style>`
  const bridgeTag = `<script src="./__arkme_desktop_mp_bridge__.js"></script>`
  const injection = `${themeStyle}${bridgeTag}`
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${injection}`)
  }
  return `${injection}${html}`
}

function highRiskConfirmationInfo(method: string, params: Record<string, unknown>): {
  title: string
  summary: string
  itemCount: number
  isDestructive: boolean
} | undefined {
  if (method === 'mp.data.arrangement.delete') {
    const items = Array.isArray(params.items) ? params.items : []
    const count = Math.max(1, items.length)
    return {
      title: '确认删除安排',
      summary: `该小程序请求删除 ${count} 条安排，删除后无法恢复，请确认是否继续。`,
      itemCount: count,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.arrangement.update' || method === 'mp.data.arrangement.transition' || method === 'mp.data.record.create') {
    const items = Array.isArray(params.items) ? params.items : []
    if (items.length > BATCH_CONFIRM_THRESHOLD) {
      const label = method === 'mp.data.record.create' ? '批量写入快记' : '批量修改安排'
      return {
        title: `确认${label}`,
        summary: `该小程序请求一次性${label} ${items.length} 条（超过 ${BATCH_CONFIRM_THRESHOLD} 条安全阈值），请确认是否继续。`,
        itemCount: items.length,
        isDestructive: false,
      }
    }
  }
  if (method === 'mp.pipeline.trigger') {
    const mode = typeof params.mode === 'string' ? params.mode.trim() : ''
    const rangeDays = typeof params.range_days === 'number' && Number.isFinite(params.range_days)
      ? Math.trunc(params.range_days)
      : 0
    const isBackfill = mode === 'backfill' || mode === 'manual_backfill' || mode === 'full' || rangeDays > 0
    if (isBackfill) {
      const pipelineId = typeof params.pipeline_id === 'string' && params.pipeline_id.trim() !== '' ? params.pipeline_id.trim() : 'background'
      const lookbackLabel = rangeDays > 0 ? `最近 ${rangeDays} 天` : '历史'
      return {
        title: '确认执行历史全量回溯',
        summary: `该小程序请求对管线「${pipelineId}」执行${lookbackLabel}数据回溯，期间会消耗一定 AI 模型配额，请确认是否继续。`,
        itemCount: 1,
        isDestructive: false,
      }
    }
  }
  return undefined
}

export class ArkmeDesktopMiniAppRuntime {
  private readonly sessions = new Map<string, DesktopMiniAppSessionInternal>()
  private readonly pendingConfirmations = new Map<string, PendingConfirmation>()
  private latestSessionId: string | undefined
  private readonly cacheDir: string
  private readonly fetchImpl: typeof fetch
  private readonly trustedKeys: ReadonlyMap<string, string>
  private server: http.Server | undefined
  private serverInitPromise: Promise<number> | undefined
  private isolatedPort = 0

  constructor(private readonly options: ArkmeDesktopMiniAppRuntimeOptions) {
    this.cacheDir = options.cacheDirectory ?? path.join(os.tmpdir(), 'arkme-miniapp-desktop-preview')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.trustedKeys = parseTrustedKeys(options.trustedSigningKeys)
  }

  async ensureIsolatedServer(): Promise<number> {
    if (this.server && this.isolatedPort > 0) return this.isolatedPort
    if (this.serverInitPromise) return await this.serverInitPromise
    this.serverInitPromise = (async () => {
      const server = http.createServer((req, res) => {
        void this.handleIsolatedAssetRequest(req, res)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => {
            server.off('error', reject)
            resolve()
          })
        })
        const addr = server.address()
        this.isolatedPort = typeof addr === 'object' && addr ? addr.port : 0
        this.server = server
        return this.isolatedPort
      } catch (error) {
        this.serverInitPromise = undefined
        throw error
      }
    })()
    return await this.serverInitPromise
  }

  async close(): Promise<void> {
    const init = this.serverInitPromise
    this.serverInitPromise = undefined
    if (init) {
      await init.catch(() => undefined)
    }
    const s = this.server
    this.server = undefined
    this.isolatedPort = 0
    if (s) {
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  }

  getLatestSession(): DesktopMiniAppSessionSummary | undefined {
    if (!this.latestSessionId) return undefined
    const session = this.sessions.get(this.latestSessionId)
    return session ? this.toSummary(session) : undefined
  }

  async openLocal(input: {
    distDir: string
    extensionId?: string
    version?: string
  }): Promise<DesktopMiniAppSessionSummary> {
    const resolvedDir = realpathSync(input.distDir)
    const manifestPath = path.join(resolvedDir, 'manifest.json')
    if (!existsSync(manifestPath)) {
      throw new Error(`本地小程序目录缺少 manifest.json：${resolvedDir}`)
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<MiniAppManifestV0>
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const entryFullPath = path.join(resolvedDir, entry)
    if (!existsSync(entryFullPath)) {
      throw new Error(`本地小程序缺少入口文件 ${entry}`)
    }

    const port = await this.ensureIsolatedServer()
    const userId = (await this.options.currentUserId()) ?? 0
    const extensionId = input.extensionId?.trim() ?? ''
    const version = input.version?.trim() || (typeof manifest.version === 'string' ? manifest.version : '0.1.0')
    const webSha256 = sha256Hex(readFileSync(entryFullPath))
    const installationId = extensionId ? `dsh-preview-${userId}-${extensionId}` : `dsh-local-${userId}-${randomBytes(4).toString('hex')}`
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)

    const formatVersion: MiniAppFormatVersion = manifest.format_version === 2 ? 2 : 1
    // Never auto-grant permissions; user must explicitly confirm via `confirmGrants` before iframe loads.
    return this.registerSession(port, {
      sourceKind: 'local',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : path.basename(resolvedDir),
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      formatVersion,
      entry,
      rootDir: resolvedDir,
      webSha256,
      installationId,
      storageSchemaVersion,
      grantsConfirmed: permissions.length === 0,
      grantedPermissions: [],
      ...(manifest.ai ? { ai: manifest.ai } : {}),
      ...(Array.isArray(manifest.pipelines) ? { pipelines: manifest.pipelines } : {}),
      permissions: permissions.map((p) => {
        const scope = String(p.scope ?? '')
        return {
          scope,
          default_range: defaultRangeForManifestScope(scope, typeof p.default_range === 'string' ? p.default_range : undefined),
          reason: String(p.reason ?? ''),
          required: p.required !== false,
        }
      }),
    })
  }

  async openCloud(input: {
    extensionId: string
    version?: string
    shareRef?: string
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const extensionId = input.extensionId.trim()
    if (!MINIAPP_ID_RE.test(extensionId)) {
      throw new Error(`无效的小程序 ID：${extensionId}`)
    }

    interface ResolveInstallPayload {
      extension_id?: string
      version?: string
      artifact_kind?: string
      artifact_url?: string
      artifact_headers?: Record<string, string>
      artifact_sha256?: string
      manifest_sha256?: string
      published_at?: number
      signing_key_id?: string
      signature?: string
      manifest?: Partial<MiniAppManifestV0>
      revoked?: boolean
    }
    const resolved = await this.options.extensionPost<ResolveInstallPayload>(
      '/api/v1/extensions/resolve-install',
      {
        extension_id: extensionId,
        ...(input.version?.trim() ? { version: input.version.trim() } : {}),
        ...(input.shareRef?.trim() ? { share_ref: input.shareRef.trim() } : {}),
      },
      input.signal,
    )
    if (resolved.revoked === true) {
      throw new Error('该小程序已被撤销或下架，无法体验')
    }
    if (resolved.artifact_kind && resolved.artifact_kind !== ARKME_MINIAPP_FORMAT) {
      throw new Error(`该扩展不是移动端小程序（artifact_kind=${resolved.artifact_kind}）`)
    }
    if (!resolved.artifact_url) {
      throw new Error('服务端未返回小程序安装包下载地址')
    }

    // Fail-closed Ed25519 signature verification (parity with iOS MiniAppSignatureVerifier)
    verifyMiniAppResolutionSignature(
      {
        extension_id: resolved.extension_id?.trim() || extensionId,
        version: resolved.version?.trim() || '',
        artifact_sha256: (resolved.artifact_sha256 ?? '').toLowerCase(),
        manifest_sha256: (resolved.manifest_sha256 ?? '').toLowerCase(),
        published_at: Number(resolved.published_at ?? 0),
        signing_key_id: resolved.signing_key_id?.trim() || '',
        signature: resolved.signature?.trim() || '',
      },
      this.trustedKeys,
    )

    const version = resolved.version!.trim()
    const shaPrefix = resolved.artifact_sha256!.slice(0, 12)
    const extractDir = path.join(this.cacheDir, `${extensionId}-${version}-${shaPrefix}`)

    if (!existsSync(path.join(extractDir, 'manifest.json'))) {
      const response = await this.fetchImpl(resolved.artifact_url, {
        method: 'GET',
        headers: resolved.artifact_headers ?? {},
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (!response.ok) {
        throw new Error(`下载小程序安装包失败（HTTP ${response.status}）`)
      }
      const zipBuffer = Buffer.from(await response.arrayBuffer())
      if (sha256Hex(zipBuffer) !== resolved.artifact_sha256!.toLowerCase()) {
        throw new Error('小程序安装包 SHA-256 校验失败')
      }
      extractMiniAppZipSafely(zipBuffer, extractDir)
    }

    const manifestPath = path.join(extractDir, 'manifest.json')
    if (!existsSync(manifestPath)) {
      throw new Error('小程序安装包缺少 manifest.json')
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<MiniAppManifestV0>
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const port = await this.ensureIsolatedServer()
    const userId = (await this.options.currentUserId()) ?? 0
    const installationId = `dsh-preview-${userId}-${extensionId}`
    const webSha256 = resolved.artifact_sha256!.toLowerCase()
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)

    const formatVersion: MiniAppFormatVersion = manifest.format_version === 2 ? 2 : 1
    // Never auto-grant permissions; user must explicitly confirm via `confirmGrants` before iframe loads.
    return this.registerSession(port, {
      sourceKind: 'cloud',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      formatVersion,
      entry,
      rootDir: realpathSync(extractDir),
      webSha256,
      installationId,
      storageSchemaVersion,
      grantsConfirmed: permissions.length === 0,
      grantedPermissions: [],
      ...(input.shareRef?.trim() ? { shareRef: input.shareRef.trim() } : {}),
      ...(manifest.ai ? { ai: manifest.ai } : {}),
      ...(Array.isArray(manifest.pipelines) ? { pipelines: manifest.pipelines } : {}),
      permissions: permissions.map((p) => {
        const scope = String(p.scope ?? '')
        return {
          scope,
          default_range: defaultRangeForManifestScope(scope, typeof p.default_range === 'string' ? p.default_range : undefined),
          reason: String(p.reason ?? ''),
          required: p.required !== false,
        }
      }),
    })
  }

  /**
   * Explicitly persists user-approved permissions for a preview session.
   * Rejects any scope not declared in the MiniApp's manifest.
   */
  async confirmGrants(input: {
    sessionId: string
    grants: DesktopMiniAppGrantInput[]
    modelOverrides?: Record<string, string>
    pipelineSettings?: Record<string, MiniAppPipelineSetting>
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      throw new Error('小程序体验会话不存在或已过期')
    }
    const declaredScopes = new Set(session.permissions.map((p) => p.scope))
    const sanitized: DesktopMiniAppGrantInput[] = []
    for (const g of input.grants) {
      const scope = String(g.scope ?? '').trim()
      if (!declaredScopes.has(scope)) {
        throw new Error(`权限 ${scope} 未在小程序 manifest.json 中声明`)
      }
      if (ALL_ONLY_GRANT_SCOPES.has(scope)) {
        if (
          g.range !== 'all' ||
          (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) ||
          (Array.isArray(g.allowed_chat_session_uids) && g.allowed_chat_session_uids.length > 0)
        ) {
          throw new Error(`${scope} 权限仅支持 range="all"`)
        }
        sanitized.push({ scope, range: 'all' })
        continue
      }
      if (scope === 'chat:read') {
        if (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0) {
          throw new Error('chat:read 权限不支持 allowed_topic_uids')
        }
        if (!VALID_CHAT_RANGES.has(g.range)) {
          throw new Error(`chat:read 权限仅支持 selected_chats/direct_only/group_only/all，收到：${String(g.range)}`)
        }
        if (g.range === 'selected_chats') {
          const chatUids = Array.isArray(g.allowed_chat_session_uids)
            ? g.allowed_chat_session_uids.map((u) => String(u).trim()).filter(Boolean)
            : []
          if (chatUids.length < 1 || chatUids.length > ARKME_MINIAPP_LIMITS.maxAllowedChatSessionUids) {
            throw new Error(`chat:read 为 selected_chats 时必须提供 1..${ARKME_MINIAPP_LIMITS.maxAllowedChatSessionUids} 个非空 allowed_chat_session_uids`)
          }
          sanitized.push({ scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
        } else {
          sanitized.push({ scope, range: g.range })
        }
        continue
      }
      const range: MiniAppPermissionRange =
        g.range === 'all'
          ? 'all'
          : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
            ? 'topics'
            : 'created_by_app'
      sanitized.push({
        scope,
        range,
        ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: g.allowed_topic_uids.map(String) } : {}),
      })
    }

    if (MINIAPP_ID_RE.test(session.extensionId)) {
      await this.options.extensionPost(
        '/api/v1/miniapps/grants/upsert',
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          grants: sanitized,
          ...(input.modelOverrides && Object.keys(input.modelOverrides).length > 0 ? { model_overrides: input.modelOverrides } : {}),
          ...(input.pipelineSettings && Object.keys(input.pipelineSettings).length > 0 ? { pipeline_settings: input.pipelineSettings } : {}),
          ...(session.shareRef ? { share_ref: session.shareRef } : {}),
        },
        input.signal,
      )
    }

    session.grantedPermissions = sanitized
    if (input.modelOverrides) session.modelOverrides = { ...input.modelOverrides }
    if (input.pipelineSettings) session.pipelineSettings = { ...input.pipelineSettings }
    session.grantsConfirmed = true
    return this.toSummary(session)
  }

  /**
   * Authenticated DSH host RPC bridge handler (`miniapps.desktop.bridge`).
   * Enforces explicit user grants and unforgeable native confirmation for delete & >5 batch writes.
   */
  async handleBridgeCall(input: {
    sessionId: string
    envelope: Record<string, unknown>
    confirmationToken?: string
    signal?: AbortSignal
  }): Promise<DesktopMiniAppBridgeCallResult> {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      return {
        reply: {
          v: 1, type: 'response', id: String(input.envelope.id ?? ''), source: 'host', target: 'web',
          method: String(input.envelope.method ?? ''),
          result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: '体验会话已过期' }, meta: {} },
        },
      }
    }

    const envelope = input.envelope
    const capabilitiesPayload = {
      platform: 'desktop-preview',
      bridgeVersion: '2.0.0',
      capabilities: [
        'mp.ui.toast', 'mp.ui.setTitle', 'mp.ui.getTheme', 'mp.ui.shareMiniApp', 'mp.ui.saveImage', 'mp.ui.openEvidence', 'mp.ui.close',
        'mp.storage.get', 'mp.storage.set', 'mp.storage.remove', 'mp.storage.listKeys', 'mp.storage.getMeta', 'mp.storage.commitMigration',
        'mp.collection.upsert', 'mp.collection.delete', 'mp.collection.query', 'mp.collection.sync', 'mp.collection.vectorSearch', 'mp.collection.beginMigration', 'mp.collection.commitMigration', 'mp.collection.abortMigration',
        'mp.ai.complete', 'mp.ai.embed',
        'mp.data.topic.list', 'mp.data.topic.resolve',
        'mp.data.record.query', 'mp.data.record.search', 'mp.data.record.batchGet', 'mp.data.record.create',
        'mp.data.person.resolve',
        'mp.data.arrangement.query', 'mp.data.arrangement.batchGet', 'mp.data.arrangement.create', 'mp.data.arrangement.update', 'mp.data.arrangement.transition', 'mp.data.arrangement.delete',
        'mp.data.semantic.search',
        'mp.data.recording.query', 'mp.data.recording.batchGet', 'mp.data.recording.transcript', 'mp.data.recording.summaries', 'mp.data.recording.summaryRead', 'mp.data.recording.resolveSpeakers',
        'mp.data.call.query', 'mp.data.call.batchGet', 'mp.data.call.transcript',
        'mp.data.chat.listConversations', 'mp.data.chat.queryConversations', 'mp.data.chat.resolveConversations',
        'mp.data.chat.queryMessages', 'mp.data.chat.searchMessages', 'mp.data.chat.batchGetMessages', 'mp.data.chat.readContext',
        'mp.data.chat.listMembers', 'mp.data.chat.listMessageSources', 'mp.data.chat.readMessageChanges', 'mp.data.chat.readMessageContent',
        'mp.pipeline.list', 'mp.pipeline.trigger', 'mp.pipeline.cancel', 'mp.pipeline.getStatus',
      ].map((method) => ({ method, version: '2.0.0' })),
      extension_id: session.extensionId,
      app_version: session.version,
      granted_permissions: session.grantedPermissions.map((g) => g.scope),
      grants: session.grantedPermissions,
      theme: DEFAULT_THEME_TOKENS,
    }

    if (envelope.type === 'ready') {
      return {
        reply: {
          v: 1, type: 'capabilities', source: 'host', target: 'web',
          method: 'capabilities.changed', params: capabilitiesPayload,
        },
      }
    }

    const id = typeof envelope.id === 'string' ? envelope.id : ''
    const method = typeof envelope.method === 'string' ? envelope.method : ''
    const params = (envelope.params && typeof envelope.params === 'object' ? envelope.params : {}) as Record<string, unknown>

    const okReply = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: {
        v: 1, type: 'response', id, source: 'host', target: 'web', method,
        result: { ok: true, data, error: null, meta: {} },
      },
    })
    const errReply = (code: string, message: string, meta: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult => ({
      reply: {
        v: 1, type: 'response', id, source: 'host', target: 'web', method,
        result: { ok: false, data: null, error: { code, message }, meta },
      },
    })

    if (method === '__bridge.capabilities.get') return okReply(capabilitiesPayload)
    if (method === 'mp.ui.getTheme') return okReply(DEFAULT_THEME_TOKENS)
    if (method === 'mp.ui.openEvidence') {
      const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
      const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
      const subAnchor = typeof params.sub_anchor === 'string' && params.sub_anchor.trim() !== ''
        ? params.sub_anchor.trim()
        : (params.sub_anchor && typeof params.sub_anchor === 'object' && !Array.isArray(params.sub_anchor)
          ? (params.sub_anchor as Record<string, unknown>)
          : undefined)
      if (!VALID_EVIDENCE_KINDS.has(kind as MiniAppEvidenceKind) || !uid) {
        return errReply('invalid_request', 'mp.ui.openEvidence 需要合法的 kind (record|recording|call|chat_message|arrangement) 与非空 uid')
      }
      return okReply({
        opened: true,
        kind,
        uid,
        ...(subAnchor !== undefined ? { sub_anchor: subAnchor } : {}),
        preview_mode: 'desktop',
      })
    }

    // Dynamic multi-source permission verification for mp.data.semantic.search
    if (method === 'mp.data.semantic.search') {
      const rawSources = Array.isArray(params.sources) ? params.sources.map((s) => String(s).trim()) : []
      if (rawSources.length < 1 || rawSources.length > 3) {
        return errReply('invalid_request', 'mp.data.semantic.search 需要 1..3 个 sources (record|recording|chat)')
      }
      for (const src of rawSources) {
        const scope = SEMANTIC_SOURCE_TO_SCOPE[src]
        if (!scope) {
          return errReply('invalid_request', `不支持的语义检索数据源: ${src}`)
        }
        const matched = session.grantedPermissions.find((g) => g.scope === scope)
        if (!session.grantsConfirmed || !matched) {
          return errReply('permission_denied', `用户未授予 ${scope} 权限（语义检索数据源 ${src}）`)
        }
      }
    }

    // Enforce explicit user-confirmed grant before any privileged capability executes.
    // - mp.ai.complete dynamically selects ai:multimodal when slot === 'multimodal.understand' or attachments are provided.
    // - mp.collection.vectorSearch unconditionally requires BOTH storage:private AND ai:embed (matching server VectorSearchMiniAppCollection).
    const aiIsMultimodal = (method === 'mp.ai.complete' || method === 'mp.ai.multimodalComplete') && isMultimodalCompleteParams(method, params)
    const primaryRequiredScope = aiIsMultimodal ? 'ai:multimodal' : METHOD_TO_REQUIRED_SCOPE[method]
    const requiredScopes = method === 'mp.collection.vectorSearch'
      ? ['storage:private', 'ai:embed']
      : (primaryRequiredScope ? [primaryRequiredScope] : [])
    for (const requiredScope of requiredScopes) {
      const matchedGrant = session.grantedPermissions.find((g) => g.scope === requiredScope)
      if (!session.grantsConfirmed || !matchedGrant) {
        return errReply('permission_denied', `用户未授予 ${requiredScope} 权限`)
      }
      if (ALL_ONLY_GRANT_SCOPES.has(requiredScope) && matchedGrant.range !== 'all') {
        return errReply('permission_denied', `${requiredScope} 仅支持 range="all" 授权范围`)
      }
    }

    // Enforce unforgeable native confirmation for delete & >5 batch mutations
    const highRisk = highRiskConfirmationInfo(method, params)
    if (highRisk) {
      const payloadHash = sha256Hex(Buffer.from(JSON.stringify(params), 'utf8'))
      const token = input.confirmationToken?.trim() ?? ''
      const pending = token ? this.pendingConfirmations.get(token) : undefined
      if (
        !pending ||
        pending.sessionId !== session.sessionId ||
        pending.method !== method ||
        pending.payloadHash !== payloadHash ||
        pending.expiresAt < Date.now()
      ) {
        this.pruneExpiredConfirmations()
        const newToken = randomBytes(16).toString('hex')
        this.pendingConfirmations.set(newToken, {
          token: newToken,
          sessionId: session.sessionId,
          method,
          payloadHash,
          expiresAt: Date.now() + CONFIRMATION_TTL_MS,
        })
        return {
          requiresConfirmation: true,
          confirmation: {
            token: newToken,
            operation: method,
            ...highRisk,
          },
        }
      }
      // Single-use token consumed
      this.pendingConfirmations.delete(token)
    }

    if (method.startsWith('mp.storage.')) {
      try {
        return okReply(await this.handleStorageMethod(session, method, params, input.signal))
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
      }
    }

    if (method.startsWith('mp.collection.')) {
      try {
        return okReply(await this.handleCollectionMethod(session, method, params, input.signal))
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
      }
    }

    const unsupportedMediaMessage = DESKTOP_UNSUPPORTED_MEDIA_MESSAGES[method]
    if (unsupportedMediaMessage) {
      return errReply('bridge_unsupported', unsupportedMediaMessage, {
        platform: 'desktop-preview',
        reason: 'unsupported_on_desktop',
        requires_mobile_ios: true,
      })
    }

    const operationId = aiIsMultimodal ? 'aiMultimodalComplete' : METHOD_TO_OPERATION_ID[method]
    if (operationId) {
      if (!MINIAPP_ID_RE.test(session.extensionId)) {
        return errReply(
          'not_published_yet',
          '当前为未上架本地目录预览，请先调用 arkme_miniapp_publish 私有上架后再联调真实云端数据接口',
        )
      }
      const invokeRes = await this.options.runtimeInvoke(
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          operation_id: operationId,
          input: params,
          request_id: `dsh_${randomBytes(12).toString('hex')}`,
        },
        input.signal,
      )
      if (invokeRes.ok) return okReply(invokeRes.result)
      return errReply(
        invokeRes.code,
        invokeRes.message,
        invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
      )
    }

    return errReply('method_not_found', `Desktop preview does not support bridge method: ${method}`)
  }

  private pruneExpiredConfirmations(): void {
    const now = Date.now()
    for (const [k, v] of this.pendingConfirmations.entries()) {
      if (v.expiresAt < now) this.pendingConfirmations.delete(k)
    }
  }

  private registerSession(
    isolatedPort: number,
    input: Omit<DesktopMiniAppSessionInternal, 'sessionId' | 'previewUrl' | 'createdAt' | 'localKV' | 'localCollections' | 'localCollectionSeq'>,
  ): DesktopMiniAppSessionSummary {
    const sessionId = randomBytes(16).toString('hex')
    const previewUrl = `http://127.0.0.1:${isolatedPort}/miniapp-preview/${sessionId}/${input.entry}`
    const session: DesktopMiniAppSessionInternal = {
      ...input,
      sessionId,
      previewUrl,
      createdAt: Date.now(),
      localKV: new Map(),
      localCollections: new Map(),
      localCollectionSeq: 0,
    }
    this.sessions.set(sessionId, session)
    this.latestSessionId = sessionId
    if (this.sessions.size > 24) {
      const oldestKey = this.sessions.keys().next().value
      if (oldestKey) this.sessions.delete(oldestKey)
    }
    return this.toSummary(session)
  }

  private toSummary(s: DesktopMiniAppSessionInternal): DesktopMiniAppSessionSummary {
    return {
      sessionId: s.sessionId,
      sourceKind: s.sourceKind,
      extensionId: s.extensionId,
      name: s.name,
      description: s.description,
      version: s.version,
      ...(s.formatVersion ? { formatVersion: s.formatVersion } : {}),
      entry: s.entry,
      previewUrl: s.previewUrl,
      storageSchemaVersion: s.storageSchemaVersion,
      grantsConfirmed: s.grantsConfirmed,
      grantedPermissions: s.grantedPermissions,
      permissions: s.permissions,
      ...(s.ai ? { ai: s.ai } : {}),
      ...(s.pipelines ? { pipelines: s.pipelines } : {}),
      ...(s.modelOverrides ? { modelOverrides: s.modelOverrides } : {}),
      ...(s.pipelineSettings ? { pipelineSettings: s.pipelineSettings } : {}),
      createdAt: s.createdAt,
    }
  }

  /**
   * Serves read-only MiniApp static assets on an isolated loopback port (`127.0.0.1:<isolatedPort>`),
   * completely separate from the DSH host origin (`webPort`). Rejects direct top-level browser opening.
   */
  private async handleIsolatedAssetRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Loopback access required')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end('Method Not Allowed')
      return
    }
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const prefix = '/miniapp-preview'
    if (!parsedUrl.pathname.startsWith(`${prefix}/`)) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    const rest = parsedUrl.pathname.slice(prefix.length + 1)
    const slashIdx = rest.indexOf('/')
    const sessionId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
    const relAsset = slashIdx >= 0 ? rest.slice(slashIdx + 1) : ''

    if (!SESSION_ID_RE.test(sessionId)) {
      res.writeHead(404)
      res.end('Session not found')
      return
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      res.writeHead(404)
      res.end('Session expired')
      return
    }

    if (relAsset === '__arkme_desktop_mp_bridge__.js') {
      const js = buildDesktopBridgeScript(sessionId)
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : js)
      return
    }

    let safeRel: string
    try {
      safeRel = sanitizeRelativeEntryPath(relAsset === '' ? session.entry : decodeURIComponent(relAsset))
    } catch {
      res.writeHead(400)
      res.end('Invalid asset path')
      return
    }

    // Reject direct top-level browser navigation to the MiniApp HTML entry (must be embedded in Desktop Player iframe).
    const secFetchDest = String(req.headers['sec-fetch-dest'] ?? '').trim().toLowerCase()
    if (safeRel === session.entry && secFetchDest !== '' && secFetchDest !== 'iframe') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('MiniApp preview can only be opened inside the Arkme Desktop Player iframe')
      return
    }

    const fullPath = path.resolve(session.rootDir, safeRel)
    const relative = path.relative(session.rootDir, fullPath)
    if (relative.startsWith('..') || path.isAbsolute(relative) || !existsSync(fullPath)) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    const stat = statSync(fullPath)
    if (!stat.isFile()) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    const realAsset = realpathSync(fullPath)
    const realRel = path.relative(session.rootDir, realAsset)
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }

    const ext = path.extname(safeRel).toLowerCase()
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    const sessionBase = `http://127.0.0.1:${this.isolatedPort}${prefix}/${sessionId}/`
    const csp = [
      `default-src ${sessionBase}`,
      `script-src ${sessionBase}`,
      `style-src 'unsafe-inline' ${sessionBase}`,
      `img-src data: blob: ${sessionBase}`,
      `font-src data: ${sessionBase}`,
      `connect-src ${sessionBase}`,
      "object-src 'none'",
      "base-uri 'none'",
      `frame-ancestors http://127.0.0.1:${this.options.webPort} http://localhost:${this.options.webPort}`,
    ].join('; ')

    if (safeRel === session.entry && (ext === '.html' || ext === '.htm')) {
      const html = injectDesktopPreviewHead(readFileSync(realAsset, 'utf8'))
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Security-Policy': csp,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : html)
      return
    }

    const body = readFileSync(realAsset)
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Security-Policy': csp,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  private async handleStorageMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const base = { installation_id: session.installationId, extension_id: session.extensionId }
      if (method === 'mp.storage.get') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ values?: Record<string, string>; missing_keys?: string[] }>(
          '/api/v1/miniapps/storage/get',
          { ...base, keys },
          signal,
        )
        const items: Record<string, string | null> = {}
        for (const k of keys) {
          items[k] = res.values && Object.prototype.hasOwnProperty.call(res.values, k) ? res.values[k]! : null
        }
        return { items }
      }
      if (method === 'mp.storage.set') {
        const rawItems = params.items && typeof params.items === 'object' ? params.items as Record<string, unknown> : {}
        const items = Object.entries(rawItems).map(([key, value]) => ({ key, value: String(value) }))
        const res = await this.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
          '/api/v1/miniapps/storage/set',
          { ...base, client_schema_version: session.storageSchemaVersion, items },
          signal,
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.remove') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
          '/api/v1/miniapps/storage/delete',
          { ...base, client_schema_version: session.storageSchemaVersion, keys },
          signal,
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.listKeys') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/list-keys', {
          ...base,
          ...(typeof params.prefix === 'string' ? { prefix: params.prefix } : {}),
          ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
        }, signal)
      }
      if (method === 'mp.storage.getMeta') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/meta', base, signal)
      }
      if (method === 'mp.storage.commitMigration') {
        const migrationToken = typeof params.migration_token === 'string' ? params.migration_token.trim() : ''
        if (!migrationToken) {
          throw new Error('migration_token is required')
        }
        return await this.options.extensionPost('/api/v1/miniapps/storage/migration/commit', {
          ...base,
          migration_token: migrationToken,
        }, signal)
      }
    }

    // Unpublished local directory preview -> ephemeral in-memory KV
    if (method === 'mp.storage.get') {
      const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
      const items: Record<string, string | null> = {}
      for (const k of keys) items[k] = session.localKV.get(k) ?? null
      return { items }
    }
    if (method === 'mp.storage.set') {
      const rawItems = params.items && typeof params.items === 'object' ? params.items as Record<string, unknown> : {}
      for (const [k, v] of Object.entries(rawItems)) session.localKV.set(k, String(v))
      let totalBytes = 0
      for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
      return { bytes_used: totalBytes, key_count: session.localKV.size }
    }
    if (method === 'mp.storage.remove') {
      const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
      for (const k of keys) session.localKV.delete(k)
      let totalBytes = 0
      for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
      return { bytes_used: totalBytes, key_count: session.localKV.size }
    }
    if (method === 'mp.storage.listKeys') {
      const prefix = typeof params.prefix === 'string' ? params.prefix : ''
      const keys = [...session.localKV.keys()].filter((k) => k.startsWith(prefix)).sort()
      return { keys, has_more: false }
    }
    if (method === 'mp.storage.getMeta') {
      let totalBytes = 0
      for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
      return { stored_schema_version: session.storageSchemaVersion, key_count: session.localKV.size, total_bytes: totalBytes }
    }
    throw new Error('本地未上架预览不支持 commitMigration')
  }

  private async handleCollectionMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const actionMap: Record<string, { path: string; isWrite: boolean }> = {
      'mp.collection.upsert': { path: '/api/v1/miniapps/collection/upsert', isWrite: true },
      'mp.collection.delete': { path: '/api/v1/miniapps/collection/delete', isWrite: true },
      'mp.collection.query': { path: '/api/v1/miniapps/collection/query', isWrite: false },
      'mp.collection.sync': { path: '/api/v1/miniapps/collection/sync', isWrite: false },
      'mp.collection.vectorSearch': { path: '/api/v1/miniapps/collection/vector-search', isWrite: false },
      'mp.collection.beginMigration': { path: '/api/v1/miniapps/collection/migration/begin', isWrite: false },
      'mp.collection.commitMigration': { path: '/api/v1/miniapps/collection/migration/commit', isWrite: false },
      'mp.collection.abortMigration': { path: '/api/v1/miniapps/collection/migration/abort', isWrite: false },
    }
    const spec = actionMap[method]
    if (!spec) {
      throw new Error(`不支持的 collection 方法: ${method}`)
    }
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const payload: Record<string, unknown> = {
        ...params,
        installation_id: session.installationId,
        extension_id: session.extensionId,
      }
      if (spec.isWrite && typeof payload.client_schema_version !== 'number') {
        payload.client_schema_version = session.storageSchemaVersion
      }
      return await this.options.extensionPost(spec.path, payload, signal)
    }

    // Unpublished local directory preview -> ephemeral in-memory collection store
    if (method === 'mp.collection.upsert') {
      const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
      const results: Array<Record<string, unknown>> = []
      const now = Date.now()
      for (const item of items) {
        const col = String(item.collection ?? '')
        const docId = String(item.doc_id ?? '')
        const key = `${col}\0${docId}`
        const existing = session.localCollections.get(key)
        const curVer = existing?.version ?? 0
        const isActive = Boolean(existing && !existing.deleted)
        const expVer = typeof item.expected_version === 'number' ? item.expected_version : undefined
        if (expVer !== undefined) {
          if ((expVer === 0 && isActive) || (expVer > 0 && (!isActive || curVer !== expVer))) {
            results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
            continue
          }
        }
        session.localCollectionSeq += 1
        const nextVer = curVer + 1
        const vectorText = typeof item.vector_text === 'string' && item.vector_text.trim() !== '' ? item.vector_text.trim() : undefined
        if (vectorText !== undefined && Array.from(vectorText).length > ARKME_MINIAPP_LIMITS.maxVectorTextChars) {
          throw new Error(`vector_text 超过 ${ARKME_MINIAPP_LIMITS.maxVectorTextChars} 字符上限`)
        }
        const vectorHash = vectorText ? sha256Hex(Buffer.from(vectorText, 'utf8')).slice(0, 16) : undefined
        const vector = vectorText ? embedTextDeterministic(vectorText, LOCAL_EMBEDDING_DIMENSIONS) : undefined
        session.localCollections.set(key, {
          collection: col,
          doc_id: docId,
          version: nextVer,
          seq: session.localCollectionSeq,
          sort_key: typeof item.sort_key === 'string' ? item.sort_key : undefined,
          tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
          summary: typeof item.summary === 'string' ? item.summary : undefined,
          payload: (item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}),
          vector_hash: vectorHash,
          vector,
          deleted: false,
          updated_at: now,
        })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: session.localCollectionSeq })
      }
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        doc_count: [...session.localCollections.values()].filter((d) => !d.deleted).length,
        total_bytes: 0,
        results,
      }
    }
    if (method === 'mp.collection.delete') {
      const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
      const results: Array<Record<string, unknown>> = []
      const now = Date.now()
      for (const item of items) {
        const col = String(item.collection ?? '')
        const docId = String(item.doc_id ?? '')
        const key = `${col}\0${docId}`
        const existing = session.localCollections.get(key)
        if (!existing || existing.deleted) {
          results.push({ collection: col, doc_id: docId, status: 'applied', version: existing?.version ?? 0, seq: existing?.seq ?? 0 })
          continue
        }
        session.localCollectionSeq += 1
        const nextVer = existing.version + 1
        session.localCollections.set(key, { ...existing, version: nextVer, seq: session.localCollectionSeq, payload: undefined, vector: undefined, vector_hash: undefined, deleted: true, updated_at: now })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: session.localCollectionSeq })
      }
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        doc_count: [...session.localCollections.values()].filter((d) => !d.deleted).length,
        total_bytes: 0,
        results,
      }
    }
    if (method === 'mp.collection.query') {
      const col = String(params.collection ?? '')
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 50
      const desc = String(params.order ?? '').toLowerCase() === 'desc'
      const list = [...session.localCollections.values()]
        .filter((d) => d.collection === col && !d.deleted)
        .sort((a, b) => {
          const ka = a.sort_key ?? ''
          const kb = b.sort_key ?? ''
          const cmp = ka !== kb ? (ka < kb ? -1 : 1) : (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0)
          return desc ? -cmp : cmp
        })
        .map(({ vector: _omit, ...doc }) => doc)
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        items: list.slice(0, limit),
        has_more: list.length > limit,
      }
    }
    if (method === 'mp.collection.sync') {
      const col = typeof params.collection === 'string' ? params.collection : ''
      const sinceSeq = typeof params.since_seq === 'number' ? params.since_seq : 0
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 100
      const list = [...session.localCollections.values()]
        .filter((d) => (!col || d.collection === col) && d.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq)
        .map(({ vector: _omit, ...doc }) => doc)
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        min_available_seq: 1,
        items: list.slice(0, limit),
        has_more: list.length > limit,
        full_resync_required: false,
      }
    }
    if (method === 'mp.collection.vectorSearch') {
      const col = typeof params.collection === 'string' ? params.collection.trim() : ''
      if (!col) throw new Error('collection is required for mp.collection.vectorSearch')
      const queryText = typeof params.query_text === 'string' ? params.query_text.trim() : ''
      const queryVectorB64 = typeof params.query_vector_b64 === 'string' ? params.query_vector_b64.trim() : ''
      if (!queryText && !queryVectorB64) throw new Error('query_text or query_vector_b64 is required')
      const queryVec = queryVectorB64
        ? decodeFloat32Base64(queryVectorB64)
        : embedTextDeterministic(queryText, LOCAL_EMBEDDING_DIMENSIONS)
      if (!queryVec) throw new Error('Invalid query_vector_b64')
      const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0
        ? Math.min(params.limit, ARKME_MINIAPP_LIMITS.maxVectorSearchLimit)
        : 10
      const minScore = typeof params.min_score === 'number' ? params.min_score : -1
      const filterTags = Array.isArray(params.tags) ? params.tags.map(String) : []
      const hits: Array<{ doc: Record<string, unknown>; score: number }> = []
      for (const entry of session.localCollections.values()) {
        if (entry.deleted || entry.collection !== col || !entry.vector) continue
        if (filterTags.length > 0 && !filterTags.every((t) => entry.tags?.includes(t))) continue
        const score = cosineSimilarity(queryVec, entry.vector)
        if (score >= minScore) {
          const { vector: _omit, ...docPublic } = entry
          hits.push({ doc: docPublic, score: Number(score.toFixed(6)) })
        }
      }
      hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : String(a.doc.doc_id).localeCompare(String(b.doc.doc_id))))
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        items: hits.slice(0, limit),
      }
    }
    throw new Error(`本地未上架预览不支持 ${method}`)
  }

  /**
   * Waits for lightweight cross-device `data.changed` notifications for a published MiniApp
   * (`POST /api/v1/miniapps/collection/events/wait`). Never carries private document payloads.
   */
  async waitCollectionChanges(input: {
    sessionId: string
    lastKnownSeq: number
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<{ changed: boolean; latest_seq: number; collections?: string[]; full_resync_required?: boolean; active?: boolean }> {
    const session = this.sessions.get(input.sessionId)
    const safeLastKnownSeq = Number.isFinite(input.lastKnownSeq) && input.lastKnownSeq > 0 ? Math.trunc(input.lastKnownSeq) : 0
    if (!session || !MINIAPP_ID_RE.test(session.extensionId)) {
      return { changed: false, latest_seq: safeLastKnownSeq, active: false }
    }
    if (!session.grantsConfirmed || !session.grantedPermissions.some((g) => g.scope === 'storage:private')) {
      return { changed: false, latest_seq: safeLastKnownSeq, active: false }
    }
    const clampedTimeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? Math.min(25_000, Math.max(1_000, Math.trunc(input.timeoutMs)))
      : undefined
    const res = await this.options.extensionPost<{
      changed: boolean
      latest_seq: number
      collections?: string[]
      full_resync_required?: boolean
    }>(
      '/api/v1/miniapps/collection/events/wait',
      {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        last_known_seq: safeLastKnownSeq,
        ...(clampedTimeoutMs !== undefined ? { timeout_ms: clampedTimeoutMs } : {}),
      },
      input.signal,
    )
    return { ...res, active: true }
  }
}
