import {selectedTextPrepareTool,selectedTextForwardTool,selectedTextOriginalTool} from './conversation/selected-text-forward.js'
import { recordHistoryToolModule } from './records/history.js'
import { publicSocialToolModules } from './groups/public-social.js'
import { recordExportToolModules } from './records/export.js'
import {teamOutboundToolModule} from './conversation/team-outbound.js'
import {teamMemberTools} from './contacts/team-members.js'
import {groupIdentitiesToolModule,teamPublicCardToolModule} from './conversation/team-group-identity.js'
import {teamGroupsReadTool,teamGroupsChangeTool,teamWorkspaceTool} from './conversation/team-groups.js'
import { teamEntryTools } from './contacts/team-entries.js'
import { teamWorldReadTool, teamWorldWriteTool } from './world/team-world.js'
import {worldSoundReadTool,worldSoundWriteTool} from './world/sound-excerpts.js'
import { worldSuggestionsReadTool, worldSuggestionsWriteTool } from './world/suggestions.js'
import { worldReplyTool } from './world/reply.js'
import { worldReactionReadTool, worldReactionWriteTool } from './world/reactions.js'
import { realtimeDictationTool } from './recordings/realtime-dictation.js'
import { articlesTool } from './records/articles.js'
import {teamMessageTools} from './conversation/team-messages.js'
import { readMessageExtensionsSummaryToolModule, readMessageMarksToolModule, writeMessageMarkToolModule, quoteMessageReplyToolModule } from './conversation/message-marks-quotes.js'
import { thoughtReplyToolModules } from './conversation/thought-replies.js'
import {teamExternalChatTools} from './contacts/team-external-chat.js'
import { analyticsToolModules } from './conversation/analytics.js'
import {teamNotificationTools} from './contacts/team-notifications.js'
import { nativeAnnotationTools } from './conversation/native-annotations.js'
import { relationPagesTool } from './relations/pages.js'
import { dayReviewReadTool, dayReviewWriteTool } from './calendar/day-review.js'
import { messageSyncToolModules } from './conversation/message-sync.js'
import {teamProfileTools} from './contacts/team-profile.js'
import { officialNotificationToolModules } from './account/official-notifications.js'
import { selfRoleToolModules } from './records/self-roles.js'
import { privateInteractionSummaryToolModule, privateInteractionsQueryToolModule } from './conversation/private-interactions.js'
import { archiveToolModules } from './conversation/archive.js'
import { memberPageToolModules } from './conversation/member-pages.js'
import { arkoToolModules } from './arko/index.js'
import { memoryToolModules } from './memory/index.js'
import { readReactionsToolModule, writeReactionsToolModule } from './conversation/reactions.js'
import { botToolModules } from './bots/index.js'
import { callHistoryToolModules } from './calls/index.js'
import { recordCalendarToolModules } from './calendar/index.js'
import { arrangementToolModules } from './arrangements/create.js'
import { arrangementManageToolModules } from './arrangements/manage.js'
import { topicGovernanceToolModules } from './conversation/topic-governance.js'
import { dingTalkBoundToolModules } from './conversation/dingtalk-bound.js'
import { docsToolModules } from './conversation/docs.js'
import { musicWorkToolModules } from './world/music-works.js'
import type { ArkmeToolModule } from '../contract/module.js'
import { accountBusinessToolModules } from './account/index.js'
import { listSourcesToolModule, pinBotDirectoryToolModule } from './conversation/list-sources.js'
import { topicHomeVisibilityToolModule } from './conversation/topic-home-visibility.js'
import { groupAiPolishToolModule } from './conversation/group-ai-polish.js'
import { addFavoriteStickerToolModule, listFavoriteStickersToolModule, manageFavoriteStickerToolModule, sendFavoriteStickerToolModule } from './conversation/favorite-stickers.js'
import { readSourceToolModule } from './conversation/read-source.js'
import { copyLinkExtendToolModule } from './conversation/copy-link-extend.js'
import { messageReadReceiptToolModules } from './conversation/read-receipts.js'
import { personRecordsToolModule, sourceMemberRecordsToolModule, sourceMembersToolModule } from './conversation/member-records.js'
import { reportMessageToolModule } from './conversation/report-message.js'
import { recallPolicyToolModules } from './conversation/recall-policy.js'
import { chatMessageActionToolModule, withdrawMessageToolModule } from './conversation/withdraw-message.js'
import { relatedRecordingsToolModule } from './conversation/related-recordings.js'
import { sharedRecordingDetailToolModule } from './conversation/shared-recording-detail.js'
import { userBanToolModules } from './conversation/user-ban.js'
import { directMessageAdmissionToolModule, directMessageRefusalToolModule } from './conversation/direct-message-refusal.js'
import { sendDirectTextToolModule } from './conversation/send-direct-text.js'
import { sendTextToolModule } from './conversation/send-text.js'
import { startCallToolModule } from './conversation/start-call.js'
import { conversationMarkReadToolModule, unreadConversationsToolModule } from './conversation/unread.js'
import { aiVideoToolModule } from './media/ai-video.js'
import { textAiVideoToolModule } from './media/text-ai-video.js'
import { readImageToolModule } from './media/read-image.js'
import { fileToolModules } from './media/files.js'
import { recordingToolModules } from './recordings/index.js'
import { createRecordToolModule } from './records/create.js'
import { recordManifestImportToolModule } from './records/import-manifest.js'
import { reeditRecordToolModule } from './records/reedit.js'
import { listImagesToolModule } from './records/images.js'
import { recentRecordsToolModule } from './records/recent.js'
import { searchRecordsToolModule } from './records/search.js'
import {
  worldMineToolModule,
  worldUserToolModule,
  worldPublishTextToolModule,
  worldRecentToolModule,
  worldVoiceprintSocialContextToolModule,
  worldVoiceprintInviteToolModule,
  worldOpenPrivateChatToolModule,
} from './world/index.js'
import { wechatToolModules } from './wechat/index.js'
import { extensionReviewToolModules } from './extensions/reviews.js'
import { groupMemberToolModules } from './groups/index.js'
import { contactToolModules } from './contacts/index.js'
import { directoryReadToolModule } from './contacts/directory.js'
import { groupToolModules } from './groups/index.js'
import { voiceprintToolModules } from './voiceprint/index.js'

