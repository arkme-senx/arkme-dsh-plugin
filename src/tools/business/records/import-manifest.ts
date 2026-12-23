import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  openSafeWorkspaceFile,
  readFileHandleChunks,
  resolveVerifiedWorkspaceMimeType,
} from '../../../dsh-file-staging.js'
import { arkmePickedFileKind } from '../../../file-transfer-contract.js'
import {
  classifyRecordManifestUserReply,
  formatRecordManifestConfirmationQuestion,
  recordManifestError,
  validateImportBatchId,
  verifyRecordManifestPresentedPrompt,
  type RecordManifestAttachmentInspectLimits,
  type RecordManifestAttachmentSource,
  type RecordManifestImportCancelResult,
  type RecordManifestImportPreparedPlan,
  type RecordManifestImportRunResult,
  type RecordManifestImportStatus,
  type RecordManifestResolvedAttachment,
} from '../../../record-manifest-import-contract.js'
import { defineArkmeContextToolModule } from '../../contract/module.js'
import { withArkmeConfirmationContext } from '../../shared/conversational-confirmation.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'

interface ManifestToolArgs {
  action: 'prepare' | 'import' | 'status' | 'cancel'
  importBatchId: string
  manifestPath?: string
  targetSourceRef?: string
}

function parseManifestToolArgs(raw: unknown): ManifestToolArgs {
  const args = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  const action = args.action
  if (action !== 'prepare' && action !== 'import' && action !== 'status' && action !== 'cancel') {
    throw new TypeError('action 必须是 prepare、import、status 或 cancel')
  }
  const importBatchId = validateImportBatchId(args.import_batch_id)
  if (action === 'status' || action === 'cancel') {
    return { action, importBatchId }
  }
  if (typeof args.manifest_path !== 'string' || args.manifest_path.trim() === '') {
    throw new TypeError('prepare 与 import 操作必须提供工作区相对路径 manifest_path')
  }
  if (args.target_source_ref !== undefined && typeof args.target_source_ref !== 'string') {
    throw new TypeError('target_source_ref 必须是字符串')
  }
  const targetSourceRef = typeof args.target_source_ref === 'string' && args.target_source_ref.trim() !== ''
    ? args.target_source_ref.trim()
    : undefined
  return {
    action,
    importBatchId,
    manifestPath: args.manifest_path,
    ...(targetSourceRef === undefined ? {} : { targetSourceRef }),
  }
}

function formatPreparedPlanSummary(plan: RecordManifestImportPreparedPlan): string {
  return taggedJSON('Arkme 批量导入预检结果', {
    import_batch_id: plan.importBatchId,
    manifest_label: plan.manifestLabel,
    manifest_sha256: plan.manifestSha256,
    manifest_bytes: plan.manifestBytes,
    ready: plan.ready,
    already_complete: plan.ready && plan.pendingImportCount === 0 && plan.uncertainCount === 0,
    total_items: plan.totalItems,
    pending_import_count: plan.pendingImportCount,
    already_synced_count: plan.alreadySyncedCount,
    uncertain_count: plan.uncertainCount,
    conflict_count: plan.conflictCount,
    invalid_count: plan.invalidCount,
    markdown_item_count: plan.markdownItemCount,
    ...(plan.uniqueAttachmentCount === undefined ? {} : {
      attachment_ref_count: plan.attachmentRefCount,
      unique_attachment_count: plan.uniqueAttachmentCount,
      unique_attachment_bytes: plan.uniqueAttachmentBytes,
      pending_upload_bytes: plan.pendingUploadBytes,
    }),
    targets: plan.targets.map(target => ({
      kind: target.kind,
      display_name: target.displayName,
      item_count: target.itemCount,
    })),
    ...(Object.keys(plan.errorCodeCounts).length === 0 ? {} : { error_code_counts: plan.errorCodeCounts }),
    ...(plan.errorSamples.length === 0 ? {} : {
      error_samples: plan.errorSamples.map(sample => ({
        ...(sample.line === undefined ? {} : { line: sample.line }),
        ...(sample.itemKey === undefined ? {} : { item_key: sample.itemKey }),
        code: sample.code,
      })),
    }),
  })
}

