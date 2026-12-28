import { useEffect, useState } from 'react'
import {
  parseSpreadsheetBuffer,
  SPREADSHEET_MAX_INPUT_BYTES,
  SpreadsheetParseError,
  type ParsedSpreadsheet,
} from './spreadsheet-parser.js'
import {
  parseDocxBuffer,
  parsePptxBuffer,
  parseTextCodeBuffer,
  parseZipArchiveBuffer,
  RICH_MAX_INPUT_BYTES,
  RichPreviewError,
  SVG_MAX_INPUT_BYTES,
  TEXT_CODE_MAX_INPUT_BYTES,
  validatePdfBuffer,
  validateSvgBuffer,
  type ParsedDocxDocument,
  type ParsedPptxDocument,
  type ParsedTextCodeDocument,
  type ParsedZipArchive,
  type RichFilePreviewKind,
} from './rich-file-preview.js'

export const MARKDOWN_PREVIEW_MAX_BYTES = 2 * 1024 * 1024

export type LoadedRichPreview =
  | { readonly kind: 'pdf'; readonly bytes: Uint8Array }
  | { readonly kind: 'text-code'; readonly document: ParsedTextCodeDocument }
  | { readonly kind: 'docx'; readonly document: ParsedDocxDocument }
  | { readonly kind: 'pptx'; readonly document: ParsedPptxDocument }
  | { readonly kind: 'zip'; readonly archive: ParsedZipArchive }
  | { readonly kind: 'svg'; readonly bytes: Uint8Array }

export class InlinePreviewSizeError extends Error {
  readonly maxBytes: number
  readonly actualBytes: number | undefined

  constructor(message: string, maxBytes: number, actualBytes?: number) {
    super(message)
    this.name = 'InlinePreviewSizeError'
    this.maxBytes = maxBytes
    this.actualBytes = actualBytes
  }
}

export function richPreviewMaxInputBytes(kind: RichFilePreviewKind): number {
  if (kind === 'text-code') return TEXT_CODE_MAX_INPUT_BYTES
  if (kind === 'svg') return SVG_MAX_INPUT_BYTES
  return RICH_MAX_INPUT_BYTES
}

function sizeLimitMessage(maxBytes: number): string {
  const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)))
  return `文件超过 ${mb} MB 安全预览上限，请使用本机应用打开或另存为`
}

/**
 * Reads a fetch Response into an ArrayBuffer with a strict byte ceiling.
 * Rejects oversized Content-Length before consuming any body bytes, and cancels
 * the underlying ReadableStream immediately if streamed chunks exceed maxBytes.
 */
export async function readBoundedArrayBuffer(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  signal?.throwIfAborted()
  const rawLength = response.headers?.get?.('content-length')
  if (rawLength !== null && rawLength !== undefined && rawLength.trim() !== '') {
    const declared = Number(rawLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {})
      throw new InlinePreviewSizeError(sizeLimitMessage(maxBytes), maxBytes, declared)
    }
  }
  const body = response.body
  if (body !== null && body !== undefined && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {})
          signal.throwIfAborted()
        }
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new InlinePreviewSizeError(sizeLimitMessage(maxBytes), maxBytes, totalBytes)
        }
        chunks.push(value)
      }
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    } finally {
      reader.releaseLock?.()
    }
    signal?.throwIfAborted()
    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged.buffer
  }
  // Minimal mock Responses without body.getReader() still obey the hard ceiling.
  const buffer = await response.arrayBuffer()
  signal?.throwIfAborted()
  if (buffer.byteLength > maxBytes) {
    throw new InlinePreviewSizeError(sizeLimitMessage(maxBytes), maxBytes, buffer.byteLength)
  }
  return buffer
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  const buffer = await readBoundedArrayBuffer(response, maxBytes, signal)
  return new TextDecoder('utf-8').decode(buffer)
}

export interface InlineDocumentLoaderParams {
  fileIdentity: string | undefined
  url: string | undefined
  markdownFile: boolean
  inlineSpreadsheet: boolean
  inlineRich: boolean
  richKind: RichFilePreviewKind | undefined
  showContent: boolean
  openRequested: number
  fileName: string
  mimeType: string
}

