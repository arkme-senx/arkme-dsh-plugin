// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import {
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  type MiniAppDisplayDeclaration,
  type MiniAppManifestV0,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRule,
  type MiniAppNotificationScheduleSpec,
} from './types.js'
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
  range: 'created_by_app' | 'all' | 'topics' | 'room'
  allowed_topic_uids?: string[]
}

export interface DesktopMiniAppConfirmationPrompt {
  token: string
  operation: string
  kind?: 'high_risk' | 'notification_permission'
  title: string
  summary: string
  reason?: string
  itemCount: number
  isDestructive: boolean
}

export interface DesktopMiniAppBridgeCallResult {
  requiresConfirmation?: true
  confirmation?: DesktopMiniAppConfirmationPrompt
  reply?: Record<string, unknown>
  session?: DesktopMiniAppSessionSummary
}

export interface DesktopMiniAppPermissionChange {
  scope: string
  kind: 'added' | 'became_required' | 'range_expanded'
  previousDefaultRange?: string
  newDefaultRange?: string
}

export interface DesktopMiniAppCapabilityChanges {
  addedAISlots?: string[]
  addedOrExpandedPipelines?: string[]
  addedRoomCapability?: boolean
}

export interface DesktopMiniAppSessionSummary {
  sessionId: string
  sourceKind: 'local' | 'cloud'
  extensionId: string
  name: string
  description: string
  version: string
  entry: string
  previewUrl: string
  storageSchemaVersion: number
  grantsConfirmed: boolean
  grantRevision?: number
  isUpgradeReconsent?: boolean
  previousVersion?: string
  permissionChanges?: DesktopMiniAppPermissionChange[]
  capabilityChanges?: DesktopMiniAppCapabilityChanges
  grantedPermissions: DesktopMiniAppGrantInput[]
  permissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  launchParams?: Record<string, string>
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
  display?: MiniAppDisplayDeclaration
  shareRef?: string
  openedGrantRevision: number
  manifestCapabilities?: PersistedManifestCapabilities
  localKV: Map<string, string>
  localOnlyKV: Map<string, string>
  localCollections: Map<string, { collection: string; doc_id: string; version: number; seq: number; sort_key?: string | undefined; tags?: string[] | undefined; summary?: string | undefined; payload?: Record<string, unknown> | undefined; deleted: boolean; updated_at: number }>
  localCollectionSeq: number
  localNotifications: MiniAppNotificationRecord[]
  localNotificationRules: Map<string, MiniAppNotificationRule>
  notificationPromptDismissedInSession: boolean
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

const METHOD_TO_OPERATION_ID: Record<string, string> = {
  'mp.ai.complete': 'aiComplete',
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
  'mp.notification.send': 'sendMiniAppNotification',
  'mp.notification.schedule.upsert': 'upsertMiniAppNotificationRule',
  'mp.notification.schedule.list': 'listMiniAppNotificationRules',
  'mp.notification.schedule.delete': 'deleteMiniAppNotificationRule',
  'mp.notification.history': 'listMiniAppNotificationHistory',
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
  'mp.collection.beginMigration': 'storage:private',
  'mp.collection.commitMigration': 'storage:private',
  'mp.collection.abortMigration': 'storage:private',
  'mp.media.pickImage': 'media:pick',
  'mp.media.pickVideo': 'media:pick',
  'mp.media.takePhoto': 'media:camera',
  'mp.media.scanCode': 'media:camera',
  'mp.media.recordAudio': 'media:microphone',
  'mp.ai.complete': 'ai:complete',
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
  'mp.notification.send': 'notification:send',
  'mp.notification.schedule.upsert': 'notification:send',
  'mp.notification.schedule.list': 'notification:send',
  'mp.notification.schedule.delete': 'notification:send',
  'mp.notification.history': 'notification:send',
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

function sanitizeLaunchParams(raw: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break
    const key = k.trim()
    if (!key || key.length > 64 || !/^[a-zA-Z0-9_.-]+$/.test(key)) continue
    if (typeof v !== 'string') continue
    const val = v.trim()
    if (!val || val.length > 256) continue
    out[key] = val
    count += 1
  }
  return count > 0 ? out : undefined
}

function defaultDesktopTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof tz === 'string' && tz.trim() !== '') return tz.trim()
  } catch {
    // ignore
  }
  return 'Asia/Shanghai'
}

function buildDesktopBridgeScript(sessionId: string, launchParams?: Record<string, string>): string {
  return `(function () {
  if (typeof window === 'undefined') return;
  if (window.__ARKME_DESKTOP_MP_INSTALLED__) return;
  window.__ARKME_DESKTOP_MP_INSTALLED__ = true;

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var LAUNCH_PARAMS = Object.freeze(${JSON.stringify(launchParams ?? {})});
  var MAX_STORAGE_BATCH_KEYS = 20;
  var MAX_STORAGE_BATCH_BYTES = 192 * 1024;
  var DEFAULT_TIMEOUT_MS = 15000;
  var AI_TIMEOUT_MS = 70000;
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
      method === 'mp.device.haptic' ||
      method === 'mp.audio.playSfx'
    )) {
      var params = envelope.params || {};
      if (method.indexOf('mp.ui.') === 0) {
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: params });
      }
      var data = method === 'mp.ui.toast' ? { shown: true }
        : method === 'mp.ui.setTitle' ? { title: String(params.title || '') }
        : method === 'mp.ui.close' ? { closed: true }
        : method === 'mp.ui.saveImage' ? { saved: true }
        : method === 'mp.device.haptic' ? { ok: true, supported: false }
        : method === 'mp.audio.playSfx' ? { ok: true, supported: false }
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
    if (method === 'mp.ai.complete') return AI_TIMEOUT_MS;
    if (
      method.indexOf('mp.media.') === 0 ||
      method === 'mp.notification.requestPermission' ||
      method === 'mp.data.arrangement.delete' ||
      method === 'mp.data.arrangement.update' ||
      method === 'mp.data.arrangement.transition' ||
      method === 'mp.data.record.create'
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

  function kvBatchGet(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    var merged = {};
    function fetchChunk(chunk) {
      if (chunk.length === 0) return Promise.resolve();
      return call(method, { keys: chunk }).then(function (res) {
        if (res && res.items && typeof res.items === 'object') Object.assign(merged, res.items);
      }, function (err) {
        if (err && err.code === 'payload_too_large' && chunk.length > 1) {
          var mid = Math.ceil(chunk.length / 2);
          return fetchChunk(chunk.slice(0, mid)).then(function () { return fetchChunk(chunk.slice(mid)); });
        }
        throw err;
      });
    }
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) { chain = chain.then(function () { return fetchChunk(slice); }); })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return { items: merged }; });
  }

  function kvBatchSet(method, params, maybeValue) {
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
        return call(method, { items: b }).then(function (res) { latest = res || latest; });
      });
    });
    return chain.then(function () { return latest; });
  }

  function kvBatchRemove(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    if (keys.length === 0) return call(method, { keys: [] });
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) {
        chain = chain.then(function () {
          return call(method, { keys: slice }).then(function (res) { latest = res || latest; });
        });
      })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return latest; });
  }

  function storageGet(params) { return kvBatchGet('mp.storage.get', params); }
  function storageSet(params, maybeValue) { return kvBatchSet('mp.storage.set', params, maybeValue); }

  if (!window.mp) {
    window.mp = {
      call: call,
      ready: ready,
      onEvent: onEvent,
      launchParams: LAUNCH_PARAMS,
      capabilities: function () { return call('__bridge.capabilities.get', {}); },
      ui: {
        toast: function (p) { return call('mp.ui.toast', typeof p === 'string' ? { message: p } : (p || {})); },
        setTitle: function (p) { return call('mp.ui.setTitle', typeof p === 'string' ? { title: p } : (p || {})); },
        getTheme: function () { return call('mp.ui.getTheme', {}); },
        shareMiniApp: function () { return call('mp.ui.shareMiniApp', {}); },
        saveImage: function (p) { return call('mp.ui.saveImage', p || {}); },
        close: function () { return call('mp.ui.close', {}); }
      },
      device: {
        haptic: function (p) { return call('mp.device.haptic', typeof p === 'string' ? { style: p } : (p || {})); }
      },
      audio: {
        playSfx: function (p) { return call('mp.audio.playSfx', typeof p === 'string' ? { preset: p } : (p || {})); }
      },
      local: {
        get: function (p) { return kvBatchGet('mp.local.get', p); },
        set: function (p, maybeVal) { return kvBatchSet('mp.local.set', p, maybeVal); },
        remove: function (p) { return kvBatchRemove('mp.local.remove', p); },
        listKeys: function (p) { return call('mp.local.listKeys', p || {}); },
        getMeta: function () { return call('mp.local.getMeta', {}); },
        clear: function () { return call('mp.local.clear', {}); }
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
      ai: { complete: function (p) { return call('mp.ai.complete', p || {}); } },
      notification: {
        getPermissionStatus: function () { return call('mp.notification.getPermissionStatus', {}); },
        requestPermission: function (p) { return call('mp.notification.requestPermission', p || {}, MODAL_TIMEOUT_MS); },
        send: function (p) { return call('mp.notification.send', p || {}); },
        schedule: {
          upsert: function (p) { return call('mp.notification.schedule.upsert', p || {}); },
          list: function () { return call('mp.notification.schedule.list', {}); },
          delete: function (p) { return call('mp.notification.schedule.delete', p || {}); }
        },
        history: function (p) { return call('mp.notification.history', p || {}); }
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
        }
      },
      room: {
        getContext: function () { return call('mp.room.getContext', {}); },
        inviteToChat: function (p) { return call('mp.room.inviteToChat', p || {}); },
        createOpenRoom: function (p) { return call('mp.room.createOpenRoom', p || {}); },
        getSnapshot: function (p) { return call('mp.room.getSnapshot', p || {}); },
        claimSeat: function (p) { return call('mp.room.claimSeat', p || {}); },
        leaveSeat: function (p) { return call('mp.room.leaveSeat', p || {}); },
        setReady: function (p) { return call('mp.room.setReady', p || {}); },
        updateStatus: function (p) { return call('mp.room.updateStatus', p || {}); },
        emitMilestone: function (p) { return call('mp.room.emitMilestone', p || {}); },
        host: {
          kick: function (p) { return call('mp.room.host.kick', p || {}); },
          lock: function (p) { return call('mp.room.host.lock', p || {}); }
        },
        state: {
          upsert: function (p) { return call('mp.room.state.upsert', p || {}); },
          delete: function (p) { return call('mp.room.state.delete', p || {}); },
          query: function (p) { return call('mp.room.state.query', p || {}); },
          sync: function (p) { return call('mp.room.state.sync', p || {}); }
        }
      }
    };
  }
})();`
}

