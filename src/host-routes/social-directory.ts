import { type HostRouteContext, type HostRouteTable, booleanParam, botAvatarParam, botManageUpdateInputParam, botProviderParam, browserUserBanRecord, browserUserBanSnapshot, directoryLimitParam, directorySectionParam, numberParam, optionalPositiveIntegerParam, requiredBooleanParam, stringListParam, stringParam } from './types.js'
import type { ContactRemarkSourceKind } from '../contact-remark.js'
import type { ArkmeContactRemarkTarget } from '../contracts/teams.js'
import type { ExploreQuery, ExploreMutation } from '../explore-contract.js'
import { readDirectoryPage } from '../directory-reader.js'
import { ArkmePluginError } from '../arkme-service.js'

const REMARK_SOURCE_KINDS = new Set<ContactRemarkSourceKind>([
  'direct_chat', 'contact', 'group_member', 'team_visitor', 'team_colleague',
])

function parseContactRemarkTarget(raw: Record<string, unknown>): ArkmeContactRemarkTarget {
  const kind = raw.kind
  if (kind === 'contact') {
    const contactRef = typeof raw.contactRef === 'string' ? raw.contactRef.trim() : ''
    if (contactRef === '') throw new ArkmePluginError('contact-remark-target-invalid', '缺少 contactRef', false, 400)
    return { kind: 'contact', contactRef }
  }
  if (kind === 'source') {
    const sourceRef = typeof raw.sourceRef === 'string' ? raw.sourceRef.trim() : ''
    if (sourceRef === '') throw new ArkmePluginError('contact-remark-target-invalid', '缺少 sourceRef', false, 400)
    return { kind: 'source', sourceRef }
  }
  if (kind === 'member') {
    const sourceRef = typeof raw.sourceRef === 'string' ? raw.sourceRef.trim() : ''
    const memberRef = typeof raw.memberRef === 'string' ? raw.memberRef.trim() : ''
    if (sourceRef === '' || memberRef === '') throw new ArkmePluginError('contact-remark-target-invalid', '缺少群成员引用', false, 400)
    return { kind: 'member', sourceRef, memberRef }
  }
  if (kind === 'team-person') {
    const conversationRef = typeof raw.conversationRef === 'string' ? raw.conversationRef.trim() : ''
    const personRef = typeof raw.personRef === 'string' && raw.personRef.trim() !== '' ? raw.personRef.trim() : undefined
    if (conversationRef === '') throw new ArkmePluginError('contact-remark-target-invalid', '缺少团队对话引用', false, 400)
    return { kind: 'team-person', conversationRef, ...(personRef === undefined ? {} : { personRef }) }
  }
  if (kind === 'user') {
    const userId = raw.userId
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
      throw new ArkmePluginError('contact-remark-target-invalid', 'userId 必须为正整数', false, 400)
    }
    const rawSourceKind = typeof raw.sourceKind === 'string' && raw.sourceKind.trim() !== ''
      ? raw.sourceKind.trim() as ContactRemarkSourceKind
      : undefined
    if (rawSourceKind !== undefined && !REMARK_SOURCE_KINDS.has(rawSourceKind)) {
      throw new ArkmePluginError('contact-remark-target-invalid', '不支持的 sourceKind', false, 400)
    }
    const sourceRef = typeof raw.sourceRef === 'string' && raw.sourceRef.trim() !== '' ? raw.sourceRef.trim() : undefined
    return {
      kind: 'user',
      userId,
      ...(rawSourceKind === undefined ? {} : { sourceKind: rawSourceKind }),
      ...(sourceRef === undefined ? {} : { sourceRef }),
    }
  }
  throw new ArkmePluginError('contact-remark-target-invalid', '不支持的备注目标类型', false, 400)
}

