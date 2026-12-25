// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md (跨端对齐必读：桌面端一键开启本机 Antigravity 手机远程开工、Bot 网关桥接与对话上下文深链直达)
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { open as fsOpen, stat as fsStat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import WebSocket from 'ws'
import { ArkmePluginError } from './services/service-error.js'
import type {
  ArkmeBotCreateInput,
  ArkmeBotCreateResult,
} from './tools/ports/bots.js'
import type {
  ArkmeBotList,
  ArkmeBotManageProfile,
  ArkmeBotSummary,
  ArkmeEnvironment,
} from './types.js'

export type AntigravityRemoteBridgeState =
  | 'disabled'
  | 'connecting'
  | 'online'
  | 'antigravity-not-running'
  | 'kicked'
  | 'error'

export interface AntigravityRemoteDispatchStatus {
  readonly supported: boolean
  readonly enabled: boolean
  readonly bridgeState: AntigravityRemoteBridgeState
  readonly deviceName: string
  readonly antigravityInstalled: boolean
  readonly antigravityRunning: boolean
  readonly antigravityVersion?: string
  readonly collectorConfigured: boolean
  readonly collectorRunning: boolean
  readonly workspaceJotmoId?: string
  readonly workspaceName?: string
  readonly isPersonalWorkspace?: boolean
  readonly bot?: ArkmeBotSummary
  readonly lastDispatchedAt?: number
  readonly lastConversationId?: string
  readonly lastDeepLink?: string
  readonly lastError?: string
}

export interface AntigravityRemoteTestDispatchResult {
  readonly status: AntigravityRemoteDispatchStatus
  readonly conversationId: string
  readonly miniAppDeepLink: string
  readonly ticketUid: string
  readonly taskId: string
  readonly deviceName: string
  readonly receiptDelivered: boolean
  readonly receiptDeliveryError?: string
}

export interface LocalAntigravityHubEndpoint {
  readonly pid: number
  readonly httpPort: number
  readonly csrfToken: string
  readonly lsVersion?: string
}

interface AllowlistedConversationSyncCursor {
  conversationId: string
  title: string
  createdAt: number
  lastSyncedLineCount: number
  nextSeq: number
  completed?: boolean
  lastSyncedByteOffset?: number
  lastSyncedInode?: string
  lastSyncedMtimeMs?: number
  lastSyncedFileSize?: number
}

interface ScopedIngestChannel {
  workspaceTeamId: number
  workspaceJotmoId?: string
  workspaceName?: string
  isPersonalWorkspace?: boolean
  sourceId: string
  ingestToken: string
  ingestOwnerUserId: number
  ingestEnvironment: ArkmeEnvironment
  ingestApiOrigin: string
}

interface PersistedAccountDispatchRecord {
  enabled: boolean
  botRef?: string
  botName?: string
  workspaceTeamId?: number
  workspaceJotmoId?: string
  workspaceName?: string
  isPersonalWorkspace?: boolean
  sourceId?: string
  ingestToken?: string
  ingestOwnerUserId?: number
  ingestEnvironment?: ArkmeEnvironment
  ingestApiOrigin?: string
  dispatchedConversations?: AllowlistedConversationSyncCursor[]
  welcomeSent?: boolean
  lastDispatchedAt?: number
  lastConversationId?: string
  lastDeepLink?: string
}

interface PersistedDispatchStateFile {
  version: 1
  accounts: Record<string, PersistedAccountDispatchRecord>
}

interface DispatchedReceiptCacheEntry {
  conversationId: string
  miniAppDeepLink: string
  ticketUid: string
  taskId: string
  title: string
  createdAt: number
}

interface TeamBindConversationResponse {
  team_id?: number
  team_jotmo_id?: string
  team_name?: string
  is_personal_workspace?: boolean
  ticket_uid?: string
  ticket_code?: string
  task_id?: string
  conversation_id?: string
  device_name?: string
  visibility?: string
  sync_state?: string
  miniapp_deep_link?: string
}

interface TeamPersonalProvisionResponse {
  team_id?: number
  team_jotmo_id?: string
  team_name?: string
  is_personal_workspace?: boolean
  token?: string
  web_origin?: string
  source?: {
    source_id?: string
    device_name?: string
  }
}

export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  on(event: 'open', listener: () => void): this
  on(event: 'message', listener: (data: WebSocket.RawData) => void): this
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this
  on(event: 'error', listener: (err: Error) => void): this
}

export interface AntigravityRemoteServicePort {
  currentAccountScope(): Promise<{ scope: string; userId: number } | undefined>
  resolveAccessToken(): Promise<string>
  listBots(options?: { signal?: AbortSignal }): Promise<ArkmeBotList>
  createBot(input: ArkmeBotCreateInput, options?: { signal?: AbortSignal }): Promise<ArkmeBotCreateResult>
  manageBotProfile(botRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeBotManageProfile>
  revealManagedBotToken(botRef: string, options?: { signal?: AbortSignal }): Promise<{ token: string }>
  openBotPrivateChat?(botRef: string, signal?: AbortSignal): Promise<void>
  sendUserMessageToBot?(botRef: string, content: string, signal?: AbortSignal): Promise<void>
}

export interface AntigravityRemoteDispatchOptions {
  readonly environment: ArkmeEnvironment
  readonly stateDirectory: string
  readonly teamBaseUrl: string
  readonly allowNonLoopback?: boolean
  readonly initiallyYieldedToPeer?: boolean
  readonly homeDir?: string
  readonly platform?: NodeJS.Platform
  readonly hostname?: () => string
  readonly service: AntigravityRemoteServicePort
  readonly fetchImpl?: typeof fetch
  readonly isPidAlive?: (pid: number) => boolean
  readonly createWebSocket?: (url: string) => WebSocketLike
  readonly triggerCollectorSync?: (homeDir: string, conversationId?: string) => void
  readonly queryPeerStatus?: (expectedAccountScope: string, signal?: AbortSignal) => Promise<AntigravityRemoteDispatchStatus | undefined>
  readonly logger?: {
    info?(msg: string, ...args: unknown[]): void
    warn?(msg: string, ...args: unknown[]): void
  }
}

const HEARTBEAT_INTERVAL_MS = 20_000
const ALLOWLIST_SYNC_INTERVAL_MS = 6_000
const TRANSCRIPT_STREAM_CHUNK_BYTES = 256 * 1024
const MAX_TRANSCRIPT_LINE_BYTES = 4 * 1024 * 1024
const STREAMING_FIELD_LIMITS = {
  type: 64,
  created_at: 64,
  model: 128,
  content: 8_192,
} as const
type StreamingFieldName = keyof typeof STREAMING_FIELD_LIMITS

/** O(1)-memory streaming extractor for top-level transcript fields on >4 MiB JSONL lines. */
class StreamingStepFieldExtractor {
  private readonly decoder = new StringDecoder('utf8')
  private depth = 0
  private inString = false
  private escaped = false
  private unicodeDigits: string | null = null
  private pendingHighSurrogate: number | null = null
  private phase: 'expect_key' | 'key' | 'expect_colon' | 'expect_value' | 'string_value' | 'skip_string' | 'skip_primitive' | 'expect_comma_or_end' = 'expect_key'
  private keyBuf = ''
  private keyTooLong = false
  private currentKey: StreamingFieldName | null = null
  private valueBuf = ''
  readonly fields: Partial<Record<StreamingFieldName, string>> = {}
  sawRootClose = false
  invalid = false

  feed(chunk: Buffer): void {
    if (this.invalid || chunk.length === 0) return
    this.consumeText(this.decoder.write(chunk))
  }

  finish(): string | undefined {
    if (!this.invalid) this.consumeText(this.decoder.end())
    this.flushHighSurrogate()
    if (this.invalid || !this.sawRootClose || typeof this.fields.type !== 'string') return undefined
    return JSON.stringify(this.fields)
  }

  private flushHighSurrogate(): void {
    if (this.pendingHighSurrogate === null) return
    this.appendDecodedChar(String.fromCharCode(this.pendingHighSurrogate))
    this.pendingHighSurrogate = null
  }

  private appendDecodedChar(ch: string): void {
    if (this.depth !== 1) return
    if (this.phase === 'key') {
      if (this.keyTooLong) return
      if (this.keyBuf.length + ch.length > 32) {
        this.keyTooLong = true
        this.keyBuf = ''
      } else {
        this.keyBuf += ch
      }
      return
    }
    if (this.phase !== 'string_value' || this.currentKey === null) return
    const limit = STREAMING_FIELD_LIMITS[this.currentKey]
    if (this.valueBuf.length >= limit) return
    if (this.currentKey === 'content' && this.valueBuf.length === 0 && /^\s+$/.test(ch)) return
    const remaining = limit - this.valueBuf.length
    this.valueBuf += ch.length > remaining ? ch.slice(0, remaining) : ch
  }

