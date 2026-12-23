// PARITY_SPEC: docs/feature-parity/online-presence.md
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

import { contactDirectoryLetter } from '../contact-directory-presentation.js'
import { cloneArkmeCounterpartPresence, isArkmePresenceEntryFresh, parseArkmeCounterpartPresence } from '../presence.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeCounterpartPresence,
  ArkmeDirectoryContactProfile,
  ArkmeGroupAvatarFallback,
  ArkmeDirectoryItem,
  ArkmeDirectoryPage,
  ArkmeDirectorySectionKind,
  ArkmeOpenPrivateChatResult,
  ArkmeSourceItem,
  ArkmeWorldFeedPage,
} from '../types.js'
import type { BotService } from './bot-service.js'
import type { ChatService } from './chat-service.js'
import type { ArkmePublicProfile, ProfileService } from './profile-service.js'
import { ArkmePluginError, type ServiceRuntime, objectValue, stringValue } from './service.js'
import type { SourceService } from './source-service.js'
import type { WorldService } from './world-service.js'
import { DirectorySnapshotStore } from './directory-snapshot.js'

interface ContactDirectoryRefEntry {
  viewerUserId: number
  targetUserId: RecordOwnerId
  chatSessionUid?: string
  displayNameSnapshot?: string
  displayName: string
  nickname: string
  remark: string
  accountName?: string
  avatarRef?: string
  avatarFallback?: ArkmeGroupAvatarFallback
  counterpartPresence?: ArkmeCounterpartPresence | null
  presenceObservedAtMillis?: number
  expiresAtMillis: number
}

interface ContactDirectoryDescriptor {
  targetUserId: RecordOwnerId
  chatSessionUid?: string
  displayNameSnapshot?: string
  remark: string
  counterpartPresence?: ArkmeCounterpartPresence | null
  presenceObservedAtMillis?: number
}

