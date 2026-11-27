import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface MiniAppTemplateOptions {
  name: string
  description: string
  version?: string
}

/**
 * Valid 1x1 green PNG placeholder icon (68 bytes) so generated templates pass
 * `verifyMiniAppDirectory` out of the box right after `vite build`.
 */
export const MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

export const ARKME_MINIAPP_SKILL_MD = `---
name: arkme-miniapp-developer
description: 在 DSH 中为用户开发符合即我（Arkme）零外网安全规范与 iOS 15.5+ WebKit 运行标准的移动端小程序。
---

# 即我小程序开发硬约束

你正在为即我（Arkme）移动端开发一个离线 H5 小程序。运行期完全禁网，你的代码必须 100% 遵守以下硬约束：

1. **禁止自填权威 ID**：\`public/manifest.json\` 严禁写 \`id\` 或 \`extension_id\`（由发布服务分配小写字母/数字/连字符 ID）。
2. **零外网与严格 CSP**：
   - 严禁调用 \`XMLHttpRequest\`、\`WebSocket\`、\`sendBeacon\` 或 \`fetch('https://...')\`；仅允许 \`fetch('./assets/...')\` 读取本包内静态 JSON。
   - 严禁引用任何外部 CDN、外链图片或外部字体，严禁打包中文字体文件，统一使用系统字体，单包 zip ≤ **2 MB**。
   - 严禁 \`eval\`、\`new Function\`、HTML 内联 \`<script>\` 与 \`on*=\` 事件属性。
   - SVG 图标禁止含 \`<script>\`、\`<foreignObject>\`、\`on*=\` 或外部 \`href\`。
3. **SDK 调用与静态权限对齐规范**：
   - 所有宿主能力必须通过 \`src/sdk/mp.ts\`（\`@arkme/miniapp-sdk\`）提供的具名字面量方法调用（如 \`queryArrangements\` / \`storageGet\` 或注入后的 \`window.mp.data.arrangement.query\`），**禁止动态拼接桥方法名字符串**（例如 \`'mp.' + domain\`），否则静态权限校验会漏检或导致线上拒权。
   - 按需引入 tree-shakeable 方法，不要把未在 \`manifest.json\` 声明权限的方法打包进最终产物。
4. **数据与存储规范**：
   - iOS 容器使用 \`nonPersistent\`，严禁依赖 \`localStorage\` / \`cookie\` 持久化；必须使用 \`mp.storage.*\`（单值 ≤ 64 KB，SDK 自动按 ≤ 20 keys 且 ≤ 192 KiB 分片，总配额 1 MB / 500 keys）。
   - 安排数据使用语义主键 \`arrangement_uid\`，支持 6 个操作（\`query\` / \`batchGet\` / \`create\` / \`update\` / \`transition\` / \`delete\`）。
   - 更新必须带观察到的 \`version\` 处理 \`version_conflict\`；删除与 >5 条批量修改会触发原生确认，必须优雅处理 \`confirmation_rejected\`。
   - 订阅 \`data.changed\` 事件，切回前台或主 App 变更时静默重查；遇到 \`rate_limited\` 由 SDK 按 \`meta.retry_after_ms\` 自动退避重试。
5. **原生视觉与安全区**：使用 \`--arkme-*\` 主题变量（对齐 \`arkme.theme.v1\`），顶部标题交给原生壳（\`mp.ui.setTitle\`），底部操作栏适配 \`env(safe-area-inset-bottom)\`。
6. **自愈交付与预览边界**：
   - 每次改动后依次执行 \`tsc --noEmit\` → \`vite build\` → \`npm run verify\`（校验 \`dist/\`），0 报错通过后再进入 WebKit 预览。
   - 注意：\`preview:webkit\` 跑在 \`http://127.0.0.1\`，仅用于验证**布局、主题变量、CSP 响应头与 Mock 桥数据流**；真正的零外网防线（\`arkme-mp://\` scheme、\`WKContentRuleList\`、WebRTC 移除、导航与顶层 SVG 拦截）由 iOS \`MiniAppContainer\` 负责并在 iOS 真机红队回归中验证。
`

