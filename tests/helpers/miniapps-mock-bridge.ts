import {
  ARKME_MINIAPP_LIMITS,
  type MiniAppArrangementItem,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeRequestEnvelope,
  type MiniAppBridgeResponseEnvelope,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRule,
  type MiniAppNotificationScheduleSpec,
  type MiniAppPermissionRange,
  type MiniAppPermissionScope,
  type MiniAppStorageMigrationState,
  type MiniAppThemeTokensV1,
} from '../../src/miniapps/types.js'

export type MockMiniAppScenario = 'default' | 'empty' | 'stress_1000' | 'edge_text' | 'fault_inject'

export interface MockMiniAppBridgeOptions {
  extensionId?: string
  appVersion?: string
  scenario?: MockMiniAppScenario
  grantedPermissions?: Array<{ scope: MiniAppPermissionScope; range?: MiniAppPermissionRange; allowed_team_ids?: number[] }>
  declaredPermissions?: MiniAppPermissionScope[]
  storedSchemaVersion?: number
  targetSchemaVersion?: number
  now?: () => number
  confirmAction?: (action: 'delete' | 'batch_update', summary: { count: number; titles: string[] }) => boolean
  confirmNotificationPermission?: (reason: string) => boolean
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

export class MockMiniAppBridge {
  private readonly extensionId: string
  private readonly appVersion: string
  private readonly scenario: MockMiniAppScenario
  private readonly granted: Map<MiniAppPermissionScope, MiniAppPermissionRange | undefined>
  private readonly grantedTeamIds: Map<MiniAppPermissionScope, number[]>
  private readonly declared: Set<MiniAppPermissionScope>
  private readonly confirmAction: (action: 'delete' | 'batch_update', summary: { count: number; titles: string[] }) => boolean
  private readonly confirmNotificationPermission: (reason: string) => boolean
  private readonly now: () => number

  private arrangements: Map<string, MiniAppArrangementItem>
  private liveStorage = new Map<string, string>()
  private teamCollections = new Map<number, { docs: Map<string, Record<string, unknown>>; seq: number }>()
  private notificationRules = new Map<string, MiniAppNotificationRule>()
  private notifications: MiniAppNotificationRecord[] = []
  private notificationPromptDismissedInSession = false
  private activityPaused = false
  private activitySeqCounter = 0
  private activities = new Map<string, { activityId: string; kind: string; lastSeq: number; totalActions: number; ended: boolean }>()
  private storedSchemaVersion: number
  private readonly targetSchemaVersion: number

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
    this.confirmNotificationPermission = options.confirmNotificationPermission ?? (() => this.scenario !== 'fault_inject')

    const defaultGrants: Array<{ scope: MiniAppPermissionScope; range?: MiniAppPermissionRange; allowed_team_ids?: number[] }> =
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

    this.granted = new Map(defaultGrants.map((g) => [g.scope, g.range]))
    this.grantedTeamIds = new Map(
      defaultGrants
        .filter((g) => g.range === 'selected_teams' && Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0)
        .map((g) => [g.scope, [...g.allowed_team_ids!]]),
    )
    this.declared = new Set<MiniAppPermissionScope>([
      ...this.granted.keys(),
      ...(options.declaredPermissions ?? []),
    ])
    this.arrangements = new Map(buildScenarioArrangements(this.scenario, this.extensionId).map((item) => [item.arrangement_uid, item]))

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

  public setActivityPaused(paused: boolean): void {
    this.activityPaused = paused
  }

