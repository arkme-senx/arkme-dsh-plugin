import { createReadStream } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import type { ArkmeFileProgress } from '../../file-transfer-contract.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeUploadedAsset } from '../../types.js'
import { ArkmePluginError, objectValue, stringValue, type ServiceRuntime } from '../service.js'
import {
  isContentBlobDisabledError,
  isTransientPollError,
  isUnknownAllowProcessingError,
  listValue,
  numberValue,
  waitWithAbort,
  type ArkmePreparedUpload,
  type ArkmeUploadCompletion,
  type ArkmeUploadCompletionRecovery,
} from './shared.js'

export interface UploadLocalFileOptions {
  onProgress?: (progress: ArkmeFileProgress) => void
  expectedUserId?: number
  signal?: AbortSignal
  completionRecovery?: ArkmeUploadCompletionRecovery
  progressiveTarget?: import('../progressive-attachments.js').ProgressiveTarget
  now?: () => number
  partIdleTimeoutMs?: number
}

export async function uploadLocalFile(
  runtime: ServiceRuntime,
  filePath: string,
  metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 },
  options: UploadLocalFileOptions = {},
): Promise<ArkmeUploadedAsset> {
  if (runtime.config.richMediaSendEnabled === false) {
    throw new ArkmePluginError('rich-content-disabled', '文件上传已被插件配置关闭', false, 403)
  }
  const maxBytes = runtime.config.maxUploadBytes ?? 500 * 1024 * 1024
  const isImage = metadata.fileKind === 1 || metadata.mimeType.trim().toLowerCase().startsWith('image/')
  const effectiveMaxBytes = isImage ? Math.min(maxBytes, 50 * 1024 * 1024) : maxBytes
  if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > effectiveMaxBytes
    || !/^[a-f0-9]{64}$/.test(metadata.sha256) || metadata.fileName.trim() === '') {
    throw new ArkmePluginError('upload-metadata-invalid', '文件为空、过大或元数据无效', false, 400)
  }
  const session = await runtime.requireSession()
  if (options.expectedUserId !== undefined && session.userId !== options.expectedUserId) {
    throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
  }
  options.signal?.throwIfAborted()
  const progress = (phase: ArkmeFileProgress['phase'], sentBytes: number) =>
    options.onProgress?.({ phase, sentBytes, totalBytes: metadata.size })
  progress('preparing', 0)
  const uploadMode = metadata.size > 16 * 1024 * 1024 ? 2 : 1
  const pendingCompletion = options.completionRecovery?.read()
  let completionPersisted = pendingCompletion !== undefined
  const basePrepareBody = {
    ...(options.progressiveTarget === undefined ? {} : { progressive_media: options.progressiveTarget }),
    planned_size: metadata.size,
    file_hash: metadata.sha256,
    mime_type: metadata.mimeType || 'application/octet-stream',
    file_kind: metadata.fileKind,
    upload_mode: uploadMode,
    display_name: metadata.fileName,
  }
  let prepared: ArkmePreparedUpload | undefined
  let usedContentBlob = false
  if (pendingCompletion === undefined) {
    try {
      prepared = await runtime.authenticatedPost<ArkmePreparedUpload>(
        '/api/v1/files/prepare-upload',
        { ...basePrepareBody, storage_scheme: 'c_blob_v1' },
        session,
        options.signal,
      )
      usedContentBlob = true
    } catch (error) {
      if (!isContentBlobDisabledError(error)) throw error
      // Fallback once without storage_scheme when jotmo-files content-blob is disabled in this environment.
      usedContentBlob = false
      prepared = await runtime.authenticatedPost<ArkmePreparedUpload>(
        '/api/v1/files/prepare-upload',
        basePrepareBody,
        session,
        options.signal,
      )
    }
  }
  const uploadSessionUid = pendingCompletion?.upload_session_uid ?? stringValue(prepared?.upload_session_uid).trim()
  if (uploadSessionUid === '') throw new ArkmePluginError('upload-prepare-invalid', '上传准备响应无效', true, 502)
  const uploadStartedAt = Date.now()
  let uploadPhase = pendingCompletion === undefined ? 'storage' : 'completing'
  let enteredProcessing = false
  try {
    let storageETag = pendingCompletion?.storage_etag ?? ''
    const completedParts: Array<{ part_number: number; etag: string }> = pendingCompletion?.multipart_parts ?? []
    if (pendingCompletion === undefined) {
      if (uploadMode === 1) {
        const uploadUrl = stringValue(prepared!.upload_url).trim()
        if (uploadUrl === '') throw new ArkmePluginError('upload-url-missing', '对象存储上传地址缺失', true, 502)
        const signal = options.signal
        const body = options.onProgress === undefined ? createReadStream(filePath) : Readable.from((async function* () {
          let sent = 0
          for await (const chunk of createReadStream(filePath)) {
            signal?.throwIfAborted()
            sent += (chunk as Buffer).length
            progress('uploading', sent)
            yield chunk
          }
        })())
        const response = await runtime.fetchImpl(uploadUrl, {
          method: 'PUT',
          headers: Object.fromEntries(Object.entries(objectValue(prepared!.upload_headers)).map(([key, value]) => [key, stringValue(value)])),
          body: body as never,
          duplex: 'half',
          redirect: 'error',
          ...(signal === undefined ? {} : { signal }),
        } as RequestInit)
        await response.body?.cancel().catch(() => undefined)
        if (!response.ok) throw new ArkmePluginError('upload-storage-failed', `对象存储上传失败（${String(response.status)}）`, true, 502)
        storageETag = response.headers.get('etag') ?? ''
      } else {
        const partSize = Math.trunc(numberValue(prepared!.multipart_part_size))
        const expectedPartCount = partSize > 0 ? Math.ceil(metadata.size / partSize) : 0
        const declaredPartCount = Math.trunc(numberValue(prepared!.multipart_part_count))
        if (partSize <= 0 || partSize > 64 * 1024 * 1024 || expectedPartCount <= 0 || expectedPartCount > 10_000
          || (declaredPartCount !== 0 && declaredPartCount !== expectedPartCount)) {
          throw new ArkmePluginError('upload-parts-missing', '分片上传参数缺失', true, 502)
        }
        type SignedPart = { uploadUrl: string; headers: Record<string, string>; allowUntil: number }
        const nowFn = options.now ?? Date.now
        const sessionAllowUntil = Math.trunc(numberValue(prepared!.allow_until))
        const partIdleTimeoutMs = options.partIdleTimeoutMs ?? Math.max(runtime.config.requestTimeoutMs ?? 30_000, 120_000)
        const signedParts = new Map<number, SignedPart>()
        const recordSignedParts = (rawParts: unknown): Set<number> => {
          const recorded = new Set<number>()
          for (const raw of listValue(rawParts)) {
            const part = objectValue(raw)
            const partNumber = Math.trunc(numberValue(part.part_number))
            const uploadUrl = stringValue(part.upload_url).trim()
            if (partNumber <= 0 || partNumber > expectedPartCount || uploadUrl === '') {
              throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
            }
            const headers = Object.fromEntries(Object.entries(objectValue(part.upload_headers)).map(([key, value]) => [key, stringValue(value)]))
            const allowUntil = Math.trunc(numberValue(part.allow_until))
            signedParts.set(partNumber, { uploadUrl, headers, allowUntil })
            recorded.add(partNumber)
          }
          return recorded
        }
        recordSignedParts(prepared!.multipart_parts)
        const assertSessionNotExpired = () => {
          if (sessionAllowUntil > 0 && nowFn() >= sessionAllowUntil) {
            throw new ArkmePluginError('upload-session-expired', '上传会话已过期，请重试', true, 410)
          }
        }
        const signParts = async (partNumbers: number[], activeSignal?: AbortSignal): Promise<void> => {
          if (partNumbers.length === 0) return
          assertSessionNotExpired()
          const activeSession = await runtime.requireSession()
          if (options.expectedUserId !== undefined && activeSession.userId !== options.expectedUserId) {
            throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传已取消', false, 409)
          }
          for (let index = 0; index < partNumbers.length; index += 200) {
            activeSignal?.throwIfAborted()
            assertSessionNotExpired()
            const batch = partNumbers.slice(index, index + 200)
            const signed = await runtime.authenticatedPost<Record<string, unknown>>(
              '/api/v1/files/multipart/parts/sign',
              { upload_session_uid: uploadSessionUid, part_numbers: batch },
              activeSession,
              activeSignal,
            )
            const refreshed = recordSignedParts(signed.parts)
            if (batch.some(partNumber => !refreshed.has(partNumber))) {
              throw new ArkmePluginError('upload-parts-missing', '分片上传签名缺失', true, 502)
            }
          }
        }
        const initialMissing: number[] = []
        for (let n = 1; n <= expectedPartCount; n++) {
          if (!signedParts.has(n)) initialMissing.push(n)
        }
        if (initialMissing.length > 0) {
          await signParts(initialMissing, options.signal)
        }
        if (signedParts.size !== expectedPartCount) {
          throw new ArkmePluginError('upload-parts-missing', '分片上传参数缺失', true, 502)
        }
        const partResults: Array<{ part_number: number; etag: string } | undefined> = new Array(expectedPartCount)
        let nextPartNumber = 1
        let uploadedBytes = 0
        const partAbort = new AbortController()
        const onOuterAbort = () => partAbort.abort(options.signal?.reason)
        if (options.signal?.aborted) partAbort.abort(options.signal.reason)
        else options.signal?.addEventListener('abort', onOuterAbort, { once: true })
        const handle = await openFile(filePath, 'r')
        try {
          const uploadOnePart = async (partNumber: number): Promise<void> => {
            const offset = (partNumber - 1) * partSize
            const length = Math.min(partSize, metadata.size - offset)
            if (length <= 0) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
            const buffer = Buffer.allocUnsafe(length)
            let bytesReadTotal = 0
            while (bytesReadTotal < length) {
              partAbort.signal.throwIfAborted()
              const read = await handle.read(buffer, bytesReadTotal, length - bytesReadTotal, offset + bytesReadTotal)
              if (read.bytesRead <= 0) throw new ArkmePluginError('upload-part-read-failed', '读取上传分片失败', true, 500)
              bytesReadTotal += read.bytesRead
            }
            let proactiveResigned = false
            let reactiveResigned = false
            while (true) {
              partAbort.signal.throwIfAborted()
              assertSessionNotExpired()
              let signed = signedParts.get(partNumber)
              if (signed === undefined) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
              if (!proactiveResigned && signed.allowUntil > 0 && nowFn() + 30_000 >= signed.allowUntil) {
                proactiveResigned = true
                await signParts([partNumber], partAbort.signal)
                signed = signedParts.get(partNumber)
                if (signed === undefined) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
              }
              const attemptAbort = new AbortController()
              const onPartAbort = () => attemptAbort.abort(partAbort.signal.reason)
              if (partAbort.signal.aborted) attemptAbort.abort(partAbort.signal.reason)
              else partAbort.signal.addEventListener('abort', onPartAbort, { once: true })
              let timedOut = false
              let idleTimer: ReturnType<typeof setTimeout> | undefined
              const resetIdleTimer = () => {
                if (idleTimer !== undefined) clearTimeout(idleTimer)
                idleTimer = setTimeout(() => {
                  timedOut = true
                  attemptAbort.abort(new ArkmePluginError('upload-part-timeout', '对象存储分片上传停滞超时，请重试', true, 504))
                }, partIdleTimeoutMs)
                idleTimer.unref?.()
              }
              resetIdleTimer()
              const chunkSize = 64 * 1024
              const partBody = Readable.from((async function* () {
                for (let pos = 0; pos < length; pos += chunkSize) {
                  attemptAbort.signal.throwIfAborted()
                  resetIdleTimer()
                  yield buffer.subarray(pos, Math.min(length, pos + chunkSize))
                }
                resetIdleTimer()
              })())
              const hasContentLength = Object.keys(signed.headers).some(k => k.toLowerCase() === 'content-length')
              const putHeaders = hasContentLength ? signed.headers : { ...signed.headers, 'content-length': String(length) }
              let response: Response
              try {
                response = await runtime.fetchImpl(signed.uploadUrl, {
                  method: 'PUT',
                  headers: putHeaders,
                  body: partBody as never,
                  duplex: 'half',
                  redirect: 'error',
                  signal: attemptAbort.signal,
                } as RequestInit)
                await response.body?.cancel().catch(() => undefined)
              } catch (error) {
                partBody.destroy()
                if (timedOut) {
                  throw new ArkmePluginError('upload-part-timeout', '对象存储分片上传停滞超时，请重试', true, 504)
                }
                throw error
              } finally {
                if (idleTimer !== undefined) clearTimeout(idleTimer)
                partAbort.signal.removeEventListener('abort', onPartAbort)
              }
              if (response.ok) {
                partResults[partNumber - 1] = { part_number: partNumber, etag: response.headers.get('etag') ?? '' }
                uploadedBytes += length
                progress('uploading', Math.min(metadata.size, uploadedBytes))
                return
              }
              if (response.status === 403 && !reactiveResigned) {
                assertSessionNotExpired()
                reactiveResigned = true
                await signParts([partNumber], partAbort.signal)
                continue
              }
              throw new ArkmePluginError('upload-storage-failed', `对象存储分片上传失败（${String(response.status)}）`, true, 502)
            }
          }
          const workerCount = Math.min(3, expectedPartCount)
          let hasFirstError = false
          let firstError: unknown
          const workers = Array.from({ length: workerCount }, async () => {
            try {
              while (true) {
                partAbort.signal.throwIfAborted()
                const current = nextPartNumber
                if (current > expectedPartCount) return
                nextPartNumber = current + 1
                await uploadOnePart(current)
              }
            } catch (error) {
              if (!hasFirstError) {
                hasFirstError = true
                firstError = error
              }
              if (!partAbort.signal.aborted) partAbort.abort(error)
              throw error
            }
          })
          const settled = await Promise.allSettled(workers)
          options.signal?.throwIfAborted()
          if (hasFirstError) throw firstError
          const rejected = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
          if (rejected !== undefined) {
            partAbort.abort(rejected.reason)
            throw rejected.reason
          }
        } finally {
          options.signal?.removeEventListener('abort', onOuterAbort)
          await handle.close()
        }
        for (const item of partResults) {
          if (item === undefined) throw new ArkmePluginError('upload-parts-missing', '分片上传结果不完整', true, 502)
          completedParts.push(item)
        }
      }
    }
    uploadPhase = 'completing'
    const completionSession = await runtime.requireSession()
    if (options.expectedUserId !== undefined && completionSession.userId !== options.expectedUserId) {
      throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传已取消', false, 409)
    }
    progress('completing', metadata.size)
    const completion: ArkmeUploadCompletion = {
      upload_session_uid: uploadSessionUid,
      uploaded_size: metadata.size,
      storage_etag: storageETag,
      multipart_parts: completedParts,
    }
    if (options.completionRecovery !== undefined && !completionPersisted) {
      await options.completionRecovery.save(completion)
      completionPersisted = true
    }
    const completeDeadline = Date.now() + (metadata.size > 100 * 1024 * 1024 ? 180_000 : 90_000)
    let sendAllowProcessing = usedContentBlob
    let consecutiveTransientErrors = 0
    let completed: Record<string, unknown>
    while (true) {
      options.signal?.throwIfAborted()
      try {
        completed = await runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/files/complete-upload',
          sendAllowProcessing ? { ...completion, allow_processing: true } : { ...completion },
          completionSession,
          options.signal,
        )
        consecutiveTransientErrors = 0
      } catch (error) {
        options.signal?.throwIfAborted()
        if (sendAllowProcessing && isUnknownAllowProcessingError(error)) {
          sendAllowProcessing = false
          continue
        }
        if (enteredProcessing && isTransientPollError(error) && consecutiveTransientErrors < 3) {
          const remainingMs = completeDeadline - Date.now()
          if (remainingMs > 0) {
            consecutiveTransientErrors += 1
            await waitWithAbort(Math.min(remainingMs, 1_000 * consecutiveTransientErrors), options.signal)
            continue
          }
        }
        throw error
      }
      const completionStatus = stringValue(completed.completion_status).trim().toLowerCase()
      if (completionStatus !== 'processing') break
      enteredProcessing = true
      const remainingMs = completeDeadline - Date.now()
      if (remainingMs <= 0) {
        throw new ArkmePluginError('upload-complete-timeout', '文件校验超时，请重试', true, 504)
      }
      const rawRetryMs = Math.trunc(numberValue(completed.retry_after_ms))
      const retryMs = Math.min(remainingMs, Math.max(250, Math.min(5_000, rawRetryMs > 0 ? rawRetryMs : 1_000)))
      await waitWithAbort(retryMs, options.signal)
    }
    const fileAssetUid = stringValue(completed.file_asset_uid).trim()
    if (fileAssetUid === '') throw new ArkmePluginError('upload-complete-invalid', '上传完成响应无效', true, 502)
    if (options.expectedUserId !== undefined
      && (await runtime.requireSession()).userId !== options.expectedUserId) {
      throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传结果已丢弃', false, 409)
    }
    progress('ready', metadata.size)
    return {
      fileAssetUid,
      fileName: metadata.fileName,
      mimeType: stringValue(completed.mime_type).trim() || metadata.mimeType,
      size: numberValue(completed.size) || metadata.size,
      fileKind: metadata.fileKind,
    }
  } catch (error) {
    // Raw fetch errors can contain signed URLs; retain only known transport/file codes.
    const safeCodes = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ENOENT', 'EACCES', 'EPERM', 'ABORT_ERR'])
    const causeCodes: string[] = []
    let cause: unknown = error
    for (let depth = 0; cause !== undefined && depth < 3; depth++) {
      const value = objectValue(cause)
      if (typeof value.code === 'string' && safeCodes.has(value.code)) causeCodes.push(value.code)
      cause = value.cause
    }
    console.warn('dsh-arkme: file_upload_failed', JSON.stringify({
      phase: uploadPhase,
      elapsedMillis: Date.now() - uploadStartedAt,
      cancelled: options.signal?.aborted === true,
      causeCodes,
      completionPersisted,
      enteredProcessing,
    }))
    if (!completionPersisted && !enteredProcessing) {
      await runtime.authenticatedPost('/api/v1/files/abort-upload', { upload_session_uid: uploadSessionUid }, session).catch(() => undefined)
    }
    throw error
  }
}

