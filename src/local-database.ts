import { LocalChatReadIntents } from './local-chat-read-intents.js'
import { publicPersonSnapshot, PUBLIC_PERSON_MAX_ENTRIES, type PublicPersonSnapshot } from './public-person-cache.js'
import {readRecordExcerpt,type RecordExcerpt} from './record-excerpt.js'
import type { LocalTranscriptEntry } from './local-transcript-state.js'
import { normalizeLocalDirectoryPreferences, type LocalDirectoryPreferences } from './local-directory-preferences.js'
import { LocalMessageMarkStore } from './local-message-marks.js'
import { LocalPersonImpactStore } from './local-person-impact.js'
import { LocalSelfNoteQuotes } from './local-self-note-quotes.js'
import { LocalWorldReactions } from './local-world-reactions.js'
import { SelfFeedCache } from './self-feed-cache.js'
import { SelfRoleSyncStore } from './self-role-sync-store.js'
import { normalizeConversationViewports, type ConversationViewportEntries } from './conversation-viewport-state.js'
import { applyMemberUpdate, mergeMemberJoinEvents, validateMemberUpdate, cachedMemberItem } from './member-directory.js'
import { isRecentEmojiId, normalizeRecentEmojiIds, type RecentEmojiStore } from './emoji-recent.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CommonGroupDatabase } from './common-group-database.js'
import { LocalReadReceiptCache } from './local-read-receipts.js'
import { TeamTimelineCache } from './team-timeline-cache.js'
import { MediaThumbnailCache } from './media-thumbnail-cache.js'
import { stripArkmeSourceTransientPresence } from './presence.js'
import type { BotDisplayCacheEntry } from './chat-sender-display.js'
import { recordOwnerId } from './record-owner-id.js'
import type { PersistedMediaRefRecovery } from './services/service.js'
import type { ArkmeStateStore } from './state-store.js'
import type {
  ArkmeCachedSnapshot,
  ArkmeRecordingSpeakerCandidate,
  ArkmeSourceList, ArkmeSourceItem, ArkmeDirectoryProjection, ArkmeImageBytes,
  ArkmeConversationMemberCache,
  ArkmeConversationMemberUpdate,
  ArkmeCachedQueryResult,
  ArkmeLongArticleDraft,
  ArkmePendingWrite,
  ArkmeRecordCaptureContext,
  ArkmeRecordCursor,
  ArkmeRecordReeditDraft,
  ArkmeSelfRecordItem,
  ArkmeSelfRecordList,
  ArkmeSelfRole,
  ArkmeSelfRoleSnapshot,
  ArkmeSelfSummary,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
} from './types.js'
import type { ArkmeExtensionReviewOperation } from './extensions/types.js'
import type { RecordingImportJob } from './recording-import-contract.js'
import { securePrivateDirectorySync, securePrivateFileSync } from './private-filesystem.js'
import { ArkmePluginError } from './services/service-error.js'

const RECORD_CACHE_SELECT_COLUMNS = `record_uid, send_at_millis, title, text_content, template_kind,
             status, version, sync_state, attempts, last_error, created_at_millis, sender_avatar_ref, sender_name,
             content_payload_json`

type CacheState = 'synced' | 'pending' | 'failed'

interface RecordRow {
  sender_avatar_ref?: string | null
  sender_name?: string | null
  record_uid: string
  send_at_millis: number
  title: string
  text_content: string
  template_kind: number
  status: number
  version: number
  sync_state: CacheState
  attempts: number
  last_error: string | null
  record_duration_millis?: number
  capture_context_json?: string | null
  content_payload_json?: string | null
  created_at_millis: number
}

interface MetaRow {
  record_count: number
  words_count: number
  total_sec: number
  has_more: number
  next_cursor_send_at: number | null
  next_cursor_record_uid: string | null
  refreshed_at_millis: number
  pagination_initialized?: number
  revision: number
}

interface ProfileRow {
  user_id: number
  display_name: string
  nickname: string
  avatar_ref: string
  avatar_asset_ref: string | null
  avatar_url: string | null
  arkme_id: string
  can_update_arkme_id: number | null
  account_type: number
  created_at: number
  bind_apple: number
  bind_wechat: number
  bind_google: number
  phone_masked: string | null
  email_masked: string | null
  updated_at_millis: number
}

interface SelfRoleRow {
  role_id: string
  name: string
  avatar_ref: string | null
  created_at_millis: number
  updated_at_millis: number
}

interface SelfRoleBindingRow {
  role_id: string
  role_name: string
  avatar_ref: string | null
}

/** Read-only migration input; historical snapshots remain available after a role is deleted. */
export interface ArkmeSelfRoleBinding {
  recordUid: string
  snapshot: ArkmeSelfRoleSnapshot
  boundAtMillis: number
}

export interface ArkmeSelfRoleBindingPage {
  items: ArkmeSelfRoleBinding[]
  nextCursor?: string
}

function selfRoleFromRow(row: SelfRoleRow): ArkmeSelfRole {
  return {
    roleId: row.role_id,
    name: row.name,
    ...(row.avatar_ref === null ? {} : { avatarRef: row.avatar_ref }),
    createdAtMillis: row.created_at_millis,
    updatedAtMillis: row.updated_at_millis,
  }
}

function selfRoleSnapshotFromRow(row: SelfRoleBindingRow): ArkmeSelfRoleSnapshot {
  return {
    roleId: row.role_id,
    name: row.role_name,
    ...(row.avatar_ref === null ? {} : { avatarRef: row.avatar_ref }),
  }
}

export class ArkmeLocalDatabase implements RecentEmojiStore {
  readonly selfFeed: SelfFeedCache
  readonly chatReadIntents: LocalChatReadIntents
  readonly selfNoteQuotes: LocalSelfNoteQuotes
  readonly worldReactions: LocalWorldReactions
  readonly messageMarks: LocalMessageMarkStore
  readonly personImpact: LocalPersonImpactStore
  readonly selfRoleSync: SelfRoleSyncStore
  readonly commonGroups: CommonGroupDatabase
  readonly teamTimeline: TeamTimelineCache
  readonly readReceipts: LocalReadReceiptCache
  readonly mediaThumbnails: MediaThumbnailCache
  private readonly path: string
  private readonly database: DatabaseSync
  private readonly migrations = new Map<number, Promise<void>>()
  private readonly securedWindowsFiles = new Set<string>()
  private readonly pendingAvatarTouches = new Map<string, { userId: number; imageRef: string; touchedAt: number }>()
  private readonly pendingMediaRefTouches = new Map<string, { environment: string; userId: number; mediaRef: string; touchedAt: number }>()