  private handleActivity(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const granted = this.granted.has('activity:write')
    if (method === 'mp.activity.capabilities') {
      return this.ok(id, method, { supported: true, version: 2, granted, paused: this.activityPaused })
    }
    if (!granted) {
      return this.ok(id, method, {
        ok: false,
        ...(method === 'mp.activity.end' ? { activity_id: String(params.activity_id ?? '') } : {}),
        queued: false,
        granted: false,
        reason: 'permission_denied',
      })
    }
    if (this.activityPaused) {
      return this.ok(id, method, {
        ok: false,
        ...(method === 'mp.activity.end' ? { activity_id: String(params.activity_id ?? '') } : {}),
        queued: false,
        granted: true,
        reason: 'policy_paused',
      })
    }
    if (method === 'mp.activity.begin') {
      const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
      if (!kind) return this.ok(id, method, { ok: false, queued: false, granted: true, reason: 'invalid_kind' })
      this.activitySeqCounter += 1
      const activityId = `act_mock_${this.activitySeqCounter}`
      this.activities.set(activityId, { activityId, kind, lastSeq: 0, totalActions: 0, ended: false })
      return this.ok(id, method, { ok: true, activity_id: activityId, queued: true, granted: true })
    }
    if (method === 'mp.activity.emit') {
      const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
      if (!kind) return this.ok(id, method, { ok: false, queued: false, granted: true, reason: 'invalid_kind' })
      const requestedId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
      let rec = requestedId ? this.activities.get(requestedId) : [...this.activities.values()].reverse().find((a) => !a.ended)
      if (requestedId && (!rec || rec.ended)) {
        return this.ok(id, method, { ok: false, queued: false, granted: true, reason: 'unknown_activity' })
      }
      if (!rec) {
        this.activitySeqCounter += 1
        const activityId = `act_mock_${this.activitySeqCounter}`
        rec = { activityId, kind, lastSeq: 0, totalActions: 0, ended: false }
        this.activities.set(activityId, rec)
      }
      rec.lastSeq += 1
      rec.totalActions += 1
      return this.ok(id, method, { ok: true, queued: true, seq: rec.lastSeq, granted: true })
    }
    if (method === 'mp.activity.end') {
      const activityId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
      const rec = this.activities.get(activityId)
      if (!rec) return this.ok(id, method, { ok: false, activity_id: activityId, queued: false, granted: true, reason: 'unknown_activity' })
      if (rec.ended) return this.ok(id, method, { ok: true, activity_id: activityId, queued: false, total_actions: rec.totalActions, granted: true, reason: 'already_ended' })
      rec.ended = true
      return this.ok(id, method, { ok: true, activity_id: activityId, queued: true, total_actions: rec.totalActions, granted: true })
    }
    return this.err(id, method, 'method_not_found', `Unsupported activity method: ${method}`)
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
    if (method === 'mp.ui.getTheme') {
      return this.ok(id, method, DEFAULT_THEME)
    }
    if (method === 'mp.ui.shareMiniApp') {
      // Strictly zero custom payload: always shares fixed card only.
      return this.ok(id, method, { shared: true, extension_id: this.extensionId, card: `#miniapp:${this.extensionId}` })
    }
    if (method === 'mp.ui.openTaskForm') {
      const code = typeof params.code === 'string' ? params.code : ''
      if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) {
        return this.err(id, method, 'invalid_request', '表单 code 格式无效（仅允许 4..64 位字母、数字、下划线或连字符）')
      }
      return this.ok(id, method, { opened: true, code, url: `https://app.jotmo.cc/f/${code}` })
    }