async function handleIdentityPersonReadGroup(ctx: HostRouteContext): Promise<unknown> {
const { service, operation, params, requestSignal } = ctx
const scope = stringParam(params, 'accountScope'), kind = stringParam(params, 'kind')
      const read = (scope: string, target: import('../identity-share-contract.js').IdentityShareTarget, signal?: AbortSignal) => {
        if (operation !== 'identity.person.read') return service.identityShareLink(scope, target, signal)
        const includeAccountName = params.includeAccountName === undefined ? undefined : requiredBooleanParam(params, 'includeAccountName')
        for (const key of ['cacheOnly', 'forceRefresh']) if (params[key] !== undefined && typeof params[key] !== 'boolean') throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项无效', false, 400)
        if (params.cacheOnly === true && params.forceRefresh === true) throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项冲突', false, 400)
        if (includeAccountName === false) {
          if (params.cacheOnly === true || params.forceRefresh === true) throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项冲突', false, 400)
          return service.identityPersonProfile(scope, target, signal, false)
        }
        if (includeAccountName === true && params.cacheOnly === undefined && params.forceRefresh === undefined) return service.identityPersonProfile(scope, target, signal, true)
        return params.cacheOnly === undefined && params.forceRefresh === undefined ? service.identityPersonProfile(scope, target, signal)
          : service.identityPersonProfile(scope, target, signal, { cacheOnly: params.cacheOnly === true, forceRefresh: params.forceRefresh === true })
      }
      if (kind === 'self') return await read(scope, { kind }, requestSignal)
      if (kind === 'person') return await read(scope, { kind, userId: numberParam(params, 'userId', 0) }, requestSignal)
      if (kind === 'contact') return await read(scope, { kind, contactRef: stringParam(params, 'contactRef') }, requestSignal)
      if (kind === 'member') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef'), memberRef: stringParam(params, 'memberRef') }, requestSignal)
      if (kind === 'author') return await read(scope, { kind, authorRef: stringParam(params, 'authorRef') }, requestSignal)
      if (kind === 'source') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef') }, requestSignal)
      if (kind === 'member-event') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef'), eventId: stringParam(params, 'eventId') }, requestSignal)
      if (kind === 'team-person') return await read(scope, { kind, conversationRef: stringParam(params, 'conversationRef'), ...(typeof params.personRef === 'string' ? { personRef: params.personRef } : {}) }, requestSignal)
      throw new ArkmePluginError('identity-share-target-invalid', '名片目标无效', false, 400)
}

