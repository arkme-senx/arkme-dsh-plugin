import { parentPort, workerData } from 'node:worker_threads'
import { UnifiedTimelineCache } from './unified-timeline-cache.js'
import type { TimelineCacheCommand } from './timeline-cache-port.js'

const store = new UnifiedTimelineCache(workerData.directory as string)
parentPort!.postMessage({ ready: true })
parentPort!.on('message', ({ id, command, sent }: { id: number; command: TimelineCacheCommand; sent?: number }) => {
  const started = sent === undefined ? undefined : Date.now()
  const timings = () => started === undefined || sent === undefined ? {} : { queue: started - sent, sqlite: Date.now() - started }
  try {
    let value: unknown
    switch (command.kind) {
      case 'sync': value = store.sync(command.command); break
      case 'reserve': value = store.reserve(); break
      case 'deny-scope': value = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
      case 'confirm-access': value = store.confirmAccess(command.scope, command.ticket); break
      case 'invalidate-all': store.invalidateAll(); break
      case 'read': value = store.read(command.scope, command.request, command.anchorId, command.latest); break
      case 'read-local': value = store.readLocal(command.scope, command.request, command.anchorId, command.latest, command.sync); break
      case 'refresh-hints': store.batchRefreshHints(command.items); break
      case 'write': {
        const access = { restored: false }
        const accepted = store.write(command.scope, command.request, command.page, command.options, access)
        const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
        value = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
        break
      }
      case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
      case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
      case 'close': store.close(); parentPort!.postMessage({ id }); parentPort!.close(); return
    }
    parentPort!.postMessage({ id, value, ...timings() })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const code = /^message-sync-[a-z-]+$/.test(message) ? message : undefined
    if (!code) console.warn('arkme: timeline storage command failed', { kind: command.kind, ...(command.kind === 'sync' ? { action: command.command.action } : {}), code: (error as { code?: string; errcode?: number })?.code, errcode: (error as { errcode?: number })?.errcode })
    parentPort!.postMessage({ id, failed: true, ...timings(), ...(code ? { code } : {}) })
  }
})
