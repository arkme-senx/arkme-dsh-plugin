import { recordExportTopicMarkdown } from '../record-export-topic.js';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, rename, lstat, readdir, readFile, realpath, unlink, copyFile, chmod } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ArkmePluginError } from './service.js';
export const backupFailure = (message: string) => new ArkmePluginError('backup-directory-invalid', message, false, 409);
export const object = (value: unknown): Record<string, any> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw backupFailure('备份数据无效');
    return value as Record<string, any>;
};
export async function regularFile(path: string): Promise<void> {
    const s = await lstat(path);
    if (!s.isFile() || s.isSymbolicLink())
        throw backupFailure('备份文件不是普通文件，请重新选择文件夹');
}
export async function safeFolder(path: string): Promise<void> {
    await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST')
            throw e;
    });
    const s = await lstat(path);
    if (!s.isDirectory() || s.isSymbolicLink())
        throw backupFailure('备份目录已变化，请重新选择文件夹');
}
export async function atomicWrite(path: string, value: string | Uint8Array): Promise<void> {
    const temp = path + '.' + randomUUID() + '.partial';
    const out = await open(temp, 'wx', 0o600);
    try {
        await out.writeFile(value);
        await out.sync();
        await out.close();
        await rename(temp, path);
    }
    finally {
        await out.close().catch(() => { });
        await unlink(temp).catch(() => { });
    }
}
export async function hashFile(path: string, signal?: AbortSignal): Promise<{
    size: number;
    sha256: string;
}> {
    await regularFile(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const hash = createHash('sha256');
    let size = 0;
    try {
        for await (const chunk of file.createReadStream({ autoClose: false })) {
            signal?.throwIfAborted();
            size += chunk.length;
            hash.update(chunk);
        }
    }
    finally {
        await file.close();
    }
    return { size, sha256: hash.digest('hex') };
}
export interface BackupFile {
    path: string;
    size: number;
    sha256: string;
}
export interface BackupMeta {
    scope: string;
    version: number;
    chainUid?: string;
    attachments: boolean;
    savedAtMillis: number;
    pending?: Record<string, any> | undefined;
    pendingStart?: {uid:string;attachments:boolean;chainUid:string} | undefined;
    quotaPending?: boolean;
}
const VALID_BACKUP_SCOPE = /^[a-z0-9_-]+:[a-z0-9_-]+$/i;
function assertBackupScope(scope: string): string {
    if (!VALID_BACKUP_SCOPE.test(scope))
        throw backupFailure('备份账号标识无效');
    return scope;
}
export function backupDirectoryName(scope: string): string {
    assertBackupScope(scope);
    return scope.startsWith('prod:') ? '即我数据备份' : '即我数据备份-测试';
}
export function legacyBackupDirectoryName(scope: string): string {
    assertBackupScope(scope);
    return `即我备份-${scope.replace(':', '-')}`;
}
/** The chosen folder is an output replica, not a path submitted by a browser.
 * Only fixed names under an attested real directory are used. */
export class BackupDirectoryStore {
    private _root: string;
    private db: DatabaseSync | undefined;
    constructor(readonly parent: string, readonly scope: string) { this._root = join(parent, backupDirectoryName(scope)); }
    get root(): string { return this._root; }
    async open(create = false): Promise<boolean> {
        if (this.db)
            return true;
        await safeFolder(this.parent);
        const legacyRoot = join(this.parent, legacyBackupDirectoryName(this.scope));
        const primaryRoot = join(this.parent, backupDirectoryName(this.scope));
        let candidate = primaryRoot;
        let info: Awaited<ReturnType<typeof lstat>> | undefined;
        try {
            info = await lstat(legacyRoot);
            candidate = legacyRoot;
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
        if (!info) {
            try {
                info = await lstat(primaryRoot);
            }
            catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw e;
                if (!create)
                    return false;
                await safeFolder(primaryRoot);
                info = await lstat(primaryRoot);
            }
        }
        if (!info.isDirectory() || info.isSymbolicLink() || await realpath(candidate) !== candidate)
            throw backupFailure('备份目录已变化，请重新选择');
        const marker = join(candidate, '.arkme-backup.json');
        try {
            await regularFile(marker);
            const value = object(JSON.parse(await readFile(marker, 'utf8')));
            if (value.scope !== this.scope || value.schema !== 1)
                throw backupFailure('此文件夹不属于当前账号的即我备份');
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
            if (!create || (await readdir(candidate)).length > 0)
                throw backupFailure('备份目录缺少身份清单');
            await atomicWrite(marker, JSON.stringify({ schema: 1, scope: this.scope }));
        }
        await safeFolder(join(candidate, 'pic'));
        await safeFolder(join(candidate, 'voice'));
        const file = join(candidate, '.arkme-backup.sqlite');
        try {
            await regularFile(file);
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
        // SQLite may open its journal sidecars as well as the main file.
        for (const sidecar of [file + '-wal', file + '-shm', file + '-journal']) {
            try {
                await regularFile(sidecar);
            }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw error;
            }
        }
        const db = new DatabaseSync(file);
        try {
            await chmod(file, 0o600);
            db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS metadata(id INTEGER PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS records(uid TEXT PRIMARY KEY,send_at INTEGER NOT NULL,payload TEXT NOT NULL); CREATE INDEX IF NOT EXISTS record_date ON records(send_at,uid); CREATE TABLE IF NOT EXISTS staged(job TEXT NOT NULL,uid TEXT NOT NULL,send_at INTEGER NOT NULL,payload TEXT,PRIMARY KEY(job,uid)); CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY,size INTEGER NOT NULL,sha256 TEXT NOT NULL);');
        }
        catch (error) {
            db.close();
            throw error;
        }
        this.db = db;
        this._root = candidate;
        return true;
    }
    close() { const db=this.db;this.db=undefined;db?.close(); }
    get isOpen(){return this.db!==undefined;}
    meta(): BackupMeta | undefined { const row = this.db?.prepare('SELECT value FROM metadata WHERE id=1').get(); return row ? JSON.parse(String(row.value)) : undefined; }
    setMeta(meta: BackupMeta) {
        if (meta.scope !== this.scope)
            throw backupFailure('账号已切换');
        this.db!.prepare('INSERT INTO metadata VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(meta));
    }
    stage(job: string, item: Record<string, any>) { this.db!.prepare('INSERT INTO staged VALUES(?,?,?,?) ON CONFLICT(job,uid) DO UPDATE SET send_at=excluded.send_at,payload=excluded.payload').run(job, String(item.record_uid), Number(item.send_at), JSON.stringify(item)); }
    remove(job: string, uid: string) { this.db!.prepare('INSERT INTO staged VALUES(?,?,0,NULL) ON CONFLICT(job,uid) DO UPDATE SET payload=NULL').run(job, uid); }
    stagePage(job: string, items: Record<string, any>[], removed: string[]) {
        if (items.length + removed.length > 100) throw backupFailure('导出分页超出上限');
        const db = this.db!;
        db.exec('BEGIN IMMEDIATE');
        try {
            const insert = db.prepare('INSERT INTO staged VALUES(?,?,?,?) ON CONFLICT(job,uid) DO UPDATE SET send_at=excluded.send_at,payload=excluded.payload');
            for (const item of items) insert.run(job, String(item.record_uid), Number(item.send_at), JSON.stringify(item));
            for (const uid of removed) insert.run(job, uid, 0, null);
            db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    discard(job: string) { this.db!.prepare('DELETE FROM staged WHERE job=?').run(job); }
    file(path: string): BackupFile | undefined { const v = this.db!.prepare('SELECT path,size,sha256 FROM files WHERE path=?').get(path); return v ? { path: String(v.path), size: Number(v.size), sha256: String(v.sha256) } : undefined; }
    async filePath(relative: string): Promise<string> {
        if (!/^(pic|voice)\/[a-f0-9]{64}(\.[a-z0-9]{1,8})?$/.test(relative))
            throw backupFailure('备份附件路径无效');
        await safeFolder(join(this.root, relative.split('/')[0]!));
        return join(this.root, relative);
    }
    async putFile(relative: string, source: {
        path: string;
        size: number;
        sha256: string;
    }) {
        const destination = await this.filePath(relative), temp = destination + '.' + randomUUID() + '.partial';
        const known = this.file(relative);
        if (known) {
            try {
                const check = await hashFile(destination);
                if (check.size === source.size && check.sha256 === source.sha256)
                    return;
            }
            catch { }
        }
        await regularFile(source.path);
        await copyFile(source.path, temp, constants.COPYFILE_EXCL);
        try {
            const out = await open(temp, 'r+');
            try {
                await out.sync();
            }
            finally {
                await out.close();
            }
            ;
            const verified = await hashFile(temp);
            if (verified.size !== source.size || verified.sha256 !== source.sha256)
                throw backupFailure('本地附件校验失败');
            await rename(temp, destination);
        }
        finally {
            await unlink(temp).catch(() => { });
        }
        this.db!.prepare('INSERT INTO files VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size,sha256=excluded.sha256').run(relative, source.size, source.sha256);
    }
    async reuseFile(relative: string, expected: number, signal?: AbortSignal) {
        const known = this.file(relative);
        if (!known)
            throw backupFailure('此文件夹缺少之前的备份附件，请选择原文件夹或重新建立完整备份');
        const actual = await hashFile(await this.filePath(relative), signal);
        if (actual.size !== known.size || actual.sha256 !== known.sha256 || expected > 0 && actual.size !== expected)
            throw backupFailure('已有备份附件缺失或被修改，请重新建立完整备份');
    }
    commit(job: string, mode: string, meta: BackupMeta) {
        const db = this.db!;
        db.exec('BEGIN IMMEDIATE');
        try {
            if (mode === 'all')
                db.exec('DELETE FROM records');
            db.prepare('DELETE FROM records WHERE uid IN (SELECT uid FROM staged WHERE job=? AND payload IS NULL)').run(job);
            db.prepare('INSERT INTO records SELECT uid,send_at,payload FROM staged WHERE job=? AND payload IS NOT NULL ON CONFLICT(uid) DO UPDATE SET send_at=excluded.send_at,payload=excluded.payload').run(job);
            this.setMeta(meta);
            db.prepare('DELETE FROM staged WHERE job=?').run(job);
            db.exec('COMMIT');
        }
        catch (e) {
            db.exec('ROLLBACK');
            throw e;
        }
    }
    count(from = 0, to = Number.MAX_SAFE_INTEGER) { return Number(this.db!.prepare('SELECT count(*) AS n FROM records WHERE send_at>=? AND send_at<?').get(from, to)!.n); }
    *records(order: 1 | 2, from = 0, to = Number.MAX_SAFE_INTEGER): Generator<Record<string, any>> {
        const direction = order === 1 ? 'DESC' : 'ASC';
        for (const row of this.db!.prepare(`SELECT payload FROM records WHERE send_at>=? AND send_at<? ORDER BY send_at ${direction},uid ${direction}`).iterate(from, to))
            yield JSON.parse(String(row.payload));
    }
    statistics(dates?: {
        start: string;
        end: string;
        timeZone: string;
    }) {
        const isFirstExpr = "CASE WHEN j.key IS NULL OR j.key=0 THEN 1 ELSE 0 END";
        const kindExpr = "CASE WHEN j.type='object' THEN json_extract(j.value,'$.file_kind') END";
        const kindTypeExpr = "CASE WHEN j.type='object' THEN json_type(j.value,'$.file_kind') END";
        // For JSON arrays j.key is integer (0,1,...); file_refs:null emits (key=NULL,type='null').
        const invalidRefExpr = "CASE WHEN j.key IS NOT NULL AND (typeof(j.key)='text' OR j.type<>'object') THEN 1 WHEN j.key IS NULL AND j.type IS NOT NULL AND j.type<>'null' THEN 1 WHEN j.key IS NULL AND j.type IS NULL AND json_type(r.payload,'$.file_refs') IS NOT NULL AND json_type(r.payload,'$.file_refs') NOT IN ('array','null') THEN 1 ELSE 0 END";
        const joinSql = "FROM records r LEFT JOIN json_each(r.payload,'$.file_refs') j";
        if (!dates) {
            const row = this.db!.prepare(`WITH e AS (SELECT ${isFirstExpr} AS is_first, ${kindExpr} AS k, ${kindTypeExpr} AS kt, ${invalidRefExpr} AS is_invalid ${joinSql}) SELECT COALESCE(SUM(is_first),0) AS record_count, COALESCE(SUM(kt IN ('integer','real') AND k=1),0) AS image_count, COALESCE(SUM(kt IN ('integer','real') AND k=2),0) AS voice_count, COALESCE(SUM(is_invalid),0) AS invalid_refs FROM e`).get() as {
                record_count: number;
                image_count: number;
                voice_count: number;
                invalid_refs: number;
            };
            if (Number(row.invalid_refs) > 0)
                throw backupFailure('备份数据无效');
            return {
                recordCount: Number(row.record_count),
                imageCount: Number(row.image_count),
                voiceCount: Number(row.voice_count),
            };
        }
        const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: dates.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
        const startAnchor = /^\d{4}-\d{2}-\d{2}$/.test(dates.start) ? Date.parse(`${dates.start}T00:00:00Z`) : NaN;
        const endAnchor = /^\d{4}-\d{2}-\d{2}$/.test(dates.end) ? Date.parse(`${dates.end}T23:59:59.999Z`) : NaN;
        const padMs = 26 * 60 * 60 * 1000;
        const hasRange = Number.isFinite(startAnchor) && Number.isFinite(endAnchor);
        const whereSql = hasRange ? ' WHERE r.send_at>=? AND r.send_at<=?' : '';
        // Aggregate per record in SQLite so at most 1 row per record crosses the SQLite->JS boundary.
        const stmt = this.db!.prepare(`WITH e AS (SELECT r.rowid AS rid, r.send_at AS send_at, ${kindExpr} AS k, ${kindTypeExpr} AS kt, ${invalidRefExpr} AS is_invalid ${joinSql}${whereSql}) SELECT send_at, COALESCE(SUM(kt IN ('integer','real') AND k=1),0) AS image_count, COALESCE(SUM(kt IN ('integer','real') AND k=2),0) AS voice_count, COALESCE(MAX(is_invalid),0) AS invalid_flag FROM e GROUP BY rid`);
        const rows = hasRange ? stmt.iterate(startAnchor - padMs, endAnchor + padMs) : stmt.iterate();
        let recordCount = 0, imageCount = 0, voiceCount = 0;
        let lastSendAt: number | undefined;
        let lastInRange = false;
        for (const row of rows) {
            const sendAt = Number(row.send_at);
            let inRange: boolean;
            if (sendAt === lastSendAt) {
                inRange = lastInRange;
            } else {
                const parts = formatter.formatToParts(sendAt);
                const date = ['year', 'month', 'day'].map(k => parts.find(p => p.type === k)?.value).join('-');
                inRange = date >= dates.start && date <= dates.end;
                lastSendAt = sendAt;
                lastInRange = inRange;
            }
            if (!inRange)
                continue;
            if (Number(row.invalid_flag) > 0)
                throw backupFailure('备份数据无效');
            recordCount++;
            imageCount += Number(row.image_count);
            voiceCount += Number(row.voice_count);
        }
        return { recordCount, imageCount, voiceCount };
    }
    async writeReadable(job: string, order: 1 | 2, from = 0, to = Number.MAX_SAFE_INTEGER, mode?: string, dates?: {
        start: string;
        end: string;
        timeZone: string;
    }, signal?: AbortSignal): Promise<{
        path: string;
        size: number;
        sha256: string;
        count: number;
        attachmentBytes: number;
        filesDigest: string;
        files: BackupFile[];
    }> {
        const relative = `导出-${new Date().toISOString().replace(/[:.]/g, '-')}-${job.slice(-8)}.md`, path = join(this.root, relative), temp = path + '.partial', out = await open(temp, 'wx', 0o600), hash = createHash('sha256');
        let size = 0, count = 0, attachmentBytes = 0;
        const files: BackupFile[] = [];
        const seenFiles = new Set<string>(), filesHash = createHash('sha256'), dateFormat = dates ? new Intl.DateTimeFormat('en-CA', { timeZone: dates.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }) : undefined;
        const direction = order === 1 ? 'DESC' : 'ASC';
        const statement = mode ? this.db!.prepare(mode === 'incremental' ? `SELECT uid,send_at,payload FROM records WHERE uid NOT IN (SELECT uid FROM staged WHERE job=?) UNION ALL SELECT uid,send_at,payload FROM staged WHERE job=? AND payload IS NOT NULL ORDER BY send_at ${direction},uid ${direction}` : `SELECT uid,send_at,payload FROM staged WHERE job=? AND payload IS NOT NULL ORDER BY send_at ${direction},uid ${direction}`) : undefined;
        const staged = statement ? (mode === 'incremental' ? statement.iterate(job, job) : statement.iterate(job)) : undefined;
        const values = staged ? (function* () {
            for (const row of staged)
                yield JSON.parse(String(row.payload));
        })() : this.records(order, from, to);
        let chunks: Buffer[] = [], buffered = 0;
        const flush = async () => {
            signal?.throwIfAborted();
            if (buffered) await out.writeFile(Buffer.concat(chunks, buffered));
            chunks = []; buffered = 0;
        };
        try {
            const header = Buffer.from('# 即我备份\n\n');
            await out.writeFile(header);
            hash.update(header);
            size += header.length;
            for (const item of values) {
                signal?.throwIfAborted();
                if (dateFormat && dates) {
                    const parts = dateFormat.formatToParts(Number(item.send_at));
                    const date = ['year', 'month', 'day'].map(kind => parts.find(p => p.type === kind)?.value).join('-');
                    if (date < dates.start || date > dates.end)
                        continue;
                }
                for (const raw of item.file_refs ?? []) {
                    const f = object(raw), relative = String(f.backup_path);
                    if (!seenFiles.has(relative)) {
                        await this.reuseFile(relative, Number(f.size), signal);
                        const saved = this.file(relative)!;
                        attachmentBytes += saved.size;
                        filesHash.update(JSON.stringify(saved));
                        files.push(saved);
                        seenFiles.add(relative);
                    }
                }
                let text = `## ${new Date(Number(item.send_at)).toLocaleString()}\n\n` + recordExportTopicMarkdown(item.topic_core) + [item.title, item.text].filter(Boolean).join('\n\n') + '\n\n';
                for (const raw of item.file_refs ?? []) {
                    const f = object(raw);
                    text += Number(f.file_kind) === 2 ? `[语音](./${String(f.backup_path)})\n` : `![图片](./${String(f.backup_path)})\n`;
                }
                ;
                text += '\n';
                const chunk = Buffer.from(text);
                chunks.push(chunk); buffered += chunk.length;
                if (buffered >= 64 * 1024) await flush();
                hash.update(chunk);
                signal?.throwIfAborted();
                size += chunk.length;
                count++;
            }
            await flush();
            await out.sync();
        }
        finally {
            await out.close();
        }
        await rename(temp, path);
        return { path, size, sha256: hash.digest('hex'), count, attachmentBytes, filesDigest: filesHash.digest('hex'), files };
    }
}
