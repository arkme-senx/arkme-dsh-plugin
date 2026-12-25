import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import semver from 'semver'
import { securePrivateDirectorySync, securePrivateFileSync } from './private-filesystem.js'

const MAX_PEERS = 256
const PEER_PROBE_TIMEOUT_MS = 150
const PEER_PROBE_CONCURRENCY = 32
const WAL_BUSY_RETRY_COUNT = 5
const WAL_BUSY_RETRY_DELAY_MS = 25
const WAL_SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4))

export function isSupportedDshVersion(version: string): boolean {
  const parsed = semver.parse(version)
  return parsed !== null
    && parsed.major === 0
    && parsed.minor === 2
    && semver.gte(parsed, '0.2.1-rc.2')
}

function enableWalWithBusyRetry(db: DatabaseSync): void {
  db.exec('PRAGMA busy_timeout = 1000;')
  for (let attempt = 0; attempt < WAL_BUSY_RETRY_COUNT; attempt += 1) {
    try {
      db.exec('PRAGMA journal_mode = WAL;')
      return
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const busy = /SQLITE_BUSY|database is locked/i.test(message)
      if (!busy || attempt === WAL_BUSY_RETRY_COUNT - 1) throw error
      Atomics.wait(WAL_SLEEP_BUFFER, 0, 0, WAL_BUSY_RETRY_DELAY_MS)
    }
  }
}

function probeLoopbackRefused(port: number, timeoutMs = PEER_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = (refused: boolean) => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolve(refused)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(false))
    socket.once('error', (error: NodeJS.ErrnoException) => {
      finish(error.code === 'ECONNREFUSED')
    })
  })
}

const SYNC_PROBE_SCRIPT = `
import { createConnection } from 'node:net';
import { readFileSync } from 'node:fs';
const peers = JSON.parse(readFileSync(0, 'utf8'));
const timeoutMs = ${PEER_PROBE_TIMEOUT_MS};
const probe = port => new Promise(resolve => {
  let done = false;
  const s = createConnection({ host: '127.0.0.1', port });
  const end = refused => { if (done) return; done = true; s.removeAllListeners(); s.destroy(); resolve(refused); };
  s.setTimeout(timeoutMs, () => end(false));
  s.once('connect', () => end(false));
  s.once('error', err => end(err && err.code === 'ECONNREFUSED'));
});
const dead = [];
for (let i = 0; i < peers.length; i += ${PEER_PROBE_CONCURRENCY}) {
  const batch = peers.slice(i, i + ${PEER_PROBE_CONCURRENCY});
  const results = await Promise.all(batch.map(p => probe(p.port)));
  for (let j = 0; j < batch.length; j += 1) if (results[j]) dead.push(batch[j].instance);
}
process.stdout.write(JSON.stringify(dead));
`

export interface LocalSessionOwner {
  sessionId: string
  conversationRef: string
  owner: string
  epoch: number
  phase: 'active' | 'releasing' | 'released'
  target: string | null
  transfer: string | null
}

export interface LocalSessionPeer {
  instance: string
  port: number
  token: string
}

/** Same-OS-user coordination metadata. DSH still owns the actual writer lock. */
export class LocalSessionOwnership {
  private readonly db: DatabaseSync

  constructor(root: string, scope: { environment: 'test' | 'prod'; accountId: string }) {
    if (!/^[1-9]\d{0,19}$/.test(scope.accountId) || !['test', 'prod'].includes(scope.environment)) {
      throw new Error('本机会话账号或环境无效')
    }
    mkdirSync(root, { recursive: true, mode: 0o700 })
    securePrivateDirectorySync(root)
    const path = join(root, 'ownership.sqlite')
    this.db = new DatabaseSync(path)
    try {
      securePrivateFileSync(path)
      // Only short metadata statements contend; never hold a SQLite transaction
      // while waiting for IPC, a model, or DSH disposal.
      // Configure busy_timeout BEFORE switching journal_mode so concurrent DELETE-mode holders settle cleanly.
      enableWalWithBusyRetry(this.db)
      this.db.exec(`CREATE TABLE IF NOT EXISTS scope (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), environment TEXT NOT NULL, account TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS owners (
          sessionId TEXT PRIMARY KEY, conversationRef TEXT NOT NULL UNIQUE,
          owner TEXT NOT NULL, epoch INTEGER NOT NULL, phase TEXT NOT NULL,
          target TEXT, transfer TEXT
        );
        CREATE TABLE IF NOT EXISTS addresses (sessionId TEXT PRIMARY KEY, runtimeRef TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS peers (instance TEXT PRIMARY KEY, port INTEGER NOT NULL, token TEXT NOT NULL);`)
      this.db.prepare('INSERT OR IGNORE INTO scope VALUES (1, ?, ?)').run(scope.environment, scope.accountId)
      const saved = this.db.prepare('SELECT environment, account FROM scope WHERE singleton = 1').get()!
      if (saved.environment !== scope.environment || saved.account !== scope.accountId) throw new Error('共享会话目录属于其他账号或环境')
    } catch (error) { this.db.close(); throw error }
  }

