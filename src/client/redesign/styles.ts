import redesignBaseCss from './arkme-redesign.css?inline'
import buttonHoverCss from '../arkme-button-hover.css?inline'
import interactionFeedbackCss from './interaction-feedback.css?inline'
import membershipCss from '../arkme-membership.css?inline'
import recordingBreathCss from '../recordings/recording-breath.css?inline'
import arrangementBoardCss from '../arrangement-board.css?inline'
import arrangementWorkspaceCss from '../arrangement-workspace.css?inline'
import arrangementCompletionCss from '../arrangement-completion.css?inline'
import dayTimelineCss from '../day-timeline.css?inline'
import calendarDayReviewCss from '../calendar-day-review.css?inline'
import accountUsageCss from '../account-usage.css?inline'
import accountProfileCss from '../account-profile.css?inline'
import externalAiCss from '../external-ai.css?inline'
import teamExternalChatsCss from '../team-external-chats.css?inline'
import teamMessagingCss from '../team-messaging.css?inline'
import conversationRecallCss from '../conversation-recall.css?inline'
import reactionPreviewCss from '../reaction-preview.css?inline'
import statisticsCss from '../statistics/statistics.css?inline'
import exploreCss from '../explore/explore.css?inline'
import attachmentUploadCss from '../attachment-upload.css?inline'
import messageTimestampCss from '../message-timestamp.css?inline'
import messageTextCursorCss from '../message-text-cursor.css?inline'
import personProfileCss from '../ArkmePersonProfileDialog.css?inline'
import loginDevicesCss from '../login-devices.css?inline'
import { ARKME_NAVIGATION_WIDTH } from '../arkme-layout.js'

// DSH loads the client factory, not a bundler-emitted standalone CSS asset.
const layoutCss = `:root { --arkme-navigation-width: ${ARKME_NAVIGATION_WIDTH}px; }\n${redesignBaseCss}\n${buttonHoverCss}\n${interactionFeedbackCss}\n${membershipCss}\n${recordingBreathCss}\n${dayTimelineCss}\n${calendarDayReviewCss}\n${arrangementBoardCss}\n${arrangementWorkspaceCss}\n${arrangementCompletionCss}\n${accountUsageCss}\n${accountProfileCss}\n${externalAiCss}\n${reactionPreviewCss}\n${teamMessagingCss}\n${conversationRecallCss}\n${teamExternalChatsCss}\n${exploreCss}\n${statisticsCss}\n${messageTimestampCss}\n${messageTextCursorCss}\n${personProfileCss}\n${attachmentUploadCss}\n${loginDevicesCss}`

const REDESIGN_STYLE_ID = '@senguoyun/dsh-arkme/redesign'

/** Install the Arkme visual system independently of whichever DSH seat is active. */
export function installArkmeRedesignStyles(): () => void {
  const existing = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${REDESIGN_STYLE_ID}"]`)
  if (existing !== null) {
    existing.textContent = layoutCss
    return () => undefined
  }
  const style = document.createElement('style')
  style.dataset.plugin = '@senguoyun/dsh-arkme'
  style.dataset.pluginCss = REDESIGN_STYLE_ID
  style.textContent = layoutCss
  document.head.append(style)
  return () => { style.remove() }
}
