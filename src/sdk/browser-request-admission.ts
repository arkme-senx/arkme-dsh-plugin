// PARITY_SPEC: docs/feature-parity/desktop-directory-sync-resilience.md (跨端对齐必读：桌面端目录同步恢复与负面反馈剥离边界)
import { ArkmeRequestCoordinator } from '../request-coordinator.js'

const key = Symbol.for('arkme.browser-loopback-admission.v1')
const criticalOperations = new Set([
  'archives.set',
  'archives.records.archive',
  'archives.records.unarchive',
  'files.send',
  'files.send.tasks',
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
])
const imageOperations = new Set([
  'codex.image.read',
  'image.read',
  'team.app.image',
  'team.app.image-cache.batch',
  'team.codex.image',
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
    // while capping image/avatar reads at 2 so slow avatars in large groups cannot starve interactive RPCs (e.g. world.record.previews).
    laneLimits: { write: limit(2), 'interactive-read': limit(4), image: limit(2) },
    serviceLimits: { oss: limit(4) },
    defaultServiceLimit: limit(5),
  })
}

/** Keep four ordinary slots, reserve one for delivery/local-fast ops, and leave one for Harness SSE. */
export async function runArkmeBrowserRequest<T>(
  operation: string,
  signal: AbortSignal | undefined,
  work: (signal?: AbortSignal) => Promise<T>,
  options?: { readonly localFast?: boolean },
): Promise<T> {
  if (typeof window === 'undefined' || !['http:', 'https:'].includes(window.location?.protocol ?? '')) return await work(signal)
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