    if (method.startsWith('mp.storage.')) {
      return this.handleStorage(id, method, params)
    }
    if (method.startsWith('mp.teamCollection.')) {
      return this.handleTeamCollection(id, method, params)
    }
    if (method.startsWith('mp.data.arrangement.')) {
      return this.handleArrangement(id, method, params)
    }
    if (method.startsWith('mp.data.event.')) {
      return this.handleEvent(id, method, params)
    }
    if (method.startsWith('mp.data.teamAgent.')) {
      return this.handleTeamAgent(id, method, params)
    }
    if (method.startsWith('mp.data.teamIntake.')) {
      return this.handleTeamIntake(id, method, params)
    }
    if (method.startsWith('mp.notification.')) {
      return this.handleNotification(id, method, params)
    }
    if (method.startsWith('mp.activity.')) {
      return this.handleActivity(id, method, params)
    }
    if (method === 'mp.ai.complete') {
      return this.err(id, method, 'bridge_unsupported', 'mp.ai.complete opens in P2')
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
      bridgeVersion: '1.0.0',
      extension_id: this.extensionId,
      app_version: this.appVersion,
      theme: DEFAULT_THEME,
      storage_migration: migration,
      granted_permissions: [...this.granted.entries()].map(([scope, range]) => ({
        scope,
        ...(range ? { range } : {}),
        ...(range === 'selected_teams' && this.grantedTeamIds.has(scope) ? { allowed_team_ids: [...this.grantedTeamIds.get(scope)!] } : {}),
      })),
    }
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
      const range = this.granted.get('arrangement:read') ?? 'created_by_app'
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
      const range = this.granted.get('arrangement:read') ?? 'created_by_app'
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

      const range = this.granted.get('arrangement:write') ?? 'created_by_app'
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
      const range = this.granted.get('arrangement:delete') ?? 'created_by_app'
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