const TEMPLATE_SDK_MP_TS = `/**
 * 浏览器端 @arkme/miniapp-sdk 运行时（离线随包打包，支持 Tree-Shaking）。
 *
 * 运行时传输层自动探测：
 * 1) iOS MiniAppContainer：通过 window.webkit.messageHandlers.ArkmeMiniAppBridge 发送、window.__ARKME_BRIDGE_RECEIVE__ 接收；
 * 2) DSH WebKit 预览：通过 preview-webkit.mjs 注入的 window.__ARKME_MOCK_BRIDGE_SEND__ 桥接至 Node 端 MockMiniAppBridge。
 *
 * SDK 规范：每个能力函数均使用字面量方法名字符串（严禁动态拼接），确保 verify-bundle 与发布端静态权限提取准确无误。
 */

export interface MiniAppArrangementItem {
  arrangement_uid: string
  version: number
  title?: string
  description?: string
  status: 'identified' | 'following' | 'completed' | 'deleted'
  due_at?: number
  reminder_enabled: boolean
  reminder_state?: 'pending' | 'delivered' | 'cancelled'
  source_app?: string
  created_at?: number
  updated_at: number
}

export interface BridgeEnvelopeResponse {
  v: 1
  type: 'response' | 'event' | 'capabilities'
  id?: string
  source: 'host'
  target: 'web'
  method?: string
  params?: Record<string, unknown>
  event?: string
  payload?: Record<string, unknown>
  result?: {
    ok: boolean
    data: unknown
    error: { code: string; message: string } | null
    meta?: Record<string, unknown>
  }
}

export class MiniAppBridgeError extends Error {
  public readonly code: string
  public readonly meta: Record<string, unknown>
  constructor(code: string, message: string, meta: Record<string, unknown> = {}) {
    super(message)
    this.name = 'MiniAppBridgeError'
    this.code = code
    this.meta = meta
  }
}

type EventListener = (params: Record<string, unknown>) => void

interface PendingRequest {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface HostGlobals {
  webkit?: {
    messageHandlers?: {
      ArkmeMiniAppBridge?: { postMessage: (payload: string) => void }
    }
  }
  __ARKME_MOCK_BRIDGE_SEND__?: (payload: string) => Promise<string>
  __ARKME_BRIDGE_RECEIVE__?: (msg: BridgeEnvelopeResponse | string) => void
}

const MAX_STORAGE_BATCH_KEYS = 20
const MAX_STORAGE_BATCH_BYTES = 192 * 1024
const DEFAULT_TIMEOUT_MS = 10_000
const AI_TIMEOUT_MS = 95_000
const VECTOR_TIMEOUT_MS = 30_000
const MODAL_TIMEOUT_MS = 120_000
const MAX_RATE_LIMIT_RETRIES = 2
const encoder = new TextEncoder()

export class MiniAppRuntimeClient {
  private pending = new Map<string, PendingRequest>()
  private listeners = new Map<string, Set<EventListener>>()
  private pendingDataChangedByCategory = new Map<string, Record<string, unknown>>()
  private seq = 0
  private epoch = Math.random().toString(36).slice(2, 8)

  constructor() {
    const g = window as unknown as HostGlobals
    g.__ARKME_BRIDGE_RECEIVE__ = (raw) => {
      const msg: BridgeEnvelopeResponse = typeof raw === 'string' ? JSON.parse(raw) : raw
      this.handleIncoming(msg)
    }
  }

  public ready(): void {
    this.postRaw({ v: 1, type: 'ready', source: 'web', target: 'host' })
  }

  public onEvent(eventName: string, listener: EventListener): () => void {
    let set = this.listeners.get(eventName)
    if (!set) {
      set = new Set()
      this.listeners.set(eventName, set)
    }
    set.add(listener)
    if (eventName === 'data.changed' && this.pendingDataChangedByCategory.size > 0) {
      const replays = Array.from(this.pendingDataChangedByCategory.values()).map((entry) => ({
        ...entry,
        ...(Array.isArray(entry.entity_uids) ? { entity_uids: entry.entity_uids.slice() } : {}),
        ...(Array.isArray(entry.collections) ? { collections: entry.collections.slice() } : {}),
      }))
      this.pendingDataChangedByCategory.clear()
      Promise.resolve().then(() => {
        if (!set?.has(listener)) return
        for (const replay of replays) {
          if (!set?.has(listener)) return
          try {
            listener(replay)
          } catch {
            // ignore
          }
        }
      })
    }
    return () => {
      set?.delete(listener)
    }
  }

  public async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    let attempt = 0
    while (true) {
      try {
        return await this.callOnce<T>(method, params, timeoutMs)
      } catch (err) {
        if (err instanceof MiniAppBridgeError && err.code === 'rate_limited' && attempt < MAX_RATE_LIMIT_RETRIES) {
          attempt += 1
          const delay = typeof err.meta.retry_after_ms === 'number' ? Math.min(Math.max(0, err.meta.retry_after_ms), 60_000) : 1_000
          await new Promise((r) => setTimeout(r, delay))
          continue
        }
        throw err
      }
    }
  }

  private callOnce<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    this.seq += 1
    const id = \`mp_\${this.epoch}_\${this.seq}\`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new MiniAppBridgeError('timeout', \`Bridge request timed out: \${method}\`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.postRaw({ v: 1, type: 'request', id, source: 'web', target: 'host', method, params })
    })
  }

  private postRaw(envelope: Record<string, unknown>): void {
    const serialized = JSON.stringify(envelope)
    const g = window as unknown as HostGlobals
    if (g.webkit?.messageHandlers?.ArkmeMiniAppBridge) {
      g.webkit.messageHandlers.ArkmeMiniAppBridge.postMessage(serialized)
      return
    }
    if (typeof g.__ARKME_MOCK_BRIDGE_SEND__ === 'function') {
      void g.__ARKME_MOCK_BRIDGE_SEND__(serialized).then((reply) => {
        if (reply && g.__ARKME_BRIDGE_RECEIVE__) {
          g.__ARKME_BRIDGE_RECEIVE__(reply)
        }
      })
    }
  }

  private mergePendingDataChanged(next: Record<string, unknown>): void {
    const category = typeof next.category === 'string' && next.category.trim() !== ''
      ? next.category.trim()
      : 'unknown'
    if (category === 'collection') {
      const nextColsRaw = Array.isArray(next.collections)
        ? next.collections
        : Array.isArray(next.entity_uids)
          ? next.entity_uids
          : []
      const nextCols = nextColsRaw.filter((c): c is string => typeof c === 'string')
      const nextSeq = typeof next.latest_seq === 'number' && Number.isFinite(next.latest_seq) ? next.latest_seq : 0
      const nextFull = next.full_resync_required === true
      const existing = this.pendingDataChangedByCategory.get('collection')
      if (!existing) {
        this.pendingDataChangedByCategory.set('collection', {
          ...next,
          category: 'collection',
          collections: nextCols.slice(),
          entity_uids: nextCols.slice(),
          latest_seq: nextSeq,
          ...(nextFull ? { full_resync_required: true } : {}),
        })
        return
      }
      const existingCols = Array.isArray(existing.collections)
        ? existing.collections.filter((c): c is string => typeof c === 'string')
        : []
      const mergedCols = Array.from(new Set([...existingCols, ...nextCols]))
      const mergedFull = existing.full_resync_required === true || nextFull
      const existingSeq = typeof existing.latest_seq === 'number' && Number.isFinite(existing.latest_seq) ? existing.latest_seq : 0
      const mergedSeq = nextFull ? nextSeq : Math.max(existingSeq, nextSeq)
      this.pendingDataChangedByCategory.set('collection', {
        ...existing,
        ...next,
        category: 'collection',
        collections: mergedCols,
        entity_uids: mergedCols.slice(),
        latest_seq: mergedSeq,
        ...(mergedFull ? { full_resync_required: true } : {}),
      })
      return
    }

    const nextUids = Array.isArray(next.entity_uids)
      ? next.entity_uids.filter((u): u is string => typeof u === 'string')
      : []
    const existing = this.pendingDataChangedByCategory.get(category)
    if (!existing) {
      this.pendingDataChangedByCategory.set(category, {
        ...next,
        ...(typeof next.category === 'string' && next.category.trim() !== '' ? { category } : {}),
        ...(Array.isArray(next.entity_uids) ? { entity_uids: nextUids.slice() } : {}),
      })
      return
    }
    const existingUids = Array.isArray(existing.entity_uids)
      ? existing.entity_uids.filter((u): u is string => typeof u === 'string')
      : []
    const mergedUids = Array.from(new Set([...existingUids, ...nextUids]))
    this.pendingDataChangedByCategory.set(category, {
      ...existing,
      ...next,
      ...(typeof next.category === 'string' && next.category.trim() !== '' ? { category } : {}),
      ...(mergedUids.length > 0 || Array.isArray(existing.entity_uids) || Array.isArray(next.entity_uids)
        ? { entity_uids: mergedUids }
        : {}),
    })
  }

  private handleIncoming(msg: BridgeEnvelopeResponse): void {
    if (!msg || msg.v !== 1 || msg.source !== 'host') return
    if (msg.type === 'event' || msg.type === 'capabilities') {
      const name = msg.type === 'event' ? (msg.event ?? msg.method ?? '') : (msg.method ?? 'capabilities.changed')
      const data = msg.type === 'event' ? (msg.payload ?? msg.params ?? {}) : (msg.params ?? {})
      const set = this.listeners.get(name)
      if (!set || set.size === 0) {
        if (msg.type === 'event' && name === 'data.changed' && data && typeof data === 'object' && !Array.isArray(data)) {
          this.mergePendingDataChanged(data as Record<string, unknown>)
        }
        return
      }
      for (const fn of set) {
        try {
          fn(data)
        } catch {
          // ignore
        }
      }
      return
    }
    if (msg.type === 'response' && msg.id) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.result?.ok) {
        entry.resolve(msg.result.data)
      } else {
        entry.reject(
          new MiniAppBridgeError(
            msg.result?.error?.code ?? 'upstream_unavailable',
            msg.result?.error?.message ?? 'Bridge call failed',
            msg.result?.meta ?? {},
          ),
        )
      }
    }
  }
}

export const defaultClient = new MiniAppRuntimeClient()

export function queryArrangements(params: { limit?: number; page_cursor?: string } = {}) {
  return defaultClient.call<{ items: MiniAppArrangementItem[]; has_more: boolean; next_page_cursor?: string }>(
    'mp.data.arrangement.query',
    params,
  )
}

export async function storageGet(params: { keys: string[] }): Promise<{ items: Record<string, string | null> }> {
  const merged: Record<string, string | null> = {}
  const fetchChunk = async (keys: string[]): Promise<void> => {
    if (keys.length === 0) return
    try {
      const res = await defaultClient.call<{ items: Record<string, string | null> }>('mp.storage.get', { keys })
      Object.assign(merged, res.items)
    } catch (err) {
      if (err instanceof MiniAppBridgeError && err.code === 'payload_too_large' && keys.length > 1) {
        const mid = Math.ceil(keys.length / 2)
        await fetchChunk(keys.slice(0, mid))
        await fetchChunk(keys.slice(mid))
        return
      }
      throw err
    }
  }
  for (let i = 0; i < params.keys.length; i += MAX_STORAGE_BATCH_KEYS) {
    await fetchChunk(params.keys.slice(i, i + MAX_STORAGE_BATCH_KEYS))
  }
  return { items: merged }
}

export async function storageSet(params: { items: Record<string, string> }): Promise<{ bytes_used: number; key_count: number }> {
  let batch: Record<string, string> = {}
  let keys = 0
  let bytes = 2
  let latest = { bytes_used: 0, key_count: 0 }
  const flush = async (): Promise<void> => {
    if (keys === 0) return
    latest = await defaultClient.call<{ bytes_used: number; key_count: number }>('mp.storage.set', { items: batch })
    batch = {}
    keys = 0
    bytes = 2
  }
  for (const [k, v] of Object.entries(params.items)) {
    const entryBytes = encoder.encode(JSON.stringify(k)).byteLength + encoder.encode(JSON.stringify(v)).byteLength + 2
    if (keys > 0 && (keys >= MAX_STORAGE_BATCH_KEYS || bytes + entryBytes > MAX_STORAGE_BATCH_BYTES)) {
      await flush()
    }
    batch[k] = v
    keys += 1
    bytes += entryBytes
  }
  await flush()
  return latest
}

export function onHostEvent(eventName: string, listener: EventListener): () => void {
  return defaultClient.onEvent(eventName, listener)
}

export interface MiniAppOpenEvidenceInput {
  kind: 'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'
  uid: string
  sub_anchor?: string | Record<string, unknown>
}

export interface MiniAppOpenEvidenceOutput {
  opened: boolean
  kind: 'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'
  uid: string
  sub_anchor?: string | Record<string, unknown>
  preview_mode?: string
}

export interface MiniAppAICompleteInput {
  slot?: 'text.fast' | 'text.balanced' | 'text.reasoning' | 'multimodal.understand'
  system?: string
  prompt?: string
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  max_tokens?: number
  temperature?: number
  response_format?: 'text' | 'json_object' | 'json_schema'
  response_schema?: Record<string, unknown>
  stream?: boolean
  attachments?: Array<{ type?: 'image' | 'audio'; data_url?: string; asset_ref?: string; mime_type?: string }>
}

export interface MiniAppAICompleteOutput {
  request_id?: string
  slot?: string
  route?: string
  route_source?: string
  billing_source?: string
  content: string
  parsed_json?: unknown
  model: string
  finish_reason?: string
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

export interface MiniAppAIEmbedInput {
  texts: string[]
  encoding?: 'float32' | 'base64_f32'
  slot?: 'embedding'
}

export interface MiniAppAIEmbedOutput {
  request_id?: string
  model: string
  dimensions: number
  encoding: 'float32' | 'base64_f32'
  vectors?: number[][]
  vectors_b64?: string[]
}

export interface MiniAppCollectionDoc {
  collection: string
  doc_id: string
  version: number
  seq: number
  sort_key?: string
  tags?: string[]
  summary?: string
  ref_topic_uid?: string
  ref_arrangement_uid?: string
  payload?: Record<string, unknown>
  vector_hash?: string
  deleted: boolean
  created_at?: number
  updated_at: number
}

export interface MiniAppCollectionWriteOutput {
  stored_schema_version: number
  latest_seq: number
  doc_count: number
  total_bytes: number
  results: Array<{
    collection: string
    doc_id: string
    status: 'applied' | 'rejected'
    reason?: string
    version?: number
    current_version?: number
    seq?: number
  }>
}

export interface MiniAppCollectionQueryOutput {
  stored_schema_version: number
  latest_seq: number
  items: MiniAppCollectionDoc[]
  has_more: boolean
  next_cursor?: string
}

export interface MiniAppCollectionSyncOutput {
  stored_schema_version: number
  latest_seq: number
  min_available_seq: number
  items: MiniAppCollectionDoc[]
  has_more: boolean
  full_resync_required: boolean
}

export interface MiniAppCollectionVectorSearchOutput {
  stored_schema_version: number
  latest_seq: number
  items: Array<{ doc: MiniAppCollectionDoc; score: number }>
}

export interface MiniAppSemanticSearchOutput {
  items: Array<{
    source_type: 'record' | 'recording' | 'chat'
    uid: string
    score: number
    snippet: string
    occurred_at?: number
    meta?: Record<string, unknown>
  }>
  backend: 'milvus_verified' | 'registry_recall' | string
}

export interface MiniAppRecordingItem {
  recording_uid: string
  name?: string
  start_at: number
  end_at?: number
  duration_ms: number
  source: string
  ingest_origin: string
  sealed: boolean
  transcript_state: string
  version: number
}

export interface MiniAppRecordingSummaryItem {
  summary_uid: string
  kind: string
  content_origin: string
  generation_state: string
  start_at: number
  end_at: number
  day_start_at: number
  created_at: number
  updated_at: number
  model_display_name?: string
}

export interface MiniAppCallItem {
  call_uid: string
  started_at: string
  duration_ms: number
  direction: string
  connection_state: string
  media_type: string
  result: string
  participants: Array<{ user_ref: string; display_name: string; role: string; connected: boolean; is_self: boolean }>
  participants_truncated: boolean
  transcript_state: string
  summary_state: string
  summary?: { text: string; source: string; truncated: boolean }
}

export interface MiniAppChatConversationItem {
  chat_session_uid: string
  kind: 'direct' | 'group' | string
  scopes: string[]
  display_name?: string
  participant_user_ref?: string
}

export interface MiniAppChatMessageSender {
  sender_kind: string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
}

export interface MiniAppChatMessageEvidence {
  sequence: number
  sender_index: number
  message_at: number
  record_state: string
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export interface MiniAppChatMessageExact {
  chat_session_uid: string
  sequence: number
  sender_kind: string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
  message_at: number
  record_state: string
  record_uid?: string
  record_version?: number
  mutable?: boolean
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export type MiniAppPipelineRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'paused_budget'

export type MiniAppPipelineTriggerMode = 'incremental' | 'backfill' | 'manual_backfill' | 'full' | 'schedule'

export interface MiniAppPipelineRun {
  run_id: string
  user_id?: number
  installation_id?: string
  extension_id?: string
  pipeline_id: string
  mode: MiniAppPipelineTriggerMode | string
  status: MiniAppPipelineRunStatus
  progress_pct: number
  processed_items: number
  total_items: number
  llm_calls: number
  new_docs_count: number
  range_days?: number
  idempotency_key?: string
  cancel_requested?: boolean
  has_more_backlog?: boolean
  backlog_deferred_until_ms?: number
  error_code?: string
  error_message?: string
  started_at: number
  finished_at?: number
  updated_at: number
}

export type MiniAppPipelineRunState = MiniAppPipelineRun

export interface MiniAppPipelineState {
  user_id?: number
  installation_id?: string
  extension_id?: string
  pipeline_id: string
  enabled: boolean
  daily_call_cap: number
  daily_calls_used: number
  daily_bucket_utc: string
  notify_bucket_utc?: string
  notify_count_today?: number
  consecutive_failures: number
  paused_reason?: string
  watermarks?: Record<string, Record<string, unknown>>
  lease_id?: string
  lease_expires_at?: number
  lease_epoch?: number
  timezone?: string
  timezone_source?: string
  last_run_id?: string
  last_run_status?: string
  last_run_at?: number
  next_schedule_at?: number
  has_backlog?: boolean
  backlog_next_wake_at?: number
  total_docs_written: number
  version: number
  updated_at: number
}

export interface MiniAppPipelineSummary {
  pipeline_id: string
  name?: string
  state: MiniAppPipelineState
  latest_run?: MiniAppPipelineRun
}

export function uiSaveImage(params: { data_url: string; filename?: string }): Promise<{ saved: boolean }> {
  return defaultClient.call<{ saved: boolean }>('mp.ui.saveImage', params)
}

export function uiOpenEvidence(params: MiniAppOpenEvidenceInput): Promise<MiniAppOpenEvidenceOutput> {
  return defaultClient.call<MiniAppOpenEvidenceOutput>('mp.ui.openEvidence', params as unknown as Record<string, unknown>)
}

export function aiComplete(params: MiniAppAICompleteInput): Promise<MiniAppAICompleteOutput> {
  return defaultClient.call<MiniAppAICompleteOutput>('mp.ai.complete', params as unknown as Record<string, unknown>, AI_TIMEOUT_MS)
}

export function aiMultimodalComplete(params: MiniAppAICompleteInput): Promise<MiniAppAICompleteOutput> {
  return defaultClient.call<MiniAppAICompleteOutput>('mp.ai.multimodalComplete', params as unknown as Record<string, unknown>, AI_TIMEOUT_MS)
}

export function aiEmbed(params: MiniAppAIEmbedInput): Promise<MiniAppAIEmbedOutput> {
  return defaultClient.call<MiniAppAIEmbedOutput>('mp.ai.embed', params as unknown as Record<string, unknown>, VECTOR_TIMEOUT_MS)
}

export function collectionUpsert(params: {
  items: Array<{
    collection: string
    doc_id: string
    expected_version?: number
    idempotency_key?: string
    sort_key?: string
    tags?: string[]
    summary?: string
    payload: Record<string, unknown>
    vector_text?: string
  }>
  client_schema_version?: number
  migration_token?: string
}): Promise<MiniAppCollectionWriteOutput> {
  return defaultClient.call<MiniAppCollectionWriteOutput>('mp.collection.upsert', params)
}

export function collectionDelete(params: {
  items: Array<{ collection: string; doc_id: string; expected_version?: number; idempotency_key?: string }>
  client_schema_version?: number
  migration_token?: string
}): Promise<MiniAppCollectionWriteOutput> {
  return defaultClient.call<MiniAppCollectionWriteOutput>('mp.collection.delete', params)
}

export function collectionQuery(params: {
  collection: string
  sort_start?: string
  sort_end?: string
  tags?: string[]
  order?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}): Promise<MiniAppCollectionQueryOutput> {
  return defaultClient.call<MiniAppCollectionQueryOutput>('mp.collection.query', params)
}

export function collectionSync(params: {
  collection?: string
  since_seq: number
  limit?: number
}): Promise<MiniAppCollectionSyncOutput> {
  return defaultClient.call<MiniAppCollectionSyncOutput>('mp.collection.sync', params)
}

export function collectionVectorSearch(params: {
  collection: string
  query_text?: string
  query_vector_b64?: string
  tags?: string[]
  limit?: number
  min_score?: number
}): Promise<MiniAppCollectionVectorSearchOutput> {
  return defaultClient.call<MiniAppCollectionVectorSearchOutput>('mp.collection.vectorSearch', params, VECTOR_TIMEOUT_MS)
}

export function semanticSearch(params: {
  query: string
  sources: Array<'record' | 'recording' | 'chat'>
  limit?: number
  start_at?: number
  end_at?: number
  min_score?: number
}): Promise<MiniAppSemanticSearchOutput> {
  return defaultClient.call<MiniAppSemanticSearchOutput>('mp.data.semantic.search', params, VECTOR_TIMEOUT_MS)
}

export function topicList(params?: { limit?: number; page_cursor?: string }): Promise<{ items: Array<{ container: { kind: 'topic'; topic_uid: string }; parent_topic_uid?: string; title: string; display_path: string; created_at?: number }>; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.topic.list', params ?? {})
}

export function topicResolve(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ container: { kind: 'topic'; topic_uid: string }; title: string; display_path: string }>; has_more: boolean; next_page_cursor?: string }> }> {
  return defaultClient.call('mp.data.topic.resolve', params)
}

export function recordQuery(params?: { limit?: number; page_cursor?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string }; order?: 'asc' | 'desc'; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number; container?: { kind: string; topic_uid?: string } }>; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.record.query', params ?? {})
}

export function recordSearch(params: { query: string; limit?: number; page_cursor?: string; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record: { record_uid: string; state: string; title?: string; text_content?: string }; snippet: string }>; has_more: boolean; next_page_cursor?: string; refinement_required: boolean }> {
  return defaultClient.call('mp.data.record.search', params)
}

export function recordBatchGet(params: { record_uids: string[] }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number }> }> {
  return defaultClient.call('mp.data.record.batchGet', params)
}

export function recordCreate(params: { items: Array<{ item_id: string; idempotency_key: string; text_content: string; send_at: number; title?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string } }> }): Promise<{ items: Array<{ item_id: string; record_uid: string; container: { kind: string; topic_uid?: string } }> }> {
  return defaultClient.call('mp.data.record.create', params, MODAL_TIMEOUT_MS)
}

export function personResolve(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ user_ref: string; display_name: string; jotmo_id?: string; relationships: Array<'self' | 'contact' | 'private_chat' | 'shared_group'> }>; has_more: boolean; next_page_cursor?: string }> }> {
  return defaultClient.call('mp.data.person.resolve', params)
}

export function recordingQuery(params: {
  order?: 'asc' | 'desc'
  speaker_user_refs?: string[]
  speaker_uids?: string[]
  start_at?: number
  end_at?: number
  limit?: number
  page_cursor?: string
} = {}): Promise<{ items: MiniAppRecordingItem[]; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.recording.query', params)
}

export function recordingBatchGet(params: {
  recording_uids: string[]
}): Promise<{ items: Array<{ recording_uid: string; found: boolean; recording?: MiniAppRecordingItem }> }> {
  return defaultClient.call('mp.data.recording.batchGet', params)
}

export function recordingTranscript(params: {
  recording_uid: string
  limit?: number
  page_cursor?: string
  text_mode?: 'bounded' | 'full'
  start_at?: number
  end_at?: number
}): Promise<{
  recording_uid: string
  found: boolean
  transcript_state?: string
  speakers: Array<{ kind: string; display_name: string; user_ref?: string }>
  utterances: Array<{ start_offset_ms: number; end_offset_ms: number; speaker_index: number; text: string; truncated: boolean }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.recording.transcript', params)
}

export function recordingSummaries(params: {
  kinds?: string[]
  generation_states?: string[]
  start_at?: number
  end_at?: number
  order?: 'asc' | 'desc'
  limit?: number
  page_cursor?: string
} = {}): Promise<{ items: MiniAppRecordingSummaryItem[]; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.recording.summaries', params)
}

export function recordingSummaryRead(params: {
  summary_uid: string
  limit?: number
  page_cursor?: string
}): Promise<{
  summary_uid: string
  found: boolean
  summary?: MiniAppRecordingSummaryItem
  content_state?: string
  format?: string
  text: string
  text_start_offset: number
  text_end_offset: number
  text_total_length: number
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.recording.summaryRead', params)
}

export function recordingResolveSpeakers(params: {
  items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }>
}): Promise<{
  items: Array<{
    item_id: string
    candidates: Array<{ speaker_uid: string; display_name: string; user_ref?: string }>
    has_more: boolean
    next_page_cursor?: string
  }>
}> {
  return defaultClient.call('mp.data.recording.resolveSpeakers', params)
}

export function callQuery(params: {
  start_at?: number
  end_at?: number
  directions?: string[]
  connection_states?: string[]
  media_types?: string[]
  results?: string[]
  chat_session_uids?: string[]
  participant_user_refs?: string[]
  limit?: number
  page_cursor?: string
} = {}): Promise<{ items: MiniAppCallItem[]; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.call.query', params)
}

export function callBatchGet(params: {
  call_uids: string[]
}): Promise<{ items: Array<{ call_uid: string; found: boolean; call?: MiniAppCallItem }> }> {
  return defaultClient.call('mp.data.call.batchGet', params)
}

export function callTranscript(params: {
  call_uid: string
  limit?: number
  page_cursor?: string
}): Promise<{
  call_uid: string
  found: boolean
  transcript_state?: string
  speakers: Array<{ display_name: string; resolution: string; user_ref?: string }>
  utterances: Array<{ start_ms: number; end_ms: number; speaker_index: number; text: string; truncated: boolean }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.call.transcript', params)
}

export function chatListConversations(params: {
  scopes?: string[]
  participant_user_ref?: string
  limit?: number
  page_cursor?: string
} = {}): Promise<{ items: MiniAppChatConversationItem[]; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.chat.listConversations', params)
}

export function chatQueryConversations(params: {
  scopes?: string[]
  participant_user_ref?: string
  last_message_from: number
  last_message_before?: number
  limit?: number
  page_cursor?: string
}): Promise<{ items: Array<MiniAppChatConversationItem & { last_message_at: number }>; has_more: boolean; next_page_cursor?: string }> {
  return defaultClient.call('mp.data.chat.queryConversations', params)
}

export function chatResolveConversations(params: {
  items: Array<{ item_id: string; query: string; scopes?: string[]; limit?: number; page_cursor?: string }>
}): Promise<{ items: Array<{ item_id: string; candidates: MiniAppChatConversationItem[]; has_more: boolean; next_page_cursor?: string }> }> {
  return defaultClient.call('mp.data.chat.resolveConversations', params)
}

export function chatQueryMessages(params: {
  chat_session_uids: string[]
  sender_user_refs?: string[]
  start_at: number
  end_at: number
  order: 'asc' | 'desc'
  limit?: number
  page_cursor?: string
}): Promise<{
  items: Array<{ chat_session_uid: string; senders: MiniAppChatMessageSender[]; messages: MiniAppChatMessageEvidence[] }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.chat.queryMessages', params)
}

export function chatSearchMessages(params: {
  keyword: string
  chat_session_uids: string[]
  sender_user_refs?: string[]
  start_at?: number
  end_at?: number
  limit?: number
  page_cursor?: string
}): Promise<{
  items: Array<{
    chat_session_uid: string
    sequence: number
    sender_kind: string
    sender_user_ref?: string
    sender_bot_uid?: string
    sender_name?: string
    message_at: number
    matched_fields: string[]
    snippet: string
  }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.chat.searchMessages', params)
}

export function chatBatchGetMessages(params: {
  items: Array<{ item_id: string; chat_session_uid: string; sequence: number }>
}): Promise<{ items: Array<{ item_id: string; lookup_status: string; message?: MiniAppChatMessageExact }> }> {
  return defaultClient.call('mp.data.chat.batchGetMessages', params)
}

export function chatReadContext(params: {
  chat_session_uid: string
  sequences: number[]
  snapshot_at?: number
}): Promise<{
  chat_session_uid: string
  senders: MiniAppChatMessageSender[]
  messages: MiniAppChatMessageEvidence[]
  anchor_sequences: number[]
}> {
  return defaultClient.call('mp.data.chat.readContext', params)
}

export function chatListMembers(params: {
  chat_session_uid: string
  limit?: number
  page_cursor?: string
}): Promise<{
  items: Array<{ user_ref: string; display_name?: string; role: string; joined_at: number }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.chat.listMembers', params)
}

export function chatListMessageSources(params: {
  page_cursor?: string
} = {}): Promise<{
  items: Array<{ chat_session_uid: string; kind: string; accessible: boolean; version: string; last_sequence: number }>
  has_more: boolean
  next_page_cursor?: string
}> {
  return defaultClient.call('mp.data.chat.listMessageSources', params)
}

export function chatReadMessageChanges(params: {
  chat_session_uid: string
  checkpoint?: string
  limit?: number
  tail_only?: boolean
}): Promise<{
  state: string
  mode: string
  items: Array<{ sequence: number; revision: number; state: string; reasons: string[] }>
  has_more: boolean
  checkpoint?: string
}> {
  return defaultClient.call('mp.data.chat.readMessageChanges', params)
}

export function chatReadMessageContent(params: {
  chat_session_uid: string
  sequence: number
  revision?: string
  part?: string
  offset?: number
  limit?: number
}): Promise<{
  chat_session_uid: string
  sequence: number
  revision?: string
  text: string
  offset: number
  next_offset: number
  total_runes: number
  has_more: boolean
}> {
  return defaultClient.call('mp.data.chat.readMessageContent', params)
}

export function pipelineList(): Promise<{ pipelines: MiniAppPipelineSummary[] }> {
  return defaultClient.call('mp.pipeline.list', {})
}

export function pipelineTrigger(params: {
  pipeline_id: string
  mode?: MiniAppPipelineTriggerMode
  range_days?: number
  reset_watermark?: boolean
  async?: true
  idempotency_key?: string
}): Promise<{ run: MiniAppPipelineRun }> {
  return defaultClient.call('mp.pipeline.trigger', params, MODAL_TIMEOUT_MS)
}

export function pipelineCancel(params: {
  pipeline_id?: string
  run_id?: string
}): Promise<{ run: MiniAppPipelineRun }> {
  return defaultClient.call('mp.pipeline.cancel', params)
}

export function pipelineGetStatus(params: {
  pipeline_id?: string
  run_id?: string
  limit?: number
} = {}): Promise<{ run?: MiniAppPipelineRun; state?: MiniAppPipelineState; runs?: MiniAppPipelineRun[] }> {
  return defaultClient.call('mp.pipeline.getStatus', params)
}
`

