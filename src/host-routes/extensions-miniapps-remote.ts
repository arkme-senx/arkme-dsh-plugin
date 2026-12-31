import { type HostRouteContext, type HostRouteTable, enrichExtensionAuthors, enrichExtensionPageAuthors, extensionCatalogSortParam, extensionEditableVisibilityParam, extensionVisibilityParam, isSensitiveTeamIdLaunchParamKey, numberParam, requireDesktopQuarantine, requireExtensionInstallTasks, requireExtensionManager, requireExtensionRuntime, requireOwnedExtensionInventory, requireRemoteHost, requiredBooleanParam, resolveMarketReader, sanitizeMiniAppSessionForRenderer, stringListParam, stringParam } from './types.js'
import { ArkmePluginError } from '../arkme-service.js'
import { createTeamDataSpaceHostOwner } from '../extensions/team-data-spaces.js'
import { createTeamMiniAppAdminHostOwner } from '../extensions/team-miniapp-admin.js'
import type { ArkmeTeamDataSpaceCollectionGrant } from '../extensions/types.js'
import type { DesktopMiniAppGrantInput } from '../miniapps/desktop-runtime.js'
import { isOfficialCommonGroupsMiniAppExtensionId } from '../miniapps/official-conversation-tools.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION, type DesktopMiniAppConversationContext } from '../miniapps/types.js'

