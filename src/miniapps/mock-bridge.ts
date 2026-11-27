import { createHash } from 'node:crypto'
import {
  ARKME_MINIAPP_LIMITS,
  type MiniAppAISlot,
  type MiniAppArrangementItem,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeRequestEnvelope,
  type MiniAppBridgeResponseEnvelope,
  type MiniAppCollectionDoc,
  type MiniAppEvidenceKind,
  type MiniAppOpenEvidenceInput,
  type MiniAppPermissionRange,
  type MiniAppPermissionScope,
  type MiniAppPipelineDecl,
  type MiniAppPipelineRun,
  type MiniAppPipelineSetting,
  type MiniAppPipelineState,
  type MiniAppPipelineSummary,
  type MiniAppStorageMigrationState,
  type MiniAppThemeTokensV1,
} from './types.js'

export type MockMiniAppScenario = 'default' | 'empty' | 'stress_1000' | 'edge_text' | 'fault_inject'

export interface MockMiniAppGrantOption {
  scope: MiniAppPermissionScope
  range?: MiniAppPermissionRange
  allowed_topic_uids?: string[]
  allowed_chat_session_uids?: string[]
}

export interface MockMiniAppBridgeOptions {
  extensionId?: string
  appVersion?: string
  scenario?: MockMiniAppScenario
  grantedPermissions?: MockMiniAppGrantOption[]
  storedSchemaVersion?: number
  targetSchemaVersion?: number
  now?: () => number
  confirmAction?: (action: 'delete' | 'batch_update' | 'pipeline_backfill', summary: { count: number; titles: string[] }) => boolean
  modelOverrides?: Record<string, string>
  unconfiguredSlots?: MiniAppAISlot[]
  pipelines?: MiniAppPipelineDecl[]
  pipelineSettings?: Record<string, MiniAppPipelineSetting>
  pausedPipelines?: string[]
  busyPipelines?: string[]
}

const DEFAULT_THEME: MiniAppThemeTokensV1 = {
  schema: 'arkme.theme.v1',
  mode: 'light',
  page: '#FFFFFF',
  surface: '#F6F7F9',
  primary_text: '#2B2B2B',
  secondary_text: '#616161',
  tertiary_text: '#A4A4A4',
  chip: '#EEF0F3',
  border: '#E5E7EB',
  accent: '#09B83E',
  corner_radius: 12,
}

export const LOCAL_EMBEDDING_DIMENSIONS = 1024

const VALID_EVIDENCE_KINDS = new Set<MiniAppEvidenceKind>([
  'record',
  'recording',
  'call',
  'chat_message',
  'arrangement',
])

const VALID_COMPLETION_SLOTS = new Set<string>([
  'text.fast',
  'text.balanced',
  'text.reasoning',
  'multimodal.understand',
])

const DEFAULT_SLOT_MODELS: Record<string, string> = {
  'text.fast': 'managed-ai/deepseek-v4-flash',
  'text.balanced': 'managed-ai/deepseek-v4-flash',
  'text.reasoning': 'managed-ai/deepseek-v4-pro',
  'multimodal.understand': 'managed-ai/qwen3.8-max',
  embedding: 'jotmo-emb-v1',
}

function fnv1a32(str: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * Deterministic, zero-network local text embedder (1024-dim L2-normalized Float32Array).
 * Projects character unigrams, bigrams, and ASCII word tokens via signed FNV-1a feature hashing
 * so Chinese and English semantically overlapping phrases score high cosine similarity locally.
 */
export function embedTextDeterministic(text: string, dimensions = LOCAL_EMBEDDING_DIMENSIONS): Float32Array {
  const vec = new Float32Array(dimensions)
  const normalized = text.normalize('NFKC').toLowerCase().trim()
  if (!normalized) return vec

  const compact = normalized.replace(/\s+/g, '')
  const chars = Array.from(compact)

  const addFeature = (token: string, weight: number): void => {
    const h = fnv1a32(token)
    const idx = h % dimensions
    const sign = (h & 1) === 0 ? 1 : -1
    vec[idx] = (vec[idx] ?? 0) + sign * weight
  }

  for (let i = 0; i < chars.length; i += 1) {
    addFeature(`u:${chars[i]}`, 1.0)
    if (i + 1 < chars.length) {
      addFeature(`b:${chars[i]}${chars[i + 1]}`, 1.6)
    }
  }

  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2)
  for (const w of words) {
    addFeature(`w:${w}`, 2.0)
  }

  let normSq = 0
  for (let i = 0; i < dimensions; i += 1) {
    const v = vec[i] ?? 0
    normSq += v * v
  }
  const norm = Math.sqrt(normSq)
  if (norm > 0) {
    for (let i = 0; i < dimensions; i += 1) {
      vec[i] = (vec[i] ?? 0) / norm
    }
  }
  return vec
}

export function cosineSimilarity(a: Float32Array | readonly number[], b: Float32Array | readonly number[]): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0
    const bv = b[i] ?? 0
    dot += av * bv
    normA += av * av
    normB += bv * bv
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

export function encodeFloat32Base64(vec: Float32Array): string {
  const buf = Buffer.allocUnsafe(vec.length * 4)
  for (let i = 0; i < vec.length; i += 1) {
    buf.writeFloatLE(vec[i] ?? 0, i * 4)
  }
  return buf.toString('base64')
}

export function decodeFloat32Base64(b64: string): Float32Array | null {
  try {
    const buf = Buffer.from(b64, 'base64')
    if (buf.byteLength === 0 || buf.byteLength % 4 !== 0) return null
    const count = buf.byteLength / 4
    const out = new Float32Array(count)
    for (let i = 0; i < count; i += 1) {
      const val = buf.readFloatLE(i * 4)
      if (!Number.isFinite(val)) return null
      out[i] = val
    }
    return out
  } catch {
    return null
  }
}

function buildScenarioArrangements(scenario: MockMiniAppScenario, extensionId: string): MiniAppArrangementItem[] {
  const now = 1763888400000
  if (scenario === 'empty') return []
  if (scenario === 'stress_1000') {
    return Array.from({ length: 1200 }, (_, i) => ({
      arrangement_uid: `arr_${String(i + 1).padStart(4, '0')}`,
      version: 1,
      title: `批量压力安排 #${i + 1}`,
      status: i % 5 === 0 ? 'completed' : i % 2 === 0 ? 'following' : 'identified',
      reminder_enabled: false,
      ...(i % 3 === 0 ? { source_app: extensionId } : {}),
      created_at: now,
      updated_at: now,
    }))
  }
  if (scenario === 'edge_text') {
    return [
      {
        arrangement_uid: 'arr_edge_long',
        version: 1,
        title: '超长中英混排标题 '.repeat(12) + '🚀🔥 [边界验证]',
        description: '没有截止时间且包含多行文本的安排\n第二行内容用于测试布局不撑破。',
        status: 'following',
        reminder_enabled: false,
        source_app: extensionId,
        created_at: now,
        updated_at: now,
      },
      {
        arrangement_uid: 'arr_edge_official',
        version: 2,
        title: '官方创建的安排（用于测试 created_by_app 范围保护）',
        status: 'following',
        reminder_enabled: false,
        created_at: now,
        updated_at: now,
      },
    ]
  }
  return Array.from({ length: 15 }, (_, i) => ({
    arrangement_uid: `arr_default_${i + 1}`,
    version: 1,
    title: i === 0 ? '明天上午 10 点约牙医' : `日常安排示例 ${i + 1}`,
    status: i % 4 === 0 ? 'completed' : 'following',
    due_at: now + (i % 5) * 86_400_000,
    reminder_enabled: i === 0,
    ...(i === 0 ? { reminder_state: 'pending' as const } : {}),
    ...(i < 5 ? { source_app: extensionId } : {}),
    created_at: now,
    updated_at: now,
  }))
}

interface MockRecordEntry {
  record_uid: string
  state: 'available'
  title: string
  text_content: string
  send_at: number
  topic_uid?: string
  source_app?: string
}

interface MockRecordingEntry {
  recording_uid: string
  name: string
  start_at: number
  end_at: number
  duration_ms: number
  source: string
  ingest_origin: string
  sealed: boolean
  transcript_state: string
  version: number
  speakers: Array<{ kind: string; display_name: string; user_ref?: string; speaker_uid: string }>
  utterances: Array<{ start_offset_ms: number; end_offset_ms: number; speaker_index: number; text: string; truncated: boolean }>
  summary_uid: string
  summary_text: string
}

interface MockCallEntry {
  call_uid: string
  started_at: string
  start_ms: number
  duration_ms: number
  direction: string
  connection_state: string
  media_type: string
  result: string
  participants: Array<{ user_ref: string; display_name: string; role: string; connected: boolean; is_self: boolean }>
  participants_truncated: boolean
  transcript_state: string
  summary_state: string
  summary: { text: string; source: string; truncated: boolean }
  speakers: Array<{ display_name: string; resolution: string; user_ref?: string }>
  utterances: Array<{ start_ms: number; end_ms: number; speaker_index: number; text: string; truncated: boolean }>
}

interface MockChatConversationEntry {
  chat_session_uid: string
  kind: 'direct' | 'group'
  scopes: string[]
  display_name: string
  participant_user_ref?: string
  last_message_at: number
  members: Array<{ user_ref: string; display_name: string; role: string; joined_at: number }>
  messages: Array<{
    sequence: number
    revision: number
    sender_kind: 'user'
    sender_user_ref: string
    sender_name: string
    message_at: number
    record_state: 'available'
    title?: string
    text_content: string
  }>
}

