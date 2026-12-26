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
4. **数据、存档与秒开缓存三桶分离规范**：
   - iOS 与桌面沙箱均使用 \`nonPersistent\` 容器，严禁依赖 \`localStorage\` / \`cookie\` 持久化。
   - **跨设备正式数据**：用 \`mp.storage.*\`（1 MB / 500 keys）或 \`mp.collection.*\`（10,000 docs / 20 MB）。
   - **仅本机不可重建存档**（单机游戏进度、未发草稿）：用无前缀 \`mp.local.*\`（双端落盘 2 MiB，清理缓存时受保护不被误删）。
   - **可重建首屏/接口快照缓存**（看板、列表、详情类强烈推荐，\`strict_isolated\` 与联机房间除外）：声明可选 \`display.boot_cache: "swr"\`，优先调用 \`window.arkmeUI?.swr(key, fetcher, { boot: true, ttlMs, onCached, onFresh })\`（或探测 \`window.mp?.cache\`，老客户端自动降级至 \`mp.local\` 的 \`__cache__:\` 前缀），有缓存快照时首帧秒出并在后台静默刷新，**严禁二次进入时用全屏转圈挡住已有内容**。
   - 安排数据使用语义主键 \`arrangement_uid\`，支持 6 个操作（\`query\` / \`batchGet\` / \`create\` / \`update\` / \`transition\` / \`delete\`）。
   - 更新必须带观察到的 \`version\` 处理 \`version_conflict\`；删除与 >5 条批量修改会触发原生确认，必须优雅处理 \`confirmation_rejected\`。
   - 订阅 \`data.changed\` 事件，切回前台或主 App 变更时静默重查；遇到 \`rate_limited\` 由 SDK 按 \`meta.retry_after_ms\` 自动退避重试。
5. **原生视觉、安全区与二级页导航（禁双返回栏）**：使用 \`--arkme-*\` 主题变量（对齐 \`arkme.theme.v1\`），底部操作栏适配 \`env(safe-area-inset-bottom)\`。非沉浸模式下宿主壳已完整托管顶栏 \`[ ‹ 返回 ] [ 动态标题 ] [ ··· | ✕ ]\`（iOS 含边缘右滑返回）：进入二级页请复用 \`src/sdk/nav.ts\` 的 \`createMiniAppNav\`（或直接调 \`uiSetTitle\` + \`uiSetBackButton({ visible: true })\` + 监听 \`nav.back\`），回根页设 \`visible: false\`；**严禁在二级页内容区顶部再画一行「← 返回 / ‹ 返回列表」固定/粘性或普通流返回条**，首屏直接展示业务核心内容（仅用户明确要求并标注 \`data-arkme-allow-inline-back\`、沉浸全屏游戏、局部弹层关闭或桌面宽屏多栏面包屑例外）。
6. **可选通知与云端定时提醒（\`notification:send\`）**：
   - 即我小程序原生支持可选通知与云端定时提醒（聚合到「通知」对话并支持系统推送），**禁止**声称没有通知权限或用「安排」替代小程序提醒。
   - 在 \`manifest.json#permissions\` 中声明 \`{ "scope": "notification:send", "required": false, "default_range": "all", "reason": "..." }\`（**必须 \`required: false\`**，安装默认关闭、拒绝不阻断核心功能）。
   - 启动时先调 \`mp.notification.getPermissionStatus()\`；仅在用户主动点击开启提醒时调 \`mp.notification.requestPermission({ reason })\`；获权后可使用 \`mp.notification.send\`（≤ 3 次/小时、12 条/天）与 \`mp.notification.schedule.{upsert,list,delete}\`（\`once\` / \`daily\` / \`interval >= 30min\`，最多 10 条规则）。
7. **应用内活动足迹（\`activity:write\` + \`activity_spec\`，非严格隔离小程序默认必接）**：
   - 在 \`manifest.json#permissions\` 声明可选权限 \`{ "scope": "activity:write", "required": false, "default_range": "all", "reason": "..." }\`（**必须 \`required: false\`**，运行时为平台基础常开能力，仅本人与私密 Arko 可见；仅 \`privacy_tier: "strict_isolated"\` 豁免且禁止声明）。
   - 在 \`manifest.json#activity_spec\` 声明 \`{ "spec_version": 1, "mode": "semantic", "activities": [...], "actions": [...] }\`，并在真实业务结果处通过 \`window.mp && window.mp.activity && typeof window.mp.activity.emit === 'function'\` + \`try/catch\` 上报结构化动作与非敏感摘要（兼容旧宿主且防压缩混淆改名，严禁上报聊天正文/手机号/密码/token/secret 等敏感字段，不自建离线补发队列）。
8. **浮窗 Arko 界面感知增强（\`window.mp.companion\` + \`data-arko-context\`，推荐可选，非发布阻断）**：
   - 非 \`privacy_tier: "strict_isolated"\` 小程序在多视图/筛选/图表/详情页建议接入 \`window.mp && window.mp.companion && typeof window.mp.companion.setState === 'function'\`（整份原子替换 \`{ view?, summary?, state? }\`，切离时调 \`clearState()\`），并在关键摘要容器挂 \`data-arko-context\`；对私密原文/聊天/邮件正文区域挂 \`data-arko-ignore\` 硬屏蔽。
   - 该能力为 **optional / recommended**（独立于 \`activity_semantic_v1\` 门禁，不影响 \`pending_capability_upgrades\`），严禁写入密码/token/手机号/聊天原文；\`strict_isolated\` 小程序严禁调用。
9. **自愈交付与预览边界**：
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
const AI_TIMEOUT_MS = 70_000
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

export function uiSaveImage(params: { data_url: string; filename?: string }): Promise<{ saved: boolean }> {
  return defaultClient.call('mp.ui.saveImage', params)
}
export function uiOpenTaskForm(params: { code: string }): Promise<{ opened: boolean; code?: string; url?: string }> {
  return defaultClient.call('mp.ui.openTaskForm', params)
}

export function uiConfirm(params: { title?: string; message?: string; destructive?: boolean; confirm_text?: string; cancel_text?: string }): Promise<{ confirmed: boolean }> {
  return defaultClient.call('mp.ui.confirm', params, 600_000)
}
export function uiActionSheet(params: { title?: string; options: Array<{ id: string; label: string; destructive?: boolean }> }): Promise<{ cancelled: true } | { cancelled: false; value: string }> {
  return defaultClient.call('mp.ui.actionSheet', params, 600_000)
}
export function uiPickTime(params: { title?: string; value?: string; minute_interval?: number } = {}): Promise<{ cancelled: true } | { cancelled: false; value: string }> {
  return defaultClient.call('mp.ui.pickTime', params, 600_000)
}
export function uiPickDate(params: { title?: string; value?: string; min?: string; max?: string } = {}): Promise<{ cancelled: true } | { cancelled: false; value: string }> {
  return defaultClient.call('mp.ui.pickDate', params, 600_000)
}
export function uiPickOption(params: { title?: string; options: Array<{ id: string; label: string }>; value?: string }): Promise<{ cancelled: true } | { cancelled: false; value: string }> {
  return defaultClient.call('mp.ui.pickOption', params, 600_000)
}
export function uiSetTitle(params: { title: string }): Promise<{ title?: string }> {
  return defaultClient.call('mp.ui.setTitle', params)
}
export function uiSetBackButton(params: { visible: boolean }): Promise<{ visible: boolean }> {
  return defaultClient.call('mp.ui.setBackButton', params)
}
export function uiStopPullRefresh(): Promise<{ stopped: boolean }> {
  return defaultClient.call('mp.ui.stopPullRefresh', {})
}

export function aiComplete(params: {
  system?: string
  prompt?: string
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  max_tokens?: number
  temperature?: number
  response_format?: 'text' | 'json_object'
}): Promise<{ content: string; model: string; finish_reason?: string; usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } }> {
  return defaultClient.call('mp.ai.complete', params, AI_TIMEOUT_MS)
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

export function notificationGetPermissionStatus(): Promise<{ status: 'granted' | 'denied'; declared: boolean; system_push_enabled: boolean }> {
  return defaultClient.call('mp.notification.getPermissionStatus', {})
}

export function notificationRequestPermission(params?: { reason?: string }): Promise<{ granted: boolean; status: 'granted' | 'denied'; cooldown?: boolean; system_push_enabled: boolean }> {
  return defaultClient.call('mp.notification.requestPermission', params ?? {}, MODAL_TIMEOUT_MS)
}

export function notificationSend(params: { title: string; body?: string; route?: string; dedupe_key?: string }): Promise<{ sent: boolean; deduplicated?: boolean; notification_uid: string; daily_sent_today: number; daily_quota: number }> {
  return defaultClient.call('mp.notification.send', params)
}

export function notificationScheduleUpsert(params: {
  rule_key: string
  title: string
  body?: string
  route?: string
  enabled?: boolean
  schedule: {
    kind: 'once' | 'daily' | 'interval'
    fire_at?: number
    times?: string[]
    every_minutes?: number
    window_start?: string
    window_end?: string
    weekdays?: number[]
    anchor_at?: number
    timezone?: string
  }
}): Promise<{ rule: Record<string, unknown> }> {
  return defaultClient.call('mp.notification.schedule.upsert', params)
}

export function notificationScheduleList(): Promise<{ rules: Array<Record<string, unknown>>; daily_sent_today: number; daily_quota: number }> {
  return defaultClient.call('mp.notification.schedule.list', {})
}

export function notificationScheduleDelete(params: { rule_key: string }): Promise<{ deleted: boolean }> {
  return defaultClient.call('mp.notification.schedule.delete', params)
}

export function notificationHistory(params?: { limit?: number; cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; next_cursor: string; unread_count: number }> {
  return defaultClient.call('mp.notification.history', params ?? {})
}

export function activityCapabilities(): Promise<{ supported: boolean; version: number; granted: boolean; paused: boolean }> {
  return defaultClient.call('mp.activity.capabilities', {})
}

export function activityBegin(params: { kind: string; operation_key?: string; summary?: string; metrics?: Record<string, string | number | boolean>; metric_agg?: Record<string, 'delta_sum' | 'count' | 'max' | 'last' | 'none'>; tags?: string[] }): Promise<{ ok: boolean; activity_id?: string; queued: boolean; granted: boolean; reason?: string }> {
  return defaultClient.call('mp.activity.begin', params)
}

export function activityEmit(params: { activity_id?: string; action_key?: string; kind: string; summary?: string; duration_ms?: number; metrics?: Record<string, string | number | boolean>; metric_agg?: Record<string, 'delta_sum' | 'count' | 'max' | 'last' | 'none'>; tags?: string[] }): Promise<{ ok: boolean; queued: boolean; seq?: number; granted: boolean; reason?: string }> {
  return defaultClient.call('mp.activity.emit', params)
}

export function activityEnd(params: { activity_id: string; status?: string; summary?: string; duration_ms?: number; metrics?: Record<string, string | number | boolean>; metric_agg?: Record<string, 'delta_sum' | 'count' | 'max' | 'last' | 'none'>; tags?: string[] }): Promise<{ ok: boolean; activity_id: string; queued: boolean; total_actions?: number; granted: boolean; reason?: string }> {
  return defaultClient.call('mp.activity.end', params)
}

export function companionSetState(payload: { view?: string; summary?: string; state?: Record<string, string | number | boolean> }): Promise<{ ok: boolean; reason?: string }> {
  try {
    const mp = (globalThis as { mp?: { companion?: { setState?: (p: typeof payload) => Promise<{ ok: boolean; reason?: string }> } } }).mp
    if (mp?.companion && typeof mp.companion.setState === 'function') {
      return Promise.resolve(mp.companion.setState(payload))
    }
  } catch { /* ignore */ }
  return Promise.resolve({ ok: false, reason: 'unsupported' })
}

export function companionClearState(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const mp = (globalThis as { mp?: { companion?: { clearState?: () => Promise<{ ok: boolean; reason?: string }> } } }).mp
    if (mp?.companion && typeof mp.companion.clearState === 'function') {
      return Promise.resolve(mp.companion.clearState())
    }
  } catch { /* ignore */ }
  return Promise.resolve({ ok: false, reason: 'unsupported' })
}
`

