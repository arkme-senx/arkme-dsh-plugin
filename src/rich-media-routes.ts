import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, unlink } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { arkmeCanInlineLocalFile, arkmeNormalizedFileMimeType, arkmePickedFileKind } from './file-transfer-contract.js'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import type { ArkmePluginResponse, ArkmeUploadedAsset } from './types.js'
import { MAX_SELF_ROLE_AVATAR_BYTES } from './self-role-avatar-store.js'
import { isOriginTrusted } from './web-cookie-session-store.js'

export interface ArkmeRichMediaRouteOptions {
  expectedPort: number
  allowNonLoopback: boolean
  allowedOrigins?: readonly string[]
  temporaryDirectory: string
  maxUploadBytes: number
  requestTimeoutMs?: number
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function assertLocalRequest(req: IncomingMessage, options: ArkmeRichMediaRouteOptions): void {
  if (!options.allowNonLoopback && !isLoopback(req.socket.remoteAddress)) {
    throw new ArkmePluginError('loopback-required', 'Arkme 插件仅允许本机访问', false, 403)
  }
  if (req.headers.origin === undefined) return
  const trust = isOriginTrusted(req.headers.origin, req.headers.host, options)
  if (trust === 'invalid') {
    throw new ArkmePluginError('origin-invalid', '请求来源无效', false, 403)
  }
  if (trust === 'rejected') {
    throw new ArkmePluginError('origin-rejected', '请求来源不受信任', false, 403)
  }
}

function writeJson(res: ServerResponse, status: number, body: ArkmePluginResponse<unknown>): void {
  const encoded = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(encoded), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(encoded)
}

function headerText(req: IncomingMessage, name: string): string {
  const value = req.headers[name]
  return Array.isArray(value) ? value[0] ?? '' : value ?? ''
}

function clientExpectedUserId(req: IncomingMessage): number | undefined {
  const raw = headerText(req, 'x-arkme-expected-user-id').trim()
  if (raw === '') return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0 || String(value) !== raw) {
    throw new ArkmePluginError('file-expected-user-invalid', '文件操作的预期账号无效', false, 400)
  }
  return value
}

async function assertRouteUser(service: ArkmeService, expectedUserId: number): Promise<void> {
  if (await service.fileSessionUser() !== expectedUserId) {
    throw new ArkmePluginError('file-account-changed', '账号已切换，本次文件操作已取消', false, 409)
  }
}