  private consumeText(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      if (this.invalid) return
      const ch = text[i]!
      if (this.inString) {
        if (this.unicodeDigits !== null) {
          this.unicodeDigits += ch
          if (this.unicodeDigits.length === 4) {
            const codeUnit = Number.parseInt(this.unicodeDigits, 16)
            if (Number.isNaN(codeUnit)) { this.invalid = true; return }
            this.unicodeDigits = null
            if (this.pendingHighSurrogate !== null) {
              if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
                const combined = 0x10000 + ((this.pendingHighSurrogate - 0xd800) << 10) + (codeUnit - 0xdc00)
                this.pendingHighSurrogate = null
                this.appendDecodedChar(String.fromCodePoint(combined))
              } else {
                this.flushHighSurrogate()
                if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) this.pendingHighSurrogate = codeUnit
                else this.appendDecodedChar(String.fromCharCode(codeUnit))
              }
            } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
              this.pendingHighSurrogate = codeUnit
            } else {
              this.appendDecodedChar(String.fromCharCode(codeUnit))
            }
          }
          continue
        }
        if (this.escaped) {
          this.escaped = false
          this.flushHighSurrogate()
          switch (ch) {
            case '"': this.appendDecodedChar('"'); break
            case '\\': this.appendDecodedChar('\\'); break
            case '/': this.appendDecodedChar('/'); break
            case 'b': this.appendDecodedChar('\b'); break
            case 'f': this.appendDecodedChar('\f'); break
            case 'n': this.appendDecodedChar('\n'); break
            case 'r': this.appendDecodedChar('\r'); break
            case 't': this.appendDecodedChar('\t'); break
            case 'u': this.unicodeDigits = ''; break
            default: this.invalid = true; return
          }
          continue
        }
        if (ch === '\\') {
          this.escaped = true
          continue
        }
        this.flushHighSurrogate()
        if (ch === '"') {
          this.inString = false
          if (this.depth === 1 && this.phase === 'key') {
            this.currentKey = !this.keyTooLong && Object.prototype.hasOwnProperty.call(STREAMING_FIELD_LIMITS, this.keyBuf)
              ? (this.keyBuf as StreamingFieldName)
              : null
            this.keyBuf = ''
            this.keyTooLong = false
            this.phase = 'expect_colon'
          } else if (this.depth === 1 && this.phase === 'string_value') {
            if (this.currentKey !== null) this.fields[this.currentKey] = this.valueBuf
            this.currentKey = null
            this.valueBuf = ''
            this.phase = 'expect_comma_or_end'
          } else if (this.depth === 1 && this.phase === 'skip_string') {
            this.currentKey = null
            this.phase = 'expect_comma_or_end'
          }
          continue
        }
        this.appendDecodedChar(ch)
        continue
      }

      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue
      if (this.depth === 0) {
        if (this.sawRootClose || ch !== '{') { this.invalid = true; return }
        this.depth = 1
        this.phase = 'expect_key'
        continue
      }
      if (this.depth >= 2) {
        if (ch === '"') this.inString = true
        else if (ch === '{' || ch === '[') this.depth += 1
        else if (ch === '}' || ch === ']') this.depth -= 1
        continue
      }
      // depth === 1
      switch (this.phase) {
        case 'expect_key':
          if (ch === '"') { this.inString = true; this.phase = 'key'; this.keyBuf = ''; this.keyTooLong = false }
          else if (ch === '}') { this.depth = 0; this.sawRootClose = true }
          else { this.invalid = true }
          break
        case 'expect_colon':
          if (ch === ':') this.phase = 'expect_value'
          else this.invalid = true
          break
        case 'expect_value':
          if (ch === '"') {
            this.inString = true
            if (this.currentKey !== null) { this.phase = 'string_value'; this.valueBuf = '' }
            else { this.phase = 'skip_string' }
          } else if (ch === '{' || ch === '[') {
            this.currentKey = null
            this.depth = 2
            this.phase = 'expect_comma_or_end'
          } else {
            this.currentKey = null
            this.phase = 'skip_primitive'
          }
          break
        case 'skip_primitive':
          if (ch === ',') this.phase = 'expect_key'
          else if (ch === '}') { this.depth = 0; this.sawRootClose = true }
          break
        case 'expect_comma_or_end':
          if (ch === ',') this.phase = 'expect_key'
          else if (ch === '}') { this.depth = 0; this.sawRootClose = true }
          else { this.invalid = true }
          break
      }
    }
  }
}
const RECONNECT_BASE_MS = 2_000
const RECONNECT_MAX_MS = 30_000
const MAX_IDEMPOTENCY_ENTRIES = 128
const MAX_ALLOWLISTED_CONVERSATIONS = 32
const PREBOUND_TEST_TTL_MS = 5 * 60_000
const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{4,128}$/
const VALID_BRIDGE_STATES = new Set<AntigravityRemoteBridgeState>([
  'disabled',
  'connecting',
  'online',
  'antigravity-not-running',
  'kicked',
  'error',
])

function isValidPeerRemoteStatus(value: unknown): value is AntigravityRemoteDispatchStatus {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.supported === 'boolean'
    && typeof candidate.enabled === 'boolean'
    && typeof candidate.bridgeState === 'string'
    && VALID_BRIDGE_STATES.has(candidate.bridgeState as AntigravityRemoteBridgeState)
    && typeof candidate.deviceName === 'string'
    && typeof candidate.antigravityInstalled === 'boolean'
    && typeof candidate.antigravityRunning === 'boolean'
    && typeof candidate.collectorConfigured === 'boolean'
    && typeof candidate.collectorRunning === 'boolean'
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

export function sanitizeRemoteDeviceLabel(rawHost: string): string {
  let cleaned = rawHost.trim()
  for (const suffix of ['.localdomain', '.local', '.lan', '.home', '.internal']) {
    if (cleaned.toLowerCase().endsWith(suffix) && cleaned.length > suffix.length) {
      cleaned = cleaned.slice(0, -suffix.length).trim()
      break
    }
  }
  cleaned = cleaned.replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned || ['localhost', 'unknown', '(none)'].includes(cleaned.toLowerCase())) {
    return '我的 Mac'
  }
  return [...cleaned].slice(0, 32).join('')
}

function clampPromptTitle(promptText: string): string {
  const firstLine = promptText
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.length > 0) ?? '即我手机远程开工任务'
  const stripped = firstLine.replace(/^(?:开工|远程开工|帮我|请)\s*[:：]?\s*/u, '').trim() || firstLine
  const chars = [...stripped]
  return chars.length > 56 ? `${chars.slice(0, 56).join('')}…` : stripped
}

function writeJsonAtomic0600(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmpPath, 0o600)
  } catch {
    // Windows filesystems ignore POSIX mode bits.
  }
  renameSync(tmpPath, filePath)
}

function defaultTriggerCollectorSync(_homeDir: string, _conversationId?: string): void {
  // Built-in scoped allowlist syncer uploads turns exclusively for dispatched conversationIds;
  // we intentionally never spawn global ~/.arkme-agent-sync/collector.py.
}

export class AntigravityRemoteDispatchController {
  private readonly homeDir: string
  private readonly platform: NodeJS.Platform
  private readonly stateFilePath: string
  private readonly fetchImpl: typeof fetch
  private readonly isPidAlive: (pid: number) => boolean
  private readonly createWebSocket: (url: string) => WebSocketLike
  private readonly triggerCollectorSync: (homeDir: string, conversationId?: string) => void
  private readonly getHostname: () => string

  private activeScope: string | undefined
  private activeBot: ArkmeBotSummary | undefined
  private ws: WebSocketLike | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private allowlistSyncTimer: ReturnType<typeof setInterval> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempts = 0
  private bridgeState: AntigravityRemoteBridgeState = 'disabled'
  private lifecycleEpoch = 0
  private reconcileFlight: Promise<void> | undefined
  private reconcilePending = false
  private scopeAbortController = new AbortController()
  private yieldedToPeer: boolean
  private peerStatusQuery: ((expectedAccountScope: string, signal?: AbortSignal) => Promise<AntigravityRemoteDispatchStatus | undefined>) | undefined
  private disposed = false
  private syncInFlightByScope = new Map<string, Promise<void>>()
  private readonly lastErrorByScope = new Map<string, string>()
  private readonly dispatchCache = new Map<string, DispatchedReceiptCacheEntry>()
  private readonly pendingLocalConversations = new Map<string, { conversationId: string; title: string }>()
  private readonly inFlightDispatches = new Map<string, Promise<DispatchedReceiptCacheEntry>>()
  private readonly preboundTestReceipts = new Map<string, { scope: string; receipt: DispatchedReceiptCacheEntry; expiresAt: number }>()

  constructor(private readonly options: AntigravityRemoteDispatchOptions) {
    this.homeDir = options.homeDir ?? os.homedir()
    this.platform = options.platform ?? process.platform
    this.stateFilePath = path.join(options.stateDirectory, 'antigravity-remote-dispatch.json')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.isPidAlive = options.isPidAlive ?? defaultIsPidAlive
    this.createWebSocket = options.createWebSocket ?? (url => new WebSocket(url) as unknown as WebSocketLike)
    this.triggerCollectorSync = options.triggerCollectorSync ?? defaultTriggerCollectorSync
    this.getHostname = options.hostname ?? (() => os.hostname())
    this.yieldedToPeer = options.initiallyYieldedToPeer === true
    this.peerStatusQuery = options.queryPeerStatus
  }

  setPeerStatusQuery(
    query: ((expectedAccountScope: string, signal?: AbortSignal) => Promise<AntigravityRemoteDispatchStatus | undefined>) | undefined,
  ): void {
    this.peerStatusQuery = query
  }

  isYieldedToPeer(): boolean {
    return this.yieldedToPeer
  }

  setYieldedToPeer(yielded: boolean): void {
    if (this.yieldedToPeer === yielded) return
    this.yieldedToPeer = yielded
    if (yielded) {
      this.lifecycleEpoch += 1
      this.rotateScopeAbortSignal()
      this.closeActiveSocket()
      this.bridgeState = 'disabled'
      return
    }
    if (!this.disposed && !this.options.allowNonLoopback) {
      void this.reconcileActiveAccount().catch(() => undefined)
    }
  }