  constructor(directory: string, private readonly operationalState: ArkmeStateStore) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    securePrivateDirectorySync(directory)
    this.path = join(directory, 'records.sqlite3')
    this.database = new DatabaseSync(this.path)
    this.database.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS recording_speaker_cache (
        scope TEXT NOT NULL, user_id INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(scope, user_id)
      );
      CREATE TABLE IF NOT EXISTS recent_emoji (
        account_key TEXT PRIMARY KEY, emoji_ids TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_transcript_edits (
        account_key TEXT NOT NULL, scope TEXT NOT NULL, item_id TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(account_key, scope, item_id)
      );
      CREATE TABLE IF NOT EXISTS local_directory_preferences (
        account_key TEXT NOT NULL, entry_key TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(account_key, entry_key)
      );
      CREATE TABLE IF NOT EXISTS conversation_viewports (
        account_key TEXT NOT NULL, surface TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(account_key, surface)
      );
      CREATE TABLE IF NOT EXISTS conversation_directory (
        user_id INTEGER NOT NULL, identity TEXT NOT NULL, payload TEXT NOT NULL,
        visibility TEXT, PRIMARY KEY(user_id, identity)
      );
      CREATE TABLE IF NOT EXISTS conversation_directory_meta (
        user_id INTEGER PRIMARY KEY, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS avatar_cache (
        user_id INTEGER NOT NULL, image_ref TEXT NOT NULL, media_type TEXT NOT NULL,
        data BLOB NOT NULL, touched_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, image_ref)
      );
      CREATE TABLE IF NOT EXISTS public_person_cache (
        environment TEXT NOT NULL, viewer_id INTEGER NOT NULL, target_id INTEGER NOT NULL,
        payload TEXT NOT NULL, updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY(environment, viewer_id, target_id)
      );
      CREATE INDEX IF NOT EXISTS public_person_cache_age ON public_person_cache(environment, viewer_id, updated_at_millis DESC);
      CREATE TABLE IF NOT EXISTS bot_display_cache (
        scope TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at_millis INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_member_cache (
        user_id INTEGER NOT NULL,
        group_key TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL DEFAULT 0,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (user_id, group_key)
      );
      CREATE TABLE IF NOT EXISTS record_cache (
        user_id INTEGER NOT NULL,
        record_uid TEXT NOT NULL,
        send_at_millis INTEGER NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        text_content TEXT NOT NULL DEFAULT '',
        template_kind INTEGER NOT NULL DEFAULT 0,
        status INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0,
        sync_state TEXT NOT NULL CHECK (sync_state IN ('synced', 'pending', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        record_duration_millis INTEGER NOT NULL DEFAULT 0,
        capture_context_json TEXT,
        created_at_millis INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (user_id, record_uid)
      );
      CREATE INDEX IF NOT EXISTS record_cache_user_send
        ON record_cache (user_id, send_at_millis DESC, record_uid DESC);
      CREATE TABLE IF NOT EXISTS self_role (
        user_id INTEGER NOT NULL,
        role_id TEXT NOT NULL,
        name TEXT NOT NULL,
        avatar_ref TEXT,
        created_at_millis INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (user_id, role_id)
      );
      CREATE TABLE IF NOT EXISTS self_role_record (
        user_id INTEGER NOT NULL,
        record_uid TEXT NOT NULL,
        role_id TEXT NOT NULL,
        role_name TEXT NOT NULL,
        avatar_ref TEXT,
        bound_at_millis INTEGER NOT NULL,
        PRIMARY KEY (user_id, record_uid)
      );
      CREATE TABLE IF NOT EXISTS cache_meta (
        user_id INTEGER PRIMARY KEY,
        record_count INTEGER NOT NULL DEFAULT 0,
        words_count INTEGER NOT NULL DEFAULT 0,
        total_sec INTEGER NOT NULL DEFAULT 0,
        has_more INTEGER NOT NULL DEFAULT 0,
        next_cursor_send_at INTEGER,
        next_cursor_record_uid TEXT,
        pagination_initialized INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0,
        refreshed_at_millis INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS user_profile_cache (
        user_id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        nickname TEXT NOT NULL,
        avatar_ref TEXT NOT NULL,
        avatar_asset_ref TEXT,
        avatar_url TEXT,
        arkme_id TEXT NOT NULL,
        can_update_arkme_id INTEGER,
        account_type INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        bind_apple INTEGER NOT NULL,
        bind_wechat INTEGER NOT NULL,
        bind_google INTEGER NOT NULL,
        phone_masked TEXT,
        email_masked TEXT,
        updated_at_millis INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS extension_review_outbox (
        user_id INTEGER NOT NULL,
        client_mutation_id TEXT NOT NULL,
        extension_id TEXT NOT NULL,
        record_uid TEXT NOT NULL,
        parent_review_id TEXT,
        text_content TEXT NOT NULL,
        rating INTEGER,
        operation_state TEXT NOT NULL CHECK (operation_state IN ('record_pending', 'registry_pending', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at_millis INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (user_id, client_mutation_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS extension_review_outbox_user_record
        ON extension_review_outbox (user_id, record_uid);
      CREATE TABLE IF NOT EXISTS media_ref_recovery (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        media_ref TEXT NOT NULL,
        payload TEXT NOT NULL,
        touched_at INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, media_ref)
      );
      CREATE INDEX IF NOT EXISTS media_ref_recovery_touched
        ON media_ref_recovery (environment, user_id, touched_at);
      CREATE INDEX IF NOT EXISTS media_ref_recovery_global_touched
        ON media_ref_recovery (touched_at);
      CREATE TABLE IF NOT EXISTS calendar_stats_cache (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        timezone TEXT NOT NULL,
        offset_millis INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, scope_key, timezone, offset_millis)
      );
      CREATE INDEX IF NOT EXISTS calendar_stats_cache_updated
        ON calendar_stats_cache (environment, user_id, updated_at_millis);
      CREATE TABLE IF NOT EXISTS calendar_day_anchor_cache (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        timezone TEXT NOT NULL,
        bucket_date TEXT NOT NULL,
        record_uid TEXT NOT NULL,
        send_at_millis INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, scope_key, timezone, bucket_date)
      );
      CREATE INDEX IF NOT EXISTS calendar_day_anchor_cache_updated
        ON calendar_day_anchor_cache (environment, user_id, updated_at_millis);
    `)
    this.transaction(() => {
      const columns = this.database.prepare('PRAGMA table_info(conversation_member_cache)').all() as unknown as Array<{ name: string }>
      if (!columns.some(column => column.name === 'payload_bytes')) {
        this.database.exec('ALTER TABLE conversation_member_cache ADD COLUMN payload_bytes INTEGER NOT NULL DEFAULT 0')
        this.database.exec('UPDATE conversation_member_cache SET payload_bytes = LENGTH(CAST(snapshot_json AS BLOB))')
      }
    })
    this.messageMarks = new LocalMessageMarkStore(this.database, work => this.transaction(work))
    this.personImpact = new LocalPersonImpactStore(this.database, work => this.transaction(work))
    this.chatReadIntents = new LocalChatReadIntents(this.database)
    this.selfNoteQuotes = new LocalSelfNoteQuotes(this.database)
    this.worldReactions = new LocalWorldReactions(this.database, work => this.transaction(work))
    this.selfFeed = new SelfFeedCache(this.database)
    this.commonGroups = new CommonGroupDatabase(this.database, work => this.transaction(work))
    this.teamTimeline = new TeamTimelineCache(this.database, work => this.transaction(work))
    this.readReceipts = new LocalReadReceiptCache(this.database, work => this.transaction(work))
    this.mediaThumbnails = new MediaThumbnailCache(this.database, work => this.transaction(work), directory)
    this.selfRoleSync = new SelfRoleSyncStore(this.database, action => this.transaction(action))
    const recordColumns = this.database.prepare('PRAGMA table_info(record_cache)').all() as unknown as Array<{ name: string }>
    if (!recordColumns.some(column => column.name === 'sender_avatar_ref')) {
      this.database.exec('ALTER TABLE record_cache ADD COLUMN sender_avatar_ref TEXT')
    }
    if (!recordColumns.some(column => column.name === 'sender_name')) {
      this.database.exec('ALTER TABLE record_cache ADD COLUMN sender_name TEXT')
    }
    if (!recordColumns.some(column => column.name === 'record_duration_millis')) {
      this.database.exec('ALTER TABLE record_cache ADD COLUMN record_duration_millis INTEGER NOT NULL DEFAULT 0')
    }
    if (!recordColumns.some(column => column.name === 'capture_context_json')) {
      this.database.exec('ALTER TABLE record_cache ADD COLUMN capture_context_json TEXT')
    }
    if (!recordColumns.some(column => column.name === 'content_payload_json')) {
      this.database.exec('ALTER TABLE record_cache ADD COLUMN content_payload_json TEXT')
    }
    const metaColumns = this.database.prepare('PRAGMA table_info(cache_meta)').all() as unknown as Array<{ name: string }>
    if (!metaColumns.some(column => column.name === 'pagination_initialized')) {
      this.database.exec('ALTER TABLE cache_meta ADD COLUMN pagination_initialized INTEGER NOT NULL DEFAULT 0')
    }
    if (!metaColumns.some(column => column.name === 'revision')) {
      this.database.exec('ALTER TABLE cache_meta ADD COLUMN revision INTEGER NOT NULL DEFAULT 0')
    }
    const profileColumns = this.database.prepare('PRAGMA table_info(user_profile_cache)').all() as unknown as Array<{ name: string }>
    if (!profileColumns.some(column => column.name === 'can_update_arkme_id')) {
      this.database.exec('ALTER TABLE user_profile_cache ADD COLUMN can_update_arkme_id INTEGER')
    }
    if (!profileColumns.some(column => column.name === 'avatar_asset_ref')) {
      this.database.exec('ALTER TABLE user_profile_cache ADD COLUMN avatar_asset_ref TEXT')
    }
    this.secureDatabaseFiles()
  }

  async arrangementBoardCache(environment: string, userId: number, pages?: import('./arrangement-board-cache.js').ArkmeArrangementBoardCachePages) {
    return this.operationalState.arrangementBoardCache(environment, userId, pages)
  }

  async readCancellationCompletion() { return await this.operationalState.readCancellationCompletion() }
  async writeCancellationCompletion(completion: import('./state-store.js').ArkmeCancellationCompletion | undefined) {
    await this.operationalState.writeCancellationCompletion(completion)
  }

  async transcriptViewAttempt(...args: Parameters<ArkmeStateStore['transcriptViewAttempt']>) {return this.operationalState.transcriptViewAttempt(...args)}
  async readOfflineContextJournal(scope: string) {
    return await this.operationalState.readOfflineContextJournal(scope)
  }
  async putOfflineContextJournal(scope: string, id: string, entry: import('./offline-context-contract.js').OfflineContextJournalEntry): Promise<void> {
    await this.operationalState.putOfflineContextJournal(scope, id, entry)
  }
  async deleteOfflineContextJournal(scope: string, id: string, fingerprint: string): Promise<void> {
    await this.operationalState.deleteOfflineContextJournal(scope, id, fingerprint)
  }

  async teamOutboundTarget(scope:string,requestUid:string) { return this.operationalState.teamOutboundTarget(scope,requestUid) }
  async retainTeamOutboundTarget(scope:string,requestUid:string,value:import('./team-outbound-contract.js').TeamOutboundRecovery) { return this.operationalState.retainTeamOutboundTarget(scope,requestUid,value) }
  async uniqueCode(): Promise<string> {
    return await this.operationalState.uniqueCode()
  }

  async readRecordingSpeakerCache(scope: string, userId: number): Promise<ArkmeRecordingSpeakerCandidate[] | undefined> {
    const row = this.database.prepare('SELECT payload FROM recording_speaker_cache WHERE scope=? AND user_id=?').get(scope, userId) as { payload: string } | undefined
    if (row === undefined) return undefined
    try {
      const value: unknown = JSON.parse(row.payload)
      if (!Array.isArray(value) || !value.every(item => item !== null && typeof item === 'object'
        && typeof item.optionKey === 'string' && typeof item.speakerRef === 'string' && typeof item.label === 'string'
        && (item.kind === 'speaker' || item.kind === 'arkme-user') && typeof item.isCurrentUser === 'boolean'
        && (item.avatarRef === undefined || typeof item.avatarRef === 'string'))) return undefined
      return value
    } catch { return undefined }
  }

  async writeRecordingSpeakerCache(scope: string, userId: number, candidates: ArkmeRecordingSpeakerCandidate[]): Promise<void> {
    this.database.prepare('INSERT INTO recording_speaker_cache VALUES (?, ?, ?) ON CONFLICT(scope, user_id) DO UPDATE SET payload=excluded.payload')
      .run(scope, userId, JSON.stringify(candidates))
  }

  async clearRecordingSpeakerCache(scope: string, userId: number): Promise<void> {
    this.database.prepare('DELETE FROM recording_speaker_cache WHERE scope=? AND user_id=?').run(scope, userId)
  }

  async listSelfRoles(userId: number): Promise<ArkmeSelfRole[]> {
    const rows = this.database.prepare(`
      SELECT role_id, name, avatar_ref, created_at_millis, updated_at_millis
      FROM self_role WHERE user_id = ? AND deleted=0 ORDER BY created_at_millis, role_id
    `).all(userId) as unknown as SelfRoleRow[]
    return rows.map(selfRoleFromRow)
  }

  async createSelfRole(userId: number, name: string, avatarRef?: string): Promise<ArkmeSelfRole> {
    const role: ArkmeSelfRole = {
      roleId: randomUUID(), name, ...(avatarRef === undefined ? {} : { avatarRef }),
      createdAtMillis: Date.now(), updatedAtMillis: Date.now(),
    }
    this.transaction(() => {
      const count = this.database.prepare('SELECT count(*) AS count FROM self_role WHERE user_id = ? AND deleted=0')
        .get(userId) as { count: number }
      if (count.count >= 20) throw new Error('self-role-limit')
      this.database.prepare(`
        INSERT INTO self_role (user_id, role_id, name, avatar_ref, created_at_millis, updated_at_millis, name_at, avatar_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(userId, role.roleId, name, avatarRef ?? null, role.createdAtMillis, role.updatedAtMillis, role.updatedAtMillis, role.updatedAtMillis)
    })
    return role
  }

  async updateSelfRole(userId: number, roleId: string, name: string | undefined, avatarRef?: string): Promise<ArkmeSelfRole | undefined> {
    const row = this.database.prepare(`
      SELECT role_id, name, avatar_ref, created_at_millis, updated_at_millis
      FROM self_role WHERE user_id = ? AND role_id = ? AND deleted=0
    `).get(userId, roleId) as SelfRoleRow | undefined
    if (row === undefined) return undefined
    const nextName = name ?? row.name
    const nextAvatarRef = avatarRef === undefined ? row.avatar_ref : avatarRef || null
    const updatedAtMillis = Math.max(Date.now(), row.updated_at_millis + 1)
    this.database.prepare(`
      UPDATE self_role SET name_at=CASE WHEN name != ? THEN ? ELSE name_at END, avatar_at=CASE WHEN COALESCE(avatar_ref,'') != ? THEN ? ELSE avatar_at END, name = ?, avatar_ref = ?, updated_at_millis = ?
      WHERE user_id = ? AND role_id = ?
    `).run(nextName,updatedAtMillis,nextAvatarRef??'',updatedAtMillis,nextName, nextAvatarRef, updatedAtMillis, userId, roleId)
    this.secureDatabaseFiles()
    return selfRoleFromRow({ ...row, name: nextName, avatar_ref: nextAvatarRef, updated_at_millis: updatedAtMillis })
  }

  async deleteSelfRole(userId: number, roleId: string): Promise<boolean> {
    // The message snapshot intentionally remains after the role is deleted.
    const result = this.database.prepare('UPDATE self_role SET deleted=1, deleted_at=MAX(?,updated_at_millis+1),updated_at_millis=MAX(?,updated_at_millis+1) WHERE user_id = ? AND role_id = ? AND deleted=0').run(Date.now(),Date.now(),userId,roleId)
    this.secureDatabaseFiles()
    return Number(result.changes) > 0
  }

  async bindSelfRole(userId: number, recordUid: string, roleId: string): Promise<ArkmeSelfRoleSnapshot | undefined> {
    let snapshot: ArkmeSelfRoleSnapshot | undefined
    this.transaction(() => {
      const role = this.database.prepare(`
        SELECT role_id, name, avatar_ref, created_at_millis, updated_at_millis
        FROM self_role WHERE user_id = ? AND role_id = ? AND deleted=0
      `).get(userId, roleId) as SelfRoleRow | undefined
      if (role === undefined) return
      const existing = this.database.prepare(`
        SELECT role_id, role_name, avatar_ref FROM self_role_record
        WHERE user_id = ? AND record_uid = ?
      `).get(userId, recordUid) as SelfRoleBindingRow | undefined
      if (existing !== undefined) {
        if (existing.role_id !== roleId) throw new Error('self-role-record-conflict')
        snapshot = selfRoleSnapshotFromRow(existing)
        return
      }
      snapshot = { roleId, name: role.name, ...(role.avatar_ref === null ? {} : { avatarRef: role.avatar_ref }) }
      this.database.prepare(`
        INSERT INTO self_role_record (user_id, record_uid, role_id, role_name, avatar_ref, bound_at_millis)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, recordUid, roleId, role.name, role.avatar_ref, Date.now())
    })
    return snapshot
  }

  async unbindSelfRole(userId: number, recordUid: string, roleId: string): Promise<void> {
    this.database.prepare('DELETE FROM self_role_record WHERE user_id = ? AND record_uid = ? AND role_id = ? AND cloud_ack=0')
      .run(userId, recordUid, roleId)
    this.secureDatabaseFiles()
  }

  async rebindSelfRole(userId: number, recordUid: string, newRecordUid: string): Promise<boolean> {
    if (recordUid === newRecordUid) {
      return this.database.prepare('SELECT 1 FROM self_role_record WHERE user_id = ? AND record_uid = ?')
        .get(userId, recordUid) !== undefined
    }
    let rebound = false
    this.transaction(() => {
      const source = this.database.prepare(`
        SELECT role_id, role_name, avatar_ref, cloud_ack FROM self_role_record WHERE user_id = ? AND record_uid = ?
      `).get(userId, recordUid) as (SelfRoleBindingRow & {cloud_ack:number}) | undefined
      const target = this.database.prepare(`
        SELECT role_id, role_name, avatar_ref FROM self_role_record WHERE user_id = ? AND record_uid = ?
      `).get(userId, newRecordUid) as SelfRoleBindingRow | undefined
      if (source === undefined) { rebound = target !== undefined; return }
      if(source.cloud_ack===1)throw new Error('self-role-record-conflict')
      if (target !== undefined && (target.role_id !== source.role_id || target.role_name !== source.role_name || target.avatar_ref !== source.avatar_ref)) {
        throw new Error('self-role-record-conflict')
      }
      if (target === undefined) {
        this.database.prepare(`
          INSERT INTO self_role_record (user_id, record_uid, role_id, role_name, avatar_ref, bound_at_millis)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(userId, newRecordUid, source.role_id, source.role_name, source.avatar_ref, Date.now())
      }
      this.database.prepare('DELETE FROM self_role_record WHERE user_id = ? AND record_uid = ?').run(userId, recordUid)
      rebound = true
    })
    return rebound
  }

  async selfRoleSnapshots(userId: number, recordUids: readonly string[]): Promise<Map<string, ArkmeSelfRoleSnapshot>> {
    const uniqueUids = [...new Set(recordUids.filter(Boolean))].slice(0, 200)
    if (uniqueUids.length === 0) return new Map()
    const placeholders = uniqueUids.map(() => '?').join(',')
    const rows = this.database.prepare(`
      SELECT record_uid, role_id, role_name, avatar_ref FROM self_role_record
      WHERE user_id = ? AND record_uid IN (${placeholders})
    `).all(userId, ...uniqueUids) as unknown as Array<SelfRoleBindingRow & { record_uid: string }>
    return new Map(rows.map(row => [row.record_uid, selfRoleSnapshotFromRow(row)]))
  }

  /** Stable, account-scoped pages for a account-scoped snapshot inspection. No local row is marked synced or removed. */
  async selfRoleBindings(userId: number, afterRecordUid = '', limit = 200): Promise<ArkmeSelfRoleBindingPage> {
    const pageSize = Math.min(200, Math.max(1, Math.trunc(limit) || 200))
    const rows = this.database.prepare(`
      SELECT record_uid, role_id, role_name, avatar_ref, bound_at_millis
      FROM self_role_record WHERE user_id = ? AND record_uid > ?
      ORDER BY record_uid LIMIT ?
    `).all(userId, afterRecordUid, pageSize + 1) as unknown as Array<SelfRoleBindingRow & {
      record_uid: string
      bound_at_millis: number
    }>
    const page = rows.slice(0, pageSize)
    return {
      items: page.map(row => ({
        recordUid: row.record_uid,
        snapshot: selfRoleSnapshotFromRow(row),
        boundAtMillis: row.bound_at_millis,
      })),
      ...(rows.length > pageSize && page.length > 0 ? { nextCursor: page[page.length - 1]!.record_uid } : {}),
    }
  }

  async readDirectoryCache(userId: number): Promise<ArkmeSourceList | undefined> {
    const meta = this.database.prepare('SELECT payload FROM conversation_directory_meta WHERE user_id=?').get(userId) as { payload: string } | undefined
    if (meta === undefined) return undefined
    const rows = this.database.prepare('SELECT payload, visibility FROM conversation_directory WHERE user_id=?').all(userId) as unknown as Array<{ payload: string; visibility: string | null }>
    const projection = JSON.parse(meta.payload) as ArkmeDirectoryProjection
    return { directory: 'root', items: rows.map(row => stripArkmeSourceTransientPresence(JSON.parse(row.payload) as ArkmeSourceItem)), hasMore: projection.phase !== 'complete',
      projection: { ...projection, phase: 'cached', visibility: rows.flatMap(row => row.visibility === null ? [] : [JSON.parse(row.visibility)]).concat(projection.visibility.filter(item => item.entryKind === 'bot')) } }
  }

  async writeDirectoryCache(userId: number, page: ArkmeSourceList): Promise<void> {
    if (page.projection === undefined) return
    const visibility = new Map(page.projection.visibility.map(item => [item.entryRef, item]))
    this.transaction(() => {
      for (const key of page.projection!.removedSourceKeys ?? []) this.database.prepare('DELETE FROM conversation_directory WHERE user_id=? AND identity=?').run(userId, key)
      const upsert = this.database.prepare(`INSERT INTO conversation_directory VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, identity) DO UPDATE SET payload=excluded.payload,
          visibility=COALESCE(excluded.visibility, conversation_directory.visibility)
        WHERE conversation_directory.payload != excluded.payload OR (excluded.visibility IS NOT NULL AND excluded.visibility IS NOT conversation_directory.visibility)`)
      for (const source of page.items.filter(source => !page.projection!.removedSourceKeys?.includes(source.sourceKey ?? source.sourceRef))) upsert.run(userId, source.sourceKey ?? source.sourceRef, JSON.stringify(stripArkmeSourceTransientPresence(source)), visibility.has(source.sourceRef) ? JSON.stringify(visibility.get(source.sourceRef)) : null)
      for (const item of page.projection!.visibility.filter(item => item.entryKind === 'source')) {
        this.database.prepare("UPDATE conversation_directory SET visibility=? WHERE user_id=? AND json_extract(payload, '$.sourceRef')=? AND visibility IS NOT ?").run(JSON.stringify(item), userId, item.entryRef, JSON.stringify(item))
      }
      const previousMeta = this.database.prepare('SELECT payload FROM conversation_directory_meta WHERE user_id=?').get(userId) as { payload: string } | undefined
      const previousVisibility = previousMeta === undefined ? [] : (JSON.parse(previousMeta.payload) as ArkmeDirectoryProjection).visibility
      const botVisibility = new Map(previousVisibility.filter(item => item.entryKind === 'bot').map(item => [item.entryRef, item]))
      for (const item of page.projection!.visibility) if (item.entryKind === 'bot') botVisibility.set(item.entryRef, item)
      for (const ref of page.projection!.removedBotRefs ?? []) botVisibility.delete(ref)
      if (page.projection!.bots.length > 0) {
        const currentRefs = new Set(page.projection!.bots.map(bot => bot.botRef))
        for (const ref of botVisibility.keys()) if (!currentRefs.has(ref)) botVisibility.delete(ref)
      }
      this.database.prepare('INSERT INTO conversation_directory_meta VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload').run(userId, JSON.stringify({ ...page.projection, visibility: [...botVisibility.values()] }))
      const size = this.database.prepare('SELECT count(*) AS count, sum(length(CAST(payload AS BLOB))) AS bytes FROM conversation_directory WHERE user_id=?').get(userId) as { count: number; bytes: number }
      if (size.count > 20_000 || size.bytes > 32 * 1024 * 1024) throw new Error('Conversation directory cache capacity exceeded; synchronization remains incomplete')
    })
    this.secureDatabaseFiles()
  }

  async selfRoleAvatarLocalRef(userId: number, fileAssetUid: string): Promise<string | undefined> {
    return (this.database.prepare('SELECT local_ref FROM self_role_avatar_asset WHERE user_id=? AND asset_uid=? LIMIT 1')
      .get(userId, fileAssetUid) as { local_ref: string } | undefined)?.local_ref
  }

  private flushPendingAvatarTouches(): void {
    if (this.pendingAvatarTouches.size === 0) return
    const update = this.database.prepare('UPDATE avatar_cache SET touched_at=? WHERE user_id=? AND image_ref=? AND touched_at < ?')
    for (const entry of this.pendingAvatarTouches.values()) {
      update.run(entry.touchedAt, entry.userId, entry.imageRef, entry.touchedAt)
    }
    this.pendingAvatarTouches.clear()
  }

  async readAvatarCacheEntry(userId: number, imageRef: string, maxAgeMillis?: number): Promise<{ image: ArkmeImageBytes; touchedAt: number } | undefined> {
    const row = this.database.prepare('SELECT media_type, data, touched_at FROM avatar_cache WHERE user_id=? AND image_ref=?').get(userId, imageRef) as { media_type: ArkmeImageBytes['mediaType']; data: Uint8Array; touched_at: number } | undefined
    if (row === undefined) return undefined
    const now = Date.now()
    if (maxAgeMillis !== undefined) {
      if (now - row.touched_at >= maxAgeMillis) return undefined
    } else if (now - row.touched_at >= 60 * 60_000) {
      // Avoid synchronous SQLite writes on hot read paths; flush buffered touches on write/close.
      const touchKey = `${String(userId)}\0${imageRef}`
      if (this.pendingAvatarTouches.size >= 1_024 && !this.pendingAvatarTouches.has(touchKey)) {
        const oldestKey = this.pendingAvatarTouches.keys().next().value
        if (oldestKey !== undefined) this.pendingAvatarTouches.delete(oldestKey)
      }
      this.pendingAvatarTouches.set(touchKey, { userId, imageRef, touchedAt: now })
    }
    return {
      image: { mediaType: row.media_type, data: row.data, bytes: row.data.byteLength },
      touchedAt: row.touched_at,
    }
  }

  async readAvatarCache(userId: number, imageRef: string, maxAgeMillis?: number): Promise<ArkmeImageBytes | undefined> {
    return (await this.readAvatarCacheEntry(userId, imageRef, maxAgeMillis))?.image
  }

  async deleteAvatarCache(userId: number, imageRef: string): Promise<void> {
    const thumbRef = imageRef.startsWith('thumb128:') ? undefined : `thumb128:${imageRef}`
    this.pendingAvatarTouches.delete(`${String(userId)}\0${imageRef}`)
    if (thumbRef !== undefined) {
      this.pendingAvatarTouches.delete(`${String(userId)}\0${thumbRef}`)
      this.database.prepare('DELETE FROM avatar_cache WHERE user_id=? AND image_ref IN (?, ?)').run(userId, imageRef, thumbRef)
    } else {
      this.database.prepare('DELETE FROM avatar_cache WHERE user_id=? AND image_ref=?').run(userId, imageRef)
    }
  }

  async writeAvatarCache(userId: number, imageRef: string, image: ArkmeImageBytes): Promise<void> {
    if (image.bytes > 8 * 1024 * 1024) throw new Error("Avatar exceeds the established image limit")
    this.transaction(() => {
      this.flushPendingAvatarTouches()
      this.database.prepare(`INSERT INTO avatar_cache VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, image_ref)
        DO UPDATE SET media_type=excluded.media_type, data=excluded.data, touched_at=excluded.touched_at`).run(userId, imageRef, image.mediaType, image.data, Date.now())
      // Disk cache has a byte budget; eviction never deletes directory identities or preferences.
      let bytes = (this.database.prepare('SELECT COALESCE(sum(length(data)),0) AS bytes FROM avatar_cache').get() as { bytes: number }).bytes
      if (bytes <= 256 * 1024 * 1024) return
      // Expand directory JSON once, instead of once per cached image on the Host thread.
      const oldest = this.database.prepare(`WITH referenced(user_id, image_ref) AS MATERIALIZED (
        SELECT d.user_id, j.value FROM conversation_directory d, json_tree(d.payload) j
        UNION
        SELECT m.user_id, j.value FROM conversation_directory_meta m, json_tree(m.payload) j
      )
      SELECT a.user_id, a.image_ref, length(a.data) AS bytes FROM avatar_cache a
      WHERE NOT EXISTS (
        SELECT 1 FROM referenced r
        WHERE r.user_id=a.user_id
          AND r.image_ref=(CASE WHEN a.image_ref LIKE 'thumb128:%' THEN substr(a.image_ref, 10) ELSE a.image_ref END)
      )
      ORDER BY a.touched_at`).all() as unknown as Array<{ user_id: number; image_ref: string; bytes: number }>
      for (const row of oldest) {
        if (bytes <= 256 * 1024 * 1024) break
        this.database.prepare('DELETE FROM avatar_cache WHERE user_id=? AND image_ref=?').run(row.user_id, row.image_ref)
        bytes -= row.bytes
      }
      if (bytes > 256 * 1024 * 1024) throw new Error("Avatar cache capacity exceeded; previous directory images retained")
    })
    this.secureDatabaseFiles()
  }

  async cachedSnapshot(userId: number): Promise<ArkmeCachedSnapshot> {
    await this.ensureMigrated(userId)
    const rows = this.database.prepare(`
      SELECT ${RECORD_CACHE_SELECT_COLUMNS}
      FROM record_cache
      WHERE user_id = ?
      ORDER BY send_at_millis DESC, record_uid DESC
      LIMIT 5000
    `).all(userId) as unknown as RecordRow[]
    const meta = this.database.prepare(`
      SELECT record_count, words_count, total_sec, has_more,
             next_cursor_send_at, next_cursor_record_uid, refreshed_at_millis, revision
      FROM cache_meta WHERE user_id = ?
    `).get(userId) as unknown as MetaRow | undefined
    return {
      items: rows.map(row => this.recordFromRow(row)),
      hasMore: meta?.has_more === 1,
      ...(meta?.next_cursor_send_at != null && meta.next_cursor_send_at > 0
        && meta.next_cursor_record_uid != null && meta.next_cursor_record_uid !== ''
        ? { nextCursor: { sendAtMillis: meta.next_cursor_send_at, recordUid: meta.next_cursor_record_uid } }
        : {}),
      ...(meta === undefined
        ? {}
        : { summary: { recordCount: meta.record_count, wordsCount: meta.words_count, totalSec: meta.total_sec } }),
      cachedAtMillis: meta?.refreshed_at_millis ?? 0,
      revision: meta?.revision ?? 0,
    }
  }

  async queryCached(
    userId: number,
    options: { query?: string; limit: number; beforeMillis?: number },
  ): Promise<ArkmeCachedQueryResult> {
    await this.ensureMigrated(userId)
    const limit = Math.min(30, Math.max(1, Math.trunc(options.limit)))
    const query = options.query?.trim() ?? ''
    const pattern = `%${query.replace(/[\\%_]/g, value => `\\${value}`)}%`
    const beforeMillis = options.beforeMillis ?? Number.MAX_SAFE_INTEGER
    const rows = (query === ''
      ? this.database.prepare(`
          SELECT ${RECORD_CACHE_SELECT_COLUMNS}
          FROM record_cache
          WHERE user_id = ? AND send_at_millis < ?
          ORDER BY send_at_millis DESC, record_uid DESC
          LIMIT ?
        `).all(userId, beforeMillis, limit)
      : this.database.prepare(`
          SELECT ${RECORD_CACHE_SELECT_COLUMNS}
          FROM record_cache
          WHERE user_id = ? AND send_at_millis < ?
            AND (text_content LIKE ? ESCAPE '\\' COLLATE NOCASE OR title LIKE ? ESCAPE '\\' COLLATE NOCASE)
          ORDER BY send_at_millis DESC, record_uid DESC
          LIMIT ?
        `).all(userId, beforeMillis, pattern, pattern, limit)) as unknown as RecordRow[]
    const meta = this.database.prepare(`
      SELECT has_more, refreshed_at_millis, pagination_initialized, revision
      FROM cache_meta WHERE user_id = ?
    `).get(userId) as unknown as Pick<MetaRow, 'has_more' | 'refreshed_at_millis' | 'pagination_initialized' | 'revision'> | undefined
    return {
      items: rows.map(row => this.recordFromRow(row)),
      cacheComplete: meta?.pagination_initialized === 1 && meta.has_more === 0,
      cachedAtMillis: meta?.refreshed_at_millis ?? 0,
      revision: meta?.revision ?? 0,
    }
  }

  async revision(userId: number): Promise<number> {
    await this.ensureMigrated(userId)
    const row = this.database.prepare('SELECT revision FROM cache_meta WHERE user_id = ?')
      .get(userId) as unknown as { revision: number } | undefined
    return row?.revision ?? 0
  }

  async cachedProfile(userId: number): Promise<ArkmeUserProfileSnapshot> {
    await this.ensureMigrated(userId)
    const row = this.database.prepare(`
      SELECT user_id, display_name, nickname, avatar_ref, avatar_asset_ref, avatar_url, arkme_id,
             can_update_arkme_id, account_type, created_at, bind_apple, bind_wechat, bind_google,
             phone_masked, email_masked, updated_at_millis
      FROM user_profile_cache WHERE user_id = ?
    `).get(userId) as unknown as ProfileRow | undefined
    return {
      profile: row === undefined ? null : this.profileFromRow(row),
      cachedAtMillis: row?.updated_at_millis ?? 0,
      revision: await this.revision(userId),
    }
  }

  async readBotDisplayCache(scope: string): Promise<readonly BotDisplayCacheEntry[]> {
    const row = this.database.prepare('SELECT payload FROM bot_display_cache WHERE scope = ?').get(scope) as { payload: string } | undefined
    if (!row || Buffer.byteLength(row.payload) > 1_000_000) return []
    try {
      const entries = JSON.parse(row.payload) as BotDisplayCacheEntry[]
      if (!Array.isArray(entries) || entries.length > 512) return []
      return entries.filter(entry => entry && typeof entry.uid === 'string' && entry.uid.length > 0 && entry.uid.length <= 512
        && Number.isSafeInteger(entry.observedAt) && entry.observedAt > 0
        && (entry.profile === undefined || entry.profile && typeof entry.profile.displayName === 'string'
          && (entry.profile.avatarUrl === undefined || typeof entry.profile.avatarUrl === 'string')))
    } catch { return [] }
  }

  async writeBotDisplayCache(scope: string, entries: readonly BotDisplayCacheEntry[]): Promise<void> {
    const payload = JSON.stringify(entries)
    if (entries.length > 512 || Buffer.byteLength(payload) > 1_000_000) return
    this.database.prepare(`INSERT INTO bot_display_cache(scope,payload,updated_at_millis) VALUES(?,?,?)
      ON CONFLICT(scope) DO UPDATE SET payload=excluded.payload, updated_at_millis=excluded.updated_at_millis`)
      .run(scope, payload, Date.now())
    this.database.prepare(`DELETE FROM bot_display_cache WHERE scope IN
      (SELECT scope FROM bot_display_cache ORDER BY updated_at_millis DESC, scope LIMIT -1 OFFSET 128)`).run()
  }

  async clearPublicPeople(environment: string, viewer: number, target?: number): Promise<void> {
    if (target === undefined) this.database.prepare('DELETE FROM public_person_cache WHERE environment=? AND viewer_id=?').run(environment, viewer)
    else this.database.prepare('DELETE FROM public_person_cache WHERE environment=? AND viewer_id=? AND target_id=?').run(environment, viewer, target)
  }

  async cachedPublicPerson(environment: string, viewer: number, target: number): Promise<PublicPersonSnapshot | undefined> {
    const row = this.database.prepare('SELECT payload FROM public_person_cache WHERE environment = ? AND viewer_id = ? AND target_id = ?').get(environment, viewer, target) as { payload: string } | undefined
    if (!row) return
    try {
      const value = Buffer.byteLength(row.payload) <= 8192 ? publicPersonSnapshot(JSON.parse(row.payload), target) : undefined
      if (value) return value
    } catch { /* Corrupt cache is a miss, never a blocked profile. */ }
    this.database.prepare('DELETE FROM public_person_cache WHERE environment=? AND viewer_id=? AND target_id=? AND payload=?').run(environment, viewer, target, row.payload)
    return undefined
  }

  async cachePublicPeople(environment: string, viewer: number, entries: readonly PublicPersonSnapshot[], missing: readonly number[], observedAt: number): Promise<void> {
    if (!['prod', 'test'].includes(environment) || !Number.isSafeInteger(viewer) || viewer <= 0 || entries.length + missing.length > 50 || !Number.isSafeInteger(observedAt)) return
    const values = entries.flatMap(entry => {
      const value = publicPersonSnapshot(entry, entry?.profile?.userId)
      if (!value) return []
      const payload = JSON.stringify(value)
      return Buffer.byteLength(payload) <= 8192 ? [{ value, payload }] : []
    })
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const upsert = this.database.prepare(`INSERT INTO public_person_cache(environment, viewer_id, target_id, payload, updated_at_millis) VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(environment, viewer_id, target_id) DO UPDATE SET payload=excluded.payload, updated_at_millis=excluded.updated_at_millis WHERE excluded.updated_at_millis >= public_person_cache.updated_at_millis`)
      for (const { value, payload } of values) upsert.run(environment, viewer, value.profile.userId, payload, value.updatedAtMillis)
      const remove = this.database.prepare('DELETE FROM public_person_cache WHERE environment=? AND viewer_id=? AND target_id=? AND updated_at_millis<=?')
      for (const id of missing) if (Number.isSafeInteger(id) && id > 0) remove.run(environment, viewer, id, observedAt)
      this.database.prepare(`DELETE FROM public_person_cache WHERE environment=? AND viewer_id=? AND target_id NOT IN
        (SELECT target_id FROM public_person_cache WHERE environment=? AND viewer_id=? ORDER BY updated_at_millis DESC, target_id LIMIT ?)`)
        .run(environment, viewer, environment, viewer, PUBLIC_PERSON_MAX_ENTRIES)
      this.database.exec('COMMIT')
    } catch (error) { this.database.exec('ROLLBACK'); throw error }
  }

  async cachedConversationMembers(userId: number, group: string): Promise<ArkmeConversationMemberCache | undefined> {
    return this.readConversationMembers(userId, group)
  }

  private readConversationMembers(userId: number, group: string): ArkmeConversationMemberCache | undefined {
    const row = this.database.prepare('SELECT snapshot_json, updated_at_millis FROM conversation_member_cache WHERE user_id = ? AND group_key = ?').get(userId, group) as { snapshot_json: string; updated_at_millis: number } | undefined
    if (row === undefined || Date.now() - row.updated_at_millis > 14 * 24 * 60 * 60 * 1000 || Buffer.byteLength(row.snapshot_json) > 4_000_000) return undefined
    try {
      const data = JSON.parse(row.snapshot_json) as ArkmeConversationMemberCache & { schemaVersion: number }
      if (data.schemaVersion !== 1 || !Array.isArray(data.items) || data.items.length > 20_000 || !Array.isArray(data.joinEvents)) return undefined
      const items = data.items.map(cachedMemberItem)
      if (items.some(item => item === undefined) || new Set(items.map(item => item!.memberRef)).size !== items.length) return undefined
      const joinEvents = mergeMemberJoinEvents([], data.joinEvents)
      return { items: items as ArkmeConversationMemberCache['items'], joinEvents, cachedAtMillis: row.updated_at_millis }
    } catch { return undefined }
  }

  async mergeConversationMembers(userId: number, group: string, update: ArkmeConversationMemberUpdate): Promise<void> {
    validateMemberUpdate(update)
    // This read/merge/write is synchronous in one SQLite owner turn; concurrent pages cannot lose updates.
    const previous = this.readConversationMembers(userId, group)
    if (update.kind === 'presentation' && previous === undefined) return
    const members = new Map(previous?.items.map(item => [item.memberRef, item]))
    applyMemberUpdate(members, update)
    const joins = mergeMemberJoinEvents(previous?.joinEvents ?? [], update.kind === 'membership' ? update.joinEvents ?? [] : [])
    this.writeConversationMembers(userId, group, [...members.values()], joins)
  }

  async forgetCachedMembers(userId: number, group: string, refs: readonly string[]): Promise<void> {
    const cache = this.readConversationMembers(userId, group)
    if (cache === undefined) return
    const invalid = new Set(refs)
    this.writeConversationMembers(userId, group, cache.items.filter(item => !invalid.has(item.memberRef)), cache.joinEvents)
  }

  private writeConversationMembers(userId: number, group: string, items: ArkmeConversationMemberCache['items'], joins: ArkmeConversationMemberCache['joinEvents']): void {
    const payload = JSON.stringify({ schemaVersion: 1, items, joinEvents: joins })
    if (items.length > 20_000 || Buffer.byteLength(payload) > 4_000_000) return
    this.database.prepare('INSERT INTO conversation_member_cache (user_id, group_key, snapshot_json, payload_bytes, updated_at_millis) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, group_key) DO UPDATE SET snapshot_json=excluded.snapshot_json, payload_bytes=excluded.payload_bytes, updated_at_millis=excluded.updated_at_millis').run(userId, group, payload, Buffer.byteLength(payload), Date.now())
    this.database.prepare('DELETE FROM conversation_member_cache WHERE updated_at_millis < ? OR rowid NOT IN (SELECT rowid FROM conversation_member_cache ORDER BY updated_at_millis DESC, rowid DESC LIMIT 100)').run(Date.now() - 14 * 24 * 60 * 60 * 1000)
    while (Number(this.database.prepare('SELECT COALESCE(SUM(payload_bytes), 0) AS bytes FROM conversation_member_cache').get()?.bytes) > 32 * 1024 * 1024) {
      this.database.prepare('DELETE FROM conversation_member_cache WHERE rowid = (SELECT rowid FROM conversation_member_cache ORDER BY updated_at_millis, rowid LIMIT 1)').run()
    }
  }

  async clearConversationMembers(userId: number, group: string): Promise<void> {
    this.database.prepare('DELETE FROM conversation_member_cache WHERE user_id = ? AND group_key = ?').run(userId, group)
  }

  async cacheProfile(userId: number, profile: ArkmeUserProfile): Promise<ArkmeUserProfileSnapshot> {
    await this.ensureMigrated(userId)
    const now = Date.now()
    this.transaction(() => {
      this.database.prepare(`
        INSERT INTO user_profile_cache (
          user_id, display_name, nickname, avatar_ref, avatar_asset_ref, avatar_url, arkme_id,
          can_update_arkme_id, account_type, created_at, bind_apple, bind_wechat, bind_google,
          phone_masked, email_masked, updated_at_millis
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          display_name = excluded.display_name,
          nickname = excluded.nickname,
          avatar_ref = excluded.avatar_ref,
          avatar_asset_ref = excluded.avatar_asset_ref,
          avatar_url = excluded.avatar_url,
          arkme_id = excluded.arkme_id,
          can_update_arkme_id = excluded.can_update_arkme_id,
          account_type = excluded.account_type,
          created_at = excluded.created_at,
          bind_apple = excluded.bind_apple,
          bind_wechat = excluded.bind_wechat,
          bind_google = excluded.bind_google,
          phone_masked = excluded.phone_masked,
          email_masked = excluded.email_masked,
          updated_at_millis = excluded.updated_at_millis
      `).run(
        userId, profile.displayName, profile.nickname, profile.avatarRef,
        profile.avatarAssetRef ?? null, profile.avatarUrl ?? null, profile.arkmeId,
        profile.canUpdateArkmeId === undefined ? null : profile.canUpdateArkmeId ? 1 : 0,
        profile.accountType, profile.createdAt,
        profile.bindings.apple ? 1 : 0, profile.bindings.wechat ? 1 : 0, profile.bindings.google ? 1 : 0,
        profile.contact.phoneMasked ?? null, profile.contact.emailMasked ?? null, now,
      )
      this.bumpRevision(userId)
    })
    return await this.cachedProfile(userId)
  }

  async cacheSummary(userId: number, summary: ArkmeSelfSummary): Promise<void> {
    await this.ensureMigrated(userId)
    this.database.prepare(`
      INSERT INTO cache_meta (
        user_id, record_count, words_count, total_sec, revision, refreshed_at_millis
      ) VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        record_count = excluded.record_count,
        words_count = excluded.words_count,
        total_sec = excluded.total_sec,
        revision = cache_meta.revision + 1,
        refreshed_at_millis = excluded.refreshed_at_millis
    `).run(userId, summary.recordCount, summary.wordsCount, summary.totalSec, Date.now())
    this.secureDatabaseFiles()
  }

  async cachePage(userId: number, page: ArkmeSelfRecordList, requestCursor?: ArkmeRecordCursor): Promise<void> {
    await this.ensureMigrated(userId)
    this.transaction(() => {
      for (const item of page.items) this.upsertSyncedRecord(userId, item)
      this.database.prepare(`
        INSERT INTO cache_meta (
          user_id, has_more, next_cursor_send_at, next_cursor_record_uid,
          pagination_initialized, revision, refreshed_at_millis
        ) VALUES (?, ?, ?, ?, 1, 1, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          has_more = CASE WHEN cache_meta.pagination_initialized = 0 OR ? = 1 THEN excluded.has_more ELSE cache_meta.has_more END,
          next_cursor_send_at = CASE WHEN cache_meta.pagination_initialized = 0 OR ? = 1 THEN excluded.next_cursor_send_at ELSE cache_meta.next_cursor_send_at END,
          next_cursor_record_uid = CASE WHEN cache_meta.pagination_initialized = 0 OR ? = 1 THEN excluded.next_cursor_record_uid ELSE cache_meta.next_cursor_record_uid END,
          pagination_initialized = 1,
          revision = cache_meta.revision + 1,
          refreshed_at_millis = excluded.refreshed_at_millis
      `).run(
        userId,
        page.hasMore ? 1 : 0,
        page.nextCursor?.sendAtMillis ?? null,
        page.nextCursor?.recordUid ?? null,
        Date.now(),
        requestCursor === undefined ? 0 : 1,
        requestCursor === undefined ? 0 : 1,
        requestCursor === undefined ? 0 : 1,
      )
    })
  }

  async listPending(userId: number, page?: { environment?: string; limit: number; before: import('./self-feed-cursor.js').SelfFeedBoundary | undefined }): Promise<ArkmePendingWrite[]> {
    await this.ensureMigrated(userId)
    const rows = this.database.prepare(`
      SELECT record_uid, text_content, created_at_millis, send_at_millis, attempts, last_error,
             record_duration_millis, capture_context_json, content_payload_json
      FROM record_cache
      WHERE user_id = ? AND sync_state IN ('pending', 'failed')
      ${page?.environment ? 'AND NOT EXISTS (SELECT 1 FROM self_feed_locks WHERE environment=? AND user_id=record_cache.user_id AND uid=record_cache.record_uid) AND NOT EXISTS (SELECT 1 FROM self_feed_deletions WHERE environment=? AND user_id=record_cache.user_id AND uid=record_cache.record_uid)' : ''}
      ${page?.before ? 'AND (send_at_millis,record_uid)<(?,?)' : ''}
      ${page ? 'ORDER BY send_at_millis DESC,record_uid DESC LIMIT ?' : 'ORDER BY created_at_millis ASC, record_uid ASC'}
    `).all(userId, ...(page?.environment ? [page.environment, page.environment] : []), ...(page?.before ? [page.before.sendAtMillis, page.before.itemUid] : []),
      ...(page ? [Math.min(101, Math.max(1, page.limit))] : [])) as unknown as Array<Pick<
      RecordRow, 'record_uid' | 'text_content' | 'created_at_millis' | 'send_at_millis' | 'attempts' | 'last_error'
        | 'record_duration_millis' | 'capture_context_json' | 'content_payload_json'
    >>
    return rows.map(row => {
      const captureContext = this.pendingCaptureContext(row.capture_context_json)
      const recordDurationMillis = Math.max(0, Math.trunc(row.record_duration_millis ?? 0))
      return {
        recordUid: row.record_uid,
        ...this.excerptFields(row.content_payload_json,row.text_content),
        ...this.textFormatField(row.content_payload_json),
        textContent: row.text_content,
        createdAtMillis: row.created_at_millis,
        sendAtMillis: row.send_at_millis,
        attempts: row.attempts,
        ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
        ...(captureContext === undefined ? {} : { captureContext }),
        ...(row.last_error == null || row.last_error === '' ? {} : { lastError: row.last_error }),
      }
    })
  }

  async putPending(userId: number, pending: ArkmePendingWrite): Promise<void> {
    await this.ensureMigrated(userId)
    this.insertPending(userId, pending)
    this.bumpRevision(userId)
    this.secureDatabaseFiles()
  }

  async updatePendingSendAt(
    userId: number,
    recordUid: string,
    expectedSendAtMillis: number,
    nextSendAtMillis: number,
  ): Promise<boolean> {
    await this.ensureMigrated(userId)
    const existing = this.database.prepare(`
      SELECT text_content, content_payload_json, sync_state, send_at_millis
      FROM record_cache
      WHERE user_id = ? AND record_uid = ?
    `).get(userId, recordUid) as {
      text_content: string
      content_payload_json: string | null
      sync_state: string
      send_at_millis: number
    } | undefined
    if (!existing || (existing.sync_state !== 'pending' && existing.sync_state !== 'failed') || existing.send_at_millis !== expectedSendAtMillis) {
      return false
    }
    if (this.excerptFields(existing.content_payload_json, existing.text_content).excerpt?.kind === 'forward') {
      return false
    }
    const result = this.database.prepare(`
      UPDATE record_cache
      SET send_at_millis = ?, updated_at_millis = ?
      WHERE user_id = ? AND record_uid = ? AND sync_state IN ('pending', 'failed') AND send_at_millis = ?
    `).run(nextSendAtMillis, Date.now(), userId, recordUid, expectedSendAtMillis)
    const updated = Number(result.changes) > 0
    if (updated) this.bumpRevision(userId)
    this.secureDatabaseFiles()
    return updated
  }

  async discardPending(userId: number, pending: ArkmePendingWrite): Promise<void> {
    await this.ensureMigrated(userId)
    const result = this.database.prepare(`
      DELETE FROM record_cache
      WHERE user_id = ? AND record_uid = ? AND sync_state IN ('pending', 'failed')
        AND send_at_millis = ? AND text_content = ? AND content_payload_json IS ?
    `).run(userId, pending.recordUid, pending.sendAtMillis, pending.textContent,
      this.contentPayloadJson(pending.excerpt, pending.textFormat))
    if (Number(result.changes) > 0) this.bumpRevision(userId)
    this.secureDatabaseFiles()
  }

  async listExtensionReviewOperations(userId: number): Promise<ArkmeExtensionReviewOperation[]> {
    await this.ensureMigrated(userId)
    const rows = this.database.prepare(`
      SELECT extension_id, record_uid, parent_review_id, text_content, rating,
             client_mutation_id, operation_state, attempts, last_error, created_at_millis
      FROM extension_review_outbox
      WHERE user_id = ?
      ORDER BY created_at_millis ASC, client_mutation_id ASC
    `).all(userId) as unknown as Array<{
      extension_id: string
      record_uid: string
      parent_review_id: string | null
      text_content: string
      rating: number | null
      client_mutation_id: string
      operation_state: ArkmeExtensionReviewOperation['state']
      attempts: number
      last_error: string | null
      created_at_millis: number
    }>
    return rows.map(row => ({
      extensionId: row.extension_id,
      recordUid: row.record_uid,
      ...(row.parent_review_id == null || row.parent_review_id === '' ? {} : { parentReviewId: row.parent_review_id }),
      textContent: row.text_content,
      ...(row.rating == null ? {} : { rating: row.rating }),
      clientMutationId: row.client_mutation_id,
      state: row.operation_state,
      attempts: row.attempts,
      createdAtMillis: row.created_at_millis,
      ...(row.last_error == null || row.last_error === '' ? {} : { lastError: row.last_error }),
    }))
  }

  async putExtensionReviewOperation(userId: number, operation: ArkmeExtensionReviewOperation): Promise<void> {
    await this.ensureMigrated(userId)
    const now = Date.now()
    this.database.prepare(`
      INSERT INTO extension_review_outbox (
        user_id, client_mutation_id, extension_id, record_uid, parent_review_id,
        text_content, rating, operation_state, attempts, last_error,
        created_at_millis, updated_at_millis
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, client_mutation_id) DO UPDATE SET
        extension_id = excluded.extension_id,
        record_uid = excluded.record_uid,
        parent_review_id = excluded.parent_review_id,
        text_content = excluded.text_content,
        rating = excluded.rating,
        operation_state = excluded.operation_state,
        attempts = excluded.attempts,
        last_error = excluded.last_error,
        updated_at_millis = excluded.updated_at_millis
    `).run(
      userId, operation.clientMutationId, operation.extensionId, operation.recordUid,
      operation.parentReviewId ?? null, operation.textContent, operation.rating ?? null,
      operation.state, operation.attempts, operation.lastError ?? null,
      operation.createdAtMillis, now,
    )
    this.secureDatabaseFiles()
  }

  async markExtensionReviewOperation(
    userId: number,
    clientMutationId: string,
    state: ArkmeExtensionReviewOperation['state'],
    error?: string,
  ): Promise<void> {
    await this.ensureMigrated(userId)
    this.database.prepare(`
      UPDATE extension_review_outbox
      SET operation_state = ?, attempts = attempts + 1, last_error = ?, updated_at_millis = ?
      WHERE user_id = ? AND client_mutation_id = ?
    `).run(state, error?.slice(0, 500) ?? null, Date.now(), userId, clientMutationId)
    this.secureDatabaseFiles()
  }

  async removeExtensionReviewOperation(userId: number, clientMutationId: string): Promise<void> {
    await this.ensureMigrated(userId)
    this.database.prepare(`
      DELETE FROM extension_review_outbox WHERE user_id = ? AND client_mutation_id = ?
    `).run(userId, clientMutationId)
    this.secureDatabaseFiles()
  }

  async getLongArticleDraft(userId: number, sourceRef: string, itemUid?: string): Promise<ArkmeLongArticleDraft | undefined> {
    return await this.operationalState.getLongArticleDraft(userId, sourceRef, itemUid)
  }

  async putLongArticleDraft(userId: number, draft: ArkmeLongArticleDraft): Promise<void> {
    await this.operationalState.putLongArticleDraft(userId, draft)
  }

  async removeLongArticleDraft(userId: number, sourceRef: string, itemUid?: string): Promise<void> {
    await this.operationalState.removeLongArticleDraft(userId, sourceRef, itemUid)
  }

  async getRecordReeditDraft(
    userId: number,
    sourceIdentityKey: string,
    itemUid: string,
  ): Promise<ArkmeRecordReeditDraft | undefined> {
    return await this.operationalState.getRecordReeditDraft(userId, sourceIdentityKey, itemUid)
  }

  async putRecordReeditDraft(
    userId: number,
    draft: Omit<ArkmeRecordReeditDraft, 'draftRevision'>,
    expectedRevision?: number,
  ): Promise<ArkmeRecordReeditDraft> {
    return await this.operationalState.putRecordReeditDraft(userId, draft, expectedRevision)
  }

  async recordReeditFileRefs(userId: number): Promise<string[]> {
    return await this.operationalState.recordReeditFileRefs(userId)
  }

  async arkoPendingTurns(userId:number) { return this.operationalState.arkoPendingTurns(userId) }
  async arkoTurn(userId:number,uid:string) { return this.operationalState.arkoTurn(userId,uid) }
  async prepareArkoTurn(userId:number,turn:import('./arko-turn-contract.js').ArkmeArkoPendingTurn,request?:Record<string,unknown>) { return this.operationalState.prepareArkoTurn(userId,turn,request) }
  async acknowledgeArkoTurn(userId:number,uid:string) { return this.operationalState.acknowledgeArkoTurn(userId,uid) }
  async arkoFileRefs(userId:number) { return this.operationalState.arkoFileRefs(userId) }

  async teamMemberAddition(scope: string, teamId: string, change?: {put: import('./team-member-add-contract.js').TeamMemberAdditionAttempt} | {ack: string}) { return this.operationalState.teamMemberAddition(scope, teamId, change) }
  async readDayReviewPending(scope: string, day: string) { return this.operationalState.readDayReviewPending(scope, day) }
  async recordingVoiceDraft(scope: string, change?: import('./recording-voice-trigger-contract.js').RecordingVoiceDraft) { return this.operationalState.recordingVoiceDraft(scope, change) }
  async recordingDeletionPermission(scope: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal) {
    return await this.operationalState.recordingDeletionPermission(scope, change, signal)
  }
  async prepareDayReview(scope: string, day: string, request: Record<string, unknown>) { return this.operationalState.prepareDayReview(scope, day, request) }
  async acknowledgeDayReview(scope: string, day: string, requestId: string) { return this.operationalState.acknowledgeDayReview(scope, day, requestId) }

  async listRecordReeditSubmissions(userId: number) {
    return await this.operationalState.listRecordReeditSubmissions(userId)
  }

  async acknowledgeRecordReeditSubmission(userId: number, identity: string, submissionId: string, version: number) {
    return await this.operationalState.acknowledgeRecordReeditSubmission(userId, identity, submissionId, version)
  }

  async discardRecordReeditCandidate(userId: number, sourceIdentityKey: string, itemUid: string, expectedRevision: number) {
    return await this.operationalState.discardRecordReeditCandidate(userId, sourceIdentityKey, itemUid, expectedRevision)
  }

  async putRecordReeditSubmission(userId: number, job: import('./record-reedit-contract.js').ArkmeRecordReeditSubmission, expectedId?: string) {
    return await this.operationalState.putRecordReeditSubmission(userId, job, expectedId)
  }

  async removeRecordReeditDraft(
    userId: number,
    sourceIdentityKey: string,
    itemUid: string,
    expectedRevision: number,
    expectedCandidate?: ArkmeRecordReeditDraft,
  ): Promise<boolean> {
    return await this.operationalState.removeRecordReeditDraft(
      userId, sourceIdentityKey, itemUid, expectedRevision, expectedCandidate,
    )
  }

  async importTasks(...args: Parameters<ArkmeStateStore['importTasks']>) {
    return await this.operationalState.importTasks(...args)
  }

  async listRecordingImportJobs(userId: number): Promise<RecordingImportJob[]> {
    return await this.operationalState.listRecordingImportJobs(userId)
  }

  async recordingImportStrategies(...args: Parameters<ArkmeStateStore['recordingImportStrategies']>) {
    return await this.operationalState.recordingImportStrategies(...args)
  }

  async recordingImportSourceTags(...args: Parameters<ArkmeStateStore['recordingImportSourceTags']>) {
    return await this.operationalState.recordingImportSourceTags(...args)
  }

  async planRecordingToolBatch(...args: Parameters<ArkmeStateStore['planRecordingToolBatch']>) {
    return await this.operationalState.planRecordingToolBatch(...args)
  }

  async listAllRecordingImportJobs(): Promise<RecordingImportJob[]> {
    return await this.operationalState.listAllRecordingImportJobs()
  }

  async getRecordingImportJob(userId: number, jobId: string): Promise<RecordingImportJob | undefined> {
    return await this.operationalState.getRecordingImportJob(userId, jobId)
  }

  async putRecordingImportJob(userId: number, job: RecordingImportJob): Promise<void> {
    await this.operationalState.putRecordingImportJob(userId, job)
  }

  async admitRecordingImportJob(
    userId: number,
    job: RecordingImportJob,
    signal?: AbortSignal,
  ): ReturnType<ArkmeStateStore['admitRecordingImportJob']> {
    return await this.operationalState.admitRecordingImportJob(userId, job, signal)
  }

  async replaceRecordingImportJob(
    userId: number,
    job: RecordingImportJob,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return await this.operationalState.replaceRecordingImportJob(userId, job, expectedRevision, signal)
  }

  async removeRecordingImportJob(userId: number, jobId: string): Promise<void> {
    await this.operationalState.removeRecordingImportJob(userId, jobId)
  }

  async markAttempt(userId: number, recordUid: string, error: string): Promise<void> {
    await this.ensureMigrated(userId)
    const result = this.database.prepare(`
      UPDATE record_cache
      SET sync_state = 'failed', attempts = attempts + 1, last_error = ?, updated_at_millis = ?
      WHERE user_id = ? AND record_uid = ? AND sync_state IN ('pending', 'failed')
    `).run(error.slice(0, 500), Date.now(), userId, recordUid)
    if (Number(result.changes) > 0) this.bumpRevision(userId)
    this.secureDatabaseFiles()
  }

  async markSynced(userId: number, recordUid: string, status: number, sendAtMillis?: number): Promise<void> {
    await this.ensureMigrated(userId)
    const now = Date.now()
    const result = sendAtMillis !== undefined && Number.isSafeInteger(sendAtMillis) && sendAtMillis > 0
      ? this.database.prepare(`
          UPDATE record_cache
          SET sync_state = 'synced', status = ?, send_at_millis = ?, last_error = NULL, updated_at_millis = ?
          WHERE user_id = ? AND record_uid = ? AND sync_state IN ('pending', 'failed')
        `).run(status, sendAtMillis, now, userId, recordUid)
      : this.database.prepare(`
          UPDATE record_cache
          SET sync_state = 'synced', status = ?, last_error = NULL, updated_at_millis = ?
          WHERE user_id = ? AND record_uid = ?
        `).run(status, now, userId, recordUid)
    if (Number(result.changes) > 0) this.bumpRevision(userId)
    this.secureDatabaseFiles()
  }

  close(): void {
    try {
      if (this.pendingAvatarTouches.size > 0 || this.pendingMediaRefTouches.size > 0) {
        this.transaction(() => {
          this.flushPendingAvatarTouches()
          this.flushPendingMediaRefTouches()
        })
      }
      this.mediaThumbnails.flushTouches()
    } catch { /* Best-effort LRU touch flush on shutdown. */ }
    this.database.close()
  }

  private recordFromRow(row: RecordRow): ArkmeSelfRecordItem {
    return {
      ...this.excerptFields(row.content_payload_json,row.text_content),
      ...this.textFormatField(row.content_payload_json),
      ...(row.sender_avatar_ref ? { avatarRef: row.sender_avatar_ref } : {}),
      ...(row.sender_name ? { senderName: row.sender_name } : {}),
      recordUid: row.record_uid,
      sendAtMillis: row.send_at_millis,
      title: row.title,
      textContent: row.text_content,
      templateKind: row.template_kind,
      status: row.status,
      version: row.version,
      localState: row.sync_state,
      ...(row.last_error == null || row.last_error === '' ? {} : { lastError: row.last_error }),
    }
  }

  private profileFromRow(row: ProfileRow): ArkmeUserProfile {
    return {
      userId: row.user_id,
      displayName: row.display_name,
      nickname: row.nickname,
      avatarRef: row.avatar_ref,
      ...(row.avatar_asset_ref == null || row.avatar_asset_ref === '' ? {} : { avatarAssetRef: row.avatar_asset_ref }),
      ...(row.avatar_url == null || row.avatar_url === '' ? {} : { avatarUrl: row.avatar_url }),
      arkmeId: row.arkme_id,
      ...(row.can_update_arkme_id == null ? {} : { canUpdateArkmeId: row.can_update_arkme_id === 1 }),
      accountType: row.account_type,
      createdAt: row.created_at,
      bindings: { apple: row.bind_apple === 1, wechat: row.bind_wechat === 1, google: row.bind_google === 1 },
      contact: {
        ...(row.phone_masked == null || row.phone_masked === '' ? {} : { phoneMasked: row.phone_masked }),
        ...(row.email_masked == null || row.email_masked === '' ? {} : { emailMasked: row.email_masked }),
      },
    }
  }

  private contentPayloadJson(excerpt: RecordExcerpt | undefined, textFormat: 'plain' | 'markdown' | undefined): string | null {
    if (!excerpt && textFormat !== 'markdown') return null
    return JSON.stringify({
      ...(excerpt ? { excerpt } : {}),
      ...(textFormat === 'markdown' ? { text_format: 'markdown' } : {}),
    })
  }

  private textFormatField(raw: string | null | undefined): { textFormat?: 'markdown' } {
    if (!raw) return {}
    try {
      const payload = JSON.parse(raw) as { text_format?: unknown }
      return payload.text_format === 'markdown' ? { textFormat: 'markdown' } : {}
    } catch {
      return {}
    }
  }

  private insertPending(userId: number, pending: ArkmePendingWrite): void {
    const now = Date.now()
    const recordDurationMillis = Math.max(0, Math.trunc(pending.recordDurationMillis ?? 0))
    const captureContextJson = pending.captureContext === undefined ? null : JSON.stringify(pending.captureContext)
    const contentPayloadJson = this.contentPayloadJson(pending.excerpt, pending.textFormat)
    if (pending.excerpt && !readRecordExcerpt(pending.excerpt,pending.textContent)) throw new Error('摘录待发送数据无效')
    const existing = this.database.prepare('SELECT text_content,content_payload_json,sync_state,send_at_millis FROM record_cache WHERE user_id=? AND record_uid=?').get(userId, pending.recordUid) as {
      text_content: string
      content_payload_json: string | null
      sync_state: CacheState
      send_at_millis: number
    } | undefined
    if (existing?.sync_state === 'synced') {
      const existingFormat = this.textFormatField(existing.content_payload_json).textFormat ?? 'plain'
      const nextFormat = pending.textFormat ?? 'plain'
      if (existingFormat !== nextFormat) {
        throw new ArkmePluginError('record-intent-conflict', '发送内容已冻结，请核对原请求', false, 409)
      }
      // A receipt retry must leave a confirmed cache projection intact.
      if (pending.excerpt?.kind === 'forward') return
    }
    if (existing && existing.sync_state !== 'synced' && (pending.excerpt || pending.textFormat === 'markdown' || existing.content_payload_json)) {
      if (existing.text_content !== pending.textContent || existing.content_payload_json !== contentPayloadJson
        || (pending.excerpt?.kind === 'forward' && existing.send_at_millis !== pending.sendAtMillis)) {
        throw new ArkmePluginError('record-intent-conflict', '发送内容已冻结，请使用原内容重试', false, 409)
      }
      return
    }
    this.database.prepare(`
      INSERT INTO record_cache (
        user_id, record_uid, send_at_millis, title, text_content, template_kind,
        status, version, sync_state, attempts, last_error,
        record_duration_millis, capture_context_json, content_payload_json, created_at_millis, updated_at_millis
      ) VALUES (?, ?, ?, '', ?, 1, 0, 0, 'pending', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, record_uid) DO UPDATE SET
        send_at_millis = excluded.send_at_millis,
        text_content = excluded.text_content,
        template_kind = 1,
        sync_state = 'pending',
        attempts = excluded.attempts,
        last_error = excluded.last_error,
        record_duration_millis = excluded.record_duration_millis,
        capture_context_json = excluded.capture_context_json,
        content_payload_json = excluded.content_payload_json,
        updated_at_millis = excluded.updated_at_millis
    `).run(
      userId, pending.recordUid, pending.sendAtMillis, pending.textContent,
      pending.attempts, pending.lastError ?? null, recordDurationMillis, captureContextJson, contentPayloadJson, pending.createdAtMillis, now,
    )
  }

  private excerptFields(raw:string|null|undefined,text:string):{excerpt?:RecordExcerpt} {
    if (!raw) return {}
    const payload = JSON.parse(raw) as {excerpt?:unknown}
    if (payload.excerpt === undefined) return {}
    const excerpt = readRecordExcerpt(payload.excerpt,text)
    if (!excerpt) throw new Error('摘录恢复数据损坏，已保留原文件')
    return {excerpt}
  }

  private pendingCaptureContext(raw: string | null | undefined): ArkmeRecordCaptureContext | undefined {
    if (raw == null || raw === '') return undefined
    try {
      const value = JSON.parse(raw) as unknown
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
      const source = value as Record<string, unknown>
      const clientName = typeof source.clientName === 'string' ? source.clientName.trim().slice(0, 120) : ''
      const networkName = typeof source.networkName === 'string' ? source.networkName.trim().slice(0, 120) : ''
      const electric = typeof source.electric === 'number' && Number.isFinite(source.electric) ? Math.trunc(source.electric) : undefined
      const charge = typeof source.charge === 'number' && Number.isFinite(source.charge) ? Math.trunc(source.charge) : 0
      const result: ArkmeRecordCaptureContext = {
        ...(clientName === '' ? {} : { clientName }),
        ...(networkName === '' ? {} : { networkName }),
        ...(electric === undefined || electric < 0 || electric > 100 ? {} : { electric }),
        ...(charge < 1 || charge > 3 ? {} : { charge }),
      }
      return Object.keys(result).length === 0 ? undefined : result
    } catch {
      return undefined
    }
  }

  private upsertSyncedRecord(userId: number, item: ArkmeSelfRecordItem): void {
    const now = Date.now()
    if (item.selfRole) this.selfRoleSync.cacheSnapshot(userId,item.recordUid,item.selfRole)

    this.database.prepare(`
      INSERT INTO record_cache (
        user_id, record_uid, send_at_millis, title, text_content, template_kind,
        status, version, sync_state, attempts, last_error,
        created_at_millis, updated_at_millis, sender_avatar_ref, sender_name, content_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'synced', 0, NULL, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, record_uid) DO UPDATE SET
        send_at_millis = excluded.send_at_millis,
        title = excluded.title,
        text_content = excluded.text_content,
        template_kind = excluded.template_kind,
        status = excluded.status,
        version = excluded.version,
        sender_avatar_ref = excluded.sender_avatar_ref,
        sender_name = excluded.sender_name,
        content_payload_json = excluded.content_payload_json,
        sync_state = 'synced',
        last_error = NULL,
        updated_at_millis = excluded.updated_at_millis
    `).run(
      userId, item.recordUid, item.sendAtMillis, item.title, item.textContent,
      item.templateKind, item.status, item.version, item.sendAtMillis || now, now, item.avatarRef ?? null, item.senderName ?? null, this.contentPayloadJson(item.excerpt, item.textFormat),
    )
  }

  private async ensureMigrated(userId: number): Promise<void> {
    const existing = this.migrations.get(userId)
    if (existing !== undefined) return await existing
    const migration = (async () => {
      const pending = await this.operationalState.listPending(userId)
      for (const item of pending) this.insertPending(userId, item)
      for (const item of pending) await this.operationalState.removePending(userId, item.recordUid)
      if (pending.length > 0) this.bumpRevision(userId)
      this.secureDatabaseFiles()
    })()
    this.migrations.set(userId, migration)
    try {
      await migration
    } catch (error) {
      this.migrations.delete(userId)
      throw error
    }
  }

  private readRecentEmojiIds(accountKey: string): string[] {
    const row = this.database.prepare('SELECT emoji_ids FROM recent_emoji WHERE account_key=?').get(accountKey) as { emoji_ids: string } | undefined
    if (!row) return []
    try { return normalizeRecentEmojiIds(JSON.parse(row.emoji_ids)) } catch { return [] }
  }

  async recentEmojiIds(accountKey: string): Promise<string[]> {
    return this.readRecentEmojiIds(accountKey)
  }

  async localTranscriptEntries(account: string, scope: string, ids: string[]): Promise<Record<string, LocalTranscriptEntry>> {
    const read = (id: string): LocalTranscriptEntry | undefined => {
      const row = this.database.prepare('SELECT payload FROM local_transcript_edits WHERE account_key=? AND scope=? AND item_id=?').get(account, scope, id) as { payload: string } | undefined
      return row ? JSON.parse(row.payload) as LocalTranscriptEntry : undefined
    }
    const result: Record<string, LocalTranscriptEntry> = Object.create(null)
    for (const id of ids) { const entry = read(id); if (entry) result[id] = entry }
    return result
  }

  async localDirectoryPreferences(accountKey: string, entries?: LocalDirectoryPreferences, migrate = false): Promise<LocalDirectoryPreferences> {
    if (entries) this.transaction(() => {
      const statement = this.database.prepare(migrate
        ? 'INSERT OR IGNORE INTO local_directory_preferences(account_key,entry_key,payload) VALUES (?,?,?)'
        : 'INSERT OR REPLACE INTO local_directory_preferences(account_key,entry_key,payload) VALUES (?,?,?)')
      for (const [key, value] of Object.entries(normalizeLocalDirectoryPreferences(entries))) statement.run(accountKey, key, JSON.stringify(value))
    })
    const result: LocalDirectoryPreferences = Object.create(null)
    for (const row of this.database.prepare('SELECT entry_key,payload FROM local_directory_preferences WHERE account_key=?').all(accountKey) as { entry_key: string; payload: string }[]) {
      try { Object.assign(result, normalizeLocalDirectoryPreferences({ [row.entry_key]: JSON.parse(row.payload) })) } catch { /* Ignore corrupt individual entries. */ }
    }
    return result
  }

  async teamEntryPreferenceState(accountKey: string, value?: unknown): Promise<unknown> {
    const key = 'team-cloud-state:v1'
    if (value !== undefined) {
      const payload = JSON.stringify(value)
      if (Buffer.byteLength(payload, 'utf8') > 4 * 1024 * 1024) throw new Error('团队入口同步缓存过大，请重新核对')
      this.transaction(() => { this.database.prepare('INSERT OR REPLACE INTO local_directory_preferences(account_key,entry_key,payload) VALUES (?,?,?)').run(accountKey, key, payload) })
    }
    const row = this.database.prepare('SELECT payload FROM local_directory_preferences WHERE account_key=? AND entry_key=?').get(accountKey, key) as {payload: string} | undefined
    return row ? JSON.parse(row.payload) : {}
  }

  async teamAvatarManifest(accountKey: string, side: import('./team-app-contract.js').TeamSide, images?: readonly import('./team-app-contract.js').TeamAvatarDescriptor[]): Promise<readonly import('./team-app-contract.js').TeamAvatarDescriptor[]> {
    const key = `team-avatar-manifest:v1:${side}`
    const limit = 48
    if (images !== undefined) {
      this.database.prepare('INSERT OR REPLACE INTO local_directory_preferences(account_key,entry_key,payload) VALUES (?,?,?)')
        .run(accountKey, key, JSON.stringify(images.slice(0, limit)))
      return []
    }
    const row = this.database.prepare('SELECT payload FROM local_directory_preferences WHERE account_key=? AND entry_key=?').get(accountKey, key) as { payload: string } | undefined
    if (!row || row.payload.length > 512 * 1024) return []
    const value: unknown = JSON.parse(row.payload)
    return Array.isArray(value) ? value.slice(0, limit).filter(item => typeof item?.ref === 'string' && item.ref.startsWith('team-app-image.')
      && item.ref.length <= 8192 && typeof item.key === 'string' && /^[a-f0-9]{64}$/.test(item.key)) : []
  }

  async teamAvatarValidators(accountKey: string, value?: Record<string, { validatedAt: number; etag?: string; lastModified?: string }>): Promise<Record<string, { validatedAt: number; etag?: string; lastModified?: string }>> {
    const key = 'team-avatar-validators:v1'
    if (value !== undefined) {
      const entries = Object.entries(value)
        .filter(([k, v]) => k.length > 0 && k.length <= 256 && v && typeof v.validatedAt === 'number' && Number.isFinite(v.validatedAt))
        .sort(([, a], [, b]) => b.validatedAt - a.validatedAt)
        .slice(0, 256)
      const payload = JSON.stringify(Object.fromEntries(entries))
      if (Buffer.byteLength(payload, 'utf8') <= 128 * 1024) {
        this.database.prepare('INSERT OR REPLACE INTO local_directory_preferences(account_key,entry_key,payload) VALUES (?,?,?)')
          .run(accountKey, key, payload)
      }
      return {}
    }
    const row = this.database.prepare('SELECT payload FROM local_directory_preferences WHERE account_key=? AND entry_key=?').get(accountKey, key) as { payload: string } | undefined
    if (!row || row.payload.length > 128 * 1024) return {}
    try {
      const parsed: unknown = JSON.parse(row.payload)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, { validatedAt: number; etag?: string; lastModified?: string }> = Object.create(null)
      for (const [k, raw] of Object.entries(parsed as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const entry = raw as Record<string, unknown>
        if (typeof entry.validatedAt !== 'number' || !Number.isFinite(entry.validatedAt)) continue
        out[k] = {
          validatedAt: entry.validatedAt,
          ...(typeof entry.etag === 'string' && entry.etag.length <= 256 ? { etag: entry.etag } : {}),
          ...(typeof entry.lastModified === 'string' && entry.lastModified.length <= 128 ? { lastModified: entry.lastModified } : {}),
        }
      }
      return out
    } catch {
      return {}
    }
  }

  async readConversationViewports(accountKey: string, surface: string): Promise<ConversationViewportEntries> {
    const row = this.database.prepare('SELECT payload FROM conversation_viewports WHERE account_key=? AND surface=?')
      .get(accountKey, surface) as { payload: string } | undefined
    try { return normalizeConversationViewports(row ? JSON.parse(row.payload) : []) } catch { return [] }
  }

  async writeConversationViewports(accountKey: string, surface: string, entries: ConversationViewportEntries): Promise<void> {
    if (accountKey.length > 100 || surface.length > 2048) throw new Error('Invalid viewport scope')
    this.transaction(() => {
      // Reinsert to make rowid a recency order, independent of wall-clock ties.
      this.database.prepare('DELETE FROM conversation_viewports WHERE account_key=? AND surface=?').run(accountKey, surface)
      this.database.prepare('INSERT INTO conversation_viewports(account_key,surface,payload) VALUES (?,?,?)')
        .run(accountKey, surface, JSON.stringify(normalizeConversationViewports(entries)))
      this.database.prepare(`DELETE FROM conversation_viewports WHERE account_key=? AND rowid NOT IN
        (SELECT rowid FROM conversation_viewports WHERE account_key=? ORDER BY rowid DESC LIMIT 40)`).run(accountKey, accountKey)
      // Geometry is disposable; cap retained account/window payloads at 5 MiB.
      this.database.exec('DELETE FROM conversation_viewports WHERE rowid NOT IN (SELECT rowid FROM conversation_viewports ORDER BY rowid DESC LIMIT 80)')
    })
  }

  async recordRecentEmoji(accountKey: string, emojiId: string): Promise<string[]> {
    if (!isRecentEmojiId(emojiId)) throw new Error('Invalid recent emoji')
    let ids: string[] = []
    this.transaction(() => {
      ids = normalizeRecentEmojiIds([emojiId, ...this.readRecentEmojiIds(accountKey)])
      this.database.prepare(`INSERT INTO recent_emoji (account_key, emoji_ids) VALUES (?, ?)
        ON CONFLICT(account_key) DO UPDATE SET emoji_ids=excluded.emoji_ids`).run(accountKey, JSON.stringify(ids))
    })
    return ids
  }

  private flushPendingMediaRefTouches(): void {
    if (this.pendingMediaRefTouches.size === 0) return
    const update = this.database.prepare(
      'UPDATE media_ref_recovery SET touched_at = ? WHERE environment = ? AND user_id = ? AND media_ref = ? AND touched_at < ?',
    )
    for (const entry of this.pendingMediaRefTouches.values()) {
      update.run(entry.touchedAt, entry.environment, entry.userId, entry.mediaRef, entry.touchedAt)
    }
    this.pendingMediaRefTouches.clear()
  }

  async readMediaRefRecovery(
    environment: string,
    userId: number,
    mediaRef: string,
  ): Promise<PersistedMediaRefRecovery | undefined> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !mediaRef.startsWith('arkme-media-v1.') || mediaRef.length > 100) {
      return undefined
    }
    const row = this.database.prepare(
      'SELECT payload, touched_at FROM media_ref_recovery WHERE environment = ? AND user_id = ? AND media_ref = ?',
    ).get(environment, userId, mediaRef) as { payload: string; touched_at: number } | undefined
    if (row === undefined) return undefined
    const parsed = parsePersistedMediaRefRecovery(row.payload, mediaRef)
    if (parsed === undefined) {
      try {
        this.database.prepare('DELETE FROM media_ref_recovery WHERE environment = ? AND user_id = ? AND media_ref = ?')
          .run(environment, userId, mediaRef)
      } catch { /* Best-effort cleanup of malformed cache rows. */ }
      return undefined
    }
    const now = Date.now()
    if (now - Number(row.touched_at) >= 60 * 60_000) {
      // Buffer read recency updates off the hot read path; flushed on write/close.
      const touchKey = `${environment}\0${String(userId)}\0${mediaRef}`
      if (this.pendingMediaRefTouches.size >= 1_024 && !this.pendingMediaRefTouches.has(touchKey)) {
        const oldestKey = this.pendingMediaRefTouches.keys().next().value
        if (oldestKey !== undefined) this.pendingMediaRefTouches.delete(oldestKey)
      }
      this.pendingMediaRefTouches.set(touchKey, { environment, userId, mediaRef, touchedAt: now })
    }
    return parsed
  }

  async hasMediaRefRecoveries(
    environment: string,
    userId: number,
    mediaRefs: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const found = new Set<string>()
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || mediaRefs.length === 0) return found
    const unique = [...new Set(mediaRefs.filter(ref => ref.startsWith('arkme-media-v1.') && ref.length <= 100))]
    for (let offset = 0; offset < unique.length; offset += 500) {
      const chunk = unique.slice(offset, offset + 500)
      const placeholders = chunk.map(() => '?').join(',')
      const rows = this.database.prepare(
        `SELECT media_ref FROM media_ref_recovery WHERE environment = ? AND user_id = ? AND media_ref IN (${placeholders})`,
      ).all(environment, userId, ...chunk) as unknown as Array<{ media_ref: string }>
      for (const row of rows) found.add(row.media_ref)
    }
    return found
  }

  async saveMediaRefRecoveries(
    environment: string,
    userId: number,
    entries: readonly PersistedMediaRefRecovery[],
  ): Promise<void> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || entries.length === 0) return
    const valid = entries.filter(entry =>
      entry.mediaRef.startsWith('arkme-media-v1.')
      && entry.mediaRef.length <= 100
      && isValidPersistedMediaRefRecovery(entry))
    if (valid.length === 0) return
    const now = Date.now()
    this.transaction(() => {
      this.flushPendingMediaRefTouches()
      const upsert = this.database.prepare(`
        INSERT INTO media_ref_recovery (environment, user_id, media_ref, payload, touched_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(environment, user_id, media_ref) DO UPDATE SET
          payload = excluded.payload,
          touched_at = excluded.touched_at
      `)
      for (const entry of valid) {
        upsert.run(environment, userId, entry.mediaRef, JSON.stringify(entry), now)
      }
      const perAccount = (this.database.prepare(
        'SELECT count(*) AS count FROM media_ref_recovery WHERE environment = ? AND user_id = ?',
      ).get(environment, userId) as { count: number }).count
      if (perAccount > MAX_MEDIA_REF_RECOVERY_PER_ACCOUNT + MEDIA_REF_RECOVERY_PRUNE_HYSTERESIS) {
        this.database.prepare(`
          DELETE FROM media_ref_recovery
          WHERE environment = ? AND user_id = ? AND media_ref NOT IN (
            SELECT media_ref FROM media_ref_recovery
            WHERE environment = ? AND user_id = ?
            ORDER BY touched_at DESC, media_ref DESC
            LIMIT ?
          )
        `).run(environment, userId, environment, userId, MAX_MEDIA_REF_RECOVERY_PER_ACCOUNT)
      }
      const total = (this.database.prepare('SELECT count(*) AS count FROM media_ref_recovery').get() as { count: number }).count
      if (total > MAX_MEDIA_REF_RECOVERY_TOTAL + MEDIA_REF_RECOVERY_PRUNE_HYSTERESIS) {
        this.database.prepare(`
          DELETE FROM media_ref_recovery
          WHERE rowid NOT IN (
            SELECT rowid FROM media_ref_recovery
            ORDER BY touched_at DESC, rowid DESC
            LIMIT ?
          )
        `).run(MAX_MEDIA_REF_RECOVERY_TOTAL)
      }
    })
  }