function formatRunSummary(result: RecordManifestImportRunResult): string {
  return taggedJSON('Arkme 批量导入结果', {
    import_batch_id: result.importBatchId,
    manifest_sha256: result.manifestSha256,
    status: result.status,
    total_items: result.totalItems,
    counts: {
      synced: result.counts.synced,
      already_synced: result.counts.alreadySynced,
      failed: result.counts.failed,
      conflict: result.counts.conflict,
      uncertain: result.counts.uncertain,
      pending: result.counts.pending,
      cancelled: result.counts.cancelled,
    },
    ...(result.stopped === undefined ? {} : { stopped: result.stopped }),
    ...(Object.keys(result.errorCodeCounts).length === 0 ? {} : { error_code_counts: result.errorCodeCounts }),
    ...(result.errorSamples.length === 0 ? {} : {
      error_samples: result.errorSamples.map(sample => ({
        ...(sample.line === undefined ? {} : { line: sample.line }),
        ...(sample.itemKey === undefined ? {} : { item_key: sample.itemKey }),
        code: sample.code,
      })),
    }),
  })
}

function formatStatusSummary(status: RecordManifestImportStatus): string {
  return taggedJSON('Arkme 批量导入状态', {
    import_batch_id: status.importBatchId,
    found: status.found,
    active: status.active,
    ...(status.status === undefined ? {} : { status: status.status }),
    ...(status.manifestSha256 === undefined ? {} : { manifest_sha256: status.manifestSha256 }),
    ...(status.totalItems === undefined ? {} : { total_items: status.totalItems }),
    ...(status.updatedAtMillis === undefined ? {} : { updated_at_millis: status.updatedAtMillis }),
    ...(status.counts === undefined ? {} : {
      counts: {
        synced: status.counts.synced,
        already_synced: status.counts.alreadySynced,
        failed: status.counts.failed,
        conflict: status.counts.conflict,
        uncertain: status.counts.uncertain,
        pending: status.counts.pending,
        cancelled: status.counts.cancelled,
      },
    }),
    ...(status.errorCodeCounts === undefined || Object.keys(status.errorCodeCounts).length === 0
      ? {}
      : { error_code_counts: status.errorCodeCounts }),
    ...(status.errorSamples === undefined || status.errorSamples.length === 0
      ? {}
      : {
          error_samples: status.errorSamples.map(sample => ({
            ...(sample.line === undefined ? {} : { line: sample.line }),
            ...(sample.itemKey === undefined ? {} : { item_key: sample.itemKey }),
            code: sample.code,
          })),
        }),
  })
}

function formatCancelSummary(result: RecordManifestImportCancelResult): string {
  return taggedJSON('Arkme 批量导入取消结果', {
    import_batch_id: result.importBatchId,
    found: result.found,
    cancelled_active_run: result.cancelledActiveRun,
    ...(result.status === undefined ? {} : { status: result.status }),
    ...(result.counts === undefined ? {} : {
      counts: {
        synced: result.counts.synced,
        already_synced: result.counts.alreadySynced,
        failed: result.counts.failed,
        conflict: result.counts.conflict,
        uncertain: result.counts.uncertain,
        pending: result.counts.pending,
        cancelled: result.counts.cancelled,
      },
    }),
  })
}

async function verifyWorkspaceManifestUnchanged(
  agent: Agent,
  manifestPath: string,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<void> {
  const opened = await openSafeWorkspaceFile(agent, manifestPath, signal)
  try {
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of readFileHandleChunks(opened.handle, opened.normalizedPath, signal)) {
      hash.update(chunk)
      bytes += chunk.byteLength
    }
    if (bytes !== opened.size) {
      throw recordManifestError('record-manifest-toctou-mismatch', '清单文件在确认后发生变化，请重新执行 prepare 预检并确认', false, 409)
    }
    await opened.verifyStillContained(signal)
    if (hash.digest('hex') !== expectedSha256) {
      throw recordManifestError('record-manifest-toctou-mismatch', '清单文件内容在预检后已被修改，已中止导入，请重新执行 prepare 预检并确认', false, 409)
    }
  } finally {
    await opened.close().catch(() => {})
  }
}

const HEAD_SNIFF_BYTES = 4096
const MAX_SAFE_SVG_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_UPLOAD_BYTES = 500 * 1024 * 1024
const DEFAULT_MAX_IMAGE_BYTES = 50 * 1024 * 1024
const RASTER_IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.heif', '.avif', '.tif', '.tiff',
])