export function buildDesktopAppShellBaselineCSS(display?: MiniAppDisplayDeclaration): string {
  const layeredRules: string[] = [
    ':where(html, body){-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent;}',
  ]
  if (!display?.horizontal_scroll) {
    layeredRules.push(':where(html, body){max-width:100%;overflow-x:hidden;overflow-x:clip;overscroll-behavior-x:none;}')
  }
  if (!display?.disable_selection && !display?.allow_selection) {
    layeredRules.push(':where(html, body){-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;}:where(input, textarea, [contenteditable]:not([contenteditable="false"]), [data-selectable], .arkme-selectable){-webkit-user-select:text;user-select:text;-webkit-touch-callout:default;}')
  }
  if (!display?.allow_zoom) {
    layeredRules.push(':where(input, textarea, select){font-size:16px;}')
  }
  let css = `@layer arkme-baseline{${layeredRules.join('')}}`
  if (display?.disable_selection) {
    css += 'html, body, *{-webkit-user-select:none !important;user-select:none !important;-webkit-touch-callout:none !important;}input, textarea, [contenteditable]:not([contenteditable="false"]){-webkit-user-select:text !important;user-select:text !important;}'
  }
  return css
}

function injectDesktopPreviewHead(html: string, display?: MiniAppDisplayDeclaration): string {
  const themeStyle = `<style data-arkme-theme="v1">:root{--arkme-page:${DEFAULT_THEME_TOKENS.page};--arkme-surface:${DEFAULT_THEME_TOKENS.surface};--arkme-primary-text:${DEFAULT_THEME_TOKENS.primary_text};--arkme-secondary-text:${DEFAULT_THEME_TOKENS.secondary_text};--arkme-tertiary-text:${DEFAULT_THEME_TOKENS.tertiary_text};--arkme-chip:${DEFAULT_THEME_TOKENS.chip};--arkme-border:${DEFAULT_THEME_TOKENS.border};--arkme-accent:${DEFAULT_THEME_TOKENS.accent};--arkme-corner-radius:${DEFAULT_THEME_TOKENS.corner_radius}px;--arkme-safe-top:0px;--arkme-safe-bottom:0px;--arkme-safe-left:0px;--arkme-safe-right:0px;--arkme-keyboard-height:0px;}${buildDesktopAppShellBaselineCSS(display)}</style>`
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
  return undefined
}

interface PersistedPermissionDecl {
  scope: string
  required: boolean
  default_range: string
}

interface PersistedPipelineTriggerSnapshot {
  kind: string
  sources: string[]
  cron?: string
  timezone?: string
  debounceMinutes?: number
  lookbackDays?: number
  maxLookbackDays?: number
  rangeDays?: number
  maxRangeDays?: number
  extraCanonical?: string
}

interface PersistedPipelineStepSnapshot {
  id: string
  kind: string
  dependsOn: string[]
  sources: string[]
  slot?: string
  collection?: string
  mode?: string
  lookbackDays?: number
  batchSize?: number
  limit?: number
  topK?: number
  extraCanonical?: string
}

interface PersistedPipelineSnapshot {
  id: string
  triggerKinds: string[]
  stepKinds: string[]
  triggers?: PersistedPipelineTriggerSnapshot[]
  steps?: PersistedPipelineStepSnapshot[]
}

interface PersistedManifestCapabilities {
  aiSlots: string[]
  pipelines: PersistedPipelineSnapshot[]
  hasRoom: boolean
}

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => stableCanonicalJson(v)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v)}`).join(',')}}`
}

function readFinitePositiveNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()))].sort()
}

function normalizePipelineTriggerSnapshot(t: unknown): PersistedPipelineTriggerSnapshot | undefined {
  if (typeof t === 'string' && t.trim() !== '') {
    return { kind: t.trim(), sources: [] }
  }
  if (!t || typeof t !== 'object' || Array.isArray(t)) return undefined
  const obj = t as Record<string, unknown>
  const kind = typeof obj.type === 'string'
    ? obj.type.trim()
    : typeof obj.kind === 'string'
      ? obj.kind.trim()
      : ''
  if (!kind) return undefined
  const schedObj = obj.schedule && typeof obj.schedule === 'object' && !Array.isArray(obj.schedule)
    ? obj.schedule as Record<string, unknown>
    : undefined
  const cron = typeof obj.cron === 'string' && obj.cron.trim() !== ''
    ? obj.cron.trim()
    : typeof schedObj?.cron === 'string' && schedObj.cron.trim() !== ''
      ? schedObj.cron.trim()
      : typeof obj.schedule === 'string' && obj.schedule.trim() !== ''
        ? obj.schedule.trim()
        : undefined
  const timezone = typeof obj.timezone === 'string' && obj.timezone.trim() !== ''
    ? obj.timezone.trim()
    : typeof schedObj?.timezone === 'string' && schedObj.timezone.trim() !== ''
      ? schedObj.timezone.trim()
      : undefined
  const debounceMinutes = readFinitePositiveNumber(obj.debounce_minutes)
  const lookbackDays = readFinitePositiveNumber(obj.default_lookback_days)
  const maxLookbackDays = readFinitePositiveNumber(obj.max_lookback_days)
  const rangeDays = readFinitePositiveNumber(obj.default_range_days)
  const maxRangeDays = readFinitePositiveNumber(obj.max_range_days)
  const sources = normalizeStringList(obj.sources)
  const knownKeys = new Set([
    'type', 'kind', 'sources', 'cron', 'timezone', 'schedule',
    'debounce_minutes', 'default_lookback_days', 'max_lookback_days',
    'default_range_days', 'max_range_days', 'name', 'description',
  ])
  const extra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (!knownKeys.has(k) && v !== undefined) extra[k] = v
  }
  const extraCanonical = Object.keys(extra).length > 0 ? stableCanonicalJson(extra) : undefined
  return {
    kind,
    sources,
    ...(cron !== undefined ? { cron } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(debounceMinutes !== undefined ? { debounceMinutes } : {}),
    ...(lookbackDays !== undefined ? { lookbackDays } : {}),
    ...(maxLookbackDays !== undefined ? { maxLookbackDays } : {}),
    ...(rangeDays !== undefined ? { rangeDays } : {}),
    ...(maxRangeDays !== undefined ? { maxRangeDays } : {}),
    ...(extraCanonical !== undefined ? { extraCanonical } : {}),
  }
}