function buildMockPersonalDataset(scenario: MockMiniAppScenario): {
  records: MockRecordEntry[]
  recordings: MockRecordingEntry[]
  calls: MockCallEntry[]
  chats: MockChatConversationEntry[]
} {
  if (scenario === 'empty') {
    return { records: [], recordings: [], calls: [], chats: [] }
  }
  const baseMs = 1763888400000
  return {
    records: [
      {
        record_uid: 'rec_001',
        state: 'available',
        title: '妈妈生日与礼物灵感',
        text_content: '妈妈的生日是10月15日，她最近提到想换一条真丝围巾，去杭州旅游时特别喜欢桂花香。',
        send_at: baseMs - 86_400_000 * 3,
        topic_uid: 'topic_family',
      },
      {
        record_uid: 'rec_002',
        state: 'available',
        title: '跑步与体能目标',
        text_content: '本周完成三次五公里慢跑，配速稳定在5分40秒，计划下个月挑战半程马拉松。',
        send_at: baseMs - 86_400_000,
        topic_uid: 'topic_health',
      },
    ],
    recordings: [
      {
        recording_uid: 'recording_001',
        name: '周末家庭聚餐随记',
        start_at: baseMs - 86_400_000 * 5,
        end_at: baseMs - 86_400_000 * 5 + 420_000,
        duration_ms: 420_000,
        source: 'microphone',
        ingest_origin: 'ios_app',
        sealed: true,
        transcript_state: 'ready',
        version: 1,
        speakers: [
          { kind: 'user', display_name: '我', user_ref: 'usr_self', speaker_uid: 'spk_self' },
          { kind: 'user', display_name: '林女士', user_ref: 'usr_mom', speaker_uid: 'spk_mom' },
        ],
        utterances: [
          { start_offset_ms: 12000, end_offset_ms: 28000, speaker_index: 1, text: '下个月15号我过生日，咱们一起去西湖边吃顿饭吧。', truncated: false },
          { start_offset_ms: 30000, end_offset_ms: 46000, speaker_index: 0, text: '好呀，我提前订好靠窗的位置，再给你挑条真丝围巾。', truncated: false },
        ],
        summary_uid: 'rsum_001',
        summary_text: '家庭聚餐中确定下月15日为林女士庆生，地点拟选西湖边餐厅。',
      },
      {
        recording_uid: 'recording_002',
        name: '产品架构评审会',
        start_at: baseMs - 86_400_000 * 2,
        end_at: baseMs - 86_400_000 * 2 + 1_800_000,
        duration_ms: 1_800_000,
        source: 'microphone',
        ingest_origin: 'desktop_dsh',
        sealed: true,
        transcript_state: 'ready',
        version: 1,
        speakers: [
          { kind: 'user', display_name: '我', user_ref: 'usr_self', speaker_uid: 'spk_self' },
          { kind: 'user', display_name: '陈架构', user_ref: 'usr_chen', speaker_uid: 'spk_chen' },
        ],
        utterances: [
          { start_offset_ms: 5000, end_offset_ms: 21000, speaker_index: 1, text: 'MiniApp 2.0 后台管线坚持无环 JSON DAG，禁止任意脚本执行。', truncated: false },
        ],
        summary_uid: 'rsum_002',
        summary_text: '评审确认 MiniApp 2.0 声明式后台管线 DAG 安全边界与向量去重方案。',
      },
    ],
    calls: [
      {
        call_uid: 'call_001',
        started_at: new Date(baseMs - 86_400_000 * 4).toISOString(),
        start_ms: baseMs - 86_400_000 * 4,
        duration_ms: 315_000,
        direction: 'outgoing',
        connection_state: 'connected',
        media_type: 'audio',
        result: 'completed',
        participants: [
          { user_ref: 'usr_self', display_name: '我', role: 'caller', connected: true, is_self: true },
          { user_ref: 'usr_partner', display_name: '小周', role: 'callee', connected: true, is_self: false },
        ],
        participants_truncated: false,
        transcript_state: 'ready',
        summary_state: 'ready',
        summary: { text: '与小周确认结婚纪念日定在11月28日去京都看红叶。', source: 'ai', truncated: false },
        speakers: [
          { display_name: '我', resolution: 'resolved', user_ref: 'usr_self' },
          { display_name: '小周', resolution: 'resolved', user_ref: 'usr_partner' },
        ],
        utterances: [
          { start_ms: 4000, end_ms: 19000, speaker_index: 1, text: '11月28日结婚纪念日快到了，机票这周要定下来。', truncated: false },
          { start_ms: 20000, end_ms: 32000, speaker_index: 0, text: '收到，今晚我查好去京都的直飞航班。', truncated: false },
        ],
      },
    ],
    chats: [
      {
        chat_session_uid: 'chat_direct_partner',
        kind: 'direct',
        scopes: ['direct'],
        display_name: '小周',
        participant_user_ref: 'usr_partner',
        last_message_at: baseMs - 3_600_000,
        members: [
          { user_ref: 'usr_self', display_name: '我', role: 'member', joined_at: baseMs - 86_400_000 * 365 },
          { user_ref: 'usr_partner', display_name: '小周', role: 'member', joined_at: baseMs - 86_400_000 * 365 },
        ],
        messages: [
          {
            sequence: 101,
            revision: 1,
            sender_kind: 'user',
            sender_user_ref: 'usr_partner',
            sender_name: '小周',
            message_at: baseMs - 7_200_000,
            record_state: 'available',
            text_content: '别忘了11月28日是咱们的结婚纪念日，餐厅已经预约好了！',
          },
          {
            sequence: 102,
            revision: 1,
            sender_kind: 'user',
            sender_user_ref: 'usr_self',
            sender_name: '我',
            message_at: baseMs - 3_600_000,
            record_state: 'available',
            text_content: '记在纪念日雷达里了，鲜花也会提前安排。',
          },
        ],
      },
      {
        chat_session_uid: 'chat_group_family',
        kind: 'group',
        scopes: ['group'],
        display_name: '幸福一家人',
        last_message_at: baseMs - 10_800_000,
        members: [
          { user_ref: 'usr_self', display_name: '我', role: 'member', joined_at: baseMs - 86_400_000 * 500 },
          { user_ref: 'usr_mom', display_name: '林女士', role: 'owner', joined_at: baseMs - 86_400_000 * 500 },
        ],
        messages: [
          {
            sequence: 201,
            revision: 1,
            sender_kind: 'user',
            sender_user_ref: 'usr_mom',
            sender_name: '林女士',
            message_at: baseMs - 10_800_000,
            record_state: 'available',
            text_content: '10月15日全家聚餐庆生，大家记得留出晚上的时间。',
          },
        ],
      },
    ],
  }
}

interface StoredCollectionRecord {
  doc: MiniAppCollectionDoc
  vector?: Float32Array
  vectorText?: string
}

export class MockMiniAppBridge {
  private readonly extensionId: string
  private readonly appVersion: string
  private readonly scenario: MockMiniAppScenario
  private readonly granted: Map<MiniAppPermissionScope, MockMiniAppGrantOption>
  private readonly confirmAction: (action: 'delete' | 'batch_update' | 'pipeline_backfill', summary: { count: number; titles: string[] }) => boolean
  private readonly now: () => number
  private readonly modelOverrides: Record<string, string>
  private readonly unconfiguredSlots: Set<string>

  private arrangements: Map<string, MiniAppArrangementItem>
  private liveStorage = new Map<string, string>()
  private collections = new Map<string, StoredCollectionRecord>()
  private collectionSeq = 0
  private storedSchemaVersion: number
  private readonly targetSchemaVersion: number

  private readonly records: MockRecordEntry[]
  private readonly recordings: MockRecordingEntry[]
  private readonly calls: MockCallEntry[]
  private readonly chats: MockChatConversationEntry[]
  private readonly openedEvidences: MiniAppOpenEvidenceInput[] = []

  // Declarative pipelines mock state (aligned with jotmo-intelligent PipelineSummary / PipelineState / PipelineRun)
  private readonly pipelines = new Map<string, MiniAppPipelineSummary>()
  private readonly pipelineRuns = new Map<string, MiniAppPipelineRun>()
  private readonly busyPipelines: Set<string>
  private pipelineRunSeq = 0

  // Copy-on-write migration staging overlay
  private snapshotStorage: Map<string, string> | null = null
  private stagingWrites: Map<string, string | null> | null = null
  private migrationStartedAtMs: number | null = null
  private requestIds = new Set<string>()
  private writeTimestamps: number[] = []

  constructor(options: MockMiniAppBridgeOptions = {}) {
    this.extensionId = options.extensionId ?? 'mock-quadrant-app'
    this.appVersion = options.appVersion ?? '1.0.0'
    this.scenario = options.scenario ?? 'default'
    this.storedSchemaVersion = options.storedSchemaVersion ?? 1
    this.targetSchemaVersion = options.targetSchemaVersion ?? this.storedSchemaVersion
    this.now = options.now ?? (() => Date.now())
    this.confirmAction = options.confirmAction ?? (() => this.scenario !== 'fault_inject')
    this.modelOverrides = { ...(options.modelOverrides ?? {}) }
    this.unconfiguredSlots = new Set(options.unconfiguredSlots ?? [])
    this.busyPipelines = new Set(options.busyPipelines ?? [])

    const defaultGrants: MockMiniAppGrantOption[] =
      options.grantedPermissions ??
      (this.scenario === 'fault_inject'
        ? [
            { scope: 'arrangement:read', range: 'all' },
            { scope: 'arrangement:write', range: 'created_by_app' },
            { scope: 'storage:private' },
          ]
        : [
            { scope: 'arrangement:read', range: 'all' },
            { scope: 'arrangement:write', range: 'all' },
            { scope: 'arrangement:delete', range: 'created_by_app' },
            { scope: 'storage:private' },
          ])

    this.granted = new Map(defaultGrants.map((g) => [g.scope, g]))
    this.arrangements = new Map(buildScenarioArrangements(this.scenario, this.extensionId).map((item) => [item.arrangement_uid, item]))

    const personal = buildMockPersonalDataset(this.scenario)
    this.records = personal.records
    this.recordings = personal.recordings
    this.calls = personal.calls
    this.chats = personal.chats

    const pausedSet = new Set(options.pausedPipelines ?? [])
    const pipelineSettings = options.pipelineSettings ?? {}
    const initialPipelines: MiniAppPipelineDecl[] = options.pipelines ?? [
      {
        id: 'anniversary_radar',
        name: '纪念日雷达',
        description: '从快记、录音与聊天中增量提取纪念日并去重合并',
        triggers: [
          { type: 'manual_backfill', default_lookback_days: 180, max_lookback_days: 365 },
          { type: 'on_data_change', sources: ['record', 'recording', 'chat'], debounce_minutes: 15 },
          { type: 'schedule', cron: '0 9 * * *' },
        ],
        steps: [
          { id: 'fetch', kind: 'fetch_source', sources: ['record', 'recording', 'chat'] },
          { id: 'extract', kind: 'llm_extract', depends_on: ['fetch'], slot: 'text.fast' },
          { id: 'save', kind: 'collection_write', depends_on: ['extract'], collection: 'anniversaries' },
        ],
      },
    ]

    const initNow = this.now()
    const dailyBucketUtc = new Date(initNow).toISOString().slice(0, 10)
    for (const decl of initialPipelines) {
      const setting = pipelineSettings[decl.id]
      const pausedByCircuit = pausedSet.has(decl.id)
      const disabledBySetting = setting?.enabled === false
      const state: MiniAppPipelineState = {
        pipeline_id: decl.id,
        enabled: !pausedByCircuit && !disabledBySetting,
        daily_call_cap: setting?.daily_call_cap ?? ARKME_MINIAPP_LIMITS.defaultPipelineDailyCallCap,
        daily_calls_used: 0,
        daily_bucket_utc: dailyBucketUtc,
        consecutive_failures: pausedByCircuit ? 3 : 0,
        ...(pausedByCircuit ? { paused_reason: 'circuit_breaker' } : {}),
        total_docs_written: 0,
        version: 1,
        updated_at: initNow,
      }
      this.pipelines.set(decl.id, {
        pipeline_id: decl.id,
        name: decl.name,
        state,
      })
    }

    if (this.targetSchemaVersion > this.storedSchemaVersion) {
      this.beginMigrationOverlay()
    }
  }

