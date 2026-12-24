import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, unlink, lstat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import { ArkmePluginError, type ServiceRuntime } from './service.js';
import { OriginalFileCapacity } from './original-file-capacity.js';
export const ORIGINAL_MAX_BYTES = 64 * 1024 ** 3;
const validKey = /^[a-f0-9]{64}$/;
export interface OriginalFile {
    path: string;
    size: number;
    sha256: string;
}
/** Identity excludes expiring signatures, and never conflates a thumbnail with
 * an original. The signed URL itself is not persisted. */
export function originalFileKey(environment: string, user: number, input: URL): string | undefined {
    const suffix = environment === 'prod'
        ? ['jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com', 'userfiles.jotmo.cc', 'jotmo-useraudio.oss-cn-hangzhou.aliyuncs.com', 'media.jotmo.cc']
        : ['jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-userfiles.senguo.me', 'jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-media.senguo.me'];
    if (!suffix.includes(input.hostname) || input.protocol !== 'https:' || input.username || input.password || input.port || input.hash || input.searchParams.has('x-oss-process') || /\/[^/]+![a-z0-9_-]+$/i.test(input.pathname))
        return undefined;
    const bucket = input.hostname.includes('useraudio') ? 'audio' : 'files';
    return createHash('sha256').update(`${environment}:${user}:${bucket}:${input.pathname}`).digest('hex');
}
/** Shared, account-isolated originals used by normal media reads and export.
 * A file is visible only after EOF, length verification, fsync and atomic rename. */
