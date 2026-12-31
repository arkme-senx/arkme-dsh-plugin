// PARITY_SPEC: docs/feature-parity/desktop-directory-sync-resilience.md (跨端对齐必读：桌面端目录同步恢复与负面反馈剥离边界)
import { ArkmeRequestCoordinator } from '../request-coordinator.js'

const key = Symbol.for('arkme.browser-loopback-admission.v1')
const criticalOperations = new Set([
  'archives.set',
  'archives.records.archive',
  'archives.records.unarchive',
  'files.send',
  'files.send.tasks',
  'source.message-extension.extend',
  'source.send-text',
  'source.send-rich',
  'team.app.send',
  'team.app.send.enqueue',
  'team.app.send.retry-task',
  'team.app.send.tasks',
])
/** Local SQLite / in-memory Host operations that never perform remote I/O. */
const localFastOperations = new Set([
  'directory.preferences.read',
  'directory.preferences.set',
  'directory.preferences.migrate',
  'conversation.viewport.read',
  'conversation.viewport.write',
  'provider.instance',
  'emoji.recent.list',
  'emoji.recent.record',
  'recordings.cache.read',
  'recordings.cache.calendar',
  'recordings.cache.surface-state',
  'source.read-receipts.local-cache',
  'team.app.receipt-summaries.local-cache',
  'sources.self-target',
  'files.capabilities',
])
const imageOperations = new Set([
  'image.read',
  'media.asset.read',
  'team.app.image',
  'team.app.image-cache.batch',
  'team.app.media-thumb.batch',
  'world.image.read',
])
function limit(concurrency: number) {
  return { maxConcurrent: concurrency, maxQueued: 256, ratePerSecond: Number.MAX_SAFE_INTEGER, burst: Number.MAX_SAFE_INTEGER }
}
function pool() {
  return new ArkmeRequestCoordinator({
    maxConcurrent: 5,
    maxQueued: 256,
    // Keep 4 ordinary non-write slots under service 'oss' (reserving slot 5 for write and socket 6 for Harness SSE),
    // while capping image/avatar/media reads at 2 so slow images in large chats cannot starve interactive RPCs or sends.
    laneLimits: { write: limit(2), 'interactive-read': limit(4), image: limit(2) },
    serviceLimits: { oss: limit(4) },
    defaultServiceLimit: limit(5),
  })
}

export function isArkmeBrowserHttpOrigin(): boolean {
  return typeof window !== 'undefined' && ['http:', 'https:'].includes(window.location?.protocol ?? '')
}

/**
 * Reserve one shared media slot in the browser loopback coordinator so <img> tags
 * cannot bypass the 5-slot cap:
 * - `'image'` (default): gallery/thumbnail/preload images share the 2-slot `image` lane under `oss` (4).
 * - `'preview'`: explicit user-opened single previews use `interactive-read` under `oss` (4) so
 *   saturated background thumbnails cannot block an opened lightbox while still reserving slot 5 for sends/localFast.
 */
export async function runArkmeBrowserMediaSlot<T>(
  signal: AbortSignal | undefined,
  work: (signal?: AbortSignal) => Promise<T>,
  lane: 'image' | 'preview' = 'image',
): Promise<T> {
  return await runArkmeBrowserRequest(lane === 'preview' ? 'media.preview.read' : 'media.asset.read', signal, work)
}

/** Keep four ordinary slots, reserve one for delivery/local-fast ops, and leave one for Harness SSE. */
export async function runArkmeBrowserRequest<T>(
  operation: string,
  signal: AbortSignal | undefined,
  work: (signal?: AbortSignal) => Promise<T>,
  options?: { readonly localFast?: boolean },
): Promise<T> {
  if (!isArkmeBrowserHttpOrigin()) return await work(signal)
  let owner: Window = window
  try { while (owner.parent !== owner && owner.parent.location.origin === window.location.origin) owner = owner.parent }
  catch { /* Cross-origin embeds retain their own bounded budget. */ }
  // Same-origin Harness frames share transport slots, without retaining account data.
  const shared = owner as unknown as { [key: symbol]: ArkmeRequestCoordinator | undefined }
  const selected = shared[key] ??= pool()
  // Local priority lanes only: no request key, caching, replay or upstream pacing.
  const lane = options?.localFast === true || criticalOperations.has(operation) || localFastOperations.has(operation) || operation.startsWith('auth.')
    ? 'write'
    : imageOperations.has(operation)
      ? 'image'
      : 'interactive-read'
  const service = lane === 'write' ? 'other' : 'oss'
  return await selected.run({ scope: 'loopback', service, lane,
    ...(signal ? { signal } : {}), operation: async requestSignal => await work(requestSignal) })
}