export const socialDirectoryHostRoutes: HostRouteTable = {
  'explore.settings': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreSettings(params.module, requestSignal, {part:params.part,expectedAccountScope:params.expectedAccountScope})
  },
  'explore.settings.save': (ctx) => {
const { service, params, requestSignal } = ctx
return service.saveExploreSettings(params, requestSignal)
  },
  'people.identities': (ctx) => {
const { service, params, requestSignal } = ctx
return service.peopleIdentities(params.action, params, requestSignal)
  },
  'people.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.peopleList(params.source, requestSignal, params.cursor, params.query)
  },
  'people.open-chat': (ctx) => {
const { service, params, requestSignal } = ctx
return service.peopleOpenChat(stringParam(params, 'ref'), requestSignal)
  },
  'relations.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.relationPage(params as Omit<ExploreQuery,'module'>, requestSignal)
  },
  'relations.records': (ctx) => {
const { service, params, requestSignal } = ctx
return service.relationRecords({ref:typeof params.ref==='string'?params.ref:'',...(typeof params.cursor==='string'?{cursor:params.cursor}:{})},requestSignal)
  },
  'explore.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.explorePage(params as unknown as ExploreQuery, requestSignal)
  },
  'explore.detail': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreDetail(stringParam(params, 'ref'), typeof params.cursor === 'string' ? params.cursor : undefined, requestSignal, params.part === 'overview' || params.part === 'records' ? params.part : undefined)
  },
  'explore.enrich': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreEnrich(params.refs, requestSignal)
  },
  'explore.mutate': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreMutate(params as unknown as ExploreMutation, requestSignal)
  },
  'explore.record-entities': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreRecordEntities(stringParam(params, 'recordUid'), requestSignal)
  },
  'explore.source': (ctx) => {
const { service, params, requestSignal } = ctx
return service.exploreSource(stringParam(params, 'ref'), requestSignal)
  },
  'user-ban.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return browserUserBanSnapshot(await service.userBanStatus(
      stringParam(params, 'sourceRef'), requestSignal,
    ))
  },
  'user-ban.ban': async (ctx) => {
const { service, params, requestSignal } = ctx
return browserUserBanRecord(await service.banPrivateChatUser(
      stringParam(params, 'sourceRef'), stringParam(params, 'remark'), requestSignal,
    ))
  },
  'user-ban.unban': async (ctx) => {
const { service, params, requestSignal } = ctx
return browserUserBanRecord(await service.unbanPrivateChatUser(
      stringParam(params, 'sourceRef'), stringParam(params, 'remark'), requestSignal,
    ))
  },
  'contacts.search': async (ctx) => {
const { service, params } = ctx
return await service.searchContact(stringParam(params, 'identifier'))
  },
  'contacts.team-join': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.joinContactTeam(stringParam(params, 'jotmoId'), stringParam(params, 'requestUid'), requestSignal, stringParam(params, 'expectedAccountKey') || undefined)
  },
  'contacts.add': async (ctx) => {
const { service, params } = ctx
return await service.addContact(stringParam(params, 'contactRef'), {
      ...(stringParam(params, 'remark').trim() === '' ? {} : { remark: stringParam(params, 'remark') }),
      ...(stringParam(params, 'requestUid').trim() === '' ? {} : { requestUid: stringParam(params, 'requestUid') }),
    })
  },
  'private-interaction.summary': async (ctx) => {
const { service, params, requestSignal } = ctx
const sourceRef = stringParam(params, 'sourceRef').trim()
      if (sourceRef === '') throw new ArkmePluginError('interaction-source-invalid', '请选择一个私聊联系人', false, 400)
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      return await service.privateInteractionSummary(sourceRef, {
        ...(params.background === true ? { background: true } : {}),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'private-interaction.directory': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursor = stringParam(params, 'cursor').trim()
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      return await service.privateInteractionDirectory({
        ...(params?.background === true ? { background: true } : {}),
        limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 100)))),
        ...(cursor === '' ? {} : { cursor }),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'private-interaction.query': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursor = stringParam(params, 'cursor').trim()
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      const sourceRef = stringParam(params, 'sourceRef').trim()
      return await service.queryPrivateInteractions({
        ...(sourceRef === '' ? {} : { sourceRef }),
        ...(params.unreadOnly === undefined ? {} : { unreadOnly: booleanParam(params, 'unreadOnly') }),
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 30)))),
        ...(cursor === '' ? {} : { cursor }),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'directory.list': async (ctx) => {
const { service, params, requestSignal, teamService } = ctx
const countOnly = booleanParam(params, 'countOnly')
      const cursor = stringParam(params, 'cursor').trim()
      const section = directorySectionParam(params)
      const options = {
        limit: countOnly ? 0 : directoryLimitParam(params),
        ...(countOnly ? { countOnly: true } : {}),
        ...(!countOnly && cursor !== '' ? { cursor } : {}),
        ...(booleanParam(params, 'refresh') ? { refresh: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      }
      return await readDirectoryPage(service, teamService, section, options)
  },
  'directory.contact.profile': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.directoryContactProfile(
      stringParam(params, 'contactRef').trim(),
      requestSignal,
    )
  },
  'directory.contact.remark.update': async (ctx) => {
const { service, params, requestSignal } = ctx
if (typeof params.remark !== 'string') throw new ArkmePluginError('directory-contact-remark-invalid', '备注必须为文本', false, 400)
      return await service.updateDirectoryContactRemark(stringParam(params, 'contactRef').trim(), params.remark, requestSignal)
  },
  'contacts.remark.get': async (ctx) => {
    const { service, params, requestSignal } = ctx
    const rawTarget = params.target
    if (!rawTarget || typeof rawTarget !== 'object' || Array.isArray(rawTarget)) {
      throw new ArkmePluginError('contact-remark-target-invalid', '缺少备注目标', false, 400)
    }
    const target = parseContactRemarkTarget(rawTarget as Record<string, unknown>)
    return await service.previewContactRemarkTarget(target, requestSignal)
  },
  'contacts.remark.set': async (ctx) => {
    const { service, params, requestSignal } = ctx
    const rawTarget = params.target
    if (!rawTarget || typeof rawTarget !== 'object' || Array.isArray(rawTarget)) {
      throw new ArkmePluginError('contact-remark-target-invalid', '缺少备注目标', false, 400)
    }
    const action = params.action
    if (action !== 'set' && action !== 'clear') {
      throw new ArkmePluginError('directory-contact-remark-invalid-action', '备注操作必须为 set 或 clear', false, 400)
    }
    if (typeof params.remark !== 'string') {
      throw new ArkmePluginError('directory-contact-remark-invalid', '备注必须为文本', false, 400)
    }
    const target = parseContactRemarkTarget(rawTarget as Record<string, unknown>)
    let expectedRevision: number | undefined
    if (params.expectedRevision !== undefined && params.expectedRevision !== null) {
      if (typeof params.expectedRevision !== 'number' || !Number.isSafeInteger(params.expectedRevision) || params.expectedRevision < 0) {
        throw new ArkmePluginError('directory-contact-remark-revision-invalid', '备注版本号无效', false, 400)
      }
      expectedRevision = params.expectedRevision
    }
    const requestId = typeof params.requestId === 'string' && params.requestId.trim() !== ''
      ? params.requestId.trim()
      : undefined
    return await service.setContactRemark(target, {
      action,
      remark: params.remark,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
      ...(requestId === undefined ? {} : { requestId }),
    }, requestSignal)
  },
  'contacts.remarks.batch-get': async (ctx) => {
    const { service, params, requestSignal } = ctx
    const rawIds = params.userIds
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 200) {
      throw new ArkmePluginError('contact-remarks-batch-invalid', 'userIds 必须为 1 至 200 个正整数', false, 400)
    }
    const userIds = rawIds.map(value => {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new ArkmePluginError('contact-remarks-batch-invalid', 'userIds 每一项必须为正整数', false, 400)
      }
      return value
    })
    return await service.batchGetContactRemarks(userIds, requestSignal)
  },
  'directory.contact.world': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.directoryContactWorld(
      stringParam(params, 'contactRef').trim(),
      {
        limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'directory.contact.open-chat': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openDirectoryContactChat(
      stringParam(params, 'contactRef').trim(),
      requestSignal,
    )
  },
  'directory.group.open-chat': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openDirectoryGroupChat(
      stringParam(params, 'sourceRef').trim(),
      requestSignal,
    )
  },
  'directory.bot.open-chat': async (ctx) => {
const { service, params, requestSignal } = ctx
const restoreVisibility = typeof params.restoreVisibility === 'boolean' ? params.restoreVisibility : undefined
const expectedChatSourceKey = typeof params.expectedChatSourceKey === 'string' && params.expectedChatSourceKey.trim() !== ''
  ? params.expectedChatSourceKey.trim()
  : undefined
return await service.openBotChat(
      stringParam(params, 'botRef').trim(), {
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(restoreVisibility === undefined ? {} : { restoreVisibility }),
        ...(expectedChatSourceKey === undefined ? {} : { expectedChatSourceKey }),
      },
    )
  },
  'bots.private-chat.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openBotPrivateChat(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.refresh': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.refreshBotPrivateChat(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.history.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readBotPrivateChatHistory(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.directory': async (ctx) => {
const { service, requestSignal } = ctx
return await service.listBotPrivateChatDirectory(
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.send': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sendBotPrivateChatMessage(
      stringParam(params, 'botRef').trim(), stringParam(params, 'content'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.mark-read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.markBotPrivateChatRead(
      stringParam(params, 'botRef').trim(), numberParam(params, 'sequence', 0),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'group.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createGroup(
      stringParam(params, 'title'),
      stringParam(params, 'clientMutationId'),
      {
        ...(params.isPublic === undefined ? {} : { isPublic: requiredBooleanParam(params, 'isPublic') }),
        ...(params.introduction === undefined ? {} : { introduction: stringParam(params, 'introduction') }),
        ...(params.accountScope === undefined ? {} : { accountScope: stringParam(params, 'accountScope') }),
        ...(typeof params.ownerTeamRef === 'string' && params.ownerTeamRef.trim() !== '' ? { ownerTeamRef: params.ownerTeamRef.trim() } : {}),
        ...(typeof params.internalTeamRef === 'string' && params.internalTeamRef.trim() !== '' ? { internalTeamRef: params.internalTeamRef.trim() } : {}),
        ...(requestSignal ? { signal: requestSignal } : {}),
      },
    )
  },
  'group.private.context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.privateGroupContext({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope') }, requestSignal)
  },
  'identity.person.read': handleIdentityPersonReadGroup,
  'identity.share.link': handleIdentityPersonReadGroup,
  'identity.share.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.identityShareRead(stringParam(params, 'accountScope'), stringParam(params, 'url'), requestSignal)
  },
  'identity.share.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.identityShareOpen(stringParam(params, 'accountScope'), stringParam(params, 'url'), params.expectedUserId === undefined ? undefined : numberParam(params, 'expectedUserId', 0), requestSignal)
  },
  'identity.share.join': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.identityShareJoin(stringParam(params, 'accountScope'), stringParam(params, 'url'), requestSignal)
  },
  'group.private.people': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.privateGroupPeople({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}) }, requestSignal)
  },
  'group.private.matches': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.privateGroupMatches({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), personRefs: stringListParam(params, 'personRefs') }, requestSignal)
  },
  'group.private.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createGroupFromPrivate({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), personRefs: stringListParam(params, 'personRefs'), title: stringParam(params, 'title'), clientMutationId: stringParam(params, 'clientMutationId'), isPublic: requiredBooleanParam(params, 'isPublic'), allowDuplicate: requiredBooleanParam(params, 'allowDuplicate'), allowUnchecked: requiredBooleanParam(params, 'allowUnchecked') }, requestSignal)
  },
  'social.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publicSocialRead(params as unknown as import('../public-social-contract.js').PublicSocialReadInput, requestSignal)
  },
  'social.write': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publicSocialWrite(params as unknown as import('../public-social-contract.js').PublicSocialWriteInput, requestSignal)
  },
  'social.groups.requests': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publicGroupJoinRequests(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), stringParam(params, 'cursor') || undefined, requestSignal)
  },
  'social.groups.requests.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.resolvePublicGroupJoinRequest(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), stringParam(params, 'requestRef'), requiredBooleanParam(params, 'approved'), requestSignal)
  },
  'social.groups.query': async (ctx) => {
const { service, params, requestSignal } = ctx
const userId = optionalPositiveIntegerParam(params, 'userId')
      const ownerTeamId = typeof params.ownerTeamId === 'string' && params.ownerTeamId.trim() !== '' ? params.ownerTeamId.trim() : undefined
      const relation = params.relation
      if (relation !== undefined && relation !== 'created' && relation !== 'joined') throw new ArkmePluginError('public-social-query-invalid', '群聊查询范围无效', false, 400)
      return await service.queryPublicGroups({ accountScope: stringParam(params, 'accountScope'), query: stringParam(params, 'query'), cursor: stringParam(params, 'cursor'), ...(userId ? { userId } : {}), ...(ownerTeamId ? { ownerTeamId } : {}), ...(relation ? { relation } : {}) }, requestSignal)
  },
  'social.groups.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readPublicGroup(stringParam(params, 'chatSessionUid'), stringParam(params, 'accountScope'), requestSignal)
  },
  'social.groups.join': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.joinPublicGroup(
      stringParam(params, 'chatSessionUid'),
      stringParam(params, 'requestUid'),
      stringParam(params, 'accountScope'),
      requestSignal,
      typeof params.joinAsTeamRef === 'string' && params.joinAsTeamRef.trim() !== ''
        ? { joinAsTeamRef: params.joinAsTeamRef.trim(), ...(typeof params.inviteNote === 'string' ? { inviteNote: params.inviteNote } : {}) }
        : undefined,
    )
  },
  'social.groups.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openPublicGroup(stringParam(params, 'chatSessionUid'), stringParam(params, 'accountScope'), requestSignal)
  },
  'social.groups.settings': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publicGroupSettings(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requestSignal)
  },
  'social.groups.settings.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setPublicGroup(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isPublic'), stringParam(params, 'introduction'), requestSignal)
  },
  'social.groups.showcase.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setPublicGroupShowcase(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isShown'), requestSignal)
  },
  'social.people.query': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursor = optionalPositiveIntegerParam(params, 'cursor')
      return await service.queryPublicPeople({ accountScope: stringParam(params, 'accountScope'), query: stringParam(params, 'query'), ...(cursor ? { cursor } : {}) }, requestSignal)
  },
  'social.people.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readPublicPerson(optionalPositiveIntegerParam(params, 'userId'), stringParam(params, 'accountScope'), requestSignal)
  },
  'social.people.listing.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setPublicPerson(stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isListed'), stringParam(params, 'introduction'), requestSignal)
  },
  'social.people.chat': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openPublicPerson(numberParam(params, 'userId', 0), stringParam(params, 'accountScope'), requestSignal)
  },
  'bots.create': async (ctx) => {
const { service, params } = ctx
const avatar = botAvatarParam(params)
      return await service.createBotSummary({
        name: stringParam(params, 'name'),
        provider: botProviderParam(params),
        ...(stringParam(params, 'requestUid').trim() === '' ? {} : { requestUid: stringParam(params, 'requestUid').trim() }),
        ...(stringParam(params, 'description').trim() === ''
          ? {}
          : { description: stringParam(params, 'description') }),
        ...(avatar === '' ? {} : { avatar }),
      })
  },
  'bots.list': async (ctx) => {
const { service, requestSignal } = ctx
return await service.listBots(requestSignal === undefined ? {} : { signal: requestSignal })
  },
  'bots.manage.profile': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.manageBotProfile(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.manage.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateManagedBot(
      stringParam(params, 'botRef').trim(), botManageUpdateInputParam(params), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.manage.reveal-token': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.revealManagedBotToken(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.manage.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deleteManagedBot(
      stringParam(params, 'botRef').trim(), stringParam(params, 'confirmationName'), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.notification.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.botNotificationPreference(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'bots.private-chat.notification.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateBotNotificationPreference(
      stringParam(params, 'botRef').trim(), booleanParam(params, 'muted'), requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'group.common.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listCommonGroups(stringParam(params, 'sourceRef'), {
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}),
    })
  },
  'group.common.sync': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.syncCommonGroups(stringParam(params, 'sourceRef'), requestSignal)
  },
  'group.members': async (ctx) => {
const { service, params } = ctx
return await service.listGroupMembers(
      stringParam(params, 'sourceRef'),
      { activeOnly: params.activeOnly !== false },
    )
  },
  'group.member-candidates': async (ctx) => {
const { service, params } = ctx
return await service.listGroupMemberCandidates(
      stringParam(params, 'sourceRef'),
      {
        ...(stringParam(params, 'query') === '' ? {} : { query: stringParam(params, 'query') }),
        limit: numberParam(params, 'limit', 20),
        ...(stringListParam(params, 'groupSourceRefs').length === 0 ? {} : { groupSourceRefs: stringListParam(params, 'groupSourceRefs') }),
      },
    )
  },
  'group.invite-preview': async (ctx) => {
const { service, params } = ctx
return await service.groupInvitePreview(
      stringParam(params, 'sourceRef'),
    )
  },
  'group.members.add': async (ctx) => {
const { service, params } = ctx
return await service.addGroupMembers(
      stringParam(params, 'sourceRef'),
      stringListParam(params, 'candidateRefs'),
    )
  },
  'group.self-nickname': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.groupSelfNickname(stringParam(params, 'sourceRef').trim(), requestSignal)
  },
  'group.self-nickname.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setGroupSelfNickname(stringParam(params, 'sourceRef').trim(), stringParam(params, 'nickname'), requestSignal)
  },
  'group.member-remove': async (ctx) => {
const { service, params, requestSignal } = ctx
if ((params.preventRejoin !== undefined && typeof params.preventRejoin !== 'boolean')
        || (params.purgeMessages !== undefined && typeof params.purgeMessages !== 'boolean')
        || (params.clientOperationUid !== undefined && typeof params.clientOperationUid !== 'string')) {
        throw new ArkmePluginError('group-member-remove-invalid', '移除成员参数无效', false, 400)
      }
      const clientOperationUid = stringParam(params, 'clientOperationUid').trim()
      return await service.removeGroupMember(
        stringParam(params, 'sourceRef').trim(),
        stringParam(params, 'memberRef').trim(),
        {
          preventRejoin: params.preventRejoin === true,
          ...(params.purgeMessages === undefined ? {} : { purgeMessages: params.purgeMessages === true }),
          ...(clientOperationUid === '' ? {} : { clientOperationUid }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
  },
  'group.moderation.purge-member-messages': async (ctx) => {
const { service, params, requestSignal } = ctx
if ((params.memberRef !== undefined && typeof params.memberRef !== 'string')
        || (params.retroactivePurgeRef !== undefined && typeof params.retroactivePurgeRef !== 'string')
        || (params.clientOperationUid !== undefined && typeof params.clientOperationUid !== 'string')) {
        throw new ArkmePluginError('group-member-purge-invalid', '撤回成员消息参数无效', false, 400)
      }
      const memberRef = stringParam(params, 'memberRef').trim()
      const retroactivePurgeRef = stringParam(params, 'retroactivePurgeRef').trim()
      const clientOperationUid = stringParam(params, 'clientOperationUid').trim()
      return await service.purgeGroupMemberMessages(
        stringParam(params, 'sourceRef').trim(),
        {
          ...(memberRef === '' ? {} : { memberRef }),
          ...(retroactivePurgeRef === '' ? {} : { retroactivePurgeRef }),
          ...(clientOperationUid === '' ? {} : { clientOperationUid }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
  },
  'group.moderation.logs': async (ctx) => {
const { service, params, requestSignal } = ctx
if ((params.cursor !== undefined && typeof params.cursor !== 'string')
        || (params.limit !== undefined && (typeof params.limit !== 'number' || !Number.isFinite(params.limit)))) {
        throw new ArkmePluginError('group-moderation-logs-invalid', '管理操作记录分页参数无效', false, 400)
      }
      const cursor = stringParam(params, 'cursor').trim()
      return await service.listGroupModerationLogs(
        stringParam(params, 'sourceRef').trim(),
        {
          ...(cursor === '' ? {} : { cursor }),
          limit: numberParam(params, 'limit', 30),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
  },
  'group.join-restrictions': async (ctx) => {
const { service, params, requestSignal } = ctx
if ((params.cursor !== undefined && typeof params.cursor !== 'string')
        || (params.limit !== undefined && (typeof params.limit !== 'number' || !Number.isFinite(params.limit)))) {
        throw new ArkmePluginError('join-restrictions-invalid', '限制名单分页参数无效', false, 400)
      }
      const cursor = stringParam(params, 'cursor').trim()
      return await service.listGroupJoinRestrictions(
        stringParam(params, 'sourceRef').trim(),
        {
          ...(cursor === '' ? {} : { cursor }),
          limit: numberParam(params, 'limit', 30),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
  },
  'group.join-restriction.set': async (ctx) => {
const { service, params, requestSignal } = ctx
if (typeof params.restricted !== 'boolean') {
        throw new ArkmePluginError('join-restriction-invalid', '加入限制参数无效', false, 400)
      }
      return await service.setGroupJoinRestriction(
        stringParam(params, 'sourceRef').trim(),
        stringParam(params, 'memberRef').trim(),
        params.restricted,
        { ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
      )
  },
  'group.bots': async (ctx) => {
const { service, params } = ctx
return await service.listGroupBots(
      stringParam(params, 'sourceRef'),
    )
  },
  'group.bot.add': async (ctx) => {
const { service, params } = ctx
return await service.addGroupBot(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'botRef'),
    )
  },
  'group.bot.remove': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.removeGroupBot(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'botRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'group.settings': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.groupSettings(stringParam(params, 'sourceRef'), requestSignal)
  },
  'group.notification.set': async (ctx) => {
const { service, params } = ctx
return await service.setGroupMessageDnd(
      stringParam(params, 'sourceRef'),
      params.enabled === true,
    )
  },
  'group.rename': async (ctx) => {
const { service, params } = ctx
return await service.renameGroup(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'title'),
    )
  },
  'group.leave': async (ctx) => {
const { service, params } = ctx
return await service.leaveGroup(stringParam(params, 'sourceRef'))
  },
  'group.dissolve': async (ctx) => {
const { service, params } = ctx
return await service.dissolveGroup(stringParam(params, 'sourceRef'))
  },
  'group.owner.transfer': async (ctx) => {
const { service, params, requestSignal } = ctx
const targetOwnerKind = stringParam(params, 'targetOwnerKind')
      if (targetOwnerKind !== 'team' && targetOwnerKind !== 'user') throw new ArkmePluginError('group-transfer-invalid', '目标群主类型无效', false, 400)
      return await service.transferGroupOwner(
        stringParam(params, 'sourceRef'),
        {
          targetOwnerKind,
          ...(typeof params.targetTeamRef === 'string' && params.targetTeamRef.trim() !== '' ? { targetTeamRef: params.targetTeamRef.trim() } : {}),
          shareHistoryWithTeam: params.shareHistoryWithTeam !== false,
          ...(typeof params.keepPersonalMember === 'boolean' ? { keepPersonalMember: params.keepPersonalMember } : {}),
          ...(typeof params.keepOldTeamMember === 'boolean' ? { keepOldTeamMember: params.keepOldTeamMember } : {}),
        },
        requestSignal,
      )
  },
  'group.internal.candidates': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountScope = typeof params.accountScope === 'string' ? params.accountScope : undefined
return await service.listInternalGroupCandidates(stringParam(params, 'sourceRef'), requestSignal, ...(accountScope !== undefined ? [{ accountScope }] as const : [] as const))
  },
  'group.internal.bind': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountScope = typeof params.accountScope === 'string' ? params.accountScope : undefined
return await service.bindInternalGroup(stringParam(params, 'sourceRef'), stringParam(params, 'teamId'), requestSignal, ...(accountScope !== undefined ? [{ accountScope }] as const : [] as const))
  },
  'group.internal.unbind': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountScope = typeof params.accountScope === 'string' ? params.accountScope : undefined
return await service.unbindInternalGroup(stringParam(params, 'sourceRef'), requestSignal, ...(accountScope !== undefined ? [{ accountScope }] as const : [] as const))
  },
  'group.report': async (ctx) => {
const { service, params } = ctx
return await service.reportGroup(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'reason'),
    )
  },
  'directory.preferences.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), undefined, false, requestSignal)
  },
  'directory.preferences.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), params.entries ?? {}, false, requestSignal)
  },
  'directory.preferences.migrate': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), params.entries ?? {}, true, requestSignal)
  },
  'dingtalk.bound.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dingTalkBoundStatus(
      Array.isArray(params.bindingIds) ? params.bindingIds.filter((x): x is string => typeof x === 'string') : [],
      requestSignal,
    )
  },
  'dingtalk.bound.list-by-session': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dingTalkBoundListBySession(
      stringParam(params, 'sourceRef').trim(),
      requestSignal,
    )
  },
  'dingtalk.bound.list-by-speaker': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dingTalkBoundListBySpeaker(
      stringParam(params, 'speakerRef').trim(),
      requestSignal,
    )
  },
  'dingtalk.bound.messages': async (ctx) => {
const { service, params, requestSignal } = ctx
const q = stringParam(params, 'q').trim()
      const cursor = stringParam(params, 'cursor').trim()
      const from = typeof params.from === 'number' && Number.isSafeInteger(params.from) && params.from > 0 ? params.from : undefined
      const to = typeof params.to === 'number' && Number.isSafeInteger(params.to) && params.to > 0 ? params.to : undefined
      const limit = typeof params.limit === 'number' && Number.isSafeInteger(params.limit) ? params.limit : 50
      return await service.dingTalkBoundMessages({
        bindingId: stringParam(params, 'bindingId').trim(),
        ...(q ? { q } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(cursor ? { cursor } : {}),
        limit,
      }, requestSignal)
  },
  'dingtalk.bound.peer-action': async (ctx) => {
const { service, params, requestSignal } = ctx
const rawAction = stringParam(params, 'action').trim()
      if (rawAction !== 'hide' && rawAction !== 'unhide' && rawAction !== 'report_wrong_person') {
        throw new ArkmePluginError('dingtalk-archive-invalid-param', '操作参数无效', false, 400)
      }
      return await service.dingTalkBoundPeerAction(stringParam(params, 'bindingId').trim(), rawAction, requestSignal)
  },
  'dingtalk.bound.upgrade': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dingTalkBoundUpgrade(
      stringParam(params, 'bindingId').trim(),
      typeof params.counterpartUserId === 'number' && Number.isSafeInteger(params.counterpartUserId) ? params.counterpartUserId : 0,
      requestSignal,
    )
  },
  'dingtalk.bound.unbind': async (ctx) => {
const { service, params, requestSignal } = ctx
await service.dingTalkBoundUnbind(stringParam(params, 'bindingId').trim(), requestSignal)
      return { ok: true }
  },
}
