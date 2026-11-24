import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { ARKME_MINIAPP_FORMAT, type MiniAppManifestV0 } from './types.js'
import type { MiniAppAuthedPost } from './publisher.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const SESSION_ID_RE = /^[a-f0-9]{24,64}$/
const MAX_ZIP_FILES = 200
const MAX_ZIP_EXTRACTED_BYTES = 6 * 1024 * 1024
const MAX_BRIDGE_BODY_BYTES = 256 * 1024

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

export interface DesktopMiniAppSessionSummary {
  sessionId: string
  sourceKind: 'local' | 'cloud'
  extensionId: string
  name: string
  description: string
  version: string
  entry: string
  previewPath: string
  bridgePath: string
  previewUrl: string
  permissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  createdAt: number
}

interface DesktopMiniAppSessionInternal extends DesktopMiniAppSessionSummary {
  rootDir: string
  webSha256: string
  installationId: string
  localKV: Map<string, string>
}

export interface ArkmeDesktopMiniAppRuntimeOptions {
  extensionPost: MiniAppAuthedPost
  runtimeInvoke: DesktopMiniAppRuntimeInvoke
  currentUserId: () => Promise<number | undefined>
  routePrefix: string
  webPort: number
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
  'mp.data.arrangement.query': 'queryArrangements',
  'mp.data.arrangement.batchGet': 'batchGetArrangements',
  'mp.data.arrangement.create': 'createArrangements',
  'mp.data.arrangement.update': 'updateArrangements',
  'mp.data.arrangement.transition': 'transitionArrangements',
  'mp.data.arrangement.delete': 'deleteArrangements',
}