function expectedUserIdFromAccountKey(params: Record<string, unknown>): number | undefined {
  const raw = stringParam(params, 'expectedAccountKey').trim()
  const idx = raw.indexOf(':')
  if (idx <= 0) return undefined
  const num = Number(raw.slice(idx + 1))
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

function resolveTeamDataSpaceOwner(ctx: HostRouteContext) {
  const { service } = ctx
  const reader = resolveMarketReader(ctx)
  return createTeamDataSpaceHostOwner({
    resolveTeamRefs: async (refs, signal) => {
      if (typeof service.resolveMiniAppTeamGrantRefs !== 'function') {
        throw new ArkmePluginError('team-data-space-team-unavailable', '当前桌面服务暂不支持解析团队引用', true, 503)
      }
      return await service.resolveMiniAppTeamGrantRefs(refs, signal)
    },
    client: reader,
  })
}

function resolveTeamMiniAppAdminOwner(ctx: HostRouteContext) {
  const { service } = ctx
  const reader = resolveMarketReader(ctx)
  return createTeamMiniAppAdminHostOwner({
    resolveTeamRefs: async (refs, signal) => {
      if (typeof service.resolveMiniAppTeamGrantRefs !== 'function') {
        throw new ArkmePluginError('miniapp-team-admin-unavailable', '当前桌面服务暂不支持解析团队引用', true, 503)
      }
      return await service.resolveMiniAppTeamGrantRefs(refs, signal)
    },
    ...(typeof service.projectMiniAppGrantedTeamRefs === 'function'
      ? {
        projectTeamId: async (teamId: number, candidateTeamRef?: string, signal?: AbortSignal) => {
          const projected = await service.projectMiniAppGrantedTeamRefs({
            grantsByScope: new Map([['owner', [teamId]]]),
            ...(candidateTeamRef ? { candidateTeamRefs: [candidateTeamRef] } : {}),
          }, signal)
          return projected.grantedTeamRefsByScope.owner?.[0]
        },
      }
      : {}),
    client: reader,
  })
}

async function handleRemoteDesktopsListGroup(ctx: HostRouteContext): Promise<unknown> {
const { operation, params, requestSignal, accountSessions } = ctx
if (!accountSessions) throw new ArkmePluginError('capability-unsupported', '当前运行环境不支持账号会话', false)
      if (operation === 'remote.desktops.list') return await accountSessions.listDesktops(requestSignal)
      if (operation === 'remote.session.native') return await accountSessions.native(params, requestSignal)
      if (operation === 'remote.sessions.list') return await accountSessions.list(params, requestSignal)
      if (operation === 'remote.session.read') return await accountSessions.read(params, requestSignal)
      return await accountSessions.command(params, requestSignal)
}

export const extensionsMiniAppsRemoteHostRoutes: HostRouteTable = {
  'remote.desktops.list': handleRemoteDesktopsListGroup,
  'remote.session.native': handleRemoteDesktopsListGroup,
  'remote.sessions.list': handleRemoteDesktopsListGroup,
  'remote.session.read': handleRemoteDesktopsListGroup,
  'remote.session.command': handleRemoteDesktopsListGroup,
  'remote.currentSession': async (ctx) => {
const { remoteHost, remoteUnavailableReason } = ctx
return await requireRemoteHost(remoteHost, remoteUnavailableReason).currentSession()
  },
  'remote.reportCurrentSession': (ctx) => {
const { params, remoteHost, remoteUnavailableReason } = ctx
const host = requireRemoteHost(remoteHost, remoteUnavailableReason)
      host.reportCurrentSession({
        accountId: stringParam(params, 'accountId'),
        windowRef: stringParam(params, 'windowRef'),
        revision: numberParam(params, 'revision', Number.NaN),
        focused: params.focused === true,
        sessionRef: params.sessionRef === null ? null : stringParam(params, 'sessionRef'),
      })
      return { accepted: true }
  },
  'remote.getStatus': (ctx) => {
const { remoteHost, remoteUnavailableReason } = ctx
return requireRemoteHost(remoteHost, remoteUnavailableReason).getStatus()
  },
  'remote.renameDesktop': async (ctx) => {
const { params, remoteHost, remoteUnavailableReason } = ctx
return await requireRemoteHost(remoteHost, remoteUnavailableReason).renameDesktop(stringParam(params, 'displayName'))
  },
  'miniapps.notifications.list': (ctx) => {
const { service, params, requestSignal } = ctx
const extensionId = stringParam(params, 'extensionId').trim()
      const cursor = stringParam(params, 'cursor').trim()
      const rawLimit = numberParam(params, 'limit', 30)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 30
      return service.listMiniAppNotifications({
        ...(extensionId ? { extensionId } : {}),
        ...(cursor ? { cursor } : {}),
        limit,
      }, requestSignal)
  },
  'miniapps.notifications.summary': (ctx) => {
const { service, requestSignal } = ctx
return service.miniAppNotificationSummary(requestSignal)
  },
  'miniapps.notifications.mark-read': (ctx) => {
const { service, params, requestSignal } = ctx
return service.markMiniAppNotificationsRead({
      accountKey: stringParam(params, 'accountKey'),
      ...(params?.all === true ? { all: true } : { notificationUids: stringListParam(params, 'notificationUids') }),
    }, requestSignal)
  },
  'miniapps.notifications.rules.list': (ctx) => {
const { service, params, requestSignal } = ctx
const extensionId = stringParam(params, 'extensionId').trim()
      const installationId = stringParam(params, 'installationId').trim()
      return service.listMiniAppNotificationRules({
        extensionId,
        ...(installationId ? { installationId } : {}),
      }, requestSignal)
  },
  'miniapps.notifications.rules.toggle': (ctx) => {
const { service, params, requestSignal } = ctx
return service.toggleMiniAppNotificationRule({
      accountKey: stringParam(params, 'accountKey'),
      extensionId: stringParam(params, 'extensionId').trim(),
      installationId: stringParam(params, 'installationId').trim(),
      ruleKey: stringParam(params, 'ruleKey').trim(),
      enabled: params?.enabled === true,
    }, requestSignal)
  },
  'miniapps.notifications.rules.delete': (ctx) => {
const { service, params, requestSignal } = ctx
const installationId = stringParam(params, 'installationId').trim()
      return service.deleteMiniAppNotificationRule({
        accountKey: stringParam(params, 'accountKey'),
        extensionId: stringParam(params, 'extensionId').trim(),
        ...(installationId ? { installationId } : {}),
        ruleKey: stringParam(params, 'ruleKey').trim(),
      }, requestSignal)
  },
  'extensions.catalog.list': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const sort = extensionCatalogSortParam(params)
      const ownerUserId = numberParam(params, 'ownerUserId', 0)
      if (ownerUserId !== 0 && (!Number.isSafeInteger(ownerUserId) || ownerUserId < 0)) {
        throw new ArkmePluginError('extension-catalog-owner-invalid', '市集作者筛选参数无效', false, 400)
      }
      const rawMiniAppKind = stringParam(params, 'miniAppKind').trim()
      if (rawMiniAppKind !== '' && rawMiniAppKind !== 'app' && rawMiniAppKind !== 'game') {
        throw new ArkmePluginError('extension-catalog-miniapp-kind-invalid', '小程序品类参数无效', false, 400)
      }
      const rawChatKind = stringParam(params, 'chatKind').trim()
      if (rawChatKind !== '' && rawChatKind !== 'direct' && rawChatKind !== 'group') {
        throw new ArkmePluginError('extension-catalog-chat-kind-invalid', '聊天类型参数无效', false, 400)
      }
      const rawArtifactKind = stringParam(params, 'artifactKind').trim()
      const participantCount = numberParam(params, 'participantCount', 0)
      const catalogQuery = {
        query: stringParam(params, 'query'),
        cursor: stringParam(params, 'cursor'),
        limit: numberParam(params, 'limit', 20),
        ...(sort === undefined ? {} : { sort }),
        ...(ownerUserId === 0 ? {} : { ownerUserId }),
        ...(stringParam(params, 'excludeExtensionId').trim() === '' ? {} : {
          excludeExtensionId: stringParam(params, 'excludeExtensionId').trim(),
        }),
        ...(rawArtifactKind === '' ? {} : { artifactKind: rawArtifactKind }),
        ...(rawMiniAppKind === '' ? {} : { miniAppKind: rawMiniAppKind as 'app' | 'game' }),
        ...(params.requiresRoom === true ? { requiresRoom: true } : {}),
        ...(rawChatKind === '' ? {} : { chatKind: rawChatKind as 'direct' | 'group' }),
        ...(Number.isSafeInteger(participantCount) && participantCount > 0 ? { participantCount } : {}),
      }
      const reader = marketReader()
      return await enrichExtensionPageAuthors(
        service,
        await (requestSignal === undefined ? reader.searchCatalog(catalogQuery) : reader.searchCatalog(catalogQuery, requestSignal)),
      )
  },
  'extensions.classification.tree': async (ctx) => {
const { params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const limit = numberParam(params, 'limit', 30)
      const reader = marketReader()
      return await (requestSignal === undefined ? reader.classificationTree(limit) : reader.classificationTree(limit, requestSignal))
  },
  'extensions.classification.items': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const sort = extensionCatalogSortParam(params)
      const classQuery = {
        categoryId: stringParam(params, 'categoryId'),
        query: stringParam(params, 'query'),
        cursor: stringParam(params, 'cursor'),
        limit: numberParam(params, 'limit', 20),
        ...(sort === undefined ? {} : { sort }),
      }
      const reader = marketReader()
      return await enrichExtensionPageAuthors(
        service,
        await (requestSignal === undefined ? reader.classificationItems(classQuery) : reader.classificationItems(classQuery, requestSignal)),
      )
  },
  'extensions.catalog.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const extensionId = stringParam(params, 'extensionId')
      const reader = marketReader()
      const item = await (requestSignal === undefined ? reader.inspect(extensionId) : reader.inspect(extensionId, requestSignal))
      return (await enrichExtensionAuthors(service, [item]))[0]
  },
  'extensions.audit.check': async (ctx) => {
const { params } = ctx
const marketReader = () => resolveMarketReader(ctx)
return await marketReader().auditExtension({
      extensionId: stringParam(params, 'extensionId'),
      trigger: 'market_detail',
    })
  },
  'extensions.reviews.list': async (ctx) => {
const { service, params } = ctx
return await service.listExtensionReviews(
      stringParam(params, 'extensionId'),
      {
        limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      },
    )
  },
  'extensions.reviews.create': async (ctx) => {
const { service, params } = ctx
return await service.createExtensionReview({
      extensionId: stringParam(params, 'extensionId'),
      textContent: stringParam(params, 'textContent'),
      ...(numberParam(params, 'rating', 0) <= 0 ? {} : { rating: Math.trunc(numberParam(params, 'rating', 0)) }),
      ...(stringParam(params, 'parentReviewRef') === '' ? {} : { parentReviewRef: stringParam(params, 'parentReviewRef') }),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
  },
  'extensions.my-list': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const reader = marketReader()
      const cursor = stringParam(params, 'cursor').trim()
      const hasExplicitLimit = params.limit !== undefined
      const page = cursor !== '' || hasExplicitLimit
        ? await reader.myList({
          ...(cursor === '' ? {} : { cursor }),
          limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 50)))),
        }, requestSignal)
        : await (requestSignal === undefined ? reader.myList() : reader.myList(requestSignal))
      return await enrichExtensionPageAuthors(service, page)
  },
  'miniapps.team.list': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const reader = marketReader()
      const teamRef = stringParam(params, 'teamRef').trim()
      const directTeamId = numberParam(params, 'teamId', 0)
      let teamId = 0
      if (Number.isSafeInteger(directTeamId) && directTeamId > 0) {
        if (typeof service.resolveMiniAppDeepLinkTeamHint !== 'function') {
          throw new ArkmePluginError('miniapp-deeplink-team-unavailable', '当前桌面服务暂不支持核验团队权限', true, 503)
        }
        const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamId: directTeamId }, requestSignal)
        teamId = resolvedHint.teamId
      } else if (teamRef !== '' && typeof service.resolveMiniAppTeamGrantRefs === 'function') {
        const resolved = await service.resolveMiniAppTeamGrantRefs([teamRef], requestSignal)
        teamId = resolved.teamIds[0] ?? 0
      }
      if (teamId <= 0) return { items: [], total: 0, has_more: false }
      return await reader.listTeamMiniApps({
        team_id: teamId,
        include_public: params.includePublic === true,
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 50)))),
        ...(stringParam(params, 'cursor').trim() === '' ? {} : { cursor: stringParam(params, 'cursor').trim() }),
      }, requestSignal)
  },
  'miniapps.team.data-spaces.list': async (ctx) => {
    const { params, requestSignal } = ctx
    const cursor = stringParam(params, 'cursor').trim()
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).list({
      teamRef: stringParam(params, 'teamRef'),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 50) }),
      ...(cursor === '' ? {} : { cursor }),
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.team.data-spaces.get': async (ctx) => {
    const { params, requestSignal } = ctx
    const spaceId = stringParam(params, 'spaceId').trim()
    const slug = stringParam(params, 'slug').trim()
    const sourceExtensionId = stringParam(params, 'sourceExtensionId').trim()
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).get({
      teamRef: stringParam(params, 'teamRef'),
      ...(spaceId === '' ? {} : { spaceId }),
      ...(slug === '' ? {} : { slug }),
      ...(sourceExtensionId === '' ? {} : { sourceExtensionId }),
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.team.data-spaces.adopt': async (ctx) => {
    const { params, requestSignal } = ctx
    const displayName = stringParam(params, 'displayName').trim()
    const description = stringParam(params, 'description').trim()
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).adopt({
      teamRef: stringParam(params, 'teamRef'),
      sourceExtensionId: stringParam(params, 'sourceExtensionId'),
      slug: stringParam(params, 'slug'),
      ...(displayName === '' ? {} : { displayName }),
      ...(description === '' ? {} : { description }),
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.team.data-spaces.bindings.list': async (ctx) => {
    const { params, requestSignal } = ctx
    const spaceId = stringParam(params, 'spaceId').trim()
    const extensionId = stringParam(params, 'extensionId').trim()
    const cursor = stringParam(params, 'cursor').trim()
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).listBindings({
      teamRef: stringParam(params, 'teamRef'),
      ...(spaceId === '' ? {} : { spaceId }),
      ...(extensionId === '' ? {} : { extensionId }),
      includeRevoked: params.includeRevoked === true,
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 50) }),
      ...(cursor === '' ? {} : { cursor }),
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.team.data-spaces.bindings.grant': async (ctx) => {
    const { params, requestSignal } = ctx
    const approvedVersion = stringParam(params, 'approvedVersion').trim()
    const rawExpectedRev = params.expectedBindingRevision
    const expectedBindingRevision = rawExpectedRev === undefined
      ? undefined
      : typeof rawExpectedRev === 'number'
        ? rawExpectedRev
        : Number.NaN
    const rawExtra = params.extra
    const extra = rawExtra === undefined
      ? undefined
      : (rawExtra && typeof rawExtra === 'object' && !Array.isArray(rawExtra)
        ? rawExtra as Record<string, unknown>
        : null)
    const rawGrants = params.collectionGrants
    const collectionGrants = (rawGrants && typeof rawGrants === 'object' && !Array.isArray(rawGrants)
      ? rawGrants
      : {}) as Record<string, ArkmeTeamDataSpaceCollectionGrant>
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).grantBinding({
      teamRef: stringParam(params, 'teamRef'),
      spaceId: stringParam(params, 'spaceId'),
      extensionId: stringParam(params, 'extensionId'),
      mountKey: stringParam(params, 'mountKey'),
      ...(approvedVersion === '' ? {} : { approvedVersion }),
      ...(expectedBindingRevision === undefined ? {} : { expectedBindingRevision }),
      ...(extra === undefined ? {} : { extra: extra as Record<string, unknown> }),
      collectionGrants,
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.team.data-spaces.bindings.revoke': async (ctx) => {
    const { params, requestSignal } = ctx
    const expectedUserId = expectedUserIdFromAccountKey(params)
    return await resolveTeamDataSpaceOwner(ctx).revokeBinding({
      teamRef: stringParam(params, 'teamRef'),
      bindingId: stringParam(params, 'bindingId'),
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
    }, requestSignal)
  },
  'miniapps.detail': async (ctx) => {
    const { params, requestSignal } = ctx
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).getMiniAppDetail({
      extensionId: stringParam(params, 'extensionId'),
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
    }, requestSignal)
  },
  'miniapps.team.manage-list': async (ctx) => {
    const { params, requestSignal } = ctx
    const stateFilter = stringParam(params, 'stateFilter').trim()
    const search = stringParam(params, 'search').trim()
    return await resolveTeamMiniAppAdminOwner(ctx).listTeamManagedMiniApps({
      teamRef: stringParam(params, 'teamRef'),
      ...(stateFilter === '' ? {} : { stateFilter }),
      ...(search === '' ? {} : { search }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 50) }),
      ...(params.offset === undefined ? {} : { offset: numberParam(params, 'offset', 0) }),
    }, requestSignal)
  },
  'miniapps.team.publish': async (ctx) => {
    const { service, params, requestSignal } = ctx
    const teamRef = stringParam(params, 'teamRef').trim()
    const version = stringParam(params, 'version').trim()
    const name = stringParam(params, 'name').trim()
    const description = stringParam(params, 'description').trim()
    const ageRating = stringParam(params, 'ageRating').trim()
    if (teamRef !== '') {
      return await resolveTeamMiniAppAdminOwner(ctx).publishMiniAppTeam({
        extensionId: stringParam(params, 'extensionId'),
        teamRef,
        ...(version === '' ? {} : { version }),
        ...(name === '' ? {} : { name }),
        ...(description === '' ? {} : { description }),
        ...(ageRating === '' ? {} : { ageRating }),
      }, requestSignal)
    }
    const reader = resolveMarketReader(ctx)
    const extensionId = stringParam(params, 'extensionId').trim()
    if (extensionId === '') {
      throw new ArkmePluginError('miniapp-team-publish-invalid', '小程序 ID 不能为空', false, 400)
    }
    const directTeamId = numberParam(params, 'teamId', 0)
    let teamId = 0
    if (Number.isSafeInteger(directTeamId) && directTeamId > 0) {
      if (typeof service.resolveMiniAppDeepLinkTeamHint !== 'function') {
        throw new ArkmePluginError('miniapp-deeplink-team-unavailable', '当前桌面服务暂不支持核验团队权限', true, 503)
      }
      const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamId: directTeamId }, requestSignal)
      teamId = resolvedHint.teamId
    }
    if (teamId <= 0) {
      throw new ArkmePluginError('miniapp-team-publish-team-invalid', '请选择有效的目标团队', false, 400)
    }
    const result = await reader.publishMiniAppTeam({
      extension_id: extensionId,
      team_id: teamId,
      ...(version === '' ? {} : { version }),
      ...(name === '' ? {} : { name }),
      ...(description === '' ? {} : { description }),
      ...(ageRating === '' ? {} : { age_rating: ageRating }),
    }, requestSignal)
    const { team_id: _omittedTeamId, ...safeResult } = result
    return safeResult
  },
  'miniapps.visibility.publish': async (ctx) => {
    const { params, requestSignal } = ctx
    const version = stringParam(params, 'version').trim()
    const name = stringParam(params, 'name').trim()
    const description = stringParam(params, 'description').trim()
    const ageRating = stringParam(params, 'ageRating').trim()
    const rawPublisherType = stringParam(params, 'publisherType').trim()
    if (rawPublisherType !== '' && rawPublisherType !== 'person' && rawPublisherType !== 'team') {
      throw new ArkmePluginError('miniapp-publisher-type-invalid', '发布主体类型仅支持 person 或 team', false, 400)
    }
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).publishMiniAppPublic({
      extensionId: stringParam(params, 'extensionId'),
      ...(version === '' ? {} : { version }),
      ...(name === '' ? {} : { name }),
      ...(description === '' ? {} : { description }),
      ...(ageRating === '' ? {} : { ageRating }),
      ...(rawPublisherType === 'person' || rawPublisherType === 'team' ? { publisherType: rawPublisherType } : {}),
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
    }, requestSignal)
  },
  'miniapps.visibility.unpublish': async (ctx) => {
    const { params, requestSignal } = ctx
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).unpublishMiniApp({
      extensionId: stringParam(params, 'extensionId'),
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
    }, requestSignal)
  },
  'miniapps.trash': async (ctx) => {
    const { params, requestSignal } = ctx
    return await resolveTeamMiniAppAdminOwner(ctx).trashMiniApp({
      extensionId: stringParam(params, 'extensionId'),
    }, requestSignal)
  },
  'miniapps.trash.list': async (ctx) => {
    const { params, requestSignal } = ctx
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).listTrashedMiniApps({
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 50) }),
      ...(params.offset === undefined ? {} : { offset: numberParam(params, 'offset', 0) }),
    }, requestSignal)
  },
  'miniapps.trash.restore': async (ctx) => {
    const { params, requestSignal } = ctx
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).restoreTrashedMiniApp({
      extensionId: stringParam(params, 'extensionId'),
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
    }, requestSignal)
  },
  'miniapps.trash.purge': async (ctx) => {
    const { params, requestSignal } = ctx
    const hasTeamRef = Object.prototype.hasOwnProperty.call(params, 'teamRef') && params.teamRef !== undefined
    const hasExtId = Object.prototype.hasOwnProperty.call(params, 'extensionId') && params.extensionId !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).purgeTrashedMiniApps({
      ...(hasTeamRef ? { teamRef: stringParam(params, 'teamRef') } : {}),
      ...(hasExtId ? { extensionId: stringParam(params, 'extensionId') } : {}),
      ...(params.purgeAll === true ? { purgeAll: true } : {}),
    }, requestSignal)
  },
  'miniapps.metadata.update': async (ctx) => {
    const { params, requestSignal } = ctx
    const rawVis = stringParam(params, 'visibility').trim()
    if (rawVis !== '' && rawVis !== 'private' && rawVis !== 'team' && rawVis !== 'public') {
      throw new ArkmePluginError('miniapp-visibility-invalid', '可见性参数仅支持 private / team / public', false, 400)
    }
    const clientMutationId = stringParam(params, 'clientMutationId').trim()
    const hasDescription = Object.prototype.hasOwnProperty.call(params, 'description') && params.description !== undefined
    return await resolveTeamMiniAppAdminOwner(ctx).updateMiniAppMetadata({
      extensionId: stringParam(params, 'extensionId'),
      name: stringParam(params, 'name'),
      ...(hasDescription ? { description: stringParam(params, 'description') } : {}),
      ...(rawVis === 'private' || rawVis === 'team' || rawVis === 'public' ? { visibility: rawVis } : {}),
      ...(clientMutationId === '' ? {} : { clientMutationId }),
    }, requestSignal)
  },
  'miniapps.icon.regenerate': async (ctx) => {
    const { params, requestSignal } = ctx
    const prompt = stringParam(params, 'prompt').trim()
    return await resolveTeamMiniAppAdminOwner(ctx).regenerateMiniAppIcon({
      extensionId: stringParam(params, 'extensionId'),
      ...(prompt === '' ? {} : { prompt }),
    }, requestSignal)
  },
  'miniapps.recent.list': async (ctx) => {
const { params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const reader = marketReader()
      const teamId = numberParam(params, 'teamId', 0)
      return await reader.listRecentMiniApps({
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        ...(Number.isSafeInteger(teamId) && teamId > 0 ? { team_id: teamId } : {}),
      }, requestSignal)
  },
  'miniapps.installers.list': async (ctx) => {
const { params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const reader = marketReader()
      const extensionId = stringParam(params, 'extensionId').trim()
      if (extensionId === '') {
        throw new ArkmePluginError('miniapp-installers-extension-invalid', '小程序 ID 不能为空', false, 400)
      }
      const cursor = stringParam(params, 'cursor').trim()
      return await reader.listMiniAppInstallers({
        extension_id: extensionId,
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        ...(cursor === '' ? {} : { cursor }),
      }, requestSignal)
  },
  'miniapps.recent.touch': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const reader = marketReader()
      const extensionId = stringParam(params, 'extensionId').trim()
      if (extensionId === '') return { recorded: false }
      const source = stringParam(params, 'source').trim()
      const lastPage = stringParam(params, 'lastPage').trim()
      const directTeamId = numberParam(params, 'lastTeamId', 0)
      const teamJotmoId = stringParam(params, 'teamJotmoId').trim()
      const isAbortOrAccountChange = (err: unknown): boolean => {
        if (requestSignal?.aborted) return true
        if (!err || typeof err !== 'object') return false
        const e = err as { code?: unknown; name?: unknown }
        return e.code === 'team-account-changed' || e.name === 'AbortError'
      }
      let lastTeamId = 0
      if (typeof service.resolveMiniAppDeepLinkTeamHint === 'function') {
        if (Number.isSafeInteger(directTeamId) && directTeamId > 0) {
          try {
            const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamId: directTeamId }, requestSignal)
            lastTeamId = resolvedHint.teamId
          } catch (err) {
            if (isAbortOrAccountChange(err)) return { recorded: false }
          }
        } else if (teamJotmoId !== '' && /^[a-zA-Z0-9._-]{1,64}$/.test(teamJotmoId)) {
          try {
            const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamJotmoId }, requestSignal)
            lastTeamId = resolvedHint.teamId
          } catch (err) {
            if (isAbortOrAccountChange(err)) return { recorded: false }
          }
        }
      }
      const teamRef = stringParam(params, 'launchTeamRef').trim()
      if (lastTeamId === 0 && teamRef !== '' && typeof service.resolveMiniAppTeamGrantRefs === 'function') {
        try {
          const resolved = await service.resolveMiniAppTeamGrantRefs([teamRef], requestSignal)
          lastTeamId = resolved.teamIds[0] ?? 0
        } catch (err) {
          if (isAbortOrAccountChange(err)) return { recorded: false }
        }
      }
      if (requestSignal?.aborted) return { recorded: false }
      return await reader.touchRecentMiniApp({
        extension_id: extensionId,
        ...(source ? { source } : {}),
        ...(lastTeamId > 0 ? { last_team_id: lastTeamId } : {}),
        ...(lastPage ? { last_page: lastPage } : {}),
      }, requestSignal)
  },
  'miniapps.desktop.latest': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