const TEMPLATE_VERIFY_BUNDLE_MJS = `#!/usr/bin/env node
/**
 * 独立零依赖的 dist/ 构建产物安全与权限静态校验脚本（Stage 4 / MiniApp 2.0 对齐 validator.ts）。
 * 对应 package.json 的 "verify": "node scripts/verify-bundle.mjs"。
 */
import fs from 'node:fs'
import path from 'node:path'

const distDir = path.resolve(process.argv[2] || 'dist')
const ALLOWED_EXT = new Set(['html', 'js', 'mjs', 'css', 'json', 'png', 'jpg', 'jpeg', 'webp', 'svg'])
const MAX_FILES = 200
const MAX_EXTRACTED_BYTES = 6 * 1024 * 1024
const MAX_PERMISSIONS = 24
const MAX_PIPELINES = 4
const MAX_PIPELINE_STEPS = 8
const MAX_PIPELINE_TRIGGERS = 3
const MAX_PIPELINE_PROMPT_CHARS = 8000

const VALID_SCOPES = new Set([
  'arrangement:read', 'arrangement:write', 'arrangement:delete',
  'storage:private', 'media:pick', 'media:camera', 'media:microphone',
  'ai:complete', 'ai:embed', 'ai:multimodal', 'ai:media_gen',
  'pipeline:run',
  'topic:read', 'record:read', 'record:write',
  'quick_note:read', 'quick_note:write', 'person:read',
  'recording:read', 'call:read', 'chat:read',
])
const VALID_STANDARD_RANGES = new Set(['created_by_app', 'topics', 'all'])
const VALID_CHAT_RANGES = new Set(['selected_chats', 'direct_only', 'group_only', 'all'])
const ALL_ONLY_SCOPES = new Set([
  'person:read', 'recording:read', 'call:read',
  'ai:embed', 'ai:multimodal', 'ai:media_gen', 'pipeline:run',
])
const VALID_AI_SLOTS = new Set([
  'text.fast', 'text.balanced', 'text.reasoning', 'embedding',
  'multimodal.understand', 'image.gen', 'speech.tts', 'music.gen', 'video.gen',
])
const VALID_TRIGGER_TYPES = new Set(['manual_backfill', 'on_data_change', 'schedule'])
const VALID_STEP_KINDS = new Set([
  'fetch_source', 'semantic_recall', 'llm_extract', 'llm_reduce', 'collection_write', 'notify',
])
const PIPELINE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const STEP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const COLLECTION_NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/
const CRON_WEEKDAY_RE = /^(?:[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT)(?:-(?:[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT))?$/i
const SOURCE_TO_SCOPE = {
  record: 'record:read', 'record:read': 'record:read',
  recording: 'recording:read', 'recording:read': 'recording:read',
  call: 'call:read', 'call:read': 'call:read',
  chat: 'chat:read', 'chat:read': 'chat:read',
  arrangement: 'arrangement:read', 'arrangement:read': 'arrangement:read',
  quick_note: 'quick_note:read', 'quick_note:read': 'quick_note:read',
  topic: 'topic:read', 'topic:read': 'topic:read',
  person: 'person:read', 'person:read': 'person:read',
}
const SEMANTIC_SOURCE_TO_SCOPE = {
  record: 'record:read', 'record:read': 'record:read',
  recording: 'recording:read', 'recording:read': 'recording:read',
  chat: 'chat:read', 'chat:read': 'chat:read',
}
const SEMANTIC_READ_SCOPES = ['record:read', 'recording:read', 'chat:read']

function isValidDailyOrWeeklyCron(rawCron) {
  const cron = typeof rawCron === 'string' ? rawCron.trim() : ''
  if (!cron) return false
  if (cron.startsWith('@')) {
    const lower = cron.toLowerCase()
    return lower === '@daily' || lower === '@weekly' || lower === '@midnight'
  }
  const fields = cron.split(/\\s+/)
  if (fields.length !== 5) return false
  const [minute, hour, dom, month, dow] = fields
  if (!/^\\d{1,2}$/.test(minute) || !/^\\d{1,2}$/.test(hour)) return false
  const minVal = Number(minute)
  const hourVal = Number(hour)
  if (!Number.isInteger(minVal) || minVal < 0 || minVal > 59) return false
  if (!Number.isInteger(hourVal) || hourVal < 0 || hourVal > 23) return false
  if (month !== '*') {
    if (!/^\\d{1,2}$/.test(month)) return false
    const monthVal = Number(month)
    if (!Number.isInteger(monthVal) || monthVal < 1 || monthVal > 12) return false
  }
  if (dom === '*' && dow === '*') return true
  if (dom === '*' && dow !== '*') {
    if (dow.includes('*') || dow.includes('/')) return false
    const parts = dow.split(',')
    return parts.length > 0 && parts.every((part) => CRON_WEEKDAY_RE.test(part))
  }
  if (dow === '*' && /^\\d{1,2}$/.test(dom)) {
    const domVal = Number(dom)
    return Number.isInteger(domVal) && domVal >= 1 && domVal <= 31
  }
  return false
}

const errors = []
const warnings = []
const files = []
const seenLower = new Set()
let totalBytes = 0

if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
  console.error(\`[verify-bundle] dist 目录不存在: \${distDir}\`)
  process.exit(1)
}

function walk(dir, prefix) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? \`\${prefix}/\${entry.name}\` : entry.name
    const full = path.join(dir, entry.name)
    const stat = fs.lstatSync(full)
    if (stat.isSymbolicLink()) {
      errors.push(\`禁止符号链接: \${rel}\`)
      continue
    }
    const lower = rel.normalize('NFC').toLowerCase()
    if (seenLower.has(lower)) {
      errors.push(\`存在重名或仅大小写不同的路径: \${rel}\`)
      continue
    }
    seenLower.add(lower)
    if (stat.isDirectory()) {
      walk(full, rel)
      continue
    }
    files.push(rel)
    totalBytes += stat.size
    const ext = path.extname(rel).slice(1).toLowerCase()
    if (!ALLOWED_EXT.has(ext)) {
      errors.push(\`不允许的扩展名 .\${ext}: \${rel}\`)
    }
  }
}

walk(distDir, '')

if (files.length > MAX_FILES) errors.push(\`文件数超限: \${files.length} > \${MAX_FILES}\`)
if (totalBytes > MAX_EXTRACTED_BYTES) errors.push(\`解压总大小超限: \${totalBytes} > \${MAX_EXTRACTED_BYTES}\`)

let manifest = null
const declaredScopes = new Set()
const manifestReferencedScopes = new Set()

if (!files.includes('manifest.json')) {
  errors.push('缺少 manifest.json（请放在 public/manifest.json）')
} else {
  manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'))
  if (Object.keys(manifest).some((k) => { const l = k.toLowerCase(); return l === 'id' || l === 'extension_id' })) {
    errors.push('manifest.json 禁止自填 id / extension_id')
  }
  if (manifest.format !== 'arkme-miniapp' || (manifest.format_version !== 1 && manifest.format_version !== 2)) {
    errors.push('manifest.json format 必须为 arkme-miniapp 且 format_version 必须为 1 或 2')
  }
  if (!Array.isArray(manifest.allowed_external_urls) || manifest.allowed_external_urls.length !== 0) {
    errors.push('allowed_external_urls 必须为空数组 []')
  }
  if (!manifest.icon || !files.includes(manifest.icon)) errors.push(\`缺少图标文件: \${manifest.icon}\`)
  if (!Array.isArray(manifest.permissions) || manifest.permissions.length > MAX_PERMISSIONS) {
    errors.push(\`permissions 必须为长度 <= \${MAX_PERMISSIONS} 的数组\`)
  } else {
    for (const p of manifest.permissions) {
      if (!p || typeof p !== 'object') {
        errors.push('permissions 项必须为对象')
        continue
      }
      if (typeof p.scope !== 'string' || !VALID_SCOPES.has(p.scope)) {
        errors.push(\`未知权限 scope: \${String(p.scope)}\`)
        continue
      }
      if (declaredScopes.has(p.scope)) {
        errors.push(\`重复声明权限: \${p.scope}\`)
        continue
      }
      declaredScopes.add(p.scope)
      if (p.scope === 'person:read' && p.default_range !== 'all') {
        errors.push('manifest.json 中 person:read 权限仅支持显式声明 default_range="all"')
      } else if (p.scope === 'chat:read') {
        if (p.default_range !== undefined && !VALID_CHAT_RANGES.has(p.default_range)) {
          errors.push(\`chat:read 的 default_range 非法: \${String(p.default_range)}\`)
        }
      } else if (ALL_ONLY_SCOPES.has(p.scope)) {
        if (p.default_range !== undefined && p.default_range !== 'all') {
          errors.push(\`\${p.scope} 权限仅支持 default_range="all"\`)
        }
      } else if (p.scope === 'ai:complete') {
        if (p.default_range !== undefined && p.default_range !== 'all' && p.default_range !== 'created_by_app') {
          errors.push(\`ai:complete 的 default_range 仅支持 all 或 created_by_app\`)
        }
      } else if (p.default_range !== undefined && !VALID_STANDARD_RANGES.has(p.default_range)) {
        errors.push(\`非法 default_range: \${String(p.default_range)}\`)
      }
    }
  }

  // Validate optional ai block
  if (manifest.ai !== undefined) {
    if (!manifest.ai || typeof manifest.ai !== 'object' || Array.isArray(manifest.ai)) {
      errors.push('manifest.json ai 必须为对象')
    } else {
      const reqSet = new Set()
      const optSet = new Set()
      for (const [key, set] of [['required_slots', reqSet], ['optional_slots', optSet]]) {
        const list = manifest.ai[key]
        if (list === undefined) continue
        if (!Array.isArray(list)) {
          errors.push(\`ai.\${key} 必须为数组\`)
          continue
        }
        for (const slot of list) {
          if (typeof slot !== 'string' || !VALID_AI_SLOTS.has(slot)) {
            errors.push(\`未知 AI 能力槽位: \${String(slot)}\`)
          } else if (set.has(slot)) {
            errors.push(\`ai.\${key} 重复槽位: \${slot}\`)
          } else {
            set.add(slot)
            if (slot === 'text.fast' || slot === 'text.balanced' || slot === 'text.reasoning') manifestReferencedScopes.add('ai:complete')
            if (slot === 'embedding') manifestReferencedScopes.add('ai:embed')
            if (slot === 'multimodal.understand') manifestReferencedScopes.add('ai:multimodal')
            if (slot === 'image.gen' || slot === 'speech.tts' || slot === 'music.gen' || slot === 'video.gen') manifestReferencedScopes.add('ai:media_gen')
          }
        }
      }
      for (const slot of optSet) {
        if (reqSet.has(slot)) errors.push(\`AI 槽位 \${slot} 不能同时在 required_slots 与 optional_slots\`)
      }
    }
  }

  // Validate optional pipelines[] static DAG
  if (manifest.pipelines !== undefined) {
    if (!Array.isArray(manifest.pipelines)) {
      errors.push('manifest.json pipelines 必须为数组')
    } else if (manifest.pipelines.length > 0) {
      if (manifest.pipelines.length > MAX_PIPELINES) errors.push(\`pipelines 数量超过上限 (\${MAX_PIPELINES})\`)
      if (!declaredScopes.has('pipeline:run')) errors.push('声明 pipelines[] 时必须同时声明 pipeline:run 权限')
      if (!declaredScopes.has('storage:private')) errors.push('声明 pipelines[] 时必须同时声明 storage:private 权限')
      manifestReferencedScopes.add('pipeline:run')
      manifestReferencedScopes.add('storage:private')
      const seenPipelineIds = new Set()
      for (const p of manifest.pipelines) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) {
          errors.push('pipelines 项必须为对象')
          continue
        }
        if (typeof p.id !== 'string' || !PIPELINE_ID_RE.test(p.id)) {
          errors.push(\`管线 id 非法: \${String(p.id)}\`)
        } else if (seenPipelineIds.has(p.id)) {
          errors.push(\`重复管线 id: \${p.id}\`)
        } else {
          seenPipelineIds.add(p.id)
        }
        const nameLen = typeof p.name === 'string' ? Array.from(p.name.trim()).length : 0
        if (nameLen < 2 || nameLen > 40) errors.push(\`管线 name 必须为 2..40 个字符: \${String(p.id)}\`)
        if (p.description !== undefined && (typeof p.description !== 'string' || Array.from(p.description.trim()).length > 120)) {
          errors.push(\`管线 description 超过 120 字符: \${String(p.id)}\`)
        }
        if (!Array.isArray(p.triggers) || p.triggers.length < 1 || p.triggers.length > MAX_PIPELINE_TRIGGERS) {
          errors.push(\`管线 triggers 必须为 1..\${MAX_PIPELINE_TRIGGERS} 项: \${String(p.id)}\`)
        } else {
          for (const trig of p.triggers) {
            if (!trig || typeof trig !== 'object' || !VALID_TRIGGER_TYPES.has(trig.type)) {
              errors.push(\`未知触发器类型: \${String(trig && trig.type)}\`)
              continue
            }
            if (trig.sources !== undefined && trig.type !== 'on_data_change') {
              errors.push(\`\${trig.type} 触发器不支持声明 sources 字段\`)
            }
            if (trig.type === 'on_data_change') {
              if (trig.debounce_minutes !== undefined && (!Number.isInteger(trig.debounce_minutes) || trig.debounce_minutes < 5 || trig.debounce_minutes > 120)) {
                errors.push(\`on_data_change.debounce_minutes 必须在 5..120 之间: \${String(p.id)}\`)
              }
              if (trig.sources !== undefined) {
                if (!Array.isArray(trig.sources) || trig.sources.length === 0) {
                  errors.push(\`on_data_change.sources 必须为非空数组: \${String(p.id)}\`)
                } else {
                  for (const src of trig.sources) {
                    const reqScope = typeof src === 'string' ? SOURCE_TO_SCOPE[src.trim()] : undefined
                    if (!reqScope) errors.push(\`触发器未知数据源: \${String(src)}\`)
                    else if (!declaredScopes.has(reqScope)) errors.push(\`触发器数据源 \${src} 需要声明 \${reqScope}\`)
                    else manifestReferencedScopes.add(reqScope)
                  }
                }
              }
            } else if (trig.type === 'schedule') {
              const cron = typeof trig.cron === 'string' ? trig.cron : (trig.schedule && typeof trig.schedule.cron === 'string' ? trig.schedule.cron : '')
              if (!isValidDailyOrWeeklyCron(cron)) {
                errors.push(\`schedule 仅支持每天/每周级 cron，非法表达式: "\${cron}"\`)
              }
            } else if (trig.type === 'manual_backfill') {
              const defDays = trig.default_lookback_days !== undefined ? trig.default_lookback_days : trig.default_range_days
              if (defDays !== undefined && (!Number.isInteger(defDays) || defDays < 1 || defDays > 3660)) {
                errors.push(\`manual_backfill 回溯天数必须为 1..3660 整数: \${String(p.id)}\`)
              }
              if (trig.max_lookback_days !== undefined && (!Number.isInteger(trig.max_lookback_days) || trig.max_lookback_days < 1 || trig.max_lookback_days > 3660)) {
                errors.push(\`manual_backfill max_lookback_days 必须为 1..3660 整数: \${String(p.id)}\`)
              }
            }
          }
        }
        if (!Array.isArray(p.steps) || p.steps.length < 1 || p.steps.length > MAX_PIPELINE_STEPS) {
          errors.push(\`管线 steps 必须为 1..\${MAX_PIPELINE_STEPS} 步: \${String(p.id)}\`)
          continue
        }
        const stepIds = new Set()
        const entries = []
        for (const step of p.steps) {
          if (!step || typeof step !== 'object') { errors.push('step 必须为对象'); continue }
          const sid = typeof step.id === 'string' ? step.id : ''
          if (!STEP_ID_RE.test(sid)) errors.push(\`step.id 非法: \${String(step.id)}\`)
          else if (stepIds.has(sid)) errors.push(\`重复 step.id: \${sid}\`)
          else stepIds.add(sid)
          if (!VALID_STEP_KINDS.has(step.kind)) errors.push(\`未知 step.kind: \${String(step.kind)}\`)
          if (step.slot !== undefined && !VALID_AI_SLOTS.has(step.slot)) errors.push(\`非法 step.slot: \${String(step.slot)}\`)
          for (const f of ['system_prompt', 'user_prompt_template']) {
            if (step[f] !== undefined && (typeof step[f] !== 'string' || Array.from(step[f]).length > MAX_PIPELINE_PROMPT_CHARS)) {
              errors.push(\`step.\${f} 超过 \${MAX_PIPELINE_PROMPT_CHARS} 字符上限\`)
            }
          }
          if (step.kind === 'fetch_source') {
            if (!Array.isArray(step.sources) || step.sources.length === 0) {
              errors.push('fetch_source 必须声明非空 sources 数组')
            } else {
              for (const src of step.sources) {
                const reqScope = typeof src === 'string' ? SOURCE_TO_SCOPE[src.trim()] : undefined
                if (!reqScope) errors.push(\`fetch_source 未知数据源: \${String(src)}\`)
                else if (!declaredScopes.has(reqScope)) errors.push(\`fetch_source 数据源 \${src} 需要声明 \${reqScope}\`)
                else manifestReferencedScopes.add(reqScope)
              }
            }
          } else if (step.kind === 'semantic_recall' && step.sources !== undefined) {
            if (!Array.isArray(step.sources) || step.sources.length === 0) {
              errors.push('semantic_recall.sources 必须为非空数组')
            } else {
              for (const src of step.sources) {
                const reqScope = typeof src === 'string' ? SEMANTIC_SOURCE_TO_SCOPE[src.trim()] : undefined
                if (!reqScope) errors.push(\`semantic_recall 仅支持 record/recording/chat: \${String(src)}\`)
                else if (!declaredScopes.has(reqScope)) errors.push(\`semantic_recall 数据源 \${src} 需要声明 \${reqScope}\`)
                else manifestReferencedScopes.add(reqScope)
              }
            }
          } else if (step.kind === 'collection_write') {
            if (typeof step.collection !== 'string' || !COLLECTION_NAME_RE.test(step.collection)) {
              errors.push(\`collection_write.collection 非法: \${String(step.collection)}\`)
            }
          } else if (step.kind === 'llm_extract' || step.kind === 'llm_reduce') {
            manifestReferencedScopes.add(step.slot === 'multimodal.understand' ? 'ai:multimodal' : 'ai:complete')
          }
          const deps = Array.isArray(step.depends_on) ? step.depends_on.filter((d) => typeof d === 'string') : []
          if (sid) entries.push({ id: sid, deps })
        }
        const inDeg = new Map()
        const adj = new Map()
        for (const e of entries) { inDeg.set(e.id, 0); adj.set(e.id, []) }
        let selfLoop = false
        for (const e of entries) {
          for (const dep of new Set(e.deps)) {
            if (dep === e.id) { selfLoop = true; errors.push(\`步骤 \${e.id} 不能依赖自身\`); continue }
            if (!stepIds.has(dep)) { errors.push(\`步骤 \${e.id} 引用不存在的前置步骤 \${dep}\`); continue }
            adj.get(dep).push(e.id)
            inDeg.set(e.id, inDeg.get(e.id) + 1)
          }
        }
        if (!selfLoop) {
          const q = []
          for (const [id, deg] of inDeg.entries()) if (deg === 0) q.push(id)
          let visited = 0
          while (q.length > 0) {
            const cur = q.shift()
            visited += 1
            for (const nxt of adj.get(cur) || []) {
              const nd = inDeg.get(nxt) - 1
              inDeg.set(nxt, nd)
              if (nd === 0) q.push(nxt)
            }
          }
          if (visited < entries.length) errors.push(\`管线 \${String(p.id)} 的 steps 存在循环依赖（必须为无环 DAG）\`)
        }
      }
    }
  }
}
if (!files.includes('index.html')) errors.push('缺少入口 index.html')

const dot = '(?:\\\\?\\\\.)|\\\\.'
const scopeRules = [
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})arrangement(?:\${dot})(?:query|batchGet)\\\\b|['"]mp\\\\.data\\\\.arrangement\\\\.(?:query|batchGet)['"]\`, 'g'), 'arrangement:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})arrangement(?:\${dot})(?:create|update|transition)\\\\b|['"]mp\\\\.data\\\\.arrangement\\\\.(?:create|update|transition)['"]\`, 'g'), 'arrangement:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})arrangement(?:\${dot})delete\\\\b|['"]mp\\\\.data\\\\.arrangement\\\\.delete['"]\`, 'g'), 'arrangement:delete'],
  [new RegExp(\`\\\\bmp(?:\${dot})storage(?:\${dot})(?:get|set|remove|listKeys|getMeta|commitMigration)\\\\b|['"]mp\\\\.storage\\\\.(?:get|set|remove|listKeys|getMeta|commitMigration)['"]\`, 'g'), 'storage:private'],
  [new RegExp(\`\\\\bmp(?:\${dot})collection(?:\${dot})(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)\\\\b|['"]mp\\\\.collection\\\\.(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)['"]\`, 'g'), 'storage:private'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})(?:pickImage|pickVideo)\\\\b|['"]mp\\\\.media\\\\.(?:pickImage|pickVideo)['"]\`, 'g'), 'media:pick'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})(?:takePhoto|scanCode)\\\\b|['"]mp\\\\.media\\\\.(?:takePhoto|scanCode)['"]\`, 'g'), 'media:camera'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})recordAudio\\\\b|['"]mp\\\\.media\\\\.recordAudio['"]\`, 'g'), 'media:microphone'],
  [new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})embed\\\\b|['"]mp\\\\.ai\\\\.embed['"]\`, 'g'), 'ai:embed'],
  [new RegExp(\`\\\\bmp(?:\${dot})collection(?:\${dot})vectorSearch\\\\b|['"]mp\\\\.collection\\\\.vectorSearch['"]\`, 'g'), 'ai:embed'],
  [new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})multimodalComplete\\\\b|['"]mp\\\\.ai\\\\.multimodalComplete['"]\`, 'g'), 'ai:multimodal'],
  [new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})(?:generateImage|textToSpeech|generateMusic|generateVideo|mediaGen)\\\\b|['"]mp\\\\.ai\\\\.(?:generateImage|textToSpeech|generateMusic|generateVideo|mediaGen)['"]\`, 'g'), 'ai:media_gen'],
  [new RegExp(\`\\\\bmp(?:\${dot})pipeline(?:\${dot})(?:list|trigger|cancel|getStatus)\\\\b|['"]mp\\\\.pipeline\\\\.(?:list|trigger|cancel|getStatus)['"]\`, 'g'), 'pipeline:run'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})topic(?:\${dot})(?:list|resolve)\\\\b|['"]mp\\\\.data\\\\.topic\\\\.(?:list|resolve)['"]\`, 'g'), 'topic:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})record(?:\${dot})(?:query|search|batchGet)\\\\b|['"]mp\\\\.data\\\\.record\\\\.(?:query|search|batchGet)['"]\`, 'g'), 'record:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})record(?:\${dot})create\\\\b|['"]mp\\\\.data\\\\.record\\\\.create['"]\`, 'g'), 'record:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})quickNote(?:\${dot})(?:query|batchGet|search)\\\\b|['"]mp\\\\.data\\\\.quickNote\\\\.(?:query|batchGet|search)['"]\`, 'g'), 'quick_note:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})quickNote(?:\${dot})(?:create|update|move)\\\\b|['"]mp\\\\.data\\\\.quickNote\\\\.(?:create|update|move)['"]\`, 'g'), 'quick_note:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})person(?:\${dot})resolve\\\\b|['"]mp\\\\.data\\\\.person\\\\.resolve['"]\`, 'g'), 'person:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})recording(?:\${dot})(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)\\\\b|['"]mp\\\\.data\\\\.recording\\\\.(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)['"]\`, 'g'), 'recording:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})call(?:\${dot})(?:query|batchGet|transcript)\\\\b|['"]mp\\\\.data\\\\.call\\\\.(?:query|batchGet|transcript)['"]\`, 'g'), 'call:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})chat(?:\${dot})(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent)\\\\b|['"]mp\\\\.data\\\\.chat\\\\.(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent)['"]\`, 'g'), 'chat:read'],
]
const semanticCallRe = new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})semantic(?:\${dot})search\\\\b|['"]mp\\\\.data\\\\.semantic\\\\.search['"]\`)
const semanticInlineSourcesRe = new RegExp(\`(?:\\\\bmp(?:\${dot})data(?:\${dot})semantic(?:\${dot})search|['"]mp\\\\.data\\\\.semantic\\\\.search['"])[\\\\s\\\\S]{0,240}?\\\\bsources\\\\s*:\\\\s*\\\\[([^\\\\]]*)\\\\]\`, 'g')
const aiCompleteMemberRe = new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})complete\\\\b\`, 'g')
const aiCompleteLiteralRe = /['"]mp\\.ai\\.complete['"]/g
const ALLOWED_GLOBAL_MP_HOSTS = new Set(['window', 'globalThis', 'self'])
const aiCompleteHelperDefRe = /\\bfunction\\s+([A-Za-z_$][\\w$]*)\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)\\s*\\{[^}]{0,220}['"]mp\\.ai\\.complete['"]\\s*,\\s*\\2\\b[^}]{0,120}\\}/g

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')
}

function skipWhitespaceAndComments(src, startIdx) {
  let i = startIdx
  while (i < src.length) {
    const ch = src[i]
    if (/\\s/.test(ch)) { i += 1; continue }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2
      while (i < src.length && src[i] !== '\\n') i += 1
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i = Math.min(src.length, i + 2)
      continue
    }
    break
  }
  return i
}

function skipStringLiteral(src, openIdx) {
  const quote = src[openIdx]
  let i = openIdx + 1
  while (i < src.length) {
    if (src[i] === '\\\\') { i += 2; continue }
    if (src[i] === quote) return i + 1
    i += 1
  }
  return src.length
}

function isAllowedMpMemberPrefix(src, matchIndex) {
  if (matchIndex <= 0) return true
  const immediatePrev = src[matchIndex - 1]
  if (immediatePrev === "'" || immediatePrev === '"' || immediatePrev === '\`') return false
  let p = matchIndex - 1
  while (p >= 0 && /\\s/.test(src[p])) p -= 1
  if (p < 0 || src[p] !== '.') return true
  p -= 1
  if (p >= 0 && src[p] === '?') p -= 1
  while (p >= 0 && /\\s/.test(src[p])) p -= 1
  const identEnd = p + 1
  while (p >= 0 && /[A-Za-z0-9_$]/.test(src[p])) p -= 1
  const ident = src.slice(p + 1, identEnd)
  if (!ALLOWED_GLOBAL_MP_HOSTS.has(ident)) return false
  while (p >= 0 && /\\s/.test(src[p])) p -= 1
  if (p >= 0 && src[p] === '.') return false
  return true
}

function isMultimodalAICompleteArgs(argSlice) {
  let i = 0
  if (argSlice[0] === '(') i = skipWhitespaceAndComments(argSlice, 1)
  if (argSlice[i] !== '{') return false
  let braceDepth = 0
  let bracketDepth = 0
  let parenDepth = 0
  while (i < argSlice.length) {
    const ch = argSlice[i]
    if (/\\s/.test(ch) || (ch === '/' && (argSlice[i + 1] === '/' || argSlice[i + 1] === '*'))) {
      i = skipWhitespaceAndComments(argSlice, i)
      continue
    }
    if (ch === '{') { braceDepth += 1; i += 1; continue }
    if (ch === '}') { braceDepth -= 1; i += 1; if (braceDepth <= 0) break; continue }
    if (ch === '[') { bracketDepth += 1; i += 1; continue }
    if (ch === ']') { bracketDepth = Math.max(0, bracketDepth - 1); i += 1; continue }
    if (ch === '(') { parenDepth += 1; i += 1; continue }
    if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); i += 1; continue }
    const atTopLevel = braceDepth === 1 && bracketDepth === 0 && parenDepth === 0
    let propName = ''
    let afterKey = i
    if (ch === "'" || ch === '"' || ch === '\`') {
      const end = skipStringLiteral(argSlice, i)
      if (atTopLevel && (ch === "'" || ch === '"')) {
        const inner = argSlice.slice(i + 1, Math.max(i + 1, end - 1))
        if (inner === 'slot' || inner === 'attachments') {
          propName = inner
          afterKey = end
        }
      }
      if (!propName) { i = end; continue }
    } else if (/[A-Za-z_$]/.test(ch)) {
      const prev = i > 0 ? argSlice[i - 1] : ''
      let end = i + 1
      while (end < argSlice.length && /[A-Za-z0-9_$]/.test(argSlice[end])) end += 1
      const ident = argSlice.slice(i, end)
      if (atTopLevel && prev !== '.' && (ident === 'slot' || ident === 'attachments')) {
        propName = ident
        afterKey = end
      } else {
        i = end
        continue
      }
    } else {
      i += 1
      continue
    }
    const colonPos = skipWhitespaceAndComments(argSlice, afterKey)
    if (argSlice[colonPos] !== ':') { i = afterKey; continue }
    const valPos = skipWhitespaceAndComments(argSlice, colonPos + 1)
    if (propName === 'slot') {
      const quote = argSlice[valPos]
      if (quote === "'" || quote === '"' || quote === '\`') {
        const valEnd = skipStringLiteral(argSlice, valPos)
        const valInner = argSlice.slice(valPos + 1, Math.max(valPos + 1, valEnd - 1))
        if (valInner === 'multimodal.understand') return true
        i = valEnd
        continue
      }
      i = valPos
      continue
    }
    const rest = argSlice.slice(valPos)
    if (/^\\[\\s*\\]/.test(rest) || /^(?:undefined|null|false)\\b/.test(rest)) {
      i = valPos
      continue
    }
    if (rest.length > 0 && rest[0] !== '}' && rest[0] !== ',' && rest[0] !== ')') {
      return true
    }
    i = valPos
  }
  return false
}

function extractBalancedGroup(src, openIdx, openChar, closeChar) {
  if (src[openIdx] !== openChar) return ''
  let depth = 0
  let i = openIdx
  while (i < src.length) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '\`') {
      i = skipStringLiteral(src, i)
      continue
    }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipWhitespaceAndComments(src, i)
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
    i += 1
  }
  return ''
}

function classifyAICompleteCalls(src, scopes) {
  aiCompleteMemberRe.lastIndex = 0
  let m
  while ((m = aiCompleteMemberRe.exec(src)) !== null) {
    if (!isAllowedMpMemberPrefix(src, m.index)) continue
    let pos = m.index + m[0].length
    while (pos < src.length && /\\s/.test(src[pos])) pos += 1
    if (src.slice(pos, pos + 2) === '?.') {
      pos += 2
      while (pos < src.length && /\\s/.test(src[pos])) pos += 1
    }
    const callArgs = src[pos] === '(' ? extractBalancedGroup(src, pos, '(', ')') : ''
    if (callArgs && isMultimodalAICompleteArgs(callArgs)) scopes.add('ai:multimodal')
    else scopes.add('ai:complete')
  }
  const wrappers = []
  aiCompleteHelperDefRe.lastIndex = 0
  while ((m = aiCompleteHelperDefRe.exec(src)) !== null) {
    if (m[1]) wrappers.push({ name: m[1], start: m.index, end: m.index + m[0].length })
  }
  const classifiedWrapperNames = new Set()
  for (const fnName of new Set(wrappers.map((w) => w.name))) {
    const callRe = new RegExp(\`\\\\b\${escapeRegexLiteral(fnName)}\\\\s*\\\\(\`, 'g')
    while ((m = callRe.exec(src)) !== null) {
      const idx = m.index
      if (wrappers.some((w) => idx >= w.start && idx < w.end)) continue
      const before = src.slice(Math.max(0, idx - 12), idx)
      if (/(?:\\bfunction\\s+|\\.)$/.test(before)) continue
      const callArgs = extractBalancedGroup(src, idx + m[0].length - 1, '(', ')')
      classifiedWrapperNames.add(fnName)
      if (callArgs && isMultimodalAICompleteArgs(callArgs)) scopes.add('ai:multimodal')
      else scopes.add('ai:complete')
    }
  }
  aiCompleteLiteralRe.lastIndex = 0
  while ((m = aiCompleteLiteralRe.exec(src)) !== null) {
    const idx = m.index
    if (wrappers.some((w) => classifiedWrapperNames.has(w.name) && idx >= w.start && idx < w.end)) continue
    let pos = idx + m[0].length
    while (pos < src.length && /\\s/.test(src[pos])) pos += 1
    let argSlice = ''
    if (src[pos] === ',') {
      pos += 1
      while (pos < src.length && /\\s/.test(src[pos])) pos += 1
      if (src[pos] === '{') argSlice = extractBalancedGroup(src, pos, '{', '}')
    }
    if (argSlice && isMultimodalAICompleteArgs(argSlice)) scopes.add('ai:multimodal')
    else scopes.add('ai:complete')
  }
}

const detected = new Set()
let usesSemanticSearch = false
for (const rel of files) {
  const ext = path.extname(rel).slice(1).toLowerCase()
  const content = fs.readFileSync(path.join(distDir, rel), 'utf8')
  if (ext === 'html') {
    for (const tag of content.match(/<script\\b[^>]*>/gi) ?? []) {
      if (!/\\bsrc\\s*=/i.test(tag)) errors.push(\`HTML 禁止内联 <script>: \${rel}\`)
    }
    if (/\\bon[a-z]+\\s*=/i.test(content)) errors.push(\`HTML 禁止内联事件属性: \${rel}\`)
    if (/\\b(?:src|href)\\s*=\\s*["']\\s*(?:https?:|\\/\\/)/i.test(content)) errors.push(\`HTML 禁止外链资源: \${rel}\`)
    if (/<input\\b[^>]*\\btype\\s*=\\s*(?:["']\\s*file\\s*["']|file(?:\\s|>|\\\/))/i.test(content)) errors.push(\`HTML 禁止 <input type="file">（请改用 mp.media.*）: \${rel}\`)
    if (/<\\s*iframe\\b/i.test(content)) errors.push(\`HTML 禁止 <iframe>: \${rel}\`)
  } else if (ext === 'js' || ext === 'mjs') {
    if (/\\b(?:XMLHttpRequest|WebSocket|sendBeacon)\\b/.test(content)) errors.push(\`JS 禁止使用外网 API: \${rel}\`)
    if (/fetch\\s*\\(\\s*["'\`]\\s*(?:https?:|\\/\\/)/i.test(content)) errors.push(\`JS 禁止 fetch 外链: \${rel}\`)
    if (/\\beval\\s*\\(|\\bnew\\s+Function\\s*\\(/.test(content)) errors.push(\`JS 禁止 eval / new Function: \${rel}\`)
    if (/\\bnew\\s+(?:Shared)?Worker\\s*\\(|\\bnavigator\\s*\\.\\s*serviceWorker\\b/.test(content)) errors.push(\`JS 禁止 Worker / ServiceWorker: \${rel}\`)
    if (/\\.type\\s*=\\s*["']file["']|setAttribute\\s*\\(\\s*["']type["']\\s*,\\s*["']file["']\\s*\\)|\\.showPicker\\s*\\(/i.test(content)) errors.push(\`JS 禁止动态创建 file input 或调用 showPicker(): \${rel}\`)
    if (/\\(\\?<[=!]/.test(content)) errors.push(\`JS 包含 iOS 15.5 不支持的正则后行断言: \${rel}\`)
    for (const [re, scope] of scopeRules) {
      re.lastIndex = 0
      if (re.test(content)) detected.add(scope)
    }
    classifyAICompleteCalls(content, detected)
    if (semanticCallRe.test(content)) {
      usesSemanticSearch = true
      semanticInlineSourcesRe.lastIndex = 0
      let m
      while ((m = semanticInlineSourcesRe.exec(content)) !== null) {
        const inner = m[1] || ''
        if (/['"]record['"]/.test(inner)) detected.add('record:read')
        if (/['"]recording['"]/.test(inner)) detected.add('recording:read')
        if (/['"]chat['"]/.test(inner)) detected.add('chat:read')
      }
    }
  } else if (ext === 'css') {
    if (/url\\s*\\(\\s*["']?\\s*(?:https?:|\\/\\/)/i.test(content)) errors.push(\`CSS 禁止外链 url(): \${rel}\`)
    if (/@scope\\b|:has\\s*\\(|color-mix\\s*\\(/i.test(content)) errors.push(\`CSS 包含 iOS 15.5 不支持的语法: \${rel}\`)
  } else if (ext === 'svg') {
    if (/<\\s*(?:script|foreignObject)\\b|\\bon[a-z]+\\s*=|javascript\\s*:|(?:xlink:)?href\\s*=\\s*["']\\s*(?:https?:|\\/\\/)/i.test(content)) {
      errors.push(\`SVG 存在安全风险: \${rel}\`)
    }
  }
}

if (manifest && Array.isArray(manifest.permissions)) {
  for (const used of detected) {
    if (!declaredScopes.has(used)) errors.push(\`代码调用了未在 manifest.json 声明的权限: \${used}\`)
  }
  if (usesSemanticSearch && !SEMANTIC_READ_SCOPES.some((s) => declaredScopes.has(s))) {
    errors.push('代码调用了 mp.data.semantic.search，但 manifest.json 未声明 record:read、recording:read 或 chat:read 任一语义数据源权限')
  }
  for (const decl of declaredScopes) {
    const usedBySemantic = usesSemanticSearch && SEMANTIC_READ_SCOPES.includes(decl)
    if (!detected.has(decl) && !manifestReferencedScopes.has(decl) && !usedBySemantic) {
      warnings.push(\`manifest.json 声明了未使用的权限: \${decl}\`)
    }
  }
}

if (warnings.length > 0) {
  console.warn('[verify-bundle] WARNINGS:', warnings)
}
if (errors.length > 0) {
  console.error('[verify-bundle] FAILED:', errors)
  process.exit(1)
}
console.log(\`[verify-bundle] OK: \${files.length} files, \${totalBytes} bytes, scopes=[\${[...detected].sort().join(', ')}]\`)
`

