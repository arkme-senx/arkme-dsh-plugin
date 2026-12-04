// PARITY_SPEC: docs/feature-parity/dsh-cloud-images.md
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readImageFile } from '@deepseek-ai/dsh-attachment-local'
import type { ImageAttachmentRef, StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import { securePrivateDirectorySync, securePrivateFileSync } from '../private-filesystem.js'
import type { DshAccountSessions } from './account-sessions.js'
import type { DshAccountSessionPage } from './account-session-types.js'
import type { DshRemoteHttpRequester } from './control-plane.js'
import type { DshRemoteSessionPersistenceLike } from './host.js'
import { DshRemoteRuntimeStore } from './runtime-store.js'
import { DshRemoteSessionOwnershipStore, type DshRemoteSessionOwnership } from './session-ownership-store.js'
import type { DshRemoteStatus } from './types.js'

const prefix = '/api/v1/dsh-remote/images'
const maxBytes = 40 * 1024 * 1024
const digestPattern = /^sha256:[0-9a-f]{64}$/
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

type Source = { home: string; runtime: string; session: string }
type Owner = { account: string; runtimeRef: string; generation: number; desktopRef: string | undefined }
type ImageCandidate = ImageAttachmentRef & { sourceSeq: number; historyView?: 'active' | 'legacy' }
type Job = { id: number; attachment_id: string; runtime_ref: string; session_ref: string; home: string; image: string; attempts: number }

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function imageReferences(value: unknown): ImageCandidate[] {
  const found = new Map<string, ImageCandidate>()
  const collect = (blocks: unknown, seq: unknown): void => {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || !Array.isArray(blocks)) return
    for (const block of blocks) {
      const row = record(block)
      if (row.type !== 'image') continue
      const ref = record(row.attachment), id = ref.attachmentId
      const mediaType = String(ref.mediaType)
      const bytes = Number(ref.bytes), width = Number(ref.width), height = Number(ref.height)
      if (typeof id === 'string' && digestPattern.test(id) && imageTypes.has(mediaType) &&
          Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maxBytes &&
          Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 &&
          width * height <= 40_000_000) {
        found.set(id, {
          attachmentId: id as ImageAttachmentRef['attachmentId'], mediaType: mediaType as ImageAttachmentRef['mediaType'],
          bytes, width, height, sourceSeq: seq,
        })
      }
    }
  }
  for (const item of Array.isArray(value) ? value : []) {
    const row = record(item)
    const event = row.event ? record(row.event) : row
    const data = record(event.data)
    const kind = String(event.type ?? '')
    switch (kind) {
      case 'user/message':
      case 'assistant/message':
      case 'assistant/attempt':
      case 'tool/result':
        collect(data.content, event.seq)
        collect(record(data.message).content, event.seq)
        break
      case 'agent/inbox/spliced':
        for (const message of Array.isArray(data.inserted) ? data.inserted : []) collect(record(message).content, event.seq)
        break

    }
  }
  return [...found.values()]
}

function missingAttachment(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ATTACHMENT_NOT_FOUND'
}

function signedURL(value: unknown): URL {
  if (typeof value !== 'string') throw new Error('DSH 图片缺少签名地址')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('DSH 图片签名地址无效')
  return url
}

function putHeaders(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).filter(([key, val]) =>
    typeof val === 'string' && /^(content-type|content-length|content-md5|x-oss-[a-z0-9-]+)$/i.test(key),
  )) as Record<string, string>
}