  close(): void { this.db.close() }

  assertScope(scope: { environment: 'test' | 'prod'; accountId: string }): void {
    const current = this.db.prepare('SELECT environment, account FROM scope WHERE singleton = 1').get()
    if (current?.environment !== scope.environment || current.account !== scope.accountId) throw new Error('共享会话目录属于其他账号或环境')
  }

  private validatePeer(peer: LocalSessionPeer): void {
    this.validateRef(peer.instance)
    if (!Number.isInteger(peer.port) || peer.port < 1 || peer.port > 65535 || !/^[a-f0-9]{64}$/.test(peer.token)) throw new Error('本机实例地址无效')
  }

  private tryInsertPeer(peer: LocalSessionPeer): boolean {
    const inserted = this.db.prepare(`INSERT INTO peers SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM peers) < ${MAX_PEERS}`)
      .run(peer.instance, peer.port, peer.token)
    return Number(inserted.changes) === 1
  }

  private allPeers(): LocalSessionPeer[] {
    return this.db.prepare('SELECT instance, port, token FROM peers ORDER BY instance').all() as unknown as LocalSessionPeer[]
  }

  private removeExactPeer(peer: LocalSessionPeer): boolean {
    const removed = this.db.prepare('DELETE FROM peers WHERE instance = ? AND port = ? AND token = ?')
      .run(peer.instance, peer.port, peer.token)
    return Number(removed.changes) === 1
  }

  /** Probe registered loopback listeners and delete only confirmed ECONNREFUSED rows (exact CAS on instance+port+token). */
  async reclaimDeadPeers(timeoutMs = PEER_PROBE_TIMEOUT_MS): Promise<number> {
    const snapshot = this.allPeers()
    let removed = 0
    for (let i = 0; i < snapshot.length; i += PEER_PROBE_CONCURRENCY) {
      const batch = snapshot.slice(i, i + PEER_PROBE_CONCURRENCY)
      const results = await Promise.all(batch.map(row => probeLoopbackRefused(row.port, timeoutMs)))
      for (let j = 0; j < batch.length; j += 1) {
        if (results[j] && this.removeExactPeer(batch[j]!)) removed += 1
      }
    }
    return removed
  }