  private handleEvent(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const scopeMap: Record<string, MiniAppPermissionScope> = {
      'mp.data.event.catalog.list': 'event:read',
      'mp.data.event.stream.query': 'event:read',
      'mp.data.event.detail.get': 'event:read',
      'mp.data.event.note.create': 'event:write',
      'mp.data.event.record.feedback': 'event:write',
      'mp.data.event.subscription.set': 'event:write',
      'mp.data.event.rule.draft': 'event:write',
      'mp.data.event.rule.confirm': 'event:write',
      'mp.data.event.rule.update': 'event:write',
      'mp.data.event.rule.delete': 'event:write',
      'mp.data.event.settings.getSourceScope': 'event:manage',
      'mp.data.event.settings.setSourceScope': 'event:manage',
      'mp.data.event.model.list': 'event:manage',
      'mp.data.event.model.mutate': 'event:manage',
      'mp.data.event.process.trigger': 'event:manage',
      'mp.data.event.process.recalibrate': 'event:manage',
    }
    const requiredScope = scopeMap[method]
    if (!requiredScope) {
      return this.err(id, method, 'method_not_found', `Unknown event method: ${method}`)
    }
    const range = this.granted.get(requiredScope)
    if (!this.granted.has(requiredScope) || range !== 'all') {
      return this.err(id, method, 'permission_denied', `Missing ${requiredScope} (range=all)`)
    }
    const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== ''
    switch (method) {
      case 'mp.data.event.catalog.list':
        return this.ok(id, method, { subscribed: [], recommended: [], all: [], total: 0 })
      case 'mp.data.event.stream.query':
        return this.ok(id, method, { items: [], total: 0, has_more: false })
      case 'mp.data.event.detail.get':
        if (!nonEmpty(params.event_id)) return this.err(id, method, 'invalid_request', 'event.detail.get 需要非空 event_id')
        return this.ok(id, method, { event_id: String(params.event_id).trim(), event_name: 'Mock Event', records: [], has_more: false })
      case 'mp.data.event.note.create':
        if (!nonEmpty(params.text)) return this.err(id, method, 'invalid_request', 'event.note.create 需要非空 text')
        return this.ok(id, method, { ok: true })
      case 'mp.data.event.record.feedback':
        if (!nonEmpty(params.event_record_id) || !['dismiss', 'reclassify', 'edit_fields'].includes(String(params.action ?? '').trim())) {
          return this.err(id, method, 'invalid_request', 'event.record.feedback 需要合法的 event_record_id 与 action')
        }
        return this.ok(id, method, { ok: true })
      case 'mp.data.event.subscription.set':
        if (!nonEmpty(params.event_id) || typeof params.subscribed !== 'boolean') {
          return this.err(id, method, 'invalid_request', 'event.subscription.set 需要非空 event_id 与布尔值 subscribed')
        }
        return this.ok(id, method, { ok: true, event_id: String(params.event_id).trim(), subscribed: params.subscribed })
      case 'mp.data.event.rule.draft':
        if (!nonEmpty(params.message)) return this.err(id, method, 'invalid_request', 'event.rule.draft 需要非空 message')
        return this.ok(id, method, { draft_id: 'draft_mock_1', request_id: 'req_mock_1' })
      case 'mp.data.event.rule.confirm':
        if (!nonEmpty(params.draft_id) || !nonEmpty(params.request_id)) {
          return this.err(id, method, 'invalid_request', 'event.rule.confirm 需要非空 draft_id 与 request_id')
        }
        if (!this.confirmAction('batch_update', { count: 1, titles: [String(params.draft_id).trim()] })) {
          return this.err(id, method, 'confirmation_rejected', '用户取消了事件规则创建')
        }
        return this.ok(id, method, { ok: true, event_id: 'evt_custom_mock_1' })
      case 'mp.data.event.rule.update':
        if (!nonEmpty(params.event_id)) return this.err(id, method, 'invalid_request', 'event.rule.update 需要非空 event_id')
        return this.ok(id, method, { ok: true })
      case 'mp.data.event.rule.delete':
        if (!nonEmpty(params.event_id)) return this.err(id, method, 'invalid_request', 'event.rule.delete 需要非空 event_id')
        if (!this.confirmAction('delete', { count: 1, titles: [String(params.event_id).trim()] })) {
          return this.err(id, method, 'confirmation_rejected', '用户取消了删除自定义事件')
        }
        return this.ok(id, method, { ok: true })
      case 'mp.data.event.settings.getSourceScope':
        if (Object.keys(params).length > 0) return this.err(id, method, 'invalid_request', 'getEventSourceScope 不接受额外参数')
        return this.ok(id, method, { source_channels: [], options: [] })
      case 'mp.data.event.settings.setSourceScope':
        if (
          !Array.isArray(params.source_channels) ||
          params.source_channels.length === 0 ||
          !params.source_channels.every((channel) => typeof channel === 'string' && channel.trim() !== '')
        ) {
          return this.err(id, method, 'invalid_request', '至少需保留 1 个有效的事件识别数据渠道')
        }
        return this.ok(id, method, { ok: true, source_channels: params.source_channels })
      case 'mp.data.event.model.list':
        if (Object.keys(params).length > 0) return this.err(id, method, 'invalid_request', 'listEventModels 不接受额外参数')
        return this.ok(id, method, { items: [], automation_enabled: true })
      case 'mp.data.event.model.mutate':
        if (!['enable', 'select', 'activate', 'retry', 'disable'].includes(String(params.action ?? '').trim().toLowerCase()) || !nonEmpty(params.route_key)) {
          return this.err(id, method, 'invalid_request', 'event.model.mutate 需要合法的 action 与非空 route_key')
        }
        return this.ok(id, method, { accepted: true })
      case 'mp.data.event.process.trigger':
        return this.ok(id, method, { accepted: true })
      case 'mp.data.event.process.recalibrate': {
        if (params.range_key !== undefined && (typeof params.range_key !== 'string' || !['', '7d', '30d', 'all'].includes(params.range_key.trim()))) {
          return this.err(id, method, 'invalid_request', 'range_key 仅支持 7d、30d 或 all')
        }
        if (!this.confirmAction('batch_update', { count: 1, titles: [String(params.range_key ?? '30d')] })) {
          return this.err(id, method, 'confirmation_rejected', '用户取消了事件重新校准')
        }
        return this.ok(id, method, { accepted: true })
      }
      default:
        return this.err(id, method, 'method_not_found', `Unknown event method: ${method}`)
    }
  }

