// PARITY_SPEC: docs/feature-parity/team-memory-phase2a.md
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import type {
  TeamMemoryAudioArchiveResult,
  TeamMemoryAudioPreview,
  TeamMemoryAudioPreviewLine,
  TeamMemoryCandidateGroup,
  TeamMemoryDimension,
  TeamMemoryEvidenceRef,
  TeamMemoryFact,
  TeamMemoryListResult,
  TeamMemoryOptedInGroup,
  TeamMemoryRequest,
  TeamMemoryScanDocsResult,
  TeamMemoryScene,
  TeamMemorySearchHit,
  TeamMemorySearchResult,
  TeamMemorySourceConfig,
  TeamMemorySourcesSnapshot,
} from '../team-memory-contract.js'
import {
  ArkmePluginError,
  objectValue as obj,
  stringValue as str,
  type ServiceRuntime,
} from './service.js'

const VALID_DIMENSIONS = new Set<TeamMemoryDimension>([
  'decision',
  'rule_glossary',
  'ownership_map',
  'key_event_retro',
  'open_commitment',
])

const VALID_SCENES = new Set<TeamMemoryScene>(['company', 'family', 'class', 'circle'])

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optStr(value: unknown): string | undefined {
  const trimmed = str(value).trim()
  return trimmed === '' ? undefined : trimmed
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseDimension(value: unknown): TeamMemoryDimension {
  const normalized = str(value).trim().toLowerCase() as TeamMemoryDimension
  return VALID_DIMENSIONS.has(normalized) ? normalized : 'rule_glossary'
}

function parseScene(value: unknown): TeamMemoryScene {
  const normalized = str(value).trim().toLowerCase() as TeamMemoryScene
  return VALID_SCENES.has(normalized) ? normalized : 'company'
}

function safeInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const floored = Math.floor(value)
  return Math.max(min, Math.min(max, floored))
}

function optOwnerId(value: unknown): RecordOwnerId | undefined {
  const id = recordOwnerId(value)
  return id === 0 ? undefined : id
}

function parseEvidenceRef(raw: unknown): TeamMemoryEvidenceRef | undefined {
  const item = obj(raw)
  const sourceKind = str(item.source_kind).trim()
  if (sourceKind === '') return undefined
  const sourceId = optStr(item.source_id)
  const containerRef = optStr(item.container_ref)
  const sourceTitle = optStr(item.source_title)
  const sourceUrl = optStr(item.source_url)
  const quote = optStr(item.quote)
  const speakerUserId = optOwnerId(item.speaker_user_id)
  const speakerName = optStr(item.speaker_name)
  const eventAt = num(item.event_at)
  const sourceVersion = num(item.source_version)
  return {
    sourceKind,
    ...(sourceId === undefined ? {} : { sourceId }),
    ...(containerRef === undefined ? {} : { containerRef }),
    ...(sourceTitle === undefined ? {} : { sourceTitle }),
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
    ...(quote === undefined ? {} : { quote }),
    ...(speakerUserId === undefined ? {} : { speakerUserId }),
    ...(speakerName === undefined ? {} : { speakerName }),
    ...(eventAt > 0 ? { eventAt } : {}),
    ...(sourceVersion > 0 ? { sourceVersion } : {}),
  }
}