const requestedSessionId = stringParam(params, 'sessionId').trim()
const target = requestedSessionId !== ''
        ? miniAppDesktopRuntime?.getSessionSummary(requestedSessionId)
        : miniAppDesktopRuntime?.getLatestSession()
      return target ? sanitizeMiniAppSessionForRenderer(target) : null
  },
  'miniapps.desktop.grant-teams': async (ctx) => {
const { service, params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      if (typeof service.projectMiniAppGrantedTeamRefs !== 'function') {
        throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权映射能力暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        throw new ArkmePluginError('miniapp-grant-session-required', '请指定有效的小程序会话 ID', false, 400)
      }
      const candidateTeamRefs = Array.isArray(params.teamRefs)
        ? params.teamRefs.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => r.trim())
        : undefined
      const grantsByScope = miniAppDesktopRuntime.getSessionGrantedTeamIds(sessionId)
      return await service.projectMiniAppGrantedTeamRefs(
        {
          grantsByScope,
          ...(candidateTeamRefs && candidateTeamRefs.length > 0 ? { candidateTeamRefs } : {}),
        },
        requestSignal,
      )
  },
  'miniapps.desktop.grant': async (ctx) => {
const { service, params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const rawGrants = Array.isArray(params.grants) ? params.grants : []
      const rawToggle = params.toggle && typeof params.toggle === 'object' && !Array.isArray(params.toggle)
        ? params.toggle as Record<string, unknown>
        : undefined
      const expectedGrantRevision = typeof params.expectedGrantRevision === 'number' && Number.isFinite(params.expectedGrantRevision)
        ? Math.trunc(params.expectedGrantRevision)
        : undefined
      const resolvedTeamRefsByScope = new Map<string, string[]>()
      let toggle: {
        scope: string
        enabled: boolean
        range?: DesktopMiniAppGrantInput['range']
        allowed_team_ids?: number[]
      } | undefined
      if (rawToggle && typeof rawToggle.scope === 'string' && typeof rawToggle.enabled === 'boolean') {
        if (rawToggle.allowed_team_ids !== undefined || rawToggle.allowedTeamIds !== undefined) {
          throw new ArkmePluginError('miniapp-grant-failed', '禁止直接提交裸数字 team_id，请通过团队引用授权', false, 400)
        }
        const scope = rawToggle.scope.trim()
        const rawToggleRange = typeof rawToggle.range === 'string' ? rawToggle.range.trim() : ''
        if (rawToggle.enabled && rawToggleRange === 'selected_teams') {
          const rawRefs = Array.isArray(rawToggle.allowedTeamRefs)
            ? rawToggle.allowedTeamRefs.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => r.trim())
            : []
          if (rawRefs.length === 0 || rawRefs.length > 200) {
            throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要选择 1..200 个有效团队', false, 400)
          }
          if (typeof service.resolveMiniAppTeamGrantRefs !== 'function') {
            throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权校验能力暂不可用', true, 503)
          }
          const resolved = await service.resolveMiniAppTeamGrantRefs(rawRefs, requestSignal)
          toggle = { scope, enabled: true, range: 'selected_teams', allowed_team_ids: resolved.teamIds }
          resolvedTeamRefsByScope.set(
            scope,
            resolved.teamIds.map((id) => resolved.validRefsByTeamId.get(id)!).filter(Boolean),
          )
        } else if (rawToggle.enabled && rawToggleRange === 'all') {
          toggle = { scope, enabled: true, range: 'all' }
        } else {
          toggle = { scope, enabled: rawToggle.enabled }
        }
      }
      let grants: DesktopMiniAppGrantInput[] = []
      if (!toggle) {
        const rawGrantObjects = rawGrants.filter((g): g is Record<string, unknown> => g !== null && typeof g === 'object' && !Array.isArray(g))
        for (const g of rawGrantObjects) {
          if (g.allowed_team_ids !== undefined || g.allowedTeamIds !== undefined) {
            throw new ArkmePluginError('miniapp-grant-failed', '禁止直接提交裸数字 team_id，请通过团队引用授权', false, 400)
          }
        }
        // Align deduplication with desktop-runtime (first occurrence per scope wins) before resolving team refs.
        const seenGrantScopes = new Set<string>()
        const grantObjects: Record<string, unknown>[] = []
        for (const g of rawGrantObjects) {
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          if (scope !== '') {
            if (seenGrantScopes.has(scope)) continue
            seenGrantScopes.add(scope)
          }
          grantObjects.push(g)
        }
        // Resolve all selected_teams grant groups against ONE shared list-mine snapshot.
        const selectedTeamGrantEntries: Array<{ index: number; refs: string[] }> = []
        const selectedTeamEntryPosByIndex = new Map<number, number>()
        const uniqueAllTeamRefs = new Set<string>()
        for (let i = 0; i < grantObjects.length; i++) {
          const g = grantObjects[i]!
          if (g.range !== 'selected_teams') continue
          if (!Array.isArray(g.allowedTeamRefs) || g.allowedTeamRefs.length === 0 || g.allowedTeamRefs.length > 200) {
            throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要至少选择 1 个有效团队（最多 200 个）', false, 400)
          }
          const refs: string[] = []
          for (const item of g.allowedTeamRefs) {
            if (typeof item !== 'string' || item.trim() === '') {
              throw new ArkmePluginError('miniapp-grant-failed', '团队引用格式无效，请刷新团队列表后重试', false, 400)
            }
            const trimmed = item.trim()
            refs.push(trimmed)
            uniqueAllTeamRefs.add(trimmed)
          }
          selectedTeamEntryPosByIndex.set(i, selectedTeamGrantEntries.length)
          selectedTeamGrantEntries.push({ index: i, refs })
        }
        let resolvedGroups: Array<{ teamIds: number[]; validRefsByTeamId: Map<number, string>; teamIdByRef: Map<string, number> }> | undefined
        if (selectedTeamGrantEntries.length > 0) {
          if (typeof service.resolveMiniAppTeamGrantRefGroups === 'function') {
            resolvedGroups = await service.resolveMiniAppTeamGrantRefGroups(
              selectedTeamGrantEntries.map((entry) => entry.refs),
              requestSignal,
            )
          } else if (typeof service.resolveMiniAppTeamGrantRefs === 'function' && uniqueAllTeamRefs.size <= 200) {
            const batchResolved = await service.resolveMiniAppTeamGrantRefs([...uniqueAllTeamRefs], requestSignal)
            resolvedGroups = selectedTeamGrantEntries.map((entry) => {
              const validRefsByTeamId = new Map<number, string>()
              const teamIdByRef = new Map<string, number>()
              for (const ref of entry.refs) {
                const id = batchResolved.teamIdByRef.get(ref)
                if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
                  if (!validRefsByTeamId.has(id)) validRefsByTeamId.set(id, ref)
                  teamIdByRef.set(ref, id)
                }
              }
              const teamIds = [...validRefsByTeamId.keys()].sort((a, b) => a - b)
              return { teamIds, validRefsByTeamId, teamIdByRef }
            })
          } else {
            throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权校验能力暂不可用', true, 503)
          }
        }
        grants = []
        for (let i = 0; i < grantObjects.length; i++) {
          const g = grantObjects[i]!
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          if (g.range === 'selected_teams') {
            const entryPos = selectedTeamEntryPosByIndex.get(i)
            const resolved = entryPos !== undefined ? resolvedGroups?.[entryPos] : undefined
            const resolvedIds = resolved?.teamIds ?? []
            const orderedRefs = resolved
              ? resolvedIds.map((id) => resolved.validRefsByTeamId.get(id)!).filter(Boolean)
              : []
            if (resolvedIds.length === 0 || resolvedIds.length > 200) {
              throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要至少选择 1 个有效团队（最多 200 个）', false, 400)
            }
            resolvedTeamRefsByScope.set(scope, orderedRefs)
            grants.push({
              scope,
              range: 'selected_teams',
              allowed_team_ids: resolvedIds,
            })
            continue
          }
          const range: DesktopMiniAppGrantInput['range'] =
            g.range === 'all'
              ? 'all'
              : g.range === 'topics'
                ? 'topics'
                : g.range === 'room'
                  ? 'room'
                  : g.range === 'conversation'
                    ? 'conversation'
                    : g.range === 'direct_only'
                      ? 'direct_only'
                      : g.range === 'group_only'
                        ? 'group_only'
                        : g.range === 'selected_chats'
                          ? 'selected_chats'
                          : 'created_by_app'
          const chatUids = Array.isArray(g.allowed_chat_session_uids)
            ? g.allowed_chat_session_uids.map(String).map((s) => s.trim()).filter(Boolean)
            : undefined
          grants.push({
            scope,
            range,
            ...(Array.isArray(g.allowed_topic_uids) ? { allowed_topic_uids: g.allowed_topic_uids.map(String) } : {}),
            ...(range === 'selected_chats' && chatUids && chatUids.length > 0 ? { allowed_chat_session_uids: chatUids } : {}),
          })
        }
      }
      try {
        const updated = await miniAppDesktopRuntime.confirmGrants({
          sessionId,
          ...(toggle ? { toggle } : { grants }),
          ...(params.acknowledgePublicSocial === true ? { acknowledgePublicSocial: true } : {}),
          ...(expectedGrantRevision === undefined ? {} : { expectedGrantRevision }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(updated, resolvedTeamRefsByScope)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        const message = error instanceof Error ? error.message : '小程序权限授权失败'
        const errCode = (error as { code?: unknown } | null)?.code
        const errStatus = Number(
          (error as { status?: unknown; httpStatus?: unknown } | null)?.status
          ?? (error as { httpStatus?: unknown } | null)?.httpStatus
          ?? 0,
        )
        const isConflict = errCode === 'grant_conflict' || errStatus === 409 || message.includes('其他窗口') || message.includes('其他设备')
        throw new ArkmePluginError(
          isConflict ? 'miniapp-grant-conflict' : 'miniapp-grant-failed',
          message,
          false,
          isConflict ? 409 : 400,
          { cause: error, ...(isConflict ? { reason: 'grant_conflict' } : {}) },
        )
      }
  },
  'miniapps.desktop.bridge': async (ctx) => {
const { params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const visitId = stringParam(params, 'visitId').trim()
      const envelope = params.envelope && typeof params.envelope === 'object' ? params.envelope as Record<string, unknown> : {}
      const confirmationToken = stringParam(params, 'confirmationToken').trim()
      const bridgeResult = await miniAppDesktopRuntime.handleBridgeCall({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        envelope,
        ...(confirmationToken === '' ? {} : { confirmationToken }),
        ...(params.preferInHostTaskForm === true ? { preferInHostTaskForm: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
      return bridgeResult.session
        ? { ...bridgeResult, session: sanitizeMiniAppSessionForRenderer(bridgeResult.session) }
        : bridgeResult
  },
  'miniapps.desktop.wait-changes': async (ctx) => {
const { params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const rawSeq = numberParam(params, 'lastKnownSeq', 0)
      const lastKnownSeq = Number.isFinite(rawSeq) && rawSeq > 0 ? Math.trunc(rawSeq) : 0
      const rawTimeout = numberParam(params, 'timeoutMs', 20_000)
      const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(25_000, Math.max(1_000, Math.trunc(rawTimeout)))
        : 20_000
      return await miniAppDesktopRuntime.waitCollectionChanges({
        sessionId,
        lastKnownSeq,
        timeoutMs,
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'miniapps.desktop.notification-decline': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const confirmationToken = stringParam(params, 'confirmationToken').trim()
      return miniAppDesktopRuntime.declineNotificationPermission({
        sessionId,
        ...(confirmationToken === '' ? {} : { confirmationToken }),
      })
  },
  'miniapps.desktop.open': async (ctx) => {
const { service, params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const extensionId = stringParam(params, 'extensionId').trim()
      const systemSlug = stringParam(params, 'systemSlug').trim()
      const version = stringParam(params, 'version').trim()
      const shareRef = stringParam(params, 'shareRef').trim()
      const launchSource = stringParam(params, 'launchSource').trim()
      const launchTeamRef = stringParam(params, 'launchTeamRef').trim()
      const conversationSourceRef = stringParam(params, 'conversationSourceRef').trim()
      const rawReadingDate = stringParam(params, 'readingDate').trim()
      const isValidIsoCalendarDate = (value: string): boolean => {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
        if (!match) return false
        const y = Number(match[1])
        const m = Number(match[2])
        const d = Number(match[3])
        if (m < 1 || m > 12 || d < 1 || d > 31) return false
        const dt = new Date(Date.UTC(y, m - 1, d))
        return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
      }
      const readingDate = isValidIsoCalendarDate(rawReadingDate) ? rawReadingDate : undefined
      const rawTeamHint = params.launchTeamHint && typeof params.launchTeamHint === 'object' && !Array.isArray(params.launchTeamHint)
        ? params.launchTeamHint as Record<string, unknown>
        : undefined
      const rawLaunchParams = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? params.launchParams as Record<string, unknown>
        : undefined
      let launchParams: Record<string, unknown> | undefined
      if (rawLaunchParams !== undefined) {
        const filtered: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(rawLaunchParams)) {
          if (isSensitiveTeamIdLaunchParamKey(key)) continue
          const lowerKey = key.trim().toLowerCase()
          if (
            rawTeamHint !== undefined &&
            launchTeamRef === '' &&
            (lowerKey === 'team_jotmo_id' || lowerKey === 'teamjotmoid')
          ) {
            continue
          }
          filtered[key] = value
        }
        if (Object.keys(filtered).length > 0) launchParams = filtered
      }
      let launchTeamResolved = false
      if (launchTeamRef !== '') {
        if (typeof service.resolveMiniAppTeamGrantRefs === 'function') {
          try {
            const resolvedTeam = await service.resolveMiniAppTeamGrantRefs([launchTeamRef], requestSignal)
            const resolvedTeamId = resolvedTeam.teamIds[0]
            if (typeof resolvedTeamId === 'number' && Number.isSafeInteger(resolvedTeamId) && resolvedTeamId > 0) {
              launchParams = { ...(launchParams ?? {}), team_id: String(resolvedTeamId) }
              launchTeamResolved = true
            }
          } catch (err) {
            console.warn(
              '[arkme-host-api] miniapps.desktop.open: failed to resolve launchTeamRef:',
              err instanceof Error ? err.message : String(err),
            )
          }
        } else {
          console.warn('[arkme-host-api] miniapps.desktop.open: resolveMiniAppTeamGrantRefs unavailable for launchTeamRef')
        }
        if (!launchTeamResolved && rawTeamHint === undefined) {
          throw new ArkmePluginError(
            'miniapp-team-launch-resolve-failed',
            '无法核验目标团队上下文，已取消打开，请稍后重试',
            true,
            503,
          )
        }
      }
      if (!launchTeamResolved && rawTeamHint !== undefined) {
        const rawTeamId = rawTeamHint.teamId
        const rawTeamJotmoId = typeof rawTeamHint.teamJotmoId === 'string' ? rawTeamHint.teamJotmoId.trim() : ''
        const rawExpectedEnv = rawTeamHint.expectedEnvironment
        if (rawExpectedEnv !== undefined && rawExpectedEnv !== 'prod' && rawExpectedEnv !== 'test') {
          throw new ArkmePluginError('miniapp-deeplink-env-mismatch', '该链接所属环境与当前登录账号不一致，请改用网页版打开。', false, 400)
        }
        const expectedEnvironment = rawExpectedEnv
        const teamId = typeof rawTeamId === 'number' && Number.isSafeInteger(rawTeamId) && rawTeamId > 0 ? rawTeamId : undefined
        const teamJotmoId = rawTeamJotmoId !== '' && /^[a-zA-Z0-9._-]{1,64}$/.test(rawTeamJotmoId) ? rawTeamJotmoId : undefined
        if (teamId === undefined && teamJotmoId === undefined) {
          throw new ArkmePluginError('miniapp-deeplink-team-invalid', '链接中的团队标识无效', false, 400)
        }
        if (typeof service.resolveMiniAppDeepLinkTeamHint !== 'function') {
          throw new ArkmePluginError('miniapp-deeplink-team-unavailable', '当前桌面服务暂不支持核验深链团队权限', true, 503)
        }
        const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint(
          {
            ...(teamId === undefined ? {} : { teamId }),
            ...(teamJotmoId === undefined ? {} : { teamJotmoId }),
            ...(expectedEnvironment === undefined ? {} : { expectedEnvironment }),
          },
          requestSignal,
        )
        launchParams = {
          ...(launchParams ?? {}),
          team_id: String(resolvedHint.teamId),
          ...(resolvedHint.teamJotmoId ? { team_jotmo_id: resolvedHint.teamJotmoId } : {}),
        }
      }
      if (extensionId === '' && systemSlug === '') {
        throw new ArkmePluginError('miniapp-extension-id-required', '请指定要体验的小程序 ID 或系统组件标识', false, 400)
      }
      let resolvedConversationContext: DesktopMiniAppConversationContext | undefined
      if (params.conversationContext && typeof params.conversationContext === 'object' && !Array.isArray(params.conversationContext)) {
        const rawConv = params.conversationContext as Record<string, unknown>
        const convKind = typeof rawConv.kind === 'string' ? rawConv.kind.trim() : ''
        const titleHint = typeof rawConv.titleHint === 'string' ? rawConv.titleHint.trim() : undefined
        if (convKind === 'direct' || convKind === 'group' || convKind === 'quick_note') {
          const sourceRef = typeof rawConv.sourceRef === 'string' ? rawConv.sourceRef.trim() : ''
          const rawTimezone = typeof rawConv.timezone === 'string' ? rawConv.timezone.trim() : ''
          const convTimezone = rawTimezone !== '' && rawTimezone.length <= 80 ? rawTimezone : undefined
          const rawOffset = rawConv.timezoneOffsetMillis
          const convTimezoneOffsetMillis =
            typeof rawOffset === 'number' && Number.isSafeInteger(rawOffset) && Math.abs(rawOffset) <= 14 * 60 * 60 * 1000
              ? rawOffset
              : undefined
          const resolved = await service.resolveConversationMiniAppContext(
            { kind: convKind, sourceRef, ...(titleHint ? { titleHint } : {}) },
            requestSignal,
          )
          resolvedConversationContext = {
            ...resolved,
            ...(readingDate ? { readingDate } : {}),
            ...(convTimezone ? { timezone: convTimezone } : {}),
            ...(convTimezoneOffsetMillis !== undefined ? { timezoneOffsetMillis: convTimezoneOffsetMillis } : {}),
          }
        } else if (convKind === 'team_channel') {
          const conversationRef = typeof rawConv.conversationRef === 'string' ? rawConv.conversationRef.trim() : ''
          const rawSide = typeof rawConv.teamSide === 'string' ? rawConv.teamSide.trim() : ''
          const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
          resolvedConversationContext = await service.resolveConversationMiniAppContext(
            { kind: 'team_channel', conversationRef, ...(teamSide ? { teamSide } : {}), ...(titleHint ? { titleHint } : {}) },
            requestSignal,
          )
        } else if (convKind !== '') {
          throw new ArkmePluginError('miniapp-conversation-unsupported', `桌面端侧边栏暂不支持对话类型：${convKind}`, false, 400)
        }
      } else if (conversationSourceRef !== '') {
        const resolvedConv = await service.resolveMiniAppConversationContext(conversationSourceRef)
        resolvedConversationContext = {
          ...resolvedConv,
          titleHint: resolvedConv.title,
          ...(readingDate ? { readingDate } : {}),
        }
      }
      try {
        const opened = await miniAppDesktopRuntime.openCloud({
          ...(extensionId === '' ? {} : { extensionId }),
          ...(systemSlug === '' ? {} : { systemSlug }),
          ...(version === '' ? {} : { version }),
          ...(shareRef === '' ? {} : { shareRef }),
          ...(launchSource === '' ? {} : { launchSource }),
          ...(launchParams === undefined ? {} : { launchParams }),
          ...(resolvedConversationContext === undefined ? {} : { conversationContext: resolvedConversationContext }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(opened)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        const errObj = error && typeof error === 'object' ? (error as { code?: unknown }) : undefined
        if (errObj?.code === 'miniapp-conversation-kind-unsupported') {
          throw new ArkmePluginError(
            'miniapp-conversation-kind-unsupported',
            error instanceof Error ? error.message : '小程序不支持当前对话类型上下文',
            false,
            400,
            { cause: error },
          )
        }
        throw new ArkmePluginError(
          'miniapp-desktop-open-failed',
          error instanceof Error ? error.message : '打开小程序桌面体验失败',
          true,
          502,
          { cause: error },
        )
      }
  },
  'miniapps.desktop.open-system': async (ctx) => {
const { params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const systemSlug = stringParam(params, 'systemSlug').trim()
      if (systemSlug === '') {
        throw new ArkmePluginError('miniapp-system-slug-required', '请指定要打开的官方系统小程序标识', false, 400)
      }
      const launchSource = stringParam(params, 'launchSource').trim()
      const rawLaunchParams = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? params.launchParams as Record<string, unknown>
        : undefined
      try {
        const opened = await miniAppDesktopRuntime.openCloudSystem({
          systemSlug,
          ...(launchSource === '' ? {} : { launchSource }),
          ...(rawLaunchParams === undefined ? {} : { launchParams: rawLaunchParams }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(opened)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        throw new ArkmePluginError(
          'miniapp-desktop-open-failed',
          error instanceof Error ? error.message : '打开系统小程序失败',
          true,
          502,
          { cause: error },
        )
      }
  },
  'miniapps.conversation.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
const kind = stringParam(params, 'kind').trim()
      let convCtx: DesktopMiniAppConversationContext
      if (kind === 'direct' || kind === 'group') {
        const sourceRef = stringParam(params, 'sourceRef').trim()
        convCtx = await service.resolveConversationMiniAppContext({ kind, sourceRef }, requestSignal)
      } else if (kind === 'team_channel') {
        const conversationRef = stringParam(params, 'conversationRef').trim()
        const rawSide = stringParam(params, 'teamSide').trim()
        const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
        convCtx = await service.resolveConversationMiniAppContext(
          { kind: 'team_channel', conversationRef, ...(teamSide ? { teamSide } : {}) },
          requestSignal,
        )
      } else {
        throw new ArkmePluginError('miniapp-conversation-unsupported', '仅支持查询 direct、group 或 team_channel 对话小程序', false, 400)
      }
      const raw = await service.extensionPost<{
        conversation_kind?: string
        items?: Array<Record<string, unknown>>
      }>(
        '/api/v1/miniapps/conversation-mounts/resolve-for-conversation',
        {
          conversation_kind: convCtx.kind,
          chat_session_uid: convCtx.chatSessionUid,
          ...(convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
          client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
        },
        requestSignal,
      )
      const items = Array.isArray(raw.items)
        ? raw.items.map((item) => ({
            extensionId: typeof item.extension_id === 'string' ? item.extension_id : '',
            name: typeof item.name === 'string' ? item.name : '',
            iconRef: typeof item.icon_ref === 'string' ? item.icon_ref : '',
            presentation: typeof item.presentation === 'string' ? item.presentation : 'fullscreen',
            sheetExpandable: item.sheet_expandable === true,
            isInstalled: item.is_installed === true,
            mountedBySelf: item.mounted_by_self === true,
            badgeCount: typeof item.badge_count === 'number' && Number.isFinite(item.badge_count) ? item.badge_count : 0,
            hasConversationState: item.has_conversation_state === true,
          })).filter((it) => it.extensionId !== '' && !(convCtx.kind === 'group' && isOfficialCommonGroupsMiniAppExtensionId(it.extensionId)))
        : []
      return { conversationKind: raw.conversation_kind || convCtx.kind, items }
  },
  'miniapps.conversation.hide': async (ctx) => {
const { service, params, requestSignal } = ctx
const extensionId = stringParam(params, 'extensionId').trim()
      const kind = stringParam(params, 'kind').trim()
      if (!extensionId) {
        throw new ArkmePluginError('miniapp-extension-id-required', '缺少小程序 ID', false, 400)
      }
      let convCtx: DesktopMiniAppConversationContext
      if (kind === 'direct' || kind === 'group') {
        convCtx = await service.resolveConversationMiniAppContext({ kind, sourceRef: stringParam(params, 'sourceRef').trim() }, requestSignal)
      } else if (kind === 'team_channel') {
        const rawSide = stringParam(params, 'teamSide').trim()
        const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
        convCtx = await service.resolveConversationMiniAppContext(
          { kind: 'team_channel', conversationRef: stringParam(params, 'conversationRef').trim(), ...(teamSide ? { teamSide } : {}) },
          requestSignal,
        )
      } else {
        throw new ArkmePluginError('miniapp-conversation-unsupported', '不支持隐藏该对话类型的小程序', false, 400)
      }
      await service.extensionPost(
        '/api/v1/miniapps/conversation-mounts/hide-in-conversation',
        {
          extension_id: extensionId,
          conversation_kind: convCtx.kind,
          chat_session_uid: convCtx.chatSessionUid,
          ...(convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
        },
        requestSignal,
      )
      return { hidden: true }
  },
  'miniapps.compliance.get': async (ctx) => {
const { params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return {
          enabled: true,
          policy: {
            version: 0,
            mode: 'normal',
            effectiveForUser: false,
            marketMiniAppEntryEnabled: true,
            gameEntryEnabled: true,
            includeTeamMiniApps: false,
            takedownNotice: '该小程序已下架，暂无法使用',
            offlineGraceSeconds: 86_400,
            exemptExtensionIds: [],
            serverTimeMs: 0,
            fetchedAtMs: 0,
          },
        }
      }
      return await miniAppDesktopRuntime.refreshCompliancePolicy({
        force: params.force === true,
        ...(requestSignal ? { signal: requestSignal } : {}),
      })
  },
  'miniapps.desktop.destroy-session': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { destroyed: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { destroyed: false }
      }
      return miniAppDesktopRuntime.destroySession(sessionId)
  },
  'miniapps.desktop.resolve-conversation-locate': async (ctx) => {
const { service, params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const mode = stringParam(params, 'mode').trim()
      const verified = mode === 'record'
        ? await miniAppDesktopRuntime.verifyBoundConversationQuickNoteRecordRead(sessionId)
        : await miniAppDesktopRuntime.verifyBoundConversationChatRead(sessionId)
      if (!verified) {
        throw new ArkmePluginError(
          'miniapp-conversation-session-required',
          mode === 'record'
            ? '仅当前账号已授权 record:read 且绑定快记上下文的小程序会话可按记录定位'
            : '仅当前账号已授权 chat:read 且绑定对话的小程序会话可解析定位目标',
          false,
          403,
        )
      }
      const { context: bound, accountScope } = verified
      if (mode === 'authorize_only') {
        return { authorized: true as const }
      }
      if (mode === 'date') {
        const date = stringParam(params, 'date').trim()
        const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
        const validCalendarDate = dateMatch !== null && (() => {
          const y = Number(dateMatch[1])
          const m = Number(dateMatch[2])
          const d = Number(dateMatch[3])
          if (m < 1 || m > 12 || d < 1 || d > 31) return false
          const dt = new Date(Date.UTC(y, m - 1, d))
          return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
        })()
        if (!validCalendarDate) {
          throw new ArkmePluginError('miniapp-locate-date-invalid', '无效的定位日期格式', false, 400)
        }
        const boundSourceRef = bound.sourceRef?.trim() ?? ''
        if (!boundSourceRef) {
          throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
        }
        const timezone = stringParam(params, 'timezone').trim() || 'Asia/Shanghai'
        if (bound.kind === 'quick_note') {
          const page = await service.calendarRecords({
            sourceRef: boundSourceRef,
            bucketDate: date,
            timezone,
            limit: 1,
            oldestFirst: true,
            offlineAnchorFallback: true,
            ...(requestSignal === undefined ? {} : { signal: requestSignal }),
          })
          const first = page.items[0]
          if (!first) {
            throw new ArkmePluginError('miniapp-locate-date-empty', '该日期暂无可定位的消息记录', false, 404)
          }
          return {
            mode: 'date' as const,
            date,
            messageUid: first.recordUid,
            sendAtMillis: first.sendAtMillis,
          }
        }
        const timezoneOffsetMillis = numberParam(params, 'timezoneOffsetMillis', 28_800_000)
        // Online uses revision/TTL-verified live stats (0ms memory hit when warm, fresh on revision change);
        // offline transport failures fall back seamlessly to SQLite calendar_stats_cache inside chatStatistics.
        const stats = await service.calendarChatStatistics({
          sourceRef: boundSourceRef,
          timezone,
          timezoneOffsetMillis,
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        const matchedDay = stats.days.find((d) => d.bucketDate === date)
        if (!matchedDay?.anchor) {
          throw new ArkmePluginError('miniapp-locate-date-empty', '该日期暂无可定位的消息记录', false, 404)
        }
        return {
          mode: 'date' as const,
          date,
          messageUid: matchedDay.anchor.recordUid,
          sendAtMillis: matchedDay.anchor.sendAtMillis,
          recordOwnerUserId: matchedDay.anchor.recordOwnerUserId,
        }
      }
      if (mode === 'analysis_source') {
        if (bound.kind === 'quick_note') {
          throw new ArkmePluginError('miniapp-locate-mode-unsupported', '快记日历上下文仅支持按日期定位', false, 400)
        }
        const scope = stringParam(params, 'scope').trim()
        const resultId = stringParam(params, 'resultId').trim()
        const messageSourceRef = stringParam(params, 'messageSourceRef').trim()
        const timezone = stringParam(params, 'timezone').trim() || 'Asia/Shanghai'
        const sender = stringParam(params, 'sender').trim() || 'all'
        const rawFromDate = typeof params.fromDate === 'string' && params.fromDate.trim() !== '' ? params.fromDate.trim() : null
        const rawToDate = typeof params.toDate === 'string' && params.toDate.trim() !== '' ? params.toDate.trim() : null
        if (!resultId || !messageSourceRef) {
          throw new ArkmePluginError('miniapp-locate-source-invalid', '缺少定位所需的快照或来源标识', false, 400)
        }
        if (scope === 'conversation_words') {
          const target = await service.conversationWordsSource(
            {
              accountScope,
              sourceRef: bound.sourceRef,
              timezone,
              fromDate: rawFromDate,
              toDate: rawToDate,
              sender,
              resultId,
              messageSourceRef,
            },
            requestSignal,
          )
          return { mode: 'analysis_source' as const, ...target }
        }
        if (scope === 'conversation_activity') {
          if (typeof params.hour !== 'number' || !Number.isInteger(params.hour) || params.hour < 0 || params.hour > 23) {
            throw new ArkmePluginError('miniapp-locate-hour-invalid', '活跃时间定位缺少合法的小时参数（0–23）', false, 400)
          }
          const hour = params.hour
          let weekday: number | null = null
          if (params.weekday !== undefined && params.weekday !== null) {
            if (typeof params.weekday !== 'number' || !Number.isInteger(params.weekday) || params.weekday < 1 || params.weekday > 7) {
              throw new ArkmePluginError('miniapp-locate-weekday-invalid', '活跃时间定位星期参数无效（1–7）', false, 400)
            }
            weekday = params.weekday
          }
          const target = await service.conversationActivitySource(
            {
              accountScope,
              sourceRef: bound.sourceRef,
              timezone,
              fromDate: rawFromDate,
              toDate: rawToDate,
              sender,
              resultId,
              messageSourceRef,
              hour,
              weekday,
            },
            requestSignal,
          )
          return { mode: 'analysis_source' as const, ...target }
        }
        throw new ArkmePluginError('miniapp-locate-scope-invalid', '不支持的分析定位范围', false, 400)
      }
      if (mode === 'record') {
        if (bound.kind !== 'quick_note') {
          throw new ArkmePluginError('miniapp-locate-mode-unsupported', '按记录定位仅支持快记上下文', false, 400)
        }
        const recordUid = stringParam(params, 'recordUid').trim()
        if (!recordUid || recordUid.length > 160) {
          throw new ArkmePluginError('miniapp-locate-record-invalid', '无效的快记标识', false, 400)
        }
        const detail = await service.personalRecordDetail(recordUid, requestSignal)
        if (!detail || detail.status !== 1) {
          throw new ArkmePluginError('miniapp-locate-record-not-found', '未找到可定位的快记记录', false, 404)
        }
        return {
          mode: 'record' as const,
          messageUid: detail.itemUid,
          sendAtMillis: detail.sendAtMillis,
        }
      }
      if (mode === 'sequence') {
        if (bound.kind !== 'direct' && bound.kind !== 'group') {
          throw new ArkmePluginError('miniapp-locate-mode-unsupported', '按序号定位仅支持私聊或群聊上下文', false, 400)
        }
        const boundSourceRef = bound.sourceRef?.trim() ?? ''
        if (!boundSourceRef) {
          throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
        }
        const seq = numberParam(params, 'sequence', 0)
        if (!Number.isSafeInteger(seq) || seq <= 0) {
          throw new ArkmePluginError('miniapp-locate-sequence-invalid', '无效的定位消息序号', false, 400)
        }
        const page = await service.readSource(boundSourceRef, {
          cursor: { beforeSequence: seq + 1 },
          limit: 10,
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        const matched = page.items.find((it) => it.sequence === seq)
        if (!matched) {
          throw new ArkmePluginError('miniapp-locate-sequence-not-found', '未找到对应序号的对话消息', false, 404)
        }
        return {
          mode: 'sequence' as const,
          messageUid: matched.itemUid,
          sendAtMillis: matched.sendAtMillis,
          ...(matched.recordOwnerUserId !== undefined ? { recordOwnerUserId: matched.recordOwnerUserId } : {}),
        }
      }
      throw new ArkmePluginError('miniapp-locate-mode-invalid', '不支持的小程序定位模式', false, 400)
  },
  'miniapps.desktop.resolve-contacts-target': async (ctx) => {
const { service, params, requestSignal, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (
        !(await miniAppDesktopRuntime.verifyActiveSystemSession(sessionId, 'contacts')) &&
        !(await miniAppDesktopRuntime.verifyActiveSystemSession(sessionId, 'mail'))
      ) {
        throw new ArkmePluginError('miniapp-system-session-required', '仅当前账号的官方系统小程序会话可解析跳转目标', false, 403)
      }
      const rawKind = stringParam(params, 'targetKind').trim()
      if (rawKind !== 'direct' && rawKind !== 'group' && rawKind !== 'bot' && rawKind !== 'contact_world') {
        throw new ArkmePluginError('contacts-target-invalid', '不支持的联系人目标类型', false, 400)
      }
      const chatSessionUid = stringParam(params, 'chatSessionUid').trim()
      const displayName = stringParam(params, 'displayName').trim()
      const rawUserId = typeof params.userId === 'number' && Number.isSafeInteger(params.userId) && params.userId > 0 ? params.userId : undefined
      const rawBotId =
        typeof params.botId === 'number' && Number.isSafeInteger(params.botId) && params.botId > 0
          ? String(params.botId)
          : typeof params.botId === 'string' && params.botId.trim() !== ''
            ? params.botId.trim()
            : undefined
      return await service.resolveContactsMiniAppTarget(
        {
          targetKind: rawKind,
          ...(chatSessionUid === '' ? {} : { chatSessionUid }),
          ...(rawUserId === undefined ? {} : { userId: rawUserId }),
          ...(rawBotId === undefined ? {} : { botId: rawBotId }),
          ...(displayName === '' ? {} : { displayName }),
        },
        requestSignal,
      )
  },
  'miniapps.desktop.visit-open': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { opened: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { opened: false }
      }
      const visitId = stringParam(params, 'visitId').trim()
      const launchSource = stringParam(params, 'launchSource').trim()
      return miniAppDesktopRuntime.openUsageSession({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        ...(launchSource === '' ? {} : { launchSource }),
      })
  },
  'miniapps.desktop.update-launch-params': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { updated: false, launchParams: {} }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { updated: false, launchParams: {} }
      }
      const rawLp = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? (params.launchParams as Record<string, unknown>)
        : undefined
      return miniAppDesktopRuntime.updateLaunchParams({
        sessionId,
        ...(rawLp === undefined ? {} : { launchParams: rawLp }),
      })
  },
  'miniapps.desktop.close': (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { closed: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { closed: false }
      }
      const visitId = stringParam(params, 'visitId').trim()
      const rawDuration = typeof params.durationMs === 'number' && Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? Math.round(params.durationMs)
        : undefined
      return miniAppDesktopRuntime.closeSession({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        ...(rawDuration === undefined ? {} : { durationMs: rawDuration }),
      })
  },
  'miniapps.desktop.storage-summary': async (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { cleanableCacheBytes: 0, inactiveBundleBytes: 0, activeBundleBytes: 0, protectedLocalSaveBytes: 0, totalBytes: 0, items: [] }
      }
      const extensionId = stringParam(params, 'extensionId').trim()
      return await miniAppDesktopRuntime.getStorageSummary(extensionId === '' ? undefined : { extensionId })
  },
  'miniapps.desktop.clear-cache': async (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { clearedBytes: 0, preservedSaveBytes: 0, clearedApps: 0 }
      }
      const extensionId = stringParam(params, 'extensionId').trim()
      return await miniAppDesktopRuntime.clearMiniAppCache(extensionId === '' ? undefined : { extensionId })
  },
  'miniapps.desktop.clear-bundle': async (ctx) => {
const { params, miniAppDesktopRuntime } = ctx
if (!miniAppDesktopRuntime) {
        return { clearedBytes: 0, skippedActive: false }
      }
      const extensionId = stringParam(params, 'extensionId').trim()
      if (extensionId === '') {
        return { clearedBytes: 0, skippedActive: false }
      }
      return await miniAppDesktopRuntime.clearMiniAppBundle({ extensionId })
  },
  'extensions.metadata.update': async (ctx) => {
const { params } = ctx
const marketReader = () => resolveMarketReader(ctx)
return await marketReader().updateMetadata({
      extensionId: stringParam(params, 'extensionId'),
      name: stringParam(params, 'name'),
      description: stringParam(params, 'description'),
      visibility: extensionEditableVisibilityParam(params),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
  },
  'extensions.share.rotate': async (ctx) => {
const { params } = ctx
const marketReader = () => resolveMarketReader(ctx)
return await marketReader().rotateShareLink({
		extensionId: stringParam(params, 'extensionId'),
		clientMutationId: stringParam(params, 'clientMutationId'),
	})
  },
  'extensions.share.detail': async (ctx) => {
const { params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const shareRef = stringParam(params, 'shareRef')
		const reader = marketReader()
		return await (requestSignal === undefined ? reader.readSharedDetail(shareRef) : reader.readSharedDetail(shareRef, requestSignal))
  },
  'extensions.share.resolve-target': async (ctx) => {
const { params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const shareRef = stringParam(params, 'shareRef')
		const reader = marketReader()
		return await (requestSignal === undefined
			? reader.resolveSharedCatalogTarget(shareRef)
			: reader.resolveSharedCatalogTarget(shareRef, requestSignal))
  },
  'extensions.share.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
const marketReader = () => resolveMarketReader(ctx)
const shareRef = stringParam(params, 'shareRef')
		const reader = marketReader()
		const item = await (requestSignal === undefined
			? reader.resolveSharedCatalogDetail(shareRef)
			: reader.resolveSharedCatalogDetail(shareRef, requestSignal))
		return (await enrichExtensionAuthors(service, [item]))[0]
  },
  'extensions.delete': async (ctx) => {
const { params, ownedExtensionInventory } = ctx
return await requireOwnedExtensionInventory(ownedExtensionInventory).delete({
      extensionId: stringParam(params, 'extensionId'),
    })
  },
  'extensions.installed-list': (ctx) => {
const { extensionManager } = ctx
return requireExtensionManager(extensionManager).listInstalled()
  },
  'extensions.quarantine.status': async (ctx) => {
const { desktopQuarantine } = ctx
return await requireDesktopQuarantine(desktopQuarantine).status()
  },
  'extensions.quarantine.dismiss': async (ctx) => {
const { params, desktopQuarantine } = ctx
return await requireDesktopQuarantine(desktopQuarantine).dismiss(
      stringParam(params, 'packageName'),
    )
  },
  'extensions.quarantine.reenable': async (ctx) => {
const { params, desktopQuarantine } = ctx
return await requireDesktopQuarantine(desktopQuarantine).reenable(
      stringParam(params, 'packageName'),
    )
  },
  'extensions.quarantine.health': async (ctx) => {
const { params, desktopQuarantine } = ctx
return await requireDesktopQuarantine(desktopQuarantine).health(
      stringParam(params, 'packageName'),
    )
  },
  'extensions.publish.list': async (ctx) => {
const { params, extensionManager, requestSignal } = ctx
return await requireExtensionManager(extensionManager).publishSessions(numberParam(params, 'limit', 20), numberParam(params, 'offset', 0), requestSignal)
  },
  'extensions.publish.status': async (ctx) => {
const { params, extensionManager, requestSignal } = ctx
return await requireExtensionManager(extensionManager).publishStatus(stringParam(params, 'publishSessionId'), requestSignal)
  },
  'extensions.publish.resume': async (ctx) => {
const { params, extensionManager, requestSignal } = ctx
return await requireExtensionManager(extensionManager).resumePublish(stringParam(params, 'publishSessionId'), requestSignal)
  },
  'extensions.mine.list': async (ctx) => {
const { params, ownedExtensionInventory, requestSignal, cloudMarketClient } = ctx
if (ownedExtensionInventory !== undefined) {
        return await ownedExtensionInventory.list({
          ...(stringParam(params, 'currentSessionId').trim() === '' ? {} : { currentSessionId: stringParam(params, 'currentSessionId').trim() }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
      }
      if (cloudMarketClient !== undefined) {
        return await cloudMarketClient.listOwnedCloud(requestSignal)
      }
      return await requireOwnedExtensionInventory(ownedExtensionInventory).list({
        ...(stringParam(params, 'currentSessionId').trim() === '' ? {} : { currentSessionId: stringParam(params, 'currentSessionId').trim() }),
      })
  },
  'extensions.mine.publish': async (ctx) => {
const { params, ownedExtensionInventory, requestSignal } = ctx
return await requireOwnedExtensionInventory(ownedExtensionInventory).publish({
      ownedRef: stringParam(params, 'ownedRef'),
      name: stringParam(params, 'name'),
      description: stringParam(params, 'description'),
      version: stringParam(params, 'version'),
      visibility: extensionVisibilityParam(params),
      ...(stringParam(params, 'changelog').trim() === '' ? {} : { changelog: stringParam(params, 'changelog') }),
		...(stringParam(params, 'githubRepositoryUrl').trim() === '' ? {} : { githubRepositoryUrl: stringParam(params, 'githubRepositoryUrl') }),
      clientMutationId: stringParam(params, 'clientMutationId'),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'extensions.enabled-state': (ctx) => {
const { params, extensionManager } = ctx
return requireExtensionManager(extensionManager).enabledState(
      stringParam(params, 'extensionId'),
    )
  },
  'extensions.enabled.set': async (ctx) => {
const { params, extensionManager } = ctx
return await requireExtensionManager(extensionManager).setEnabled({
      agent: undefined,
      extensionId: stringParam(params, 'extensionId'),
      enabled: requiredBooleanParam(params, 'enabled'),
    })
  },
  'extensions.preview.delete': async (ctx) => {
const { params, extensionManager } = ctx
return await requireExtensionManager(extensionManager).deletePreview({
      extensionId: stringParam(params, 'extensionId'),
      previewRef: stringParam(params, 'previewRef'),
      expectedRevision: numberParam(params, 'expectedRevision', -1),
    })
  },
  'extensions.preview.reorder': async (ctx) => {
const { params, extensionManager } = ctx
return await requireExtensionManager(extensionManager).reorderPreviews({
      extensionId: stringParam(params, 'extensionId'),
      orderedPreviewRefs: stringListParam(params, 'orderedPreviewRefs'),
      expectedRevision: numberParam(params, 'expectedRevision', -1),
    })
  },
  'extensions.updates': async (ctx) => {
const { extensionManager } = ctx
return await requireExtensionManager(extensionManager).updates()
  },
  'extensions.install.preview': async (ctx) => {
const { params, extensionManager } = ctx
return await requireExtensionManager(extensionManager).previewInstall(
      stringParam(params, 'extensionId'),
      stringParam(params, 'version') || undefined,
    )
  },
  'extensions.install.start': (ctx) => {
const { params, extensionInstallTasks } = ctx
return requireExtensionInstallTasks(extensionInstallTasks).start({
      extensionId: stringParam(params, 'extensionId'),
      ...(stringParam(params, 'version') === '' ? {} : { version: stringParam(params, 'version') }),
      sessionId: stringParam(params, 'sessionId'),
    })
  },
  'extensions.install.status': (ctx) => {
const { params, extensionInstallTasks } = ctx
return requireExtensionInstallTasks(extensionInstallTasks).status(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
  },
  'extensions.install.pause': (ctx) => {
const { params, extensionInstallTasks } = ctx
return requireExtensionInstallTasks(extensionInstallTasks).pause(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
  },
  'extensions.install.resume': (ctx) => {
const { params, extensionInstallTasks } = ctx
return requireExtensionInstallTasks(extensionInstallTasks).resume(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
  },
  'extensions.uninstall': async (ctx) => {
const { params, extensionInstallTasks } = ctx
return await requireExtensionInstallTasks(extensionInstallTasks).uninstall({
      extensionId: stringParam(params, 'extensionId'),
      sessionId: stringParam(params, 'sessionId'),
    })
  },
  'extensions.restart': async (ctx) => {
const { params, extensionInstallTasks } = ctx
return await requireExtensionInstallTasks(extensionInstallTasks).restart(
      stringParam(params, 'extensionId'),
    )
  },
  'extensions.client.failure': async (ctx) => {
const { params, extensionManager } = ctx
return await requireExtensionManager(extensionManager).reportClientFailure({
      identityKey: stringParam(params, 'identityKey'),
      extensionId: stringParam(params, 'extensionId'),
      version: stringParam(params, 'version'),
      clientInstanceKey: stringParam(params, 'clientInstanceKey'),
      clientContentDigest: stringParam(params, 'clientContentDigest'),
      clientOwnerKey: stringParam(params, 'clientOwnerKey'),
      kind: stringParam(params, 'kind'),
      message: stringParam(params, 'message'),
    })
  },
  'extensions.persistent.client-state': (ctx) => {
const { params, extensionManager } = ctx
return requireExtensionManager(extensionManager).persistentClientState(
      stringParam(params, 'extensionId'),
      stringParam(params, 'version'),
    )
  },
  'extensions.bundle.client-state': (ctx) => {
const { params, extensionManager } = ctx
return requireExtensionManager(extensionManager).bundleClientState(
      stringParam(params, 'packageName'),
      stringParam(params, 'version'),
      stringParam(params, 'clientContentDigest'),
    )
  },
  'extensions.persistent.invoke': async (ctx) => {
const { params, extensionManager, extensionRuntime } = ctx
const extensionId = stringParam(params, 'extensionId')
      const version = stringParam(params, 'version')
      const state = await requireExtensionManager(extensionManager).persistentClientState(extensionId, version)
      if (!state.mount) {
        throw new ArkmePluginError('extension-runtime-unavailable', '插件不可用，请重启 DSH 后重试', false, 409)
      }
      return await requireExtensionRuntime(extensionRuntime).invokePersistent(extensionId, stringParam(params, 'method'), params.args)
  },
  'extensions.bundle.invoke': async (ctx) => {
const { params, extensionRuntime } = ctx
return await requireExtensionRuntime(extensionRuntime).invokeBundle(
      stringParam(params, 'packageName'),
      stringParam(params, 'method'),
      params.args,
    )
  },
}