  private handleTeamAgent(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const scopeMap: Record<string, MiniAppPermissionScope> = {
      'mp.data.teamAgent.query': 'team_agent:read',
      'mp.data.teamAgent.mutate': 'team_agent:write',
      'mp.data.teamAgent.manage': 'team_agent:manage',
    }
    const requiredScope = scopeMap[method]
    if (!requiredScope) {
      return this.err(id, method, 'method_not_found', `Unknown teamAgent method: ${method}`)
    }
    const range = this.granted.get(requiredScope)
    const allowedTeamIds = this.grantedTeamIds.get(requiredScope)
    const validTeamRange = range === 'all' || (range === 'selected_teams' && Array.isArray(allowedTeamIds) && allowedTeamIds.length > 0)
    if (!this.granted.has(requiredScope) || !validTeamRange) {
      return this.err(id, method, 'permission_denied', `Missing ${requiredScope} (range=selected_teams|all)`)
    }
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (!action) {
      return this.err(id, method, 'invalid_request', `${method} 需要非空 action 字符串`)
    }
    if (params.payload !== undefined) {
      if (params.payload === null || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
        return this.err(id, method, 'invalid_request', `${method} 的 payload 必须为普通 JSON 对象`)
      }
      const proto = Object.getPrototypeOf(params.payload)
      if (proto !== Object.prototype && proto !== null) {
        return this.err(id, method, 'invalid_request', `${method} 的 payload 必须为普通 JSON 对象`)
      }
    }
    if (range === 'selected_teams') {
      if (action === 'invites/accept') {
        return this.err(id, method, 'permission_denied', '指定团队授权模式下不支持 invites/accept')
      }
      if (action !== 'teams/list') {
        const payloadObj = params.payload as Record<string, unknown> | undefined
        const teamId = typeof payloadObj?.team_id === 'number' && Number.isSafeInteger(payloadObj.team_id) && payloadObj.team_id > 0
          ? payloadObj.team_id
          : 0
        if (!teamId || !allowedTeamIds?.includes(teamId)) {
          return this.err(id, method, 'permission_denied', '当前团队未在已授权团队范围内')
        }
      }
    }
    if (method === 'mp.data.teamAgent.query') {
      if (action === 'teams/list') return this.ok(id, method, { teams: [], total: 0 })
      if (action === 'timeline/overview') return this.ok(id, method, { summary: {}, members: [], events: [], items: [], has_more: false })
      if (action === 'inputs/list') return this.ok(id, method, { items: [], total: 0, has_more: false })
      if (action === 'sop/overview') return this.ok(id, method, { policies: [], checks: [], compliance_rate: 1 })
      if (action === 'usage/overview') return this.ok(id, method, { total_tokens: 0, estimated_cost_usd: 0, by_member: [], by_model: [], daily: [] })
      if (action === 'security/alerts/list') return this.ok(id, method, { alerts: [], items: [], total: 0, unresolved_count: 0, has_more: false })
      return this.ok(id, method, { ok: true, action, items: [], total: 0 })
    }
    return this.ok(id, method, { ok: true, action, updated: true })
  }