export function createArkmeUploadHandler(service: ArkmeService, options: ArkmeRichMediaRouteOptions, mode: 'upload' | 'stage' | 'long-article-stage' = 'upload') {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let temporaryPath = ''
    try {
      if (req.method !== 'POST') throw new ArkmePluginError('method-not-allowed', '只允许 POST 请求', false, 405)
      assertLocalRequest(req, options)
      const requestedUserId = clientExpectedUserId(req)
      const retention = mode === 'stage' ? headerText(req, 'x-arkme-file-retention') : ''
      if (retention !== '' && retention !== 'references') {
        throw new ArkmePluginError('file-retention-invalid', '文件保留方式无效', false, 400)
      }
      const expectedUserId = await service.fileSessionUser()
      if (requestedUserId !== undefined && requestedUserId !== expectedUserId) {
        throw new ArkmePluginError('file-account-changed', '账号已切换，本次文件操作已取消', false, 409)
      }
      await assertRouteUser(service, expectedUserId)
      const plannedSize = Number(headerText(req, 'content-length'))
      const encodedName = headerText(req, 'x-arkme-file-name')
      const mimeType = headerText(req, 'content-type').split(';')[0]?.trim() || 'application/octet-stream'
      let fileName = ''
      try { fileName = decodeURIComponent(encodedName).trim() } catch { fileName = '' }
      const normalizedMimeType = arkmeNormalizedFileMimeType(mimeType, fileName)
      const isImageUpload = mode === 'long-article-stage' || normalizedMimeType.startsWith('image/')
      const effectiveMaxBytes = isImageUpload ? Math.min(options.maxUploadBytes, 50 * 1024 * 1024) : options.maxUploadBytes
      if (!Number.isSafeInteger(plannedSize) || plannedSize <= 0 || plannedSize > effectiveMaxBytes || fileName === '' || fileName.length > 255) {
        throw new ArkmePluginError('upload-metadata-invalid', '文件为空、过大或文件名无效', false, 400)
      }
      await mkdir(options.temporaryDirectory, { recursive: true, mode: 0o700 })
      temporaryPath = join(options.temporaryDirectory, `${randomUUID()}.upload`)
      const handle = await open(temporaryPath, 'wx', 0o600)
      const hash = createHash('sha256')
      let received = 0
      try {
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          received += buffer.length
          if (received > plannedSize || received > effectiveMaxBytes) throw new ArkmePluginError('upload-size-mismatch', '上传文件大小与声明不一致', false, 400)
          hash.update(buffer)
          await handle.write(buffer)
        }
      } finally { await handle.close() }
      if (received !== plannedSize) throw new ArkmePluginError('upload-size-mismatch', '上传文件不完整', false, 400)
      await assertRouteUser(service, expectedUserId)
      const uploadedFileKind = normalizedMimeType.startsWith('audio/') ? 2 : arkmePickedFileKind(normalizedMimeType, fileName)
      const requestAbort = new AbortController()
      const onResponseClose = () => {
        if (!res.writableEnded) requestAbort.abort()
      }
      res.once('close', onResponseClose)
      let value: unknown
      try {
        value = mode === 'long-article-stage'
          ? await service.stageLongArticleImage(temporaryPath, { size: received, mimeType: normalizedMimeType, fileName }, expectedUserId)
          : mode === 'stage'
          ? await service.fileStage(temporaryPath, { size: received, mimeType: normalizedMimeType, fileName }, expectedUserId, retention || undefined)
          : await service.uploadLocalFile(
            temporaryPath,
            { size: received, sha256: hash.digest('hex'), mimeType: normalizedMimeType, fileName, fileKind: uploadedFileKind },
            { expectedUserId, signal: requestAbort.signal },
          )
      } finally {
        res.off('close', onResponseClose)
      }
      writeJson(res, 200, { ok: true, value })
    } catch (error) {
      const known = error instanceof ArkmePluginError ? error : new ArkmePluginError('upload-internal-error', '文件上传失败', true, 500, { cause: error })
      writeJson(res, known.httpStatus, { ok: false, error: { code: known.code, message: known.message, retryable: known.retryable } })
    } finally {
      if (temporaryPath !== '') await unlink(temporaryPath).catch(() => undefined)
    }
  }
}

/** Local-only avatar save; unlike `/upload`, this never enters the cloud file API or staged-file cleanup. */
export function createArkmeSelfRoleAvatarHandler(service: ArkmeService, options: ArkmeRichMediaRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'POST') throw new ArkmePluginError('method-not-allowed', '只允许 POST 请求', false, 405)
      assertLocalRequest(req, { ...options, allowNonLoopback: false })
      const expectedUserId = clientExpectedUserId(req)
      if (expectedUserId === undefined) throw new ArkmePluginError('self-role-account-invalid', '缺少角色所属账号', false, 400)
      await assertRouteUser(service, expectedUserId)
      const mimeType = headerText(req, 'content-type').split(';')[0]?.trim().toLowerCase()
      if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp') {
        throw new ArkmePluginError('self-role-avatar-invalid', '仅支持 PNG、JPEG 或 WebP 头像', false, 415)
      }
      const plannedSize = Number(headerText(req, 'content-length'))
      if (!Number.isSafeInteger(plannedSize) || plannedSize <= 0 || plannedSize > MAX_SELF_ROLE_AVATAR_BYTES) {
        throw new ArkmePluginError('self-role-avatar-invalid', '头像为空或超过 8 MB', false, 413)
      }
      const chunks: Buffer[] = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        received += bytes.length
        if (received > plannedSize || received > MAX_SELF_ROLE_AVATAR_BYTES) {
          throw new ArkmePluginError('upload-size-mismatch', '头像大小与声明不一致', false, 400)
        }
        chunks.push(bytes)
      }
      if (received !== plannedSize) throw new ArkmePluginError('upload-size-mismatch', '头像上传不完整', false, 400)
      await assertRouteUser(service, expectedUserId)
      const avatarRef = await service.saveSelfRoleAvatar(expectedUserId, Buffer.concat(chunks), mimeType)
      writeJson(res, 200, { ok: true, value: { avatarRef } })
    } catch (error) {
      const known = error instanceof ArkmePluginError ? error : new ArkmePluginError('self-role-avatar-save-failed', '头像本地保存失败', true, 500, { cause: error })
      writeJson(res, known.httpStatus, { ok: false, error: { code: known.code, message: known.message, retryable: known.retryable } })
    }
  }
}