  async readCalendarStatsCache(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    offsetMillis: number,
  ): Promise<import('./types.js').ArkmeCalendarBucketPage | undefined> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !scopeKey || !timezone) return undefined
    const row = this.database.prepare(`
      SELECT payload_json
      FROM calendar_stats_cache
      WHERE environment = ? AND user_id = ? AND scope_key = ? AND timezone = ? AND offset_millis = ?
      LIMIT 1
    `).get(environment, userId, scopeKey, timezone, Math.trunc(offsetMillis)) as { payload_json: string } | undefined
    if (!row) return undefined
    try {
      const parsed = JSON.parse(row.payload_json) as import('./types.js').ArkmeCalendarBucketPage
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.days)) return undefined
      return parsed
    } catch {
      return undefined
    }
  }

  async writeCalendarStatsCache(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    offsetMillis: number,
    page: import('./types.js').ArkmeCalendarBucketPage,
  ): Promise<void> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !scopeKey || !timezone) return
    const now = Date.now()
    const payload = JSON.stringify(page)
    if (Buffer.byteLength(payload, 'utf8') > 512 * 1024) return
    this.transaction(() => {
      this.database.prepare(`
        INSERT INTO calendar_stats_cache (environment, user_id, scope_key, timezone, offset_millis, payload_json, updated_at_millis)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(environment, user_id, scope_key, timezone, offset_millis) DO UPDATE SET
          payload_json = excluded.payload_json,
          updated_at_millis = excluded.updated_at_millis
      `).run(environment, userId, scopeKey, timezone, Math.trunc(offsetMillis), payload, now)
      const count = (this.database.prepare(
        'SELECT count(*) AS count FROM calendar_stats_cache WHERE environment = ? AND user_id = ?',
      ).get(environment, userId) as { count: number }).count
      if (count > 128) {
        this.database.prepare(`
          DELETE FROM calendar_stats_cache
          WHERE environment = ? AND user_id = ? AND rowid NOT IN (
            SELECT rowid FROM calendar_stats_cache
            WHERE environment = ? AND user_id = ?
            ORDER BY updated_at_millis DESC, rowid DESC
            LIMIT 128
          )
        `).run(environment, userId, environment, userId)
      }
    })
  }

  async deleteCalendarStatsCache(environment: string, userId: number, scopeKey?: string): Promise<void> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0) return
    this.transaction(() => {
      if (scopeKey) {
        this.database.prepare(
          'DELETE FROM calendar_stats_cache WHERE environment = ? AND user_id = ? AND scope_key = ?',
        ).run(environment, userId, scopeKey)
      } else {
        this.database.prepare(
          'DELETE FROM calendar_stats_cache WHERE environment = ? AND user_id = ?',
        ).run(environment, userId)
      }
    })
  }

  async readCalendarDayAnchor(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    bucketDate: string,
  ): Promise<{ recordUid: string; sendAtMillis: number } | undefined> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !scopeKey || !timezone || !bucketDate) {
      return undefined
    }
    const row = this.database.prepare(`
      SELECT
        a.record_uid,
        a.send_at_millis,
        (
          EXISTS (
            SELECT 1 FROM self_feed_locks l
            WHERE l.environment = a.environment AND l.user_id = a.user_id AND l.uid = a.record_uid
          )
          OR EXISTS (
            SELECT 1 FROM self_feed_deletions d
            WHERE d.environment = a.environment AND d.user_id = a.user_id AND d.uid = a.record_uid
          )
        ) AS is_invalidated
      FROM calendar_day_anchor_cache a
      WHERE a.environment = ? AND a.user_id = ? AND a.scope_key = ? AND a.timezone = ? AND a.bucket_date = ?
      LIMIT 1
    `).get(environment, userId, scopeKey, timezone, bucketDate) as { record_uid: string; send_at_millis: number; is_invalidated: number } | undefined
    if (!row || !row.record_uid || !Number.isSafeInteger(row.send_at_millis) || row.send_at_millis <= 0) {
      return undefined
    }
    if (row.is_invalidated) {
      this.transaction(() => {
        this.database.prepare(
          'DELETE FROM calendar_day_anchor_cache WHERE environment = ? AND user_id = ? AND scope_key = ? AND timezone = ? AND bucket_date = ?',
        ).run(environment, userId, scopeKey, timezone, bucketDate)
      })
      return undefined
    }
    return { recordUid: row.record_uid, sendAtMillis: row.send_at_millis }
  }

  async writeCalendarDayAnchor(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    bucketDate: string,
    anchor: { recordUid: string; sendAtMillis: number },
  ): Promise<void> {
    if (
      !environment || !Number.isSafeInteger(userId) || userId <= 0 ||
      !scopeKey || !timezone || !bucketDate ||
      !anchor.recordUid.trim() || !Number.isSafeInteger(anchor.sendAtMillis) || anchor.sendAtMillis <= 0
    ) {
      return
    }
    const now = Date.now()
    this.transaction(() => {
      this.database.prepare(`
        INSERT INTO calendar_day_anchor_cache (environment, user_id, scope_key, timezone, bucket_date, record_uid, send_at_millis, updated_at_millis)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(environment, user_id, scope_key, timezone, bucket_date) DO UPDATE SET
          record_uid = excluded.record_uid,
          send_at_millis = excluded.send_at_millis,
          updated_at_millis = excluded.updated_at_millis
      `).run(environment, userId, scopeKey, timezone, bucketDate, anchor.recordUid.trim(), anchor.sendAtMillis, now)
      const count = (this.database.prepare(
        'SELECT count(*) AS count FROM calendar_day_anchor_cache WHERE environment = ? AND user_id = ?',
      ).get(environment, userId) as { count: number }).count
      if (count > 512) {
        this.database.prepare(`
          DELETE FROM calendar_day_anchor_cache
          WHERE environment = ? AND user_id = ? AND rowid NOT IN (
            SELECT rowid FROM calendar_day_anchor_cache
            WHERE environment = ? AND user_id = ?
            ORDER BY updated_at_millis DESC, rowid DESC
            LIMIT 512
          )
        `).run(environment, userId, environment, userId)
      }
    })
  }

  async deleteCalendarDayAnchors(environment: string, userId: number, scopeKey?: string): Promise<void> {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0) return
    this.transaction(() => {
      if (scopeKey) {
        this.database.prepare(
          'DELETE FROM calendar_day_anchor_cache WHERE environment = ? AND user_id = ? AND scope_key = ?',
        ).run(environment, userId, scopeKey)
      } else {
        this.database.prepare(
          'DELETE FROM calendar_day_anchor_cache WHERE environment = ? AND user_id = ?',
        ).run(environment, userId)
      }
    })
  }

  async readEarliestCachedSelfRecordInRange(
    userId: number,
    environment: string,
    startAtMillis: number,
    endAtMillis: number,
  ): Promise<{ recordUid: string; sendAtMillis: number } | undefined> {
    if (
      !Number.isSafeInteger(userId) || userId <= 0 ||
      !Number.isSafeInteger(startAtMillis) || !Number.isSafeInteger(endAtMillis) ||
      endAtMillis <= startAtMillis
    ) {
      return undefined
    }
    let best: { recordUid: string; sendAtMillis: number } | undefined
    const feedRows = this.database.prepare(`
      SELECT uid, at, body
      FROM self_feed_rows
      WHERE environment = ?
        AND user_id = ?
        AND at >= ?
        AND at < ?
        AND NOT EXISTS (
          SELECT 1 FROM self_feed_locks
          WHERE environment = self_feed_rows.environment AND user_id = self_feed_rows.user_id AND uid = self_feed_rows.uid
        )
        AND NOT EXISTS (
          SELECT 1 FROM self_feed_deletions
          WHERE environment = self_feed_rows.environment AND user_id = self_feed_rows.user_id AND uid = self_feed_rows.uid
        )
      ORDER BY at ASC, uid ASC
      LIMIT 16
    `).all(environment, userId, startAtMillis, endAtMillis) as Array<{ uid: string; at: number; body: string }>
    for (const feedRow of feedRows) {
      if (!feedRow.uid || !Number.isSafeInteger(feedRow.at)) continue
      try {
        const parsed = JSON.parse(feedRow.body) as { protected?: unknown; accessState?: unknown }
        if (parsed.protected === true) continue
        if (typeof parsed.accessState === 'string' && parsed.accessState !== 'available') continue
      } catch {
        continue
      }
      best = { recordUid: feedRow.uid, sendAtMillis: feedRow.at }
      break
    }

    const row = this.database.prepare(`
      SELECT record_uid, send_at_millis
      FROM record_cache
      WHERE user_id = ?
        AND send_at_millis >= ?
        AND send_at_millis < ?
        AND NOT EXISTS (
          SELECT 1 FROM self_feed_locks
          WHERE environment = ? AND user_id = record_cache.user_id AND uid = record_cache.record_uid
        )
        AND NOT EXISTS (
          SELECT 1 FROM self_feed_deletions
          WHERE environment = ? AND user_id = record_cache.user_id AND uid = record_cache.record_uid
        )
      ORDER BY send_at_millis ASC, record_uid ASC
      LIMIT 1
    `).get(userId, startAtMillis, endAtMillis, environment, environment) as { record_uid: string; send_at_millis: number } | undefined
    if (row && row.record_uid && Number.isSafeInteger(row.send_at_millis)) {
      if (
        !best ||
        row.send_at_millis < best.sendAtMillis ||
        (row.send_at_millis === best.sendAtMillis && row.record_uid < best.recordUid)
      ) {
        best = { recordUid: row.record_uid, sendAtMillis: row.send_at_millis }
      }
    }
    return best
  }

  async readCachedDirectoryPrivacy(
    userId: number,
    options: { expectedKind: 'topic' | 'private_chat' | 'group_chat'; sourceKey?: string; sourceRef?: string },
  ): Promise<'unlocked' | 'locked' | 'unknown'> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return 'unknown'
    try {
      let row: { payload: string } | undefined
      if (options.sourceKey) {
        row = this.database.prepare(
          'SELECT payload FROM conversation_directory WHERE user_id = ? AND identity = ? LIMIT 1',
        ).get(userId, options.sourceKey) as { payload: string } | undefined
      }
      if (!row && options.sourceRef) {
        row = this.database.prepare(
          "SELECT payload FROM conversation_directory WHERE user_id = ? AND json_extract(payload, '$.sourceRef') = ? LIMIT 1",
        ).get(userId, options.sourceRef) as { payload: string } | undefined
      }
      if (!row) return 'unknown'
      const parsed = JSON.parse(row.payload) as Partial<ArkmeSourceItem>
      if (parsed.kind !== options.expectedKind) return 'unknown'
      if (parsed.privacyLocked === true || Boolean((parsed as Record<string, unknown>).groupDelegation)) return 'locked'
      if (parsed.privacyLocked === false) return 'unlocked'
      return 'unknown'
    } catch {
      return 'unknown'
    }
  }

  private transaction(work: () => void): void {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.secureDatabaseFiles()
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private bumpRevision(userId: number): void {
    this.database.prepare(`
      INSERT INTO cache_meta (user_id, revision, refreshed_at_millis)
      VALUES (?, 1, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        revision = cache_meta.revision + 1,
        refreshed_at_millis = excluded.refreshed_at_millis
    `).run(userId, Date.now())
  }

  private secureDatabaseFiles(): void {
    for (const path of [this.path, `${this.path}-wal`, `${this.path}-shm`]) {
      if (process.platform === 'win32' && this.securedWindowsFiles.has(path)) continue
      try {
        securePrivateFileSync(path)
        if (process.platform === 'win32') this.securedWindowsFiles.add(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
}

const MAX_MEDIA_REF_RECOVERY_PER_ACCOUNT = 20_000
const MAX_MEDIA_REF_RECOVERY_TOTAL = 40_000
const MEDIA_REF_RECOVERY_PRUNE_HYSTERESIS = 1_000

function isValidMediaRefreshOwnerId(value: unknown): value is number | string {
  return recordOwnerId(value) !== 0
}

function isValidPersistedMediaRefRecovery(value: unknown): value is PersistedMediaRefRecovery {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (typeof item.mediaRef !== 'string' || !item.mediaRef.startsWith('arkme-media-v1.') || item.mediaRef.length > 100) return false
  if (item.stableKey !== undefined && (typeof item.stableKey !== 'string' || item.stableKey.length === 0 || item.stableKey.length > 256)) return false
  if (item.purpose !== undefined && item.purpose !== 'original' && item.purpose !== 'thumbnail') return false
  if (typeof item.mimeType !== 'string' || item.mimeType.trim() === '' || item.mimeType.length > 256) return false
  if (typeof item.fileName !== 'string' || item.fileName.trim() === '' || item.fileName.length > 512) return false
  if (typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size < 0) return false
  const target = item.refreshTarget
  if (target === null || typeof target !== 'object' || Array.isArray(target)) return false
  const t = target as Record<string, unknown>
  if (typeof t.fileAssetUid !== 'string' || t.fileAssetUid.trim() === '' || t.fileAssetUid.length > 256) return false
  if (typeof t.preferPreview !== 'boolean') return false
  if (t.videoVariant !== undefined && t.videoVariant !== 'h264' && t.videoVariant !== 'hevc' && t.videoVariant !== 'poster') return false
  if (t.kind === 'chat') {
    return typeof t.chatSessionUid === 'string' && t.chatSessionUid.trim() !== '' && t.chatSessionUid.length <= 256
      && typeof t.recordUid === 'string' && t.recordUid.trim() !== '' && t.recordUid.length <= 256
      && typeof t.relationUid === 'string' && t.relationUid.trim() !== '' && t.relationUid.length <= 256
      && isValidMediaRefreshOwnerId(t.recordOwnerUserId)
  }
  if (t.kind === 'record') {
    return typeof t.recordUid === 'string' && t.recordUid.trim() !== '' && t.recordUid.length <= 256
  }
  if (t.kind === 'file_asset') {
    return true
  }
  return false
}

function parsePersistedMediaRefRecovery(rawJson: string, expectedMediaRef: string): PersistedMediaRefRecovery | undefined {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (!isValidPersistedMediaRefRecovery(parsed) || parsed.mediaRef !== expectedMediaRef) return undefined
    return parsed
  } catch {
    return undefined
  }
}
