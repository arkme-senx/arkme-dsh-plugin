import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac } from 'node:crypto'
import { EncryptedReferenceCodec } from '../encrypted-reference.js'
import { ArkoTimelineCacheStore } from '../arko-timeline-cache-store.js'
import type { ArkmeArkoInteractionQuery, ArkmeArkoInteractionPage, ArkmeArkoInteractionTarget, ArkmeArkoTimelineCache } from '../arko-timeline-contract.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'
import type { SourceService } from './source-service.js'
const invalid = () => new ArkmePluginError('arko-interaction-unavailable', '互动已不可查看，请刷新后重试', false, 404)
const prefix = 'arkme-arko-interaction-v1'
const idPattern = /^(?:[rc]:[a-f0-9]{24}|t:[a-f0-9]{64}|a:[0-9]{20})$/

export class ArkoTimelineService {
  private secret: Promise<string> | undefined
  private localSecret() { return this.secret ??= this.runtime.stateStore.uniqueCode().catch(error => { this.secret = undefined; throw error }) }
  private readonly codec: EncryptedReferenceCodec
  private readonly cache: ArkoTimelineCacheStore
  constructor(private readonly runtime: ServiceRuntime, _source?: SourceService) {
    this.codec = new EncryptedReferenceCodec(() => this.localSecret(), invalid)
    this.cache = new ArkoTimelineCacheStore(join(runtime.config.fileStateDirectory ?? join(homedir(), '.arkme'), 'arko-timeline'))
  }
  private scope(user: number) { return `${this.runtime.config.environment}:${user}` }
  private async check(scope: string) { if (this.scope((await this.runtime.requireSession()).userId) !== scope) throw invalid() }
  private async key(scope: string, id: string) { return createHmac('sha256', await this.localSecret()).update(`${scope}:${id}`).digest('hex') }
  private async open(ref: string, scope: string): Promise<string> {
    const value = await this.codec.open(prefix, ref)
    if (value.scope !== scope || typeof value.id !== 'string' || !idPattern.test(value.id)) throw invalid()
    return value.id
  }
  async arkoTimelineCache(scope: string, value?: ArkmeArkoTimelineCache) {
    const session = await this.runtime.requireSession(); if (this.scope(session.userId) !== scope) throw invalid()
    const result = await this.cache.access(scope, value); await this.check(scope); return result
  }
  async arkoInteractions(query: ArkmeArkoInteractionQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoInteractionPage> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession(), scope = this.scope(session.userId)
    if (query.limit !== undefined && (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 20)
      || query.afterMillis !== undefined && (!Number.isSafeInteger(query.afterMillis) || query.afterMillis < 0)
      || query.beforeMillis !== undefined && (!Number.isSafeInteger(query.beforeMillis) || query.beforeMillis <= 0)
      || query.knownRefs && (!Array.isArray(query.knownRefs) || query.knownRefs.length > 100)) throw invalid()
    const ids = query.knownRefs ? await Promise.all(query.knownRefs.map(ref => this.open(ref, scope))) : undefined
    if (ids && (query.cursor || query.afterMillis || query.beforeMillis)) throw invalid()
    // The unified /api/v1/arko/interactions/{query,details} backend endpoints were never deployed;
    // all clients converged on chat-thought/list + thought/replies/list. Short-circuit locally
    // without issuing 404 upstream HTTP requests while keeping Host/SDK/Tool contracts compatible.
    const removedKeys = ids ? await Promise.all(ids.map(id => this.key(scope, id))) : []
    await this.check(scope); signal?.throwIfAborted()
    return { accountScope: scope, items: [], removedKeys, hasMore: false }
  }
  async arkoInteractionOpen(ref: string, signal?: AbortSignal): Promise<ArkmeArkoInteractionTarget> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession(), scope = this.scope(session.userId)
    await this.open(ref, scope)
    await this.check(scope); signal?.throwIfAborted()
    throw invalid()
  }
}