/**
 * Authoritative server-side CAS check via `POST /api/v1/files/abort-upload`: returns `{ released: true }`
 * ONLY when jotmo-record confirms the session was NOT accepted for completion and is terminally released
 * (status=3 aborted / status=4 expired with release ledger) or does not exist (`upload session is not found`).
 * Accepted/completed sessions or transient/conflict errors return `{ released: false }` so callers preserve recovery evidence.
 */
export async function releaseUploadSession(
  runtime: ServiceRuntime,
  uploadSessionUid: string,
  session: ArkmeSessionCredentials,
  signal?: AbortSignal,
): Promise<{ released: boolean }> {
  const normalizedUid = uploadSessionUid.trim()
  if (normalizedUid === '') return { released: false }
  try {
    const raw = await runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/files/abort-upload',
      { upload_session_uid: normalizedUid },
      session,
      signal,
    )
    const status = Number(raw.status)
    return { released: status === 3 || status === 4 }
  } catch (error) {
    if (error instanceof ArkmePluginError
      && (error.code === 'login-required' || error.code === 'login-expired' || error.httpStatus === 401)) {
      throw error
    }
    if (error instanceof ArkmePluginError
      && (error.code === 'arkme-code-40001' || error.httpStatus === 404)
      && /upload session is not found/iu.test(error.message)) {
      return { released: true }
    }
    return { released: false }
  }
}