const DEFAULT_THEME_TOKENS = {
  bg: '#F7F8FA',
  surface: '#FFFFFF',
  text_primary: '#181A1F',
  text_secondary: '#6B7280',
  accent: '#5B6FE6',
  border: '#E5E7EB',
  danger: '#E5484D',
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

/**
 * Pure Node.js safe ZIP extractor (STORED + DEFLATED) with zip-slip, symlink,
 * file-count, and uncompressed-size limits.
 */
export function extractMiniAppZipSafely(zipBuffer: Buffer, destDir: string): string[] {
  // Locate End of Central Directory (EOCD) record (signature 0x06054b50)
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

    // Reject symlinks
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

function buildDesktopBridgeScript(sessionId: string, bridgeEndpoint: string): string {
  return `(function () {
  if (typeof window === 'undefined') return;
  if (window.__ARKME_DESKTOP_MP_INSTALLED__) return;
  window.__ARKME_DESKTOP_MP_INSTALLED__ = true;

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var BRIDGE_URL = ${JSON.stringify(bridgeEndpoint)};
  var MAX_STORAGE_BATCH_KEYS = 20;
  var MAX_STORAGE_BATCH_BYTES = 192 * 1024;
  var DEFAULT_TIMEOUT_MS = 15000;
  var AI_TIMEOUT_MS = 70000;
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

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.__arkme_miniapp_bridge_res__ !== true || data.sessionId !== SESSION_ID) return;
    if (data.reply) dispatch(data.reply);
  });

  function makeBridgeError(code, message, meta) {
    var err = new Error(message || 'Bridge call failed');
    err.name = 'MiniAppBridgeError';
    err.code = code || 'upstream_unavailable';
    err.meta = meta || {};
    return err;
  }

  function handleIncoming(msg) {
    if (!msg || msg.v !== 1 || msg.source !== 'host') return;
    if (msg.type === 'event' || msg.type === 'capabilities') {
      var name = msg.type === 'event' ? (msg.event || msg.method || '') : (msg.method || 'capabilities.changed');
      var set = listeners.get(name);
      if (!set) return;
      var data = msg.type === 'event' ? (msg.payload || msg.params || {}) : (msg.params || {});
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

  try {
    Object.defineProperty(window, '__ARKME_BRIDGE_RECEIVE__', {
      configurable: true,
      enumerable: true,
      get: function () { return dispatch; },
      set: function (fn) { externalReceiver = typeof fn === 'function' ? fn : null; }
    });
  } catch (_) {
    window.__ARKME_BRIDGE_RECEIVE__ = dispatch;
  }

  function postEnvelope(rawOrObj) {
    var envelope = typeof rawOrObj === 'string' ? JSON.parse(rawOrObj) : rawOrObj;
    var startedAt = Date.now();
    var method = envelope && envelope.method ? String(envelope.method) : (envelope && envelope.type ? String(envelope.type) : 'unknown');

    // Host UI methods handled directly by Desktop Preview Shell
    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.toast' ||
      method === 'mp.ui.setTitle' ||
      method === 'mp.ui.close' ||
      method === 'mp.ui.shareMiniApp' ||
      method === 'mp.ui.saveImage'
    )) {
      var params = envelope.params || {};
      notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: params });
      var data = method === 'mp.ui.toast' ? { shown: true }
        : method === 'mp.ui.setTitle' ? { title: String(params.title || '') }
        : method === 'mp.ui.close' ? { closed: true }
        : method === 'mp.ui.saveImage' ? { saved: true }
        : { shared: true };
      notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
      Promise.resolve().then(function () {
        dispatch({
          v: 1,
          type: 'response',
          id: envelope.id,
          source: 'host',
          target: 'web',
          method: method,
          result: { ok: true, data: data, error: null, meta: {} }
        });
      });
      return;
    }

    // When embedded inside the sandboxed Desktop Player iframe (opaque origin, no allow-same-origin),
    // relay bridge calls through window.parent so the MiniApp has zero access to host origin APIs.
    if (window.parent && window.parent !== window && window.origin === 'null') {
      notifyParent({
        __arkme_miniapp_bridge_req__: true,
        sessionId: SESSION_ID,
        envelope: envelope,
        startedAt: startedAt
      });
      return;
    }

    fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope)
    }).then(function (res) {
      return res.json();
    }).then(function (reply) {
      var ok = !(reply && reply.result && reply.result.ok === false);
      var err = reply && reply.result && reply.result.error;
      notifyParent({
        __arkme_miniapp_diag__: true,
        sessionId: SESSION_ID,
        method: method,
        ok: ok,
        code: err && err.code ? String(err.code) : undefined,
        message: err && err.message ? String(err.message) : undefined,
        durationMs: Date.now() - startedAt
      });
      if (reply) dispatch(reply);
    }).catch(function (err) {
      var message = err && err.message ? String(err.message) : 'Desktop preview bridge request failed';
      notifyParent({
        __arkme_miniapp_diag__: true,
        sessionId: SESSION_ID,
        method: method,
        ok: false,
        code: 'upstream_unavailable',
        message: message,
        durationMs: Date.now() - startedAt
      });
      if (envelope && envelope.id) {
        dispatch({
          v: 1,
          type: 'response',
          id: envelope.id,
          source: 'host',
          target: 'web',
          method: method,
          result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: message }, meta: {} }
        });
      }
    });
  }

  // Expose WKWebView-compatible messageHandler so bundled @arkme/miniapp-sdk also works identically to iOS
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.ArkmeMiniAppBridge = {
    postMessage: function (payload) { postEnvelope(payload); }
  };

  function callOnce(method, params, timeoutMs) {
    seq += 1;
    var id = 'mp_desktop_' + epoch + '_' + seq;
    var waitMs = typeof timeoutMs === 'number' && timeoutMs > 0
      ? timeoutMs
      : (method === 'mp.ai.complete' ? AI_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(makeBridgeError('timeout', 'Bridge request timed out: ' + method, {}));
      }, waitMs);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      postEnvelope({
        v: 1,
        type: 'request',
        id: id,
        source: 'web',
        target: 'host',
        method: method,
        params: params === undefined ? {} : params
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
    return function () { set.delete(listener); };
  }

  function ready() {
    postEnvelope({ v: 1, type: 'ready', source: 'web', target: 'host' });
  }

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
        close: function () { return call('mp.ui.close', {}); }
      },
      media: {
        pickImage: function () { return call('mp.media.pickImage', {}); }
      },
      storage: {
        get: storageGet,
        set: storageSet,
        remove: function (p) { return call('mp.storage.remove', Array.isArray(p) ? { keys: p } : (p || {})); },
        listKeys: function (p) { return call('mp.storage.listKeys', p || {}); },
        getMeta: function () { return call('mp.storage.getMeta', {}); },
        commitMigration: function (p) { return call('mp.storage.commitMigration', p || {}); }
      },
      ai: {
        complete: function (p) { return call('mp.ai.complete', p || {}); }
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
        arrangement: {
          query: function (p) { return call('mp.data.arrangement.query', p || {}); },
          batchGet: function (p) { return call('mp.data.arrangement.batchGet', p || {}); },
          create: function (p) { return call('mp.data.arrangement.create', p || {}); },
          update: function (p) { return call('mp.data.arrangement.update', p || {}); },
          transition: function (p) { return call('mp.data.arrangement.transition', p || {}); },
          delete: function (p) { return call('mp.data.arrangement.delete', p || {}); }
        }
      }
    };
  }
})();`
}

function injectDesktopPreviewHead(html: string): string {
  const themeStyle = `<style data-arkme-theme="v1">:root{--arkme-bg:${DEFAULT_THEME_TOKENS.bg};--arkme-surface:${DEFAULT_THEME_TOKENS.surface};--arkme-text-primary:${DEFAULT_THEME_TOKENS.text_primary};--arkme-text-secondary:${DEFAULT_THEME_TOKENS.text_secondary};--arkme-accent:${DEFAULT_THEME_TOKENS.accent};--arkme-border:${DEFAULT_THEME_TOKENS.border};--arkme-danger:${DEFAULT_THEME_TOKENS.danger};}</style>`
  const bridgeTag = `<script src="./__arkme_desktop_mp_bridge__.js"></script>`
  const injection = `${themeStyle}${bridgeTag}`
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${injection}`)
  }
  return `${injection}${html}`
}

export class ArkmeDesktopMiniAppRuntime {
  private readonly sessions = new Map<string, DesktopMiniAppSessionInternal>()
  private latestSessionId: string | undefined
  private readonly cacheDir: string
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: ArkmeDesktopMiniAppRuntimeOptions) {
    this.cacheDir = options.cacheDirectory ?? path.join(os.tmpdir(), 'arkme-miniapp-desktop-preview')
    this.fetchImpl = options.fetchImpl ?? fetch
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

    const userId = (await this.options.currentUserId()) ?? 0
    const extensionId = input.extensionId?.trim() ?? ''
    const version = input.version?.trim() || (typeof manifest.version === 'string' ? manifest.version : '0.1.0')
    const webSha256 = sha256Hex(readFileSync(entryFullPath))
    const installationId = extensionId ? `dsh-preview-${userId}-${extensionId}` : `dsh-local-${userId}-${randomBytes(4).toString('hex')}`
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []

    if (MINIAPP_ID_RE.test(extensionId)) {
      await this.ensureCloudGrant({
        installationId,
        extensionId,
        version,
        webSha256,
        permissions,
      }).catch(() => undefined)
    }

    return this.registerSession({
      sourceKind: 'local',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : path.basename(resolvedDir),
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir: resolvedDir,
      webSha256,
      installationId,
      permissions: permissions.map((p) => ({
        scope: String(p.scope ?? ''),
        default_range: String(p.default_range ?? 'created_by_app'),
        reason: String(p.reason ?? ''),
        required: p.required !== false,
      })),
    })
  }

  async openCloud(input: {
    extensionId: string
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
      manifest?: Partial<MiniAppManifestV0>
      revoked?: boolean
    }
    const resolved = await this.options.extensionPost<ResolveInstallPayload>(
      '/api/v1/extensions/resolve-install',
      {
        extension_id: extensionId,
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

    const version = resolved.version?.trim() || '0.0.0'
    const shaPrefix = (resolved.artifact_sha256 ?? 'latest').slice(0, 12)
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
      if (resolved.artifact_sha256) {
        const actualSha = sha256Hex(zipBuffer)
        if (actualSha !== resolved.artifact_sha256.toLowerCase()) {
          throw new Error('小程序安装包 SHA-256 校验失败')
        }
      }
      extractMiniAppZipSafely(zipBuffer, extractDir)
    }

    const manifestPath = path.join(extractDir, 'manifest.json')
    const manifest = existsSync(manifestPath)
      ? JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<MiniAppManifestV0>
      : (resolved.manifest ?? {})
    const entry = sanitizeRelativeEntryPath(typeof manifest.entry === 'string' && manifest.entry.trim() !== '' ? manifest.entry : 'index.html')
    const userId = (await this.options.currentUserId()) ?? 0
    const installationId = `dsh-preview-${userId}-${extensionId}`
    const webSha256 = resolved.artifact_sha256?.trim() || sha256Hex(readFileSync(path.join(extractDir, entry)))
    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : []

    await this.ensureCloudGrant({
      installationId,
      extensionId,
      version,
      webSha256,
      permissions,
      ...(input.shareRef?.trim() ? { shareRef: input.shareRef.trim() } : {}),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }).catch(() => undefined)

    return this.registerSession({
      sourceKind: 'cloud',
      extensionId,
      name: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : extensionId,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      version,
      entry,
      rootDir: realpathSync(extractDir),
      webSha256,
      installationId,
      permissions: permissions.map((p) => ({
        scope: String(p.scope ?? ''),
        default_range: String(p.default_range ?? 'created_by_app'),
        reason: String(p.reason ?? ''),
        required: p.required !== false,
      })),
    })
  }

  private async ensureCloudGrant(input: {
    installationId: string
    extensionId: string
    version: string
    webSha256: string
    permissions: Array<{ scope?: string; default_range?: string }>
    shareRef?: string
    signal?: AbortSignal
  }): Promise<void> {
    const grants = input.permissions
      .filter((p) => typeof p.scope === 'string' && p.scope.trim() !== '')
      .map((p) => ({
        scope: p.scope!.trim(),
        // Downgrade topics without explicit topic UIDs to created_by_app so server grant upsert accepts it cleanly
        range: p.default_range === 'all' ? 'all' : 'created_by_app',
      }))
    await this.options.extensionPost(
      '/api/v1/miniapps/grants/upsert',
      {
        installation_id: input.installationId,
        extension_id: input.extensionId,
        version: input.version,
        web_sha256: input.webSha256,
        grants,
        ...(input.shareRef ? { share_ref: input.shareRef } : {}),
      },
      input.signal,
    )
  }

  private registerSession(input: Omit<DesktopMiniAppSessionInternal, 'sessionId' | 'previewPath' | 'bridgePath' | 'previewUrl' | 'createdAt' | 'localKV'>): DesktopMiniAppSessionSummary {
    const sessionId = randomBytes(16).toString('hex')
    const prefix = this.options.routePrefix.replace(/\/+$/, '')
    const previewPath = `${prefix}/${sessionId}/${input.entry}`
    const bridgePath = `${prefix}/${sessionId}/__arkme_desktop_mp_bridge__`
    const previewUrl = `http://127.0.0.1:${this.options.webPort}${previewPath}`
    const session: DesktopMiniAppSessionInternal = {
      ...input,
      sessionId,
      previewPath,
      bridgePath,
      previewUrl,
      createdAt: Date.now(),
      localKV: new Map(),
    }
    this.sessions.set(sessionId, session)
    this.latestSessionId = sessionId
    // Cap session map to most recent 24 sessions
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
      previewPath: s.previewPath,
      bridgePath: s.bridgePath,
      previewUrl: s.previewUrl,
      permissions: s.permissions,
      createdAt: s.createdAt,
    }
  }

  createRouteHandler(config: { allowNonLoopback: boolean }) {
    const prefix = this.options.routePrefix.replace(/\/+$/, '')
    return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (!config.allowNonLoopback && !isLoopback(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Loopback access required')
        return
      }
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = parsedUrl.pathname
      if (!pathname.startsWith(`${prefix}/`)) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const rest = pathname.slice(prefix.length + 1)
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

      if (relAsset === '__arkme_desktop_mp_bridge__.js' && req.method === 'GET') {
        const js = buildDesktopBridgeScript(sessionId, `${prefix}/${sessionId}/__arkme_desktop_mp_bridge__`)
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(js)
        return
      }

      if (relAsset === '__arkme_desktop_mp_bridge__' && req.method === 'POST') {
        await this.handleBridgePost(session, req, res)
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405)
        res.end('Method Not Allowed')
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
      const requestHost = req.headers.host || `127.0.0.1:${this.options.webPort}`
      const sessionBaseOrigin = `http://${requestHost}${prefix}/${sessionId}/`
      const csp = [
        `default-src 'self' ${sessionBaseOrigin}`,
        `script-src 'self' ${sessionBaseOrigin}`,
        `style-src 'self' 'unsafe-inline' ${sessionBaseOrigin}`,
        `img-src 'self' data: blob: ${sessionBaseOrigin}`,
        `font-src 'self' data: ${sessionBaseOrigin}`,
        `connect-src 'self' ${sessionBaseOrigin}`,
        "object-src 'none'",
        `base-uri 'self' ${sessionBaseOrigin}`,
        `frame-ancestors 'self' http://127.0.0.1:${this.options.webPort} http://localhost:${this.options.webPort}`,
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
  }

  private async handleBridgePost(session: DesktopMiniAppSessionInternal, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buf.byteLength
      if (bytes > MAX_BRIDGE_BODY_BYTES) {
        this.writeJson(res, 413, { ok: false, error: { code: 'payload_too_large', message: 'Bridge payload too large' } })
        return
      }
      chunks.push(buf)
    }
    let envelope: Record<string, unknown>
    try {
      envelope = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    } catch {
      this.writeJson(res, 400, { ok: false, error: { code: 'invalid_request', message: 'Invalid JSON envelope' } })
      return
    }

    const capabilitiesPayload = {
      platform: 'desktop-preview',
      bridgeVersion: '1.0.0',
      capabilities: [
        'mp.ui.toast', 'mp.ui.setTitle', 'mp.ui.getTheme', 'mp.ui.shareMiniApp', 'mp.ui.saveImage', 'mp.ui.close',
        'mp.storage.get', 'mp.storage.set', 'mp.storage.remove', 'mp.storage.listKeys', 'mp.storage.getMeta', 'mp.storage.commitMigration',
        'mp.ai.complete',
        'mp.data.topic.list', 'mp.data.topic.resolve',
        'mp.data.record.query', 'mp.data.record.search', 'mp.data.record.batchGet', 'mp.data.record.create',
        'mp.data.arrangement.query', 'mp.data.arrangement.batchGet', 'mp.data.arrangement.create', 'mp.data.arrangement.update', 'mp.data.arrangement.transition', 'mp.data.arrangement.delete',
      ].map((method) => ({ method, version: '1.0.0' })),
      extension_id: session.extensionId,
      app_version: session.version,
      granted_permissions: session.permissions.map((p) => p.scope),
      theme: DEFAULT_THEME_TOKENS,
    }

    if (envelope.type === 'ready') {
      this.writeJson(res, 200, {
        v: 1,
        type: 'capabilities',
        source: 'host',
        target: 'web',
        method: 'capabilities.changed',
        params: capabilitiesPayload,
      })
      return
    }

    const id = typeof envelope.id === 'string' ? envelope.id : ''
    const method = typeof envelope.method === 'string' ? envelope.method : ''
    const params = (envelope.params && typeof envelope.params === 'object' ? envelope.params : {}) as Record<string, unknown>

    const respondOk = (data: unknown) => this.writeJson(res, 200, {
      v: 1, type: 'response', id, source: 'host', target: 'web', method,
      result: { ok: true, data, error: null, meta: {} },
    })
    const respondErr = (code: string, message: string, meta: Record<string, unknown> = {}) => this.writeJson(res, 200, {
      v: 1, type: 'response', id, source: 'host', target: 'web', method,
      result: { ok: false, data: null, error: { code, message }, meta },
    })

    if (method === '__bridge.capabilities.get') {
      respondOk(capabilitiesPayload)
      return
    }
    if (method === 'mp.ui.getTheme') {
      respondOk(DEFAULT_THEME_TOKENS)
      return
    }

    // Storage namespace
    if (method.startsWith('mp.storage.')) {
      try {
        const data = await this.handleStorageMethod(session, method, params)
        respondOk(data)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        respondErr('upstream_unavailable', message)
      }
      return
    }

    // Backend runtime invoke namespace (mp.ai.complete & mp.data.*)
    const operationId = METHOD_TO_OPERATION_ID[method]
    if (operationId) {
      if (!MINIAPP_ID_RE.test(session.extensionId)) {
        respondErr(
          'not_published_yet',
          '当前为未上架本地目录预览，请先调用 arkme_miniapp_publish 私有上架后再联调真实云端数据接口',
        )
        return
      }
      const invokeRes = await this.options.runtimeInvoke({
        installation_id: session.installationId,
        extension_id: session.extensionId,
        version: session.version,
        web_sha256: session.webSha256,
        operation_id: operationId,
        input: params,
        request_id: `dsh_${randomBytes(12).toString('hex')}`,
      })
      if (invokeRes.ok) {
        respondOk(invokeRes.result)
      } else {
        respondErr(
          invokeRes.code,
          invokeRes.message,
          invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
        )
      }
      return
    }

    respondErr('method_not_found', `Desktop preview does not support bridge method: ${method}`)
  }

  private async handleStorageMethod(
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    // Published MiniApp -> use real cloud storage on jotmo-extension-publish
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const base = { installation_id: session.installationId, extension_id: session.extensionId }
      if (method === 'mp.storage.get') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ values?: Record<string, string>; missing_keys?: string[] }>(
          '/api/v1/miniapps/storage/get',
          { ...base, keys },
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
          { ...base, client_schema_version: 1, items },
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.remove') {
        const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
        const res = await this.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
          '/api/v1/miniapps/storage/delete',
          { ...base, client_schema_version: 1, keys },
        )
        return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
      }
      if (method === 'mp.storage.listKeys') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/list-keys', {
          ...base,
          ...(typeof params.prefix === 'string' ? { prefix: params.prefix } : {}),
          ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
        })
      }
      if (method === 'mp.storage.getMeta') {
        return await this.options.extensionPost('/api/v1/miniapps/storage/meta', base)
      }
      if (method === 'mp.storage.commitMigration') {
        return { committed: true }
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
      return { stored_schema_version: 1, key_count: session.localKV.size, total_bytes: totalBytes }
    }
    return { committed: true }
  }

  private writeJson(res: ServerResponse, status: number, payload: unknown): void {
    const encoded = JSON.stringify(payload)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(encoded),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(encoded)
  }
}