  private beginMigrationOverlay(): void {
    this.snapshotStorage = new Map(this.liveStorage)
    this.stagingWrites = new Map()
    this.migrationStartedAtMs = this.now()
  }

  /**
   * Simulates page navigation/reload generation bump (matches iOS `WebBridgeCore.invalidateDocument()`).
   */
  public resetDocumentGeneration(): void {
    this.requestIds.clear()
  }

  public getOpenedEvidence(): readonly MiniAppOpenEvidenceInput[] {
    return this.openedEvidences
  }

  private consumeWriteRateLimit(): number | null {
    const currentNow = this.now()
    const windowMs = 60_000
    this.writeTimestamps = this.writeTimestamps.filter((ts) => currentNow - ts < windowMs)
    if (this.writeTimestamps.length >= ARKME_MINIAPP_LIMITS.writeRatePerMinute) {
      const oldest = this.writeTimestamps[0] ?? currentNow
      return Math.max(1, oldest + windowMs - currentNow)
    }
    this.writeTimestamps.push(currentNow)
    return null
  }

  public seedLiveStorage(entries: Record<string, string>): void {
    for (const [k, v] of Object.entries(entries)) {
      this.liveStorage.set(k, v)
    }
    if (this.stagingWrites !== null) {
      this.snapshotStorage = new Map(this.liveStorage)
    }
  }

  public getStoredSchemaVersion(): number {
    return this.storedSchemaVersion
  }

  public setStoredSchemaVersion(version: number): void {
    this.storedSchemaVersion = version
  }

  public receive(req: MiniAppBridgeRequestEnvelope): MiniAppBridgeResponseEnvelope {
    if (req.v !== 1 || req.source !== 'web') {
      return this.err(req.id ?? '', req.method ?? '', 'invalid_request', 'Invalid bridge envelope')
    }
    if (req.type === 'ready') {
      return {
        v: 1,
        type: 'capabilities',
        source: 'host',
        target: 'web',
        method: 'capabilities.changed',
        params: this.buildCapabilities(),
      }
    }
    const id = req.id?.trim() ?? ''
    const method = req.method ?? ''
    if (!id || !method) {
      return this.err(id, method, 'invalid_request', 'Missing id or method')
    }
    if (this.requestIds.has(id)) {
      return this.err(id, method, 'duplicate_request', 'Duplicate Bridge request.')
    }
    this.requestIds.add(id)

    const params = req.params ?? {}
    if (method === '__bridge.capabilities.get') {
      return this.ok(id, method, this.buildCapabilities())
    }
    if (method === 'mp.ui.toast' || method === 'mp.ui.setTitle' || method === 'mp.ui.close') {
      return this.ok(id, method, { ok: true })
    }
    if (method === 'mp.ui.saveImage') {
      return this.ok(id, method, { saved: true })
    }
    if (method === 'mp.ui.getTheme') {
      return this.ok(id, method, DEFAULT_THEME)
    }
    if (method === 'mp.ui.shareMiniApp') {
      // Strictly zero custom payload: always shares fixed card only.
      return this.ok(id, method, { shared: true, extension_id: this.extensionId, card: `#miniapp:${this.extensionId}` })
    }
    if (method === 'mp.ui.openEvidence') {
      return this.handleOpenEvidence(id, method, params)
    }

    if (method.startsWith('mp.storage.')) {
      return this.handleStorage(id, method, params)
    }
    if (method.startsWith('mp.collection.')) {
      return this.handleCollection(id, method, params)
    }
    if (method.startsWith('mp.ai.')) {
      return this.handleAI(id, method, params)
    }
    if (method.startsWith('mp.data.arrangement.')) {
      return this.handleArrangement(id, method, params)
    }
    if (method === 'mp.data.semantic.search') {
      return this.handleSemanticSearch(id, method, params)
    }
    if (method.startsWith('mp.data.recording.')) {
      return this.handleRecording(id, method, params)
    }
    if (method.startsWith('mp.data.call.')) {
      return this.handleCall(id, method, params)
    }
    if (method.startsWith('mp.data.chat.')) {
      return this.handleChat(id, method, params)
    }
    if (method.startsWith('mp.pipeline.')) {
      return this.handlePipeline(id, method, params)
    }
    return this.err(id, method, 'method_not_found', `Native capability is not available: ${method}`)
  }

  private buildCapabilities(): Record<string, unknown> {
    const migration: MiniAppStorageMigrationState = {
      stored_schema_version: this.storedSchemaVersion,
      target_schema_version: this.targetSchemaVersion,
      migration_required: this.targetSchemaVersion > this.storedSchemaVersion,
      migration_timeout_ms: ARKME_MINIAPP_LIMITS.migrationClientTimeoutMs,
    }
    return {
      platform: 'ios',
      bridgeVersion: '2.0.0',
      extension_id: this.extensionId,
      app_version: this.appVersion,
      theme: DEFAULT_THEME,
      storage_migration: migration,
      granted_permissions: [...this.granted.values()].map((g) => ({
        scope: g.scope,
        ...(g.range ? { range: g.range } : {}),
        ...(g.allowed_topic_uids ? { allowed_topic_uids: g.allowed_topic_uids } : {}),
        ...(g.allowed_chat_session_uids ? { allowed_chat_session_uids: g.allowed_chat_session_uids } : {}),
      })),
    }
  }

  private handleOpenEvidence(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
    const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
    const subAnchor = typeof params.sub_anchor === 'string' && params.sub_anchor.trim() !== ''
      ? params.sub_anchor.trim()
      : (params.sub_anchor && typeof params.sub_anchor === 'object' && !Array.isArray(params.sub_anchor)
        ? (params.sub_anchor as Record<string, unknown>)
        : undefined)
    if (!VALID_EVIDENCE_KINDS.has(kind as MiniAppEvidenceKind) || !uid) {
      return this.err(id, method, 'invalid_request', 'mp.ui.openEvidence requires valid kind (record|recording|call|chat_message|arrangement) and non-empty uid')
    }
    const entry: MiniAppOpenEvidenceInput = {
      kind: kind as MiniAppEvidenceKind,
      uid,
      ...(subAnchor !== undefined ? { sub_anchor: subAnchor } : {}),
    }
    this.openedEvidences.push(entry)
    return this.ok(id, method, { opened: true, ...entry })
  }

  private handleAI(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (method === 'mp.ai.complete' || method === 'mp.ai.multimodalComplete') {
      const hasAttachments = Array.isArray(params.attachments) && params.attachments.length > 0
      const requestedSlot = typeof params.slot === 'string' && params.slot.trim() !== ''
        ? params.slot.trim()
        : (hasAttachments || method === 'mp.ai.multimodalComplete' ? 'multimodal.understand' : 'text.fast')
      const isMultimodal = method === 'mp.ai.multimodalComplete' || requestedSlot === 'multimodal.understand' || hasAttachments
      const requiredScope: MiniAppPermissionScope = isMultimodal ? 'ai:multimodal' : 'ai:complete'

      if (!this.granted.has(requiredScope)) {
        return this.err(id, method, 'permission_denied', `Missing ${requiredScope} permission`)
      }
      if (!VALID_COMPLETION_SLOTS.has(requestedSlot)) {
        return this.err(id, method, 'invalid_request', `Unsupported AI completion slot: ${requestedSlot}`)
      }
      if (this.unconfiguredSlots.has(requestedSlot)) {
        return this.err(id, method, 'ai_slot_unconfigured', `AI 能力槽位 ${requestedSlot} 尚未配置模型，请前往模型广场设置`, { slot: requestedSlot })
      }
      const prompt = typeof params.prompt === 'string' ? params.prompt : ''
      const messages = Array.isArray(params.messages) ? params.messages : []
      if (!prompt.trim() && messages.length === 0 && !hasAttachments) {
        return this.err(id, method, 'invalid_request', 'prompt, messages, or attachments is required')
      }
      const override = this.modelOverrides[requestedSlot]
      const route = override || DEFAULT_SLOT_MODELS[requestedSlot] || 'managed-ai/deepseek-v4-flash'
      const routeSource = override ? 'route_override' : 'official_default'
      const responseFormat = typeof params.response_format === 'string' ? params.response_format : (params.response_schema ? 'json_schema' : 'text')
      const inputPreview = prompt.trim() || (messages.length > 0 ? String((messages[messages.length - 1] as { content?: string })?.content ?? '') : 'multimodal-attachment')

      if (responseFormat === 'json_object' || responseFormat === 'json_schema') {
        const parsed = {
          ok: true,
          slot: requestedSlot,
          summary: `mock:${inputPreview.slice(0, 60)}`,
          attachments_count: hasAttachments ? (params.attachments as unknown[]).length : 0,
        }
        return this.ok(id, method, {
          request_id: `mock_ai_${id}`,
          slot: requestedSlot,
          route,
          route_source: routeSource,
          billing_source: 'official_points',
          model: route,
          content: JSON.stringify(parsed),
          parsed_json: parsed,
          finish_reason: 'stop',
          usage: { prompt_tokens: 48, completion_tokens: 32, total_tokens: 80 },
        })
      }

      return this.ok(id, method, {
        request_id: `mock_ai_${id}`,
        slot: requestedSlot,
        route,
        route_source: routeSource,
        billing_source: 'official_points',
        model: route,
        content: `[mock:${requestedSlot}] ${inputPreview.slice(0, 120)}`,
        finish_reason: 'stop',
        usage: { prompt_tokens: 36, completion_tokens: 24, total_tokens: 60 },
      })
    }

    if (method === 'mp.ai.embed') {
      if (!this.granted.has('ai:embed')) {
        return this.err(id, method, 'permission_denied', 'Missing ai:embed permission')
      }
      if (this.unconfiguredSlots.has('embedding')) {
        return this.err(id, method, 'ai_slot_unconfigured', 'embedding 槽位未配置', { slot: 'embedding' })
      }
      const texts = Array.isArray(params.texts) ? params.texts : []
      if (texts.length < 1 || texts.length > ARKME_MINIAPP_LIMITS.maxEmbedTexts) {
        return this.err(id, method, 'invalid_request', `texts 长度必须在 1..${ARKME_MINIAPP_LIMITS.maxEmbedTexts}`)
      }
      const normalizedTexts: string[] = []
      for (const t of texts) {
        if (typeof t !== 'string' || t.trim() === '') {
          return this.err(id, method, 'invalid_request', 'texts 中每项必须为非空字符串')
        }
        normalizedTexts.push(t)
      }
      const encoding = params.encoding === 'base64_f32' ? 'base64_f32' : 'float32'
      const rawVectors = normalizedTexts.map((t) => embedTextDeterministic(t, LOCAL_EMBEDDING_DIMENSIONS))
      if (encoding === 'base64_f32') {
        return this.ok(id, method, {
          request_id: `mock_emb_${id}`,
          model: 'jotmo-emb-v1',
          dimensions: LOCAL_EMBEDDING_DIMENSIONS,
          encoding,
          vectors_b64: rawVectors.map((v) => encodeFloat32Base64(v)),
        })
      }
      return this.ok(id, method, {
        request_id: `mock_emb_${id}`,
        model: 'jotmo-emb-v1',
        dimensions: LOCAL_EMBEDDING_DIMENSIONS,
        encoding,
        vectors: rawVectors.map((v) => Array.from(v)),
      })
    }

    return this.err(id, method, 'method_not_found', `Unknown AI method: ${method}`)
  }