const CONTACT_DIRECTORY_REF_TTL_MS = 30 * 60_000
const CONTACT_DIRECTORY_REF_CAP = 2_000
const CONTACT_DIRECTORY_PAGE_LIMIT = 50
const CONTACT_DIRECTORY_MAX_SOURCE_PAGES = 20
const CONTACT_DIRECTORY_REF_PATTERN = /^arkme-directory-contact-v1\.[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function boundedLimit(value: number | undefined, fallback = 30): number {
  return Math.min(50, Math.max(1, Math.trunc(value ?? fallback)))
}

function cloneWorldOptions(options: { limit?: number; offset?: number; signal?: AbortSignal }): {
  limit?: number; offset?: number; signal?: AbortSignal
} {
  return {
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.offset === undefined ? {} : { offset: options.offset }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
}

export class ContactDirectoryService {
  private readonly snapshots = new DirectorySnapshotStore<{ descriptors: ContactDirectoryDescriptor[]; coverage: 'complete' | 'partial' }>()
  private readonly botSnapshots = new DirectorySnapshotStore<Awaited<ReturnType<BotService['listBots']>>['items']>()
  private readonly contactRefs = new Map<string, ContactDirectoryRefEntry>()
  private remarkRevision = 0
  private readonly recentRemarks = new Map<string, { revision: number; remark: string }>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly bot: BotService,
    private readonly profile: ProfileService,
    private readonly world: WorldService,
    private readonly chat: ChatService,
  ) {}

  dispose(): void { this.snapshots.clear(); this.botSnapshots.clear(); this.contactRefs.clear(); this.recentRemarks.clear() }

  async enrichPeoplePage(rows: Array<{ userId: number; label: string; remark?: string }>, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    if (rows.length > 100) throw new ArkmePluginError('people-budget', '人物分页超过范围', false, 400)
    const profiles = await this.profile.publicProfileSummariesByUserIds(rows.map(r => r.userId), session, signal)
    return Promise.all(rows.map(async row => {
      const profile = profiles.get(row.userId)
      const label = row.remark || profile?.displayName || profile?.nickname || row.label || (row.userId === session.userId ? '我' : '未命名联系人')
      return { ...row, label, aliases: [...new Set([row.label, profile?.nickname].filter((v): v is string => !!v && v !== label))],
        ...(profile?.avatarUrl === undefined ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, row.userId) }) }
    }))
  }

  async listRecordingSpeakerUsers(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Array<{ userId: number; label: string; avatarRef?: string; remark?: string; aliases?: string[] }>> {
    const snapshot = await this.contactSnapshot(session, signal === undefined ? {} : { signal })
    if (snapshot.value.coverage !== 'complete') throw new ArkmePluginError('directory-contact-incomplete', '联系人尚未加载完整，请稍后重试', true, 503)
    const descriptors = snapshot.value.descriptors.filter((value): value is ContactDirectoryDescriptor & {targetUserId:number} => typeof value.targetUserId === 'number')
    const userIds = [session.userId, ...descriptors.map(descriptor => descriptor.targetUserId)]
    const profiles = await this.profile.publicProfileSummariesByUserIds(userIds, session, signal)
    const candidates: Array<{ userId: number; label: string; avatarRef?: string; remark?: string; aliases?: string[] }> = []
    const currentProfile = profiles.get(session.userId)
    candidates.push({
      userId: session.userId,
      label: currentProfile?.displayName || currentProfile?.nickname || '我',
      ...(currentProfile?.avatarUrl === undefined
        ? {}
        : { avatarRef: await this.profile.sealProfileImageRef(session.userId, session.userId) }),
    })
    for (const descriptor of descriptors) {
      const identity = await this.contactIdentity(
        descriptor.targetUserId,
        descriptor.remark,
        profiles.get(typeof descriptor.targetUserId === 'number' ? descriptor.targetUserId : 0),
        session,
        descriptor.displayNameSnapshot,
      )
      candidates.push({
        userId: descriptor.targetUserId,
        label: identity.displayName,
        ...(descriptor.remark?.trim() ? { remark: descriptor.remark.trim() } : {}),
        aliases: [...new Set([profiles.get(typeof descriptor.targetUserId === 'number' ? descriptor.targetUserId : 0)?.nickname, descriptor.displayNameSnapshot].filter((name): name is string => !!name && name !== identity.displayName))],
        ...(identity.avatarRef === undefined ? {} : { avatarRef: identity.avatarRef }),
      })
    }
    return candidates
  }

  async list(
    section: ArkmeDirectorySectionKind,
    options: { limit?: number; cursor?: string; countOnly?: boolean; refresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeDirectoryPage> {
    options.signal?.throwIfAborted()
    if (options.refresh && options.cursor) throw new ArkmePluginError('directory-cursor-invalid', '刷新目录需要从首页开始', false, 400)
    if (section === 'unmarked-speakers' || section === 'manual-speakers' || section === 'teams') {
      throw new ArkmePluginError('directory-section-not-owned', '该目录由独立业务服务提供', false, 501)
    }
    if (options.countOnly === true) return await this.count(section, options)
    switch (section) {
      case 'groups': return await this.listGroups(options)
      case 'bots': return await this.listBots(options)
      case 'contacts': return await this.listContacts(options)
    }
  }

  private async count(section: Exclude<ArkmeDirectorySectionKind, 'unmarked-speakers' | 'manual-speakers' | 'teams'>, options: { refresh?: boolean; signal?: AbortSignal }): Promise<ArkmeDirectoryPage> {
    const session = await this.runtime.requireSession()
    let total = 0
    switch (section) {
      case 'groups':
        total = await this.source.countGroupSources(options.signal)
        break
      case 'bots':
        total = (await this.botSnapshot(session, options)).value.length
        break
      case 'contacts': {
        const snapshot = await this.contactSnapshot(
          session, options,
        )
        return { section, items: [], total: snapshot.value.descriptors.length, hasMore: false, coverage: snapshot.value.coverage }
      }
    }
    return { section, items: [], total, hasMore: false }
  }

  async contactProfile(contactRef: string, signal?: AbortSignal): Promise<ArkmeDirectoryContactProfile> {
    const { session, entry } = await this.resolveContactRef(contactRef)
    const publicProfile = (await this.profile.publicProfileSummariesByUserIds(
      typeof entry.targetUserId === 'number' ? [entry.targetUserId] : [], session, signal,
    )).get(typeof entry.targetUserId === 'number' ? entry.targetUserId : 0)
    const identity = await this.contactIdentity(
      entry.targetUserId, entry.remark, publicProfile, session, entry.displayNameSnapshot,
    )
    // A profile request started before a save must not put the old remark back.
    const remark = this.contactRefs.get(contactRef.trim())?.remark ?? entry.remark
    // A successful profile read may replace a photo with a generated avatar or
    // remove it entirely. Do not retain the previous presentation by spreading it.
    const { avatarRef: _oldAvatar, avatarFallback: _oldFallback, ...entryIdentity } = entry
    const updated = { ...entryIdentity, ...identity, remark,
      displayName: remark || identity.nickname || identity.accountName || entry.displayNameSnapshot || '联系人' }
    this.contactRefs.set(contactRef.trim(), updated)
    return {
      contactRef: contactRef.trim(),
      ...(typeof entry.targetUserId === 'number' ? {worldUserId: entry.targetUserId} : {}),
      displayName: updated.displayName,
      nickname: updated.nickname,
      remark: updated.remark,
      ...(updated.accountName === undefined ? {} : { accountName: updated.accountName }),
      ...(updated.avatarRef === undefined ? {} : { avatarRef: updated.avatarRef }),
      ...(updated.avatarFallback === undefined ? {} : { avatarFallback: updated.avatarFallback }),
    }
  }

  /** Registered people from the same account-bound contact/recent-chat owner. */
  async groupCreationPeople(cursor?: string, signal?: AbortSignal) {
    const page = await this.list('contacts', { limit: 50, ...(cursor ? { cursor } : { refresh: true }), ...(signal ? { signal } : {}) })
    if (page.cursorStale) throw new ArkmePluginError('directory-cursor-invalid', '联系人列表已更新，请重新打开建群', false, 409)
    const session = await this.runtime.requireSession()
    const items = page.items.flatMap(item => {
      if (item.kind !== 'contact') return []
      const entry = this.contactRefs.get(item.contactRef)
      if (!entry || entry.viewerUserId !== session.userId || typeof entry.targetUserId !== 'number' || entry.targetUserId <= 0 || entry.targetUserId === session.userId) return []
      return [{ personRef: item.contactRef, userId: entry.targetUserId, displayName: item.displayName,
        searchText: [item.displayName, item.nickname, item.remark, item.accountName].filter(Boolean).join(' '),
        ...(item.avatarRef ? { avatarRef: item.avatarRef } : {}), ...(item.avatarFallback ? { avatarFallback: item.avatarFallback } : {}) }]
    })
    return { items, hasMore: page.hasMore, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), incomplete: page.coverage === 'partial' }
  }

  async resolveGroupCreationPerson(personRef: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { session, entry } = await this.resolveContactRef(personRef)
    if (typeof entry.targetUserId !== 'number' || !Number.isSafeInteger(entry.targetUserId) || entry.targetUserId <= 0 || entry.targetUserId === session.userId) {
      throw new ArkmePluginError('group-person-unregistered', '请选择已注册的联系人', false, 400)
    }
    return { userId: entry.targetUserId, displayName: entry.displayName }
  }

  async updateContactRemark(contactRef: string, remarkValue: string, signal?: AbortSignal): Promise<ArkmeDirectoryContactProfile> {
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    const { session, entry } = await this.resolveContactRef(contactRef)
    const remark = remarkValue.trim()
    if (Array.from(remark).length > 100) {
      throw new ArkmePluginError('directory-contact-remark-too-long', '备注名最多 100 个字符', false, 400)
    }
    if (entry.chatSessionUid === undefined) {
      throw new ArkmePluginError('directory-contact-session-unavailable', '暂时无法修改此联系人的备注，请刷新联系人后重试', true, 409)
    }
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/contacts/update-remark',
      { chat_session_uid: entry.chatSessionUid, remark, update_at: Date.now() }, session, signal,
    )
    // Invalidate even if the reply is malformed: the write may have succeeded.
    this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'directory:contacts:')
    this.snapshots.clear()
    const contact = objectValue(data.contact)
    if (stringValue(contact.chat_session_uid) !== entry.chatSessionUid
      || recordOwnerId(contact.user_id) !== entry.targetUserId
      || (contact.remark !== undefined && typeof contact.remark !== 'string')) {
      throw new ArkmePluginError('directory-contact-remark-response-invalid', '备注保存响应不完整，请重试', true, 502)
    }
    const savedRemark = stringValue(contact.remark).trim()
    this.remarkRevision += 1
    this.recentRemarks.set(`${session.userId}:${entry.targetUserId}`, { revision: this.remarkRevision, remark: savedRemark })
    for (const [ref, current] of this.contactRefs) {
      if (current.viewerUserId !== session.userId || current.targetUserId !== entry.targetUserId) continue
      this.contactRefs.set(ref, { ...current, remark: savedRemark,
        displayName: savedRemark || current.nickname || current.accountName || current.displayNameSnapshot || '联系人' })
    }
    const current = this.contactRefs.get(contactRef.trim()) ?? entry
    return {
      contactRef: contactRef.trim(), remark: savedRemark,
      ...(typeof entry.targetUserId === 'number' ? {worldUserId: entry.targetUserId} : {}),
      displayName: savedRemark || current.nickname || current.accountName || current.displayNameSnapshot || '联系人',
      nickname: current.nickname,
      ...(current.accountName === undefined ? {} : { accountName: current.accountName }),
      ...(current.avatarRef === undefined ? {} : { avatarRef: current.avatarRef }),
      ...(current.avatarFallback === undefined ? {} : { avatarFallback: current.avatarFallback }),
    }
  }

  async contactWorld(
    contactRef: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    const { entry } = await this.resolveContactRef(contactRef)
    if (typeof entry.targetUserId !== 'number') throw new ArkmePluginError('world-user-id-unsupported', '当前世界接口暂不支持此用户标识', false, 501)
    return await this.world.listUserWorldFeed(entry.targetUserId, cloneWorldOptions(options))
  }

  async resolveTeamRecipient(contactRef:string,signal?:AbortSignal):Promise<RecordOwnerId> {
    signal?.throwIfAborted()
    const {entry}=await this.resolveContactRef(contactRef)
    // The issued, viewer-bound selection pins this person. Contact membership
    // and display assets do not authorize outreach; Team checks live account facts.
    return entry.targetUserId
  }

  async openContactChat(contactRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    const { entry } = await this.resolveContactRef(contactRef)
    return await this.chat.openPrivateChatFromUser(entry.targetUserId, {
      presentationDisplayName: entry.displayName,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  async mintContactRefForUser(
    targetUserId: number,
    displayName: string,
    signal?: AbortSignal,
  ): Promise<{ contactRef: string; displayName: string; avatarRef?: string }> {
    const session = await this.runtime.requireSession()
    const cleanUid = Math.trunc(targetUserId)
    if (!Number.isSafeInteger(cleanUid) || cleanUid <= 0) {
      throw new ArkmePluginError('directory-contact-invalid', '联系人标识无效', false, 400)
    }
    const nowMillis = Date.now()
    for (const [existingRef, existing] of this.contactRefs) {
      if (existing.viewerUserId === session.userId && existing.targetUserId === cleanUid && existing.expiresAtMillis > nowMillis) {
        return {
          contactRef: existingRef,
          displayName: existing.displayName || displayName || '联系人',
          ...(existing.avatarRef === undefined ? {} : { avatarRef: existing.avatarRef }),
        }
      }
    }
    const publicProfile = (await this.profile.publicProfileSummariesByUserIds([cleanUid], session, signal)).get(cleanUid)
    const identity = await this.contactIdentity(cleanUid, '', publicProfile, session, displayName)
    const contactRef = `arkme-directory-contact-v1.${randomUUID()}`
    const entry: ContactDirectoryRefEntry = {
      viewerUserId: session.userId,
      targetUserId: cleanUid,
      displayNameSnapshot: displayName || identity.displayName || '联系人',
      ...identity,
      expiresAtMillis: nowMillis + CONTACT_DIRECTORY_REF_TTL_MS,
    }
    this.contactRefs.set(contactRef, entry)
    this.pruneContactRefs()
    return {
      contactRef,
      displayName: entry.displayName,
      ...(entry.avatarRef === undefined ? {} : { avatarRef: entry.avatarRef }),
    }
  }

  async openGroupChat(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem> {
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    const session = await this.runtime.requireSession()
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    if (source.kind !== 'group_chat') throw new ArkmePluginError('directory-group-invalid', '群聊引用无效', false, 403)
    const item = await this.source.sourceItem(source)
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    return item
  }

  private async listGroups(
    options: { limit?: number; cursor?: string; refresh?: boolean; signal?: AbortSignal },
  ): Promise<ArkmeDirectoryPage> {
    const page = await this.source.listGroupSources(options)
    const items: ArkmeDirectoryItem[] = page.items.map(item => ({
      kind: 'group', sourceRef: item.sourceRef, displayName: item.displayName,
      ...(item.avatarRef === undefined ? {} : { avatarRef: item.avatarRef }),
      ...(item.groupAvatar === undefined ? {} : { groupAvatar: item.groupAvatar }),
    }))
    return {
      section: 'groups', items, total: page.total ?? items.length, hasMore: page.hasMore,
      coverage: page.hasMore ? 'partial' : 'complete',
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    }
  }

  private async listBots(
    options: { limit?: number; cursor?: string; refresh?: boolean; signal?: AbortSignal },
  ): Promise<ArkmeDirectoryPage> {
    const session = await this.runtime.requireSession()
    const limit = boundedLimit(options.limit)
    const cursor = await this.openSnapshotCursor('bots', options.cursor, session.userId)
    const snapshot = cursor === undefined ? await this.botSnapshot(session, options)
      : this.botSnapshots.get(this.snapshotKey(session), cursor.snapshotID)
    if (snapshot === undefined) return { section: 'bots', items: [], total: 0, hasMore: false, cursorStale: true }
    const offset = cursor?.offset ?? 0
    const bots = snapshot.value
    const slice = bots.slice(offset, offset + limit)
    const items: ArkmeDirectoryItem[] = slice.map(bot => ({ kind: 'bot', bot }))
    const hasMore = offset + slice.length < bots.length
    return {
      section: 'bots', items, total: bots.length, hasMore,
      ...(hasMore ? { nextCursor: await this.sealSnapshotCursor('bots', offset + slice.length, session.userId, snapshot.id) } : {}),
    }
  }

  /** Internal picker adapter. Contact identities remain inside the Host. */
  async teamMemberCandidates(options: { cursor?: string; refresh?: boolean; signal?: AbortSignal } = {}): Promise<import('../team-member-add-contract.js').TeamMemberCandidateSourcePage> {
    const page = await this.list('contacts', { ...options, limit: 50 })
    if (page.cursorStale) throw new ArkmePluginError('team-candidates-stale', '联系人列表已更新，请重新加载', true, 409)
    const items = await Promise.all(page.items.flatMap(item => item.kind === 'contact' ? [this.resolveContactRef(item.contactRef).then(({ entry }) => ({
      userId: entry.targetUserId, displayName: entry.displayName, nickname: entry.nickname,
      ...(entry.accountName ? { accountName: entry.accountName } : {}),
      ...(entry.avatarRef ? { avatarRef: entry.avatarRef } : {}),
      ...(entry.avatarFallback ? { avatarFallback: entry.avatarFallback } : {}),
    }))] : []))
    return { items: items.filter((v): v is typeof v & {userId:number} => typeof v.userId === 'number'), hasMore: page.hasMore, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), ...(page.coverage ? { coverage: page.coverage } : {}) }
  }

  private async listContacts(
    options: { limit?: number; cursor?: string; refresh?: boolean; signal?: AbortSignal },
  ): Promise<ArkmeDirectoryPage> {
    const session = await this.runtime.requireSession()
    const limit = boundedLimit(options.limit)
    const cursor = await this.openSnapshotCursor('contacts', options.cursor, session.userId)
    const snapshot = cursor === undefined ? await this.contactSnapshot(session, options)
      : this.snapshots.get(this.snapshotKey(session), cursor.snapshotID)
    if (snapshot === undefined) return { section: 'contacts', items: [], total: 0, hasMore: false, cursorStale: true }
    const offset = cursor?.offset ?? 0
    const revisionAtStart = this.remarkRevision
    const descriptors = snapshot.value.descriptors
    const pageDescriptors = descriptors.slice(offset, offset + limit)
    let presentationDegraded = false
    const profiles = await this.profile.publicProfileSummariesByUserIds(
      pageDescriptors.flatMap(item => typeof item.targetUserId === 'number' ? [item.targetUserId] : []), session, options.signal,
    ).catch(error => {
      if (!(error instanceof ArkmePluginError) || !error.retryable || error.recovery?.owner !== 'host' || options.signal?.aborted
        || !['arkme-code-1002', 'arkme-timeout', 'arkme-network-error', 'arkme-http-error'].includes(error.code)) throw error
      presentationDegraded = true
      return new Map<number, ArkmePublicProfile>()
    })
    const items: ArkmeDirectoryItem[] = []
    this.pruneContactRefs()
    for (const descriptor of pageDescriptors) {
      options.signal?.throwIfAborted()
      const previous = [...this.contactRefs.entries()].find(([, entry]) => entry.viewerUserId === session.userId
        && entry.targetUserId === descriptor.targetUserId && entry.expiresAtMillis > Date.now())
      const identity = await this.contactIdentity(
        descriptor.targetUserId, descriptor.remark, profiles.get(typeof descriptor.targetUserId === 'number' ? descriptor.targetUserId : 0), session,
        descriptor.displayNameSnapshot,
      )
      // A temporary profile outage must not replace a known person's name/avatar
      // with a generic label. Identity membership still comes from the fresh owner scan.
      if (presentationDegraded && previous !== undefined) {
        const retained = previous[1]
        identity.nickname = retained.nickname
        if (retained.accountName !== undefined) identity.accountName = retained.accountName
        if (retained.avatarRef !== undefined) identity.avatarRef = retained.avatarRef
        if (retained.avatarFallback !== undefined) identity.avatarFallback = retained.avatarFallback
        identity.displayName = identity.remark || retained.nickname || retained.accountName || descriptor.displayNameSnapshot || retained.displayName
      }
      const recent = this.recentRemarks.get(`${session.userId}:${descriptor.targetUserId}`)
      if (recent !== undefined && recent.revision > revisionAtStart) {
        identity.remark = recent.remark
        identity.displayName = recent.remark || identity.nickname || identity.accountName || descriptor.displayNameSnapshot || '联系人'
      }
      // A directory refresh must keep the current detail and row bound to the same contact.
      const contactRef = previous?.[0] ?? `arkme-directory-contact-v1.${randomUUID()}`
      const nowMillis = Date.now()
      const descriptorPresenceFresh = descriptor.presenceObservedAtMillis === undefined
        || isArkmePresenceEntryFresh(descriptor.presenceObservedAtMillis, nowMillis)
      const effectivePresence = descriptorPresenceFresh
        ? cloneArkmeCounterpartPresence(descriptor.counterpartPresence)
        : null
      const entry: ContactDirectoryRefEntry = {
        viewerUserId: session.userId,
        targetUserId: descriptor.targetUserId,
        ...(descriptor.chatSessionUid === undefined ? {} : { chatSessionUid: descriptor.chatSessionUid }),
        ...(descriptor.displayNameSnapshot === undefined ? {} : { displayNameSnapshot: descriptor.displayNameSnapshot }),
        ...(effectivePresence === undefined ? {} : { counterpartPresence: effectivePresence ?? null }),
        ...(descriptorPresenceFresh && descriptor.presenceObservedAtMillis !== undefined ? { presenceObservedAtMillis: descriptor.presenceObservedAtMillis } : {}),
        ...identity,
        expiresAtMillis: nowMillis + CONTACT_DIRECTORY_REF_TTL_MS,
      }
      this.contactRefs.delete(contactRef)
      this.contactRefs.set(contactRef, entry)
      const item: Extract<ArkmeDirectoryItem, { kind: 'contact' }> = {
        kind: 'contact', contactRef, displayName: entry.displayName,
        nickname: entry.nickname, remark: entry.remark,
        ...(entry.accountName === undefined ? {} : { accountName: entry.accountName }),
        ...(entry.avatarRef === undefined ? {} : { avatarRef: entry.avatarRef }),
        ...(entry.avatarFallback === undefined ? {} : { avatarFallback: entry.avatarFallback }),
        ...(entry.counterpartPresence === undefined ? {} : { counterpartPresence: cloneArkmeCounterpartPresence(entry.counterpartPresence) ?? null }),
        ...(entry.presenceObservedAtMillis === undefined ? {} : { presenceObservedAtMillis: entry.presenceObservedAtMillis }),
        letter: '#',
      }
      item.letter = contactDirectoryLetter(item)
      items.push(item)
    }
    this.pruneContactRefs()
    const hasMore = offset + pageDescriptors.length < descriptors.length
    const nextCursor = hasMore ? await this.sealSnapshotCursor('contacts', offset + pageDescriptors.length, session.userId, snapshot.id) : undefined
    // A save can finish while later rows await avatar projection. Refresh rows
    // from the current entries after all asynchronous projection has completed.
    for (const item of items) {
      if (item.kind !== 'contact') continue
      const current = this.contactRefs.get(item.contactRef)
      if (current === undefined) continue
      item.remark = current.remark
      item.displayName = current.displayName
      item.letter = contactDirectoryLetter(item)
    }
    return {
      section: 'contacts', items, total: descriptors.length, hasMore,
      coverage: snapshot.value.coverage,
      ...(snapshot.value.coverage === 'partial' || presentationDegraded ? { projectionState: 'stale' as const } : {}),
      ...(nextCursor === undefined ? {} : { nextCursor }),
    }
  }

  private contactSnapshot(session: ArkmeSessionCredentials, options: { refresh?: boolean; signal?: AbortSignal }) {
    return this.snapshots.read(this.snapshotKey(session), signal => this.loadMergedContactDescriptors(session, { signal }), options)
  }

  private botSnapshot(session: ArkmeSessionCredentials, options: { refresh?: boolean; signal?: AbortSignal }) {
    return this.botSnapshots.read(this.snapshotKey(session),
      async signal => (await this.bot.listBots({ signal })).items, options)
  }

  private snapshotKey(session: ArkmeSessionCredentials): string {
    const scope = this.runtime.requestScope(session.userId)
    return `${this.runtime.config.environment}:${scope}:${this.runtime.readRevision(scope)}`
  }

  private async loadMergedContactDescriptors(
    session: ArkmeSessionCredentials,
    options: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<{ descriptors: ContactDirectoryDescriptor[]; coverage: 'complete' | 'partial' }> {
    const descriptorsByUserId = new Map<RecordOwnerId, ContactDirectoryDescriptor>()
    let offset = 0
    let baseComplete = false
    for (let pageIndex = 0; pageIndex < CONTACT_DIRECTORY_MAX_SOURCE_PAGES; pageIndex += 1) {
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/contacts/list', { limit: CONTACT_DIRECTORY_PAGE_LIMIT, offset }, session, options.signal,
        {
          lane: 'interactive-read', key: `directory:contacts:base:${String(offset)}`,
          failureCooldownMs: 2_000, bypassCache: options.refresh === true,
        },
      )
      if (!Array.isArray(data.items)) throw new ArkmePluginError('directory-contact-contract-invalid', '联系人列表响应不完整', false, 502)
      const observedAtMillis = Date.now()
      const rawItems = data.items
      for (const value of rawItems) {
        const raw = objectValue(value)
        const targetUserId = recordOwnerId(raw.user_id)
        if (!targetUserId
          || targetUserId === session.userId || descriptorsByUserId.has(targetUserId)) continue
        const chatSessionUid = stringValue(raw.chat_session_uid).trim()
        descriptorsByUserId.set(targetUserId, {
          targetUserId,
          ...(chatSessionUid === '' ? {} : { chatSessionUid }),
          remark: stringValue(raw.remark).trim(),
          counterpartPresence: parseArkmeCounterpartPresence(raw.counterpart_presence) ?? null,
          presenceObservedAtMillis: observedAtMillis,
        })
      }
      if (data.has_more !== true) {
        baseComplete = true
        break
      }
      if (rawItems.length === 0) {
        throw new ArkmePluginError(
          'directory-contact-pagination-invalid', '联系人列表分页响应不完整', true, 502,
        )
      }
      offset += rawItems.length
    }
    if (!baseComplete) {
      throw new ArkmePluginError(
        'directory-contact-pagination-limit', '联系人列表超过安全分页上限', true, 502,
      )
    }

    let pageCursor: Record<string, unknown> | undefined
    let directComplete = false
    const visitedCursorKeys = new Set<string>()
    try { for (let pageIndex = 0; pageIndex < CONTACT_DIRECTORY_MAX_SOURCE_PAGES; pageIndex += 1) {
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/list',
        {
          limit: CONTACT_DIRECTORY_PAGE_LIMIT,
          session_kind: 1,
          ...(pageCursor === undefined ? {} : { page_cursor: pageCursor }),
        },
        session,
        options.signal,
        {
          lane: 'interactive-read', key: `directory:contacts:direct:${JSON.stringify(pageCursor ?? null)}`,
          failureCooldownMs: 2_000, bypassCache: options.refresh === true,
        },
      )
      if (!Array.isArray(data.items)) throw new ArkmePluginError('directory-contact-contract-invalid', '私聊联系人列表响应不完整', false, 502)
      const observedAtMillis = Date.now()
      for (const value of data.items) {
        const bundle = objectValue(value)
        const chatSession = objectValue(bundle.session)
        if (numberValue(chatSession.session_kind) !== 1 || listValue(bundle.bot_participants).length > 0) continue
        const counterpart = objectValue(bundle.private_counterpart)
        const targetUserId = recordOwnerId(counterpart.user_id)
        if (!targetUserId || targetUserId === session.userId) continue
        const chatSessionUid = stringValue(chatSession.chat_session_uid).trim()
        const existing = descriptorsByUserId.get(targetUserId)
        if (existing !== undefined) {
          // contacts/list is authoritative for presence of contacts it returned; never resurrect hidden status from chats/list.
          if (existing.chatSessionUid === undefined && chatSessionUid !== '') {
            descriptorsByUserId.set(targetUserId, { ...existing, chatSessionUid })
          }
          continue
        }
        const supplement = objectValue(bundle.private_supplement)
        const displayNameSnapshot = stringValue(
          supplement.counterpart_name_snapshot ?? counterpart.display_name_snapshot ?? supplement.pending_name,
        ).trim()
        descriptorsByUserId.set(targetUserId, {
          targetUserId,
          ...(chatSessionUid === '' ? {} : { chatSessionUid }),
          ...(displayNameSnapshot === '' ? {} : { displayNameSnapshot }),
          remark: stringValue(supplement.remark).trim(),
          counterpartPresence: parseArkmeCounterpartPresence(bundle.counterpart_presence) ?? null,
          presenceObservedAtMillis: observedAtMillis,
        })
      }
      if (data.has_more !== true) {
        directComplete = true
        break
      }
      const nextCursor = objectValue(data.next_page_cursor)
      const cursorKey = JSON.stringify(nextCursor)
      if (Object.keys(nextCursor).length === 0 || visitedCursorKeys.has(cursorKey)) {
        throw new ArkmePluginError(
          'directory-contact-pagination-invalid', '私聊联系人分页响应不完整', true, 502,
        )
      }
      visitedCursorKeys.add(cursorKey)
      pageCursor = nextCursor
    }
    if (!directComplete) {
      throw new ArkmePluginError(
        'directory-contact-pagination-limit', '私聊联系人超过安全分页上限', true, 502,
      )
    }
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !error.retryable || error.recovery?.owner !== 'host' || options.signal?.aborted) throw error
      return { descriptors: [...descriptorsByUserId.values()], coverage: 'partial' }
    }
    return { descriptors: [...descriptorsByUserId.values()], coverage: 'complete' }
  }

  private async sealSnapshotCursor(section: 'contacts' | 'bots', offset: number, userID: number, snapshotID: string): Promise<string> {
    const payload = `${section}:${userID}:${snapshotID}:${offset}`
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest('base64url')
    return `arkme-directory-snapshot-v1.${section}.${snapshotID}.${offset}.${signature}`
  }

  private async openSnapshotCursor(section: 'contacts' | 'bots', cursor: string | undefined, userID: number): Promise<{ offset: number; snapshotID: string } | undefined> {
    if (!cursor) return undefined
    const match = /^arkme-directory-snapshot-v1\.(contacts|bots)\.([0-9a-f-]{36})\.([0-9]+)\.([A-Za-z0-9_-]+)$/.exec(cursor)
    if (match === null || match[1] !== section) throw new ArkmePluginError('directory-cursor-invalid', '联系人目录分页游标无效', false)
    const offset = Number(match[3])
    const expected = await this.sealSnapshotCursor(section, offset, userID, match[2]!)
    const supplied = Buffer.from(cursor)
    const expectedBytes = Buffer.from(expected)
    if (!Number.isSafeInteger(offset) || supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) throw new ArkmePluginError('directory-cursor-invalid', '联系人目录分页游标无效或与当前账号不匹配', false, 403)
    return { offset, snapshotID: match[2]! }
  }

  private async contactIdentity(
    targetUserId: RecordOwnerId,
    remark: string,
    profile: ArkmePublicProfile | undefined,
    session: ArkmeSessionCredentials,
    displayNameSnapshot?: string,
  ): Promise<Pick<ContactDirectoryRefEntry, 'displayName' | 'nickname' | 'remark' | 'accountName' | 'avatarRef' | 'avatarFallback'>> {
    const nickname = profile?.nickname?.trim() ?? ''
    const accountName = profile?.accountName?.trim() ?? ''
    const displayName = remark || nickname || accountName || displayNameSnapshot?.trim() || '联系人'
    const avatarRef = profile?.avatarUrl === undefined || typeof targetUserId !== 'number'
      ? undefined
      : await this.profile.sealProfileImageRef(session.userId, targetUserId)
    return {
      displayName, nickname, remark,
      ...(accountName === '' ? {} : { accountName }),
      ...(avatarRef === undefined ? {} : { avatarRef }),
      ...(profile?.avatarFallback === undefined ? {} : { avatarFallback: profile.avatarFallback }),
    }
  }

  private async resolveContactRef(contactRef: string): Promise<{
    session: ArkmeSessionCredentials; entry: ContactDirectoryRefEntry
  }> {
    const session = await this.runtime.requireSession()
    this.pruneContactRefs()
    const normalized = contactRef.trim()
    if (!CONTACT_DIRECTORY_REF_PATTERN.test(normalized)) {
      throw new ArkmePluginError('directory-contact-ref-invalid', '联系人目录引用无效，请刷新后重试', false)
    }
    const entry = this.contactRefs.get(normalized)
    if (entry === undefined) {
      throw new ArkmePluginError('directory-contact-ref-expired', '联系人目录引用已过期，请刷新后重试', false, 410)
    }
    if (entry.viewerUserId !== session.userId) {
      throw new ArkmePluginError('directory-contact-ref-account-mismatch', '联系人目录引用与当前账号不匹配', false, 403)
    }
    return { session, entry }
  }

  private pruneContactRefs(): void {
    const now = Date.now()
    for (const [ref, entry] of this.contactRefs) {
      if (entry.expiresAtMillis <= now) this.contactRefs.delete(ref)
    }
    while (this.contactRefs.size > CONTACT_DIRECTORY_REF_CAP) {
      const oldest = this.contactRefs.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.contactRefs.delete(oldest)
    }
  }

}