  private handleTeamIntake(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const scopeMap: Record<string, MiniAppPermissionScope> = {
      'mp.data.teamIntake.query': 'team_intake:read',
      'mp.data.teamIntake.mutate': 'team_intake:write',
      'mp.data.teamIntake.manage': 'team_intake:manage',
    }
    const requiredScope = scopeMap[method]
    if (!requiredScope) {
      return this.err(id, method, 'method_not_found', `Unknown teamIntake method: ${method}`)
    }
    const range = this.granted.get(requiredScope)
    const allowedTeamIds = this.grantedTeamIds.get(requiredScope)
    const validTeamRange = range === 'all' || (range === 'selected_teams' && Array.isArray(allowedTeamIds) && allowedTeamIds.length > 0)
    if (!this.granted.has(requiredScope) || !validTeamRange) {
      return this.err(id, method, 'permission_denied', `Missing ${requiredScope} (range=selected_teams|all)`)
    }
    const readRange = this.granted.get('team_intake:read')
    const readAllowedTeamIds = this.grantedTeamIds.get('team_intake:read')
    if (method === 'mp.data.teamIntake.mutate' || method === 'mp.data.teamIntake.manage') {
      const validReadRange = readRange === 'all' || (readRange === 'selected_teams' && Array.isArray(readAllowedTeamIds) && readAllowedTeamIds.length > 0)
      if (!this.granted.has('team_intake:read') || !validReadRange) {
        return this.err(id, method, 'permission_denied', `${requiredScope} requires team_intake:read`)
      }
    }
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (!action) {
      return this.err(id, method, 'invalid_request', `${method} 需要非空 action 字符串`)
    }
    if (params.payload !== undefined) {
      if (params.payload === null || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
        return this.err(id, method, 'invalid_request', `${method} 的 payload 必须为普通 JSON 对象`)
      }
      const proto = Object.getPrototypeOf(params.payload)
      if (proto !== Object.prototype && proto !== null) {
        return this.err(id, method, 'invalid_request', `${method} 的 payload 必须为普通 JSON 对象`)
      }
    }
    if (range === 'selected_teams' || ((method === 'mp.data.teamIntake.mutate' || method === 'mp.data.teamIntake.manage') && readRange === 'selected_teams')) {
      if (!(method === 'mp.data.teamIntake.query' && action === 'teams/list')) {
        const payloadObj = params.payload as Record<string, unknown> | undefined
        const teamId = typeof payloadObj?.team_id === 'number' && Number.isSafeInteger(payloadObj.team_id) && payloadObj.team_id > 0
          ? payloadObj.team_id
          : 0
        const allowedPrimary = range !== 'selected_teams' || Boolean(teamId && allowedTeamIds?.includes(teamId))
        const allowedRead = (method === 'mp.data.teamIntake.query') || readRange !== 'selected_teams' || Boolean(teamId && readAllowedTeamIds?.includes(teamId))
        if (!teamId || !allowedPrimary || !allowedRead) {
          return this.err(id, method, 'permission_denied', '当前团队未在已授权团队范围内')
        }
      }
    }
    if (method === 'mp.data.teamIntake.query') {
      if (action === 'teams/list') return this.ok(id, method, { teams: [], total: 0 })
      return this.ok(id, method, { ok: true, action, items: [], total: 0 })
    }
    return this.ok(id, method, { ok: true, action, updated: true })
  }

