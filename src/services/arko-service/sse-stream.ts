import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeArkoAskResult, ArkmeArkoProfile, ArkmeArkoRunProjection } from '../../types.js'
import { ArkmePluginError, joinUrl, objectValue, stringValue } from '../service.js'
import {
  ARKO_COMPLETED_STATUS,
  ARKO_STREAM_TIMEOUT_STATUS,
  arkoCreatedRecordUids,
  arkoProfileFromData,
  seedArkoProfileAvatarHint,
  type ArkoImagePorts,
  arkoRunProjectionFromData,
  arkoStreamFrame,
  booleanValue,
  optionalRecord,
  type ArkoServiceHost,
} from './shared.js'

/** Strict 4 MiB UTF-8 byte ceiling per SSE line / event payload (aligned with managed-ai/transport.ts). */
export const ARKO_MAX_SSE_LINE_BYTES = 4 << 20

function joinUrlWithQuery(baseUrl: string, path: string, query: Record<string, string | number>): string {
  const url = new URL(joinUrl(baseUrl, path))
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
  return url.toString()
}

function concatBytes(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export async function authenticatedIntelligentSseEvents(
  host: ArkoServiceHost,
  path: string,
  query: Record<string, string | number>,
  waitMillis: number,
  initialSession?: ArkmeSessionCredentials,
  signal?: AbortSignal,
): Promise<{ events: string[]; timedOut: boolean }> {
  let session = initialSession ?? await host.runtime.requireSession()
  try {
    return await readIntelligentSseEvents(host, path, query, session.accessToken, waitMillis, signal)
  } catch (error) {
    if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
      throw error
    }
    session = await host.runtime.refreshAccessToken(session)
    return await readIntelligentSseEvents(host, path, query, session.accessToken, waitMillis, signal)
  }
}