export async function readCloudImage(
  request: DshRemoteHttpRequester, source: Omit<Source, 'home'>, attachmentID: string, signal: AbortSignal, fetcher = fetch,
): Promise<{ attachment: { attachmentId: string; mediaType: string; bytes: number; width: number; height: number }; data: string } | undefined> {
  if (!digestPattern.test(attachmentID)) return
  const grant = await request.post(`${prefix}/read`, {
    runtime_ref: source.runtime, session_ref: source.session, attachment_id: attachmentID,
  }, signal)
  if (grant.ready === false) return
  const size = Number(grant.bytes)
  if (grant.attachment_id !== attachmentID || !imageTypes.has(String(grant.media_type)) ||
      !Number.isSafeInteger(size) || size < 1 || size > maxBytes) throw new Error('DSH 图片下载回执无效')
  const response = await fetcher(signedURL(grant.download_url), { signal, redirect: 'error' })
  if (!response.ok || !response.body) throw new Error('DSH 图片下载失败')
  const reader = response.body.getReader()
  const bytes = Buffer.allocUnsafe(size)
  let offset = 0
  try {
    while (true) {
      const item = await reader.read()
      if (item.done) break
      if (item.value.byteLength + offset > size) throw new Error('DSH 图片大小超过回执')
      bytes.set(item.value, offset)
      offset += item.value.byteLength
    }
  } finally { await reader.cancel().catch(() => undefined) }
  if (offset !== size || `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== attachmentID) {
    throw new Error('DSH 图片校验失败')
  }
  const width = Number(grant.width), height = Number(grant.height)
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) return
  return { attachment: { attachmentId: attachmentID, mediaType: String(grant.media_type), bytes: size, width, height }, data: bytes.toString('base64') }
}

/** The DSH journal is the discovery source. Durable queue entries contain only
 * owned references and their source store; the image bytes stay at the source
 * until a verified cloud commit. */
export class DshCloudImageSync {
  private readonly db: DatabaseSync
  private nextScan = 0
  private capability = { account: '', available: false, nextProbe: 0 }
  private nextScanGroup = 0
  private sharedPage: { account: string; items: DshAccountSessionPage['items']; cursor?: DshAccountSessionPage['nextCursor'] } | undefined

  constructor(directory: string, private readonly options: {
    request: DshRemoteHttpRequester
    home: string
    environment: string
    persistence?: DshRemoteSessionPersistenceLike
    canonicalRuntime?: (session: string) => string | undefined
    ownership: DshRemoteSessionOwnership
    directory: Partial<Pick<DshAccountSessions, 'list'>>
    readCurrentImage?: (image: ImageAttachmentRef, signal: AbortSignal) => Promise<StoredImageAttachment> | undefined
    discoverRetired?: (runtime: string, session: string, signal: AbortSignal) => Promise<boolean>
    onError?: (error: unknown) => void
    fetcher?: typeof fetch
  }) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    securePrivateDirectorySync(directory)
    const path = join(directory, 'images.sqlite3')
    this.db = new DatabaseSync(path)
    securePrivateFileSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS image_jobs (
        id INTEGER PRIMARY KEY, account TEXT NOT NULL, runtime_ref TEXT NOT NULL,
        session_ref TEXT NOT NULL, home TEXT NOT NULL, attachment_id TEXT NOT NULL,
        image TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0, last_error_code TEXT,
        UNIQUE(account, runtime_ref, session_ref, attachment_id, home)
      );
      CREATE INDEX IF NOT EXISTS ix_image_jobs_pending ON image_jobs(account, complete, retry_at, id);
      CREATE TABLE IF NOT EXISTS image_scans (
        account TEXT NOT NULL, home TEXT NOT NULL, runtime_ref TEXT NOT NULL, session_ref TEXT NOT NULL,
        marker TEXT NOT NULL, cursor TEXT, PRIMARY KEY(account, home, runtime_ref, session_ref)
      );
    `)
  }

  close(): void { this.db.close() }

  capture(account: string, runtime: string, session: string, events: unknown): void {
    this.enqueue(account, { home: this.options.home, runtime, session }, imageReferences(events), 1)
  }

  private enqueue(account: string, source: Source, images: ImageCandidate[], priority = 0): void {
    if (images.length === 0) return
    const insert = this.db.prepare(`INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, priority) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET priority=max(priority, excluded.priority),
      image=CASE WHEN json_extract(image,'$.historyView') IS NOT NULL AND json_extract(excluded.image,'$.historyView') IS NULL
        THEN image ELSE excluded.image END`)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const image of images) insert.run(account, source.runtime, source.session, source.home, image.attachmentId, JSON.stringify(image), priority)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private checkpoint(account: string, source: Source, cloud = false): { marker: string; cursor: string | null } | undefined {
    return this.db.prepare('SELECT marker, cursor FROM image_scans WHERE account=? AND home=? AND runtime_ref=? AND session_ref=?')
      .get(account, source.home, cloud ? `cloud/${source.runtime}` : source.runtime, source.session) as { marker: string; cursor: string | null } | undefined
  }

  private advance(account: string, source: Source, marker: string, cursor: string | null, cloud = false): void {
    this.db.prepare(`INSERT INTO image_scans VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET marker=excluded.marker,cursor=excluded.cursor`)
      .run(account, source.home, cloud ? `cloud/${source.runtime}` : source.runtime, source.session, marker, cursor)
  }

  private async scanActive(owner: Owner, signal: AbortSignal): Promise<boolean> {
    const persistence = this.options.persistence
    if (!persistence) return false
    const snapshots = await persistence.listSnapshots(signal)
    const owned = await this.options.ownership.listOwned(owner.account, snapshots.map(row => row.header.id))
    for (const row of snapshots) {
      if (!owned.has(row.header.id)) continue
      const source = { home: this.options.home, runtime: this.options.canonicalRuntime?.(row.header.id) ?? owner.runtimeRef, session: row.header.id }
      const revision = String(row.revision ?? '')
      const prior = this.checkpoint(owner.account, source)
      if (!revision || prior?.marker === revision || Number(prior?.marker) > Date.now()) continue
      try {
        // A replacement journal may no longer contain the prior sequence.
        // Re-read a revised local source and let the durable reference key dedupe.
        const page = await persistence.readFrom(source.session, 0, signal)
        signal.throwIfAborted()
        if (page.meta.id !== source.session) throw new Error('DSH 本地会话标识不匹配')
        this.enqueue(owner.account, source, imageReferences(page.events))
        this.advance(owner.account, source, revision, null)
      } catch (error) {
        signal.throwIfAborted()
        this.advance(owner.account, source, String(Date.now() + 60_000), null)
        this.options.onError?.(error)
      }
      return true
    }
    return false
  }

  private async scanShared(owner: Owner, signal: AbortSignal): Promise<boolean> {
    const { directory, discoverRetired } = this.options
    if (!directory.list || !discoverRetired) return false
    if (this.sharedPage?.account !== owner.account) this.sharedPage = undefined
    if (!this.sharedPage?.items.length) {
      const cursor = this.sharedPage?.cursor
      const page = await directory.list({ limit: 50, ...(cursor ? { cursor } : {}) }, signal)
      this.sharedPage = { account: owner.account, items: page.items, cursor: page.nextCursor }
    }
    for (let item = this.sharedPage.items.shift(); item; item = this.sharedPage.items.shift()) {
      signal.throwIfAborted()
      if (item.runtimeRef === owner.runtimeRef || !item.sameDesktop || item.deleted) continue
      const source = { home: this.options.home, runtime: item.runtimeRef, session: item.sessionRef }
      const previous = this.checkpoint(owner.account, source, true)
      if (Number(previous?.marker) > Date.now()) continue
      try {
        // Reuse the same account-scoped, read-only journal discovery as opening
        // a historical conversation. Finding a source grants no writer claim.
        if (await discoverRetired(source.runtime, source.session, signal)) {
          if (await this.scanCloudSource(owner, source, signal)) this.sharedPage.items.push(item)
        } else {
          this.advance(owner.account, source, String(Date.now() + 15 * 60_000), null, true)
        }
      } catch (error) {
        signal.throwIfAborted()
        this.advance(owner.account, source, String(Date.now() + 60_000), previous?.cursor ?? null, true)
        this.options.onError?.(error)
      }
      return true
    }
    return false
  }

  private async scanCloudSource(owner: Owner, source: Source, signal: AbortSignal): Promise<boolean> {
    const previous = this.checkpoint(owner.account, source, true)
    const cursor = previous?.cursor ? record(JSON.parse(previous.cursor)) : undefined
    try {
      const page = await this.options.request.post(`${prefix}/references`, {
        runtime_ref: source.runtime, session_ref: source.session, ...(cursor?.view ? { cursor } : {}),
        ...(typeof cursor?.completed_revision === 'string' ? { known_revision: cursor.completed_revision } : {}),
      }, signal)
      signal.throwIfAborted()
      if (!Array.isArray(page.items) || page.items.length > 64) throw new Error('DSH 云图片引用分页无效')
      const images = page.items.flatMap(row => {
        const item = record(row)
        const raw = { type: 'user/message', seq: item.source_seq, data: { content: [{ type: 'image', attachment: {
          attachmentId: item.attachment_id, mediaType: item.media_type, bytes: item.bytes, width: item.width, height: item.height,
        } }] } }
        const historyView = item.history_view
        return imageReferences([raw]).map<ImageCandidate>(image =>
          historyView === 'active' || historyView === 'legacy' ? { ...image, historyView } : image)
      })
      this.enqueue(owner.account, source, images)
      if (page.next_cursor !== undefined) {
        const next = record(page.next_cursor)
        if (typeof next.view !== 'string' || JSON.stringify(next) === previous?.cursor) throw new Error('DSH 图片历史未推进')
        this.advance(owner.account, source, String(Date.now()), JSON.stringify(next), true)
        return true
      }
      const completed = page.complete === true && typeof page.revision === 'string'
        ? JSON.stringify({ completed_revision: page.revision }) : null
      this.advance(owner.account, source, String(Date.now() + 60_000), completed, true)
      return false
    } catch (error) {
      signal.throwIfAborted()
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'REMOTE_IMAGE_REFERENCE_PENDING') {
        this.advance(owner.account, source, String(Date.now() + 10_000), previous?.cursor ?? null, true)
        return true
      }
      if (code === 'REMOTE_PROJECTION_CONFLICT') {
        this.advance(owner.account, source, String(Date.now() + 10_000), null, true)
        return false
      }
      throw error
    }
  }

  private async scanRetired(owner: Owner, signal: AbortSignal): Promise<boolean> {
    const home = this.options.home
    const containers = dirname(dirname(home))
    if (!owner.desktopRef || basename(home) !== 'dsh' || basename(containers) !== 'dsh-containers') return false
    const realContainers = realpathSync(containers)
    let candidate: { source: Source; due: number; cursor: string | null } | undefined
    for (const scope of readdirSync(containers, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (!scope.isDirectory() || !/^scope_[a-f0-9]{32}$/.test(scope.name)) continue
      const retiredHome = join(containers, scope.name, 'dsh')
      if (retiredHome === home) continue
      try { if (realpathSync(retiredHome) !== join(realContainers, scope.name, 'dsh')) continue } catch { continue }
      const state = join(retiredHome, 'arkme-self', this.options.environment)
      const runtimeStore = new DshRemoteRuntimeStore(state, true)
      const account = await runtimeStore.account(owner.account).catch(() => undefined)
      if (account?.desktopRef !== owner.desktopRef) continue
      for (const runtime of account.runtimes) {
        const ownership = new DshRemoteSessionOwnershipStore(state, runtime.profileRef)
        const sessions = await ownership.ownedRefs(owner.account).catch(() => [])
        for (const session of sessions) {
          const source = { home: retiredHome, runtime: runtime.runtimeRef, session }
          const previous = this.checkpoint(owner.account, source, true)
          const due = Number(previous?.marker) || 0
          if (due > Date.now() || candidate && candidate.due <= due) continue
          candidate = { source, due, cursor: previous?.cursor ?? null }
        }
      }
    }
    if (!candidate) return false
    try {
      await this.scanCloudSource(owner, candidate.source, signal)
    } catch (error) {
      signal.throwIfAborted()
      this.advance(owner.account, candidate.source, String(Date.now() + 60_000), candidate.cursor, true)
      this.options.onError?.(error)
    }
    return true
  }

  async tick(status: DshRemoteStatus, signal: AbortSignal): Promise<void> {
    if (!status.connected || !status.accountId || !status.runtimeRef || status.hostGeneration <= 0) return
    const owner = { account: status.accountId, runtimeRef: status.runtimeRef, desktopRef: status.desktopRef, generation: status.hostGeneration }
    if (this.capability.account !== owner.account || Date.now() >= this.capability.nextProbe) {
      this.capability = { account: owner.account, available: false, nextProbe: Date.now() + 60_000 }
      try {
        const capability = await this.options.request.post(`${prefix}/capabilities`, {}, signal)
        signal.throwIfAborted()
        this.capability.available = capability.available === true
      } catch {
        signal.throwIfAborted()
      }
    }
    if (!this.capability.available) return
    await this.drain(owner, signal)
    if (Date.now() < this.nextScan) return
    this.nextScan = Date.now() + 12_000
    const scans = [this.scanActive, this.scanShared, this.scanRetired]
    const first = this.nextScanGroup
    this.nextScanGroup = (first + 1) % scans.length
    for (let offset = 0; offset < scans.length; offset++) {
      if (await scans[(first + offset) % scans.length]!.call(this, owner, signal)) return
    }
  }

  private async readQueuedImage(row: Job, image: ImageAttachmentRef, signal: AbortSignal): Promise<StoredImageAttachment> {
    const activeReader = row.home === this.options.home ? this.options.readCurrentImage : undefined
    const read = () => activeReader?.(image, signal) ?? readImageFile(join(row.home, 'attachments', 'v1'), image, signal)
    try {
      return await read()
    } catch (error) {
      if (!activeReader || !missingAttachment(error) ||
          !await this.options.discoverRetired?.(row.runtime_ref, row.session_ref, signal)) throw error
      signal.throwIfAborted()
      return await read()
    }
  }

  private async drain(owner: Owner, signal: AbortSignal): Promise<void> {
    const row = this.db.prepare(`SELECT id, attachment_id, runtime_ref, session_ref, home, image, attempts FROM image_jobs
      WHERE account=? AND complete=0 AND retry_at<=? ORDER BY priority DESC,id LIMIT 1`).get(owner.account, Date.now()) as Job | undefined
    if (!row) return
    const image = JSON.parse(row.image) as ImageCandidate
    const location = { runtime_ref: row.runtime_ref, session_ref: row.session_ref,
      ...(image.historyView ? { history_view: image.historyView } : {}) }
    try {
      const missing = await this.options.request.post(`${prefix}/missing`, { ...location, attachment_ids: [image.attachmentId] }, signal)
      if (!Array.isArray(missing.attachment_ids)) throw new Error('DSH 云图片缺项回执无效')
      if (missing.attachment_ids.includes(image.attachmentId)) {
        const stored = await this.readQueuedImage(row, image, signal)
        signal.throwIfAborted()
        const request = {
          ...location, uploader_runtime_ref: owner.runtimeRef, uploader_host_generation: owner.generation,
          attachment_id: image.attachmentId, source_seq: image.sourceSeq, media_type: image.mediaType, bytes: image.bytes, width: image.width, height: image.height,
          content_md5: createHash('md5').update(stored.data).digest('base64'),
        }
        const grant = await this.options.request.post(`${prefix}/prepare`, request, signal)
        if (grant.ready !== true) {
          const upload = await (this.options.fetcher ?? fetch)(signedURL(grant.upload_url), {
            method: 'PUT', body: new Uint8Array(stored.data), headers: putHeaders(grant.upload_headers),
            redirect: 'error', signal,
          })
          if (!upload.ok && upload.status !== 409 && upload.status !== 412) throw new Error(`DSH 图片上传返回 HTTP ${upload.status}`)
          const confirmed = await this.options.request.post(`${prefix}/commit`, request, signal)
          if (confirmed.ready !== true) throw new Error('DSH 图片上传尚未确认')
        }
      }
      signal.throwIfAborted()
      this.db.prepare('UPDATE image_jobs SET complete=1,last_error_code=NULL WHERE account=? AND runtime_ref=? AND session_ref=? AND attachment_id=?')
        .run(owner.account, row.runtime_ref, row.session_ref, row.attachment_id)
    } catch (error) {
      if (signal.aborted) throw error
      const pendingReference = error instanceof Error && 'code' in error && error.code === 'REMOTE_IMAGE_REFERENCE_PENDING'
      if (pendingReference) {
        this.db.prepare('UPDATE image_jobs SET retry_at=?,last_error_code=? WHERE id=?')
          .run(Date.now() + 10_000, 'HISTORY_INDEX_PENDING', row.id)
        return
      }
      const delay = Math.min(30 * 60_000, 5_000 * 2 ** Math.min(row.attempts, 10))
      const sourceMissing = missingAttachment(error)
      this.db.prepare('UPDATE image_jobs SET attempts=attempts+1,retry_at=?,last_error_code=? WHERE id=?')
        .run(Date.now() + delay, sourceMissing ? 'SOURCE_MISSING' : 'UPLOAD_DEFERRED', row.id)
      this.options.onError?.(error)
    }
  }
}