function normalizePipelineStepSnapshot(st: unknown): PersistedPipelineStepSnapshot | undefined {
  if (!st || typeof st !== 'object' || Array.isArray(st)) return undefined
  const obj = st as Record<string, unknown>
  const nestedConfig = obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)
    ? obj.config as Record<string, unknown>
    : undefined
  const merged: Record<string, unknown> = { ...(nestedConfig ?? {}), ...obj }
  const id = typeof merged.id === 'string' ? merged.id.trim() : ''
  const kind = typeof merged.kind === 'string'
    ? merged.kind.trim()
    : typeof merged.type === 'string'
      ? merged.type.trim()
      : ''
  if (!kind) return undefined
  const dependsOn = normalizeStringList(merged.depends_on)
  const sources = normalizeStringList(merged.sources)
  const slot = typeof merged.slot === 'string' && merged.slot.trim() !== '' ? merged.slot.trim() : undefined
  const collection = typeof merged.collection === 'string' && merged.collection.trim() !== '' ? merged.collection.trim() : undefined
  const mode = typeof merged.mode === 'string' && merged.mode.trim() !== '' ? merged.mode.trim() : undefined
  const lookbackDays = readFinitePositiveNumber(merged.lookback_days)
  const batchSize = readFinitePositiveNumber(merged.batch_size)
  const limit = readFinitePositiveNumber(merged.limit)
  const topK = readFinitePositiveNumber(merged.top_k)
  const ignoredKeys = new Set([
    'id', 'kind', 'type', 'depends_on', 'sources', 'slot', 'collection', 'mode',
    'lookback_days', 'batch_size', 'limit', 'top_k', 'config', 'name', 'description',
  ])
  const extra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(merged)) {
    if (!ignoredKeys.has(k) && v !== undefined) extra[k] = v
  }
  const extraCanonical = Object.keys(extra).length > 0 ? stableCanonicalJson(extra) : undefined
  return {
    id,
    kind,
    dependsOn,
    sources,
    ...(slot !== undefined ? { slot } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(lookbackDays !== undefined ? { lookbackDays } : {}),
    ...(batchSize !== undefined ? { batchSize } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(extraCanonical !== undefined ? { extraCanonical } : {}),
  }
}

function isUpperBoundNumericCapCovered(next: number | undefined, prev: number | undefined): boolean {
  if (prev === undefined && next === undefined) return true
  if (prev === undefined || next === undefined) return false
  if (prev <= 0 || next <= 0) return next === prev
  return next <= prev
}

const DEFAULT_ON_DATA_CHANGE_DEBOUNCE_MINUTES = 15

function arePipelineSourcesCovered(next: string[], prev: string[], emptyMeansWildcard: boolean): boolean {
  if (emptyMeansWildcard) {
    if (prev.length === 0) return true
    if (next.length === 0) return false
  }
  const prevSet = new Set(prev)
  return !next.some((s) => !prevSet.has(s))
}

function effectiveOnDataChangeDebounceMinutes(raw: number | undefined): number | undefined {
  if (raw === undefined || raw === 0) return DEFAULT_ON_DATA_CHANGE_DEBOUNCE_MINUTES
  return raw > 0 ? raw : undefined
}

function isTriggerCoveredByPrevious(
  next: PersistedPipelineTriggerSnapshot,
  prev: PersistedPipelineTriggerSnapshot,
): boolean {
  if (next.kind !== prev.kind) return false
  if ((next.cron ?? '') !== (prev.cron ?? '')) return false
  if ((next.timezone ?? '') !== (prev.timezone ?? '')) return false
  if ((next.extraCanonical ?? '') !== (prev.extraCanonical ?? '')) return false
  if (!arePipelineSourcesCovered(next.sources, prev.sources, next.kind === 'on_data_change')) return false
  // Shortening debounce increases execution frequency; on_data_change defaults omitted/0 to 15 min per backend contract.
  if (next.kind === 'on_data_change') {
    const prevEff = effectiveOnDataChangeDebounceMinutes(prev.debounceMinutes)
    const nextEff = effectiveOnDataChangeDebounceMinutes(next.debounceMinutes)
    if (prevEff === undefined || nextEff === undefined || nextEff < prevEff) return false
  } else if (prev.debounceMinutes !== undefined && prev.debounceMinutes > 0) {
    if (next.debounceMinutes === undefined || next.debounceMinutes < prev.debounceMinutes) return false
  } else if (prev.debounceMinutes !== undefined) {
    if (next.debounceMinutes !== prev.debounceMinutes) return false
  } else if (next.debounceMinutes !== undefined && next.debounceMinutes <= 0) {
    return false
  }
  // Expanding, removing, or zeroing lookback/range caps widens data scope via server default fallback -> requires re-consent.
  if (!isUpperBoundNumericCapCovered(next.lookbackDays, prev.lookbackDays)) return false
  if (!isUpperBoundNumericCapCovered(next.maxLookbackDays, prev.maxLookbackDays)) return false
  if (!isUpperBoundNumericCapCovered(next.rangeDays, prev.rangeDays)) return false
  if (!isUpperBoundNumericCapCovered(next.maxRangeDays, prev.maxRangeDays)) return false
  return true
}

function isStepCoveredByPrevious(
  next: PersistedPipelineStepSnapshot,
  prev: PersistedPipelineStepSnapshot,
): boolean {
  if (next.kind !== prev.kind) return false
  if ((next.slot ?? '') !== (prev.slot ?? '')) return false
  if ((next.collection ?? '') !== (prev.collection ?? '')) return false
  if ((next.mode ?? '') !== (prev.mode ?? '')) return false
  if ((next.extraCanonical ?? '') !== (prev.extraCanonical ?? '')) return false
  if (next.dependsOn.join(',') !== prev.dependsOn.join(',')) return false
  if (!arePipelineSourcesCovered(next.sources, prev.sources, next.kind === 'semantic_recall')) return false
  if (!isUpperBoundNumericCapCovered(next.lookbackDays, prev.lookbackDays)) return false
  if (!isUpperBoundNumericCapCovered(next.batchSize, prev.batchSize)) return false
  if (!isUpperBoundNumericCapCovered(next.limit, prev.limit)) return false
  if (!isUpperBoundNumericCapCovered(next.topK, prev.topK)) return false
  return true
}

interface PersistedDesktopGrantRecord {
  installationId: string
  extensionId: string
  version: string
  webSha256: string
  grants: DesktopMiniAppGrantInput[]
  manifestPermissions?: PersistedPermissionDecl[]
  manifestCapabilities?: PersistedManifestCapabilities
  updatedAt: number
}

const DESKTOP_ALL_ONLY_SCOPES = new Set([
  'notification:send',
  'person:read',
  'recording:read',
  'call:read',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
])

function normalizeDesktopDeclRange(scope: string, rawRange: unknown): string {
  const s = scope.trim()
  if (DESKTOP_ALL_ONLY_SCOPES.has(s)) return 'all'
  if (s === 'room:session' || s === 'room:state') return 'room'
  const r = typeof rawRange === 'string' ? rawRange.trim().toLowerCase() : ''
  if (r === 'all' || r === 'topics' || r === 'selected_chats' || r === 'direct_only' || r === 'group_only' || r === 'created_by_app') {
    return r
  }
  return 'created_by_app'
}

function extractManifestCapabilities(manifest: Partial<MiniAppManifestV0>): PersistedManifestCapabilities {
  const aiSlotSet = new Set<string>()
  const aiObj = manifest.ai
  if (aiObj && typeof aiObj === 'object') {
    for (const slot of [...(Array.isArray(aiObj.required_slots) ? aiObj.required_slots : []), ...(Array.isArray(aiObj.optional_slots) ? aiObj.optional_slots : [])]) {
      if (typeof slot === 'string' && slot.trim() !== '') aiSlotSet.add(slot.trim())
    }
  }
  const pipelines: PersistedPipelineSnapshot[] = []
  if (Array.isArray(manifest.pipelines)) {
    for (const p of manifest.pipelines) {
      if (!p || typeof p !== 'object') continue
      const id = typeof p.id === 'string' ? p.id.trim() : ''
      if (!id) continue
      const triggers: PersistedPipelineTriggerSnapshot[] = []
      if (Array.isArray(p.triggers)) {
        for (const t of p.triggers as unknown[]) {
          const snap = normalizePipelineTriggerSnapshot(t)
          if (snap) triggers.push(snap)
        }
      }
      const steps: PersistedPipelineStepSnapshot[] = []
      if (Array.isArray(p.steps)) {
        for (const st of p.steps as unknown[]) {
          const snap = normalizePipelineStepSnapshot(st)
          if (snap) steps.push(snap)
        }
      }
      pipelines.push({
        id,
        triggerKinds: [...new Set(triggers.map((t) => t.kind))].sort(),
        stepKinds: [...new Set(steps.map((s) => s.kind))].sort(),
        triggers,
        steps,
      })
    }
  }
  pipelines.sort((a, b) => a.id.localeCompare(b.id))
  return {
    aiSlots: [...aiSlotSet].sort(),
    pipelines,
    hasRoom: Boolean(manifest.room && typeof manifest.room === 'object'),
  }
}

function diffManifestCapabilities(
  prev: PersistedManifestCapabilities | undefined,
  next: PersistedManifestCapabilities,
): DesktopMiniAppCapabilityChanges | undefined {
  const prevSlots = new Set(prev?.aiSlots ?? [])
  const addedAISlots = next.aiSlots.filter((slot) => !prevSlots.has(slot))
  const prevPipeById = new Map((prev?.pipelines ?? []).map((p) => [p.id, p]))
  const addedOrExpandedPipelines: string[] = []
  for (const p of next.pipelines) {
    const oldP = prevPipeById.get(p.id)
    if (!oldP) {
      addedOrExpandedPipelines.push(p.id)
      continue
    }
    const nextTriggers = p.triggers ?? []
    const nextSteps = p.steps ?? []
    // Fail closed if persisted snapshot predates structured triggers/steps capture and new manifest defines non-empty pipelines.
    if (!Array.isArray(oldP.triggers) || !Array.isArray(oldP.steps)) {
      if (nextTriggers.length > 0 || nextSteps.length > 0) {
        addedOrExpandedPipelines.push(p.id)
      }
      continue
    }
    const triggerExpanded =
      nextTriggers.length > oldP.triggers.length ||
      nextTriggers.some((nt) => !oldP.triggers!.some((ot) => isTriggerCoveredByPrevious(nt, ot)))
    if (triggerExpanded) {
      addedOrExpandedPipelines.push(p.id)
      continue
    }
    if (nextSteps.length > oldP.steps.length) {
      addedOrExpandedPipelines.push(p.id)
      continue
    }
    const usedOldStepIdx = new Set<number>()
    let stepExpanded = false
    for (const ns of nextSteps) {
      let matchedIdx = -1
      // Prefer exact ID match first, then fallback to unused compatible step if ID was empty.
      if (ns.id !== '') {
        matchedIdx = oldP.steps.findIndex((os, idx) => !usedOldStepIdx.has(idx) && os.id === ns.id && isStepCoveredByPrevious(ns, os))
      }
      if (matchedIdx < 0) {
        matchedIdx = oldP.steps.findIndex((os, idx) => !usedOldStepIdx.has(idx) && isStepCoveredByPrevious(ns, os))
      }
      if (matchedIdx < 0) {
        stepExpanded = true
        break
      }
      usedOldStepIdx.add(matchedIdx)
    }
    if (stepExpanded) {
      addedOrExpandedPipelines.push(p.id)
    }
  }
  const addedRoomCapability = !(prev?.hasRoom ?? false) && next.hasRoom
  if (addedAISlots.length === 0 && addedOrExpandedPipelines.length === 0 && !addedRoomCapability) {
    return undefined
  }
  return {
    ...(addedAISlots.length > 0 ? { addedAISlots } : {}),
    ...(addedOrExpandedPipelines.length > 0 ? { addedOrExpandedPipelines } : {}),
    ...(addedRoomCapability ? { addedRoomCapability: true } : {}),
  }
}

function desktopPermissionRangeRank(range: string): number {
  switch (range.trim().toLowerCase()) {
    case 'all': return 4
    case 'direct_only':
    case 'group_only': return 3
    case 'topics':
    case 'selected_chats': return 2
    default: return 1
  }
}

function isDesktopRangeExpansion(scope: string, baselineRange: string, requestedRange: string): boolean {
  const base = normalizeDesktopDeclRange(scope, baselineRange)
  const req = normalizeDesktopDeclRange(scope, requestedRange)
  if (base === req) return false
  if (
    (base === 'direct_only' && req === 'group_only') ||
    (base === 'group_only' && req === 'direct_only')
  ) {
    return true
  }
  return desktopPermissionRangeRank(req) > desktopPermissionRangeRank(base)
}

function toPersistedPermissionDecls(
  permissions: DesktopMiniAppSessionSummary['permissions'],
): PersistedPermissionDecl[] {
  return permissions.map((p) => ({
    scope: p.scope,
    required: p.scope === 'notification:send' ? false : p.required,
    default_range: normalizeDesktopDeclRange(p.scope, p.default_range),
  }))
}

interface EvaluatedPersistedGrants {
  mode: 'none' | 'exact' | 'silent_upgrade' | 'reconsent'
  grantedPermissions: DesktopMiniAppGrantInput[]
  grantsConfirmed: boolean
  isUpgradeReconsent?: boolean
  previousVersion?: string
  permissionChanges?: DesktopMiniAppPermissionChange[]
  capabilityChanges?: DesktopMiniAppCapabilityChanges
}

export class ArkmeDesktopMiniAppRuntime {
  private readonly sessions = new Map<string, DesktopMiniAppSessionInternal>()
  private readonly pendingConfirmations = new Map<string, PendingConfirmation>()
  private readonly persistedGrants = new Map<string, PersistedDesktopGrantRecord>()
  private readonly grantRevisions = new Map<string, number>()
  private readonly grantMutationQueue = new Map<string, Promise<void>>()
  private persistedGrantsLoaded = false
  private latestSessionId: string | undefined
  private readonly cacheDir: string
  private readonly persistGrantsToDisk: boolean
  private readonly fetchImpl: typeof fetch
  private readonly trustedKeys: ReadonlyMap<string, string>
  private server: http.Server | undefined
  private serverInitPromise: Promise<number> | undefined
  private isolatedPort = 0
  private readonly extraFrameAncestors = new Set<string>()

  constructor(private readonly options: ArkmeDesktopMiniAppRuntimeOptions) {
    this.persistGrantsToDisk = typeof options.cacheDirectory === 'string' && options.cacheDirectory.trim() !== ''
    this.cacheDir = options.cacheDirectory ?? path.join(os.tmpdir(), 'arkme-miniapp-desktop-preview')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.trustedKeys = parseTrustedKeys(options.trustedSigningKeys)
  }

  private grantsStorePath(): string {
    return path.join(this.cacheDir, 'grants-v1.json')
  }

  private ensurePersistedGrantsLoaded(): void {
    if (this.persistedGrantsLoaded) return
    this.persistedGrantsLoaded = true
    if (!this.persistGrantsToDisk) return
    const filePath = this.grantsStorePath()
    if (!existsSync(filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const entries = (parsed as { entries?: unknown }).entries
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return
      for (const [key, raw] of Object.entries(entries as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const rec = raw as Record<string, unknown>
        const installationId = typeof rec.installationId === 'string' ? rec.installationId.trim() : ''
        const extensionId = typeof rec.extensionId === 'string' ? rec.extensionId.trim() : ''
        const version = typeof rec.version === 'string' ? rec.version.trim() : ''
        const webSha256 = typeof rec.webSha256 === 'string' ? rec.webSha256.trim().toLowerCase() : ''
        if (!installationId || installationId !== key || !MINIAPP_ID_RE.test(extensionId) || !version || !SHA256_RE.test(webSha256)) {
          continue
        }
        const rawGrants = Array.isArray(rec.grants) ? rec.grants : []
        const grants: DesktopMiniAppGrantInput[] = []
        for (const item of rawGrants) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          const g = item as Record<string, unknown>
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          const range =
            g.range === 'all' || g.range === 'topics' || g.range === 'created_by_app' || g.range === 'room'
              ? g.range
              : undefined
          if (!scope || !range) continue
          const allowedTopics = Array.isArray(g.allowed_topic_uids)
            ? g.allowed_topic_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
            : undefined
          grants.push({
            scope,
            range,
            ...(range === 'topics' && allowedTopics && allowedTopics.length > 0 ? { allowed_topic_uids: allowedTopics } : {}),
          })
        }
        let manifestPermissions: PersistedPermissionDecl[] | undefined
        if (Array.isArray(rec.manifestPermissions)) {
          const parsedDecls: PersistedPermissionDecl[] = []
          for (const item of rec.manifestPermissions) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue
            const p = item as Record<string, unknown>
            const scope = typeof p.scope === 'string' ? p.scope.trim() : ''
            if (!scope) continue
            parsedDecls.push({
              scope,
              required: scope === 'notification:send' ? false : p.required !== false,
              default_range: normalizeDesktopDeclRange(scope, p.default_range),
            })
          }
          manifestPermissions = parsedDecls
        }
        let manifestCapabilities: PersistedManifestCapabilities | undefined
        if (rec.manifestCapabilities && typeof rec.manifestCapabilities === 'object' && !Array.isArray(rec.manifestCapabilities)) {
          const cap = rec.manifestCapabilities as Record<string, unknown>
          const aiSlots = Array.isArray(cap.aiSlots)
            ? cap.aiSlots.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()).sort()
            : []
          const pipelines: PersistedPipelineSnapshot[] = []
          if (Array.isArray(cap.pipelines)) {
            for (const item of cap.pipelines) {
              if (!item || typeof item !== 'object' || Array.isArray(item)) continue
              const p = item as Record<string, unknown>
              const id = typeof p.id === 'string' ? p.id.trim() : ''
              if (!id) continue
              const triggerKinds = Array.isArray(p.triggerKinds)
                ? p.triggerKinds.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()).sort()
                : []
              const stepKinds = Array.isArray(p.stepKinds)
                ? p.stepKinds.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()).sort()
                : []
              const parsedTriggers = Array.isArray(p.triggers)
                ? p.triggers
                    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && !Array.isArray(t)))
                    .map((t) => ({
                      kind: typeof t.kind === 'string' ? t.kind.trim() : '',
                      sources: normalizeStringList(t.sources),
                      ...(typeof t.cron === 'string' ? { cron: t.cron } : {}),
                      ...(typeof t.timezone === 'string' ? { timezone: t.timezone } : {}),
                      ...(readFinitePositiveNumber(t.debounceMinutes) !== undefined ? { debounceMinutes: readFinitePositiveNumber(t.debounceMinutes)! } : {}),
                      ...(readFinitePositiveNumber(t.lookbackDays) !== undefined ? { lookbackDays: readFinitePositiveNumber(t.lookbackDays)! } : {}),
                      ...(readFinitePositiveNumber(t.maxLookbackDays) !== undefined ? { maxLookbackDays: readFinitePositiveNumber(t.maxLookbackDays)! } : {}),
                      ...(readFinitePositiveNumber(t.rangeDays) !== undefined ? { rangeDays: readFinitePositiveNumber(t.rangeDays)! } : {}),
                      ...(readFinitePositiveNumber(t.maxRangeDays) !== undefined ? { maxRangeDays: readFinitePositiveNumber(t.maxRangeDays)! } : {}),
                      ...(typeof t.extraCanonical === 'string' ? { extraCanonical: t.extraCanonical } : {}),
                    }))
                    .filter((t) => t.kind !== '')
                : undefined
              const parsedSteps = Array.isArray(p.steps)
                ? p.steps
                    .filter((st): st is Record<string, unknown> => Boolean(st && typeof st === 'object' && !Array.isArray(st)))
                    .map((st) => ({
                      id: typeof st.id === 'string' ? st.id.trim() : '',
                      kind: typeof st.kind === 'string' ? st.kind.trim() : '',
                      dependsOn: normalizeStringList(st.dependsOn),
                      sources: normalizeStringList(st.sources),
                      ...(typeof st.slot === 'string' ? { slot: st.slot } : {}),
                      ...(typeof st.collection === 'string' ? { collection: st.collection } : {}),
                      ...(typeof st.mode === 'string' ? { mode: st.mode } : {}),
                      ...(readFinitePositiveNumber(st.lookbackDays) !== undefined ? { lookbackDays: readFinitePositiveNumber(st.lookbackDays)! } : {}),
                      ...(readFinitePositiveNumber(st.batchSize) !== undefined ? { batchSize: readFinitePositiveNumber(st.batchSize)! } : {}),
                      ...(readFinitePositiveNumber(st.limit) !== undefined ? { limit: readFinitePositiveNumber(st.limit)! } : {}),
                      ...(readFinitePositiveNumber(st.topK) !== undefined ? { topK: readFinitePositiveNumber(st.topK)! } : {}),
                      ...(typeof st.extraCanonical === 'string' ? { extraCanonical: st.extraCanonical } : {}),
                    }))
                    .filter((st) => st.kind !== '')
                : undefined
              pipelines.push({
                id,
                triggerKinds,
                stepKinds,
                ...(parsedTriggers !== undefined ? { triggers: parsedTriggers } : {}),
                ...(parsedSteps !== undefined ? { steps: parsedSteps } : {}),
              })
            }
          }
          manifestCapabilities = {
            aiSlots,
            pipelines: pipelines.sort((a, b) => a.id.localeCompare(b.id)),
            hasRoom: cap.hasRoom === true,
          }
        }
        this.persistedGrants.set(installationId, {
          installationId,
          extensionId,
          version,
          webSha256,
          grants,
          ...(manifestPermissions !== undefined ? { manifestPermissions } : {}),
          ...(manifestCapabilities !== undefined ? { manifestCapabilities } : {}),
          updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
        })
      }
    } catch {
      // Corrupt cache must fail closed (treat as no saved grants)
    }
  }

  private savePersistedGrant(record: PersistedDesktopGrantRecord): void {
    this.ensurePersistedGrantsLoaded()
    this.persistedGrants.set(record.installationId, record)
    if (!this.persistGrantsToDisk) return
    try {
      mkdirSync(this.cacheDir, { recursive: true })
      const filePath = this.grantsStorePath()
      const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
      const payload = JSON.stringify({
        schemaVersion: 1,
        entries: Object.fromEntries(this.persistedGrants.entries()),
      })
      writeFileSync(tmpPath, payload, { mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch {
      // Non-fatal: in-memory grant cache still protects current process reopens
    }
  }

  private evaluatePersistedGrants(
    installationId: string,
    extensionId: string,
    version: string,
    webSha256: string,
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions'],
    manifestCapabilities: PersistedManifestCapabilities,
  ): EvaluatedPersistedGrants {
    this.ensurePersistedGrantsLoaded()
    const saved = MINIAPP_ID_RE.test(extensionId) ? this.persistedGrants.get(installationId) : undefined
    if (normalizedPermissions.length === 0) {
      const capChanges = saved && saved.extensionId === extensionId
        ? diffManifestCapabilities(saved.manifestCapabilities, manifestCapabilities)
        : undefined
      if (saved && saved.extensionId === extensionId && (saved.version !== version || saved.webSha256 !== webSha256.toLowerCase())) {
        if (capChanges) {
          return {
            mode: 'reconsent',
            grantedPermissions: [],
            grantsConfirmed: false,
            isUpgradeReconsent: true,
            previousVersion: saved.version,
            permissionChanges: [],
            capabilityChanges: capChanges,
          }
        }
        return {
          mode: 'silent_upgrade',
          grantedPermissions: [],
          grantsConfirmed: true,
          previousVersion: saved.version,
        }
      }
      return { mode: 'exact', grantedPermissions: [], grantsConfirmed: true }
    }
    if (!saved || saved.extensionId !== extensionId) {
      return { mode: 'none', grantedPermissions: [], grantsConfirmed: false }
    }
    const declaredScopes = new Set(normalizedPermissions.map((p) => p.scope))
    const seen = new Set<string>()
    const restored: DesktopMiniAppGrantInput[] = []
    for (const g of saved.grants) {
      if (!declaredScopes.has(g.scope) || seen.has(g.scope)) continue
      if (g.scope === 'notification:send' || g.scope === 'person:read') {
        if (g.range !== 'all' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0)) continue
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: 'all' })
        continue
      }
      if (g.scope === 'room:session' || g.scope === 'room:state') {
        seen.add(g.scope)
        restored.push({ scope: g.scope, range: 'room' })
        continue
      }
      const range = g.range === 'all'
        ? 'all'
        : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
          ? 'topics'
          : 'created_by_app'
      seen.add(g.scope)
      restored.push({
        scope: g.scope,
        range,
        ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
      })
    }
    const allRequiredSatisfied = normalizedPermissions.every((p) => !p.required || seen.has(p.scope))
    const exactPackageMatch = saved.version === version && saved.webSha256 === webSha256.toLowerCase()
    if (exactPackageMatch && allRequiredSatisfied) {
      return {
        mode: 'exact',
        grantedPermissions: restored,
        grantsConfirmed: true,
      }
    }

    const grantedByScope = new Map(restored.map((g) => [g.scope, g]))
    const prevDeclByScope = saved.manifestPermissions
      ? new Map(saved.manifestPermissions.map((p) => [p.scope, p]))
      : undefined
    const changes: DesktopMiniAppPermissionChange[] = []

    for (const perm of normalizedPermissions) {
      const scope = perm.scope
      const requestedRange = normalizeDesktopDeclRange(scope, perm.default_range)
      const existingGrant = grantedByScope.get(scope)

      if (prevDeclByScope !== undefined) {
        const prevDecl = prevDeclByScope.get(scope)
        if (!prevDecl) {
          // Product rule: newly added optional `notification:send` starts OFF silently and uses on-demand in-app prompt.
          if (scope === 'notification:send' && !perm.required) {
            continue
          }
          changes.push({ scope, kind: 'added', newDefaultRange: requestedRange })
          continue
        }
        const prevDeclRange = normalizeDesktopDeclRange(scope, prevDecl.default_range)
        // Promoting an optional permission to required ALWAYS requires re-consent (even if currently enabled),
        // because the user loses the ability to turn it off later.
        if (!prevDecl.required && perm.required) {
          changes.push({
            scope,
            kind: 'became_required',
            previousDefaultRange: prevDeclRange,
            newDefaultRange: requestedRange,
          })
          continue
        }
        if (existingGrant) {
          const manifestWidened = isDesktopRangeExpansion(scope, prevDeclRange, requestedRange)
          const exceedsGrant = isDesktopRangeExpansion(scope, existingGrant.range, requestedRange)
          if (manifestWidened && exceedsGrant) {
            changes.push({
              scope,
              kind: 'range_expanded',
              previousDefaultRange: prevDeclRange,
              newDefaultRange: requestedRange,
            })
          }
          continue
        }
        if (perm.required) {
          changes.push({ scope, kind: 'became_required', newDefaultRange: requestedRange })
          continue
        }
        if (isDesktopRangeExpansion(scope, prevDeclRange, requestedRange)) {
          changes.push({
            scope,
            kind: 'range_expanded',
            previousDefaultRange: prevDeclRange,
            newDefaultRange: requestedRange,
          })
        }
        continue
      }

      // Legacy grants-v1.json entry without manifestPermissions: fail closed unless already covered by user's grant.
      if (existingGrant) {
        if (isDesktopRangeExpansion(scope, existingGrant.range, requestedRange)) {
          changes.push({
            scope,
            kind: 'range_expanded',
            previousDefaultRange: existingGrant.range,
            newDefaultRange: requestedRange,
          })
        }
        continue
      }
      if (scope === 'notification:send' && !perm.required) {
        continue
      }
      changes.push({ scope, kind: 'added', newDefaultRange: requestedRange })
    }

    const capabilityChanges = diffManifestCapabilities(saved.manifestCapabilities, manifestCapabilities)

    if (changes.length === 0 && !capabilityChanges && allRequiredSatisfied) {
      return {
        mode: 'silent_upgrade',
        grantedPermissions: restored,
        grantsConfirmed: true,
        previousVersion: saved.version,
      }
    }
    return {
      mode: 'reconsent',
      grantedPermissions: restored,
      grantsConfirmed: false,
      isUpgradeReconsent: true,
      previousVersion: saved.version,
      permissionChanges: changes,
      ...(capabilityChanges ? { capabilityChanges } : {}),
    }
  }

  private async resolvePersistedGrantsForOpen(input: {
    installationId: string
    extensionId: string
    version: string
    webSha256: string
    shareRef?: string
    normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
    manifestCapabilities: PersistedManifestCapabilities
    signal?: AbortSignal
  }): Promise<{
    grantedPermissions: DesktopMiniAppGrantInput[]
    grantsConfirmed: boolean
    snapshotGrantRevision: number
    isUpgradeReconsent?: boolean
    previousVersion?: string
    permissionChanges?: DesktopMiniAppPermissionChange[]
    capabilityChanges?: DesktopMiniAppCapabilityChanges
  }> {
    return await this.withInstallationGrantLock(input.installationId, async () => {
      const fresh = this.evaluatePersistedGrants(
        input.installationId,
        input.extensionId,
        input.version,
        input.webSha256,
        input.normalizedPermissions,
        input.manifestCapabilities,
      )
      if (fresh.mode !== 'silent_upgrade') {
        return {
          ...fresh,
          snapshotGrantRevision: this.currentGrantRevision(input.installationId),
        }
      }
      if (!MINIAPP_ID_RE.test(input.extensionId)) {
        return {
          grantedPermissions: fresh.grantedPermissions,
          grantsConfirmed: true,
          snapshotGrantRevision: this.currentGrantRevision(input.installationId),
        }
      }
      const targetHash = input.webSha256.toLowerCase()
      try {
        await this.options.extensionPost(
          '/api/v1/miniapps/grants/upsert',
          {
            installation_id: input.installationId,
            extension_id: input.extensionId,
            version: input.version,
            web_sha256: targetHash,
            grants: fresh.grantedPermissions,
            ...(input.shareRef ? { share_ref: input.shareRef } : {}),
          },
          input.signal,
        )
      } catch {
        // Fail closed when server grant renewal cannot complete: keep all prior settings pre-filled for explicit confirmation.
        return {
          grantedPermissions: fresh.grantedPermissions,
          grantsConfirmed: false,
          snapshotGrantRevision: this.currentGrantRevision(input.installationId),
          isUpgradeReconsent: true,
          ...(fresh.previousVersion ? { previousVersion: fresh.previousVersion } : {}),
          permissionChanges: [],
        }
      }

      const nextRevision = this.currentGrantRevision(input.installationId) + 1
      this.grantRevisions.set(input.installationId, nextRevision)
      this.savePersistedGrant({
        installationId: input.installationId,
        extensionId: input.extensionId,
        version: input.version,
        webSha256: targetHash,
        grants: fresh.grantedPermissions.map((g) => ({
          scope: g.scope,
          range: g.range,
          ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
        })),
        manifestPermissions: toPersistedPermissionDecls(input.normalizedPermissions),
        manifestCapabilities: input.manifestCapabilities,
        updatedAt: Date.now(),
      })
      this.syncSiblingSessionGrants(
        input.installationId,
        input.extensionId,
        input.version,
        targetHash,
        fresh.grantedPermissions,
      )
      return {
        grantedPermissions: fresh.grantedPermissions,
        grantsConfirmed: true,
        snapshotGrantRevision: nextRevision,
      }
    })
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

  /**
   * Registers an additional loopback host origin (e.g. desktop `standalone-core` UI port)
   * allowed to embed the isolated MiniApp preview iframe via CSP `frame-ancestors`.
   * Rejects non-loopback, non-http, credentialed, or malformed origins fail-closed.
   */
  registerAllowedFrameAncestor(rawOrigin: string): boolean {
    const trimmed = rawOrigin.trim()
    if (trimmed === '' || this.extraFrameAncestors.size >= 16) return false
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:') return false
      if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false
      if (parsed.username !== '' || parsed.password !== '') return false
      if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return false
      const port = Number(parsed.port)
      if (!Number.isInteger(port) || port < 1 || port > 65_535) return false
      this.extraFrameAncestors.add(`http://127.0.0.1:${port}`)
      this.extraFrameAncestors.add(`http://localhost:${port}`)
      return true
    } catch {
      return false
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
    webSha256?: string
    launchParams?: Record<string, unknown>
    signal?: AbortSignal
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
    const suppliedSha256 = input.webSha256?.trim().toLowerCase() ?? ''
    const webSha256 = SHA256_RE.test(suppliedSha256) ? suppliedSha256 : sha256Hex(readFileSync(entryFullPath))
    const installationId = extensionId ? `dsh-preview-${userId}-${extensionId}` : `dsh-local-${userId}-${randomBytes(4).toString('hex')}`
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    const storageSchemaVersion = Math.max(1, Math.trunc(Number(manifest.storage?.schema_version ?? 1)) || 1)
    const launchParams = sanitizeLaunchParams(input.launchParams)

    const normalizedPermissions = permissions.map((p) => {
      const scope = String(p.scope ?? '')
      const isNotification = scope === 'notification:send'
      const fallbackRange =
        DESKTOP_ALL_ONLY_SCOPES.has(scope)
          ? 'all'
          : (scope === 'room:session' || scope === 'room:state' ? 'room' : 'created_by_app')
      return {
        scope,
        default_range: DESKTOP_ALL_ONLY_SCOPES.has(scope) ? 'all' : String(p.default_range ?? fallbackRange),
        reason: String(p.reason ?? ''),
        required: isNotification ? false : p.required !== false,
      }
    })
    const manifestCapabilities = extractManifestCapabilities(manifest)
    const restored = await this.resolvePersistedGrantsForOpen({
      installationId,
      extensionId,
      version,
      webSha256,
      normalizedPermissions,
      manifestCapabilities,
      ...(input.signal ? { signal: input.signal } : {}),
    })

    // First-time open never auto-grants; reopening or permission-unchanged upgrades preserve prior grants silently.
    return this.registerSession(port, {
      sourceKind: 'local',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : path.basename(resolvedDir),
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir: resolvedDir,
      webSha256,
      installationId,
      manifestCapabilities,
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion,
      grantsConfirmed: restored.grantsConfirmed,
      openedGrantRevision: restored.snapshotGrantRevision,
      ...(restored.isUpgradeReconsent ? { isUpgradeReconsent: true } : {}),
      ...(restored.previousVersion ? { previousVersion: restored.previousVersion } : {}),
      ...(restored.permissionChanges ? { permissionChanges: restored.permissionChanges } : {}),
      ...(restored.capabilityChanges ? { capabilityChanges: restored.capabilityChanges } : {}),
      grantedPermissions: restored.grantedPermissions,
      ...(launchParams ? { launchParams } : {}),
      permissions: normalizedPermissions,
    })
  }

  async openCloud(input: {
    extensionId: string
    version?: string
    shareRef?: string
    launchParams?: Record<string, unknown>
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
    const launchParams = sanitizeLaunchParams(input.launchParams)

    const normalizedPermissions = permissions.map((p) => {
      const scope = String(p.scope ?? '')
      const isNotification = scope === 'notification:send'
      const fallbackRange =
        DESKTOP_ALL_ONLY_SCOPES.has(scope)
          ? 'all'
          : (scope === 'room:session' || scope === 'room:state' ? 'room' : 'created_by_app')
      return {
        scope,
        default_range: DESKTOP_ALL_ONLY_SCOPES.has(scope) ? 'all' : String(p.default_range ?? fallbackRange),
        reason: String(p.reason ?? ''),
        required: isNotification ? false : p.required !== false,
      }
    })
    const manifestCapabilities = extractManifestCapabilities(manifest)
    const restored = await this.resolvePersistedGrantsForOpen({
      installationId,
      extensionId,
      version,
      webSha256,
      ...(input.shareRef?.trim() ? { shareRef: input.shareRef.trim() } : {}),
      normalizedPermissions,
      manifestCapabilities,
      ...(input.signal ? { signal: input.signal } : {}),
    })

    // First-time open never auto-grants; reopening or permission-unchanged upgrades preserve prior grants silently.
    return this.registerSession(port, {
      sourceKind: 'cloud',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir: realpathSync(extractDir),
      webSha256,
      installationId,
      manifestCapabilities,
      ...(manifest.display && typeof manifest.display === 'object' ? { display: manifest.display as MiniAppDisplayDeclaration } : {}),
      storageSchemaVersion,
      grantsConfirmed: restored.grantsConfirmed,
      openedGrantRevision: restored.snapshotGrantRevision,
      ...(restored.isUpgradeReconsent ? { isUpgradeReconsent: true } : {}),
      ...(restored.previousVersion ? { previousVersion: restored.previousVersion } : {}),
      ...(restored.permissionChanges ? { permissionChanges: restored.permissionChanges } : {}),
      ...(restored.capabilityChanges ? { capabilityChanges: restored.capabilityChanges } : {}),
      grantedPermissions: restored.grantedPermissions,
      ...(launchParams ? { launchParams } : {}),
      ...(input.shareRef?.trim() ? { shareRef: input.shareRef.trim() } : {}),
      permissions: normalizedPermissions,
    })
  }

  private currentGrantRevision(installationId: string): number {
    return this.grantRevisions.get(installationId) ?? 0
  }

  private async withInstallationGrantLock<T>(installationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.grantMutationQueue.get(installationId) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => { release = resolve })
    const chained = prev.then(() => next, () => next)
    this.grantMutationQueue.set(installationId, chained)
    await prev.catch(() => undefined)
    try {
      return await fn()
    } finally {
      release()
      if (this.grantMutationQueue.get(installationId) === chained) {
        this.grantMutationQueue.delete(installationId)
      }
    }
  }

  private authoritativeGrantsForSession(session: DesktopMiniAppSessionInternal): DesktopMiniAppGrantInput[] {
    let source = session.grantedPermissions
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      this.ensurePersistedGrantsLoaded()
      const saved = this.persistedGrants.get(session.installationId)
      if (saved && saved.extensionId === session.extensionId) {
        source = saved.grants
      }
    }
    const declaredScopes = new Set(session.permissions.map((p) => p.scope))
    const seen = new Set<string>()
    const out: DesktopMiniAppGrantInput[] = []
    for (const g of source) {
      if (!declaredScopes.has(g.scope) || seen.has(g.scope)) continue
      if (g.scope === 'notification:send' || g.scope === 'person:read') {
        if (g.range !== 'all' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0)) continue
        seen.add(g.scope)
        out.push({ scope: g.scope, range: 'all' })
        continue
      }
      if (g.scope === 'room:session' || g.scope === 'room:state') {
        seen.add(g.scope)
        out.push({ scope: g.scope, range: 'room' })
        continue
      }
      const range = g.range === 'all'
        ? 'all'
        : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
          ? 'topics'
          : 'created_by_app'
      seen.add(g.scope)
      out.push({
        scope: g.scope,
        range,
        ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
      })
    }
    return out
  }

  private syncSiblingSessionGrants(
    installationId: string,
    extensionId: string,
    version: string,
    webSha256: string,
    authoritative: readonly DesktopMiniAppGrantInput[],
  ): void {
    const targetHash = webSha256.toLowerCase()
    for (const sibling of this.sessions.values()) {
      if (
        sibling.installationId !== installationId ||
        sibling.extensionId !== extensionId ||
        sibling.version !== version ||
        sibling.webSha256.toLowerCase() !== targetHash
      ) {
        continue
      }
      const declared = new Set(sibling.permissions.map((p) => p.scope))
      const filtered = authoritative
        .filter((g) => declared.has(g.scope))
        .map((g) => ({
          scope: g.scope,
          range: g.range,
          ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
        }))
      sibling.grantedPermissions = filtered
      if (filtered.some((g) => g.scope === 'notification:send')) {
        sibling.notificationPromptDismissedInSession = false
      }
    }
  }

  /**
   * Explicitly persists user-approved permissions for a preview session.
   * Supports either full-list grant confirmation (with optional `expectedGrantRevision`
   * conflict guard) or authoritative single-scope `toggle` mutation that never
   * resurrects permissions revoked in sibling sessions.
   */
  async confirmGrants(input: {
    sessionId: string
    grants?: DesktopMiniAppGrantInput[]
    toggle?: { scope: string; enabled: boolean }
    expectedGrantRevision?: number
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary> {
    const initialSession = this.sessions.get(input.sessionId)
    if (!initialSession) {
      throw new Error('小程序体验会话不存在或已过期')
    }
    return await this.withInstallationGrantLock(initialSession.installationId, async () => {
      const session = this.sessions.get(input.sessionId)
      if (!session) {
        throw new Error('小程序体验会话不存在或已过期')
      }
      const currentRevision = this.currentGrantRevision(session.installationId)
      const declaredByScope = new Map(session.permissions.map((p) => [p.scope, p]))
      const sanitized: DesktopMiniAppGrantInput[] = []

      if (input.toggle) {
        if (!session.grantsConfirmed) {
          throw new Error('请先完成小程序权限确认后再调整单个权限')
        }
        if (MINIAPP_ID_RE.test(session.extensionId)) {
          this.ensurePersistedGrantsLoaded()
          const saved = this.persistedGrants.get(session.installationId)
          if (
            saved &&
            saved.extensionId === session.extensionId &&
            (saved.version !== session.version || saved.webSha256 !== session.webSha256.toLowerCase())
          ) {
            throw new Error('小程序已在其他窗口更新到新版本，请重新打开后再修改权限')
          }
        }
        const targetScope = String(input.toggle.scope ?? '').trim()
        const targetPerm = declaredByScope.get(targetScope)
        if (!targetPerm) {
          throw new Error(`权限 ${targetScope} 未在小程序 manifest.json 中声明`)
        }
        if (targetPerm.required && !input.toggle.enabled) {
          throw new Error(`必需权限 ${targetScope} 不可关闭`)
        }
        const authoritative = this.authoritativeGrantsForSession(session)
        const authByScope = new Map(authoritative.map((g) => [g.scope, g]))
        for (const p of session.permissions) {
          const isTarget = p.scope === targetScope
          const existing = authByScope.get(p.scope)
          if (!isTarget) {
            // Never auto-grant missing non-target permissions or drop existing ranges during single-scope toggle.
            if (existing !== undefined) {
              sanitized.push({
                scope: existing.scope,
                range: existing.range,
                ...(existing.allowed_topic_uids ? { allowed_topic_uids: [...existing.allowed_topic_uids] } : {}),
              })
            }
            continue
          }
          if (!input.toggle.enabled) continue
          if (existing !== undefined) {
            sanitized.push({
              scope: existing.scope,
              range: existing.range,
              ...(existing.allowed_topic_uids ? { allowed_topic_uids: [...existing.allowed_topic_uids] } : {}),
            })
            continue
          }
          const range: 'created_by_app' | 'all' | 'room' =
            p.scope === 'notification:send' || p.scope === 'person:read' || p.default_range === 'all'
              ? 'all'
              : (p.scope === 'room:session' || p.scope === 'room:state' ? 'room' : 'created_by_app')
          sanitized.push({ scope: p.scope, range })
        }
      } else {
        if (
          typeof input.expectedGrantRevision === 'number' &&
          Number.isFinite(input.expectedGrantRevision) &&
          input.expectedGrantRevision !== currentRevision
        ) {
          throw new Error('权限已在其他窗口更新，请刷新后重试')
        }
        if (!session.grantsConfirmed && session.openedGrantRevision !== currentRevision) {
          throw new Error('权限已在其他窗口更新，请刷新后重试')
        }
        const rawList = Array.isArray(input.grants) ? input.grants : []
        const seen = new Set<string>()
        for (const g of rawList) {
          const scope = String(g.scope ?? '').trim()
          if (!declaredByScope.has(scope)) {
            throw new Error(`权限 ${scope} 未在小程序 manifest.json 中声明`)
          }
          if (seen.has(scope)) continue
          seen.add(scope)
          if (scope === 'person:read' || scope === 'notification:send') {
            if (g.range !== 'all' || (Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0)) {
              throw new Error(`${scope} 权限仅支持 range="all"`)
            }
            sanitized.push({ scope, range: 'all' })
            continue
          }
          if (scope === 'room:session' || scope === 'room:state') {
            sanitized.push({ scope, range: 'room' })
            continue
          }
          const range = g.range === 'all' ? 'all' : g.range === 'topics' && Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0 ? 'topics' : 'created_by_app'
          sanitized.push({
            scope,
            range,
            ...(range === 'topics' && g.allowed_topic_uids ? { allowed_topic_uids: g.allowed_topic_uids.map(String) } : {}),
          })
        }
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
            ...(session.shareRef ? { share_ref: session.shareRef } : {}),
          },
          input.signal,
        )
      }

      session.grantsConfirmed = true
      session.openedGrantRevision = currentRevision + 1
      delete session.isUpgradeReconsent
      delete session.previousVersion
      delete session.permissionChanges
      delete session.capabilityChanges
      this.grantRevisions.set(session.installationId, currentRevision + 1)
      if (MINIAPP_ID_RE.test(session.extensionId)) {
        this.savePersistedGrant({
          installationId: session.installationId,
          extensionId: session.extensionId,
          version: session.version,
          webSha256: session.webSha256.toLowerCase(),
          grants: sanitized.map((g) => ({
            scope: g.scope,
            range: g.range,
            ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
          })),
          manifestPermissions: toPersistedPermissionDecls(session.permissions),
          ...(session.manifestCapabilities ? { manifestCapabilities: session.manifestCapabilities } : {}),
          updatedAt: Date.now(),
        })
      }
      this.syncSiblingSessionGrants(session.installationId, session.extensionId, session.version, session.webSha256, sanitized)
      return this.toSummary(session)
    })
  }

  /**
   * Records an explicit user decline for `mp.notification.requestPermission` within
   * the current session so subsequent calls enter anti-nag cooldown cleanly.
   */
  declineNotificationPermission(input: {
    sessionId: string
    confirmationToken?: string
  }): { granted: false; status: 'denied'; system_push_enabled: boolean } {
    const session = this.sessions.get(input.sessionId)
    const token = input.confirmationToken?.trim()
    if (token) {
      const pending = this.pendingConfirmations.get(token)
      if (pending && pending.sessionId === input.sessionId) {
        this.pendingConfirmations.delete(token)
      }
    }
    if (session) {
      session.notificationPromptDismissedInSession = true
    }
    return { granted: false, status: 'denied', system_push_enabled: true }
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
      bridgeVersion: '1.0.0',
      capabilities: [
        'mp.ui.toast', 'mp.ui.setTitle', 'mp.ui.getTheme', 'mp.ui.shareMiniApp', 'mp.ui.saveImage', 'mp.ui.close',
        'mp.device.haptic', 'mp.audio.playSfx',
        'mp.local.get', 'mp.local.set', 'mp.local.remove', 'mp.local.listKeys', 'mp.local.getMeta', 'mp.local.clear',
        'mp.storage.get', 'mp.storage.set', 'mp.storage.remove', 'mp.storage.listKeys', 'mp.storage.getMeta', 'mp.storage.commitMigration',
        'mp.collection.upsert', 'mp.collection.delete', 'mp.collection.query', 'mp.collection.sync', 'mp.collection.beginMigration', 'mp.collection.commitMigration', 'mp.collection.abortMigration',
        'mp.ai.complete',
        'mp.notification.getPermissionStatus', 'mp.notification.requestPermission',
        'mp.notification.send', 'mp.notification.schedule.upsert', 'mp.notification.schedule.list', 'mp.notification.schedule.delete', 'mp.notification.history',
        'mp.data.topic.list', 'mp.data.topic.resolve',
        'mp.data.record.query', 'mp.data.record.search', 'mp.data.record.batchGet', 'mp.data.record.create',
        'mp.data.person.resolve',
        'mp.data.arrangement.query', 'mp.data.arrangement.batchGet', 'mp.data.arrangement.create', 'mp.data.arrangement.update', 'mp.data.arrangement.transition', 'mp.data.arrangement.delete',
      ].map((method) => ({ method, version: '1.0.0' })),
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
    if (method === 'mp.device.haptic' || method === 'mp.audio.playSfx') {
      return okReply({ ok: true, supported: false })
    }
    if (method.startsWith('mp.local.')) {
      const localRes = this.handleLocalStoreMethod(session, method, params)
      return localRes.ok ? okReply(localRes.data) : errReply(localRes.code, localRes.message)
    }

    if (method === 'mp.notification.getPermissionStatus') {
      const declared = session.permissions.some((p) => p.scope === 'notification:send')
      const granted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
      return okReply({
        status: granted ? 'granted' : 'denied',
        declared,
        system_push_enabled: true,
      })
    }

    if (method === 'mp.notification.requestPermission') {
      if (!session.grantsConfirmed) {
        return errReply('permission_denied', '请先完成小程序权限确认')
      }
      const declaredPerm = session.permissions.find((p) => p.scope === 'notification:send')
      if (!declaredPerm) {
        return errReply('permission_denied', '该小程序未在 manifest 中声明通知权限（notification:send）')
      }
      const alreadyGranted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
      if (alreadyGranted) {
        return okReply({ granted: true, status: 'granted', system_push_enabled: true })
      }
      if (session.notificationPromptDismissedInSession) {
        return okReply({ granted: false, status: 'denied', cooldown: true, system_push_enabled: true })
      }
      const rawReason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 120) : ''
      const reason = rawReason || declaredPerm.reason
      const payloadHash = sha256Hex(Buffer.from(JSON.stringify({ reason }), 'utf8'))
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
            kind: 'notification_permission',
            title: `允许「${session.name}」发送通知？`,
            summary: `${reason ? `用途：${reason}。` : ''}允许后该小程序可向「通知」对话发送提醒和系统推送（默认每日上限 ${ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp} 条），你可随时在小程序权限设置中关闭。`,
            ...(reason ? { reason } : {}),
            itemCount: 1,
            isDestructive: false,
          },
        }
      }
      this.pendingConfirmations.delete(token)
      try {
        const updatedSession = await this.confirmGrants({
          sessionId: session.sessionId,
          toggle: { scope: 'notification:send', enabled: true },
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        return {
          ...okReply({ granted: true, status: 'granted', system_push_enabled: true }),
          session: updatedSession,
        }
      } catch (error) {
        return errReply('upstream_unavailable', error instanceof Error ? error.message : '保存通知权限失败，请重试')
      }
    }

    // Enforce explicit user-confirmed grant before any privileged capability executes
    const requiredScope = METHOD_TO_REQUIRED_SCOPE[method]
    if (requiredScope) {
      const matchedGrant = session.grantedPermissions.find((g) => g.scope === requiredScope)
      if (!session.grantsConfirmed || !matchedGrant) {
        return errReply('permission_denied', `用户未授予 ${requiredScope} 权限`)
      }
      if ((requiredScope === 'person:read' || requiredScope === 'notification:send') && matchedGrant.range !== 'all') {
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

    const operationId = METHOD_TO_OPERATION_ID[method]
    if (operationId) {
      const normalizedParams = method === 'mp.notification.schedule.upsert'
        ? this.withDefaultScheduleTimezone(params)
        : params
      if (!MINIAPP_ID_RE.test(session.extensionId)) {
        if (method.startsWith('mp.notification.')) {
          return this.handleLocalNotificationMethod(session, id, method, normalizedParams)
        }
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
          input: normalizedParams,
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

    if (method === 'mp.room.getContext') {
      return okReply({ in_room: false, room_id: '', access_mode: '' })
    }
    if (method.startsWith('mp.room.')) {
      return errReply('bridge_unsupported', '一期多人联机房间暂仅支持在即我 iOS 客户端内使用，桌面预览模式仅支持单机与大厅预览')
    }

    return errReply('method_not_found', `Desktop preview does not support bridge method: ${method}`)
  }

  private withDefaultScheduleTimezone(params: Record<string, unknown>): Record<string, unknown> {
    if (!params.schedule || typeof params.schedule !== 'object' || Array.isArray(params.schedule)) {
      return params
    }
    const schedule = params.schedule as Record<string, unknown>
    if (typeof schedule.timezone === 'string' && schedule.timezone.trim() !== '') {
      return params
    }
    return {
      ...params,
      schedule: {
        ...schedule,
        timezone: defaultDesktopTimeZone(),
      },
    }
  }

  private handleLocalNotificationMethod(
    session: DesktopMiniAppSessionInternal,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ): DesktopMiniAppBridgeCallResult {
    const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } },
    })
    const fail = (code: string, message: string): DesktopMiniAppBridgeCallResult => ({
      reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta: {} } },
    })
    const now = Date.now()
    if (method === 'mp.notification.send') {
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      if (!title) return fail('invalid_request', '通知 title 不能为空')
      if (session.localNotifications.length >= ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp) {
        return fail('notification_daily_limit_exceeded', '今日通知配额已满')
      }
      const record: MiniAppNotificationRecord = {
        notification_uid: `mpn_local_${now}_${session.localNotifications.length + 1}`,
        extension_id: session.extensionId || 'local-preview',
        installation_id: session.installationId,
        app_name: session.name,
        source_kind: 'direct',
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        created_at: now,
        read_at: 0,
        unread: true,
      }
      session.localNotifications.unshift(record)
      return ok({
        sent: true,
        notification_uid: record.notification_uid,
        notification: record,
        daily_sent_today: session.localNotifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }
    if (method === 'mp.notification.schedule.upsert') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      const schedule = params.schedule && typeof params.schedule === 'object' ? params.schedule as MiniAppNotificationScheduleSpec : undefined
      if (!ruleKey || !title || !schedule?.kind) {
        return fail('invalid_request', 'schedule.upsert 缺少必填字段 rule_key / title / schedule')
      }
      const existing = session.localNotificationRules.get(ruleKey)
      if (!existing && session.localNotificationRules.size >= ARKME_MINIAPP_LIMITS.maxActiveNotificationRules) {
        return fail('notification_rule_limit_exceeded', '定时提醒规则数量已达上限')
      }
      const rule: MiniAppNotificationRule = {
        installation_id: session.installationId,
        extension_id: session.extensionId || 'local-preview',
        rule_key: ruleKey,
        app_name: session.name,
        enabled: params.enabled !== false,
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        schedule,
        next_fire_at: schedule.kind === 'once' && typeof schedule.fire_at === 'number'
          ? schedule.fire_at
          : now + Math.max(ARKME_MINIAPP_LIMITS.minNotificationIntervalMinutes, schedule.every_minutes ?? 60) * 60_000,
        fire_count: existing?.fire_count ?? 0,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      }
      session.localNotificationRules.set(ruleKey, rule)
      return ok({ rule })
    }
    if (method === 'mp.notification.schedule.list') {
      return ok({
        rules: [...session.localNotificationRules.values()],
        daily_sent_today: session.localNotifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }
    if (method === 'mp.notification.schedule.delete') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      if (!ruleKey) return fail('invalid_request', 'schedule.delete 需要非空 rule_key')
      return ok({ deleted: session.localNotificationRules.delete(ruleKey) })
    }
    if (method === 'mp.notification.history') {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 50) : 30
      return ok({
        items: session.localNotifications.slice(0, limit),
        next_cursor: '',
        unread_count: session.localNotifications.filter((n) => n.unread).length,
      })
    }
    return fail('method_not_found', `Unsupported notification method: ${method}`)
  }

  private pruneExpiredConfirmations(): void {
    const now = Date.now()
    for (const [k, v] of this.pendingConfirmations.entries()) {
      if (v.expiresAt < now) this.pendingConfirmations.delete(k)
    }
  }

  private registerSession(
    isolatedPort: number,
    input: Omit<
      DesktopMiniAppSessionInternal,
      'sessionId' | 'previewUrl' | 'createdAt' | 'localKV' | 'localOnlyKV' | 'localCollections' | 'localCollectionSeq' | 'localNotifications' | 'localNotificationRules' | 'notificationPromptDismissedInSession'
    >,
  ): DesktopMiniAppSessionSummary {
    const sessionId = randomBytes(16).toString('hex')
    const previewUrl = `http://127.0.0.1:${isolatedPort}/miniapp-preview/${sessionId}/${input.entry}`
    const session: DesktopMiniAppSessionInternal = {
      ...input,
      sessionId,
      previewUrl,
      createdAt: Date.now(),
      localKV: new Map(),
      localOnlyKV: new Map(),
      localCollections: new Map(),
      localCollectionSeq: 0,
      localNotifications: [],
      localNotificationRules: new Map(),
      notificationPromptDismissedInSession: false,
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
      entry: s.entry,
      previewUrl: s.previewUrl,
      storageSchemaVersion: s.storageSchemaVersion,
      grantsConfirmed: s.grantsConfirmed,
      grantRevision: s.grantsConfirmed ? this.currentGrantRevision(s.installationId) : s.openedGrantRevision,
      ...(s.isUpgradeReconsent ? { isUpgradeReconsent: true } : {}),
      ...(s.previousVersion ? { previousVersion: s.previousVersion } : {}),
      ...(s.permissionChanges ? { permissionChanges: s.permissionChanges } : {}),
      ...(s.capabilityChanges ? { capabilityChanges: s.capabilityChanges } : {}),
      grantedPermissions: s.grantedPermissions,
      permissions: s.permissions,
      ...(s.launchParams ? { launchParams: s.launchParams } : {}),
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
      const js = buildDesktopBridgeScript(sessionId, session.launchParams)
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
    const frameAncestors = [...new Set([
      `http://127.0.0.1:${this.options.webPort}`,
      `http://localhost:${this.options.webPort}`,
      ...this.extraFrameAncestors,
    ])].join(' ')
    const csp = [
      `default-src ${sessionBase}`,
      `script-src ${sessionBase}`,
      `style-src 'unsafe-inline' ${sessionBase}`,
      `img-src data: blob: ${sessionBase}`,
      `font-src data: ${sessionBase}`,
      `connect-src ${sessionBase}`,
      "object-src 'none'",
      "base-uri 'none'",
      `frame-ancestors ${frameAncestors}`,
    ].join('; ')

    if (safeRel === session.entry && (ext === '.html' || ext === '.htm')) {
      const html = injectDesktopPreviewHead(readFileSync(realAsset, 'utf8'), session.display)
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

  private handleLocalStoreMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
  ): { ok: true; data: unknown } | { ok: false; code: string; message: string } {
    const MAX_KEY_BYTES = 128
    const MAX_VALUE_BYTES = 64 * 1024
    const MAX_BATCH_KEYS = 20
    const MAX_BATCH_BYTES = 192 * 1024
    const MAX_TOTAL_KEYS = 500
    const MAX_TOTAL_BYTES = 2 * 1024 * 1024

    const store = session.localOnlyKV
    const isValidKey = (k: string): boolean => {
      if (!k || k.includes('\0')) return false
      const b = Buffer.byteLength(k, 'utf8')
      return b >= 1 && b <= MAX_KEY_BYTES
    }
    const bytesOfMap = (m: Map<string, string>): number => {
      let total = 0
      for (const [k, v] of m.entries()) total += Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v, 'utf8')
      return total
    }

    if (method === 'mp.local.get') {
      if (!Array.isArray(params.keys) || params.keys.length === 0) {
        return { ok: false, code: 'invalid_request', message: 'mp.local.get 需要非空 keys 数组' }
      }
      if (params.keys.length > MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
      }
      const items: Record<string, string | null> = {}
      let responseBytes = 2
      for (const rawKey of params.keys) {
        if (typeof rawKey !== 'string' || !isValidKey(rawKey)) {
          return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
        }
        const val = store.get(rawKey) ?? null
        responseBytes += Buffer.byteLength(JSON.stringify(rawKey), 'utf8') + Buffer.byteLength(JSON.stringify(val), 'utf8') + 2
        if (responseBytes > MAX_BATCH_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单批本地存储读取总大小超过 192 KiB 上限' }
        }
        items[rawKey] = val
      }
      return { ok: true, data: { items } }
    }
    if (method === 'mp.local.set') {
      const rawItems = params.items
      if (!rawItems || typeof rawItems !== 'object' || Array.isArray(rawItems)) {
        return { ok: false, code: 'invalid_request', message: 'mp.local.set 需要非空 items 对象（Record<string, string>）' }
      }
      const entries = Object.entries(rawItems as Record<string, unknown>)
      if (entries.length === 0) {
        return { ok: false, code: 'invalid_request', message: 'mp.local.set 需要非空 items 对象（Record<string, string>）' }
      }
      if (entries.length > MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
      }
      let batchBytes = 2
      const validated: Array<[string, string]> = []
      for (const [k, v] of entries) {
        if (!isValidKey(k)) {
          return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
        }
        if (typeof v !== 'string') {
          return { ok: false, code: 'invalid_request', message: 'mp.local.set 所有值必须为字符串（对象请先 JSON.stringify）' }
        }
        if (Buffer.byteLength(v, 'utf8') > MAX_VALUE_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单条本地存储值超过 64 KiB 上限' }
        }
        batchBytes += Buffer.byteLength(JSON.stringify(k), 'utf8') + Buffer.byteLength(JSON.stringify(v), 'utf8') + 2
        if (batchBytes > MAX_BATCH_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单批本地存储写入总大小超过 192 KiB 上限' }
        }
        validated.push([k, v])
      }
      // Atomic candidate check before mutating store
      const candidate = new Map(store)
      for (const [k, v] of validated) candidate.set(k, v)
      const nextBytes = bytesOfMap(candidate)
      if (candidate.size > MAX_TOTAL_KEYS || nextBytes > MAX_TOTAL_BYTES) {
        return { ok: false, code: 'quota_exceeded', message: '本地离线存储已达上限（2 MiB / 500 键）' }
      }
      for (const [k, v] of validated) store.set(k, v)
      return {
        ok: true,
        data: { key_count: store.size, bytes_used: nextBytes, max_bytes: MAX_TOTAL_BYTES, max_keys: MAX_TOTAL_KEYS },
      }
    }
    if (method === 'mp.local.remove') {
      if (!Array.isArray(params.keys) || params.keys.length === 0) {
        return { ok: false, code: 'invalid_request', message: 'mp.local.remove 需要非空 keys 数组' }
      }
      if (params.keys.length > MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
      }
      const validKeys: string[] = []
      for (const rawKey of params.keys) {
        if (typeof rawKey !== 'string' || !isValidKey(rawKey)) {
          return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
        }
        validKeys.push(rawKey)
      }
      for (const k of validKeys) store.delete(k)
      return { ok: true, data: { key_count: store.size, bytes_used: bytesOfMap(store) } }
    }
    if (method === 'mp.local.listKeys') {
      const prefix = typeof params.prefix === 'string' ? params.prefix : ''
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
      return { ok: true, data: { keys, key_count: store.size, bytes_used: bytesOfMap(store) } }
    }
    if (method === 'mp.local.getMeta') {
      return {
        ok: true,
        data: { key_count: store.size, bytes_used: bytesOfMap(store), max_bytes: MAX_TOTAL_BYTES, max_keys: MAX_TOTAL_KEYS },
      }
    }
    if (method === 'mp.local.clear') {
      store.clear()
      return { ok: true, data: { cleared: true, key_count: 0, bytes_used: 0 } }
    }
    return { ok: false, code: 'method_not_found', message: `不支持的 local 存储方法: ${method}` }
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
        session.localCollections.set(key, {
          collection: col,
          doc_id: docId,
          version: nextVer,
          seq: session.localCollectionSeq,
          sort_key: typeof item.sort_key === 'string' ? item.sort_key : undefined,
          tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
          summary: typeof item.summary === 'string' ? item.summary : undefined,
          payload: (item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}),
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
        session.localCollections.set(key, { ...existing, version: nextVer, seq: session.localCollectionSeq, payload: undefined, deleted: true, updated_at: now })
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
      return {
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: session.localCollectionSeq,
        min_available_seq: 1,
        items: list.slice(0, limit),
        has_more: list.length > limit,
        full_resync_required: false,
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