export function createArkmeLocalFileHandler(service: ArkmeService, options: ArkmeRichMediaRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ArkmePluginError('method-not-allowed', '只允许读取文件', false, 405)
      assertLocalRequest(req, options)
      const url = new URL(req.url ?? '/', `http://localhost:${options.expectedPort}`)
      const { path, file } = await service.fileReadLocal(url.searchParams.get('ref') ?? '')
      const safeInline = arkmeCanInlineLocalFile(file.mimeType, file.fileName)
      const attachment = url.searchParams.get('download') === '1' || !safeInline
      let start = 0; let end = file.size - 1
      const range = headerText(req, 'range')
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range)
        if (!match) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); res.end(); return }
        start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), end) : end
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); res.end(); return }
      }
      res.writeHead(range ? 206 : 200, {
        'Content-Type': file.mimeType, 'Content-Length': end - start + 1,
        'Content-Disposition': `${attachment ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        'X-Arkme-File-Origin': file.origin === 'local' || file.origin === 'received' ? file.origin : 'unknown',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
        'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${file.size}` } : {}),
      })
      if (req.method === 'HEAD') { res.end(); return }
      await pipeline(createReadStream(path, { start, end }), res)
    } catch (error) {
      if (res.headersSent) { res.destroy(); return }
      const known = error instanceof ArkmePluginError ? error : new ArkmePluginError('file-read-failed', '本地文件无法读取', true, 500)
      writeJson(res, known.httpStatus, { ok: false, error: { code: known.code, message: known.message, retryable: known.retryable } })
    }
  }
}

const MEDIA_SANDBOX_CSP = "sandbox; default-src 'none'"

function isSvgMediaResource(contentType: string, descriptorMimeType: string, fileName: string): boolean {
  const baseContentType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const baseDescriptorType = descriptorMimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return baseContentType === 'image/svg+xml'
    || baseDescriptorType === 'image/svg+xml'
    || /\.svgz?$/i.test(fileName.trim())
}