  private handleCollection(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('storage:private')) {
      return this.err(id, method, 'permission_denied', 'Missing storage:private permission')
    }

    if (method === 'mp.collection.upsert') {
      const items = Array.isArray(params.items) ? (params.items as Array<Record<string, unknown>>) : []
      const results: Array<Record<string, unknown>> = []
      const now = this.now()
      for (const item of items) {
        const col = String(item.collection ?? '').trim()
        const docId = String(item.doc_id ?? '').trim()
        if (!col || !docId) {
          return this.err(id, method, 'invalid_request', 'collection and doc_id are required')
        }
        const vectorText = typeof item.vector_text === 'string' ? item.vector_text : undefined
        if (vectorText !== undefined && Array.from(vectorText).length > ARKME_MINIAPP_LIMITS.maxVectorTextChars) {
          return this.err(id, method, 'invalid_request', `vector_text 超过 ${ARKME_MINIAPP_LIMITS.maxVectorTextChars} 字符上限`)
        }
        const key = `${col}\0${docId}`
        const existing = this.collections.get(key)
        const curVer = existing?.doc.version ?? 0
        const isActive = Boolean(existing && !existing.doc.deleted)
        const expVer = typeof item.expected_version === 'number' ? item.expected_version : undefined
        if (expVer !== undefined) {
          if ((expVer === 0 && isActive) || (expVer > 0 && (!isActive || curVer !== expVer))) {
            results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
            continue
          }
        }
        this.collectionSeq += 1
        const nextVer = curVer + 1
        const vectorHash = vectorText && vectorText.trim() !== ''
          ? createHash('sha256').update(vectorText.trim()).digest('hex').slice(0, 16)
          : undefined
        const doc: MiniAppCollectionDoc = {
          collection: col,
          doc_id: docId,
          version: nextVer,
          seq: this.collectionSeq,
          ...(typeof item.sort_key === 'string' ? { sort_key: item.sort_key } : {}),
          ...(Array.isArray(item.tags) ? { tags: item.tags.map(String) } : {}),
          ...(typeof item.summary === 'string' ? { summary: item.summary } : {}),
          payload: item.payload && typeof item.payload === 'object' ? (item.payload as Record<string, unknown>) : {},
          ...(vectorHash ? { vector_hash: vectorHash } : {}),
          deleted: false,
          created_at: existing?.doc.created_at ?? now,
          updated_at: now,
        }
        const vec = vectorText && vectorText.trim() !== ''
          ? embedTextDeterministic(vectorText.trim(), LOCAL_EMBEDDING_DIMENSIONS)
          : undefined
        this.collections.set(key, {
          doc,
          ...(vec ? { vector: vec, vectorText: vectorText!.trim() } : {}),
        })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: this.collectionSeq })
      }
      const docCount = [...this.collections.values()].filter((r) => !r.doc.deleted).length
      return this.ok(id, method, {
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: this.collectionSeq,
        doc_count: docCount,
        total_bytes: 0,
        results,
      })
    }

    if (method === 'mp.collection.delete') {
      const items = Array.isArray(params.items) ? (params.items as Array<Record<string, unknown>>) : []
      const results: Array<Record<string, unknown>> = []
      const now = this.now()
      for (const item of items) {
        const col = String(item.collection ?? '').trim()
        const docId = String(item.doc_id ?? '').trim()
        const key = `${col}\0${docId}`
        const existing = this.collections.get(key)
        if (!existing || existing.doc.deleted) {
          results.push({ collection: col, doc_id: docId, status: 'applied', version: existing?.doc.version ?? 0, seq: existing?.doc.seq ?? 0 })
          continue
        }
        this.collectionSeq += 1
        const nextVer = existing.doc.version + 1
        const { payload: _omitPayload, vector_hash: _omitHash, ...restDoc } = existing.doc
        this.collections.set(key, {
          doc: {
            ...restDoc,
            version: nextVer,
            seq: this.collectionSeq,
            deleted: true,
            updated_at: now,
          },
        })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: this.collectionSeq })
      }
      const docCount = [...this.collections.values()].filter((r) => !r.doc.deleted).length
      return this.ok(id, method, {
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: this.collectionSeq,
        doc_count: docCount,
        total_bytes: 0,
        results,
      })
    }

    if (method === 'mp.collection.query') {
      const col = String(params.collection ?? '')
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 50
      const desc = String(params.order ?? '').toLowerCase() === 'desc'
      const filterTags = Array.isArray(params.tags) ? params.tags.map(String) : []
      const list = [...this.collections.values()]
        .map((r) => r.doc)
        .filter((d) => d.collection === col && !d.deleted)
        .filter((d) => filterTags.length === 0 || filterTags.every((t) => d.tags?.includes(t)))
        .sort((a, b) => {
          const ka = a.sort_key ?? ''
          const kb = b.sort_key ?? ''
          const cmp = ka !== kb ? (ka < kb ? -1 : 1) : (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0)
          return desc ? -cmp : cmp
        })
      return this.ok(id, method, {
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: this.collectionSeq,
        items: list.slice(0, limit),
        has_more: list.length > limit,
      })
    }

    if (method === 'mp.collection.sync') {
      const col = typeof params.collection === 'string' ? params.collection : ''
      const sinceSeq = typeof params.since_seq === 'number' ? params.since_seq : 0
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 100
      const list = [...this.collections.values()]
        .map((r) => r.doc)
        .filter((d) => (!col || d.collection === col) && d.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq)
      return this.ok(id, method, {
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: this.collectionSeq,
        min_available_seq: 1,
        items: list.slice(0, limit),
        has_more: list.length > limit,
        full_resync_required: false,
      })
    }

    if (method === 'mp.collection.vectorSearch') {
      if (!this.granted.has('ai:embed')) {
        return this.err(id, method, 'permission_denied', 'Missing ai:embed permission for mp.collection.vectorSearch')
      }
      const col = typeof params.collection === 'string' ? params.collection.trim() : ''
      if (!col) {
        return this.err(id, method, 'invalid_request', 'collection is required for mp.collection.vectorSearch')
      }
      const queryText = typeof params.query_text === 'string' ? params.query_text.trim() : ''
      const queryVectorB64 = typeof params.query_vector_b64 === 'string' ? params.query_vector_b64.trim() : ''
      if (!queryText && !queryVectorB64) {
        return this.err(id, method, 'invalid_request', 'query_text or query_vector_b64 is required')
      }
      const queryVec = queryVectorB64
        ? decodeFloat32Base64(queryVectorB64)
        : embedTextDeterministic(queryText, LOCAL_EMBEDDING_DIMENSIONS)
      if (!queryVec) {
        return this.err(id, method, 'invalid_request', 'Invalid query_vector_b64')
      }
      const limit = params.limit === undefined ? 10 : Number(params.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > ARKME_MINIAPP_LIMITS.maxVectorSearchLimit) {
        return this.err(id, method, 'invalid_request', `limit must be 1..${ARKME_MINIAPP_LIMITS.maxVectorSearchLimit}`)
      }
      const minScore = typeof params.min_score === 'number' ? params.min_score : -1
      const filterTags = Array.isArray(params.tags) ? params.tags.map(String) : []

      const hits: Array<{ doc: MiniAppCollectionDoc; score: number }> = []
      for (const rec of this.collections.values()) {
        if (rec.doc.deleted || rec.doc.collection !== col || !rec.vector) continue
        if (filterTags.length > 0 && !filterTags.every((t) => rec.doc.tags?.includes(t))) continue
        const score = cosineSimilarity(queryVec, rec.vector)
        if (score >= minScore) {
          hits.push({ doc: rec.doc, score: Number(score.toFixed(6)) })
        }
      }
      hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.doc.doc_id.localeCompare(b.doc.doc_id)))
      return this.ok(id, method, {
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: this.collectionSeq,
        items: hits.slice(0, limit),
      })
    }

    return this.err(id, method, 'method_not_found', `Unknown collection method: ${method}`)
  }

  private getAllowedMockRecords(): MockRecordEntry[] {
    const grant = this.granted.get('record:read')
    if (!grant) return []
    const range = grant.range ?? 'created_by_app'
    if (range === 'all') return this.records
    if (range === 'topics') {
      const allowedTopics = new Set((grant.allowed_topic_uids ?? []).map((u) => u.trim()).filter(Boolean))
      if (allowedTopics.size === 0) return []
      return this.records.filter((r) => typeof r.topic_uid === 'string' && allowedTopics.has(r.topic_uid))
    }
    if (range === 'created_by_app') {
      return this.records.filter((r) => r.source_app === this.extensionId)
    }
    return []
  }

  private getAllowedMockChats(): MockChatConversationEntry[] {
    const grant = this.granted.get('chat:read')
    if (!grant) return []
    const range = grant.range ?? 'selected_chats'
    if (range === 'all') return this.chats
    if (range === 'direct_only') return this.chats.filter((c) => c.kind === 'direct')
    if (range === 'group_only') return this.chats.filter((c) => c.kind === 'group')
    if (range === 'selected_chats') {
      const allowed = new Set(grant.allowed_chat_session_uids ?? [])
      return this.chats.filter((c) => allowed.has(c.chat_session_uid))
    }
    return []
  }

  private handleSemanticSearch(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const query = typeof params.query === 'string' ? params.query.trim() : ''
    const sources = Array.isArray(params.sources) ? params.sources.map(String) : []
    if (!query || sources.length < 1 || sources.length > 3) {
      return this.err(id, method, 'invalid_request', 'query and 1..3 sources are required')
    }
    const sourceToScope: Record<string, MiniAppPermissionScope> = {
      record: 'record:read',
      recording: 'recording:read',
      chat: 'chat:read',
    }
    for (const src of sources) {
      const scope = sourceToScope[src]
      if (!scope) {
        return this.err(id, method, 'invalid_request', `Invalid semantic source: ${src}`)
      }
      if (!this.granted.has(scope)) {
        return this.err(id, method, 'permission_denied', `Missing ${scope} permission for semantic source "${src}"`)
      }
    }
    const limit = params.limit === undefined ? 10 : Number(params.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > ARKME_MINIAPP_LIMITS.maxSemanticSearchLimit) {
      return this.err(id, method, 'invalid_request', `limit must be 1..${ARKME_MINIAPP_LIMITS.maxSemanticSearchLimit}`)
    }
    const minScore = typeof params.min_score === 'number' ? params.min_score : 0
    const startAt = typeof params.start_at === 'number' ? params.start_at : 0
    const endAt = typeof params.end_at === 'number' ? params.end_at : 0
    const qVec = embedTextDeterministic(query, LOCAL_EMBEDDING_DIMENSIONS)

    const hits: Array<{
      source_type: 'record' | 'recording' | 'chat'
      uid: string
      score: number
      snippet: string
      occurred_at?: number
      meta?: Record<string, unknown>
    }> = []

    const inWindow = (ts: number): boolean => {
      if (startAt > 0 && ts < startAt) return false
      if (endAt > 0 && ts >= endAt) return false
      return true
    }

    if (sources.includes('record')) {
      for (const rec of this.getAllowedMockRecords()) {
        if (!inWindow(rec.send_at)) continue
        const text = `${rec.title} ${rec.text_content}`
        const score = Number(Math.max(0, cosineSimilarity(qVec, embedTextDeterministic(text, LOCAL_EMBEDDING_DIMENSIONS))).toFixed(6))
        if (score >= minScore) {
          hits.push({
            source_type: 'record',
            uid: rec.record_uid,
            score,
            snippet: rec.text_content,
            occurred_at: rec.send_at,
            meta: { ...(rec.topic_uid ? { topic_uid: rec.topic_uid } : {}) },
          })
        }
      }
    }

    if (sources.includes('recording')) {
      for (const rec of this.recordings) {
        if (!inWindow(rec.start_at)) continue
        const text = `${rec.name} ${rec.summary_text} ${rec.utterances.map((u) => u.text).join(' ')}`
        const score = Number(Math.max(0, cosineSimilarity(qVec, embedTextDeterministic(text, LOCAL_EMBEDDING_DIMENSIONS))).toFixed(6))
        if (score >= minScore) {
          hits.push({
            source_type: 'recording',
            uid: rec.recording_uid,
            score,
            snippet: rec.summary_text,
            occurred_at: rec.start_at,
            meta: { name: rec.name, duration_ms: rec.duration_ms, transcript_state: rec.transcript_state },
          })
        }
      }
    }

    if (sources.includes('chat')) {
      for (const conv of this.getAllowedMockChats()) {
        for (const msg of conv.messages) {
          if (!inWindow(msg.message_at)) continue
          const score = Number(Math.max(0, cosineSimilarity(qVec, embedTextDeterministic(msg.text_content, LOCAL_EMBEDDING_DIMENSIONS))).toFixed(6))
          if (score >= minScore) {
            hits.push({
              source_type: 'chat',
              uid: `${conv.chat_session_uid}:${msg.sequence}`,
              score,
              snippet: msg.text_content,
              occurred_at: msg.message_at,
              meta: { chat_session_uid: conv.chat_session_uid, sequence: msg.sequence, sender_name: msg.sender_name },
            })
          }
        }
      }
    }

    hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : (b.occurred_at ?? 0) - (a.occurred_at ?? 0)))
    return this.ok(id, method, { items: hits.slice(0, limit), backend: 'milvus_verified' })
  }

  private handleRecording(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('recording:read')) {
      return this.err(id, method, 'permission_denied', 'Missing recording:read permission')
    }
    const toPublic = (r: MockRecordingEntry) => ({
      recording_uid: r.recording_uid,
      name: r.name,
      start_at: r.start_at,
      end_at: r.end_at,
      duration_ms: r.duration_ms,
      source: r.source,
      ingest_origin: r.ingest_origin,
      sealed: r.sealed,
      transcript_state: r.transcript_state,
      version: r.version,
    })

    if (method === 'mp.data.recording.query') {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 50) : 20
      const items = this.recordings.slice(0, limit).map(toPublic)
      return this.ok(id, method, { items, has_more: this.recordings.length > limit })
    }
    if (method === 'mp.data.recording.batchGet') {
      const uids = Array.isArray(params.recording_uids) ? params.recording_uids.map(String) : []
      return this.ok(id, method, {
        items: uids.map((uid) => {
          const found = this.recordings.find((r) => r.recording_uid === uid)
          return { recording_uid: uid, found: Boolean(found), ...(found ? { recording: toPublic(found) } : {}) }
        }),
      })
    }
    if (method === 'mp.data.recording.transcript') {
      const uid = String(params.recording_uid ?? '')
      const found = this.recordings.find((r) => r.recording_uid === uid)
      if (!found) {
        return this.ok(id, method, { recording_uid: uid, found: false, speakers: [], utterances: [], has_more: false })
      }
      return this.ok(id, method, {
        recording_uid: found.recording_uid,
        found: true,
        transcript_state: found.transcript_state,
        speakers: found.speakers.map((s) => ({ kind: s.kind, display_name: s.display_name, ...(s.user_ref ? { user_ref: s.user_ref } : {}) })),
        utterances: found.utterances,
        has_more: false,
      })
    }
    if (method === 'mp.data.recording.summaries') {
      const items = this.recordings.map((r) => ({
        summary_uid: r.summary_uid,
        kind: 'recording_summary',
        content_origin: 'ai',
        generation_state: 'ready',
        start_at: r.start_at,
        end_at: r.end_at,
        day_start_at: r.start_at,
        created_at: r.end_at,
        updated_at: r.end_at,
      }))
      return this.ok(id, method, { items, has_more: false })
    }
    if (method === 'mp.data.recording.summaryRead') {
      const summaryUid = String(params.summary_uid ?? '')
      const found = this.recordings.find((r) => r.summary_uid === summaryUid)
      if (!found) {
        return this.ok(id, method, {
          summary_uid: summaryUid, found: false, text: '', text_start_offset: 0, text_end_offset: 0, text_total_length: 0, has_more: false,
        })
      }
      const len = Array.from(found.summary_text).length
      return this.ok(id, method, {
        summary_uid: summaryUid,
        found: true,
        content_state: 'ready',
        format: 'markdown',
        text: found.summary_text,
        text_start_offset: 0,
        text_end_offset: len,
        text_total_length: len,
        has_more: false,
      })
    }
    if (method === 'mp.data.recording.resolveSpeakers') {
      const reqItems = Array.isArray(params.items) ? (params.items as Array<{ item_id: string; query: string }>) : []
      const allSpeakers = this.recordings.flatMap((r) => r.speakers)
      const uniqueByUid = new Map(allSpeakers.map((s) => [s.speaker_uid, s]))
      return this.ok(id, method, {
        items: reqItems.map((it) => {
          const q = String(it.query ?? '').toLowerCase()
          const candidates = [...uniqueByUid.values()]
            .filter((s) => s.display_name.toLowerCase().includes(q))
            .map((s) => ({ speaker_uid: s.speaker_uid, display_name: s.display_name, ...(s.user_ref ? { user_ref: s.user_ref } : {}) }))
          return { item_id: String(it.item_id ?? ''), candidates, has_more: false }
        }),
      })
    }
    return this.err(id, method, 'method_not_found', `Unknown recording method: ${method}`)
  }

  private handleCall(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('call:read')) {
      return this.err(id, method, 'permission_denied', 'Missing call:read permission')
    }
    const toPublic = (c: MockCallEntry) => ({
      call_uid: c.call_uid,
      started_at: c.started_at,
      duration_ms: c.duration_ms,
      direction: c.direction,
      connection_state: c.connection_state,
      media_type: c.media_type,
      result: c.result,
      participants: c.participants,
      participants_truncated: c.participants_truncated,
      transcript_state: c.transcript_state,
      summary_state: c.summary_state,
      summary: c.summary,
    })

    if (method === 'mp.data.call.query') {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 50) : 20
      return this.ok(id, method, { items: this.calls.slice(0, limit).map(toPublic), has_more: this.calls.length > limit })
    }
    if (method === 'mp.data.call.batchGet') {
      const uids = Array.isArray(params.call_uids) ? params.call_uids.map(String) : []
      return this.ok(id, method, {
        items: uids.map((uid) => {
          const found = this.calls.find((c) => c.call_uid === uid)
          return { call_uid: uid, found: Boolean(found), ...(found ? { call: toPublic(found) } : {}) }
        }),
      })
    }
    if (method === 'mp.data.call.transcript') {
      const uid = String(params.call_uid ?? '')
      const found = this.calls.find((c) => c.call_uid === uid)
      if (!found) {
        return this.ok(id, method, { call_uid: uid, found: false, speakers: [], utterances: [], has_more: false })
      }
      return this.ok(id, method, {
        call_uid: found.call_uid,
        found: true,
        transcript_state: found.transcript_state,
        speakers: found.speakers,
        utterances: found.utterances,
        has_more: false,
      })
    }
    return this.err(id, method, 'method_not_found', `Unknown call method: ${method}`)
  }

  private handleChat(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('chat:read')) {
      return this.err(id, method, 'permission_denied', 'Missing chat:read permission')
    }
    const allowedConvs = this.getAllowedMockChats()
    const allowedByUid = new Map(allowedConvs.map((c) => [c.chat_session_uid, c]))

    const toPublicConv = (c: MockChatConversationEntry) => ({
      chat_session_uid: c.chat_session_uid,
      kind: c.kind,
      scopes: c.scopes,
      display_name: c.display_name,
      ...(c.participant_user_ref ? { participant_user_ref: c.participant_user_ref } : {}),
    })

    if (method === 'mp.data.chat.listConversations') {
      return this.ok(id, method, { items: allowedConvs.map(toPublicConv), has_more: false })
    }
    if (method === 'mp.data.chat.queryConversations') {
      const fromMs = typeof params.last_message_from === 'number' ? params.last_message_from : 0
      const beforeMs = typeof params.last_message_before === 'number' ? params.last_message_before : 0
      const items = allowedConvs
        .filter((c) => c.last_message_at >= fromMs && (beforeMs <= 0 || c.last_message_at < beforeMs))
        .map((c) => ({ ...toPublicConv(c), last_message_at: c.last_message_at }))
      return this.ok(id, method, { items, has_more: false })
    }
    if (method === 'mp.data.chat.resolveConversations') {
      const reqItems = Array.isArray(params.items) ? (params.items as Array<{ item_id: string; query: string }>) : []
      return this.ok(id, method, {
        items: reqItems.map((it) => {
          const q = String(it.query ?? '').toLowerCase()
          const candidates = allowedConvs.filter((c) => c.display_name.toLowerCase().includes(q)).map(toPublicConv)
          return { item_id: String(it.item_id ?? ''), candidates, has_more: false }
        }),
      })
    }
    if (method === 'mp.data.chat.queryMessages') {
      const reqUids = Array.isArray(params.chat_session_uids) ? params.chat_session_uids.map(String) : []
      const groups = reqUids
        .map((uid) => allowedByUid.get(uid))
        .filter((c): c is MockChatConversationEntry => Boolean(c))
        .map((c) => {
          const senders = c.messages.map((m) => ({
            sender_kind: m.sender_kind,
            sender_user_ref: m.sender_user_ref,
            sender_name: m.sender_name,
          }))
          const messages = c.messages.map((m, idx) => ({
            sequence: m.sequence,
            sender_index: idx,
            message_at: m.message_at,
            record_state: m.record_state,
            text_content: m.text_content,
          }))
          return { chat_session_uid: c.chat_session_uid, senders, messages }
        })
      return this.ok(id, method, { items: groups, has_more: false })
    }
    if (method === 'mp.data.chat.searchMessages') {
      const keyword = String(params.keyword ?? '').toLowerCase()
      const reqUids = Array.isArray(params.chat_session_uids) ? new Set(params.chat_session_uids.map(String)) : null
      const hits: Array<Record<string, unknown>> = []
      for (const conv of allowedConvs) {
        if (reqUids && reqUids.size > 0 && !reqUids.has(conv.chat_session_uid)) continue
        for (const m of conv.messages) {
          if (!keyword || m.text_content.toLowerCase().includes(keyword)) {
            hits.push({
              chat_session_uid: conv.chat_session_uid,
              sequence: m.sequence,
              sender_kind: m.sender_kind,
              sender_user_ref: m.sender_user_ref,
              sender_name: m.sender_name,
              message_at: m.message_at,
              matched_fields: ['text_content'],
              snippet: m.text_content,
            })
          }
        }
      }
      return this.ok(id, method, { items: hits, has_more: false })
    }
    if (method === 'mp.data.chat.batchGetMessages') {
      const reqItems = Array.isArray(params.items)
        ? (params.items as Array<{ item_id: string; chat_session_uid: string; sequence: number }>)
        : []
      return this.ok(id, method, {
        items: reqItems.map((it) => {
          const conv = allowedByUid.get(String(it.chat_session_uid ?? ''))
          const msg = conv?.messages.find((m) => m.sequence === Number(it.sequence))
          if (!conv || !msg) {
            return { item_id: String(it.item_id ?? ''), lookup_status: 'not_found' }
          }
          return {
            item_id: String(it.item_id ?? ''),
            lookup_status: 'found',
            message: {
              chat_session_uid: conv.chat_session_uid,
              sequence: msg.sequence,
              sender_kind: msg.sender_kind,
              sender_user_ref: msg.sender_user_ref,
              sender_name: msg.sender_name,
              message_at: msg.message_at,
              record_state: msg.record_state,
              text_content: msg.text_content,
            },
          }
        }),
      })
    }
    if (method === 'mp.data.chat.readContext') {
      const conv = allowedByUid.get(String(params.chat_session_uid ?? ''))
      const anchors = Array.isArray(params.sequences) ? params.sequences.map(Number) : []
      if (!conv) {
        return this.ok(id, method, { chat_session_uid: String(params.chat_session_uid ?? ''), senders: [], messages: [], anchor_sequences: [] })
      }
      return this.ok(id, method, {
        chat_session_uid: conv.chat_session_uid,
        senders: conv.messages.map((m) => ({ sender_kind: m.sender_kind, sender_user_ref: m.sender_user_ref, sender_name: m.sender_name })),
        messages: conv.messages.map((m, idx) => ({ sequence: m.sequence, sender_index: idx, message_at: m.message_at, record_state: m.record_state, text_content: m.text_content })),
        anchor_sequences: anchors.filter((seq) => conv.messages.some((m) => m.sequence === seq)),
      })
    }
    if (method === 'mp.data.chat.listMembers') {
      const conv = allowedByUid.get(String(params.chat_session_uid ?? ''))
      return this.ok(id, method, { items: conv?.members ?? [], has_more: false })
    }
    if (method === 'mp.data.chat.listMessageSources') {
      return this.ok(id, method, {
        items: allowedConvs.map((c) => ({
          chat_session_uid: c.chat_session_uid,
          kind: c.kind,
          accessible: true,
          version: '1',
          last_sequence: c.messages[c.messages.length - 1]?.sequence ?? 0,
        })),
        has_more: false,
      })
    }
    if (method === 'mp.data.chat.readMessageChanges') {
      const conv = allowedByUid.get(String(params.chat_session_uid ?? ''))
      if (!conv) {
        return this.ok(id, method, { state: 'unavailable', mode: 'incremental', items: [], has_more: false })
      }
      const items = conv.messages.map((m) => ({
        sequence: m.sequence,
        revision: m.revision,
        state: 'available',
        reasons: ['created'],
      }))
      return this.ok(id, method, {
        state: 'ready',
        mode: 'incremental',
        items,
        has_more: false,
        checkpoint: `cp_${conv.chat_session_uid}_${conv.messages[conv.messages.length - 1]?.sequence ?? 0}`,
      })
    }
    if (method === 'mp.data.chat.readMessageContent') {
      const conv = allowedByUid.get(String(params.chat_session_uid ?? ''))
      const seq = Number(params.sequence)
      const msg = conv?.messages.find((m) => m.sequence === seq)
      const text = msg?.text_content ?? ''
      const totalRunes = Array.from(text).length
      return this.ok(id, method, {
        chat_session_uid: String(params.chat_session_uid ?? ''),
        sequence: seq,
        revision: String(msg?.revision ?? 1),
        text,
        offset: 0,
        next_offset: totalRunes,
        total_runes: totalRunes,
        has_more: false,
      })
    }
    return this.err(id, method, 'method_not_found', `Unknown chat method: ${method}`)
  }

  private handlePipeline(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('pipeline:run')) {
      return this.err(id, method, 'permission_denied', 'Missing pipeline:run permission')
    }

    if (method === 'mp.pipeline.list') {
      // Strictly aligned with jotmo-backend validateMiniAppListPipelinesInput: no client filter params allowed.
      if (Object.keys(params).length > 0) {
        return this.err(id, method, 'invalid_request', 'mp.pipeline.list does not accept client parameters')
      }
      return this.ok(id, method, { pipelines: [...this.pipelines.values()] })
    }

    if (method === 'mp.pipeline.trigger') {
      const allowedTriggerKeys = new Set(['pipeline_id', 'mode', 'range_days', 'reset_watermark', 'async', 'idempotency_key'])
      for (const k of Object.keys(params)) {
        if (!allowedTriggerKeys.has(k)) {
          return this.err(id, method, 'invalid_request', `Unsupported parameter for mp.pipeline.trigger: ${k}`)
        }
      }
      if (params.async !== undefined && params.async !== true) {
        return this.err(id, method, 'invalid_request', 'mp.pipeline.trigger async must be true when provided')
      }
      const pipelineId = typeof params.pipeline_id === 'string' ? params.pipeline_id.trim() : ''
      const pipeline = this.pipelines.get(pipelineId)
      if (!pipeline) {
        return this.err(id, method, 'invalid_request', `Unknown pipeline_id: ${pipelineId}`)
      }
      if (pipeline.state.paused_reason || !pipeline.state.enabled) {
        return this.err(id, method, 'pipeline_paused', `后台管线 ${pipelineId} 当前已暂停，请在设置中恢复后再试`)
      }
      if (this.busyPipelines.has(pipelineId)) {
        return this.err(id, method, 'pipeline_busy', `后台管线 ${pipelineId} 正在执行中，请稍后再试`)
      }
      const allowedModes = new Set(['incremental', 'backfill', 'manual_backfill', 'full', 'schedule'])
      const mode = typeof params.mode === 'string' && params.mode.trim() !== '' ? params.mode.trim() : 'incremental'
      if (!allowedModes.has(mode)) {
        return this.err(id, method, 'invalid_request', `Unsupported pipeline trigger mode: ${mode}`)
      }
      let rangeDays = 0
      if (params.range_days !== undefined) {
        if (typeof params.range_days !== 'number' || !Number.isInteger(params.range_days) || params.range_days < 0 || params.range_days > 3660) {
          return this.err(id, method, 'invalid_request', 'range_days must be an integer between 0 and 3660')
        }
        rangeDays = params.range_days
      }
      if (params.reset_watermark !== undefined && typeof params.reset_watermark !== 'boolean') {
        return this.err(id, method, 'invalid_request', 'reset_watermark must be a boolean')
      }
      if (params.idempotency_key !== undefined) {
        if (typeof params.idempotency_key !== 'string' || params.idempotency_key.trim() === '' || params.idempotency_key.trim().length > 128) {
          return this.err(id, method, 'invalid_request', 'idempotency_key must be a non-empty string <= 128 chars')
        }
      }
      const isBackfill = mode === 'backfill' || mode === 'manual_backfill' || mode === 'full' || rangeDays > 0
      if (isBackfill) {
        const confirmed = this.confirmAction('pipeline_backfill', { count: 1, titles: [pipeline.name ?? pipelineId] })
        if (!confirmed) {
          return this.err(id, method, 'confirmation_rejected', '用户取消了历史全量回溯')
        }
      }
      this.pipelineRunSeq += 1
      const now = this.now()
      const processedItems = this.records.length + this.recordings.length
      const newDocsCount = Math.min(3, processedItems)
      const run: MiniAppPipelineRun = {
        run_id: `run_mock_${this.pipelineRunSeq}`,
        pipeline_id: pipelineId,
        mode,
        status: 'succeeded',
        progress_pct: 100,
        processed_items: processedItems,
        total_items: processedItems,
        llm_calls: 1,
        new_docs_count: newDocsCount,
        ...(rangeDays > 0 ? { range_days: rangeDays } : {}),
        ...(typeof params.idempotency_key === 'string' ? { idempotency_key: params.idempotency_key.trim() } : {}),
        started_at: now,
        finished_at: now + 120,
        updated_at: now + 120,
      }
      this.pipelineRuns.set(run.run_id, run)
      pipeline.state.daily_calls_used += 1
      pipeline.state.last_run_id = run.run_id
      pipeline.state.last_run_status = run.status
      pipeline.state.last_run_at = now
      pipeline.state.total_docs_written += newDocsCount
      pipeline.state.version += 1
      pipeline.state.updated_at = now + 120
      pipeline.latest_run = run
      return this.ok(id, method, { run })
    }

    if (method === 'mp.pipeline.cancel') {
      for (const k of Object.keys(params)) {
        if (k !== 'pipeline_id' && k !== 'run_id') {
          return this.err(id, method, 'invalid_request', `Unsupported parameter for mp.pipeline.cancel: ${k}`)
        }
      }
      const runId = typeof params.run_id === 'string' ? params.run_id.trim() : ''
      const pipelineId = typeof params.pipeline_id === 'string' ? params.pipeline_id.trim() : ''
      if (!runId && !pipelineId) {
        return this.err(id, method, 'invalid_request', 'pipeline_id or run_id is required')
      }
      if (pipelineId) {
        this.busyPipelines.delete(pipelineId)
      }
      const existing = runId
        ? this.pipelineRuns.get(runId)
        : [...this.pipelineRuns.values()].reverse().find((r) => r.pipeline_id === pipelineId)
      if (!existing) {
        return this.err(id, method, 'invalid_request', `No pipeline run found to cancel (${runId || pipelineId})`)
      }
      const now = this.now()
      const canceledRun: MiniAppPipelineRun = {
        ...existing,
        status: 'canceled',
        cancel_requested: true,
        finished_at: now,
        updated_at: now,
      }
      this.pipelineRuns.set(existing.run_id, canceledRun)
      const p = this.pipelines.get(existing.pipeline_id)
      if (p) {
        p.latest_run = canceledRun
        p.state.last_run_id = canceledRun.run_id
        p.state.last_run_status = canceledRun.status
        p.state.updated_at = now
      }
      return this.ok(id, method, { run: canceledRun })
    }

    if (method === 'mp.pipeline.getStatus') {
      for (const k of Object.keys(params)) {
        if (k !== 'pipeline_id' && k !== 'run_id' && k !== 'limit') {
          return this.err(id, method, 'invalid_request', `Unsupported parameter for mp.pipeline.getStatus: ${k}`)
        }
      }
      const filterPipelineId = typeof params.pipeline_id === 'string' ? params.pipeline_id.trim() : ''
      const filterRunId = typeof params.run_id === 'string' ? params.run_id.trim() : ''
      const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0
        ? Math.min(params.limit, ARKME_MINIAPP_LIMITS.maxQueryPageSize)
        : 20
      const run = filterRunId ? this.pipelineRuns.get(filterRunId) : undefined
      const effectivePipelineId = filterPipelineId || run?.pipeline_id || ''
      const state = effectivePipelineId ? this.pipelines.get(effectivePipelineId)?.state : undefined
      const runs = [...this.pipelineRuns.values()]
        .filter((r) => (!filterPipelineId || r.pipeline_id === filterPipelineId) && (!filterRunId || r.run_id === filterRunId))
        .slice(-limit)
      return this.ok(id, method, {
        ...(run ? { run } : {}),
        ...(state ? { state } : {}),
        runs,
      })
    }

    return this.err(id, method, 'method_not_found', `Unknown pipeline method: ${method}`)
  }

  private handleStorage(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (!this.granted.has('storage:private')) {
      return this.err(id, method, 'permission_denied', 'Missing storage:private permission')
    }

    // Check migration client timeout (5s)
    if (this.migrationStartedAtMs !== null && this.now() - this.migrationStartedAtMs > ARKME_MINIAPP_LIMITS.migrationClientTimeoutMs) {
      this.rollbackMigration()
      return this.err(id, method, 'migration_timeout', 'Storage migration exceeded 5s timeout and was rolled back')
    }

    if (method === 'mp.storage.getMeta') {
      const merged = this.currentStorageView()
      const bytesUsed = [...merged.values()].reduce((acc, v) => acc + Buffer.byteLength(v, 'utf8'), 0)
      return this.ok(id, method, {
        schema_version: this.storedSchemaVersion,
        bytes_used: bytesUsed,
        bytes_limit: ARKME_MINIAPP_LIMITS.maxStorageBytesPerApp,
        key_count: merged.size,
        key_limit: ARKME_MINIAPP_LIMITS.maxStorageKeysPerApp,
      })
    }

    if (method === 'mp.storage.get') {
      const keys = Array.isArray(params.keys) ? (params.keys as string[]) : []
      if (keys.length > ARKME_MINIAPP_LIMITS.maxStorageBatchKeys) {
        return this.err(id, method, 'invalid_request', `单次最多读取 ${ARKME_MINIAPP_LIMITS.maxStorageBatchKeys} 个 key`)
      }
      const view = this.currentStorageView()
      const items: Record<string, string | null> = {}
      for (const k of keys) {
        items[k] = view.has(k) ? (view.get(k) ?? null) : null
      }
      const payloadBytes = Buffer.byteLength(JSON.stringify(items), 'utf8')
      if (payloadBytes > ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes) {
        return this.err(id, method, 'payload_too_large', '单次读取响应超过 192 KiB 限制，请分批读取')
      }
      return this.ok(id, method, { items })
    }

    if (method === 'mp.storage.listKeys') {
      const prefix = typeof params.prefix === 'string' ? params.prefix : ''
      const keys = [...this.currentStorageView().keys()].filter((k) => k.startsWith(prefix)).sort()
      return this.ok(id, method, { keys })
    }

    if (method === 'mp.storage.set' || method === 'mp.storage.remove') {
      // Cross-device storage schema version fence
      if (this.targetSchemaVersion < this.storedSchemaVersion) {
        return this.err(id, method, 'storage_schema_outdated', '当前小程序版本过旧，请更新后再写入', {
          stored_schema_version: this.storedSchemaVersion,
        })
      }

      if (method === 'mp.storage.set') {
        const items = (params.items && typeof params.items === 'object' ? params.items : {}) as Record<string, string>
        const entries = Object.entries(items)
        if (entries.length > ARKME_MINIAPP_LIMITS.maxStorageBatchKeys) {
          return this.err(id, method, 'invalid_request', `单次最多写入 ${ARKME_MINIAPP_LIMITS.maxStorageBatchKeys} 个 key`)
        }
        if (Buffer.byteLength(JSON.stringify(items), 'utf8') > ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes) {
          return this.err(id, method, 'payload_too_large', '单次写入载荷超过 192 KiB 限制，请分批写入')
        }
        const nextView = this.currentStorageView()
        for (const [k, v] of entries) {
          if (Buffer.byteLength(v, 'utf8') > ARKME_MINIAPP_LIMITS.maxStorageValueBytes) {
            return this.err(id, method, 'quota_exceeded', `单值超过 ${ARKME_MINIAPP_LIMITS.maxStorageValueBytes} bytes 上限`)
          }
          nextView.set(k, v)
        }
        const totalBytes = [...nextView.values()].reduce((acc, v) => acc + Buffer.byteLength(v, 'utf8'), 0)
        if (nextView.size > ARKME_MINIAPP_LIMITS.maxStorageKeysPerApp || totalBytes > ARKME_MINIAPP_LIMITS.maxStorageBytesPerApp) {
          return this.err(id, method, 'quota_exceeded', '私有存储超出容量或 key 数量配额')
        }
        for (const [k, v] of entries) {
          if (this.stagingWrites !== null) this.stagingWrites.set(k, v)
          else this.liveStorage.set(k, v)
        }
        return this.ok(id, method, { bytes_used: totalBytes, key_count: nextView.size })
      } else {
        const keys = Array.isArray(params.keys) ? (params.keys as string[]) : []
        for (const k of keys) {
          if (this.stagingWrites !== null) this.stagingWrites.set(k, null)
          else this.liveStorage.delete(k)
        }
        const view = this.currentStorageView()
        const totalBytes = [...view.values()].reduce((acc, v) => acc + Buffer.byteLength(v, 'utf8'), 0)
        return this.ok(id, method, { bytes_used: totalBytes, key_count: view.size })
      }
    }

    if (method === 'mp.storage.commitMigration') {
      const fromVersion = Number(params.from_version)
      const toVersion = Number(params.to_version)
      if (this.stagingWrites === null || fromVersion !== this.storedSchemaVersion || toVersion !== this.targetSchemaVersion) {
        this.rollbackMigration()
        return this.err(id, method, 'version_conflict', 'Storage migration CAS mismatch')
      }
      this.liveStorage = this.currentStorageView()
      this.storedSchemaVersion = toVersion
      this.stagingWrites = null
      this.migrationStartedAtMs = null
      return this.ok(id, method, { committed: true, stored_schema_version: this.storedSchemaVersion })
    }

    return this.err(id, method, 'method_not_found', `Unknown storage method: ${method}`)
  }

  private currentStorageView(): Map<string, string> {
    if (this.stagingWrites === null) return new Map(this.liveStorage)
    const view = new Map(this.snapshotStorage ?? this.liveStorage)
    for (const [k, v] of this.stagingWrites.entries()) {
      if (v === null) view.delete(k)
      else view.set(k, v)
    }
    return view
  }

  private rollbackMigration(): void {
    if (this.snapshotStorage !== null) {
      this.liveStorage = new Map(this.snapshotStorage)
    }
    this.stagingWrites = null
    this.migrationStartedAtMs = null
  }

  private handleArrangement(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (method === 'mp.data.arrangement.query') {
      if (!this.granted.has('arrangement:read')) return this.err(id, method, 'permission_denied', 'Missing arrangement:read')
      const limit = params.limit === undefined ? ARKME_MINIAPP_LIMITS.defaultQueryPageSize : Number(params.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > ARKME_MINIAPP_LIMITS.maxQueryPageSize) {
        return this.err(id, method, 'invalid_request', `limit 必须在 1..${ARKME_MINIAPP_LIMITS.maxQueryPageSize} 之间`)
      }
      const offset = params.page_cursor ? Number(params.page_cursor) : 0
      const range = this.granted.get('arrangement:read')?.range ?? 'created_by_app'
      const all = [...this.arrangements.values()].filter((it) => range === 'all' || it.source_app === this.extensionId)
      const page = all.slice(offset, offset + limit)
      const nextOffset = offset + page.length
      return this.ok(id, method, {
        items: page,
        has_more: nextOffset < all.length,
        ...(nextOffset < all.length ? { next_page_cursor: String(nextOffset) } : {}),
      })
    }

    if (method === 'mp.data.arrangement.batchGet') {
      if (!this.granted.has('arrangement:read')) return this.err(id, method, 'permission_denied', 'Missing arrangement:read')
      const uids = Array.isArray(params.arrangement_uids) ? (params.arrangement_uids as string[]) : []
      if (uids.length < 1 || uids.length > ARKME_MINIAPP_LIMITS.maxWriteBatchItems) {
        return this.err(id, method, 'invalid_request', `arrangement_uids 长度必须在 1..${ARKME_MINIAPP_LIMITS.maxWriteBatchItems}`)
      }
      const range = this.granted.get('arrangement:read')?.range ?? 'created_by_app'
      const items = uids.map((uid) => {
        const candidate = this.arrangements.get(uid)
        const visible = candidate && (range === 'all' || candidate.source_app === this.extensionId) ? candidate : undefined
        return { arrangement_uid: uid, found: Boolean(visible), ...(visible ? { arrangement: visible } : {}) }
      })
      return this.ok(id, method, { items })
    }

    if (method === 'mp.data.arrangement.create' || method === 'mp.data.arrangement.update' || method === 'mp.data.arrangement.transition') {
      if (!this.granted.has('arrangement:write')) return this.err(id, method, 'permission_denied', 'Missing arrangement:write')
      const retryAfterMs = this.consumeWriteRateLimit()
      if (retryAfterMs !== null) {
        return this.err(id, method, 'rate_limited', '写入频率超限', { retry_after_ms: retryAfterMs })
      }
      const rawItems = Array.isArray(params.items) ? (params.items as Array<Record<string, unknown>>) : []
      if (rawItems.length < 1 || rawItems.length > ARKME_MINIAPP_LIMITS.maxWriteBatchItems) {
        return this.err(id, method, 'invalid_request', `单次批量写入条数必须在 1..${ARKME_MINIAPP_LIMITS.maxWriteBatchItems}`)
      }

      if (method === 'mp.data.arrangement.create') {
        const now = Date.now()
        const results = rawItems.map((it, idx) => {
          const uid = `arr_new_${now}_${idx}`
          const record: MiniAppArrangementItem = {
            arrangement_uid: uid,
            version: 1,
            title: String(it.title ?? ''),
            status: 'following',
            reminder_enabled: false,
            source_app: this.extensionId,
            created_at: now,
            updated_at: now,
          }
          this.arrangements.set(uid, record)
          return { item_id: String(it.item_id ?? `i_${idx}`), status: 'succeeded', arrangement: record }
        })
        return this.ok(id, method, { items: results })
      }

      const range = this.granted.get('arrangement:write')?.range ?? 'created_by_app'
      if (rawItems.length > ARKME_MINIAPP_LIMITS.batchUpdateConfirmThreshold) {
        const confirmed = this.confirmAction('batch_update', {
          count: rawItems.length,
          titles: rawItems.slice(0, 3).map((it) => this.arrangements.get(String(it.arrangement_uid ?? ''))?.title ?? ''),
        })
        if (!confirmed) return this.err(id, method, 'confirmation_rejected', '用户取消了大批量修改')
      }

      const results: Array<Record<string, unknown>> = []
      for (let idx = 0; idx < rawItems.length; idx++) {
        const it = rawItems[idx]!
        const itemId = String(it.item_id ?? `i_${idx}`)
        const uid = String(it.arrangement_uid ?? '')
        const existing = this.arrangements.get(uid)
        if (!existing) return this.err(id, method, 'invalid_request', `Arrangement not found: ${uid}`)
        if (range === 'created_by_app' && existing.source_app !== this.extensionId) {
          return this.err(id, method, 'permission_denied', '仅允许修改本小程序创建的安排')
        }
        if (method === 'mp.data.arrangement.update') {
          if (Number(it.expected_version) !== existing.version) {
            return this.err(id, method, 'version_conflict', 'Arrangement version conflict', { current_version: existing.version })
          }
          const next: MiniAppArrangementItem = {
            ...existing,
            ...(typeof it.title === 'string' ? { title: it.title } : {}),
            ...(typeof it.description === 'string' ? { description: it.description } : {}),
            ...(typeof it.due_at === 'number' ? { due_at: it.due_at } : {}),
            version: existing.version + 1,
            updated_at: Date.now(),
          }
          this.arrangements.set(uid, next)
          results.push({ item_id: itemId, status: 'succeeded', arrangement: next })
        } else {
          if (it.expected_status !== existing.status) {
            return this.err(id, method, 'version_conflict', 'Arrangement status changed', { current_status: existing.status })
          }
          const targetStatus = it.target_status
          if (targetStatus !== 'identified' && targetStatus !== 'following' && targetStatus !== 'completed') {
            return this.err(id, method, 'invalid_request', `Invalid target_status: ${String(targetStatus)}`)
          }
          const next: MiniAppArrangementItem = {
            ...existing,
            status: targetStatus,
            version: existing.version + 1,
            updated_at: Date.now(),
          }
          this.arrangements.set(uid, next)
          results.push({ item_id: itemId, status: 'succeeded', arrangement: next })
        }
      }
      return this.ok(id, method, { items: results })
    }

    if (method === 'mp.data.arrangement.delete') {
      if (!this.granted.has('arrangement:delete')) return this.err(id, method, 'permission_denied', 'Missing arrangement:delete')
      const retryAfterMs = this.consumeWriteRateLimit()
      if (retryAfterMs !== null) {
        return this.err(id, method, 'rate_limited', '写入频率超限', { retry_after_ms: retryAfterMs })
      }
      const rawItems = Array.isArray(params.items) ? (params.items as Array<Record<string, unknown>>) : []
      if (rawItems.length < 1 || rawItems.length > ARKME_MINIAPP_LIMITS.maxWriteBatchItems) {
        return this.err(id, method, 'invalid_request', `删除条数必须在 1..${ARKME_MINIAPP_LIMITS.maxWriteBatchItems}`)
      }
      const confirmed = this.confirmAction('delete', {
        count: rawItems.length,
        titles: rawItems.slice(0, 3).map((it) => this.arrangements.get(String(it.arrangement_uid ?? ''))?.title ?? String(it.arrangement_uid ?? '')),
      })
      if (!confirmed) return this.err(id, method, 'confirmation_rejected', '用户取消了删除操作')
      const range = this.granted.get('arrangement:delete')?.range ?? 'created_by_app'
      const results: Array<Record<string, unknown>> = []
      for (let idx = 0; idx < rawItems.length; idx++) {
        const it = rawItems[idx]!
        const itemId = String(it.item_id ?? `i_${idx}`)
        const uid = String(it.arrangement_uid ?? '')
        const existing = this.arrangements.get(uid)
        if (!existing) {
          results.push({ item_id: itemId, status: 'rejected', reason: 'not_found' })
          continue
        }
        if (range === 'created_by_app' && existing.source_app !== this.extensionId) {
          return this.err(id, method, 'permission_denied', '仅允许删除本小程序创建的安排')
        }
        if (it.expected_status !== existing.status) {
          return this.err(id, method, 'version_conflict', 'Arrangement status changed', { current_status: existing.status })
        }
        const deleted: MiniAppArrangementItem = { ...existing, status: 'deleted', version: existing.version + 1, updated_at: Date.now() }
        this.arrangements.delete(uid)
        results.push({ item_id: itemId, status: 'succeeded', arrangement: deleted })
      }
      return this.ok(id, method, { items: results })
    }

    return this.err(id, method, 'method_not_found', `Unknown arrangement method: ${method}`)
  }

  private ok(id: string, method: string, data: unknown): MiniAppBridgeResponseEnvelope {
    return { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } }
  }

  private err(id: string, method: string, code: MiniAppBridgeErrorCode, message: string, meta: Record<string, unknown> = {}): MiniAppBridgeResponseEnvelope {
    return { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta } }
  }
}

/**
 * SDK helper wrapping `mp.storage.set` with automatic chunking so callers never
 * exceed the 20-key / 192 KiB bridge batch guardrail.
 */
export function chunkStorageSetBatches(items: Record<string, string>): Array<Record<string, string>> {
  const batches: Array<Record<string, string>> = []
  let current: Record<string, string> = {}
  let currentKeys = 0
  let currentBytes = 2 // "{}"

  for (const [key, value] of Object.entries(items)) {
    const entryBytes = Buffer.byteLength(JSON.stringify(key), 'utf8') + Buffer.byteLength(JSON.stringify(value), 'utf8') + 2
    if (
      currentKeys > 0 &&
      (currentKeys >= ARKME_MINIAPP_LIMITS.maxStorageBatchKeys || currentBytes + entryBytes > ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes)
    ) {
      batches.push(current)
      current = {}
      currentKeys = 0
      currentBytes = 2
    }
    current[key] = value
    currentKeys += 1
    currentBytes += entryBytes
  }
  if (currentKeys > 0) batches.push(current)
  return batches
}