const TEMPLATE_VERIFY_BUNDLE_MJS = `#!/usr/bin/env node
/**
 * 独立零依赖的 dist/ 构建产物安全与权限静态校验脚本。
 * 对应 package.json 的 "verify": "node scripts/verify-bundle.mjs"。
 */
import fs from 'node:fs'
import path from 'node:path'

const distDir = path.resolve(process.argv[2] || 'dist')
const ALLOWED_EXT = new Set([
  'html', 'js', 'mjs', 'css', 'json',
  'png', 'jpg', 'jpeg', 'webp', 'svg',
  'mp3', 'm4a', 'wav', 'ogg', 'woff2',
])
const MAX_FILES = 200
const MAX_EXTRACTED_BYTES = 12 * 1024 * 1024
const ALL_ONLY_SCOPES = new Set([
  'recording:read', 'call:read', 'person:read',
  'event:read', 'event:write', 'event:manage',
  'ai:embed', 'ai:multimodal', 'ai:media_gen',
  'pipeline:run', 'notification:send', 'activity:write',
])
const TEAM_SCOPES = new Set(['storage:team', 'team_agent:read', 'team_agent:write', 'team_agent:manage', 'team_intake:read', 'team_intake:write', 'team_intake:manage'])
const TEAM_RANGES = new Set(['selected_teams', 'all'])
const CHAT_RANGES = new Set(['selected_chats', 'direct_only', 'group_only', 'all'])
const STD_RANGES = new Set(['created_by_app', 'topics', 'all'])
const ROOM_COEXIST_SCOPES = new Set(['room:session', 'room:state', 'storage:private', 'ai:complete', 'activity:write'])
const ACTIVITY_KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ACTIVITY_METRIC_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/
const ACTIVITY_METRIC_AGG_MODES = new Set(['delta_sum', 'count', 'max', 'last', 'none'])
const ACTIVITY_FORBIDDEN_TERMS = ['password', 'passwd', 'pwd', 'token', 'secret', 'authorization', 'cookie', 'apikey', 'privatekey']

function isForbiddenMetricKey(key) {
  const lower = String(key || '').toLowerCase()
  const compact = lower.replace(/[_-]/g, '')
  return ACTIVITY_FORBIDDEN_TERMS.some((term) => lower.includes(term) || compact.includes(term))
}

function stripJSComments(source) {
  let out = '', chunkStart = 0, q = '', esc = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (q) {
      if (esc) esc = false
      else if (c === '\\\\') esc = true
      else if (c === q) q = ''
      continue
    }
    if (c === '"' || c === "'" || c === '\`') { q = c; continue }
    if (c === '/' && source[i + 1] === '/' && source[i - 1] !== '\\\\') {
      out += source.slice(chunkStart, i)
      const nl = source.indexOf('\\n', i + 2)
      if (nl === -1) { chunkStart = source.length; break }
      out += '\\n'; i = nl; chunkStart = nl + 1; continue
    }
    if (c === '/' && source[i + 1] === '*' && source[i - 1] !== '\\\\') {
      out += source.slice(chunkStart, i)
      const end = source.indexOf('*/', i + 2)
      if (end === -1) { chunkStart = source.length; break }
      out += ' '; i = end + 1; chunkStart = end + 2
    }
  }
  if (chunkStart < source.length) out += source.slice(chunkStart)
  return out
}

function extractStringLiterals(src) {
  const literals = new Set()
  for (let i = 0; i < src.length; i++) {
    const q = src[i]
    if (q !== '"' && q !== "'" && q !== '\`') continue
    let val = '', esc = false, dyn = false, j = i + 1
    for (; j < src.length; j++) {
      const c = src[j]
      if (esc) { val += c; esc = false; continue }
      if (c === '\\\\') { esc = true; continue }
      if (q === '\`' && c === '$' && src[j + 1] === '{') dyn = true
      if (c === q) { if (!dyn && val) literals.add(val); break }
      val += c
    }
    i = j
  }
  return literals
}

function extractForbiddenActivityMetricKeys(callArgs) {
  const found = []
  const re = /\\bmetrics\\s*:\\s*\\{/g
  let m
  while ((m = re.exec(callArgs)) !== null) {
    let depth = 1, q = '', esc = false, keyBuf = '', expectKey = true
    const flush = (raw) => {
      const k = raw.trim().replace(/^['"\`]|['"\`]$/g, '')
      if (k && isForbiddenMetricKey(k) && !found.includes(k)) found.push(k)
    }
    for (let i = m.index + m[0].length; i < callArgs.length && depth > 0; i++) {
      const c = callArgs[i]
      if (q) {
        if (expectKey && depth === 1) keyBuf += c
        if (esc) esc = false; else if (c === '\\\\') esc = true; else if (c === q) q = ''
        continue
      }
      if (c === '"' || c === "'" || c === '\`') { q = c; if (expectKey && depth === 1) keyBuf += c; continue }
      if (c === '{') { depth++; expectKey = false }
      else if (c === '}') { if (depth === 1 && expectKey && keyBuf.trim()) { flush(keyBuf); keyBuf = '' } depth-- }
      else if (depth === 1) {
        if (c === ':' && expectKey) { flush(keyBuf); keyBuf = ''; expectKey = false }
        else if (c === ',') { if (expectKey && keyBuf.trim()) flush(keyBuf); keyBuf = ''; expectKey = true }
        else if (expectKey) keyBuf += c
      }
    }
  }
  return found
}

function validGrantRangeForScope(scope, range) {
  if (scope === 'room:session' || scope === 'room:state') return range === 'room'
  if (scope === 'conversation:mount' || scope === 'conversation:state') return range === 'conversation'
  if (scope === 'chat:read') return CHAT_RANGES.has(range)
  if (TEAM_SCOPES.has(scope)) return TEAM_RANGES.has(range)
  if (scope === 'ai:complete') return range === 'all' || range === 'created_by_app'
  if (ALL_ONLY_SCOPES.has(scope)) return range === 'all'
  return STD_RANGES.has(range)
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
    const lower = rel.toLowerCase()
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
if (!files.includes('manifest.json')) {
  errors.push('缺少 manifest.json（请放在 public/manifest.json）')
} else {
  manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'))
  if ('id' in manifest || 'extension_id' in manifest) errors.push('manifest.json 禁止自填 id / extension_id')
  if (manifest.format !== 'arkme-miniapp' || (manifest.format_version !== 1 && manifest.format_version !== 2)) {
    errors.push('manifest.json format/format_version 非法（仅支持 1 或 2）')
  }
  if (!Array.isArray(manifest.allowed_external_urls) || manifest.allowed_external_urls.length !== 0) {
    errors.push('allowed_external_urls 必须为空数组 []')
  }
  if (!manifest.icon || !files.includes(manifest.icon)) errors.push(\`缺少图标文件: \${manifest.icon}\`)
  if (Array.isArray(manifest.permissions) && manifest.permissions.length > 24) {
    errors.push('manifest.json permissions 数量超过 24 项上限')
  }
  if (manifest.display !== undefined) {
    const d = manifest.display
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      errors.push('manifest.json display 必须为对象')
    } else {
      if (d.theme !== undefined && d.theme !== 'auto' && d.theme !== 'light' && d.theme !== 'dark') {
        errors.push('manifest.json display.theme 仅支持 auto / light / dark')
      }
      if (d.orientation !== undefined && d.orientation !== 'portrait' && d.orientation !== 'landscape' && d.orientation !== 'auto') {
        errors.push('manifest.json display.orientation 仅支持 portrait / landscape / auto')
      }
      if (d.navigation_title !== undefined && (typeof d.navigation_title !== 'string' || [...d.navigation_title.trim()].length > 32)) {
        errors.push('manifest.json display.navigation_title 必须为 ≤ 32 字字符串')
      }
      for (const k of ['immersive', 'disable_bounce', 'disable_selection', 'allow_zoom', 'horizontal_scroll', 'allow_selection']) {
        if (d[k] !== undefined && typeof d[k] !== 'boolean') {
          errors.push(\`manifest.json display.\${k} 必须为布尔值\`)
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
  [new RegExp(\`\\\\bmp(?:\${dot})team(?:Collection|(?:\${dot})collection)(?:\${dot})(?:upsert|delete|query|sync|resync)\\\\b|['"]mp\\\\.team(?:Collection|\\\\.collection)\\\\.(?:upsert|delete|query|sync|resync)['"]\`, 'g'), 'storage:team'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})(?:pickImage|pickVideo)\\\\b|['"]mp\\\\.media\\\\.(?:pickImage|pickVideo)['"]\`, 'g'), 'media:pick'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})(?:takePhoto|scanCode)\\\\b|['"]mp\\\\.media\\\\.(?:takePhoto|scanCode)['"]\`, 'g'), 'media:camera'],
  [new RegExp(\`\\\\bmp(?:\${dot})media(?:\${dot})recordAudio\\\\b|['"]mp\\\\.media\\\\.recordAudio['"]\`, 'g'), 'media:microphone'],
  [/['"]mp\\\\.ai\\\\.complete['"]/g, 'ai:complete'],
  [new RegExp(\`\\\\bmp(?:\${dot})(?:ai(?:\${dot})embed|collection(?:\${dot})vectorSearch)\\\\b|['"]mp\\\\.(?:ai\\\\.embed|collection\\\\.vectorSearch)['"]\`, 'g'), 'ai:embed'],
  [new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})multimodalComplete\\\\b|['"]mp\\\\.ai\\\\.multimodalComplete['"]\`, 'g'), 'ai:multimodal'],
  [new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})media(?:\${dot})(?:submit|getJob|cancelJob)\\\\b|['"]mp\\\\.ai\\\\.media\\\\.(?:submit|getJob|cancelJob)['"]\`, 'g'), 'ai:media_gen'],
  [new RegExp(\`\\\\bmp(?:\${dot})pipeline(?:\${dot})(?:list|trigger|cancel|getStatus)\\\\b|['"]mp\\\\.pipeline\\\\.(?:list|trigger|cancel|getStatus)['"]\`, 'g'), 'pipeline:run'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})topic(?:\${dot})(?:list|resolve)\\\\b|['"]mp\\\\.data\\\\.topic\\\\.(?:list|resolve)['"]\`, 'g'), 'topic:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})(?:record(?:\${dot})(?:query|search|batchGet)|stats(?:\${dot})(?:summary|activeTime|longRecords|keywords|keywordRecords)|calendar(?:\${dot})buckets)\\\\b|['"]mp\\\\.data\\\\.(?:record\\\\.(?:query|search|batchGet)|stats\\\\.(?:summary|activeTime|longRecords|keywords|keywordRecords)|calendar\\\\.buckets)['"]\`, 'g'), 'record:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})record(?:\${dot})create\\\\b|['"]mp\\\\.data\\\\.record\\\\.create['"]\`, 'g'), 'record:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})quickNote(?:\${dot})(?:query|batchGet|search)\\\\b|['"]mp\\\\.data\\\\.quickNote\\\\.(?:query|batchGet|search)['"]\`, 'g'), 'quick_note:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})quickNote(?:\${dot})(?:create|update|move)\\\\b|['"]mp\\\\.data\\\\.quickNote\\\\.(?:create|update|move)['"]\`, 'g'), 'quick_note:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})person(?:\${dot})resolve\\\\b|['"]mp\\\\.data\\\\.person\\\\.resolve['"]\`, 'g'), 'person:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})event(?:\${dot})(?:catalog(?:\${dot})list|stream(?:\${dot})query|detail(?:\${dot})get)\\\\b|['"]mp\\\\.data\\\\.event\\\\.(?:catalog\\\\.list|stream\\\\.query|detail\\\\.get)['"]\`, 'g'), 'event:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})event(?:\${dot})(?:note(?:\${dot})create|record(?:\${dot})feedback|subscription(?:\${dot})set|rule(?:\${dot})(?:draft|confirm|update|delete))\\\\b|['"]mp\\\\.data\\\\.event\\\\.(?:note\\\\.create|record\\\\.feedback|subscription\\\\.set|rule\\\\.(?:draft|confirm|update|delete))['"]\`, 'g'), 'event:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})event(?:\${dot})(?:settings(?:\${dot})(?:getSourceScope|setSourceScope)|model(?:\${dot})(?:list|mutate)|process(?:\${dot})(?:trigger|recalibrate))\\\\b|['"]mp\\\\.data\\\\.event\\\\.(?:settings\\\\.(?:getSourceScope|setSourceScope)|model\\\\.(?:list|mutate)|process\\\\.(?:trigger|recalibrate))['"]\`, 'g'), 'event:manage'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamAgent(?:\${dot})query\\\\b|['"]mp\\\\.data\\\\.teamAgent\\\\.query['"]\`, 'g'), 'team_agent:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamAgent(?:\${dot})mutate\\\\b|['"]mp\\\\.data\\\\.teamAgent\\\\.mutate['"]\`, 'g'), 'team_agent:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamAgent(?:\${dot})manage\\\\b|['"]mp\\\\.data\\\\.teamAgent\\\\.manage['"]\`, 'g'), 'team_agent:manage'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamIntake(?:\${dot})query\\\\b|['"]mp\\\\.data\\\\.teamIntake\\\\.query['"]\`, 'g'), 'team_intake:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamIntake(?:\${dot})mutate\\\\b|['"]mp\\\\.data\\\\.teamIntake\\\\.mutate['"]\`, 'g'), 'team_intake:write'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})teamIntake(?:\${dot})manage\\\\b|['"]mp\\\\.data\\\\.teamIntake\\\\.manage['"]\`, 'g'), 'team_intake:manage'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})dingtalkArchive(?:\${dot})(?:bindQuery|bindMutate)\\\\b|['"]mp\\\\.data\\\\.dingtalkArchive\\\\.(?:bindQuery|bindMutate)['"]\`, 'g'), 'dingtalk_archive:bind'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})dingtalkArchive(?:\${dot})(?:boundQuery|boundMutate)\\\\b|['"]mp\\\\.data\\\\.dingtalkArchive\\\\.(?:boundQuery|boundMutate)['"]\`, 'g'), 'dingtalk_archive:bound_read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})recording(?:\${dot})(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)\\\\b|['"]mp\\\\.data\\\\.recording\\\\.(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)['"]\`, 'g'), 'recording:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})call(?:\${dot})(?:query|batchGet|transcript)\\\\b|['"]mp\\\\.data\\\\.call\\\\.(?:query|batchGet|transcript)['"]\`, 'g'), 'call:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})chat(?:\${dot})(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent|stats)\\\\b|['"]mp\\\\.data\\\\.chat\\\\.(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent|stats)['"]\`, 'g'), 'chat:read'],
  [new RegExp(\`\\\\bmp(?:\${dot})notification(?:\${dot})(?:send|requestPermission|history|schedule)\\\\b|['"]mp\\\\.notification\\\\.(?:send|requestPermission|history|schedule(?:\\\\.(?:upsert|list|delete))?)['"]\`, 'g'), 'notification:send'],
]

function extractCallArgSlice(src, openIdx) {
  let depth = 1, q = '', esc = false
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i]
    if (q) { if (esc) { esc = false; continue } if (c === '\\\\') { esc = true; continue } if (c === q) q = ''; continue }
    if (c === '"' || c === "'" || c === '\`') { q = c; continue }
    if (c === '(') depth++
    else if (c === ')') { depth--; if (depth === 0) return src.slice(openIdx, i) }
  }
  return ''
}

function isMultimodalArgs(args) {
  let bd = 0, sq = 0, pd = 0, q = '', esc = false
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (q) { if (esc) { esc = false; continue } if (c === '\\\\') { esc = true; continue } if (c === q) q = ''; continue }
    if (c === '"' || c === "'" || c === '\`') { q = c; continue }
    if (c === '{') bd++; else if (c === '}') { if (bd > 0) bd-- }
    else if (c === '[') sq++; else if (c === ']') { if (sq > 0) sq-- }
    else if (c === '(') pd++; else if (c === ')') { if (pd > 0) pd-- }
    else if (bd === 1 && sq === 0 && pd === 0 && /[a-zA-Z_$]/.test(c)) {
      let e = i + 1; while (e < args.length && /[a-zA-Z0-9_$]/.test(args[e])) e++
      const k = args.slice(i, e), rest = args.slice(e).trimStart()
      if (rest.startsWith(':')) {
        const v = rest.slice(1).trimStart()
        if (k === 'slot' && (v.startsWith('"multimodal.understand"') || v.startsWith("'multimodal.understand'"))) return true
        if (k === 'attachments' && v && !/^(?:undefined|null|false|\\[\\s*\\])/.test(v)) return true
      }
      i = e - 1
    }
  }
  return false
}

const detected = new Set()
const nonCommentJsChunks = []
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
    for (const [re, scope] of scopeRules) {
      if (re.test(content)) detected.add(scope)
    }
    const stripped = stripJSComments(content)
    nonCommentJsChunks.push(stripped)
    if (new RegExp(\`\\\\bmp(?:\${dot})activity(?:\${dot})(?:begin|emit|end)\\\\b|['"]mp\\\\.activity\\\\.(?:begin|emit|end)['"]\`).test(stripped)) {
      detected.add('activity:write')
    }
    const actCallRe = new RegExp(\`\\\\bmp(?:\${dot})activity(?:\${dot})(?:begin|emit|end)(?:\\\\?\\\\.)?\\\\s*\\\\(\`, 'g')
    let actM
    while ((actM = actCallRe.exec(stripped)) !== null) {
      const actArgs = extractCallArgSlice(stripped, actM.index + actM[0].length)
      for (const badKey of extractForbiddenActivityMetricKeys(actArgs)) {
        errors.push(\`mp.activity.* 指标禁止敏感键名 \${badKey}: \${rel}\`)
      }
    }
    const aiRe = new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})complete(?:\\\\?\\\\.)?\\\\s*\\\\(\`, 'g')
    let m
    let sawAi = false
    while ((m = aiRe.exec(content)) !== null) {
      sawAi = true
      const args = extractCallArgSlice(content, m.index + m[0].length)
      detected.add(args && isMultimodalArgs(args) ? 'ai:multimodal' : 'ai:complete')
    }
    if (!sawAi && new RegExp(\`\\\\bmp(?:\${dot})ai(?:\${dot})complete\\\\b\`).test(content)) detected.add('ai:complete')
    const semRe = new RegExp(\`\\\\bmp(?:\${dot})data(?:\${dot})semantic(?:\${dot})search(?:\\\\?\\\\.)?\\\\s*\\\\(\`, 'g')
    while ((m = semRe.exec(content)) !== null) {
      const args = extractCallArgSlice(content, m.index + m[0].length)
      const sm = args.match(/\\bsources\\s*:\\s*\\[([^\\]]*)\\]/)
      if (sm && sm[1]) {
        if (sm[1].includes('"record"') || sm[1].includes("'record'")) detected.add('record:read')
        if (sm[1].includes('"recording"') || sm[1].includes("'recording'")) detected.add('recording:read')
        if (sm[1].includes('"chat"') || sm[1].includes("'chat'")) detected.add('chat:read')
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
  const declared = new Set(manifest.permissions.map((p) => p.scope))
  for (const p of manifest.permissions) {
    if (!p || typeof p.scope !== 'string') continue
    if (p.scope === 'person:read' && p.default_range !== 'all') {
      errors.push('manifest.json 中 person:read 权限仅支持显式声明 default_range="all"')
    } else if (p.default_range !== undefined && !validGrantRangeForScope(p.scope, p.default_range)) {
      errors.push(\`manifest.json 中 \${p.scope} 权限的 default_range 不合法: \${p.default_range}\`)
    }
    if (p.scope === 'notification:send' && p.required !== false) {
      errors.push('manifest.json 中 notification:send 权限必须声明为可选 (required: false)')
    }
    if (p.scope === 'activity:write' && p.required !== false) {
      errors.push('manifest.json 中 activity:write 权限必须声明为可选 (required: false)')
    }
  }
  if ((declared.has('team_intake:write') || declared.has('team_intake:manage')) && !declared.has('team_intake:read')) {
    errors.push('manifest.json 中声明 team_intake:write 或 team_intake:manage 权限时必须同时声明 team_intake:read')
  } else {
    const permByScope = new Map(manifest.permissions.filter((p) => p && typeof p.scope === 'string').map((p) => [p.scope, p]))
    if (
      (permByScope.get('team_intake:write')?.required === true || permByScope.get('team_intake:manage')?.required === true) &&
      permByScope.get('team_intake:read')?.required !== true
    ) {
      errors.push('manifest.json 中当 team_intake:write 或 team_intake:manage 为必需（required: true）时，team_intake:read 也必须为必需（required: true）')
    }
  }
  if (declared.has('room:session') || declared.has('room:state')) {
    const forbidden = [...declared].filter((s) => !ROOM_COEXIST_SCOPES.has(s))
    if (forbidden.length > 0) {
      errors.push(\`manifest.json 中 room:* 不允许与以下权限共存: \${forbidden.join(', ')}\`)
    }
  }
  if (manifest.activity_spec !== undefined) {
    const spec = manifest.activity_spec
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      errors.push('manifest.json activity_spec 必须为对象')
    } else {
      if (spec.spec_version !== 1) errors.push('manifest.json activity_spec.spec_version 必须为 1')
      if (spec.mode !== 'semantic' && spec.mode !== 'lifecycle_only') errors.push('manifest.json activity_spec.mode 仅支持 semantic 或 lifecycle_only')
      if (spec.mode === 'semantic' && !declared.has('activity:write')) {
        errors.push('manifest.json activity_spec.mode="semantic" 必须声明可选权限 activity:write')
      }
      const actKinds = new Set()
      const actionKinds = new Set()
      const checkKeys = (keys, label) => {
        if (!Array.isArray(keys)) return
        for (const k of keys) {
          const isObj = Boolean(k && typeof k === 'object' && !Array.isArray(k))
          const name = typeof k === 'string' ? k.trim() : (isObj && typeof k.key === 'string' ? k.key.trim() : '')
          const desc = isObj ? JSON.stringify(k) : String(k)
          if (!name || !ACTIVITY_METRIC_KEY_RE.test(name)) errors.push(\`manifest.json \${label} 含非法指标键: \${desc}\`)
          else if (isForbiddenMetricKey(name)) errors.push(\`manifest.json \${label} 禁止敏感指标键: \${name}\`)
          if (isObj && k.agg !== undefined && (typeof k.agg !== 'string' || !ACTIVITY_METRIC_AGG_MODES.has(k.agg.trim()))) {
            errors.push(\`manifest.json \${label} 含非法聚合模式: \${String(k.agg)}\`)
          }
        }
      }
      if (spec.activities !== undefined) {
        if (!Array.isArray(spec.activities) || spec.activities.length > 32) errors.push('manifest.json activity_spec.activities 必须为 ≤ 32 项数组')
        else for (const a of spec.activities) {
          const k = typeof a?.kind === 'string' ? a.kind.trim() : ''
          if (!ACTIVITY_KIND_RE.test(k) || actKinds.has(k)) errors.push(\`manifest.json activity_spec.activities kind 非法或重复: \${k}\`)
          else actKinds.add(k)
          const l = typeof a?.label === 'string' ? a.label.trim() : ''
          if (!l || [...l].length > 40) errors.push(\`manifest.json activity_spec.activities label 长度非法: \${k}\`)
          checkKeys(a?.metrics, 'activity_spec.activities.metrics')
          checkKeys(a?.metric_keys, 'activity_spec.activities.metric_keys')
        }
      }
      if (spec.actions !== undefined) {
        if (!Array.isArray(spec.actions) || spec.actions.length > 64) errors.push('manifest.json activity_spec.actions 必须为 ≤ 64 项数组')
        else for (const a of spec.actions) {
          const k = typeof a?.kind === 'string' ? a.kind.trim() : ''
          if (!ACTIVITY_KIND_RE.test(k) || actionKinds.has(k)) errors.push(\`manifest.json activity_spec.actions kind 非法或重复: \${k}\`)
          else actionKinds.add(k)
          const l = typeof a?.label === 'string' ? a.label.trim() : ''
          if (!l || [...l].length > 40) errors.push(\`manifest.json activity_spec.actions label 长度非法: \${k}\`)
          if (a?.activity_kind !== undefined) {
            const pk = typeof a.activity_kind === 'string' ? a.activity_kind.trim() : ''
            if (!ACTIVITY_KIND_RE.test(pk) || (actKinds.size > 0 && !actKinds.has(pk))) errors.push(\`manifest.json activity_spec.actions activity_kind 无效: \${String(a.activity_kind)}\`)
          }
          checkKeys(a?.metrics, 'activity_spec.actions.metrics')
          checkKeys(a?.metric_keys, 'activity_spec.actions.metric_keys')
        }
      }
      if (spec.metric_agg !== undefined && spec.metric_agg && typeof spec.metric_agg === 'object' && !Array.isArray(spec.metric_agg)) {
        for (const [k, mode] of Object.entries(spec.metric_agg)) {
          if (!ACTIVITY_METRIC_KEY_RE.test(k.trim()) || isForbiddenMetricKey(k.trim())) errors.push(\`manifest.json activity_spec.metric_agg 禁止或非法键: \${k}\`)
          if (!ACTIVITY_METRIC_AGG_MODES.has(mode)) errors.push(\`manifest.json activity_spec.metric_agg 聚合模式非法: \${k}=\${String(mode)}\`)
        }
      }
      if (spec.mode === 'semantic') {
        const allKinds = [...actKinds, ...actionKinds]
        if (allKinds.length === 0) errors.push('manifest.json activity_spec.mode="semantic" 至少需声明 1 个 activities 或 actions')
        const combinedJs = nonCommentJsChunks.join('\\n')
        if (!new RegExp(\`\\\\bmp(?:\${dot})activity(?:\${dot})(?:begin|emit|end)\\\\b|['"]mp\\\\.activity\\\\.(?:begin|emit|end)['"]\`).test(combinedJs)) {
          errors.push('manifest.json 声明了 activity_spec.mode="semantic"，但未检测到非注释 mp.activity.* 调用')
        } else if (allKinds.length > 0) {
          const literals = extractStringLiterals(combinedJs)
          if (!allKinds.some((k) => literals.has(k))) {
            errors.push(\`非注释 JS 中未引用任何 activity_spec 声明的语义类型: \${allKinds.join(', ')}\`)
          }
        }
      }
    }
  } else if (manifest.privacy_tier !== 'strict_isolated') {
    warnings.push('manifest.json 尚未声明 activity_spec (mode="semantic") 与 activity:write，发布后小程序「...」菜单将提示待升级兼容「Arko 操作明细复盘」')
  }
  for (const used of detected) {
    if (!declared.has(used)) errors.push(\`代码调用了未在 manifest.json 声明的权限: \${used}\`)
  }
  for (const decl of declared) {
    if (!detected.has(decl)) warnings.push(\`manifest.json 声明了未使用的权限: \${decl}\`)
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
      {
        scope: 'activity:write',
        required: false,
        default_range: 'all',
        reason: '记录个人在小程序内的关键浏览与操作明细，供本人与私密 Arko 复盘',
      },
    ],
    activity_spec: {
      spec_version: 1,
      mode: 'semantic',
      actions: [
        {
          kind: 'arrangement.list.viewed',
          label: '查看安排视图',
          metrics: [
            { key: 'item_count', label: '安排条数', unit: '条', agg: 'last' },
            { key: 'view_mode', label: '视图模式', agg: 'none' },
          ],
        },
      ],
    },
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

*, *::before, *::after {
  box-sizing: border-box;
  -webkit-tap-highlight-color: transparent;
}

/* 根横向滚动、防误选与防误放大由宿主 @layer arkme-baseline 按 manifest.display 自动托管 */
html, body {
  margin: 0;
  padding: 0;
  background: var(--arkme-page);
  color: var(--arkme-primary-text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
}
`,
    'src/sdk/mp.ts': TEMPLATE_SDK_MP_TS,
    'src/sdk/nav.ts': `import { onHostEvent, uiSetBackButton, uiSetTitle } from './mp'

export interface MiniAppNavEntry<TState = unknown> {
  id: string
  title: string
  state?: TState
}

export interface MiniAppBackUiKit {
  setBackButton?: (params: { visible: boolean }) => Promise<unknown>
  onBack?: (handler: () => void) => (() => void) | void
}

export interface MiniAppNavOptions {
  /** 显式传入兼容 UI Kit（默认自动检测 window.arkmeUI）；存在时优先使用其降级返回能力且不重复订阅 nav.back */
  uiKit?: MiniAppBackUiKit | null
  /** 非 arkme-v1 模式下宿主不支持 mp.ui.setBackButton 时回调，便于按需展示兜底返回入口 */
  onBackUnavailable?: (unavailable: boolean) => void
}

const FALLBACK_ERROR_CODES = new Set(['method_not_found', 'not_supported', 'bridge_unsupported'])
let activeBackOwnerToken = 0

function isUnsupportedBackError(err: unknown): boolean {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined
  return typeof code === 'string' && FALLBACK_ERROR_CODES.has(code)
}

/**
 * 轻量二级页视图栈助手：统一交由宿主左上角返回键 + 动态标题托管，避免内容区重复渲染返回行。
 * - 存在 arkmeUI（ui_kit: "arkme-v1"）时自动配对 arkmeUI.setBackButton + arkmeUI.onBack，兼容旧宿主降级按钮且避免重复订阅；
 * - 非 arkme-v1 模式走 mp.ui.setBackButton + nav.back，并在旧宿主返回不支持错误时通过 onBackUnavailable 显式通知调用方；
 * - 对返回键同步做串行合并队列与实例所有权校验，防止旧宿主乱序响应或 dispose 延迟清理污染新状态。
 */
export function createMiniAppNav<TState = unknown>(
  root: MiniAppNavEntry<TState>,
  onChange: (entry: MiniAppNavEntry<TState>, depth: number) => void,
  options?: MiniAppNavOptions,
) {
  const stack: Array<MiniAppNavEntry<TState>> = [root]
  const ownerToken = ++activeBackOwnerToken
  const resolvedUiKit = options && 'uiKit' in options
    ? options.uiKit
    : (typeof window !== 'undefined' ? (window as Window & { arkmeUI?: MiniAppBackUiKit }).arkmeUI : undefined)
  const useArkmeUI = Boolean(
    resolvedUiKit &&
    typeof resolvedUiKit.setBackButton === 'function' &&
    typeof resolvedUiKit.onBack === 'function',
  )
  let disposed = false
  let backSyncInFlight = false
  let desiredBackVisible: boolean | null = null
  let lastSentBackVisible: boolean | null = null
  let backVisibleOwned = false

  const resolveHostMp = () =>
    typeof window !== 'undefined'
      ? (window as unknown as {
          mp?: {
            ui?: {
              setTitle?: (params: { title: string }) => Promise<unknown>
              setBackButton?: (params: { visible: boolean }) => Promise<unknown>
            }
            onEvent?: (event: string, listener: (payload: unknown) => void) => (() => void) | void
          }
        }).mp
      : undefined

  // 当页面运行在仅注入 __ARKME_MOCK_BRIDGE_SEND__ 的预览环境或未挂 ui 桥的壳中且启用了 arkmeUI 时，
  // 补齐 window.mp.ui.{setTitle,setBackButton} 与 onEvent 委托，避免 arkmeUI 误判旧宿主而降级。
  if (typeof window !== 'undefined' && useArkmeUI) {
    const win = window as unknown as { mp?: Record<string, unknown> }
    const existing = (win.mp && typeof win.mp === 'object' ? win.mp : {}) as Record<string, unknown>
    const existingUi = (existing.ui && typeof existing.ui === 'object' ? existing.ui : {}) as Record<string, unknown>
    const nextUi = {
      ...existingUi,
      ...(typeof existingUi.setTitle === 'function' ? {} : { setTitle: uiSetTitle }),
      ...(typeof existingUi.setBackButton === 'function' ? {} : { setBackButton: uiSetBackButton }),
    }
    win.mp = {
      ...existing,
      ...(typeof existing.onEvent === 'function' ? {} : { onEvent: onHostEvent }),
      ui: nextUi,
    }
  }

  const flushBackSync = () => {
    if (backSyncInFlight || desiredBackVisible === null) return
    if (ownerToken !== activeBackOwnerToken) return
    const targetVisible = desiredBackVisible
    backSyncInFlight = true
    lastSentBackVisible = targetVisible
    if (targetVisible) backVisibleOwned = true

    const hostMp = resolveHostMp()
    const callSetBack = hostMp?.ui?.setBackButton ?? uiSetBackButton
    const req = useArkmeUI
      ? Promise.resolve(resolvedUiKit!.setBackButton!({ visible: targetVisible }))
      : Promise.resolve(callSetBack({ visible: targetVisible }))

    void req
      .then(() => {
        if (!useArkmeUI && !disposed && ownerToken === activeBackOwnerToken && desiredBackVisible === targetVisible) {
          options?.onBackUnavailable?.(false)
        }
      })
      .catch((err) => {
        if (!useArkmeUI && !disposed && ownerToken === activeBackOwnerToken && targetVisible && desiredBackVisible === true && isUnsupportedBackError(err)) {
          options?.onBackUnavailable?.(true)
        }
      })
      .finally(() => {
        backSyncInFlight = false
        if (ownerToken !== activeBackOwnerToken) return
        if (desiredBackVisible !== null && desiredBackVisible !== lastSentBackVisible) {
          flushBackSync()
        } else if (desiredBackVisible === false) {
          backVisibleOwned = false
        }
      })
  }

  const queueBackSync = (visible: boolean) => {
    if (ownerToken !== activeBackOwnerToken) return
    desiredBackVisible = visible
    if (!useArkmeUI && !visible && !disposed) options?.onBackUnavailable?.(false)
    flushBackSync()
  }

  const syncHost = () => {
    if (disposed) return
    const current = stack[stack.length - 1]!
    const isSecondary = stack.length > 1
    const hostMp = resolveHostMp()
    const callSetTitle = hostMp?.ui?.setTitle ?? uiSetTitle
    void Promise.resolve(callSetTitle({ title: current.title })).catch(() => undefined)
    queueBackSync(isSecondary)
    onChange(current, stack.length)
  }

  const handleBack = () => {
    if (disposed || stack.length <= 1) return
    stack.pop()
    syncHost()
  }

  const hostMpAtInit = resolveHostMp()
  const rawOff = useArkmeUI
    ? resolvedUiKit!.onBack!(handleBack)
    : (hostMpAtInit?.onEvent
        ? hostMpAtInit.onEvent('nav.back', handleBack)
        : onHostEvent('nav.back', handleBack))
  const offBack = typeof rawOff === 'function' ? rawOff : () => undefined

  syncHost()
  return {
    current: () => stack[stack.length - 1]!,
    depth: () => stack.length,
    push(entry: MiniAppNavEntry<TState>) {
      if (disposed) return
      stack.push(entry)
      syncHost()
    },
    pop(): boolean {
      if (disposed || stack.length <= 1) return false
      stack.pop()
      syncHost()
      return true
    },
    replace(entry: MiniAppNavEntry<TState>) {
      if (disposed) return
      stack[stack.length - 1] = entry
      syncHost()
    },
    reset() {
      if (disposed) return
      stack.splice(1)
      syncHost()
    },
    dispose() {
      if (disposed) return
      disposed = true
      offBack()
      if (ownerToken === activeBackOwnerToken && (backVisibleOwned || desiredBackVisible === true || lastSentBackVisible === true)) {
        queueBackSync(false)
      }
    },
  }
}
`,
    'src/main.tsx': `import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import {
  activityEmit,
  defaultClient,
  onHostEvent,
  queryArrangements,
  storageGet,
  type MiniAppArrangementItem,
} from './sdk/mp'
import './styles/theme.css'

// 将本小程序已声明的能力增量合并到 window.mp（按需装配以保证 Tree-Shaking 与权限对齐），
// 同时完整保留宿主注入的 ui / onEvent / device 等桥接方法，避免覆盖导致导航或 UI Kit 误降级
const hostMp = ((window as unknown as { mp?: Record<string, unknown> }).mp ?? {}) as Record<string, unknown>
const hostEvents = (hostMp.events && typeof hostMp.events === 'object' ? hostMp.events : {}) as Record<string, unknown>
const hostStorage = (hostMp.storage && typeof hostMp.storage === 'object' ? hostMp.storage : {}) as Record<string, unknown>
const hostActivity = (hostMp.activity && typeof hostMp.activity === 'object' ? hostMp.activity : {}) as Record<string, unknown>
const hostData = (hostMp.data && typeof hostMp.data === 'object' ? hostMp.data : {}) as Record<string, unknown>
const mp = {
  ...hostMp,
  onEvent: typeof hostMp.onEvent === 'function' ? hostMp.onEvent : onHostEvent,
  events: {
    ...hostEvents,
    on: typeof hostEvents.on === 'function' ? hostEvents.on : onHostEvent,
  },
  storage: { ...hostStorage, get: storageGet },
  activity: { ...hostActivity, emit: activityEmit },
  data: {
    ...hostData,
    arrangement: {
      query: queryArrangements,
    },
  },
}
declare global {
  interface Window {
    mp?: typeof mp
  }
}
window.mp = mp

function trackArrangementView(itemCount: number, mode: string): void {
  try {
    if (window.mp && window.mp.activity && typeof window.mp.activity.emit === 'function') {
      void window.mp.activity
        .emit({
          kind: 'arrangement.list.viewed',
          summary: \`查看安排列表（共 \${itemCount} 条）\`,
          metrics: { item_count: itemCount, view_mode: mode },
          metric_agg: { item_count: 'last', view_mode: 'none' },
        })
        .catch(() => undefined)
    }
  } catch {
    // 兼容旧宿主或全局暂停场景，绝不阻断主流程
  }
}

function App() {
  const [items, setItems] = useState<MiniAppArrangementItem[]>([])
  const [viewMode, setViewMode] = useState<string>('list')

  useEffect(() => {
    defaultClient.ready()
    let latestMode = 'list'
    const load = () => {
      const storagePromise = mp.storage
        .get({ keys: ['view_mode'] })
        .then((res) => {
          const storedMode = res.items?.view_mode
          if (storedMode) {
            latestMode = storedMode
            setViewMode(storedMode)
          }
          return latestMode
        })
        .catch(() => latestMode)

      void mp.data.arrangement
        .query({ limit: 50 })
        .then((res) => {
          setItems(res.items)
          const count = res.items.length
          void storagePromise.then((mode) => {
            trackArrangementView(count, mode)
          })
        })
        .catch(() => undefined)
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

// 内置轻量预览 Mock 桥，确保 DSH 预览打开即能渲染真实结构的安排、私有存储与宿主顶栏导航
const storage = new Map([['view_mode', 'list']])
const seenRequestIds = new Set()
const mockNavState = { title: '', backVisible: false }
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
    return JSON.stringify({ v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: { platform: 'ios', bridgeVersion: '2.0.0' } })
  }
  if (seenRequestIds.has(req.id)) {
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: false, data: null, error: { code: 'duplicate_request', message: 'Duplicate request' }, meta: {} } })
  }
  seenRequestIds.add(req.id)
  if (req.method === 'mp.ui.setTitle') {
    mockNavState.title = typeof req.params?.title === 'string' ? req.params.title : ''
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { title: mockNavState.title }, error: null, meta: {} } })
  }
  if (req.method === 'mp.ui.setBackButton') {
    mockNavState.backVisible = Boolean(req.params?.visible)
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { visible: mockNavState.backVisible }, error: null, meta: {} } })
  }
  if (req.method === 'mp.ui.toast') {
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { shown: true }, error: null, meta: {} } })
  }
  if (req.method === 'mp.ui.stopPullRefresh') {
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data: { stopped: true }, error: null, meta: {} } })
  }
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
  if (req.method === 'mp.activity.emit' || req.method === 'mp.activity.begin' || req.method === 'mp.activity.end') {
    const data = req.method === 'mp.activity.begin'
      ? { ok: true, activity_id: 'act_preview_1', queued: true, granted: true }
      : req.method === 'mp.activity.end'
        ? { ok: true, activity_id: req.params?.activity_id || 'act_preview_1', queued: true, total_actions: 1, granted: true }
        : { ok: true, queued: true, seq: 1, granted: true }
    return JSON.stringify({ v: 1, type: 'response', id: req.id, source: 'host', target: 'web', method: req.method, result: { ok: true, data, error: null, meta: {} } })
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
    await page.exposeFunction('__ARKME_MOCK_GET_NAV_STATE__', () => ({ ...mockNavState }))
    await page.addInitScript(() => {
      window.addEventListener('keydown', (ev) => {
        if (ev.altKey && ev.key === 'ArrowLeft') {
          void window.__ARKME_MOCK_GET_NAV_STATE__?.().then((st) => {
            if (st && st.backVisible && typeof window.__ARKME_BRIDGE_RECEIVE__ === 'function') {
              window.__ARKME_BRIDGE_RECEIVE__({ v: 1, type: 'event', source: 'host', target: 'web', event: 'nav.back', payload: { source: 'button' } })
            }
          })
        }
      })
    })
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