function createWorkspaceAttachmentSource(agent: Agent): RecordManifestAttachmentSource {
  return {
    async inspect(
      relativePath: string,
      signal?: AbortSignal,
      limits?: RecordManifestAttachmentInspectLimits,
    ): Promise<RecordManifestResolvedAttachment> {
      const opened = await openSafeWorkspaceFile(agent, relativePath, signal)
      try {
        if (opened.size <= 0) {
          throw recordManifestError('record-manifest-attachment-empty', `附件为空文件：${opened.fileName}`)
        }
        const maxUploadBytes = Math.max(1, Math.trunc(limits?.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES))
        const maxImageBytes = Math.min(maxUploadBytes, Math.max(1, Math.trunc(limits?.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES)))
        const ext = extname(opened.fileName).toLowerCase()
        const isSvg = ext === '.svg'
        const preliminaryIsImage = RASTER_IMAGE_EXTENSIONS.has(ext)
        const initialCap = isSvg
          ? Math.min(maxImageBytes, MAX_SAFE_SVG_BYTES)
          : preliminaryIsImage ? maxImageBytes : maxUploadBytes
        if (opened.size > initialCap) {
          if (isSvg && opened.size > MAX_SAFE_SVG_BYTES && opened.size <= maxImageBytes) {
            throw recordManifestError('file-stage-unsafe-svg', `SVG 文件过大或无法安全校验：${opened.fileName}`)
          }
          throw recordManifestError('record-manifest-attachment-too-large', `附件超出大小上限：${opened.fileName}`)
        }

        const hash = createHash('sha256')
        const headChunks: Uint8Array[] = []
        let headBytes = 0
        let earlyHeadImageChecked = false
        const svgChunks: Uint8Array[] = []
        let totalBytes = 0
        for await (const chunk of readFileHandleChunks(opened.handle, opened.normalizedPath, signal)) {
          hash.update(chunk)
          totalBytes += chunk.byteLength
          if (totalBytes > initialCap) {
            if (isSvg && totalBytes > MAX_SAFE_SVG_BYTES && totalBytes <= maxImageBytes) {
              throw recordManifestError('file-stage-unsafe-svg', `SVG 文件过大或无法安全校验：${opened.fileName}`)
            }
            throw recordManifestError('record-manifest-attachment-too-large', `附件超出大小上限：${opened.fileName}`)
          }
          if (totalBytes > opened.size) {
            throw recordManifestError('record-manifest-attachment-changed', `附件在预检读取期间发生变化：${opened.fileName}`, false, 409)
          }
          if (headBytes < HEAD_SNIFF_BYTES) {
            const slice = chunk.subarray(0, Math.min(chunk.byteLength, HEAD_SNIFF_BYTES - headBytes))
            headChunks.push(Uint8Array.from(slice))
            headBytes += slice.byteLength
          }
          // R2-005/R2-006: Once the bounded header is read for a file larger than maxImageBytes without an
          // image extension, sniff its actual MIME immediately so oversized extensionless/.bin images fail fast
          // without streaming & hashing the entire file.
          if (!earlyHeadImageChecked && !isSvg && !preliminaryIsImage && opened.size > maxImageBytes
            && headBytes >= Math.min(HEAD_SNIFF_BYTES, opened.size)) {
            earlyHeadImageChecked = true
            const earlyHead = headChunks.length === 1 ? headChunks[0]! : new Uint8Array(Buffer.concat(headChunks))
            const { mimeType: earlyMime } = resolveVerifiedWorkspaceMimeType(earlyHead, opened.fileName)
            const earlyKind = arkmePickedFileKind(earlyMime, opened.fileName)
            if (earlyKind === 1 || earlyMime.trim().toLowerCase().startsWith('image/')) {
              throw recordManifestError('record-manifest-attachment-too-large', `图片附件超出大小上限：${opened.fileName}`)
            }
          }
          if (isSvg) {
            svgChunks.push(Uint8Array.from(chunk))
          }
        }
        if (totalBytes !== opened.size) {
          throw recordManifestError('record-manifest-attachment-changed', `附件在预检读取期间发生变化：${opened.fileName}`, false, 409)
        }
        await opened.verifyStillContained(signal)
        if (totalBytes <= 0) {
          throw recordManifestError('record-manifest-attachment-empty', `附件为空文件：${opened.fileName}`)
        }
        const head = headChunks.length === 1 ? headChunks[0]! : new Uint8Array(Buffer.concat(headChunks))
        const fullSvgBytes = isSvg
          ? (svgChunks.length === 1 ? svgChunks[0]! : new Uint8Array(Buffer.concat(svgChunks)))
          : undefined
        const { mimeType } = resolveVerifiedWorkspaceMimeType(head, opened.fileName, fullSvgBytes)
        const fileKind = arkmePickedFileKind(mimeType, opened.fileName)
        const verifiedIsImage = fileKind === 1 || mimeType.trim().toLowerCase().startsWith('image/')
        if (verifiedIsImage && totalBytes > maxImageBytes) {
          throw recordManifestError('record-manifest-attachment-too-large', `图片附件超出大小上限：${opened.fileName}`)
        }
        return {
          relativePath: opened.normalizedPath,
          fileName: opened.fileName,
          mimeType,
          size: totalBytes,
          sha256: hash.digest('hex'),
          fileKind,
        }
      } finally {
        await opened.close().catch(() => {})
      }
    },

    async withVerifiedUploadFile<T>(
      attachment: RecordManifestResolvedAttachment,
      run: (filePath: string) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      const opened = await openSafeWorkspaceFile(agent, attachment.relativePath, signal)
      let tempDir: string | undefined
      let outHandle: Awaited<ReturnType<typeof open>> | undefined
      try {
        signal?.throwIfAborted()
        tempDir = await mkdtemp(join(tmpdir(), 'arkme-manifest-upload-'))
        const tempFilePath = join(tempDir, `${randomUUID()}.bin`)
        outHandle = await open(tempFilePath, 'wx', 0o600)
        const hash = createHash('sha256')
        let totalBytes = 0
        for await (const chunk of readFileHandleChunks(opened.handle, opened.normalizedPath, signal)) {
          signal?.throwIfAborted()
          totalBytes += chunk.byteLength
          if (totalBytes > attachment.size) {
            throw recordManifestError('record-manifest-attachment-changed', `附件在确认后被修改，已中止上传：${attachment.fileName}`, false, 409)
          }
          hash.update(chunk)
          let written = 0
          while (written < chunk.byteLength) {
            signal?.throwIfAborted()
            const res = await outHandle.write(chunk, written, chunk.byteLength - written)
            written += res.bytesWritten
          }
        }
        await outHandle.close()
        outHandle = undefined
        await opened.verifyStillContained(signal)
        if (totalBytes !== attachment.size || hash.digest('hex') !== attachment.sha256) {
          throw recordManifestError('record-manifest-attachment-changed', `附件内容在确认后发生变化，已中止上传：${attachment.fileName}`, false, 409)
        }
        await opened.close().catch(() => {})
        return await run(tempFilePath)
      } finally {
        if (outHandle !== undefined) await outHandle.close().catch(() => {})
        await opened.close().catch(() => {})
        if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}

export const recordManifestImportToolModule = defineArkmeContextToolModule({
  meta: {
    id: 'business.records.import-manifest.v1',
    toolName: 'arkme_records_import_manifest',
    kind: 'business',
    phase: 'host',
    effect: 'write',
    grant: 'explicit-user-write',
    profiles: ['business', 'hybrid'],
  },
  create: (_ctx, ports) => withArkmeConfirmationContext<RecordManifestImportPreparedPlan>(defineTool({
    name: 'arkme_records_import_manifest',
    description: 'Deterministically bulk-import records (plain text or Markdown with historical send_at timestamps and optional workspace media attachments <=9 per record) into the signed-in user\'s Arkme default category or topics from a workspace-relative JSONL manifest file, without passing diary contents through LLM tokens. Each JSONL line is an object: {"item_key":"unique-id","send_at":1735689600000,"text":"...","title":"optional","text_format":"plain|markdown","target_source_ref":"optional-source-ref","attachments":["relative/path.jpg"]}. Workflow: (1) generate the JSONL manifest inside the current workspace; (2) call action="prepare" to stream-validate, inspect & freeze attachment SHA-256/MIME/storage quota, check topic targets and checkpoint conflicts, and freeze manifest SHA-256—when confirmation_required is returned, output its exact question verbatim as a standalone reply with no extra surrounding text and end the turn; (3) after explicit human confirmation, call action="import" with the exact same import_batch_id, manifest_path, and target_source_ref. Deterministic UUIDv5 record_uid, SHA-256 deduplicated uploads (<=3 concurrent), and durable checkpoints make resuming the same import_batch_id idempotent with zero duplicate records or uploads; modifying an item_key\'s content or attachments raises a conflict instead of silently overwriting. Use action="status" or action="cancel" with import_batch_id to inspect or gracefully stop an import. Never reads absolute paths, "..", symlinks, or credential files, and never echoes diary text or host paths.',
    parameters: {
      action: {
        type: 'string',
        enum: ['prepare', 'import', 'status', 'cancel'],
        required: true,
        description: 'prepare: read-only streaming validation & confirmation prep; import: execute confirmed frozen plan; status: inspect batch progress; cancel: stop dispatching new writes and wait for in-flight writes to settle.',
      },
      import_batch_id: {
        type: 'string',
        required: true,
        description: 'Stable batch ID (1-128 chars, [A-Za-z0-9._:-], starting with alphanumeric) used for deterministic UUIDv5 idempotency and resume.',
      },
      manifest_path: {
        type: 'string',
        description: 'Required for prepare/import: relative path to the UTF-8 JSONL manifest file inside the current Agent workspace (no .., absolute paths, or symlinks).',
      },
      target_source_ref: {
        type: 'string',
        description: 'Optional default target source_ref from arkme_sources_list (topic or default_category/send_to_self) for lines that omit target_source_ref. Omit to import into default uncategorized category.',
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      exec.signal?.throwIfAborted()
      const parsed = parseManifestToolArgs(args)
      if (parsed.action === 'status') {
        return formatStatusSummary(await ports.recordManifestImportStatus(parsed.importBatchId, exec.signal))
      }
      if (parsed.action === 'cancel') {
        return formatCancelSummary(await ports.cancelRecordManifestImport(parsed.importBatchId, exec.signal))
      }
      throw new Error('批量导入清单必须经过 Host 自然语言确认')
    },
  }), {
    confirmationRequest: args => {
      const parsed = parseManifestToolArgs(args)
      return {
        arguments: {
          import_batch_id: parsed.importBatchId,
          manifest_path: parsed.manifestPath,
          ...(parsed.targetSourceRef === undefined ? {} : { target_source_ref: parsed.targetSourceRef }),
        },
        forcePrepare: parsed.action === 'prepare',
      }
    },
    prepare: async (args, exec): Promise<RecordManifestImportPreparedPlan> => {
      exec.signal?.throwIfAborted()
      if (exec.agent === undefined) {
        throw new Error('该 Arkme 操作必须在一个真实 DSH Agent 会话中执行')
      }
      const parsed = parseManifestToolArgs(args)
      if (parsed.manifestPath === undefined) {
        throw new TypeError('prepare 与 import 操作必须提供工作区相对路径 manifest_path')
      }
      const agent = exec.agent as Agent
      const attachmentSource = createWorkspaceAttachmentSource(agent)
      const opened = await openSafeWorkspaceFile(agent, parsed.manifestPath, exec.signal)
      try {
        return await ports.prepareRecordManifestImportFromStream({
          importBatchId: parsed.importBatchId,
          stream: readFileHandleChunks(opened.handle, opened.normalizedPath, exec.signal),
          expectedBytes: opened.size,
          manifestLabel: opened.normalizedPath,
          ...(parsed.targetSourceRef === undefined ? {} : { defaultTargetSourceRef: parsed.targetSourceRef }),
          attachmentSource,
          verifySourceAfterRead: verifySignal => opened.verifyStillContained(verifySignal),
          ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        })
      } finally {
        await opened.close().catch(() => {})
      }
    },
    question: (_args, prepared) => {
      if (!prepared.ready) return undefined
      if (prepared.pendingImportCount + prepared.uncertainCount === 0) return undefined
      return formatRecordManifestConfirmationQuestion(prepared)
    },
    verifyPresentedPrompt: (assistantTexts, prepared) => verifyRecordManifestPresentedPrompt(assistantTexts, prepared),
    verifyUserReply: messages => classifyRecordManifestUserReply(messages),
    onDiscard: async prepared => {
      await ports.discardRecordManifestImportPlan(prepared.expectedUserId, prepared.planRef)
    },
    execute: async (args, exec, prepared) => {
      exec.signal?.throwIfAborted()
      const parsed = parseManifestToolArgs(args)
      if (parsed.action === 'prepare') {
        await ports.discardRecordManifestImportPlan(prepared.expectedUserId, prepared.planRef).catch(() => {})
        return formatPreparedPlanSummary(prepared)
      }
      if (!prepared.ready) {
        await ports.discardRecordManifestImportPlan(prepared.expectedUserId, prepared.planRef).catch(() => {})
        throw recordManifestError(
          prepared.conflictCount > 0 ? 'record-manifest-item-conflict' : 'record-manifest-not-ready',
          `清单预检未通过（无效 ${String(prepared.invalidCount)} 条，冲突 ${String(prepared.conflictCount)} 条），请先修正清单后重新 prepare`,
          false,
          409,
        )
      }
      if (exec.agent === undefined || parsed.manifestPath === undefined) {
        throw new Error('该 Arkme 操作必须在一个真实 DSH Agent 会话中执行')
      }
      const agent = exec.agent as Agent
      const attachmentSource = createWorkspaceAttachmentSource(agent)
      const manifestPath = parsed.manifestPath
      const result = await ports.runPreparedRecordManifestImport({
        planRef: prepared.planRef,
        expectedUserId: prepared.expectedUserId,
        attachmentSource,
        verifyBeforeRun: (expectedSha256, verifySignal) =>
          verifyWorkspaceManifestUnchanged(agent, manifestPath, expectedSha256, verifySignal),
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
      })
      return formatRunSummary(result)
    },
  }),
})