  private readStateFile(): PersistedDispatchStateFile {
    try {
      if (!existsSync(this.stateFilePath)) return { version: 1, accounts: {} }
      const parsed = JSON.parse(readFileSync(this.stateFilePath, 'utf8')) as Partial<PersistedDispatchStateFile>
      if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
        return { version: 1, accounts: { ...parsed.accounts } }
      }
    } catch {
      // Corrupt state degrades safely to disabled without crashing Host.
    }
    return { version: 1, accounts: {} }
  }

  private readAccountRecord(scope: string): PersistedAccountDispatchRecord {
    return this.readStateFile().accounts[scope] ?? { enabled: false }
  }

  private updateAccountRecord(
    scope: string,
    updater: (prev: PersistedAccountDispatchRecord) => PersistedAccountDispatchRecord,
  ): PersistedAccountDispatchRecord {
    const current = this.readStateFile()
    const next = updater(current.accounts[scope] ?? { enabled: false })
    current.accounts[scope] = next
    writeJsonAtomic0600(this.stateFilePath, current)
    return next
  }

  private deviceName(): string {
    return sanitizeRemoteDeviceLabel(this.getHostname())
  }

  private hasAntigravityAppInstalled(): boolean {
    if (this.platform === 'darwin') {
      return existsSync('/Applications/Antigravity.app')
        || existsSync(path.join(this.homeDir, 'Applications', 'Antigravity.app'))
    }
    if (this.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA ?? path.join(this.homeDir, 'AppData', 'Local')
      return existsSync(path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'))
    }
    return existsSync(path.join(this.homeDir, '.gemini', 'antigravity', 'daemon'))
  }

  discoverCandidateHubs(): LocalAntigravityHubEndpoint[] {
    const daemonDir = path.join(this.homeDir, '.gemini', 'antigravity', 'daemon')
    if (!existsSync(daemonDir)) return []
    let entries: Array<{ file: string; mtimeMs: number }> = []
    try {
      entries = readdirSync(daemonDir)
        .filter(name => /^hub_\d+\.json$/.test(name))
        .map(name => {
          const full = path.join(daemonDir, name)
          let mtimeMs = 0
          try { mtimeMs = statSync(full).mtimeMs } catch { /* ignore */ }
          return { file: full, mtimeMs }
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
    } catch {
      return []
    }

    const out: LocalAntigravityHubEndpoint[] = []
    for (const entry of entries) {
      try {
        const raw = JSON.parse(readFileSync(entry.file, 'utf8')) as Record<string, unknown>
        const pid = typeof raw.pid === 'number' ? raw.pid : Number(raw.pid)
        const httpPort = typeof raw.httpPort === 'number' ? raw.httpPort : Number(raw.httpPort)
        const csrfToken = typeof raw.csrfToken === 'string' ? raw.csrfToken.trim() : ''
        const lsVersion = typeof raw.lsVersion === 'string' && raw.lsVersion.trim() !== ''
          ? raw.lsVersion.trim()
          : undefined
        if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535 || csrfToken === '') continue
        if (!this.isPidAlive(pid)) continue
        out.push({
          pid,
          httpPort,
          csrfToken,
          ...(lsVersion === undefined ? {} : { lsVersion }),
        })
      } catch {
        continue
      }
    }
    return out
  }

  async probeLiveAntigravityHub(signal?: AbortSignal): Promise<LocalAntigravityHubEndpoint | undefined> {
    const candidates = this.discoverCandidateHubs()
    for (const hub of candidates) {
      try {
        const probeSignal = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(2_500)])
          : AbortSignal.timeout(2_500)
        const resp = await this.fetchImpl(
          `http://127.0.0.1:${String(hub.httpPort)}/product.v1.ConversationService/ListConversations`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': hub.csrfToken,
            },
            body: JSON.stringify({ pageSize: 1, includeArchived: false }),
            signal: probeSignal,
          },
        )
        try {
          if (resp.ok) return hub
        } finally {
          await resp.body?.cancel().catch(() => undefined)
        }
      } catch {
        continue
      }
    }
    return undefined
  }

  private normalizedTeamBaseUrl(): string {
    return this.options.teamBaseUrl.trim().replace(/\/+$/, '')
  }

  private extractVerifiedScopedIngest(
    saved: PersistedAccountDispatchRecord,
    expectedUserId: number,
  ): ScopedIngestChannel | undefined {
    const apiOrigin = this.normalizedTeamBaseUrl()
    if (
      !apiOrigin
      || saved.ingestOwnerUserId !== expectedUserId
      || saved.ingestEnvironment !== this.options.environment
      || saved.ingestApiOrigin !== apiOrigin
      || typeof saved.workspaceTeamId !== 'number'
      || !Number.isSafeInteger(saved.workspaceTeamId)
      || saved.workspaceTeamId <= 0
      || typeof saved.sourceId !== 'string'
      || saved.sourceId.trim() === ''
      || typeof saved.ingestToken !== 'string'
      || saved.ingestToken.trim() === ''
    ) {
      return undefined
    }
    return {
      workspaceTeamId: saved.workspaceTeamId,
      ...(saved.workspaceJotmoId ? { workspaceJotmoId: saved.workspaceJotmoId } : {}),
      ...(saved.workspaceName ? { workspaceName: saved.workspaceName } : {}),
      ...(saved.isPersonalWorkspace !== undefined ? { isPersonalWorkspace: saved.isPersonalWorkspace } : {}),
      sourceId: saved.sourceId.trim(),
      ingestToken: saved.ingestToken.trim(),
      ingestOwnerUserId: expectedUserId,
      ingestEnvironment: this.options.environment,
      ingestApiOrigin: apiOrigin,
    }
  }

  private rotateScopeAbortSignal(): AbortSignal {
    this.scopeAbortController.abort()
    this.scopeAbortController = new AbortController()
    return this.scopeAbortController.signal
  }

  private combineSignals(callerSignal?: AbortSignal, scopedSignal?: AbortSignal): AbortSignal | undefined {
    if (callerSignal && scopedSignal) return AbortSignal.any([callerSignal, scopedSignal])
    return callerSignal ?? scopedSignal
  }

  private assertEpochActive(expectedEpoch: number): void {
    if (this.disposed || this.lifecycleEpoch !== expectedEpoch) {
      throw new ArkmePluginError('external-ai-operation-superseded', '当前远程开工连接状态已变更', true, 409)
    }
  }

  private async requireMatchingAccount(expectedAccountScope: string, expectedUserId?: number): Promise<{ scope: string; userId: number }> {
    if (this.options.allowNonLoopback) {
      throw new ArkmePluginError('external-ai-local-only', '云端网页版不支持开启本机 Antigravity 远程开工', false, 403)
    }
    const current = await this.options.service.currentAccountScope()
    if (!current) {
      throw new ArkmePluginError('external-ai-login-required', '登录已失效，请重新登录即我后再试', false, 401)
    }
    if (expectedAccountScope.trim() !== '' && current.scope !== expectedAccountScope.trim()) {
      throw new ArkmePluginError('external-ai-account-changed', '当前登录账号已切换，请重新打开连接外部 AI 面板', false, 409)
    }
    if (expectedUserId !== undefined && current.userId !== expectedUserId) {
      throw new ArkmePluginError('external-ai-account-changed', '当前登录账号身份已切换，请重新打开连接外部 AI 面板', false, 409)
    }
    return current
  }

  private async resolveScopedAccessToken(expectedAccount: { scope: string; userId: number }): Promise<string> {
    await this.requireMatchingAccount(expectedAccount.scope, expectedAccount.userId)
    const accessToken = await this.options.service.resolveAccessToken()
    await this.requireMatchingAccount(expectedAccount.scope, expectedAccount.userId)
    return accessToken
  }

  private async teamPost<T>(
    expectedAccount: { scope: string; userId: number },
    pathname: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const baseUrl = this.options.teamBaseUrl.trim().replace(/\/+$/, '')
    if (!baseUrl) {
      throw new ArkmePluginError('team-service-unavailable', '团队与远程工作台服务地址未配置', false, 503)
    }
    const accessToken = await this.resolveScopedAccessToken(expectedAccount)
    const resp = await this.fetchImpl(`${baseUrl}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    })
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('team-agent-http-error', `远程工作台请求失败 (HTTP ${String(resp.status)})`, resp.status >= 500, resp.status)
    }
    let envelope: { code?: number; msg?: string; data?: unknown }
    try {
      envelope = (await resp.json()) as { code?: number; msg?: string; data?: unknown }
    } catch (error) {
      await resp.body?.cancel().catch(() => undefined)
      throw error
    }
    await this.requireMatchingAccount(expectedAccount.scope, expectedAccount.userId)
    if (envelope.code !== 200 || envelope.data === undefined || envelope.data === null) {
      const errCode = typeof (envelope.data as Record<string, unknown> | undefined)?.error_code === 'string'
        ? String((envelope.data as Record<string, unknown>).error_code)
        : (envelope.msg ?? 'INVALID_PARAMETER')
      throw new ArkmePluginError('team-agent-rejected', `远程工作台操作未通过 (${errCode})`, false, 400)
    }
    return envelope.data as T
  }

  private async ensureScopedIngestChannel(
    account: { scope: string; userId: number },
    expectedEpoch: number,
    deviceName: string,
    signal?: AbortSignal,
  ): Promise<ScopedIngestChannel> {
    this.assertEpochActive(expectedEpoch)
    await this.requireMatchingAccount(account.scope, account.userId)
    const saved = this.readAccountRecord(account.scope)
    const existing = this.extractVerifiedScopedIngest(saved, account.userId)
    if (existing) {
      return existing
    }

    const apiOrigin = this.normalizedTeamBaseUrl()
    if (!apiOrigin) {
      throw new ArkmePluginError('team-service-unavailable', '团队与远程工作台服务地址未配置', false, 503)
    }

    const provisioned = await this.teamPost<TeamPersonalProvisionResponse>(
      account,
      '/api/v1/team-agent/personal/provision',
      {
        device_name: deviceName,
        platform: this.platform,
        issue_ingest_token: true,
      },
      signal,
    )
    this.assertEpochActive(expectedEpoch)
    await this.requireMatchingAccount(account.scope, account.userId)

    const workspaceTeamId = typeof provisioned.team_id === 'number' && Number.isSafeInteger(provisioned.team_id) && provisioned.team_id > 0
      ? provisioned.team_id
      : 0
    const sourceId = typeof provisioned.source?.source_id === 'string' ? provisioned.source.source_id.trim() : ''
    const ingestToken = typeof provisioned.token === 'string' ? provisioned.token.trim() : ''
    if (!workspaceTeamId || !sourceId || !ingestToken) {
      throw new ArkmePluginError('team-provision-incomplete', '服务端未返回完整的个人远程开工通道凭据', true, 502)
    }

    const channel: ScopedIngestChannel = {
      workspaceTeamId,
      ...(typeof provisioned.team_jotmo_id === 'string' ? { workspaceJotmoId: provisioned.team_jotmo_id } : {}),
      ...(typeof provisioned.team_name === 'string' ? { workspaceName: provisioned.team_name } : {}),
      ...(typeof provisioned.is_personal_workspace === 'boolean' ? { isPersonalWorkspace: provisioned.is_personal_workspace } : {}),
      sourceId,
      ingestToken,
      ingestOwnerUserId: account.userId,
      ingestEnvironment: this.options.environment,
      ingestApiOrigin: apiOrigin,
    }

    this.updateAccountRecord(account.scope, prev => ({
      ...prev,
      workspaceTeamId: channel.workspaceTeamId,
      ...(channel.workspaceJotmoId ? { workspaceJotmoId: channel.workspaceJotmoId } : {}),
      ...(channel.workspaceName ? { workspaceName: channel.workspaceName } : {}),
      ...(channel.isPersonalWorkspace !== undefined ? { isPersonalWorkspace: channel.isPersonalWorkspace } : {}),
      sourceId: channel.sourceId,
      ingestToken: channel.ingestToken,
      ingestOwnerUserId: channel.ingestOwnerUserId,
      ingestEnvironment: channel.ingestEnvironment,
      ingestApiOrigin: channel.ingestApiOrigin,
    }))
    return channel
  }

  private async postScopedIngestEvents(
    channel: ScopedIngestChannel,
    events: Array<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (events.length === 0) return true
    try {
      const resp = await this.fetchImpl(`${channel.ingestApiOrigin}/api/public/v1/team-agent/ingest/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channel.ingestToken}`,
        },
        body: JSON.stringify({
          platform: this.platform,
          collector_version: 'arkme-remote-dispatch-1.0',
          agent_types: ['antigravity'],
          events,
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
      })
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => undefined)
        return false
      }
      const env = (await resp.json().catch(() => undefined)) as { code?: number } | undefined
      return env?.code === 200
    } catch {
      return false
    }
  }

  private async readTranscriptIncrement(
    transcriptPath: string,
    cursor: AllowlistedConversationSyncCursor,
    signal?: AbortSignal,
  ): Promise<{
    unchanged: boolean
    lines: string[]
    nextByteOffset: number
    nextLineCount: number
    fileSize: number
    mtimeMs: number
    inode: string
  } | undefined> {
    let quickStat: Awaited<ReturnType<typeof fsStat>>
    try {
      quickStat = await fsStat(transcriptPath)
    } catch {
      return undefined
    }
    if (!quickStat.isFile()) return undefined
    const quickInode = quickStat.ino > 0 ? `${quickStat.dev}:${quickStat.ino}` : ''
    const hasCursorOffset = cursor.lastSyncedByteOffset !== undefined
      && Number.isFinite(cursor.lastSyncedByteOffset)
      && cursor.lastSyncedByteOffset >= 0
    const quickInodeChanged = quickInode !== ''
      && cursor.lastSyncedInode !== undefined
      && cursor.lastSyncedInode !== ''
      && cursor.lastSyncedInode !== quickInode
    const quickTruncated = hasCursorOffset && quickStat.size < cursor.lastSyncedByteOffset!
    if (
      hasCursorOffset
      && !quickInodeChanged
      && !quickTruncated
      && cursor.lastSyncedFileSize === quickStat.size
      && cursor.lastSyncedMtimeMs === quickStat.mtimeMs
      && (!quickInode || cursor.lastSyncedInode === quickInode)
    ) {
      return {
        unchanged: true,
        lines: [],
        nextByteOffset: cursor.lastSyncedByteOffset!,
        nextLineCount: cursor.lastSyncedLineCount,
        fileSize: quickStat.size,
        mtimeMs: quickStat.mtimeMs,
        inode: quickInode,
      }
    }

    const handle = await fsOpen(transcriptPath, 'r')
    try {
      // Read identity from the opened fd so stat/open rotation cannot mix two files.
      const info = await handle.stat()
      if (!info.isFile()) return undefined
      const inode = info.ino > 0 ? `${info.dev}:${info.ino}` : ''
      const hasByteCursor = hasCursorOffset
      const inodeChanged = inode !== ''
        && cursor.lastSyncedInode !== undefined
        && cursor.lastSyncedInode !== ''
        && cursor.lastSyncedInode !== inode
      const truncated = hasByteCursor && info.size < cursor.lastSyncedByteOffset!
      const fileReplaced = !hasByteCursor || inodeChanged || truncated

      if (
        !fileReplaced
        && cursor.lastSyncedFileSize === info.size
        && cursor.lastSyncedMtimeMs === info.mtimeMs
        && (!inode || cursor.lastSyncedInode === inode)
      ) {
        return {
          unchanged: true,
          lines: [],
          nextByteOffset: cursor.lastSyncedByteOffset!,
          nextLineCount: cursor.lastSyncedLineCount,
          fileSize: info.size,
          mtimeMs: info.mtimeMs,
          inode,
        }
      }

      const startOffset = fileReplaced ? 0 : cursor.lastSyncedByteOffset!
      if (info.size === startOffset) {
        return {
          unchanged: !fileReplaced,
          lines: [],
          nextByteOffset: startOffset,
          nextLineCount: fileReplaced ? 0 : cursor.lastSyncedLineCount,
          fileSize: info.size,
          mtimeMs: info.mtimeMs,
          inode,
        }
      }

      const legacySkip = !hasByteCursor && cursor.lastSyncedLineCount > 0 ? cursor.lastSyncedLineCount : 0
      const chunk = Buffer.allocUnsafe(TRANSCRIPT_STREAM_CHUNK_BYTES)
      let readPos = startOffset
      let lineStartOffset = startOffset
      let pendingChunks: Buffer[] = []
      let pendingBytes = 0
      let oversizedExtractor: StreamingStepFieldExtractor | undefined
      let skippedLegacyLines = 0
      let lineCount = !hasByteCursor ? 0 : (fileReplaced ? 0 : cursor.lastSyncedLineCount)
      const lines: string[] = []

      const beginOversized = (tail?: Buffer): void => {
        this.options.logger?.warn?.(`[antigravity-remote] 流式提取超长 transcript 行 (> ${MAX_TRANSCRIPT_LINE_BYTES} bytes): ${transcriptPath}`)
        const extractor = new StreamingStepFieldExtractor()
        for (const prev of pendingChunks) extractor.feed(prev)
        pendingChunks = []
        pendingBytes = 0
        if (tail && tail.length > 0) extractor.feed(tail)
        oversizedExtractor = extractor
      }

      const consumeCompleteLine = (segment: Buffer): void => {
        let trimmed = ''
        if (oversizedExtractor) {
          oversizedExtractor.feed(segment)
          const extracted = oversizedExtractor.finish()
          oversizedExtractor = undefined
          if (extracted) trimmed = extracted
          else {
            if (skippedLegacyLines < legacySkip) skippedLegacyLines += 1
            else lineCount += 1
            return
          }
        } else {
          const totalBytes = pendingBytes + segment.length
          if (totalBytes > MAX_TRANSCRIPT_LINE_BYTES) {
            beginOversized(segment)
            const extracted = oversizedExtractor!.finish()
            oversizedExtractor = undefined
            if (extracted) trimmed = extracted
            else {
              if (skippedLegacyLines < legacySkip) skippedLegacyLines += 1
              else lineCount += 1
              return
            }
          } else {
            const combined = pendingBytes > 0
              ? (segment.length > 0 ? Buffer.concat([...pendingChunks, segment], totalBytes) : Buffer.concat(pendingChunks, pendingBytes))
              : segment
            trimmed = combined.toString('utf8').trim()
          }
        }
        if (!trimmed) return
        if (skippedLegacyLines < legacySkip) {
          skippedLegacyLines += 1
          lineCount += 1
          return
        }
        lines.push(trimmed)
        lineCount += 1
      }

      while (true) {
        if (this.disposed || signal?.aborted) return undefined
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, readPos)
        if (bytesRead === 0) break
        const chunkStartOffset = readPos
        readPos += bytesRead
        const view = chunk.subarray(0, bytesRead)
        let scanPos = 0
        while (scanPos < view.length) {
          const nl = view.indexOf(0x0a, scanPos)
          if (nl === -1) {
            const tail = view.subarray(scanPos)
            if (oversizedExtractor) {
              oversizedExtractor.feed(tail)
            } else if (pendingBytes + tail.length > MAX_TRANSCRIPT_LINE_BYTES) {
              beginOversized(tail)
            } else if (tail.length > 0) {
              pendingChunks.push(Buffer.from(tail))
              pendingBytes += tail.length
            }
            break
          }
          consumeCompleteLine(view.subarray(scanPos, nl))
          pendingChunks = []
          pendingBytes = 0
          lineStartOffset = chunkStartOffset + nl + 1
          scanPos = nl + 1
        }
      }

      // Hold offset at lineStartOffset while an oversized or partial line still awaits '\n'.
      let nextByteOffset = lineStartOffset
      if (oversizedExtractor) {
        const extracted = oversizedExtractor.finish()
        oversizedExtractor = undefined
        if (extracted && skippedLegacyLines >= legacySkip) {
          lines.push(extracted)
          lineCount += 1
          nextByteOffset = readPos
        }
      } else if (pendingBytes > 0 && skippedLegacyLines >= legacySkip) {
        const trailingText = Buffer.concat(pendingChunks, pendingBytes).toString('utf8').trim()
        if (trailingText.endsWith('}') && !trailingText.includes('\uFFFD')) {
          try {
            JSON.parse(trailingText)
            lines.push(trailingText)
            lineCount += 1
            nextByteOffset = readPos
          } catch {
            // Incomplete trailing JSON line; retry on the next poll once flushed.
          }
        }
      }
      // Never commit a byte cursor before the legacy line count has been fully skipped.
      if (skippedLegacyLines < legacySkip) return undefined
      return {
        unchanged: false,
        lines,
        nextByteOffset,
        nextLineCount: lineCount,
        fileSize: info.size,
        mtimeMs: info.mtimeMs,
        inode,
      }
    } finally {
      await handle.close()
    }
  }

  private cursorsMatchStart(a: AllowlistedConversationSyncCursor, b: AllowlistedConversationSyncCursor): boolean {
    return a.lastSyncedLineCount === b.lastSyncedLineCount
      && a.lastSyncedByteOffset === b.lastSyncedByteOffset
      && a.lastSyncedInode === b.lastSyncedInode
      && a.nextSeq === b.nextSeq
  }

  async syncAllowlistedConversations(scope: string, signal?: AbortSignal): Promise<void> {
    if (this.disposed || this.yieldedToPeer || this.options.allowNonLoopback || signal?.aborted) return
    const existingFlight = this.syncInFlightByScope.get(scope)
    if (existingFlight) return await existingFlight

    const run = (async () => {
      const currentAccount = await this.options.service.currentAccountScope().catch(() => undefined)
      if (!currentAccount || currentAccount.scope !== scope || this.disposed || signal?.aborted) return
      const saved = this.readAccountRecord(scope)
      const channel = this.extractVerifiedScopedIngest(saved, currentAccount.userId)
      if (!channel) return
      const allowlist = (saved.dispatchedConversations ?? []).filter(
        item => SAFE_CONVERSATION_ID_RE.test(item.conversationId) && path.basename(item.conversationId) === item.conversationId,
      )
      if (allowlist.length === 0) return

      const brainRoot = path.resolve(this.homeDir, '.gemini', 'antigravity', 'brain')
      const cursorUpdates = new Map<string, { expected: AllowlistedConversationSyncCursor; next: AllowlistedConversationSyncCursor }>()

      for (const cursor of allowlist) {
        if (this.disposed || signal?.aborted) return
        const convDir = path.resolve(brainRoot, cursor.conversationId)
        if (!convDir.startsWith(`${brainRoot}${path.sep}`)) {
          continue
        }
        const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl')
        let increment: Awaited<ReturnType<typeof this.readTranscriptIncrement>>
        try {
          increment = await this.readTranscriptIncrement(transcriptPath, cursor, signal)
        } catch (error) {
          if (this.disposed || signal?.aborted) return
          const code = (error as NodeJS.ErrnoException)?.code
          if (code !== 'ENOENT') {
            this.options.logger?.warn?.(`[antigravity-remote] 读取 transcript 失败 (${cursor.conversationId}): ${String(error)}`)
          }
          continue
        }
        if (this.disposed || signal?.aborted) return
        if (!increment || increment.unchanged) {
          continue
        }
        const nextCursorMeta = {
          lastSyncedByteOffset: increment.nextByteOffset,
          lastSyncedLineCount: increment.nextLineCount,
          lastSyncedFileSize: increment.fileSize,
          lastSyncedMtimeMs: increment.mtimeMs,
          ...(increment.inode ? { lastSyncedInode: increment.inode } : {}),
        }
        if (increment.lines.length === 0) {
          cursorUpdates.set(cursor.conversationId, { expected: cursor, next: { ...cursor, ...nextCursorMeta } })
          continue
        }

        const newLines = increment.lines
        let seq = Math.max(2, cursor.nextSeq || 2)
        const events: Array<Record<string, unknown>> = []
        let toolCallCount = 0
        let latestReply = ''
        let latestModel = ''
        for (const line of newLines) {
          try {
            const step = JSON.parse(line) as Record<string, unknown>
            const stepType = typeof step.type === 'string' ? step.type : ''
            const content = typeof step.content === 'string' ? step.content.trim() : ''
            const createdMs = typeof step.created_at === 'string' && !Number.isNaN(Date.parse(step.created_at))
              ? Date.parse(step.created_at)
              : Date.now()
            if (typeof step.model === 'string' && step.model.trim() !== '') {
              latestModel = step.model.trim()
            }
            if (stepType === 'USER_INPUT' && content) {
              const cleanedPrompt = content.replace(/^<USER_REQUEST>\s*/i, '').replace(/\s*<\/USER_REQUEST>$/i, '').trim()
              if (cleanedPrompt) {
                events.push({
                  kind: 'turn_start',
                  agent_type: 'antigravity',
                  external_session_id: cursor.conversationId,
                  turn_id: 'turn-0',
                  seq: seq++,
                  at: createdMs,
                  title: cursor.title,
                  prompt_text: cleanedPrompt.slice(0, 4000),
                })
              }
            } else if (stepType === 'PLANNER_RESPONSE') {
              if (content) latestReply = content
              else toolCallCount += 1
            } else if (stepType === 'TOOL_CALL' || stepType === 'GENERIC') {
              toolCallCount += 1
            }
          } catch {
            continue
          }
        }
        if (latestReply || toolCallCount > 0) {
          events.push({
            kind: latestReply ? 'turn_end' : 'turn_heartbeat',
            agent_type: 'antigravity',
            external_session_id: cursor.conversationId,
            turn_id: 'turn-0',
            seq: seq++,
            at: Date.now(),
            title: cursor.title,
            ...(latestModel ? { model_name: latestModel } : {}),
            ...(latestReply ? { reply_text: latestReply.slice(0, 8000) } : {}),
            ...(toolCallCount > 0 ? { tool_call_count: toolCallCount } : {}),
          })
        }

        if (events.length === 0) {
          cursorUpdates.set(cursor.conversationId, { expected: cursor, next: { ...cursor, ...nextCursorMeta, nextSeq: seq } })
          continue
        }

        const posted = await this.postScopedIngestEvents(channel, events, signal)
        if (this.disposed || signal?.aborted) return
        if (posted) {
          cursorUpdates.set(cursor.conversationId, {
            expected: cursor,
            next: {
              ...cursor,
              ...nextCursorMeta,
              nextSeq: seq,
              completed: Boolean(latestReply),
            },
          })
        }
      }

      if (cursorUpdates.size > 0 && !this.disposed && !signal?.aborted) {
        const verifiedAfter = await this.options.service.currentAccountScope().catch(() => undefined)
        if (verifiedAfter && verifiedAfter.scope === scope && !this.disposed && !signal?.aborted) {
          this.updateAccountRecord(scope, prev => {
            const latestList = prev.dispatchedConversations ?? []
            let changed = false
            const merged = latestList.map(item => {
              const update = cursorUpdates.get(item.conversationId)
              if (!update || !this.cursorsMatchStart(item, update.expected)) return item
              changed = true
              return update.next
            })
            return changed ? { ...prev, dispatchedConversations: merged } : prev
          })
        }
      }
    })()

    this.syncInFlightByScope.set(scope, run)
    try {
      await run
    } finally {
      this.syncInFlightByScope.delete(scope)
    }
  }

  private desiredBotName(deviceName: string): string {
    const base = `Antigravity 开工（${deviceName}）`
    return [...base].slice(0, 48).join('')
  }

  private async ensureDedicatedDispatchBot(
    account: { scope: string; userId: number },
    expectedEpoch: number,
    deviceName: string,
    signal?: AbortSignal,
  ): Promise<{ bot: ArkmeBotSummary; token: string; gatewayUrl: string; newlyCreated: boolean }> {
    this.assertEpochActive(expectedEpoch)
    await this.requireMatchingAccount(account.scope, account.userId)
    const saved = this.readAccountRecord(account.scope)
    const botList = await this.options.service.listBots({ ...(signal === undefined ? {} : { signal }) })
    this.assertEpochActive(expectedEpoch)
    await this.requireMatchingAccount(account.scope, account.userId)
    const targetName = this.desiredBotName(deviceName)

    let chosen = saved.botRef
      ? botList.items.find(item => item.botRef === saved.botRef && item.provider === 'openclaw')
      : undefined
    if (!chosen) {
      chosen = botList.items.find(item => item.provider === 'openclaw' && item.name.trim() === targetName)
    }

    let token: string | undefined
    let newlyCreated = false
    if (!chosen) {
      const deterministicRequestUid = createHash('sha256')
        .update(`agy-remote-bot-v1:${account.scope}:${deviceName}`)
        .digest('hex')
        .slice(0, 32)
      const created = await this.options.service.createBot({
        name: targetName,
        provider: 'openclaw',
        description: `从手机或桌面即我发消息，自动在「${deviceName}」启动 Antigravity 新对话并返回直达该对话上下文的小程序深链（默认仅自己可见）。`,
        requestUid: deterministicRequestUid,
      }, { ...(signal === undefined ? {} : { signal }) })
      this.assertEpochActive(expectedEpoch)
      await this.requireMatchingAccount(account.scope, account.userId)
      chosen = created.bot
      token = created.secret.reveal()
      newlyCreated = true
    }

    const targetBot: ArkmeBotSummary = chosen
    const profile = await this.options.service.manageBotProfile(targetBot.botRef, { ...(signal === undefined ? {} : { signal }) })
    this.assertEpochActive(expectedEpoch)
    await this.requireMatchingAccount(account.scope, account.userId)
    const gatewayUrl = (profile.gatewayUrl ?? '').trim()
    if (!gatewayUrl.startsWith('wss://')) {
      throw new ArkmePluginError('bot-gateway-contract-invalid', '开工助手 Gateway 地址无效', false, 502)
    }
    if (!token) {
      token = (await this.options.service.revealManagedBotToken(targetBot.botRef, { ...(signal === undefined ? {} : { signal }) })).token
      this.assertEpochActive(expectedEpoch)
      await this.requireMatchingAccount(account.scope, account.userId)
    }
    if (!token.startsWith('jbot_')) {
      throw new ArkmePluginError('bot-token-contract-invalid', '开工助手连接凭据无效', false, 502)
    }
    return { bot: targetBot, token, gatewayUrl, newlyCreated }
  }

  private clearGatewayTimers(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }
    if (this.allowlistSyncTimer !== undefined) {
      clearInterval(this.allowlistSyncTimer)
      this.allowlistSyncTimer = undefined
    }
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }

  private closeActiveSocket(): void {
    this.clearGatewayTimers()
    const current = this.ws
    this.ws = undefined
    if (current) {
      try { current.close() } catch { /* ignore */ }
    }
  }

  private sendWsEnvelope(socket: WebSocketLike, envelope: Record<string, unknown>): void {
    if (socket.readyState !== 1) return
    try {
      socket.send(JSON.stringify(envelope))
    } catch {
      // Socket close handler triggers reconnect.
    }
  }

  private async createLocalAntigravityConversation(
    promptText: string,
    signal?: AbortSignal,
  ): Promise<{ conversationId: string; title: string; hub: LocalAntigravityHubEndpoint }> {
    const hub = await this.probeLiveAntigravityHub(signal)
    if (!hub) {
      throw new ArkmePluginError(
        'antigravity-not-running',
        `本机「${this.deviceName()}」未检测到运行中的 Antigravity，请先打开 Antigravity.app 后重试`,
        true,
        503,
      )
    }
    const title = clampPromptTitle(promptText)
    const createSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000)
    const resp = await this.fetchImpl(
      `http://127.0.0.1:${String(hub.httpPort)}/product.v1.ConversationService/CreateConversation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': hub.csrfToken,
        },
        body: JSON.stringify({
          title,
          tags: ['jotmo-remote'],
          prompt: [{ text: promptText }],
        }),
        signal: createSignal,
      },
    )
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError(
        'antigravity-create-failed',
        `调用本机 Antigravity 创建对话失败 (HTTP ${String(resp.status)})`,
        resp.status >= 500,
        502,
      )
    }
    let payload: { conversation?: { id?: string } }
    try {
      payload = (await resp.json()) as { conversation?: { id?: string } }
    } catch (error) {
      await resp.body?.cancel().catch(() => undefined)
      throw error
    }
    const conversationId = typeof payload.conversation?.id === 'string' ? payload.conversation.id.trim() : ''
    if (!conversationId) {
      throw new ArkmePluginError('antigravity-create-invalid', '本机 Antigravity 未返回有效的对话 ID', false, 502)
    }
    return { conversationId, title, hub }
  }

  private async executeDispatchAndBind(
    account: { scope: string; userId: number },
    dispatchKey: string,
    promptText: string,
    chatSessionUid?: string,
    signal?: AbortSignal,
  ): Promise<DispatchedReceiptCacheEntry> {
    const cached = this.dispatchCache.get(dispatchKey)
    if (cached) return cached

    const existingFlight = this.inFlightDispatches.get(dispatchKey)
    if (existingFlight) return await existingFlight

    const run = (async (): Promise<DispatchedReceiptCacheEntry> => {
      await this.requireMatchingAccount(account.scope, account.userId)
      const deviceName = this.deviceName()
      const savedBefore = this.readAccountRecord(account.scope)
      const verifiedIngest = this.extractVerifiedScopedIngest(savedBefore, account.userId)
      let created = this.pendingLocalConversations.get(dispatchKey)
      if (!created) {
        const fresh = await this.createLocalAntigravityConversation(promptText, signal)
        created = { conversationId: fresh.conversationId, title: fresh.title }
        if (this.pendingLocalConversations.size >= MAX_IDEMPOTENCY_ENTRIES) {
          const oldestPending = this.pendingLocalConversations.keys().next().value
          if (oldestPending !== undefined) this.pendingLocalConversations.delete(oldestPending)
        }
        this.pendingLocalConversations.set(dispatchKey, created)
      }
      await this.requireMatchingAccount(account.scope, account.userId)
      const bound = await this.teamPost<TeamBindConversationResponse>(
        account,
        '/api/v1/team-agent/conversations/bind',
        {
          ...(verifiedIngest ? { team_id: verifiedIngest.workspaceTeamId, source_id: verifiedIngest.sourceId } : {}),
          conversation_id: created.conversationId,
          agent_type: 'antigravity',
          device_name: deviceName,
          title: created.title,
          visibility: 'owner_only',
          ...(chatSessionUid ? { chat_session_uid: chatSessionUid } : {}),
        },
        signal,
      )
      const miniAppDeepLink = (bound.miniapp_deep_link ?? '').trim()
      const ticketUid = (bound.ticket_uid ?? '').trim()
      const taskId = (bound.task_id ?? '').trim()
      if (!miniAppDeepLink) {
        throw new ArkmePluginError('deeplink-mint-failed', '服务端未返回有效的小程序对话深链', true, 502)
      }
      await this.requireMatchingAccount(account.scope, account.userId)
      this.pendingLocalConversations.delete(dispatchKey)

      const entry: DispatchedReceiptCacheEntry = {
        conversationId: created.conversationId,
        miniAppDeepLink,
        ticketUid,
        taskId,
        title: created.title,
        createdAt: Date.now(),
      }
      this.rememberDispatchedReceipt(dispatchKey, entry)

      this.updateAccountRecord(account.scope, prev => {
        const existingAllowlist = (prev.dispatchedConversations ?? []).filter(
          c => c.conversationId !== created!.conversationId,
        )
        const nextAllowlist = SAFE_CONVERSATION_ID_RE.test(created!.conversationId)
          ? [
            ...existingAllowlist,
            {
              conversationId: created!.conversationId,
              title: created!.title,
              createdAt: entry.createdAt,
              lastSyncedLineCount: 0,
              nextSeq: 2,
            },
          ].slice(-MAX_ALLOWLISTED_CONVERSATIONS)
          : existingAllowlist
        return {
          ...prev,
          ...(typeof bound.team_jotmo_id === 'string' ? { workspaceJotmoId: bound.team_jotmo_id } : {}),
          ...(typeof bound.team_name === 'string' ? { workspaceName: bound.team_name } : {}),
          ...(typeof bound.is_personal_workspace === 'boolean' ? { isPersonalWorkspace: bound.is_personal_workspace } : {}),
          dispatchedConversations: nextAllowlist,
          lastDispatchedAt: entry.createdAt,
          lastConversationId: entry.conversationId,
          lastDeepLink: entry.miniAppDeepLink,
        }
      })

      if (verifiedIngest && SAFE_CONVERSATION_ID_RE.test(created.conversationId)) {
        void this.postScopedIngestEvents(
          verifiedIngest,
          [
            {
              kind: 'turn_start',
              agent_type: 'antigravity',
              external_session_id: created.conversationId,
              turn_id: 'turn-0',
              seq: 1,
              at: entry.createdAt,
              title: created.title,
              prompt_text: promptText.slice(0, 4000),
            },
          ],
          signal,
        ).then(() => this.syncAllowlistedConversations(account.scope, signal)).catch(() => undefined)
      }
      this.triggerCollectorSync(this.homeDir, created.conversationId)
      return entry
    })()

    this.inFlightDispatches.set(dispatchKey, run)
    try {
      return await run
    } finally {
      this.inFlightDispatches.delete(dispatchKey)
    }
  }

  private rememberDispatchedReceipt(dispatchKey: string, entry: DispatchedReceiptCacheEntry): void {
    if (this.dispatchCache.size >= MAX_IDEMPOTENCY_ENTRIES && !this.dispatchCache.has(dispatchKey)) {
      const oldestKey = this.dispatchCache.keys().next().value
      if (oldestKey !== undefined) this.dispatchCache.delete(oldestKey)
    }
    this.dispatchCache.set(dispatchKey, entry)
  }

  private formatDispatchReceiptMessage(deviceName: string, receipt: DispatchedReceiptCacheEntry): string {
    return [
      `🚀 已在「${deviceName}」启动 Antigravity 新对话`,
      `• 任务：${receipt.title}`,
      `• 会话 ID：${receipt.conversationId}`,
      '• 隐私保护：默认仅你本人可见（owner_only）',
      `👉 点击直接进入该对话查看实时上下文：\n${receipt.miniAppDeepLink}`,
    ].join('\n')
  }

  private async handleIncomingGatewayRoute(
    scope: string,
    socket: WebSocketLike,
    requestId: string,
    rawPayload: Record<string, unknown>,
  ): Promise<void> {
    const dispatchOwner = typeof rawPayload.dispatch_owner === 'string' ? rawPayload.dispatch_owner : ''
    const content = typeof rawPayload.content === 'string' ? rawPayload.content.trim() : ''
    const recordUid = typeof rawPayload.record_uid === 'string' ? rawPayload.record_uid.trim() : ''
    const chatSessionUid = typeof rawPayload.chat_session_uid === 'string' ? rawPayload.chat_session_uid.trim() : ''
    const chatType = typeof rawPayload.chat_type === 'string' ? rawPayload.chat_type.trim().toLowerCase() : ''
    const senderSlug = typeof rawPayload.sender_slug === 'string' ? rawPayload.sender_slug.trim() : ''
    const botOwnerSlug = typeof rawPayload.bot_owner_slug === 'string' ? rawPayload.bot_owner_slug.trim() : ''
    const ownerSlug = typeof rawPayload.owner_slug === 'string' ? rawPayload.owner_slug.trim() : ''
    const senderId = typeof rawPayload.sender_id === 'number' ? rawPayload.sender_id : undefined

    this.sendWsEnvelope(socket, {
      event: 'bot.route.accepted',
      request_id: requestId,
      payload: {
        request_id: requestId,
        ...(dispatchOwner ? { request_owner: dispatchOwner } : {}),
      },
    })

    const sendFinalReply = (replyText: string, completionStatus: 'completed' | 'failed' = 'completed') => {
      this.sendWsEnvelope(socket, {
        event: 'bot.message.send',
        request_id: requestId,
        payload: {
          request_id: requestId,
          ...(chatSessionUid ? { chat_session_uid: chatSessionUid } : {}),
          content: replyText,
          status: completionStatus,
          is_final: true,
        },
      })
      this.sendWsEnvelope(socket, {
        event: 'bot.route.complete',
        request_id: requestId,
        payload: {
          request_id: requestId,
          ...(dispatchOwner ? { dispatch_owner: dispatchOwner } : {}),
          status: completionStatus,
        },
      })
    }

    // Security redline (fail-closed): require chat_type === 'direct' AND positive owner identity proof!
    const currentAccount = await this.options.service.currentAccountScope().catch(() => undefined)
    const accountRecord = this.readAccountRecord(scope)
    const isDirectChat = chatType === 'direct'
    const hasExplicitSlugMismatch =
      (senderSlug !== '' && botOwnerSlug !== '' && senderSlug !== botOwnerSlug)
      || (ownerSlug !== '' && senderSlug !== '' && ownerSlug !== senderSlug)
      || (ownerSlug !== '' && botOwnerSlug !== '' && ownerSlug !== botOwnerSlug)
    const hasInvalidOrMismatchedSenderId =
      senderId !== undefined && (!Number.isSafeInteger(senderId) || senderId <= 0 || !currentAccount || senderId !== currentAccount.userId)
    const hasPositiveSlugProof = senderSlug !== '' && botOwnerSlug !== '' && senderSlug === botOwnerSlug
    const hasPositiveSenderIdProof =
      senderId !== undefined && Number.isSafeInteger(senderId) && senderId > 0 && Boolean(currentAccount && senderId === currentAccount.userId)
    if (
      !currentAccount
      || currentAccount.scope !== scope
      || this.activeScope !== scope
      || this.ws !== socket
      || !accountRecord.enabled
      || !isDirectChat
      || hasExplicitSlugMismatch
      || hasInvalidOrMismatchedSenderId
      || (!hasPositiveSlugProof && !hasPositiveSenderIdProof)
    ) {
      sendFinalReply('🔒 本远程开工助手仅限当前电脑主人本人私聊调用，已拒绝非本人、群聊或身份未核实触发。', 'failed')
      return
    }

    const deviceName = this.deviceName()
    if (!content || /^(?:\/help|帮助|状态|status)$/iu.test(content)) {
      const liveHub = await this.probeLiveAntigravityHub(this.scopeAbortController.signal)
      sendFinalReply([
        `💻 「${deviceName}」Antigravity 远程开工助手在线`,
        `• 本机 Antigravity 状态：${liveHub ? `运行中 (${liveHub.lsVersion ?? 'ready'})` : '未启动（请先在电脑打开 Antigravity.app）'}`,
        '• 用法：直接向本对话发送任意开发/调研需求（或从其他聊天转发消息过来），我会自动在本机新建 Antigravity 对话并返回直达该对话上下文的小程序深链。',
      ].join('\n'))
      return
    }

    const dispatchKey = `${scope}:${recordUid || requestId}`
    const alreadyDispatched = this.dispatchCache.get(dispatchKey)
    if (alreadyDispatched) {
      this.lastErrorByScope.delete(scope)
      sendFinalReply(this.formatDispatchReceiptMessage(deviceName, alreadyDispatched), 'completed')
      return
    }

    const prebound = this.lookupPreboundTestReceipt(scope, content)
    if (prebound) {
      this.rememberDispatchedReceipt(dispatchKey, prebound)
      this.lastErrorByScope.delete(scope)
      sendFinalReply(this.formatDispatchReceiptMessage(deviceName, prebound), 'completed')
      return
    }

    try {
      const receipt = await this.executeDispatchAndBind(
        currentAccount,
        dispatchKey,
        content,
        chatSessionUid || undefined,
        this.scopeAbortController.signal,
      )
      this.lastErrorByScope.delete(scope)
      sendFinalReply(this.formatDispatchReceiptMessage(deviceName, receipt), 'completed')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (this.activeScope === scope) {
        this.lastErrorByScope.set(scope, msg)
      }
      sendFinalReply(`⚠️ 在「${deviceName}」启动 Antigravity 对话未成功：${msg}`, 'failed')
    }
  }

  private lookupPreboundTestReceipt(scope: string, content: string): DispatchedReceiptCacheEntry | undefined {
    const now = Date.now()
    for (const [key, item] of this.preboundTestReceipts) {
      if (item.expiresAt <= now) this.preboundTestReceipts.delete(key)
    }
    const tokenMatch = /\[试跑 #([A-Za-z0-9_.:-]{4,128})\]/u.exec(content)
    const lookupKey = tokenMatch?.[1] ?? content
    const matched = this.preboundTestReceipts.get(lookupKey)
    if (!matched || matched.scope !== scope) return undefined
    return matched.receipt
  }

  private connectGatewaySocket(scope: string, gatewayUrl: string, token: string): void {
    if (this.disposed) return
    this.closeActiveSocket()
    this.bridgeState = 'connecting'

    const wsUrl = new URL(gatewayUrl)
    wsUrl.searchParams.set('token', token)
    const socket = this.createWebSocket(wsUrl.toString())
    this.ws = socket
    let kicked = false

    socket.on('open', () => {
      if (this.ws !== socket) return
      this.reconnectAttempts = 0
    })

    socket.on('message', raw => {
      if (this.ws !== socket) return
      let msg: { event?: string; request_id?: string; payload?: unknown }
      try {
        const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
        msg = JSON.parse(text) as { event?: string; request_id?: string; payload?: unknown }
      } catch {
        return
      }
      const event = msg.event ?? ''
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>

      if (event === 'bot.connect.ok') {
        this.bridgeState = 'online'
        this.lastErrorByScope.delete(scope)
        this.sendWsEnvelope(socket, {
          event: 'bot.capability.report',
          payload: { capabilities: ['route_complete', 'route_ingress_ack_v1'] },
        })
        if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer)
        this.heartbeatTimer = setInterval(() => {
          this.sendWsEnvelope(socket, { event: 'bot.heartbeat' })
        }, HEARTBEAT_INTERVAL_MS)
        this.heartbeatTimer.unref?.()
        if (this.allowlistSyncTimer !== undefined) clearInterval(this.allowlistSyncTimer)
        this.allowlistSyncTimer = setInterval(() => {
          void this.syncAllowlistedConversations(scope, this.scopeAbortController.signal).catch(() => undefined)
        }, ALLOWLIST_SYNC_INTERVAL_MS)
        this.allowlistSyncTimer.unref?.()
        const rec = this.readAccountRecord(scope)
        if (!rec.welcomeSent && rec.botRef && this.options.service.sendUserMessageToBot) {
          void this.options.service.sendUserMessageToBot(rec.botRef, '/help')
            .then(() => {
              this.updateAccountRecord(scope, prev => ({ ...prev, welcomeSent: true }))
            })
            .catch(() => undefined)
        }
        return
      }

      if (event === 'bot.connect.error') {
        const reason = typeof payload.reason === 'string' ? payload.reason : 'connect_error'
        this.bridgeState = 'error'
        this.lastErrorByScope.set(scope, `Bot 网关连接被拒绝 (${reason})`)
        kicked = true
        this.closeActiveSocket()
        return
      }

      if (event === 'bot.session.kick') {
        kicked = true
        this.bridgeState = 'kicked'
        this.lastErrorByScope.set(scope, '当前开工助手已在另一实例接管，点击「重新连接」可切回本机')
        this.closeActiveSocket()
        return
      }

      if (event === 'bot.route.message') {
        const reqId = (typeof msg.request_id === 'string' && msg.request_id)
          || (typeof payload.request_id === 'string' ? payload.request_id : '')
        if (!reqId) return
        void this.handleIncomingGatewayRoute(scope, socket, reqId, payload)
      }
    })

    socket.on('error', err => {
      if (this.ws !== socket) return
      this.lastErrorByScope.set(scope, err.message)
    })

    socket.on('close', () => {
      if (this.ws !== socket) return
      this.clearGatewayTimers()
      this.ws = undefined
      if (kicked || this.disposed || this.activeScope !== scope) return
      const rec = this.readAccountRecord(scope)
      if (!rec.enabled) {
        this.bridgeState = 'disabled'
        return
      }
      this.bridgeState = 'connecting'
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, Math.min(this.reconnectAttempts, 4)))
      this.reconnectAttempts += 1
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined
        void this.reconcileActiveAccount().catch(() => undefined)
      }, delay)
      this.reconnectTimer.unref?.()
    })
  }

  async reconcileActiveAccount(): Promise<void> {
    if (this.disposed || this.options.allowNonLoopback) return
    this.reconcilePending = true

    // Immediately invalidate any stale active socket/epoch if the logged-in account has already changed,
    // even while an earlier reconcile flight is still awaiting network I/O.
    const observed = await this.options.service.currentAccountScope().catch(() => undefined)
    if (this.activeScope !== undefined && (!observed || observed.scope !== this.activeScope)) {
      this.lifecycleEpoch += 1
      this.rotateScopeAbortSignal()
      this.closeActiveSocket()
      this.activeScope = observed?.scope
      this.activeBot = undefined
      this.bridgeState = 'disabled'
    }

    if (this.reconcileFlight) return await this.reconcileFlight
    const loop = (async () => {
      while (this.reconcilePending && !this.disposed && !this.options.allowNonLoopback) {
        this.reconcilePending = false
        await this.runReconcileActiveAccount()
      }
    })()
    this.reconcileFlight = loop
    try {
      await loop
    } finally {
      if (this.reconcileFlight === loop) this.reconcileFlight = undefined
    }
  }

  private async runReconcileActiveAccount(): Promise<void> {
    if (this.disposed || this.options.allowNonLoopback) return
    if (this.yieldedToPeer) {
      this.closeActiveSocket()
      this.bridgeState = 'disabled'
      return
    }
    const current = await this.options.service.currentAccountScope().catch(() => undefined)
    if (!current) {
      this.lifecycleEpoch += 1
      this.rotateScopeAbortSignal()
      this.activeScope = undefined
      this.activeBot = undefined
      this.bridgeState = 'disabled'
      this.closeActiveSocket()
      return
    }
    if (this.activeScope !== current.scope) {
      this.lifecycleEpoch += 1
      this.rotateScopeAbortSignal()
      this.closeActiveSocket()
      this.activeScope = current.scope
      this.activeBot = undefined
      this.bridgeState = 'disabled'
    }
    const epoch = this.lifecycleEpoch
    const scopedSignal = this.scopeAbortController.signal
    const saved = this.readAccountRecord(current.scope)
    if (!saved.enabled) {
      this.closeActiveSocket()
      this.bridgeState = 'disabled'
      return
    }
    if (this.ws && (this.bridgeState === 'online' || this.bridgeState === 'connecting')) {
      return
    }
    try {
      const deviceName = this.deviceName()
      const ensured = await this.ensureDedicatedDispatchBot(current, epoch, deviceName, scopedSignal)
      const latestAccount = await this.options.service.currentAccountScope().catch(() => undefined)
      if (!latestAccount || latestAccount.scope !== current.scope || latestAccount.userId !== current.userId) {
        this.reconcilePending = true
        return
      }
      if (this.disposed || this.yieldedToPeer || this.lifecycleEpoch !== epoch || this.activeScope !== current.scope) {
        return
      }
      const latestSaved = this.readAccountRecord(current.scope)
      if (!latestSaved.enabled) {
        return
      }
      this.activeBot = ensured.bot
      this.updateAccountRecord(current.scope, prev => ({
        ...prev,
        botRef: ensured.bot.botRef,
        botName: ensured.bot.name,
      }))
      this.connectGatewaySocket(current.scope, ensured.gatewayUrl, ensured.token)
    } catch (err) {
      if (this.disposed || this.lifecycleEpoch !== epoch) return
      const code = (err as { code?: string })?.code
      if (code === 'external-ai-account-changed' || code === 'external-ai-operation-superseded') {
        this.reconcilePending = true
        return
      }
      this.bridgeState = 'error'
      const msg = err instanceof Error ? err.message : String(err)
      this.lastErrorByScope.set(current.scope, msg)
      this.options.logger?.warn?.('Antigravity remote dispatch reconcile failed: %s', msg)
    }
  }

  async status(expectedAccountScope: string, signal?: AbortSignal): Promise<AntigravityRemoteDispatchStatus> {
    const account = await this.requireMatchingAccount(expectedAccountScope)
    if (this.yieldedToPeer && this.peerStatusQuery) {
      const peerStatus = await this.peerStatusQuery(account.scope, signal).catch(() => undefined)
      if (isValidPeerRemoteStatus(peerStatus)) {
        return peerStatus
      }
    }
    const saved = this.readAccountRecord(account.scope)
    const deviceName = this.deviceName()
    const installed = this.hasAntigravityAppInstalled()
    const liveHub = await this.probeLiveAntigravityHub(signal)
    const verifiedIngest = this.extractVerifiedScopedIngest(saved, account.userId)

    let bot = this.activeScope === account.scope ? this.activeBot : undefined
    if (!bot && saved.botRef) {
      const list = await this.options.service.listBots({ ...(signal === undefined ? {} : { signal }) }).catch(() => undefined)
      bot = list?.items.find(item => item.botRef === saved.botRef)
      if (bot && this.activeScope === account.scope) this.activeBot = bot
    }

    let effectiveBridgeState: AntigravityRemoteBridgeState = !saved.enabled
      ? 'disabled'
      : this.yieldedToPeer
        ? 'connecting'
        : this.activeScope === account.scope
          ? this.bridgeState
          : 'connecting'
    if (saved.enabled && !liveHub && effectiveBridgeState === 'online') {
      effectiveBridgeState = 'antigravity-not-running'
    }
    const scopedError = this.lastErrorByScope.get(account.scope)

    return {
      supported: !this.options.allowNonLoopback,
      enabled: saved.enabled,
      bridgeState: effectiveBridgeState,
      deviceName,
      antigravityInstalled: installed || Boolean(liveHub),
      antigravityRunning: Boolean(liveHub),
      ...(liveHub?.lsVersion ? { antigravityVersion: liveHub.lsVersion } : {}),
      collectorConfigured: verifiedIngest !== undefined,
      collectorRunning: Boolean(saved.enabled && verifiedIngest !== undefined && !this.yieldedToPeer),
      ...(saved.workspaceJotmoId ? { workspaceJotmoId: saved.workspaceJotmoId } : {}),
      ...(saved.workspaceName ? { workspaceName: saved.workspaceName } : {}),
      ...(saved.isPersonalWorkspace !== undefined ? { isPersonalWorkspace: saved.isPersonalWorkspace } : {}),
      ...(bot ? { bot } : {}),
      ...(saved.lastDispatchedAt ? { lastDispatchedAt: saved.lastDispatchedAt } : {}),
      ...(saved.lastConversationId ? { lastConversationId: saved.lastConversationId } : {}),
      ...(saved.lastDeepLink ? { lastDeepLink: saved.lastDeepLink } : {}),
      ...(scopedError ? { lastError: scopedError } : {}),
    }
  }

  async enable(expectedAccountScope: string, signal?: AbortSignal): Promise<AntigravityRemoteDispatchStatus> {
    const account = await this.requireMatchingAccount(expectedAccountScope)
    const deviceName = this.deviceName()
    const epoch = ++this.lifecycleEpoch
    let scopedSignal = this.scopeAbortController.signal
    if (this.activeScope !== account.scope) {
      scopedSignal = this.rotateScopeAbortSignal()
      this.closeActiveSocket()
      this.activeScope = account.scope
      this.activeBot = undefined
      this.bridgeState = 'disabled'
    }
    const combinedSignal = this.combineSignals(signal, scopedSignal)
    this.lastErrorByScope.delete(account.scope)

    try {
      const ingestChannel = await this.ensureScopedIngestChannel(account, epoch, deviceName, combinedSignal)
      const ensured = await this.ensureDedicatedDispatchBot(account, epoch, deviceName, combinedSignal)
      await this.requireMatchingAccount(account.scope, account.userId)
      if (this.disposed || this.lifecycleEpoch !== epoch) {
        return await this.status(expectedAccountScope, signal)
      }
      this.activeBot = ensured.bot

      const prevRecord = this.readAccountRecord(account.scope)
      this.updateAccountRecord(account.scope, prev => ({
        ...prev,
        enabled: true,
        botRef: ensured.bot.botRef,
        botName: ensured.bot.name,
        ...(ensured.newlyCreated ? { welcomeSent: false } : { welcomeSent: Boolean(prevRecord.welcomeSent) }),
        workspaceTeamId: ingestChannel.workspaceTeamId,
        ...(ingestChannel.workspaceJotmoId ? { workspaceJotmoId: ingestChannel.workspaceJotmoId } : {}),
        ...(ingestChannel.workspaceName ? { workspaceName: ingestChannel.workspaceName } : {}),
        ...(ingestChannel.isPersonalWorkspace !== undefined ? { isPersonalWorkspace: ingestChannel.isPersonalWorkspace } : {}),
        sourceId: ingestChannel.sourceId,
        ingestToken: ingestChannel.ingestToken,
        ingestOwnerUserId: ingestChannel.ingestOwnerUserId,
        ingestEnvironment: ingestChannel.ingestEnvironment,
        ingestApiOrigin: ingestChannel.ingestApiOrigin,
      }))

      await this.options.service.openBotPrivateChat?.(ensured.bot.botRef, combinedSignal).catch(() => undefined)
      await this.requireMatchingAccount(account.scope, account.userId)
      if (!this.disposed && !this.yieldedToPeer && this.lifecycleEpoch === epoch) {
        this.connectGatewaySocket(account.scope, ensured.gatewayUrl, ensured.token)
      }
    } catch (err) {
      const code = (err as { code?: string })?.code
      if (code === 'external-ai-operation-superseded') {
        const stillSame = await this.options.service.currentAccountScope().catch(() => undefined)
        if (stillSame && stillSame.scope === account.scope && stillSame.userId === account.userId) {
          return await this.status(expectedAccountScope, signal)
        }
        throw new ArkmePluginError('external-ai-account-changed', '当前登录账号已切换，请重新打开连接外部 AI 面板', false, 409)
      }
      const msg = err instanceof Error ? err.message : String(err)
      if (code !== 'external-ai-account-changed') {
        this.lastErrorByScope.set(account.scope, msg)
      }
      throw err
    }

    return await this.status(expectedAccountScope, signal)
  }

  async disable(expectedAccountScope: string, signal?: AbortSignal): Promise<AntigravityRemoteDispatchStatus> {
    const account = await this.requireMatchingAccount(expectedAccountScope)
    this.lifecycleEpoch += 1
    this.updateAccountRecord(account.scope, prev => ({ ...prev, enabled: false }))
    this.lastErrorByScope.delete(account.scope)
    if (this.activeScope === account.scope) {
      this.rotateScopeAbortSignal()
      this.closeActiveSocket()
      this.bridgeState = 'disabled'
    }
    return await this.status(expectedAccountScope, signal)
  }

  async testDispatch(
    expectedAccountScope: string,
    prompt?: string,
    signal?: AbortSignal,
  ): Promise<AntigravityRemoteTestDispatchResult> {
    const account = await this.requireMatchingAccount(expectedAccountScope)
    const currentRecord = this.readAccountRecord(account.scope)
    if (!currentRecord.enabled) {
      await this.enable(expectedAccountScope, signal)
    }
    const combinedSignal = this.combineSignals(signal, this.scopeAbortController.signal)
    const deviceName = this.deviceName()
    const effectivePrompt = (prompt ?? '').trim()
      || '请用三句话确认你已收到来自即我（Arkme）手机远程开工连接器的试跑任务，并报告当前时间。'
    const dispatchKey = `${account.scope}:test:${randomUUID()}`
    const receipt = await this.executeDispatchAndBind(account, dispatchKey, effectivePrompt, undefined, combinedSignal)

    let receiptDelivered = false
    let receiptDeliveryError: string | undefined
    const updatedRecord = this.readAccountRecord(account.scope)
    if (updatedRecord.botRef && this.options.service.sendUserMessageToBot) {
      const testToken = receipt.conversationId
      const testChatPrompt = `🧪 [试跑 #${testToken}] ${effectivePrompt}`
      this.preboundTestReceipts.set(testToken, {
        scope: account.scope,
        receipt,
        expiresAt: Date.now() + PREBOUND_TEST_TTL_MS,
      })
      try {
        await this.requireMatchingAccount(account.scope, account.userId)
        await this.options.service.sendUserMessageToBot(
          updatedRecord.botRef,
          testChatPrompt,
          combinedSignal,
        )
        receiptDelivered = true
      } catch (err) {
        this.preboundTestReceipts.delete(testToken)
        receiptDeliveryError = err instanceof Error ? err.message : String(err)
        this.lastErrorByScope.set(account.scope, `试跑对话已创建，但向开工助手发送回执未成功：${receiptDeliveryError}`)
      }
    } else {
      receiptDeliveryError = '当前环境未启用开工助手私聊消息发送通道'
    }

    const nextStatus = await this.status(expectedAccountScope, signal)
    return {
      status: nextStatus,
      conversationId: receipt.conversationId,
      miniAppDeepLink: receipt.miniAppDeepLink,
      ticketUid: receipt.ticketUid,
      taskId: receipt.taskId,
      deviceName,
      receiptDelivered,
      ...(receiptDeliveryError ? { receiptDeliveryError } : {}),
    }
  }

  dispose(): void {
    this.disposed = true
    this.lifecycleEpoch += 1
    this.scopeAbortController.abort()
    this.closeActiveSocket()
  }
}