function parseFact(raw: unknown): TeamMemoryFact | undefined {
  const item = obj(raw)
  const memoryId = str(item.memory_id).trim()
  const fact = str(item.fact).trim()
  if (memoryId === '' || fact === '') return undefined
  const decisionGrade = optStr(item.decision_grade)
  const topic = optStr(item.topic)
  const value = optStr(item.value)
  const ownerDisplayName = optStr(item.owner_display_name)
  const sourceId = optStr(item.source_id)
  const containerRef = optStr(item.container_ref)
  const createdByName = optStr(item.created_by_name)
  const eventAt = num(item.event_at)
  const createdBy = optOwnerId(item.created_by)
  const confirmedBy = optOwnerId(item.confirmed_by)
  const confirmedAt = num(item.confirmed_at)
  const evidenceRefs = list(item.evidence_refs)
    .map(parseEvidenceRef)
    .filter((entry): entry is TeamMemoryEvidenceRef => entry !== undefined)
  return {
    memoryId,
    compartmentId: str(item.compartment_id).trim(),
    compartmentKind: str(item.compartment_kind).trim() || 'public_all',
    dimension: parseDimension(item.dimension),
    ...(decisionGrade === undefined ? {} : { decisionGrade }),
    status: str(item.status).trim() || 'active',
    fact,
    ...(topic === undefined ? {} : { topic }),
    ...(value === undefined ? {} : { value }),
    ...(ownerDisplayName === undefined ? {} : { ownerDisplayName }),
    ...(item.sensitive === true ? { sensitive: true } : {}),
    sourceKind: str(item.source_kind).trim() || 'manual',
    ...(sourceId === undefined ? {} : { sourceId }),
    ...(containerRef === undefined ? {} : { containerRef }),
    evidenceRefs,
    ...(eventAt > 0 ? { eventAt } : {}),
    ...(createdBy === undefined ? {} : { createdBy }),
    ...(createdByName === undefined ? {} : { createdByName }),
    ...(confirmedBy === undefined ? {} : { confirmedBy }),
    ...(confirmedAt > 0 ? { confirmedAt } : {}),
    version: Math.max(1, num(item.version, 1)),
    createdAt: num(item.created_at),
    updatedAt: num(item.updated_at),
  }
}

function parseSourceConfig(raw: Record<string, unknown>): TeamMemorySourceConfig {
  const optedInGroups: TeamMemoryOptedInGroup[] = []
  for (const entry of list(raw.opted_in_groups)) {
    const g = obj(entry)
    const groupUid = str(g.group_uid).trim()
    if (groupUid === '') continue
    const groupTitle = optStr(g.group_title)
    const historyWindowDays = num(g.history_window_days)
    const updatedAt = num(g.updated_at)
    optedInGroups.push({
      groupUid,
      ...(groupTitle === undefined ? {} : { groupTitle }),
      enabled: g.enabled === true,
      ...(historyWindowDays > 0 ? { historyWindowDays } : {}),
      ...(updatedAt > 0 ? { updatedAt } : {}),
    })
  }
  const lastDocsColdScanAt = num(raw.last_docs_cold_scan_at)
  const docsScanJobId = optStr(raw.docs_scan_job_id)
  const updatedAt = num(raw.updated_at)
  return {
    teamScene: parseScene(raw.team_scene),
    docsAutoSyncEnabled: raw.docs_auto_sync_enabled !== false,
    optedInGroups,
    ...(lastDocsColdScanAt > 0 ? { lastDocsColdScanAt } : {}),
    ...(docsScanJobId === undefined ? {} : { docsScanJobId }),
    ...(updatedAt > 0 ? { updatedAt } : {}),
  }
}

function parseAudioPreview(raw: Record<string, unknown>): TeamMemoryAudioPreview {
  const lines: TeamMemoryAudioPreviewLine[] = []
  for (const entry of list(raw.lines)) {
    const row = obj(entry)
    const text = str(row.text).trim()
    if (text === '') continue
    const speakerId = optStr(row.speaker_id)
    const speakerLabel = optStr(row.speaker_label)
    const redactReasons = list(row.redact_reasons)
      .map(item => str(item).trim())
      .filter(Boolean)
    lines.push({
      index: num(row.index),
      startMs: num(row.start_ms),
      endMs: num(row.end_ms),
      ...(speakerId === undefined ? {} : { speakerId }),
      ...(speakerLabel === undefined ? {} : { speakerLabel }),
      text,
      autoRedacted: row.auto_redacted === true,
      redactReasons,
    })
  }
  const previewHash = optStr(raw.preview_hash)
  return {
    sessionId: str(raw.session_id).trim(),
    title: str(raw.title).trim(),
    ...(previewHash === undefined ? {} : { previewHash }),
    totalLines: num(raw.total_lines, lines.length),
    autoRedactedCount: num(raw.auto_redacted_count),
    lines,
  }
}