  private reclaimDeadPeersSync(): number {
    const snapshot = this.allPeers()
    if (snapshot.length === 0) return 0
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', SYNC_PROBE_SCRIPT], {
      input: JSON.stringify(snapshot.map(row => ({ instance: row.instance, port: row.port }))),
      encoding: 'utf8',
      timeout: 2_000,
    })
    if (result.status !== 0 || !result.stdout) return 0
    let dead: unknown
    try { dead = JSON.parse(result.stdout) } catch { return 0 }
    if (!Array.isArray(dead)) return 0
    const byInstance = new Map(snapshot.map(row => [row.instance, row]))
    let removed = 0
    for (const instance of dead) {
      const row = typeof instance === 'string' ? byInstance.get(instance) : undefined
      if (row && this.removeExactPeer(row)) removed += 1
    }
    return removed
  }

  async publishPeerAsync(peer: LocalSessionPeer, options?: { timeoutMs?: number }): Promise<void> {
    this.validatePeer(peer)
    if (this.tryInsertPeer(peer)) return
    await this.reclaimDeadPeers(options?.timeoutMs)
    if (this.tryInsertPeer(peer)) return
    throw new Error('本机实例记录已达上限，需要清理已确认退出的实例')
  }

  publishPeer(peer: LocalSessionPeer): void {
    this.validatePeer(peer)
    // Fast path keeps normal startup (<256 rows) strictly synchronous. When the
    // table fills up, reclaim only peers confirmed dead (ECONNREFUSED) before retrying.
    if (this.tryInsertPeer(peer)) return
    this.reclaimDeadPeersSync()
    if (this.tryInsertPeer(peer)) return
    throw new Error('本机实例记录已达上限，需要清理已确认退出的实例')
  }

  peer(instance: string): LocalSessionPeer | undefined {
    this.validateRef(instance)
    return this.db.prepare('SELECT * FROM peers WHERE instance = ?').get(instance) as unknown as LocalSessionPeer | undefined
  }

  /** Discovery is bounded by publishPeer; the authenticated IPC confirms liveness. */
  observationPeers(): { owner: string; signature: string }[] {
    return this.db.prepare(`SELECT owner, group_concat(sessionId || ':' || epoch) AS signature
      FROM owners WHERE phase = 'active' AND owner IN (SELECT instance FROM peers)
      GROUP BY owner ORDER BY owner`).all() as unknown as { owner: string; signature: string }[]
  }

  removePeer(peer: LocalSessionPeer): void {
    this.db.prepare('DELETE FROM peers WHERE instance = ? AND token = ?').run(peer.instance, peer.token)
  }

  read(sessionId: string): LocalSessionOwner | undefined {
    this.validateRef(sessionId)
    return this.db.prepare('SELECT * FROM owners WHERE sessionId = ?').get(sessionId) as unknown as LocalSessionOwner | undefined
  }

  /** Bind the first published address once. A handoff changes no history key. */
  bindAddress(sessionId: string, runtimeRef: string): string {
    this.validateRef(sessionId); this.validateRef(runtimeRef)
    this.db.prepare('INSERT OR IGNORE INTO addresses VALUES (?, ?)').run(sessionId, runtimeRef)
    return this.address(sessionId)!
  }

  /** Server-verified aliases may change the address, never the writer or epoch. */
  canonicalizeAddress(sessionId: string, runtimeRef: string, previous: readonly string[]): string {
    this.validateRef(sessionId); this.validateRef(runtimeRef); previous.forEach(value => this.validateRef(value))
    const current = this.address(sessionId)
    if (current && current !== runtimeRef) {
      if (!previous.includes(current)) throw new Error('本机会话云端地址冲突')
      this.db.prepare('UPDATE addresses SET runtimeRef = ? WHERE sessionId = ? AND runtimeRef = ?').run(runtimeRef, sessionId, current)
    }
    return this.bindAddress(sessionId, runtimeRef)
  }

  address(sessionId: string): string | undefined {
    this.validateRef(sessionId)
    return this.db.prepare('SELECT runtimeRef FROM addresses WHERE sessionId = ?').get(sessionId)?.runtimeRef as string | undefined
  }

  /** Called only after obtaining the corresponding DSH writer. */
  register(sessionId: string, owner: string): LocalSessionOwner {
    this.validateRef(sessionId); this.validateRef(owner)
    this.db.prepare(`INSERT OR IGNORE INTO owners VALUES (?, ?, ?, 1, 'active', NULL, NULL)`)
      .run(sessionId, randomUUID(), owner)
    const current = this.read(sessionId)!
    if (current.owner !== owner || current.phase !== 'active') throw new Error('会话执行权已改变')
    return current
  }

  prepare(expected: LocalSessionOwner, target: string): LocalSessionOwner {
    this.validateRef(target)
    if (target === expected.owner) throw new Error('不能交接给当前执行者')
    const transfer = randomUUID()
    const changed = this.db.prepare(`UPDATE owners SET phase = 'releasing', target = ?, transfer = ?
      WHERE sessionId = ? AND owner = ? AND epoch = ? AND phase = 'active'`)
      .run(target, transfer, expected.sessionId, expected.owner, expected.epoch)
    this.requireChange(changed.changes)
    return this.read(expected.sessionId)!
  }

  /** A successful, fully drained handle disposal is the release acknowledgement. */
  released(prepared: LocalSessionOwner): LocalSessionOwner {
    this.transition(prepared, 'released')
    return this.read(prepared.sessionId)!
  }

  /** Revert only while the old lifecycle is still known to be live and intact. */
  cancel(prepared: LocalSessionOwner): void { this.transition(prepared, 'active') }

  private transition(expected: LocalSessionOwner, phase: 'active' | 'released'): void {
    const changed = this.db.prepare(`UPDATE owners SET phase = ?,
      target = CASE WHEN ? = 'active' THEN NULL ELSE target END,
      transfer = CASE WHEN ? = 'active' THEN NULL ELSE transfer END
      WHERE sessionId = ? AND owner = ? AND epoch = ? AND phase = 'releasing' AND transfer = ?`)
      .run(phase, phase, phase, expected.sessionId, expected.owner, expected.epoch, expected.transfer)
    this.requireChange(changed.changes)
  }

  /** Commit only after resume has obtained the DSH writer and completed setup. */
  acquired(released: LocalSessionOwner, target: string): LocalSessionOwner {
    if (released.target !== target || !released.transfer) throw new Error('交接目标不匹配')
    const changed = this.db.prepare(`UPDATE owners SET owner = ?, epoch = epoch + 1, phase = 'active', target = NULL, transfer = NULL
      WHERE sessionId = ? AND owner = ? AND epoch = ? AND epoch < 9007199254740991 AND phase = 'released' AND target = ? AND transfer = ?`)
      .run(target, released.sessionId, released.owner, released.epoch, target, released.transfer)
    this.requireChange(changed.changes)
    return this.read(released.sessionId)!
  }

  /** Crash recovery: possession of a DSH writer is mandatory, never a timer alone. */
  recovered(expected: LocalSessionOwner, target: string): LocalSessionOwner {
    this.validateRef(target)
    const changed = this.db.prepare(`UPDATE owners SET owner = ?, epoch = epoch + 1, phase = 'active', target = NULL, transfer = NULL
      WHERE sessionId = ? AND owner = ? AND epoch = ? AND epoch < 9007199254740991 AND phase = ? AND transfer IS ?`)
      .run(target, expected.sessionId, expected.owner, expected.epoch, expected.phase, expected.transfer)
    this.requireChange(changed.changes)
    return this.read(expected.sessionId)!
  }

  private validateRef(value: string): void {
    if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) throw new Error('本机会话引用无效')
  }

  private requireChange(changes: number | bigint): void {
    if (Number(changes) !== 1) throw new Error('会话执行权已改变，请重新读取')
  }
}