export function createArkmeMediaHandler(service: ArkmeService, options: ArkmeRichMediaRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort(new ArkmePluginError('media-read-timeout', '媒体读取超时，请重试', true, 504))
    }, options.requestTimeoutMs ?? 35_000)
    let clientClosed = false
    const abortOnClose = () => { clientClosed = true; controller.abort(new Error('媒体请求已取消')) }
    res.once('close', abortOnClose)
    let mediaResponse: Response | undefined
    let bodyConsumed = false
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ArkmePluginError('method-not-allowed', '只允许 GET 或 HEAD 请求', false, 405)
      assertLocalRequest(req, options)
      const ref = new URL(req.url ?? '/', `http://127.0.0.1:${String(options.expectedPort)}`).searchParams.get('ref') ?? ''
      const { response, descriptor } = await service.fetchMedia(ref, headerText(req, 'range') || undefined, controller.signal, req.method === 'HEAD' ? 'HEAD' : 'GET')
      mediaResponse = response
      clearTimeout(timeout)
      if (controller.signal.aborted) {
        bodyConsumed = true
        await response.body?.cancel().catch(() => undefined)
        if (clientClosed) return
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new ArkmePluginError('media-read-timeout', '媒体读取超时，请重试', true, 504)
      }
      const upstreamContentType = response.headers.get('content-type')?.trim() ?? ''
      const concreteDescriptorType = /^(image|video|audio)\//i.test(descriptor.mimeType.trim()) ? descriptor.mimeType.trim() : ''
      const contentType = (upstreamContentType === '' || upstreamContentType.toLowerCase().startsWith('application/octet-stream')) && concreteDescriptorType !== ''
        ? concreteDescriptorType
        : (upstreamContentType || descriptor.mimeType)
      const cacheableImage = contentType.toLowerCase().startsWith('image/') && response.status === 200
      const forceAttachment = isSvgMediaResource(contentType, descriptor.mimeType, descriptor.fileName)
        || (descriptor.sourceBound && !/^(image|audio|video)\//i.test(contentType))
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': descriptor.controlledGrant || response.headers.get('cache-control')?.includes('no-store')
          ? 'private, no-store' : cacheableImage ? 'private, max-age=86400, immutable' : 'private, max-age=3600',
        'Content-Disposition': `${forceAttachment ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(descriptor.fileName)}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': MEDIA_SANDBOX_CSP,
        'Accept-Ranges': response.headers.get('accept-ranges') ?? 'bytes',
      }
      for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
        const value = response.headers.get(name)
        if (value !== null) headers[name] = value
      }
      res.writeHead(response.status, headers)
      if (req.method === 'HEAD' || response.body === null) {
        bodyConsumed = true
        await response.body?.cancel().catch(() => undefined)
        res.end(); return
      }
      bodyConsumed = true
      await pipeline(Readable.fromWeb(response.body as never), res)
    } catch (error) {
      if (!bodyConsumed) await mediaResponse?.body?.cancel().catch(() => undefined)
      const known = controller.signal.reason instanceof ArkmePluginError ? controller.signal.reason
        : error instanceof ArkmePluginError ? error : new ArkmePluginError('media-internal-error', '媒体读取失败', true, 500, { cause: error })
      if (!res.headersSent) {
        const encoded = JSON.stringify({ ok: false, error: { code: known.code, message: known.message, retryable: known.retryable } })
        res.writeHead(known.httpStatus, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(encoded), 'Cache-Control': 'no-store' })
        res.end(encoded)
      } else res.destroy(error instanceof Error ? error : undefined)
    } finally {
      clearTimeout(timeout)
      res.removeListener('close', abortOnClose)
    }
  }
}

/** Team bytes use live Team authority and are never cached as personal or Chat media. */
export function createArkmeTeamMediaHandler(service: ArkmeService, options: ArkmeRichMediaRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort(new ArkmePluginError('team-media-unavailable', '团队附件读取失败', true, 502))
    }, options.requestTimeoutMs ?? 35_000)
    let clientClosed = false
    const disconnect = () => { clientClosed = true; controller.abort() }
    res.once('close', disconnect)
    let teamResponse: Response | undefined
    let teamBodyConsumed = false
    try {
      assertLocalRequest(req, options)
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ArkmePluginError('method-not-allowed', '只允许 GET 或 HEAD 请求', false, 405)
      const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${String(options.expectedPort)}`)
      const ref = parsedUrl.searchParams.get('ref') || ''
      const variant = parsedUrl.searchParams.get('variant') === 'thumb' ? 'thumb' : 'original'
      const { response, fileName, mimeType, width, height, resolvedVariant } = await service.fetchTeamMedia(
        ref,
        headerText(req, 'range') || undefined,
        controller.signal,
        variant === 'thumb' ? { variant: 'thumb' } : undefined,
      )
      teamResponse = response
      clearTimeout(timeout)
      if (controller.signal.aborted) {
        teamBodyConsumed = true
        await response.body?.cancel().catch(() => undefined)
        if (clientClosed) return
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new ArkmePluginError('team-media-unavailable', '团队附件读取失败', true, 502)
      }
      const inline = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|wav|x-wav|flac))$/.test(mimeType)
      const contentLength = response.headers.get('content-length')
      res.writeHead(response.status, {
        'Content-Type': inline ? mimeType : 'application/octet-stream',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'X-Content-Type-Options': 'nosniff',
        ...(contentLength ? { 'Content-Length': contentLength } : {}),
        ...(response.headers.get('content-range') ? { 'Content-Range': response.headers.get('content-range')! } : {}),
        ...(width && height ? { 'X-Arkme-Image-Width': String(width), 'X-Arkme-Image-Height': String(height) } : {}),
        ...(resolvedVariant ? { 'X-Arkme-Media-Variant': resolvedVariant } : {}),
      })
      if (req.method === 'HEAD') { teamBodyConsumed = true; await response.body?.cancel().catch(() => undefined); res.end(); return }
      teamBodyConsumed = true
      if (response.body) await pipeline(Readable.fromWeb(response.body as never), res)
      else res.end()
    } catch (error) {
      if (!teamBodyConsumed) await teamResponse?.body?.cancel().catch(() => undefined)
      const known = controller.signal.reason instanceof ArkmePluginError ? controller.signal.reason
        : error instanceof ArkmePluginError ? error : new ArkmePluginError('team-media-unavailable', '团队附件读取失败', true, 502)
      if (!res.headersSent) writeJson(res, known.httpStatus, { ok: false, error: { code: known.code, message: known.message, retryable: known.retryable } })
      else res.destroy(error instanceof Error ? error : undefined)
    } finally { clearTimeout(timeout); res.off('close', disconnect) }
  }
}