export class OriginalFileStore {
    private readonly verified = new Map<string, {
        mtime: number;
        size: number;
        sha256: string;
    }>();
    private readonly root: string;
    constructor(private readonly runtime: ServiceRuntime) { this.root = join(runtime.config.fileStateDirectory ?? join(homedir(), '.arkme'), 'originals-v1', runtime.config.environment ?? 'unconfigured'); }
    private folder(user: number) {
        if (!Number.isSafeInteger(user) || user <= 0)
            throw new Error('invalid original owner');
        return join(this.root, String(user));
    }
    async read(user: number, key: string, expected = 0): Promise<OriginalFile | undefined> {
        if (!validKey.test(key))
            return undefined;
        const dir = this.folder(user), path = join(dir, `${key}.blob`);
        try {
            const info = await lstat(path);
            if (!info.isFile() || expected > 0 && info.size !== expected)
                return undefined;
            const meta = JSON.parse(await readFile(join(dir, `${key}.json`), 'utf8'));
            if (meta.size !== info.size || !validKey.test(meta.sha256))
                return undefined;
            const verificationKey = `${user}:${key}`, prior = this.verified.get(verificationKey);
            if (prior?.mtime === info.mtimeMs && prior.size === info.size && prior.sha256 === meta.sha256)
                return { path, size: info.size, sha256: meta.sha256 };
            const digest = createHash('sha256');
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
            try {
                for await (const chunk of file.createReadStream({ autoClose: false }))
                    digest.update(chunk);
            }
            finally {
                await file.close();
            }
            if (digest.digest('hex') !== meta.sha256)
                return undefined;
            this.verified.set(verificationKey, { mtime: info.mtimeMs, size: info.size, sha256: meta.sha256 });
            return { path, size: info.size, sha256: meta.sha256 };
        }
        catch {
            return undefined;
        }
    }
    response(file: OriginalFile, mime: string): Response {
        return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>, { headers: { 'Content-Type': mime, 'Content-Length': String(file.size) } });
    }
    async capture(user: number, key: string, response: Response, expected: number, signal?: AbortSignal): Promise<Response> {
        if (!validKey.test(key) || response.status !== 200 || !response.body || response.headers.has('content-range'))
            return response;
        const dir = this.folder(user);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const space = await statfs(dir);
        const declared = Number(response.headers.get('content-length')) || expected;
        if (declared > ORIGINAL_MAX_BYTES || space.bavail * space.bsize < Math.max(declared, 64 * 1024 * 1024))
            return response;
        if (declared <= 0)
            return response;
        const reservation = await new OriginalFileCapacity(dir, ORIGINAL_MAX_BYTES).reserve(declared, `${key}.blob`);
        const partial = join(dir, `${key}.${randomUUID()}.partial`), file = await open(partial, 'wx', 0o600).catch(async (error) => { await reservation.release(); throw error; });
        const reader = response.body.getReader(), hash = createHash('sha256');
        const store = this;
        let size = 0, closed = false, caching = true;
        let pendingWrite: Promise<void> = Promise.resolve();
        let tempMeta: string | undefined;
        let discardPromise: Promise<void> | undefined;
        const discard = (): Promise<void> => {
            if (discardPromise !== undefined)
                return discardPromise;
            discardPromise = (async () => {
                caching = false;
                signal?.removeEventListener('abort', abort);
                await pendingWrite;
                await reservation.release();
                if (!closed) {
                    closed = true;
                    await file.close().catch(() => { });
                }
                await unlink(partial).catch(() => { });
                if (tempMeta)
                    await unlink(tempMeta).catch(() => { });
            })();
            return discardPromise;
        };
        const abort = () => { void reader.cancel().catch(() => { }).finally(discard).catch(() => { }); };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted)
            abort();
        const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
                try {
                    signal?.throwIfAborted();
                    const [part] = await Promise.all([reader.read(), pendingWrite]);
                    signal?.throwIfAborted();
                    if (!caching && discardPromise === undefined)
                        await discard();
                    if (!part.done) {
                        const chunk = part.value;
                        size += chunk.byteLength;
                        if (size > ORIGINAL_MAX_BYTES || declared > 0 && size > declared || expected > 0 && size > expected)
                            throw new Error('incomplete original');
                        if (caching) {
                            hash.update(chunk);
                            pendingWrite = file.writeFile(chunk).catch(() => { caching = false; });
                        }
                        controller.enqueue(chunk);
                        return;
                    }
                    if (!size || declared > 0 && size !== declared || expected > 0 && size !== expected)
                        throw new Error('incomplete original');
                    if (!caching) {
                        await discard();
                        controller.close();
                        return;
                    }
                    try {
                        const digest = hash.digest('hex');
                        await file.sync();
                        await file.close();
                        closed = true;
                        const path = join(dir, `${key}.blob`), meta = join(dir, `${key}.json`);
                        tempMeta = meta + '.' + randomUUID() + '.partial';
                        const m = await open(tempMeta, 'wx', 0o600);
                        try {
                            await m.writeFile(JSON.stringify({ size, sha256: digest }));
                            await m.sync();
                        }
                        finally {
                            await m.close();
                        }
                        await reservation.publish(async (account) => {
                            signal?.throwIfAborted();
                            const prior = await lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT')
                                throw error; return undefined; });
                            await rename(partial, path);
                            account(size - (prior?.isFile() ? prior.size : 0));
                            await rename(tempMeta!, meta);
                            const published = await lstat(path).catch(() => undefined);
                            if (published?.isFile() && published.size === size) {
                                const verificationKey = `${user}:${key}`;
                                store.verified.delete(verificationKey);
                                store.verified.set(verificationKey, { mtime: published.mtimeMs, size, sha256: digest });
                                while (store.verified.size > 4_096) {
                                    const oldest = store.verified.keys().next().value as string | undefined;
                                    if (oldest === undefined) break;
                                    store.verified.delete(oldest);
                                }
                            }
                        });
                    }
                    catch {
                        // Ordinary media reads must not fail because an optional
                        // cache write hit ENOSPC or the filesystem disappeared.
                        await discard();
                    }
                    await reservation.release();
                    signal?.removeEventListener('abort', abort);
                    controller.close();
                }
                catch (error) {
                    await reader.cancel().catch(() => { });
                    await discard();
                    controller.error(error);
                }
            },
            async cancel() { await reader.cancel().catch(() => { }); await discard(); },
        });
        return new Response(stream, { status: response.status, headers: response.headers });
    }
    async obtain(user: number, url: URL, expected: number, fetchOriginal: () => Promise<Response>, signal?: AbortSignal): Promise<OriginalFile> {
        const key = originalFileKey(this.runtime.config.environment, user, url);
        if (!key)
            throw new ArkmePluginError('original-source-invalid', '原文件来源无效', false, 400);
        const existing = await this.read(user, key, expected);
        if (existing)
            return existing;
        const remote = await fetchOriginal();
        if (!remote.ok || !remote.body) {
            await remote.body?.cancel().catch(() => undefined);
            throw new ArkmePluginError('original-download-failed', '原文件下载失败，请重试', true, 502);
        }
        let captured: Response;
        try {
            captured = await this.capture(user, key, remote, expected, signal);
        } catch (error) {
            await remote.body.cancel().catch(() => undefined);
            throw error;
        }
        if (captured === remote) {
            await remote.body.cancel();
            throw new ArkmePluginError('original-space-insufficient', '本地空间不足，无法完整保存原文件', false, 413);
        }
        for await (const _ of captured.body as unknown as AsyncIterable<Uint8Array>) {
            signal?.throwIfAborted();
        }
        const saved = await this.read(user, key, expected);
        if (!saved)
            throw new ArkmePluginError('original-incomplete', '原文件校验失败，请重试', true, 502);
        return saved;
    }
}