export function generateMiniAppTemplateFiles(options: MiniAppTemplateOptions): Record<string, string> {
  const version = options.version ?? '0.1.0'

  const manifest = {
    format: 'arkme-miniapp',
    format_version: 1,
    name: options.name,
    version,
    min_bridge_version: '1.0.0',
    description: options.description,
    entry: 'index.html',
    icon: 'icon.png',
    display: {
      theme: 'auto',
      navigation_title: options.name,
    },
    storage: {
      schema_version: 1,
    },
    permissions: [
      {
        scope: 'arrangement:read',
        required: true,
        default_range: 'all',
        reason: '读取你的安排列表以自定义视图呈现',
      },
      {
        scope: 'storage:private',
        required: true,
        reason: '保存你的视图分组与排序偏好',
      },
    ],
    allowed_external_urls: [],
  }

  return {
    'public/manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'package.json': `${JSON.stringify(
      {
        name: 'arkme-miniapp-workspace',
        private: true,
        version,
        type: 'module',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'vite build',
          verify: 'node scripts/verify-bundle.mjs',
          'preview:webkit': 'node scripts/preview-webkit.mjs',
        },
        dependencies: {
          preact: '^10.25.4',
        },
        devDependencies: {
          playwright: '^1.50.0',
          typescript: '^5.8.2',
          vite: '^6.2.0',
        },
      },
      null,
      2,
    )}\n`,
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2020',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          jsx: 'react-jsx',
          jsxImportSource: 'preact',
          noEmit: true,
        },
        include: ['src'],
      },
      null,
      2,
    )}\n`,
    'vite.config.ts': `import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  build: {
    target: 'safari15',
    assetsDir: 'assets',
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: false,
    sourcemap: false,
    rollupOptions: {
      output: {
        // 如需规避低版本自定义 scheme 下 ES Module CORS，可直接切为 format: 'iife'
        format: 'es',
        entryFileNames: 'assets/index.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})
`,
    'index.html': `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${options.name}</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
`,
    'src/styles/theme.css': `:root {
  --arkme-page: #ffffff;
  --arkme-surface: #f6f7f9;
  --arkme-primary-text: #2b2b2b;
  --arkme-secondary-text: #616161;
  --arkme-tertiary-text: #a4a4a4;
  --arkme-chip: #eef0f3;
  --arkme-border: #e5e7eb;
  --arkme-accent: #09b83e;
  --arkme-corner-radius: 12px;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--arkme-page);
  color: var(--arkme-primary-text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  -webkit-font-smoothing: antialiased;
}
`,
    'src/sdk/mp.ts': TEMPLATE_SDK_MP_TS,
    'src/main.tsx': `import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import {
  defaultClient,
  onHostEvent,
  queryArrangements,
  storageGet,
  type MiniAppArrangementItem,
} from './sdk/mp'
import './styles/theme.css'

// 将本小程序已声明的能力挂载到 window.mp，便于页面内统一访问（按需装配以保证 Tree-Shaking 与权限对齐）
const mp = {
  events: { on: onHostEvent },
  storage: { get: storageGet },
  data: {
    arrangement: {
      query: queryArrangements,
    },
  },
}
;(window as unknown as { mp: typeof mp }).mp = mp

function App() {
  const [items, setItems] = useState<MiniAppArrangementItem[]>([])
  const [viewMode, setViewMode] = useState<string>('list')

  useEffect(() => {
    defaultClient.ready()
    const load = () => {
      void mp.storage.get({ keys: ['view_mode'] }).then((res) => {
        if (res.items.view_mode) setViewMode(res.items.view_mode)
      }).catch(() => undefined)
      void mp.data.arrangement.query({ limit: 50 }).then((res) => {
        if (res.items) setItems(res.items)
      }).catch(() => undefined)
    }
    load()
    return mp.events.on('data.changed', () => load())
  }, [])

  return (
    <main data-view-mode={viewMode} style={{ padding: '16px', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
      {items.length === 0 ? (
        <p style={{ color: 'var(--arkme-secondary-text)' }}>暂无安排</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
          {items.map((item) => (
            <li key={item.arrangement_uid} style={{ padding: '12px', borderRadius: 'var(--arkme-corner-radius)', background: 'var(--arkme-surface)', border: '1px solid var(--arkme-border)' }}>
              {item.title || '未命名安排'}
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}

render(<App />, document.getElementById('app')!)
`,
    'scripts/verify-bundle.mjs': TEMPLATE_VERIFY_BUNDLE_MJS,
    'scripts/preview-webkit.mjs': `#!/usr/bin/env node
/**
 * DSH P0 本机 WebKit 预览外壳：
 * 使用 Playwright WebKit + iPhone 390x844 视口 + 严格 CSP 响应头 + 内置 Mock 桥接。
 *
 * 边界说明：本脚本运行在 http://127.0.0.1，用于验证页面布局、主题变量、CSP 与 Mock 数据流；
 * 真正的零外网防线（arkme-mp:// 自定义 scheme、WKContentRuleList、WebRTC 移除、导航与顶层 SVG 拦截）
 * 由 iOS MiniAppContainer 执行，并以 iOS 真机红队测试为准。
 *
 * 用法：node scripts/preview-webkit.mjs [--dist ./dist] [--port 19443] [--scenario default|empty]
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const distDir = path.resolve(process.argv.includes('--dist') ? process.argv[process.argv.indexOf('--dist') + 1] : 'dist')
const port = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : 19443)
const scenario = process.argv.includes('--scenario') ? process.argv[process.argv.indexOf('--scenario') + 1] : 'default'

const mimeMap = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

// 内置轻量预览 Mock 桥，确保 DSH 预览打开即能渲染真实结构的安排与私有存储数据
const storage = new Map([['view_mode', 'list']])
const seenRequestIds = new Set()
const mockItems =
  scenario === 'empty'
    ? []
    : [
        { arrangement_uid: 'arr_preview_1', version: 1, title: '明天上午 10 点约牙医', status: 'following', reminder_enabled: true, created_at: 1763888400000, updated_at: 1763888400000 },
        { arrangement_uid: 'arr_preview_2', version: 1, title: '评审即我小程序 P1 方案', status: 'following', reminder_enabled: false, created_at: 1763888400000, updated_at: 1763888400000 },
      ]

function handleMockBridgeMessage(raw) {
  const req = JSON.parse(raw)
  if (req.type === 'ready') {
    return JSON.stringify({ v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: { platform: 'ios', bridgeVersion: '1.0.0' } })
  }
  if (seenRequestIds.has(req.id)) {
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: false, data: null, error: { code: 'duplicate_request', message: 'Duplicate request' }, meta: {} } })
  }
  seenRequestIds.add(req.id)
  if (req.method === 'mp.data.arrangement.query') {
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { items: mockItems, has_more: false }, error: null, meta: {} } })
  }
  if (req.method === 'mp.storage.get') {
    const items = {}
    for (const k of req.params?.keys ?? []) items[k] = storage.has(k) ? storage.get(k) : null
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { items }, error: null, meta: {} } })
  }
  if (req.method === 'mp.storage.set') {
    for (const [k, v] of Object.entries(req.params?.items ?? {})) storage.set(k, String(v))
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { bytes_used: 0, key_count: storage.size }, error: null, meta: {} } })
  }
  return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: false, data: null, error: { code: 'method_not_found', message: 'Unsupported in preview mock' }, meta: {} } })
}

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0]
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\\/+/, '')
  const target = path.resolve(distDir, rel)
  if (!target.startsWith(distDir + path.sep) && target !== distDir) {
    res.writeHead(403).end('Forbidden')
    return
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.writeHead(404).end('Not Found')
    return
  }
  const ext = path.extname(target).toLowerCase()
  const csp =
    ext === '.svg'
      ? "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
  res.writeHead(200, {
    'Content-Type': mimeMap[ext] || 'application/octet-stream',
    'Content-Security-Policy': csp,
    'X-DNS-Prefetch-Control': 'off',
    'X-Content-Type-Options': 'nosniff',
  })
  fs.createReadStream(target).pipe(res)
})

server.listen(port, '127.0.0.1', async () => {
  const url = \`http://127.0.0.1:\${port}/index.html\`
  console.log(\`[miniapp-preview] serving \${distDir} at \${url} (scenario=\${scenario})\`)
  try {
    const pw = await import('playwright')
    const browser = await pw.webkit.launch({ headless: false })
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) seenRequestIds.clear()
    })
    await page.exposeFunction('__ARKME_MOCK_BRIDGE_SEND__', (payload) => handleMockBridgeMessage(payload))
    await page.goto(url)
  } catch {
    console.log('[miniapp-preview] Playwright WebKit 未安装，请安装 playwright 后自动拉起 iPhone 视口并接入 Mock 桥。')
  }
})
`,
    'SKILL.md': ARKME_MINIAPP_SKILL_MD,
  }
}

/**
 * Writes the complete buildable MiniApp template project to `targetDir`, including
 * binary `public/icon.png` so `vite build && npm run verify` passes immediately.
 */
export function writeMiniAppTemplateProject(targetDir: string, options: MiniAppTemplateOptions): string[] {
  const files = generateMiniAppTemplateFiles(options)
  const written: string[] = []
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(targetDir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
    written.push(relPath)
  }
  const iconPath = path.join(targetDir, 'public/icon.png')
  mkdirSync(path.dirname(iconPath), { recursive: true })
  writeFileSync(iconPath, Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  written.push('public/icon.png')
  return written.sort()
}