export function useInlineDocumentLoader(params: InlineDocumentLoaderParams) {
  const {
    fileIdentity,
    url,
    markdownFile,
    inlineSpreadsheet,
    inlineRich,
    richKind,
    showContent,
    openRequested,
    fileName,
    mimeType,
  } = params
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  const [spreadsheet, setSpreadsheet] = useState<ParsedSpreadsheet>()
  const [spreadsheetError, setSpreadsheetError] = useState('')
  const [richPreview, setRichPreview] = useState<LoadedRichPreview>()
  const [richError, setRichError] = useState('')

  useEffect(() => {
    setError('')
    setSpreadsheet(undefined)
    setSpreadsheetError('')
    setRichPreview(undefined)
    setRichError('')
  }, [fileIdentity])

  useEffect(() => {
    setText(undefined)
    setError('')
    if (url === undefined || !markdownFile || !showContent) return
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new Error('文件预览失败')
      }
      const value = await readBoundedText(response, MARKDOWN_PREVIEW_MAX_BYTES, controller.signal)
      if (!controller.signal.aborted) setText(value)
    }).catch(reason => {
      if (controller.signal.aborted) return
      setError(reason instanceof InlinePreviewSizeError ? reason.message : '文件预览失败，请重试或另存为后打开')
    })
    return () => controller.abort()
  }, [url, markdownFile, showContent, openRequested])

  useEffect(() => {
    setSpreadsheet(undefined)
    setSpreadsheetError('')
    if (url === undefined || !inlineSpreadsheet || !showContent) return
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new Error('表格读取失败，请重试或使用本机应用打开')
      }
      const buffer = await readBoundedArrayBuffer(response, SPREADSHEET_MAX_INPUT_BYTES, controller.signal)
      controller.signal.throwIfAborted()
      const parsed = await parseSpreadsheetBuffer(buffer, fileName, mimeType, controller.signal)
      if (!controller.signal.aborted) setSpreadsheet(parsed)
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (reason instanceof SpreadsheetParseError || reason instanceof InlinePreviewSizeError) {
        setSpreadsheetError(reason.message)
      } else if (reason instanceof Error && reason.message) {
        setSpreadsheetError(reason.message)
      } else {
        setSpreadsheetError('表格预览失败，请重试或使用本机应用打开')
      }
    })
    return () => controller.abort()
  }, [url, inlineSpreadsheet, showContent, openRequested, fileName, mimeType])

  useEffect(() => {
    setRichPreview(undefined)
    setRichError('')
    if (url === undefined || !inlineRich || !showContent || richKind === undefined) return
    const controller = new AbortController()
    const maxBytes = richPreviewMaxInputBytes(richKind)
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new Error('文件读取失败，请重试或使用本机应用打开')
      }
      const buffer = await readBoundedArrayBuffer(response, maxBytes, controller.signal)
      controller.signal.throwIfAborted()
      let loaded: LoadedRichPreview
      if (richKind === 'pdf') {
        loaded = { kind: 'pdf', bytes: validatePdfBuffer(buffer) }
      } else if (richKind === 'text-code') {
        loaded = { kind: 'text-code', document: parseTextCodeBuffer(buffer, fileName, mimeType) }
      } else if (richKind === 'docx') {
        loaded = { kind: 'docx', document: await parseDocxBuffer(buffer, controller.signal) }
      } else if (richKind === 'pptx') {
        loaded = { kind: 'pptx', document: await parsePptxBuffer(buffer, controller.signal) }
      } else if (richKind === 'zip') {
        loaded = { kind: 'zip', archive: parseZipArchiveBuffer(buffer) }
      } else if (richKind === 'svg') {
        loaded = { kind: 'svg', bytes: validateSvgBuffer(buffer) }
      } else {
        throw new RichPreviewError('invalid-format', '暂不支持此格式的内嵌预览')
      }
      if (!controller.signal.aborted) setRichPreview(loaded)
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (reason instanceof RichPreviewError || reason instanceof InlinePreviewSizeError) {
        setRichError(reason.message)
      } else if (reason instanceof Error && reason.message) {
        setRichError(reason.message)
      } else {
        setRichError('文件预览失败，请重试或使用本机应用打开')
      }
    })
    return () => controller.abort()
  }, [url, inlineRich, richKind, showContent, openRequested, fileName, mimeType])

  return {
    text,
    error,
    setError,
    spreadsheet,
    spreadsheetError,
    setSpreadsheetError,
    richPreview,
    richError,
    setRichError,
  }
}
