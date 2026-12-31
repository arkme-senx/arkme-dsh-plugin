import { type HostRouteContext, type HostRouteTable, numberParam, objectArrayParam, optionalNumberParam, optionalTeamStringParam, requireTeamService, stringParam } from './types.js'
import type { ArkmeTeamProfileUpdate } from '../team-profile-contract.js'

export const teamHostRoutes: HostRouteTable = {
  'team.app.outbound.open': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.group.context': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.group.request': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.workspace.request': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.public-card': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.member.set-role': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.member.self-nickname.set': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.invite.get': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.invite.manage': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.hardware.self-status': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.hardware.door-open': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.hardware.door-job': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.app.hardware.door-policy': async ({ service, operation, params, requestSignal }) => await service.executeTeamApp(operation as import('../team-app-contract.js').TeamAppOperation, params, requestSignal),
  'team.external': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.externalChats(stringParam(params, 'operation') as import('../team-external-chat-contract.js').ExternalChatOperation, (params.params ?? {}) as Record<string,unknown>, requestSignal)
  },
  'team.messages.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.forwardTeamMessages(params.input as import('../team-message-contract.js').TeamForwardInput,requestSignal)
  },
  'team.messages.copy-link': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createTeamMessageCopyLink(stringParam(params,'conversationRef'),params.selections as {messageRef:string;version:number}[],requestSignal)
  },
  'team.messages.recall': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recallTeamMessage(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),requestSignal)
  },
  'team.messages.report': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.reportTeamMessage(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),numberParam(params,'version',0),params.reason as import('../team-message-contract.js').TeamReportReason,optionalTeamStringParam(params,'description'),requestSignal)
  },
  'team.messages.preflight': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.preflightTeamMessages(stringParam(params,'conversationRef'),params.selections as {messageRef:string;version:number}[],requestSignal)
  },
  'team.messages.marks-read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamMarks(stringParam(params,'conversationRef'),params.audience as import('../team-message-contract.js').TeamMarkAudience,params.markRefs as string[],requestSignal)
  },
  'team.messages.marks-change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.changeTeamMark(stringParam(params,'conversationRef'),params.audience as import('../team-message-contract.js').TeamMarkAudience,stringParam(params,'markRef'),params.change as import('../message-annotations.js').MessageUnderlineChange,requestSignal)
  },
  'team.messages.conversations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listTeamConversations(params.side as import('../team-app-contract.js').TeamSide,params.options as {cursor?:string;limit?:number},requestSignal)
  },
  'team.messages.edit': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.editTeamMessage(params.command as import('../team-snapshot-contract.js').TeamEditCommand,requestSignal)
  },
  'team.messages.edit-receipt': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamEditReceipt(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),stringParam(params,'revisionUid'),requestSignal)
  },
  'team.messages.edit-metadata-freeze': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.freezeTeamEditMetadata(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),params.metadata as import('../team-snapshot-contract.js').TeamEditMetadata,requestSignal)
  },
  'team.messages.snapshot-capabilities': async (ctx) => {
const { service, requestSignal } = ctx
return await service.teamSnapshotCapabilities(requestSignal)
  },
  'team.messages.metadata-freeze': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.freezeTeamMetadata(stringParam(params,'conversationRef'),stringParam(params,'operationUid'),params.metadata as import('../team-snapshot-contract.js').TeamRecordMetadata,requestSignal)
  },
  'team.messages.snapshot': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamMessageSnapshot(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),requestSignal)
  },
  'team.messages.extensions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamExtensions(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),params.options as import('../team-message-contract.js').TeamExtensionOptions,requestSignal)
  },
  'team.history': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.teamHistory(stringParam(params,'conversationRef'),params.action as import('../team-history-contract.js').TeamHistoryAction,(params.options ?? {}) as import('../team-history-contract.js').TeamHistoryOptions,requestSignal)
  },
  'team.history.export-chunk': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamHistoryExportChunk(stringParam(params,'resultRef'),typeof params.cursor==='string'?params.cursor:undefined,requestSignal)
  },
  'team.messages.mention-candidates': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamMentionCandidates(stringParam(params,'conversationRef'),stringParam(params,'teamRef'),params.options as {cursor?:string;limit?:number},requestSignal)
  },
  'team.messages.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readTeamMessages(stringParam(params,'conversationRef'),params.options as import('../team-message-contract.js').TeamMessageReadOptions,requestSignal)
  },
  'team.messages.send': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sendTeamMessage(params.command as import('../team-send-contract.js').TeamSendInput,requestSignal)
  },
  'team.messages.tasks': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.teamMessageTasks(stringParam(params,'conversationRef'),requestSignal)
  },
  'team.messages.task-update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateTeamSend(stringParam(params,'conversationRef'),stringParam(params,'taskRef'),params.action as 'retry'|'cancel',requestSignal)
  },
  'team.entries.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listTeamEntryPreferences(stringParam(params, 'cursor'), requestSignal,params.scope==='workspace'?'workspace':undefined)
  },
  'team.entries.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.queryTeamEntryPreferences(params.entries as import('../team-entry-preference-contract.js').TeamEntryReference[], requestSignal,params.scope==='workspace'?'workspace':undefined)
  },
  'team.entries.change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.changeTeamEntryPreferences(params.command as import('../team-entry-preference-contract.js').TeamEntryPreferenceCommand, requestSignal)
  },
  'team.notifications.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listTeamNotificationConversations(stringParam(params,'side') as 'team'|'external',stringParam(params,'cursor'),requestSignal)
  },
  'team.notifications.get': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.getTeamNotificationPolicy(stringParam(params,'conversationRef'),requestSignal)
  },
  'team.notifications.set': async (ctx) => {
const { service, params, requestSignal } = ctx
if(typeof params?.muted!=='boolean') throw new TypeError('muted must be a boolean')
      return await service.setTeamNotificationPolicy(stringParam(params,'conversationRef'),params.muted,requestSignal)
  },
  'team.members.manage': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.teamMemberManagement(params.request as import('../team-member-add-contract.js').TeamMemberManagementRequest, requestSignal)
  },
  'team.profile.get': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.getTeamProfile(stringParam(params,'jotmoId'),requestSignal)
  },
  'team.profile.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateTeamProfile(stringParam(params,'profileRef'),params.command as ArkmeTeamProfileUpdate,requestSignal)
  },
  'team.profile.avatar.upload': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.uploadTeamAvatar(stringParam(params,'profileRef'),stringParam(params,'contentBase64'),stringParam(params,'uploadUid'),requestSignal)
  },
  'team.profile.avatar.abort': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.abortTeamAvatar(stringParam(params,'uploadRef'),requestSignal)
  },
  'team.list': async (ctx) => {
const { params, requestSignal, teamService } = ctx
const limit = optionalNumberParam(params, 'limit')
      const pageCursor = optionalTeamStringParam(params, 'pageCursor')
      return await requireTeamService(teamService).list({
        ...(limit === undefined ? {} : { limit }),
        ...(pageCursor === undefined ? {} : { pageCursor }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'team.resolve': async (ctx) => {
const { params, requestSignal, teamService } = ctx
return await requireTeamService(teamService).resolve(
      objectArrayParam(params, 'items').map(item => {
        const limit = optionalNumberParam(item, 'limit')
        const pageCursor = optionalTeamStringParam(item, 'pageCursor')
        return {
          itemId: stringParam(item, 'itemId'),
          query: stringParam(item, 'query'),
          ...(limit === undefined ? {} : { limit }),
          ...(pageCursor === undefined ? {} : { pageCursor }),
        }
      }),
      requestSignal,
    )
  },
  'team.members.list': async (ctx) => {
const { params, requestSignal, teamService } = ctx
const limit = optionalNumberParam(params, 'limit')
      const pageCursor = optionalTeamStringParam(params, 'pageCursor')
      return await requireTeamService(teamService).listMembers(
        stringParam(params, 'teamRef'),
        {
          ...(limit === undefined ? {} : { limit }),
          ...(pageCursor === undefined ? {} : { pageCursor }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
  },
  'team.create': async (ctx) => {
const { params, requestSignal, teamService } = ctx
return await requireTeamService(teamService).create(
      objectArrayParam(params, 'items').map(item => ({
        itemId: stringParam(item, 'itemId'),
        idempotencyKey: stringParam(item, 'idempotencyKey'),
        name: stringParam(item, 'name'),
        jotmoId: stringParam(item, 'jotmoId'),
      })),
      requestSignal,
    )
  },
  'team.join-by-jotmo-id': async (ctx) => {
const { params, requestSignal, teamService } = ctx
return await requireTeamService(teamService).joinByJotmoID(
      objectArrayParam(params, 'items').map(item => ({
        itemId: stringParam(item, 'itemId'),
        jotmoId: stringParam(item, 'jotmoId'),
      })),
      requestSignal,
    )
  },
  'team.messages.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deleteTeamMessage(stringParam(params, 'conversationRef'), stringParam(params, 'messageRef'), requestSignal)
  },
  'team.world': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.teamWorld(params as unknown as import('../team-world-contract.js').TeamWorldRequest, requestSignal)
  },
  'team.memory': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.teamMemory(params as unknown as import('../team-memory-contract.js').TeamMemoryRequest, requestSignal)
  },
}