  private handleTeamCollection(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    const range = this.granted.get('storage:team')
    const allowedTeamIds = this.grantedTeamIds.get('storage:team')
    const validTeamRange = range === 'all' || (range === 'selected_teams' && Array.isArray(allowedTeamIds) && allowedTeamIds.length > 0)
    if (!this.granted.has('storage:team') || !validTeamRange) {
      return this.err(id, method, 'permission_denied', 'Missing storage:team permission')
    }
    const teamId = typeof params.team_id === 'number' && Number.isSafeInteger(params.team_id) && params.team_id > 0 ? params.team_id : 0
    if (!teamId) {
      return this.err(id, method, 'invalid_request', `${method} 需要正整数 team_id`)
    }
    if (range === 'selected_teams' && !allowedTeamIds?.includes(teamId)) {
      return this.err(id, method, 'permission_denied', '当前团队未在 storage:team 已授权团队范围内')
    }
    let bucket = this.teamCollections.get(teamId)
    if (!bucket) {
      bucket = { docs: new Map(), seq: 0 }
      this.teamCollections.set(teamId, bucket)
    }
    if (method === 'mp.teamCollection.upsert') {
      const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
      const results: Array<Record<string, unknown>> = []
      const now = this.now()
      for (const item of items) {
        const col = String(item.collection ?? '').trim()
        const docId = String(item.doc_id ?? '').trim()
        const key = `${col}\0${docId}`
        const existing = bucket.docs.get(key)
        const curVer = typeof existing?.version === 'number' ? existing.version : 0
        bucket.seq += 1
        const nextVer = curVer + 1
        bucket.docs.set(key, {
          collection: col,
          doc_id: docId,
          team_id: teamId,
          version: nextVer,
          seq: bucket.seq,
          sort_key: typeof item.sort_key === 'string' ? item.sort_key : undefined,
          tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
          payload: item.payload && typeof item.payload === 'object' ? item.payload : {},
          permissions: { can_edit: true, can_delete: true },
          deleted: false,
          updated_at: now,
        })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: bucket.seq })
      }
      return this.ok(id, method, {
        team_id: teamId,
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: bucket.seq,
        doc_count: [...bucket.docs.values()].filter((d) => d.deleted !== true).length,
        total_bytes: 0,
        results,
      })
    }
    if (method === 'mp.teamCollection.delete') {
      const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
      const results: Array<Record<string, unknown>> = []
      const now = this.now()
      for (const item of items) {
        const col = String(item.collection ?? '').trim()
        const docId = String(item.doc_id ?? '').trim()
        const key = `${col}\0${docId}`
        const existing = bucket.docs.get(key)
        if (!existing || existing.deleted === true) {
          results.push({ collection: col, doc_id: docId, status: 'applied', version: Number(existing?.version ?? 0), seq: Number(existing?.seq ?? 0) })
          continue
        }
        bucket.seq += 1
        const nextVer = Number(existing.version ?? 0) + 1
        bucket.docs.set(key, { ...existing, version: nextVer, seq: bucket.seq, payload: undefined, deleted: true, updated_at: now })
        results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: bucket.seq })
      }
      return this.ok(id, method, {
        team_id: teamId,
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: bucket.seq,
        doc_count: [...bucket.docs.values()].filter((d) => d.deleted !== true).length,
        total_bytes: 0,
        results,
      })
    }
    if (method === 'mp.teamCollection.query') {
      const col = String(params.collection ?? '').trim()
      const items = [...bucket.docs.values()].filter((d) => d.collection === col && d.deleted !== true)
      return this.ok(id, method, {
        team_id: teamId,
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: bucket.seq,
        items,
        has_more: false,
      })
    }
    if (method === 'mp.teamCollection.sync') {
      const col = typeof params.collection === 'string' ? params.collection.trim() : ''
      const sinceSeq = typeof params.since_seq === 'number' && Number.isFinite(params.since_seq)
        ? Math.max(0, Math.trunc(params.since_seq))
        : 0
      if (sinceSeq > bucket.seq) {
        return this.ok(id, method, {
          team_id: teamId,
          stored_schema_version: this.storedSchemaVersion,
          latest_seq: bucket.seq,
          min_available_seq: 1,
          items: [],
          has_more: false,
          full_resync_required: true,
        })
      }
      const items = [...bucket.docs.values()].filter((d) => (!col || d.collection === col) && Number(d.seq ?? 0) > sinceSeq)
      return this.ok(id, method, {
        team_id: teamId,
        stored_schema_version: this.storedSchemaVersion,
        latest_seq: bucket.seq,
        min_available_seq: 1,
        items,
        has_more: false,
        full_resync_required: false,
      })
    }
    return this.err(id, method, 'method_not_found', `Unknown teamCollection method: ${method}`)
  }

  private handleNotification(id: string, method: string, params: Record<string, unknown>): MiniAppBridgeResponseEnvelope {
    if (method === 'mp.notification.getPermissionStatus') {
      const granted = this.granted.has('notification:send')
      return this.ok(id, method, {
        status: granted ? 'granted' : 'denied',
        declared: this.declared.has('notification:send'),
        system_push_enabled: true,
      })
    }
    if (method === 'mp.notification.requestPermission') {
      if (!this.declared.has('notification:send')) {
        return this.err(id, method, 'permission_denied', '该小程序未在 manifest 中声明通知权限（notification:send）')
      }
      if (this.granted.has('notification:send')) {
        return this.ok(id, method, { granted: true, status: 'granted', system_push_enabled: true })
      }
      if (this.notificationPromptDismissedInSession) {
        return this.ok(id, method, { granted: false, status: 'denied', cooldown: true, system_push_enabled: true })
      }
      const reason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 120) : ''
      const approved = this.confirmNotificationPermission(reason)
      if (approved) {
        this.granted.set('notification:send', 'all')
        this.notificationPromptDismissedInSession = false
        return this.ok(id, method, { granted: true, status: 'granted', system_push_enabled: true })
      }
      this.notificationPromptDismissedInSession = true
      return this.ok(id, method, { granted: false, status: 'denied', system_push_enabled: true })
    }

    if (!this.granted.has('notification:send') || this.granted.get('notification:send') !== 'all') {
      return this.err(id, method, 'permission_denied', 'Missing notification:send permission')
    }

    if (method === 'mp.notification.send') {
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      if (!title) return this.err(id, method, 'invalid_request', '通知 title 不能为空')
      if (this.notifications.length >= ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp) {
        return this.err(id, method, 'notification_daily_limit_exceeded', '今日通知配额已满')
      }
      const now = this.now()
      const record: MiniAppNotificationRecord = {
        notification_uid: `mpn_mock_${now}_${this.notifications.length + 1}`,
        extension_id: this.extensionId,
        installation_id: `mock-${this.extensionId}`,
        source_kind: 'direct',
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        created_at: now,
        read_at: 0,
        unread: true,
      }
      this.notifications.unshift(record)
      return this.ok(id, method, {
        sent: true,
        notification_uid: record.notification_uid,
        notification: record,
        daily_sent_today: this.notifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }

    if (method === 'mp.notification.schedule.upsert') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      const title = typeof params.title === 'string' ? params.title.trim() : ''
      const schedule = params.schedule && typeof params.schedule === 'object' ? params.schedule as MiniAppNotificationScheduleSpec : undefined
      if (!ruleKey || !title || !schedule?.kind) {
        return this.err(id, method, 'invalid_request', 'schedule.upsert 缺少必填字段 rule_key / title / schedule')
      }
      const existing = this.notificationRules.get(ruleKey)
      if (!existing && this.notificationRules.size >= ARKME_MINIAPP_LIMITS.maxActiveNotificationRules) {
        return this.err(id, method, 'notification_rule_limit_exceeded', '定时提醒规则数量已达上限')
      }
      const now = this.now()
      const rule: MiniAppNotificationRule = {
        installation_id: `mock-${this.extensionId}`,
        extension_id: this.extensionId,
        rule_key: ruleKey,
        enabled: params.enabled !== false,
        title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
        ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
        ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
        schedule: { ...schedule, timezone: schedule.timezone || 'Asia/Shanghai' },
        next_fire_at: schedule.kind === 'once' && typeof schedule.fire_at === 'number' ? schedule.fire_at : now + 3_600_000,
        fire_count: existing?.fire_count ?? 0,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      }
      this.notificationRules.set(ruleKey, rule)
      return this.ok(id, method, { rule })
    }

    if (method === 'mp.notification.schedule.list') {
      return this.ok(id, method, {
        rules: [...this.notificationRules.values()],
        daily_sent_today: this.notifications.length,
        daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
      })
    }

    if (method === 'mp.notification.schedule.delete') {
      const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
      if (!ruleKey) return this.err(id, method, 'invalid_request', 'schedule.delete 需要非空 rule_key')
      return this.ok(id, method, { deleted: this.notificationRules.delete(ruleKey) })
    }

    if (method === 'mp.notification.history') {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 50) : 30
      return this.ok(id, method, {
        items: this.notifications.slice(0, limit),
        next_cursor: '',
        unread_count: this.notifications.filter((n) => n.unread).length,
      })
    }

    return this.err(id, method, 'method_not_found', `Unknown notification method: ${method}`)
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
