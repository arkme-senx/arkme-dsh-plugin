import { LocationSearchService } from './location-search-service.js'
import { ConversationLocationService } from './conversation-location-service.js'
import type { LocationQuery } from '../location-search.js'
import { selfRoleSnapshotFromCloud } from '../self-role-sync-store.js'
import type { ProfileService } from './profile-service.js'
import { parseRecordingSearchItem } from '../recording-search-result.js'
import { resolveDshSearchOrigins } from '../dsh-search-origins.js'
import { recordOwnerId } from '../record-owner-id.js'
import { createHash, randomUUID } from 'node:crypto'
import type {
  ArkmeCachedQueryResult,
  ArkmeFileAssetDisplayItem,
  ArkmeImageSearchItem,
  ArkmeImageSearchResult,
  ArkmeRecordSearchResult,
  ArkmeRecordingSearchResult,
  ArkmeSearchAssetItem,
  ArkmeSearchHistoryResult,
  ArkmeSearchRecordItem,
  ArkmeSearchSceneKind,
  ArkmeSearchSourceAggregate,
} from '../types.js'
import { MediaService, type ArkmeChatMediaSource } from './media-service.js'
import { RecordService } from './record-service.js'
import { SourceService, type ArkmeSourceRefPayload } from './source-service.js'
import { ArkmePluginError, ServiceRuntime, clippedText, objectValue, stringValue } from './service.js'
import { ArkmePrivacyVisibilityService, arkmePrivacyLockedRecord, arkmePrivacyLockedTopic } from './privacy-visibility.js'
import { arkmeNormalizedHashTag } from '../hashtag.js'
import { arkmeSearchRecordLinks } from '../search-record-links.js'
import { arkmeMediaKind } from '../file-transfer-contract.js'
import { isBackendRouteUnavailable } from './service-error.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function booleanValue(value: unknown): boolean { return value === true }
function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

/** Scene hits retain the complete Record payload, including nonvisual attachments. */
function isSearchVisualMediaRef(value: unknown): boolean {
  const ref = objectValue(value)
  // Voice sources and author-only background sound are not gallery attachments.
  if ([3, 4].includes(numberValue(ref.content_file_role))) return false
  const name = stringValue(ref.file_name).trim()
  const mime = stringValue(ref.mime_type).trim().toLowerCase()
  const kind = arkmeMediaKind(mime, name)
  if (kind !== undefined) return kind === 'image' || kind === 'video'
  if (/\.[A-Za-z0-9]+$/u.test(name) || mime !== '' && mime !== 'application/octet-stream') return false
  // Keep metadata-free legacy candidates; absence of a type is not proof that
  // an otherwise authorized image disappeared. Explicit audio/files are known.
  return [0, 1, 3].includes(numberValue(ref.file_kind))
}

type SearchSourceFrame = { source: ArkmeSourceRefPayload; audienceKey: string; viewerUserId: number }