export async function readIntelligentSseEvents(
  host: ArkoServiceHost,
  path: string,
  query: Record<string, string | number>,
  bearer: string | undefined,
  waitMillis: number,
  signal?: AbortSignal,
): Promise<{ events: string[]; timedOut: boolean }> {
  const events: string[] = []
  const dataLines: string[] = []
  const decoder = new TextDecoder('utf-8')
  const lineChunks: Uint8Array[] = []
  let lineBytes = 0
  let dataBytes = 0
  let timedOut = false
  const controller = new AbortController()
  const abort = (): void => controller.abort(signal?.reason)
  if (signal?.aborted === true) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, Math.max(1, waitMillis))

  const flushEvent = (): void => {
    if (dataLines.length === 0) return
    events.push(dataLines.join('\n'))
    dataLines.length = 0
    dataBytes = 0
  }

  const processLine = (rawLineBytes: Uint8Array): void => {
    const trimmed = rawLineBytes.byteLength > 0 && rawLineBytes[rawLineBytes.byteLength - 1] === 0x0d
      ? rawLineBytes.subarray(0, rawLineBytes.byteLength - 1)
      : rawLineBytes
    const line = decoder.decode(trimmed)
    if (line === '') {
      flushEvent()
      return
    }
    if (!line.startsWith('data:')) return
    const value = line.slice(5).trimStart()
    const separatorBytes = dataLines.length === 0 ? 0 : 1
    const valueBytes = Buffer.byteLength(value, 'utf8')
    if (valueBytes > ARKO_MAX_SSE_LINE_BYTES - dataBytes - separatorBytes) {
      controller.abort()
      throw new ArkmePluginError('arko-stream-too-large', 'Arko 流响应超出大小上限', false, 502)
    }
    dataLines.push(value)
    dataBytes += separatorBytes + valueBytes
  }

  const appendLineBytes = (slice: Uint8Array): void => {
    if (slice.byteLength === 0) return
    if (slice.byteLength > ARKO_MAX_SSE_LINE_BYTES - lineBytes) {
      controller.abort()
      throw new ArkmePluginError('arko-stream-too-large', 'Arko 流响应超出大小上限', false, 502)
    }
    lineChunks.push(slice)
    lineBytes += slice.byteLength
  }

  const pushChunk = (chunk: Uint8Array): void => {
    let start = 0
    while (start < chunk.byteLength) {
      const newlineIndex = chunk.indexOf(0x0a, start)
      if (newlineIndex < 0) {
        appendLineBytes(chunk.subarray(start))
        return
      }
      appendLineBytes(chunk.subarray(start, newlineIndex))
      const complete = lineChunks.length === 0 ? new Uint8Array(0) : concatBytes(lineChunks, lineBytes)
      lineChunks.length = 0
      lineBytes = 0
      processLine(complete)
      start = newlineIndex + 1
    }
  }

  try {
    const response = await host.runtime.fetchImpl(joinUrlWithQuery(host.runtime.config.intelligentBaseUrl, path, query), {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'Accept-Language': 'zh-CN',
        Usersource: '3',
        ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
      },
      signal: controller.signal,
    })
    if (signal?.aborted === true) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('arko-stream-cancelled', 'Arko 流已取消', false, 499)
    }
    if (controller.signal.aborted && timedOut) {
      await response.body?.cancel().catch(() => undefined)
      flushEvent()
      return { events, timedOut: true }
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError(
        `auth-http-${response.status}`,
        'Arkme 登录凭据已失效',
        false,
        response.status,
      )
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('arkme-http-error', `Arko 流返回 HTTP ${response.status}`, true, 502)
    }
    if (response.body === null) {
      throw new ArkmePluginError('arko-stream-empty', 'Arko 流响应为空', true, 502)
    }
    const reader = response.body.getReader()
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        pushChunk(next.value)
      }
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
    if (lineBytes > 0) {
      processLine(concatBytes(lineChunks, lineBytes))
      lineChunks.length = 0
      lineBytes = 0
    }
    flushEvent()
    return { events, timedOut: false }
  } catch (error) {
    if (error instanceof ArkmePluginError) throw error
    if ((error as Error).name === 'AbortError' && timedOut && signal?.aborted !== true) {
      flushEvent()
      return { events, timedOut: true }
    }
    if ((error as Error).name === 'AbortError') {
      throw new ArkmePluginError('arko-stream-cancelled', 'Arko 流已取消', false, 499, { cause: error })
    }
    throw new ArkmePluginError('arko-stream-network-error', '无法连接 Arko 流', true, 502, { cause: error })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

export function projectArkoStreamEvents(input: {
  sessionId: number
  userMsgId: number
  assistantMsgId: number
  runUid?: string
  initialStatus: string
  events: string[]
  timedOut: boolean
  userId?: number
  images?: ArkoImagePorts | undefined
}): ArkmeArkoAskResult {
  let text = ''
  let reasoning = ''
  let status = input.initialStatus
  let terminal = false
  let errorMessage: string | undefined
  let profile: ArkmeArkoProfile | undefined
  let run: ArkmeArkoRunProjection | undefined
  let createdRecordUids: string[] = []
  for (const rawEvent of input.events) {
    const frame = arkoStreamFrame(rawEvent)
    if (frame === undefined) {
      text += rawEvent
      continue
    }
    const mid = objectValue(frame.mid)
    if (Object.keys(mid).length > 0) {
      text += stringValue(mid.content)
      reasoning += stringValue(mid.reason_content)
    }
    const tail = objectValue(frame.tail)
    if (Object.keys(tail).length > 0) {
      terminal = true
      const tailRun = arkoRunProjectionFromData(tail)
      if (tailRun !== undefined) {
        run = tailRun
        status = tailRun.status
      } else if (booleanValue(tail.error) || stringValue(tail.status).trim() === 'error') {
        status = 'failed'
      } else {
        status = ARKO_COMPLETED_STATUS
      }
      createdRecordUids = arkoCreatedRecordUids(tail.created_record_uids)
      const nextProfile = optionalRecord(tail.agent_profile)
      if (nextProfile !== undefined) {
        profile = arkoProfileFromData(nextProfile)
        if (input.userId !== undefined) {
          seedArkoProfileAvatarHint(input.images, input.userId, nextProfile, profile)
        }
      }
      if (booleanValue(tail.error) || stringValue(tail.status).trim() === 'error') {
        errorMessage = stringValue(tail.error_message).trim() || 'Arko 执行失败'
      }
    }
    const type = stringValue(frame.type ?? frame.event).trim()
    const payload = optionalRecord(frame.payload) ?? frame
    if (type === 'message.delta') text += stringValue(payload.text ?? payload.content)
    else if (type === 'message.final') {
      const finalText = stringValue(payload.text ?? payload.content)
      if (finalText !== '') text = finalText
    } else if (type === 'thinking.delta') {
      reasoning += stringValue(payload.text ?? payload.content)
    } else if (type === 'done') {
      terminal = true
      const doneRun = arkoRunProjectionFromData(payload)
      if (doneRun !== undefined) {
        run = doneRun
        status = doneRun.status
      } else status = ARKO_COMPLETED_STATUS
      createdRecordUids = arkoCreatedRecordUids(payload.created_record_uids)
      const nextProfile = optionalRecord(payload.agent_profile)
      if (nextProfile !== undefined) {
        profile = arkoProfileFromData(nextProfile)
        if (input.userId !== undefined) {
          seedArkoProfileAvatarHint(input.images, input.userId, nextProfile, profile)
        }
      }
    } else if (type === 'error') {
      terminal = true
      status = 'failed'
      errorMessage = stringValue(payload.message ?? payload.errorMessage).trim() || 'Arko 执行失败'
    }
  }
  if (!terminal && input.timedOut) status = ARKO_STREAM_TIMEOUT_STATUS
  return {
    sessionId: input.sessionId,
    userMsgId: input.userMsgId,
    assistantMsgId: input.assistantMsgId,
    ...(input.runUid === undefined ? {} : { runUid: input.runUid }),
    text,
    reasoning,
    status,
    terminal,
    timedOut: input.timedOut,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    createdRecordUids,
    ...(profile === undefined ? {} : { profile }),
    ...(run === undefined ? {} : { run }),
  }
}