/** Stream bounded authorized chunks. The final byte is released only after the
 * backend's final dependency check and the complete-file hash both succeed. */
export function createArkmeTeamHistoryExportHandler(service: Pick<ArkmeService,'readTeamHistoryExportChunk'>, options: ArkmeRichMediaRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const controller=new AbortController(), disconnect=()=>controller.abort()
    res.once('close',disconnect)
    try {
      assertLocalRequest(req,options)
      if(req.method!=='GET'&&req.method!=='HEAD')throw new ArkmePluginError('method-not-allowed','只允许 GET 或 HEAD 请求',false,405)
      if(req.headers.range)throw new ArkmePluginError('range-not-supported','请重新下载完整导出文件',false,416)
      const query=new URL(req.url??'/',`http://127.0.0.1:${options.expectedPort}`).searchParams
      const ref=query.get('ref')||''
      // UI supplies the existing human-readable filename; it never changes the export target.
      const name=query.get('name')?.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/gu,'_').trim()
      const downloadName=name?.endsWith('.md') && name.length<=200 ? name : undefined
      const digest=createHash('sha256');let offset=0,cursor:string|undefined,total:number|undefined,hash:string|undefined
      for(;;){
        const part=await service.readTeamHistoryExportChunk(ref,cursor,controller.signal),data=Buffer.from(part.chunkBase64,'base64')
        if(data.length>1048576||createHash('sha256').update(data).digest('hex')!==part.chunkSha256||part.offset!==offset+data.length||(total!==undefined&&(total!==part.bytes||hash!==part.sha256))||part.offset>part.bytes||(!part.complete&&(!part.cursor||part.cursor===cursor)))throw new Error('Invalid Team export chunk')
        total=part.bytes;hash=part.sha256;offset=part.offset;digest.update(data)
        if(part.complete&&(offset!==total||digest.digest('hex')!==hash))throw new Error('Invalid Team export digest')
        if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/markdown; charset=utf-8','Content-Length':total,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(downloadName ?? part.fileName).replace(/['()*]/gu,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase())}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"})
        if(req.method==='HEAD'){res.end();return}
        if(part.complete){res.end(data);return}
        if(!res.write(data))await once(res,'drain',{signal:controller.signal})
        cursor=part.cursor
      }
    } catch(error){
      const known=error instanceof ArkmePluginError?error:new ArkmePluginError('team-history-download-failed','导出下载失败，请重新查询后重试',true,502)
      if(!res.headersSent)writeJson(res,known.httpStatus,{ok:false,error:{code:known.code,message:known.message,retryable:known.retryable}})
      else res.destroy(error instanceof Error?error:undefined)
    } finally {res.off('close',disconnect);controller.abort()}
  }
}