/** Stable model-facing order retained from the pre-catalog registration path. */
export const businessToolModules: readonly ArkmeToolModule[] = [
  ...recordExportToolModules,
  teamOutboundToolModule,groupIdentitiesToolModule,teamPublicCardToolModule,teamGroupsReadTool,teamGroupsChangeTool,teamWorkspaceTool,
  realtimeDictationTool,
  ...nativeAnnotationTools,
  ...messageSyncToolModules,
  ...selfRoleToolModules,
  ...officialNotificationToolModules,
  directoryReadToolModule,
  ...teamProfileTools,
  ...teamMemberTools,
  ...teamExternalChatTools,
  ...teamMessageTools,
  ...teamNotificationTools,
  ...teamEntryTools,
  recentRecordsToolModule,
  ...accountBusinessToolModules,
  ...contactToolModules,
  ...groupToolModules,
  ...arkoToolModules,
  ...memoryToolModules,
  searchRecordsToolModule,
  ...recordCalendarToolModules,
  dayReviewReadTool, dayReviewWriteTool,
  ...arrangementToolModules,
  ...arrangementManageToolModules,
  listImagesToolModule,
  createRecordToolModule,
  recordManifestImportToolModule,
  reeditRecordToolModule,
  recordHistoryToolModule,
  ...botToolModules,
  worldRecentToolModule,
  worldReactionReadTool, worldReactionWriteTool, teamWorldReadTool, teamWorldWriteTool, worldReplyTool,
  worldSoundReadTool,worldSoundWriteTool,
  worldSuggestionsReadTool, worldSuggestionsWriteTool,
  worldMineToolModule,
  worldUserToolModule,
  worldVoiceprintSocialContextToolModule,
  worldVoiceprintInviteToolModule,
  worldOpenPrivateChatToolModule,
  ...voiceprintToolModules,
  worldPublishTextToolModule,
  ...musicWorkToolModules,
  ...extensionReviewToolModules,
  relationPagesTool,
  ...recordingToolModules,
  ...wechatToolModules,
  listSourcesToolModule,
  pinBotDirectoryToolModule,
  topicHomeVisibilityToolModule,
  ...topicGovernanceToolModules,
  ...dingTalkBoundToolModules,
  ...docsToolModules,
  ...archiveToolModules,
  unreadConversationsToolModule,
  privateInteractionSummaryToolModule,
  privateInteractionsQueryToolModule,
  ...groupMemberToolModules,
  ...publicSocialToolModules,
  readSourceToolModule,
  ...analyticsToolModules,
  copyLinkExtendToolModule,
  articlesTool,
  sourceMembersToolModule,
  ...memberPageToolModules,
  sourceMemberRecordsToolModule,
  personRecordsToolModule,
  ...messageReadReceiptToolModules,
  conversationMarkReadToolModule,
  reportMessageToolModule,
  withdrawMessageToolModule,
  chatMessageActionToolModule,
  ...recallPolicyToolModules,
  relatedRecordingsToolModule,
  sharedRecordingDetailToolModule,
  ...userBanToolModules,
  directMessageAdmissionToolModule,
  directMessageRefusalToolModule,
  groupAiPolishToolModule,
  listFavoriteStickersToolModule,
  readReactionsToolModule,
  writeReactionsToolModule,
  selectedTextPrepareTool,selectedTextForwardTool,selectedTextOriginalTool,
  readMessageExtensionsSummaryToolModule, readMessageMarksToolModule, writeMessageMarkToolModule, quoteMessageReplyToolModule,
  ...thoughtReplyToolModules,
  addFavoriteStickerToolModule,
  sendFavoriteStickerToolModule,
  manageFavoriteStickerToolModule,
  ...callHistoryToolModules,
  sendTextToolModule,
  sendDirectTextToolModule,
  startCallToolModule,
  aiVideoToolModule,
  textAiVideoToolModule,
  readImageToolModule,
  ...fileToolModules,
]