export interface TeamMemoryPorts {
  teamID(ref: string, actor: number): Promise<RecordOwnerId>
}

/** Phase 2A Team Public Memory owner on desktop Host: unseals teamRef and talks to memory-core / audio / chat. */
export class TeamMemoryService {
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly ports: TeamMemoryPorts,
  ) {}

  async execute(input: TeamMemoryRequest, signal?: AbortSignal): Promise<unknown> {
    const session = await this.runtime.requireSession()
    const expectedAccountKey = `${this.runtime.config.environment}:${session.userId}`
    if (input.accountKey !== expectedAccountKey) {
      throw new ArkmePluginError('team-memory-account-changed', '登录账号已变化，请重新打开团队记忆', false, 409)
    }

    if (input.action === 'audio-preview') {
      const sessionId = str(input.sessionId).trim()
      if (sessionId === '') {
        throw new ArkmePluginError('team-memory-invalid', '录音会话标识不能为空', false, 400)
      }
      const title = optStr(input.title)
      const raw = obj(
        await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
          '/api/v1/audio/team-memory/preview',
          {
            session_id: sessionId,
            ...(title ? { title } : {}),
          },
          session,
          signal,
          { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
        ),
      )
      return parseAudioPreview(raw)
    }

    const rawTeamId = await this.ports.teamID(str(input.teamRef).trim(), session.userId)
    const validTeamId = recordOwnerId(rawTeamId)
    if (validTeamId === 0) {
      throw new ArkmePluginError('team-memory-invalid', '团队标识无效，请刷新团队列表', false, 400)
    }
    const teamIdStr = String(validTeamId)

    switch (input.action) {
      case 'list': {
        const kw = optStr(input.keyword)
        const rawStatus = optStr(input.status)
        if (rawStatus !== undefined && rawStatus !== 'active' && rawStatus !== 'pending_confirm') {
          throw new ArkmePluginError('team-memory-invalid', '无效的记忆状态筛选', false, 400)
        }
        const rawDim = optStr(input.dimension)
        if (rawDim !== undefined && !VALID_DIMENSIONS.has(rawDim.toLowerCase() as TeamMemoryDimension)) {
          throw new ArkmePluginError('team-memory-invalid', '无效的记忆维度筛选', false, 400)
        }
        const limitVal = safeInt(input.limit, 1, 100)
        const offsetVal = safeInt(input.offset, 1, 100000)
        const payload: Record<string, unknown> = {
          team_id: validTeamId,
          ...(rawStatus ? { status: rawStatus } : {}),
          ...(rawDim ? { dimension: rawDim.toLowerCase() } : {}),
          ...(kw ? { keyword: kw } : {}),
          ...(limitVal !== undefined ? { limit: limitVal } : {}),
          ...(offsetVal !== undefined ? { offset: offsetVal } : {}),
        }
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/list',
            payload,
            session,
            signal,
            false,
          ),
        )
        const items = list(raw.items)
          .map(parseFact)
          .filter((entry): entry is TeamMemoryFact => entry !== undefined)
        return {
          teamName: str(raw.team_name).trim(),
          teamScene: parseScene(raw.team_scene),
          compartmentId: str(raw.compartment_id).trim(),
          role: num(raw.role, 3),
          canManage: raw.can_manage === true,
          canConfirm: raw.can_confirm === true,
          membershipRevision: num(raw.membership_revision),
          activeCount: num(raw.active_count),
          pendingCount: num(raw.pending_count),
          total: num(raw.total, items.length),
          items,
        } satisfies TeamMemoryListResult
      }

      case 'create': {
        const fact = str(input.fact).trim()
        if (fact === '' || [...fact].length > 500) {
          throw new ArkmePluginError('team-memory-invalid', '记忆内容不能为空且不超过 500 字', false, 400)
        }
        const topic = optStr(input.topic)
        const value = optStr(input.value)
        const ownerDisplayName = optStr(input.ownerDisplayName)
        const sourceTitle = optStr(input.sourceTitle)
        const sourceUrl = optStr(input.sourceUrl)
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/create',
            {
              team_id: validTeamId,
              dimension: parseDimension(input.dimension),
              fact,
              ...(topic ? { topic } : {}),
              ...(value ? { value } : {}),
              ...(ownerDisplayName ? { owner_display_name: ownerDisplayName } : {}),
              ...(input.ratified === true ? { ratified: true } : {}),
              ...(sourceTitle ? { source_title: sourceTitle } : {}),
              ...(sourceUrl ? { source_url: sourceUrl } : {}),
            },
            session,
            signal,
            true,
          ),
        )
        const parsed = parseFact(raw.item)
        if (!parsed) {
          throw new ArkmePluginError('team-memory-invalid', '团队记忆写入返回异常', false, 502)
        }
        return { item: parsed }
      }

      case 'confirm': {
        const memoryId = str(input.memoryId).trim()
        if (memoryId === '') {
          throw new ArkmePluginError('team-memory-invalid', '记忆标识不能为空', false, 400)
        }
        const fact = optStr(input.fact)
        const expectedVer = safeInt(input.expectedVersion, 1, Number.MAX_SAFE_INTEGER)
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/confirm',
            {
              team_id: validTeamId,
              memory_id: memoryId,
              ...(fact ? { fact } : {}),
              ...(input.dimension ? { dimension: parseDimension(input.dimension) } : {}),
              ...(input.ratify === true ? { ratify: true } : {}),
              ...(expectedVer !== undefined ? { expected_version: expectedVer } : {}),
            },
            session,
            signal,
            true,
          ),
        )
        const parsed = parseFact(raw.item)
        if (!parsed) {
          throw new ArkmePluginError('team-memory-invalid', '确认团队记忆返回异常', false, 502)
        }
        return { item: parsed }
      }

      case 'edit': {
        const memoryId = str(input.memoryId).trim()
        if (memoryId === '') {
          throw new ArkmePluginError('team-memory-invalid', '记忆标识不能为空', false, 400)
        }
        const fact = optStr(input.fact)
        const expectedVer = safeInt(input.expectedVersion, 1, Number.MAX_SAFE_INTEGER)
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/edit',
            {
              team_id: validTeamId,
              memory_id: memoryId,
              ...(fact ? { fact } : {}),
              ...(input.dimension ? { dimension: parseDimension(input.dimension) } : {}),
              ...(input.topic !== undefined ? { topic: str(input.topic).trim() } : {}),
              ...(input.value !== undefined ? { value: str(input.value).trim() } : {}),
              ...(input.ownerDisplayName !== undefined ? { owner_display_name: str(input.ownerDisplayName).trim() } : {}),
              ...(expectedVer !== undefined ? { expected_version: expectedVer } : {}),
            },
            session,
            signal,
            true,
          ),
        )
        const parsed = parseFact(raw.item)
        if (!parsed) {
          throw new ArkmePluginError('team-memory-invalid', '编辑团队记忆返回异常', false, 502)
        }
        return { item: parsed }
      }

      case 'delete': {
        const memoryId = str(input.memoryId).trim()
        if (memoryId === '') {
          throw new ArkmePluginError('team-memory-invalid', '记忆标识不能为空', false, 400)
        }
        const expectedVer = safeInt(input.expectedVersion, 1, Number.MAX_SAFE_INTEGER)
        await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
          '/api/v1/team/memory/delete',
          {
            team_id: validTeamId,
            memory_id: memoryId,
            ...(expectedVer !== undefined ? { expected_version: expectedVer } : {}),
          },
          session,
          signal,
          true,
        )
        return { deleted: true }
      }

      case 'search': {
        const query = str(input.query).trim()
        if (query === '') {
          throw new ArkmePluginError('team-memory-invalid', '检索内容不能为空', false, 400)
        }
        const topKVal = safeInt(input.topK, 1, 20)
        const validDims = Array.isArray(input.dimensions)
          ? [...new Set(input.dimensions.map(d => str(d).trim().toLowerCase()).filter(d => VALID_DIMENSIONS.has(d as TeamMemoryDimension)))]
          : []
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/search',
            {
              team_id: validTeamId,
              query,
              ...(topKVal !== undefined ? { top_k: topKVal } : {}),
              ...(validDims.length > 0 ? { dimensions: validDims } : {}),
            },
            session,
            signal,
            false,
          ),
        )
        const items: TeamMemorySearchHit[] = []
        for (const entry of list(raw.items)) {
          const hit = obj(entry)
          const fact = parseFact(hit.fact)
          if (!fact) continue
          const teamJotmoId = optStr(hit.team_jotmo_id)
          items.push({
            teamName: str(hit.team_name).trim(),
            ...(teamJotmoId === undefined ? {} : { teamJotmoId }),
            score: num(hit.score),
            fact,
          })
        }
        return {
          teamName: str(raw.team_name).trim(),
          compartmentId: str(raw.compartment_id).trim(),
          membershipRevision: num(raw.membership_revision),
          items,
        } satisfies TeamMemorySearchResult
      }

      case 'sources-get': {
        const rawCfg = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/sources/get',
            { team_id: validTeamId },
            session,
            signal,
            false,
          ),
        )
        const config = parseSourceConfig(rawCfg)
        const canManage = typeof rawCfg.can_manage === 'boolean' ? rawCfg.can_manage : undefined
        const canConfirm = typeof rawCfg.can_confirm === 'boolean' ? rawCfg.can_confirm : undefined
        const candidateGroups: TeamMemoryCandidateGroup[] = []
        let candidateGroupsError: string | undefined
        try {
          const seen = new Set<string>()
          let after = ''
          for (let page = 0; page < 10; page++) {
            const rawDir = obj(
              await this.runtime.authenticatedChatPost<Record<string, unknown>>(
                '/api/v1/chats/team-group/directory',
                { team_id: teamIdStr, after, limit: 100 },
                session,
                signal,
                { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
              ),
            )
            const rows = list(rawDir.items)
            for (const entry of rows) {
              const g = obj(entry)
              const groupUid = str(g.chat_session_uid).trim()
              if (groupUid === '' || seen.has(groupUid)) continue
              const ownerKind = str(g.owner_kind).trim()
              const ownerTeamId = str(g.owner_team_id).trim()
              const membership = obj(g.membership)
              const membershipRole = str(membership.role).trim()
              const isOwnerTeam =
                membershipRole === 'owner' ||
                (ownerKind === 'team' && ownerTeamId === teamIdStr)
              if (!isOwnerTeam) continue
              seen.add(groupUid)
              candidateGroups.push({
                groupUid,
                title: str(g.title).trim() || '团队群聊',
                isOwnerTeam: true,
              })
            }
            const nextCursor = str(rawDir.next_cursor || rawDir.next_after).trim()
            if (rawDir.has_more !== true || nextCursor === '' || nextCursor === after || rows.length === 0) {
              break
            }
            after = nextCursor
          }
        } catch (err) {
          candidateGroupsError = err instanceof Error && err.message.trim() !== '' ? err.message : '团队群目录加载失败'
        }
        return {
          config,
          candidateGroups,
          ...(candidateGroupsError === undefined ? {} : { candidateGroupsError }),
          ...(canManage === undefined ? {} : { canManage }),
          ...(canConfirm === undefined ? {} : { canConfirm }),
        } satisfies TeamMemorySourcesSnapshot
      }

      case 'sources-update': {
        const payload: Record<string, unknown> = {
          team_id: validTeamId,
          ...(input.teamScene !== undefined ? { team_scene: parseScene(input.teamScene) } : {}),
          ...(input.docsAutoSyncEnabled !== undefined
            ? { docs_auto_sync_enabled: input.docsAutoSyncEnabled }
            : {}),
        }
        if (input.optedInGroups !== undefined) {
          payload.opted_in_groups = input.optedInGroups
            .map(g => ({
              group_uid: str(g.groupUid).trim(),
              ...(optStr(g.groupTitle) ? { group_title: str(g.groupTitle).trim() } : {}),
              enabled: g.enabled === true,
              ...(g.historyWindowDays !== undefined && g.historyWindowDays > 0
                ? { history_window_days: Math.floor(g.historyWindowDays) }
                : {}),
            }))
            .filter(g => g.group_uid !== '')
        }
        const rawCfg = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/sources/update',
            payload,
            session,
            signal,
            true,
          ),
        )
        return parseSourceConfig(rawCfg)
      }

      case 'sources-scan-docs': {
        const raw = obj(
          await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
            '/api/v1/team/memory/sources/scan-docs',
            { team_id: validTeamId },
            session,
            signal,
            true,
          ),
        )
        return {
          jobId: str(raw.job_id).trim(),
          status: str(raw.status).trim() || 'queued',
        } satisfies TeamMemoryScanDocsResult
      }

      case 'audio-archive': {
        const sessionId = str(input.sessionId).trim()
        if (sessionId === '') {
          throw new ArkmePluginError('team-memory-invalid', '录音会话标识不能为空', false, 400)
        }
        const title = optStr(input.title)
        const previewHash = optStr(input.previewHash)
        let validatedRedacted: number[] | undefined
        if (input.redactedIndices !== undefined) {
          if (!Array.isArray(input.redactedIndices) || input.redactedIndices.length > 5000) {
            throw new ArkmePluginError('team-memory-invalid', '划句脱敏索引格式无效', false, 400)
          }
          validatedRedacted = [...new Set(
            input.redactedIndices.filter(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0),
          )]
        }
        let validatedEdits: Record<number, string> | undefined
        if (input.editedTexts !== undefined && typeof input.editedTexts === 'object' && input.editedTexts !== null) {
          const cleanEdits: Record<number, string> = {}
          for (const [k, v] of Object.entries(input.editedTexts)) {
            if (/^\d+$/.test(k) && typeof v === 'string') {
              cleanEdits[Number(k)] = v
            }
          }
          if (Object.keys(cleanEdits).length > 0) {
            validatedEdits = cleanEdits
          }
        }
        const raw = obj(
          await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
            '/api/v1/audio/team-memory/archive',
            {
              team_id: validTeamId,
              session_id: sessionId,
              ...(title ? { title } : {}),
              ...(previewHash ? { preview_hash: previewHash } : {}),
              // Always pass redacted_indices when provided (even []) so keep-all is distinct from fail-closed omission.
              ...(validatedRedacted !== undefined ? { redacted_indices: validatedRedacted } : {}),
              ...(validatedEdits !== undefined ? { edited_texts: validatedEdits } : {}),
              ...(input.anonymizeSpeakers === true ? { anonymize_speakers: true } : {}),
            },
            session,
            signal,
            { lane: 'write', bypassCache: true, cacheMs: 0 },
          ),
        )
        return {
          archiveUid: str(raw.archive_uid).trim(),
          compartmentId: str(raw.compartment_id).trim(),
          keptLines: num(raw.kept_lines),
          strippedLines: num(raw.stripped_lines),
        } satisfies TeamMemoryAudioArchiveResult
      }

      default:
        throw new ArkmePluginError('team-memory-invalid', '不支持的团队记忆操作', false, 400)
    }
  }
}