export class SearchService {
  private conversationLocations?: ConversationLocationService
  ownLocationSnapshot?: (recordUid: string, signal?: AbortSignal) => Promise<{ locationCapture?: import('../types.js').ArkmeRecordLocationCapture; locationLabel?: string }>
  localDshQuery?: () => unknown
  articleActionRef?: (raw: Record<string, unknown>, sourceRef: string, signal?: AbortSignal) => Promise<string>

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly record: RecordService,
    private readonly media: MediaService,
    private readonly source?: SourceService,
    private readonly privacy = new ArkmePrivacyVisibilityService(runtime),
    private readonly profile?: ProfileService,
  ) {}

  clearAccountState(): void {
    this.conversationLocations?.clearAccountState()
  }

  async searchLocations(query: LocationQuery, signal?: AbortSignal) {
    return await new LocationSearchService(this.runtime, this.privacy, async (items, locked, requestSignal) =>
      (await this.withNavigationTargets(this.recordSearchResult({ items }, locked), requestSignal)).items,
    ).query(query, signal)
  }

  async searchConversationLocations(query: import('../conversation-location.js').ConversationLocationQuery, signal?: AbortSignal) {
    if (!this.source || !this.ownLocationSnapshot) throw new ArkmePluginError('source-unavailable', '会话暂不可用', true)
    this.conversationLocations ??= new ConversationLocationService(this.runtime, this.source, this.privacy, this.ownLocationSnapshot)
    return await this.conversationLocations.page(query, signal)
  }

  async searchRecords(options: {
    query: string
    limit: number
    beforeMillis?: number
    syncAll?: boolean
    signal?: AbortSignal
  }): Promise<ArkmeCachedQueryResult> {
    const query = options.query.trim()
    if (query === '') throw new ArkmePluginError('record-query-empty', '搜索关键词不能为空', false)
    if (options.syncAll === true) await this.record.syncHistory(20, options.signal)
    const lockedRecordUids = await this.privacy.lockedRecordUids(await this.runtime.requireSession(), options.signal)
    const result = await this.record.queryCached({
      query,
      limit: options.limit,
      ...(options.beforeMillis === undefined ? {} : { beforeMillis: options.beforeMillis }),
    })
    return { ...result, items: result.items.filter(item => !lockedRecordUids.has(item.recordUid)) }
  }

  async searchRemote(options: {
    query: string
    limit: number
    cursor?: string
    searchScope?: 'global' | 'topic' | 'chat_session'
    sourceUid?: string
    sourceRef?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult> {
    const query = options.query.trim()
    if (query === '') throw new ArkmePluginError('record-query-empty', '搜索关键词不能为空', false)
    const session = await this.runtime.requireSession()
    const resolved = await this.searchScope(options, session.userId), scope = resolved.body
    const frame: SearchSourceFrame | undefined = resolved.source?.groupDelegation ? { source: resolved.source, audienceKey: await this.source!.sourceScopeKey(resolved.source), viewerUserId: session.userId } : undefined
    const lockedRecordUids = frame ? new Set<string>() : await this.privacy.lockedRecordUids(session, options.signal)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/search/records/query',
      {
        keyword: query,
        limit: Math.min(50, Math.max(1, Math.trunc(options.limit))),
        ...scope,
        ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
      },
      session,
      options.signal,
      { lane: 'interactive-read', ...(frame ? { chatAccessRef: frame.source.groupDelegation!.accessRef, bypassCache: true } : {}) },
    )
    const filtered = await this.applyChatPersonalDeletions(data, session, options.signal)
    const result = this.recordSearchResult(filtered, lockedRecordUids, frame)
    result.items = await resolveDshSearchOrigins(this.localDshQuery?.(), result.items, options.signal)
    const navigable = await this.withNavigationTargets(result, options.signal, options.sourceRef)
    await this.bindSourceArticleActions(filtered, navigable, frame, options.signal)
    options.signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    options.signal?.throwIfAborted()
    return navigable
  }

  /** Query the canonical record-tag projection used by Flutter's tag search. */
  async searchTagRecords(options: {
    normalizedTag: string
    limit: number
    cursorSendAt?: number
    cursorRecordUid?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult> {
    const normalizedTag = arkmeNormalizedHashTag(options.normalizedTag)
    if (normalizedTag === '') throw new ArkmePluginError('record-tag-query-empty', '搜索标签不能为空', false)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/tags/query',
      {
        normalized_tag: normalizedTag,
        limit: Math.min(100, Math.max(1, Math.trunc(options.limit))),
        ...(options.cursorSendAt === undefined ? {} : { cursor_send_at: Math.trunc(options.cursorSendAt) }),
        ...(options.cursorRecordUid?.trim() ? { cursor_record_uid: options.cursorRecordUid.trim() } : {}),
      },
      session,
      options.signal,
    )
    const items = listValue(data.items).map(raw => {
      const item = objectValue(raw)
      const core = objectValue(item.record_core)
      const origin = Math.trunc(numberValue(core.origin_kind))
      const effective = Math.trunc(numberValue(core.source_kind))
      const sourceKind = [1, 2, 3, 4].includes(effective) ? effective
        : origin === 5 ? 4 : origin === 3 || origin === 4 ? 3 : origin
      const sourceUid = stringValue(core.source_uid ?? core.origin_container_ref).trim()
      return {
        ...item,
        source_kind: sourceKind,
        ...(sourceUid === '' ? {} : { source_uid: sourceUid }),
        route_target_kind: sourceKind === 4 ? 'record_detail' : sourceKind === 2 ? 'topic' : 'default_category',
        ...(sourceKind === 4 ? { route_target_uid: stringValue(core.record_uid) } : {}),
        match_summary: { snippet: stringValue(core.text_content) },
      }
    })
    const nextSendAt = numberValue(data.next_send_at)
    const nextRecordUid = stringValue(data.next_record_uid).trim()
    const result = this.recordSearchResult({
      items,
      source_aggregates: [],
      has_more: booleanValue(data.has_more),
      query_guard: { state: 'complete' },
      page_summary: { item_count: items.length },
      ...(nextSendAt > 0 && nextRecordUid !== '' ? { next_cursor: `${String(nextSendAt)}:${nextRecordUid}` } : {}),
    })
    return await this.withNavigationTargets(result, options.signal)
  }

  async composerResources(options: { kind: 'file' | 'gallery'; query?: string; limit: number; cursor?: string; expectedUserId: number; signal?: AbortSignal }): Promise<import('../types.js').ArkmeComposerResourcePage> {
    const session = await this.runtime.requireSession()
    const assertAccount = async () => {
      if ((await this.runtime.requireSession()).userId !== options.expectedUserId || session.userId !== options.expectedUserId) throw new ArkmePluginError('file-account-changed', '账号已切换，请重新选择', false, 403)
      options.signal?.throwIfAborted()
    }
    await assertAccount()
    if (!['file', 'gallery'].includes(options.kind)) throw new ArkmePluginError('composer-resource-kind-invalid', '请选择文件或视图库', false, 400)
    let cursor = options.cursor?.trim(), lastPage: ArkmeRecordSearchResult | undefined
    const seen = new Set<string>(cursor ? [cursor] : [])
    for (let pass = 0; pass < 8; pass++) {
      const page = options.query?.trim()
        ? await this.searchRemote({ ...options, query: options.query.trim(), ...(cursor ? { cursor } : {}) })
        : await this.searchScene({ ...options, scene: options.kind === 'file' ? 'file' : 'image_video', ...(cursor ? { cursor } : {}) })
      lastPage = page
      const owned = page.items.filter(item => recordOwnerId(item.recordOwnerUserId) === session.userId
        && (item.recordCreatorUserId === undefined || recordOwnerId(item.recordCreatorUserId) === session.userId))
      const candidates = owned.flatMap(record => (options.kind === 'file' ? record.files : record.media).map(asset => ({ record, asset })))
      const assetUids = [...new Set(candidates.map(item => item.asset.fileAssetUid).filter(Boolean))]
      const display = new Map<string, ArkmeFileAssetDisplayItem>()
      for (let start = 0; start < assetUids.length; start += 50) {
        for (const asset of await this.media.queryFileAssets(assetUids.slice(start, start + 50), options.signal)) display.set(asset.fileAssetUid, asset)
      }
      const resources = candidates.flatMap(({ record, asset }): import('../types.js').ArkmeComposerResource[] => {
        const metadata = display.get(asset.fileAssetUid)
        const mime = metadata?.mimeType?.trim() || asset.mimeType?.trim() || 'application/octet-stream'
        const kind = mime.startsWith('image/') ? 1 : mime.startsWith('video/') ? 3 : mime.startsWith('audio/') ? 2 : metadata?.fileKind ?? asset.fileKind ?? 4
        if (!asset.fileAssetUid || ![1, 2, 3, 4].includes(kind) || options.kind === 'gallery' && kind !== 1 && kind !== 3) return []
        const fileName = metadata?.fileName || asset.fileName || (kind === 1 ? '图片' : kind === 3 ? '视频' : '文件')
        const size = Math.max(0, metadata?.size ?? asset.size ?? 0)
        const previewUrl = kind === 1 ? metadata?.previewUrl ?? metadata?.downloadUrl : undefined
        return [{ key: `${record.recordUid}:${asset.fileAssetUid}`, recordUid: record.recordUid, sendAtMillis: record.sendAtMillis,
          asset: { fileAssetUid: asset.fileAssetUid, fileName, mimeType: mime, size, fileKind: kind as 1 | 2 | 3 | 4 },
          ...(previewUrl ? { thumbnailRef: this.media.issueImageMediaRef(session.userId, { remoteUrl: previewUrl, mimeType: mime, fileName, size }, asset.fileAssetUid) } : {}) }]
      })
      const unique = [...new Map(resources.map(item => [item.asset.fileAssetUid, item])).values()]
      const refs = new Map<string, string>()
      for (let start = 0; start < unique.length; start += 50) {
        const part = await this.media.issueSearchFileMediaRefs(unique.slice(start, start + 50).map(item => ({ recordUid: item.recordUid, fileAssetUid: item.asset.fileAssetUid })), options.signal)
        for (const [key, value] of part) refs.set(key, value)
      }
      await assertAccount()
      const next = page.nextCursor?.trim(), more = page.hasMore && !!next && !seen.has(next)
      if (unique.length || !more || pass === 7) return {
        items: unique.map(item => { const mediaRef = refs.get(`${item.recordUid}\0${item.asset.fileAssetUid}`); return { ...item, ...(mediaRef ? { mediaRef } : {}) } }),
        hasMore: more, ...(more ? { nextCursor: next } : {}),
      }
      seen.add(next!); cursor = next
    }
    return { items: [], hasMore: lastPage?.hasMore ?? false, ...(lastPage?.nextCursor ? { nextCursor: lastPage.nextCursor } : {}) }
  }

  async searchFiles(options: { query?: string; limit: number; cursor?: string; signal?: AbortSignal }): Promise<ArkmeRecordSearchResult> {
    const page = options.query?.trim()
      ? await this.searchRemote({ ...options, query: options.query })
      : await this.searchScene({ ...options, scene: 'file' })
    const items = page.items.filter(item => item.files.length > 0)
    const requests = items.flatMap(item => item.files.map(file => ({ recordUid: item.recordUid, fileAssetUid: file.fileAssetUid })))
    const refs = new Map<string, string>()
    for (let offset = 0; offset < requests.length; offset += 50) {
      const part = await this.media.issueSearchFileMediaRefs(requests.slice(offset, offset + 50), options.signal)
      for (const [key, value] of part) refs.set(key, value)
    }
    return { ...page, items: items.map(item => ({ ...item, files: item.files.map(file => {
      const mediaRef = refs.get(`${item.recordUid}\0${file.fileAssetUid}`)
      return mediaRef === undefined ? file : { ...file, mediaRef }
    }) })) }
  }

  private async withAudioMediaRefs(
    result: ArkmeRecordSearchResult,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordSearchResult> {
    const requests = result.items.flatMap(item => item.voice === undefined || item.sourceKind === 3 ? [] : [{
      recordUid: item.recordUid,
      fileAssetUid: item.voice.fileAssetUid,
    }])
    if (requests.length === 0) return result
    let mediaRefs: Map<string, string>
    try {
      mediaRefs = await this.media.issueSearchAudioMediaRefs(requests, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      console.warn('dsh-arkme: Search voice media hydration failed:', error instanceof Error ? error.message : String(error))
      return result
    }
    return {
      ...result,
      items: result.items.map(item => {
        if (item.voice === undefined) return item
        const mediaRef = mediaRefs.get(`${item.recordUid}\0${item.voice.fileAssetUid}`)
        return mediaRef === undefined ? item : { ...item, voice: { ...item.voice, mediaRef } }
      }),
    }
  }

  async searchHistory(limit = 10): Promise<ArkmeSearchHistoryResult> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/search/history/list',
      { limit: Math.min(20, Math.max(1, Math.trunc(limit))) },
      session,
    )
    return {
      items: listValue(data.items).map(raw => {
        const item = objectValue(raw)
        return {
          searchHistoryUid: stringValue(item.search_history_uid).trim(),
          keyword: stringValue(item.keyword).trim(),
          searchedAtMillis: numberValue(item.searched_at ?? item.created_at),
        }
      }).filter(item => item.keyword !== ''),
      hasMore: booleanValue(data.has_more),
      ...(stringValue(data.next_cursor).trim() === '' ? {} : { nextCursor: stringValue(data.next_cursor).trim() }),
    }
  }

  async createSearchHistory(keyword: string): Promise<void> {
    const normalized = keyword.trim()
    if (normalized === '') return
    const session = await this.runtime.requireSession()
    await this.runtime.authenticatedPost(
      '/api/v1/search/history/create',
      {
        client_event_uid: `dsh-${randomUUID()}`,
        keyword: normalized,
        searched_at: Date.now(),
        stay_sec: 0,
        client_name: 'DSH',
      },
      session,
    )
  }

  async searchScene(options: {
    scene: ArkmeSearchSceneKind
    articleScope?: import('../types.js').ArkmeLongArticleBrowseScope
    limit: number
    cursor?: string
    searchScope?: 'global' | 'topic' | 'chat_session'
    sourceUid?: string
    sourceRef?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult> {
    if (options.articleScope !== undefined && (options.scene !== 'long_article'
      || !['recent', 'shared_by_me', 'shared_with_me'].includes(options.articleScope))) {
      throw new ArkmePluginError('long-article-scope-invalid', '长文分类无效', false, 400)
    }
    const sceneKinds: Record<ArkmeSearchSceneKind, number> = {
      audio: 1,
      link: 2,
      image_video: 3,
      file: 4,
      long_article: 5,
    }
    if (sceneKinds[options.scene] === undefined) {
      throw new ArkmePluginError('search-scene-invalid', '快速查找类型无效', false)
    }
    const session = await this.runtime.requireSession()
    const resolved = await this.searchScope(options, session.userId), scope = resolved.body
    const frame: SearchSourceFrame | undefined = resolved.source?.groupDelegation ? { source: resolved.source, audienceKey: await this.source!.sourceScopeKey(resolved.source), viewerUserId: session.userId } : undefined
    // Sharing rows were checked by Record for their exact owner+UID. The local
    // visibility snapshot contains only this account's UIDs and cannot filter foreign originals.
    const lockedRecordUids = options.articleScope && options.articleScope !== 'recent' ? new Set<string>() : frame ? new Set<string>() : await this.privacy.lockedRecordUids(session, options.signal)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/search/records/scene/query',
      {
        scene_kind: sceneKinds[options.scene],
        ...(options.articleScope ? { article_scope: options.articleScope } : {}),
        limit: Math.min(50, Math.max(1, Math.trunc(options.limit))),
        ...(scope.search_scope === 'global' && options.sourceRef === undefined ? { search_scope: 'global' } : scope),
        ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
      },
      session,
      options.signal,
      { lane: 'interactive-read', ...(frame ? { chatAccessRef: frame.source.groupDelegation!.accessRef, bypassCache: true } : {}) },
    )
    if (options.articleScope && options.articleScope !== 'recent' && data.applied_article_scope !== options.articleScope) {
      throw new ArkmePluginError('long-article-sharing-unavailable', '服务端暂不支持此共享分类，请升级后重试', false, 501)
    }
    const filtered = await this.applyChatPersonalDeletions(data, session, options.signal)
    const result = await this.withNavigationTargets(this.recordSearchResult(filtered, lockedRecordUids, frame), options.signal, options.sourceRef)
    await this.bindSourceArticleActions(filtered,result,frame,options.signal)
    if (options.articleScope && options.articleScope !== 'recent') {
      result.appliedArticleScope = options.articleScope
      for (const item of result.items) {
        const raw = listValue(data.items).map(objectValue).find(row => {
          const core = objectValue(row.record_core)
          return stringValue(row.record_uid) === item.recordUid && recordOwnerId(core.owner_user_id) === item.recordOwnerUserId
        })
        if (raw && item.targetSource && this.articleActionRef) item.messageActionRef = await this.articleActionRef(raw, item.targetSource.sourceRef, options.signal)
      }
    }
    const projected = options.scene === 'audio' ? await this.withAudioMediaRefs(result, options.signal) : result
    options.signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    options.signal?.throwIfAborted()
    return projected
  }

  private async bindSourceArticleActions(data:Record<string,unknown>,result:ArkmeRecordSearchResult,frame:SearchSourceFrame|undefined,signal?:AbortSignal):Promise<void> {
    if(!frame)return
    const articles=result.items.filter(item=>item.displayKind===1||item.templateKind===8)
    if(!articles.length)return
    if(!this.articleActionRef)throw new ArkmePluginError('long-article-source-unavailable','长文群消息操作暂不可用，请重试',true,503)
    const rawByKey=new Map(listValue(data.items).map(value=>{const raw=objectValue(value),core=objectValue(raw.record_core);return [JSON.stringify([recordOwnerId(core.owner_user_id),stringValue(raw.record_uid??core.record_uid)]),raw]}))
    for(const item of articles) {
      const raw=rawByKey.get(JSON.stringify([recordOwnerId(item.recordOwnerUserId),item.recordUid]))
      if(!raw||!item.targetSource)throw new ArkmePluginError('search-source-invalid','长文群消息来源已变化，请重新搜索',false,409)
      item.messageActionRef=await this.articleActionRef(raw,item.targetSource.sourceRef,signal)
    }
  }

  private async searchScope(options: {
    searchScope?: 'global' | 'topic' | 'chat_session'; sourceUid?: string; sourceRef?: string
  }, userId: number): Promise<{ body: { search_scope: string; source_kinds: number[]; source_uid?: string }; source?: ArkmeSourceRefPayload }> {
    if (options.sourceRef !== undefined) {
      if (this.source === undefined) throw new ArkmePluginError('search-source-unavailable', '会话搜索暂不可用', true)
      const source = await this.source.openSourceRef(options.sourceRef, userId)
      if (source.kind === 'private_chat' || source.kind === 'group_chat') return { body: { search_scope: 'chat_session', source_kinds: [3], source_uid: source.ownerRef }, source }
      if (source.kind === 'topic') return { body: { search_scope: 'topic', source_kinds: [2], source_uid: source.ownerRef } }
      if (source.kind === 'send_to_self') return { body: { search_scope: 'global', source_kinds: [1, 2] } }
      if (source.kind === 'default_category') return { body: { search_scope: 'global', source_kinds: [1] } }
      throw new ArkmePluginError('search-source-invalid', '当前内容暂不支持查找', false)
    }
    const scope = options.searchScope ?? 'global'
    if (!['global', 'topic', 'chat_session'].includes(scope)) throw new ArkmePluginError('search-source-invalid', '搜索范围无效', false)
    const uid = options.sourceUid?.trim() ?? ''
    if (scope !== 'global' && uid === '') throw new ArkmePluginError('search-source-invalid', '搜索范围缺少数据源', false)
    return { body: { search_scope: scope, source_kinds: scope === 'chat_session' ? [3] : scope === 'topic' ? [2] : [1, 2, 3, 4], ...(scope === 'global' ? {} : { source_uid: uid }) } }
  }

  private async withNavigationTargets(
    result: ArkmeRecordSearchResult,
    signal?: AbortSignal,
    sourceRef?: string,
  ): Promise<ArkmeRecordSearchResult> {
    if (this.source === undefined || (result.items.length === 0 && result.sourceAggregates.length === 0)) return result
    if (sourceRef !== undefined) {
      const session = await this.runtime.requireSession()
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      // Chat results share one session. Personal search may span several topics,
      // so resolve each result's actual topic below instead of attaching the root.
      if (source.kind === 'private_chat' || source.kind === 'group_chat') {
        const targetSource = await this.source.sourceItem(source)
        return { ...result, items: result.items.map(item => item.sourceKind === 3 && (item.sourceUid ?? item.routeTargetUid) === source.ownerRef
          ? { ...item, targetSource, sourceTitle: targetSource.displayName } : item),
          sourceAggregates: result.sourceAggregates.map(item=>item.sourceKind===3&&item.sourceUid===source.ownerRef ? {...item,targetSource,title:targetSource.displayName} : item) }
      }
    }
    const targets = new Map<string, { sourceKind: number; sourceUid: string; title: string }>()
    const aggregateTitleByKey = new Map(result.sourceAggregates.map(item => [
      `${String(item.sourceKind)}:${item.sourceUid}`,
      item.title,
    ]))
    for (const item of result.items) {
      const sourceUid = item.sourceUid ?? item.routeTargetUid ?? ''
      const key = `${String(item.sourceKind)}:${sourceUid}`
      targets.set(key, { sourceKind: item.sourceKind, sourceUid, title: item.sourceTitle ?? aggregateTitleByKey.get(key) ?? '' })
    }
    // Aggregates can refer to conversations whose matching messages are on later pages.
    for (const item of result.sourceAggregates) {
      const key = `${String(item.sourceKind)}:${item.sourceUid}`
      if (!targets.has(key)) targets.set(key, item)
    }
    const sourceByKey = new Map<string, Awaited<ReturnType<SourceService['searchTargetSource']>>>()
    const chatUids = [...targets.values()].filter(item => item.sourceKind === 3).map(item => item.sourceUid)
    if (chatUids.length > 0) {
      try {
        const chats = await this.source.chatSourcesBySessionUids(chatUids, signal)
        for (const [uid, source] of chats) sourceByKey.set(`3:${uid}`, source)
      } catch (error) { if (signal?.aborted) throw error }
    }
    for (const [key, item] of targets) {
      if (item.sourceKind === 3 || item.sourceKind === 4) continue
      try {
        sourceByKey.set(key, await this.source.searchTargetSource(
          item.sourceKind,
          item.sourceUid,
          item.title,
          signal,
        ))
      } catch (error) {
        if (signal?.aborted) throw error
        sourceByKey.set(key, undefined)
      }
    }
    return {
      ...result,
      items: result.items.map(item => {
        const sourceUid = item.sourceUid ?? item.routeTargetUid ?? ''
        const targetSource = sourceByKey.get(`${String(item.sourceKind)}:${sourceUid}`)
        return targetSource === undefined ? item : { ...item, targetSource, sourceTitle: targetSource.displayName }
      }),
      sourceAggregates: result.sourceAggregates.map(item => {
        const targetSource = sourceByKey.get(`${String(item.sourceKind)}:${item.sourceUid}`)
        return targetSource === undefined ? item : { ...item, title: targetSource.displayName, targetSource,
          ...(targetSource.privateNickname ? { nickname: targetSource.privateNickname } : {}) }
      }),
    }
  }

  /** Build the desktop image library from the mixed image/video scene. */
  async searchImages(options: {
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeImageSearchResult> {
    const session = await this.runtime.requireSession()
    const pageLimit = Math.min(50, Math.max(1, Math.trunc(options.limit)))
    const seenCursors = new Set<string>()
    let cursor = options.cursor?.trim() ?? ''
    if (cursor !== '') seenCursors.add(cursor)
    let lastPage: ArkmeRecordSearchResult | undefined

    for (let pageIndex = 0; pageIndex < 8; pageIndex += 1) {
      const page = await this.searchScene({
        scene: 'image_video',
        limit: pageLimit,
        ...(cursor === '' ? {} : { cursor }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      lastPage = page
      const candidates = page.items.flatMap(record => record.media.flatMap(asset => {
        const mimeType = asset.mimeType?.trim().toLowerCase() ?? ''
        const isImageCandidate = mimeType.startsWith('image/')
          || (mimeType === '' && (asset.fileKind === undefined || asset.fileKind === 1))
        return isImageCandidate ? [{ record, asset }] : []
      }))
      const uniqueAssetUids = [...new Set(candidates.map(candidate => candidate.asset.fileAssetUid))]
      const displayItems: ArkmeFileAssetDisplayItem[] = []
      for (let offset = 0; offset < uniqueAssetUids.length; offset += 50) {
        displayItems.push(...await this.media.queryFileAssets(uniqueAssetUids.slice(offset, offset + 50), options.signal))
      }
      const displayByUid = new Map(displayItems.map(item => [item.fileAssetUid, item]))
      const emitted = new Set<string>()
      const items = candidates.flatMap(({ record, asset }): ArkmeImageSearchItem[] => {
        const itemIdentity = `${record.recordUid}\0${asset.fileAssetUid}`
        if (emitted.has(itemIdentity)) return []
        const display = displayByUid.get(asset.fileAssetUid)
        if (display === undefined) return []
        const mimeType = (display.mimeType ?? asset.mimeType ?? '').trim().toLowerCase()
        if (!mimeType.startsWith('image/')) return []
        const remoteUrl = display.previewUrl ?? display.downloadUrl
        if (remoteUrl === undefined) return []
        emitted.add(itemIdentity)
        const fileName = display.fileName ?? asset.fileName ?? '图片'
        return [{
          itemKey: createHash('sha256').update(itemIdentity).digest('base64url'),
          mediaRef: this.media.issueImageMediaRef(session.userId, {
            remoteUrl,
            mimeType: mimeType || 'application/octet-stream',
            fileName,
            size: Math.max(0, Math.trunc(asset.size ?? 0)),
            refreshTarget: {
              kind: 'record',
              recordUid: record.recordUid,
              fileAssetUid: asset.fileAssetUid,
              preferPreview: true,
            },
          }, asset.fileAssetUid),
          recordUid: record.recordUid,
          sendAtMillis: record.sendAtMillis,
          fileName,
          mimeType: mimeType || 'application/octet-stream',
          size: Math.max(0, Math.trunc(asset.size ?? 0)),
          recordTitle: record.title || record.nickname || '快记',
          ...(record.sourceTitle === undefined ? {} : { sourceTitle: record.sourceTitle }),
        }]
      })
      const nextCursor = page.nextCursor?.trim() ?? ''
      const canContinue = page.hasMore && nextCursor !== '' && !seenCursors.has(nextCursor)
      if (items.length > 0 || !canContinue) {
        return { items, hasMore: canContinue, ...(canContinue ? { nextCursor } : {}), queryGuard: page.queryGuard }
      }
      if (pageIndex === 7) return { items: [], hasMore: true, nextCursor, queryGuard: page.queryGuard }
      seenCursors.add(nextCursor)
      cursor = nextCursor
    }

    return { items: [], hasMore: false, queryGuard: lastPage?.queryGuard ?? { state: 'complete' } }
  }

  async searchRecordings(options: {
    query: string
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordingSearchResult> {
    const query = options.query.trim()
    if (query === '') throw new ArkmePluginError('recording-query-empty', '搜索关键词不能为空', false)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/search/recordings/query',
      {
        keyword: query,
        result_mode: 'segments',
        limit: Math.min(50, Math.max(1, Math.trunc(options.limit))),
        ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
      },
      session,
      options.signal,
    )
    const items = listValue(data.items).map(parseRecordingSearchItem)
    const segments = items.flatMap(item => [item.previous, item.match, item.next].filter(value => value !== undefined))
    const userIds = [...new Set(segments.flatMap(item => item.speaker?.userId === undefined ? [] : [item.speaker.userId]))]
    if (this.profile !== undefined && userIds.length > 0) {
      try {
        const profiles = await this.profile.publicProfileSummariesByUserIds(userIds, session, options.signal)
        const avatars = new Map<number, string>()
        await Promise.all([...profiles].map(async ([userId, profile]) => {
          if (profile.avatarUrl !== undefined) avatars.set(userId, await this.profile!.sealProfileImageRef(session.userId, userId))
        }))
        for (const segment of segments) {
          const speaker = segment.speaker
          if (speaker?.userId === undefined) continue
          const profile = profiles.get(speaker.userId)
          const avatarRef = avatars.get(speaker.userId)
          if (avatarRef !== undefined) speaker.avatarRef = avatarRef
          if (profile && (speaker.userId === session.userId || speaker.label === '未知说话人')) speaker.label = profile.displayName.trim() || profile.nickname.trim() || speaker.label
        }
      } catch (error) { if (options.signal?.aborted) throw error }
    }
    const guard = objectValue(data.query_guard)
    return {
      items,
      hasMore: booleanValue(data.has_more),
      ...(stringValue(data.next_cursor).trim() === '' ? {} : { nextCursor: stringValue(data.next_cursor).trim() }),
      queryGuard: {
        state: stringValue(guard.state).trim() || 'complete',
        ...(stringValue(guard.reason).trim() === '' ? {} : { reason: stringValue(guard.reason).trim() }),
      },
    }
  }

  private async applyChatPersonalDeletions(data: Record<string, unknown>, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    const items = listValue(data.items)
    const occurrence = (raw: unknown) => {
      const row = objectValue(raw), chat = objectValue(row.chat_core)
      if (row.source_kind !== 3) return
      const session = stringValue(chat.chat_session_uid || row.source_uid)
      const relation = stringValue(objectValue(chat.occurrence).relation_uid)
      if (session && relation) return { chat_session_uid: session, rel_uid: relation }
    }
    const occurrences = items.flatMap(row => {
      const target = occurrence(row)
      return target ? [target] : []
    })
    if (!occurrences.length) return data
    try {
      const result = await this.runtime.authenticatedChatPost<Record<string, unknown>>('/api/v1/chats/messages/personal-visibility/query',
        { items: occurrences }, session, signal, { lane: 'interactive-read', bypassCache: true })
      if (!Array.isArray(result.hidden)) throw new ArkmePluginError('chat-message-visibility-invalid', '会话消息状态响应无效', true, 502)
      const hidden = new Set(result.hidden.map(raw => {
        const item = objectValue(raw)
        return JSON.stringify([item.chat_session_uid, item.rel_uid])
      }))
      if (!hidden.size) return data
      const visible = items.filter(raw => {
        const target = occurrence(raw)
        return !target || !hidden.has(JSON.stringify([target.chat_session_uid, target.rel_uid]))
      })
      return { ...data, items: visible, page_summary: undefined }
    } catch (error) {
      if (isBackendRouteUnavailable(error)) return data
      throw error
    }
  }

  private recordSearchResult(data: Record<string, unknown>, lockedRecordUids: ReadonlySet<string> = new Set(), frame?: SearchSourceFrame): ArkmeRecordSearchResult {
    const guard = objectValue(data.query_guard)
    const summary = objectValue(data.page_summary)
    if(frame&&listValue(data.source_aggregates).some(raw=>{const row=objectValue(raw);return row.source_kind!==3||row.source_uid!==frame.source.ownerRef}))
      throw new ArkmePluginError('search-source-invalid','搜索来源已变化，请重新查找',false,409)
    return {
      items: listValue(data.items).filter(raw => !arkmePrivacyLockedRecord(raw)
        && !lockedRecordUids.has(stringValue(objectValue(raw).record_uid ?? objectValue(objectValue(raw).record_core).record_uid).trim()))
        .map(raw => this.searchRecordItem(raw, frame)).filter((item): item is ArkmeSearchRecordItem => item !== undefined),
      sourceAggregates: listValue(data.source_aggregates)
        .map(raw => this.searchSourceAggregate(raw))
        .filter((item): item is ArkmeSearchSourceAggregate => item !== undefined),
      hasMore: booleanValue(data.has_more),
      ...(stringValue(data.next_cursor).trim() === '' ? {} : { nextCursor: stringValue(data.next_cursor).trim() }),
      queryGuard: {
        state: stringValue(guard.state).trim() || 'complete',
        ...(stringValue(guard.reason).trim() === '' ? {} : { reason: stringValue(guard.reason).trim() }),
      },
      ...(numberValue(summary.item_count) <= 0 ? {} : { itemCount: numberValue(summary.item_count) }),
      ...(numberValue(summary.item_size) <= 0 ? {} : { itemSize: numberValue(summary.item_size) }),
    }
  }

  private searchRecordItem(raw: unknown, frame?: SearchSourceFrame): ArkmeSearchRecordItem | undefined {
    const item = objectValue(raw)
    const core = objectValue(item.record_core)
    const match = objectValue(item.match_summary)
    const payload = objectValue(core.content_payload)
    const topic = objectValue(item.topic_core)
    const chat = objectValue(item.chat_core)
    const recordUid = stringValue(item.record_uid ?? core.record_uid).trim()
    if (recordUid === '') return undefined
    let sourceMedia: ArkmeChatMediaSource | undefined
    if (frame) {
      const occurrence=objectValue(chat.occurrence), version=numberValue(core.version), owner=recordOwnerId(core.owner_user_id)
      if (numberValue(item.source_kind)!==3 || item.source_uid!==frame.source.ownerRef || chat.chat_session_uid!==frame.source.ownerRef
        || !stringValue(occurrence.relation_uid) || !Number.isSafeInteger(version) || version<1 || numberValue(occurrence.approved_record_version)!==version
        || !Number.isSafeInteger(occurrence.sequence) || numberValue(occurrence.sequence)<frame.source.groupDelegation!.visibleFromSeq || owner===0)
        throw new ArkmePluginError('search-source-invalid','搜索来源已变化，请重新查找',false,409)
      sourceMedia={accessRef:frame.source.groupDelegation!.accessRef,chatSessionUid:frame.source.ownerRef,relationUid:stringValue(occurrence.relation_uid),recordUid,recordOwnerUserId:owner,version,audienceKey:frame.audienceKey}
    }
    const sourceBlocks=sourceMedia ? this.media.richContentBlocks(raw,frame!.viewerUserId,[],sourceMedia) : []
    const mediaRefsByAsset=new Map(sourceBlocks.filter(b=>b.fileAssetUid).map(b=>[b.fileAssetUid,b.mediaRef]))
    const assetItem = (value: unknown): ArkmeSearchAssetItem | undefined => {
      const source = objectValue(value)
      const fileAssetUid = stringValue(source.file_asset_uid ?? source.source_file_asset_uid).trim()
      if (fileAssetUid === '') return undefined
      return {
        fileAssetUid,
        ...(mediaRefsByAsset.get(fileAssetUid) ? {mediaRef:mediaRefsByAsset.get(fileAssetUid)!} : {}),
        ...(stringValue(source.file_uid).trim() === '' ? {} : { fileUid: stringValue(source.file_uid).trim() }),
        ...(stringValue(source.file_name).trim() === '' ? {} : { fileName: stringValue(source.file_name).trim() }),
        ...(stringValue(source.mime_type).trim() === '' ? {} : { mimeType: stringValue(source.mime_type).trim() }),
        ...(numberValue(source.file_kind) <= 0 ? {} : { fileKind: Math.trunc(numberValue(source.file_kind)) }),
        ...(numberValue(source.size) <= 0 ? {} : { size: numberValue(source.size) }),
        ...(numberValue(source.duration_millis) <= 0 ? {} : { durationMillis: numberValue(source.duration_millis) }),
      }
    }
    const media = listValue(payload.media_refs).filter(isSearchVisualMediaRef).map(assetItem).filter((value): value is NonNullable<typeof value> => value !== undefined)
    const files = listValue(item.file_ls).map(assetItem).filter((value): value is NonNullable<typeof value> => value !== undefined)
    const voice = assetItem(payload.voice)
    const textContent = clippedText(core.text_content, 2_000)
    const linkUrls = arkmeSearchRecordLinks(stringValue(core.text_content))
    const kind = numberValue(core.origin_kind) === 5 && ![2, 3].includes(numberValue(item.source_kind)) ? 4 : Math.trunc(numberValue(item.source_kind))
    const sourceUid = kind === 4 ? stringValue(core.origin_container_ref || item.source_uid).trim() : stringValue(item.source_uid).trim()
    const sourceTitle = stringValue(topic.title ?? chat.title).trim() || (kind === 4 ? '团队对话' : '')
    const creationSource = Math.trunc(numberValue(core.creation_source ?? item.creation_source))
    const recordOwnerUserId = recordOwnerId(core.owner_user_id)
    return {
      recordUid,
      ...(selfRoleSnapshotFromCloud(core.self_role_snapshot) ? { selfRole: selfRoleSnapshotFromCloud(core.self_role_snapshot)! } : {}),
      ...(recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
      ...(recordOwnerId(core.creator_user_id) !== 0 ? { recordCreatorUserId: recordOwnerId(core.creator_user_id) } : {}),
      sourceKind: kind,
      ...(sourceUid ? { sourceUid } : {}),
      routeTargetKind: kind === 4 ? 'record_detail' : stringValue(item.route_target_kind).trim(),
      ...(stringValue(item.route_target_uid).trim() === '' ? {} : { routeTargetUid: stringValue(item.route_target_uid).trim() }),
      sendAtMillis: numberValue(item.send_at ?? core.send_at),
      title: clippedText(core.title, 500),
      textContent,
      snippet: clippedText(match.snippet, 1_000),
      ...(stringValue(core.nickname).trim() === '' ? {} : { nickname: stringValue(core.nickname).trim() }),
      ...(numberValue(core.template_kind) <= 0 ? {} : { templateKind: Math.trunc(numberValue(core.template_kind)) }),
      ...(numberValue(core.display_kind) <= 0 ? {} : { displayKind: Math.trunc(numberValue(core.display_kind)) }),
      ...(creationSource <= 0 ? {} : { creationSource: creationSource }),
      ...(sourceTitle === '' ? {} : { sourceTitle }),
      media,
      files,
      ...(voice === undefined ? {} : { voice }),
      ...(linkUrls.length === 0 ? {} : { linkUrl: linkUrls[0], linkUrls }),
      ...(numberValue(core.duration_millis ?? core.record_duration_millis) <= 0 ? {} : { recordDurationMillis: numberValue(core.duration_millis ?? core.record_duration_millis) }),
      ...(numberValue(item.scene_item_count) <= 0 ? {} : { sceneItemCount: numberValue(item.scene_item_count) }),
      ...(numberValue(item.scene_item_size) <= 0 ? {} : { sceneItemSize: numberValue(item.scene_item_size) }),
    }
  }

  private searchSourceAggregate(raw: unknown): ArkmeSearchSourceAggregate | undefined {
    const item = objectValue(raw)
    if (arkmePrivacyLockedTopic(item)) return undefined
    const topic = objectValue(item.topic_core)
    const chat = objectValue(item.chat_core)
    const sourceUid = stringValue(item.source_uid).trim()
    if (sourceUid === '') return undefined
    return {
      sourceKind: Math.trunc(numberValue(item.source_kind)),
      sourceUid,
      routeTargetKind: stringValue(item.route_target_kind).trim(),
      ...(stringValue(item.route_target_uid).trim() === '' ? {} : { routeTargetUid: stringValue(item.route_target_uid).trim() }),
      title: stringValue(topic.title ?? chat.title).trim() || '未命名来源',
      matchedRecordCount: Math.max(0, Math.trunc(numberValue(item.matched_record_count))),
      matchedRecordCountExact: booleanValue(item.matched_record_count_exact),
    }
  }
}
