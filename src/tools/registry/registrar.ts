import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolArgsError, validateJsonSchemaValue, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { isArkmeContextToolModule, isArkmeCoreToolModule } from '../contract/module.js'
import type { ArkmeToolModule, ArkmeToolProfile } from '../contract/module.js'
import type { ArkmeCoreToolPorts, ArkmeToolPorts } from '../ports/index.js'
import { promptForArkmeToolProfile } from '../prompts/index.js'
import {
  ARKME_CONVERSATIONAL_CONFIRMATION_PROMPT,
  ArkmeConversationalConfirmation,
  arkmeConfirmationContextHooks,
  bindConversationalConfirmationLifecycle,
} from '../shared/conversational-confirmation.js'
import { registerGroupGovernanceConfirmation, type GroupGovernancePresentation } from './group-governance-confirmation.js'
import { arkmeToolCatalog } from './catalog.js'
import { buildCompactArkmeToolPrompt, type ArkmeToolSurface } from '../surface/index.js'
import { isBlankTeamNicknameInput, sanitizeTeamMemberNickname } from '../../team-app-contract.js'

const CORE_CONFIRMATION_TOOLS = new Set([
  'arkme_recording_favorites_change',
  'arkme_transcript_view_change',
  'arkme_thought_reply',
  'arkme_records_export',
  'arkme_records_import_manifest',
  'arkme_selected_text_forward',
  'arkme_recording_strategy_start',
  'arkme_realtime_dictation',
  'arkme_recording_strategy_preference',
  'arkme_recording_analysis',
  'arkme_arko_change_lifecycle',
  'arkme_device_lock', 'arkme_device_unlock_request',
  'arkme_login_device_change', 'arkme_login_device_notifications',
  'arkme_day_review_generate',
  'arkme_conversation_words_generate',
  'arkme_message_sync_retry',
  'arkme_recording_speaker_correct',
  'arkme_recording_speaker_evidence_build',
  'arkme_team_members_add',
  'arkme_team_member_set_role',
  'arkme_team_self_nickname_set',
  'arkme_team_invite_manage',
  'arkme_team_hardware_door_open',
  'arkme_team_hardware_door_policy',
  'arkme_team_profile_update', 'arkme_team_external_chat_share', 'arkme_team_message_send', 'arkme_team_message_forward', 'arkme_team_message_copy_link', 'arkme_team_message_report', 'arkme_team_message_recall', 'arkme_team_message_delete', 'arkme_chat_message_action', 'arkme_team_message_edit', 'arkme_team_send_task', 'arkme_team_mark_change',
  'arkme_team_outbound_open',
  'arkme_team_groups_change',
  'arkme_team_notification_policy_set',
  'arkme_recall_policy_change', 'arkme_recall_snapshot',
  'arkme_team_entry_preference_change',
  'arkme_reactions_write',
  'arkme_world_reactions_write', 'arkme_team_world_write', 'arkme_world_reply', 'arkme_world_sound_write', 'arkme_world_suggestions_change',
  'arkme_dsh_annotations_write',
  'arkme_bot_conversation_pin',
  'arkme_direct_message_refusal_set',
  'arkme_topic_home_visibility',
  'arkme_topic_create',
  'arkme_topic_move',
  'arkme_docs_notifications_read',
  'arkme_music_work_publish_change',
  'arkme_arrangement_edit',
  'arkme_arrangement_mutate',
  'arkme_arrangement_reminder_set',
  'arkme_arrangement_reminders_mark_read',
  'arkme_bot_manage_update',
  'arkme_bot_manage_delete',
  'arkme_archive_set',
  'arkme_official_notifications_read',
  'arkme_background_sound_disable',
  'arkme_disable_automatic_ai',
  'arkme_account_model_preference', 'arkme_account_model_disable',
  'arkme_file_prepare',
  'arkme_file_stage',
  'arkme_files_send',
  'arkme_file_task',
  'arkme_recording_import',
  'arkme_recording_import_folder',
  'arkme_id_set',
  'arkme_beans_buy_ai_points',
  'arkme_record_reedit',
  'arkme_bot_openclaw_connect',
  'arkme_extension_review_create',
  'arkme_group_member_add',
  'arkme_group_member_remove',
  'arkme_group_self_nickname_set',
  'arkme_group_join_restriction_set',
  'arkme_social_write',
  'arkme_message_withdraw', 'arkme_message_report',
  'arkme_contact_add',
  'arkme_contact_remark_update',
  'arkme_team_join',
  'arkme_contact_private_chat_open',
  'arkme_group_create',
  'arkme_group_rename',
  'arkme_group_owner_transfer',
  'arkme_world_voiceprint_invite',
  'arkme_world_private_chat_open',
  'arkme_voiceprint_invite',
  'arkme_voiceprint_recognized_person_invite',
  'arkme_voiceprint_revoke',
  'arkme_voiceprint_restore_playback',
  'arkme_user_ban',
  'arkme_user_unban',
  'arkme_world_publish_text',
  'arkme_bot_create',
  'arkme_group_bot_add',
  'arkme_group_bot_remove',
  'arkme_call_start',
  'arkme_direct_text_send',
  'arkme_ai_video',
  'arkme_text_ai_video',
  'arkme_copy_link_extend',
])

function validateMaterializedTool(module: ArkmeToolModule, definition: ToolDefinition): ToolDefinition {
  if (definition.name !== module.meta.toolName) {
    throw new Error(`Arkme tool module "${module.meta.id}" declared "${module.meta.toolName}" but created "${definition.name}"`)
  }
  return definition
}

export function createArkmeCoreToolDefinitions(
  ports: ArkmeCoreToolPorts,
  profile: ArkmeToolProfile = 'business',
): ToolDefinition[] {
  return arkmeToolCatalog.modulesFor(profile).filter(isArkmeCoreToolModule)
    .map(module => validateMaterializedTool(module, module.create(ports)))
}

function createArkmeContextToolDefinitions(
  ctx: Context,
  ports: ArkmeToolPorts,
  profile: ArkmeToolProfile,
  phase: 'host' | 'attachments',
): ToolDefinition[] {
  return arkmeToolCatalog.modulesFor(profile, phase).filter(isArkmeContextToolModule)
    .map(module => validateMaterializedTool(module, module.create(ctx, ports)))
}

function cleanArgument(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.trim().replace(/[\u0000-\u001F\u007F]/g, ' ')
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}

function coreConfirmationQuestion(name: string, args: Record<string, unknown>): string {
  if (name === 'arkme_selected_text_forward') return '是否将刚才选中的文字与附言发送到选定对话？只分享这段摘录，不授予原文访问权。'
  if (name === 'arkme_transcript_view_change') return '是否更新你自己的录音或通话转写更正/标记？原始转写与其他人的视图保持独立。'
  if (name === 'arkme_world_suggestions_change') {
    const request = JSON.parse(String(args.request_json)) as { action?: string; days?: number }
    return request.action === 'create' ? `是否分析最近 ${Number(request.days)} 天的本人快记，生成仅自己可见的分享建议？模型分析会使用当前账号的模型额度，不会自动公开内容。`
      : request.action === 'cancel' ? '是否停止这次分享建议分析？已发生的模型用量不受影响。' : '是否将这条分享建议设为暂不分享？原文会保留。'
  }
  if (name === 'arkme_world_sound_write') {
    const request = JSON.parse(String(args.request_json)) as { action?: string }
    return request.action === 'management'
      ? '是否确认取消刚才这份声音摘录的公开发布？'
      : '是否确认将已核对的原声选段和转写提交世界审核，并在通过后公开？'
  }
  if (name === 'arkme_recording_analysis') {
    const scene = args.kind === 'timeline' ? '录音时间线' : '录音总结'
    if (args.action === 'select') return `是否保存${scene}的后续生成模型偏好？这不会开始生成或扣除 AI 积分。`
    if (args.action === 'continue') return `是否继续刚才选定的${scene}失败版本？保留原输入、模型和已完成的付费步骤，后续模型用量沿用原版本的计费方式。`
    const billing = String(args.route_key).startsWith('user-api/') ? '模型费用由你绑定的供应商账户结算。' : '模型用量使用当前账号的 AI 积分。'
    return `是否使用刚才选定的模型生成新的${scene}版本？${billing}`
  }
  if (name === 'arkme_thought_reply') return `是否按原想法的可见范围发送这条回复：“${cleanArgument(args.text, 120)}”？私密续帖仅你可见。`
  if (name === 'arkme_records_export') return '是否导出当前账号的全部非隐私锁定快记及图片、语音为 ZIP？这会使用一次导出额度。'
  if (name === 'arkme_realtime_dictation') return '是否对刚才提供的音频执行实时听写操作？这会使用当前账号的语音权益，不获取麦克风或发送消息。'
  if (name === 'arkme_recording_strategy_preference') return `是否将当前账号的统一录音处理策略设为${args.strategy === 'baseline-sd-asr/20261026' ? '默认版' : '测试版v1'}？新录音和新提交的导入使用此设置，已提交任务保持原方案。`
  if (name === 'arkme_recording_strategy_start') return `是否使用${args.strategy === 'baseline-sd-asr/20261026' ? '默认版' : '测试版v1'}处理刚才指定的录音，生成独立对比结果？这会增加处理与存储用量，不会替换正式正文或说话人绑定。`
  if (name === 'arkme_arko_change_lifecycle') return `是否${args.action === 'restore' ? '恢复' : '删除'}刚才选定的 ${Array.isArray(args.message_refs) ? args.message_refs.length : 0} 条 Arko 消息？删除后 30 天内可恢复，已创建的快记和安排会保留。`
  if (name === 'arkme_conversation_words_generate') return '是否按刚才指定的对话、人员和日期范围开始或更新词频统计？这不会调用大模型或扣除 AI 积分。'
  if (name === 'arkme_device_lock') return '是否锁定当前电脑上的即我？'
  if (name === 'arkme_device_unlock_request') return '是否发起当前电脑的解锁验证？仍需手机确认或电脑密码验证。'
  if (name === 'arkme_day_review_generate') return `是否${args.action === 'reconcile' ? '核对原提交' : args.action === 'resume' ? '继续原任务' : '生成'} ${cleanArgument(args.date, 10)} 的完整日回顾？模型用量使用当前账号的 AI 积分，已完成的付费步骤会保留。`
  if (name === 'arkme_message_sync_retry') return '是否重新检查当前账号的消息同步？这不会发送消息或改变阅读位置。'
  if (name === 'arkme_recording_speaker_evidence_build') return '是否为刚才明确选中的录音片段计算声学证据？这会读取音频并执行计算，不会改动人物归属。'
  if (name === 'arkme_recording_speaker_correct') return args.action === 'undo' ? '是否撤销刚才指定的说话人纠错？后续人工修改会受到保护。' : '是否保存刚才逐段确认的说话人纠错与声音来源？范围仅限明确选中的片段。'
  if (name === 'arkme_team_join') return `是否确认加入团队“${cleanArgument(args.jotmo_id, 64)}”？需要审批时将提交入队申请。`
  if (name === 'arkme_team_external_chat_share') return args.operation === 'unshare' ? '是否取消这段对外私聊的团队共享？双方原私聊仍会保留。' : '是否将这段私聊共享到选定团队？全体现任成员将能查看完整历史和后续消息，包括隐私锁定消息及附件。'
  if (name === 'arkme_team_entry_preference_change') return '是否确认修改刚才指定团队入口的本人置顶或移除设置？此设置会在你的设备同步，不删除消息、不退出团队，也不修改已读或免打扰。'
  if (name === 'arkme_team_outbound_open') return '是否使用刚才选定的团队与客户打开团队接待？只有之后发送首条消息才会触达客户。'
  if(name==='arkme_team_groups_change') {
    const command=args.command as Record<string,unknown>|undefined
    const labels:Record<string,string>={join:'申请加入',leave:'退出',remove:'移除团队参与者',approve:'批准团队入群申请',reject:'拒绝团队入群申请',invite:'邀请外部团队入群',accept_invite:'同意加入群聊',decline_invite:'拒绝群聊邀请'}
    return `是否对刚才选定的群聊执行“${labels[String(command?.action)]??'团队入群操作'}”？团队加入后，当前有效同事可查看并参与团队本次入群以来的群聊。`
  }
  if (name === 'arkme_team_member_set_role') return args.role === 'admin' ? '是否确认将该团队成员设为团队管理员？管理员可协助管理团队日常事务及团队名下群聊的日常治理。' : '是否确认取消该成员的团队管理员身份并恢复为普通成员？'
  if (name === 'arkme_team_self_nickname_set') {
    const rawNick = typeof args.nickname === 'string' ? args.nickname : ''
    const sanitized = sanitizeTeamMemberNickname(rawNick)
    if (!isBlankTeamNicknameInput(rawNick) && sanitized === '') {
      return '输入的团队名称仅包含无效控制字符，无法保存，是否取消？'
    }
    if (sanitized === '') return '是否确认清空我在本团队的名称，恢复使用即我全局昵称？'
    const readable = sanitized.replace(/\ufeff/g, '⟨BOM⟩')
    const runes = Array.from(readable)
    const nick = runes.length > 64 ? `${runes.slice(0, 64).join('')}…` : readable
    return `是否确认将我在本团队的名称修改为“${nick}”？仅在当前团队内展示，不影响即我全局昵称。`
  }
  if (name === 'arkme_team_invite_manage') {
    const labels: Record<string, string> = { create: '生成', rotate: '重置（旧链接立即失效）', enable: '开启', disable: '暂停', update: '调整上限/有效期' }
    const extras: string[] = []
    if (typeof args.expires_days === 'number') extras.push(`有效期 ${args.expires_days} 天`)
    if (typeof args.max_uses === 'number') extras.push(`人数上限 ${args.max_uses} 人`)
    const detail = extras.length > 0 ? `（${extras.join('，')}）` : ''
    return `是否确认对团队 ${cleanArgument(args.team_ref, 48)} 的外部邀请链接执行“${labels[String(args.action)] ?? '更新'}”${detail}？`
  }
  if (name === 'arkme_team_hardware_door_open') {
    const doorPart = typeof args.door_no === 'number' ? `的第 ${args.door_no} 号门` : ''
    return `是否确认立即向团队 ${cleanArgument(args.team_ref, 48)} 的门禁设备“${cleanArgument(args.device_id, 48)}”${doorPart}发送单次远程开门指令？这是不可逆物理操作并会记入团队门禁审计日志，请确认现场安全。`
  }
  if (name === 'arkme_team_hardware_door_policy') {
    const labels: Record<string, string> = { admin_only: '仅管理员可远程开门', whitelist: '指定白名单成员可远程开门', all_members: '全员可远程开门' }
    const ids = Array.isArray(args.allowed_user_ids) ? args.allowed_user_ids.filter(v => typeof v === 'number') : []
    const wl = args.policy === 'whitelist' ? `（白名单用户 ID：[${ids.join(', ')}]）` : ''
    return `是否确认将团队 ${cleanArgument(args.team_ref, 48)} 的门禁设备“${cleanArgument(args.device_id, 48)}”远程开门权限修改为“${labels[String(args.policy)] ?? cleanArgument(args.policy, 32)}”${wl}？`
  }
  if (name === 'arkme_group_owner_transfer') {
    if (args.target_owner_kind === 'team') {
      const shareAll = args.share_history_with_team !== false
      return `是否确认将该群聊群主转让给选定团队（${shareAll ? '所有历史消息一并转给团队' : '仅开放转让后新消息'}）？`
    }
    return '是否确认将该团队群的群主转回给你个人？'
  }
  if (name === 'arkme_team_notification_policy_set') return `是否确认${args.muted === true ? '开启' : '关闭'}刚才选定团队对话的个人消息免打扰？消息和未读记录仍会保留。`;
  if (name === 'arkme_team_members_add') return '确认将选定的同事直接加入团队？他们将获得团队共享内容的访问权限。';
  if (name === 'arkme_team_profile_update') return `是否确认保存刚才选定的团队资料${typeof args.name === 'string' ? `，名称为“${cleanArgument(args.name, 64)}”` : ''}${args.avatar_action === 'default' ? '，恢复默认头像' : args.avatar_action === 'custom' ? '，使用所选图片作为头像' : ''}？`;
  if (name === 'arkme_recording_favorites_change') return args.action === 'revoke' ? '是否撤销这份录音分享的授权？所有收藏者和历史通知都将无法播放，且无法恢复授权。' : args.action === 'remove' ? '是否取消这段录音的收藏？分享者的历史通知仍保留播放权限。' : args.action === 'read' ? '是否将刚才指定的收藏通知标记为已读？' : '是否收藏刚才指定的录音片段？分享者会收到首次收藏通知。'
  if (name === 'arkme_official_notifications_read') return args.all === true ? '是否将当前全部官方通知标记为已读？' : '是否将指定的官方通知标记为已读？'
  if (name === 'arkme_dsh_annotations_write') return '是否确认添加或取消刚才指定的 DSH 个人标记？该标记会在同账号设备同步，不修改原文。'
  if (name === 'arkme_team_world_write') {
    const request = JSON.parse(String(args.request_json)) as Record<string, unknown>
    if (request.action === 'feedback-read') return '是否将刚才展示的团队世界反馈标记为已读？'
    if (request.action === 'image-upload') return '是否上传所选团队内容图片？图片仍占用你的存储额度，离队后不会自动释放。'
    const labels: Record<string,string> = { publish: '公开发布', edit: '编辑', unpublish: '撤回公开', delete: '删除', restore: '恢复为未公开' }
    return `是否代表刚才选定的团队${labels[String(request.change)] ?? '操作'}这份内容？内容归团队所有，记录实际操作者，个人来源保持不变。`
  }
  if (name === 'arkme_world_reply') return `是否以你的个人身份公开回复刚才选定的世界内容：“${cleanArgument(args.text, 120)}”？`
  if (name === 'arkme_reactions_write' || name === 'arkme_world_reactions_write') {
    const request = JSON.parse(String(args.request_json)) as Record<string, unknown>
    if (request.action === 'history-policy-set') return request.locked === true
      ? '是否确认锁定自己的表态操作记录？锁定后时间轴、数据管理和 AI 都不能读取这些记录。'
      : '是否确认解锁自己的表态操作记录，恢复时间轴、数据管理和 AI 的读取？'
    if (request.action === 'notifications-read') return '是否将刚才指定的表态提醒标记为已查看？'
    if (request.action === 'library-set') return '是否确认保存刚才指定的短语、颜色和顺序？这不会发送表态。'
    return request.active === true ? '是否确认给刚才指定的消息添加这个表态？' : '是否确认取消刚才指定的表态？'
  }
  if (name === 'arkme_direct_message_refusal_set') return args.refused === true
    ? '是否确认拒收这个私聊用户的消息？拒收期间双方都无法发送新消息，历史记录保留。'
    : '是否确认解除你对这个私聊用户的拒收？如果对方仍拒收，双方依然无法发送新消息。'
  if (name === 'arkme_recording_import') return args.action === 'retry'
    ? '是否确认重试这条失败的录音上传任务？'
    : `是否确认按指定的开始时间导入所选${Array.isArray(args.files) ? ` ${args.files.length} 个` : ''}录音，并将归属设为“${args.ownership === 'other' ? '其他' : '自己'}”？服务支持时，新录音处理完成后将发送通知，并自动生成对应日期的日总结和时间轴。`
  if (name === 'arkme_archive_set') return args.self_archived === true
    ? '是否确认归档此主题及其子主题？内容仍可搜索和引用，可在已归档中恢复。'
    : '是否确认取消此主题的单独归档？独立归档的子主题会保留；如果父级仍归档，此主题仍随父级归档。'
  if (name === 'arkme_team_mark_change') return cleanArgument(args.audience,30)==='team' ? '是否确认修改这条消息的团队内部共享标记？' : '是否确认修改此会话双方都可见的共享标记？'
  if (name === 'arkme_team_message_edit') return `是否确认将这条团队消息修改为“${cleanArgument(args.text,90)}”？已有附件保留，并形成新的编辑版本。`
  if (name === 'arkme_team_message_forward') return '是否确认将所选团队消息转发到指定目标？目标中的冻结内容和附件将按其当前访问权限提供。'
  if (name === 'arkme_team_message_copy_link') return '是否确认生成所选团队消息的公开分享链接？取得链接的人可按分享审核规则查看这些内容。'
  if (name === 'arkme_team_message_delete' || name === 'arkme_chat_message_action' && args.action === 'delete') return '是否确认仅从你的会话中删除这条消息？其他人仍可查看。'
  if (name === 'arkme_recall_snapshot') return '是否允许当前 AI 读取刚才指定的本人撤回消息原文？'
  if (name === 'arkme_recall_policy_change') {
    const command = JSON.parse(String(args.command_json)) as { action?: string; mode?: string }
    if (command.action === 'accept') return '是否同意刚才指定的撤回规则提议？通过后仅对新消息生效。'
    if (command.action === 'reject') return '是否拒绝刚才指定的撤回规则提议？'
    const mode = command.mode === '2m' ? '限时 2 分钟' : command.mode === 'disabled' ? '禁止撤回' : '默认规则'
    return command.action === 'propose' ? `是否向对方提议将撤回规则改为「${mode}」？` : `是否将这个对话的撤回规则改为「${mode}」？仅对新消息生效。`
  }
  if (name === 'arkme_chat_message_action') return '是否确认撤回这条自己发送的消息？此对话中的参与者将无法再查看正文。'
  if (name === 'arkme_team_message_recall') return '是否确认撤回你在这个团队会话中发布的这条消息？此操作不可恢复，你的原始快记会保留。'
  if (name === 'arkme_team_message_report') return '是否确认将这条团队消息的当前版本举报给平台审核？这不会删除作者的个人快记。'
  if (name === 'arkme_team_send_task') return cleanArgument(args.action, 30) === 'cancel'
    ? '是否确认取消这条尚未发布的团队发送任务？已发布消息仍遵循作者全局删除规则。'
    : '是否确认继续原团队发送任务？将保留原请求身份，不创建重复消息。'
  if (name === 'arkme_team_message_send') return '是否确认将这段文字发送到已选择的团队对外会话？引用和正文将按当前权限与版本校验。'
  if (name === 'arkme_topic_home_visibility') return args.show_in_home === true
    ? '是否确认将这个主题的快记展示在首页？'
    : '是否确认在首页隐藏这个主题的快记？主题与快记不会被删除。'
  if (name === 'arkme_topic_create') {
    const parentRef = cleanArgument(args.parent_source_ref, 128)
    const location = parentRef === '' ? '根主题' : `父主题 ${parentRef}`
    return `是否确认在${location}下创建主题“${cleanArgument(args.title, 80)}”？`
  }
  if (name === 'arkme_topic_move') {
    const sourceRef = cleanArgument(args.source_ref, 128)
    const nextParent = cleanArgument(args.next_parent_source_ref, 128)
    const insertBefore = cleanArgument(args.insert_before_source_ref, 128)
    const targetDesc = nextParent === '' ? '根层级' : `父主题 ${nextParent}`
    const orderDesc = insertBefore === '' ? '' : `，并排在主题 ${insertBefore} 之前`
    return `是否确认将主题 ${sourceRef} 移动到${targetDesc}${orderDesc}？`
  }
  if (name === 'arkme_docs_notifications_read') {
    return args.mark_all === true
      ? '是否确认将全部即我文档通知标记为已读？'
      : '是否确认将选定的即我文档通知标记为已读？'
  }
  if (name === 'arkme_music_work_publish_change') {
    const workId = cleanArgument(args.work_id, 64)
    if (args.action !== 'publish') {
      return `是否确认下架音乐作品 ${workId} 并转为仅自己可见？`
    }
    const publisher = args.publisher_type === 'team'
      ? `以团队身份（team_id=${String(args.team_id ?? '未指定')}）`
      : '以个人身份'
    const changes: string[] = []
    if (typeof args.title === 'string') changes.push(`标题=“${cleanArgument(args.title, 80)}”`)
    if (typeof args.description === 'string') changes.push(`简介=“${cleanArgument(args.description, 100)}”`)
    if (typeof args.cover_style === 'string') changes.push(`封面风格=${cleanArgument(args.cover_style, 40)}`)
    if (typeof args.cover_url === 'string') changes.push('更新封面图')
    if (Array.isArray(args.style_tags) && args.style_tags.length > 0) {
      changes.push(`标签=${args.style_tags.map(tag => cleanArgument(tag, 24)).filter(Boolean).join('、')}`)
    }
    const summary = changes.length === 0 ? '' : `（变更字段：${changes.join('；')}）`
    return `是否确认${publisher}将音乐作品 ${workId} 提交审核并公开发布${summary}？`
  }
  if (name === 'arkme_arrangement_edit') {
    const ref = cleanArgument(args.arrangement_ref, 128)
    const parts: string[] = []
    if (typeof args.title === 'string') parts.push(`标题改为“${cleanArgument(args.title, 80)}”`)
    if (typeof args.remind_at_millis === 'number' && Number.isFinite(args.remind_at_millis)) {
      parts.push(`提醒时间改为 ${new Date(args.remind_at_millis).toISOString()}`)
    }
    return `是否确认修改安排 ${ref}${parts.length === 0 ? '' : `：${parts.join('，')}`}？`
  }
  if (name === 'arkme_arrangement_mutate') {
    const ref = cleanArgument(args.arrangement_ref, 128)
    const labels: Record<string, string> = {
      'start-follow': `是否确认开始跟进安排 ${ref}？`,
      'cancel-follow': `是否确认取消跟进安排 ${ref}？`,
      complete: `是否确认将安排 ${ref} 标记为已完成？`,
      'cancel-complete': `是否确认重开安排 ${ref}（取消完成状态）？`,
      delete: `是否确认删除安排 ${ref}？`,
    }
    return labels[String(args.intent)] ?? `是否确认变更安排 ${ref} 状态？`
  }
  if (name === 'arkme_arrangement_reminder_set') {
    return args.enabled === true ? '是否确认开启该安排的推送提醒？' : '是否确认关闭该安排的推送提醒？'
  }
  if (name === 'arkme_arrangement_reminders_mark_read') {
    return args.all === true ? '是否确认将全部安排提醒标记为已读？' : '是否确认将选定的安排提醒标记为已读？'
  }
  if (name === 'arkme_bot_manage_update') {
    const botRef = cleanArgument(args.bot_ref, 128)
    const fields: string[] = [
      `名称=“${cleanArgument(args.name, 50)}”`,
      `简介=“${cleanArgument(args.description, 100)}”`,
    ]
    if (typeof args.avatar === 'string' && args.avatar.trim() !== '') fields.push('更新头像')
    if (typeof args.mention_entry_enabled === 'boolean') {
      fields.push(`@提及入口=${args.mention_entry_enabled ? '开启' : '关闭'}`)
    }
    return `是否确认更新 Bot ${botRef} 配置（${fields.join('；')}）？`
  }
  if (name === 'arkme_bot_manage_delete') {
    return `是否确认永久删除 Bot“${cleanArgument(args.confirmation_name, 50)}”？删除后将无法恢复。`
  }
  if (name === 'arkme_disable_automatic_ai') return `是否关闭自动 AI 功能“${cleanArgument(args.key, 40)}”？关闭后不再开始新的模型调用，已经发出的调用可能完成并产生费用。`
  if (name === 'arkme_background_sound_disable') return '是否确认关闭当前 Arkme 账号的文字背景音？这不会删除已经发送的背景音。'
  if (name === 'arkme_user_ban') return '是否确认封禁这个私聊用户？确认后将无法重新登录；Backend、聊天和录音请求立即受限；其他仅离线验 JWT 的服务中，旧 Access Token 最迟约 1 小时失效。'
  if (name === 'arkme_user_unban') return '是否确认解封这个私聊用户？确认后该用户可重新登录并恢复操作。'
  if (name === 'arkme_file_prepare') return `是否确认将“${cleanArgument(args.file_name, 100)}”暂存到本地？这一步不会上传或发送。`
  if (name === 'arkme_files_send') return `是否确认向刚才指定的 Arkme 会话发送这 ${Array.isArray(args.file_refs) ? args.file_refs.length : 0} 个文件及附带文字？确认后开始发送。`
  if (name === 'arkme_file_task') return cleanArgument(args.action, 30) === 'open-local'
    ? '是否确认使用本机默认应用打开这个 Arkme 文件？'
    : `是否确认执行文件任务操作“${cleanArgument(args.action, 30)}”？移除本地任务不会撤回已发送的消息。`
  if (name === 'arkme_group_member_add') {
    const count = Array.isArray(args.candidate_refs) ? args.candidate_refs.length : 0
    return `是否确认向这个群聊添加或邀请 ${String(count)} 位成员？成员加入后将可以看到群内后续消息。`
  }
  if (name === 'arkme_group_self_nickname_set') return '是否确认将你在这个群聊中的昵称修改为“' + cleanArgument(args.nickname, 40) + '”？'
  if (name === 'arkme_group_member_remove') {
    return args.prevent_rejoin === true
      ? '是否确认将这位成员移出群聊，并禁止其再次加入？'
      : '是否确认将这位成员移出群聊？本次不会禁止其以后再次加入。'
  }
  if (name === 'arkme_group_join_restriction_set') {
    return args.restricted === true
      ? '是否确认禁止这位用户以后再次加入该群？此操作本身不会移除当前活跃成员。'
      : '是否确认解除这位用户的群聊加入限制？'
  }
  if (name === 'arkme_message_report') return '是否确认向平台举报刚才指定的这条群消息？这不会删除原消息。'
  if (name === 'arkme_message_withdraw') {
    return '是否确认撤回这条群消息？撤回后所有群成员都无法再查看，但不会移除或限制发送者。'
  }
  if (name === 'arkme_contact_add') {
    const remark = cleanArgument(args.remark, 100)
    return remark === ''
      ? '是否确认添加刚才搜索到的这个联系人并打开会话？'
      : `是否确认添加刚才搜索到的这个联系人、备注为“${remark}”并打开会话？`
  }
  if (name === 'arkme_contact_private_chat_open') {
    return '是否确认打开刚才搜索到的这个已注册 Arkme 用户的私聊？'
  }
  if (name === 'arkme_contact_remark_update') {
    if (args.action === 'clear') return '是否确认清除这位联系人的个人备注？（仅自己可见）'
    const remark = cleanArgument(args.remark, 80)
    return remark === ''
      ? '是否确认修改这位联系人的个人备注？（仅自己可见）'
      : `是否确认将这位联系人的个人备注修改为“${remark}”？（仅自己可见）`
  }
  if (name === 'arkme_group_create') {
    const title = cleanArgument(args.title, 80)
    return title === '' ? '是否确认创建这个群聊？' : `是否确认创建群聊“${title}”？`
  }
  if (name === 'arkme_group_rename') {
    const title = cleanArgument(args.title, 80)
    return title === ''
      ? '是否确认修改这个群聊的名称？'
      : `是否确认将这个群聊的名称修改为“${title}”？`
  }
  if (name === 'arkme_world_voiceprint_invite') {
    return '是否确认给这条世界动态的发布者发送一条私聊，邀请对方开启声纹？'
  }
  if (name === 'arkme_world_private_chat_open') {
    return '是否确认打开与这条世界动态作者的私聊？'
  }
  if (name === 'arkme_voiceprint_invite') {
    return '是否确认生成一条 24 小时有效的声纹播放授权邀请链接？链接会显示给你，但不会自动发送给任何人。'
  }
  if (name === 'arkme_voiceprint_recognized_person_invite') {
    return cleanArgument(args.target_contact_ref, 256) === ''
      ? '是否确认为这个已识别声音的当前绑定用户生成播放授权邀请？链接会显示给你，但不会自动发送。'
      : '是否确认针对这个尚未绑定的已识别声音，为刚才搜索到的 Arkme 用户生成认领与播放授权邀请？链接会显示给你，但不会自动发送。'
  }
  if (name === 'arkme_voiceprint_revoke') {
    return '是否确认撤销这位用户的声纹播放授权？这不会删除已有识别数据；如需恢复，必须由对方重新接受邀请。'
  }
  if (name === 'arkme_voiceprint_restore_playback') {
    return '是否确认使用留底参考音频恢复你的声纹播放能力？这可能调用当前配置的声音复刻服务。'
  }
  if (name === 'arkme_bot_openclaw_connect') {
    return '是否确认连接这个 Bot 到本机 OpenClaw？这会读取该 Bot 凭据、安装固定版本 Channel、创建独立 Agent；如有待应用配置，还会重启指定 profile 的 Gateway 并短暂影响其中全部 Agent。同一 Bot 已在别处在线时可能发生接管。'
  }
  if (name === 'arkme_social_write') {
    switch (args.operation) {
      case 'join': return '是否确认加入刚才选定的公开群聊？'
      case 'chat': return '是否确认打开与刚才选定公开用户的私聊？不会自动发送消息。'
      case 'listing': return args.enabled === true ? '是否确认将你的介绍展示到找人聊聊？其他用户将可以发现你并发起私聊。' : '是否确认下架你的公开展示？已有私聊会保留。'
      case 'group': return args.enabled === true ? '是否确认公开这个群聊？其他用户将可以发现并按群规则申请加入。' : '是否确认关闭这个群聊的公开展示？已有成员会保留。'
      case 'showcase': return args.enabled === true ? '是否确认在你的世界展示这个公开群的参群关系？' : '是否确认从你的世界移除这个群的参群展示？'
      case 'resolve': return args.enabled === true ? '是否确认同意刚才选定的入群申请？申请人之后可完成入群。' : '是否确认拒绝刚才选定的入群申请？'
    }
  }
  if (name === 'arkme_id_set') {
    const display = cleanArgument(args.arkme_id, 64)
    return display === ''
      ? 'Arkme ID 通常只能修改一次。是否确认执行本次设置？'
      : `Arkme ID 通常只能修改一次。是否确认将当前账号的 Arkme ID 设置为“${display}”？`
  }
  if (name === 'arkme_bot_conversation_pin') {
    return args.pinned === true
      ? '是否确认将这个 Bot 会话置顶到当前账号的左侧栏？'
      : '是否确认取消这个 Bot 会话的左侧栏置顶？'
  }
  if (name === 'arkme_account_model_preference') {
    const scene = cleanArgument(args.scene, 64)
    const route = cleanArgument(args.route, 96)
    return scene === ''
      ? `是否确认将当前账号的默认模型切换为“${route}”？仅对新任务生效。`
      : `是否确认将场景“${scene}”的模型偏好切换为“${route}”？仅对新任务生效。`
  }
  if (name === 'arkme_account_model_disable') {
    const uid = cleanArgument(args.uid, 64)
    return args.disabled === true
      ? `是否确认停用当前账号的自提供模型“${uid}”？历史记录会保留。`
      : `是否确认重新启用当前账号的自提供模型“${uid}”？`
  }
  if (name === 'arkme_beans_buy_ai_points') {
    const code = cleanArgument(args.productCode, 64)
    return `是否确认使用当前账号的即我豆购买 AI 积分套餐“${code || '所选套餐'}”？兑换后不可退回即我豆。`
  }
  if (name === 'arkme_extension_review_create') {
    const extensionId = cleanArgument(args.extension_id, 128)
    const parentRef = cleanArgument(args.parent_review_ref, 128)
    const rating = typeof args.rating === 'number' && Number.isSafeInteger(args.rating) ? args.rating : undefined
    return parentRef === ''
      ? `是否确认向扩展 ${extensionId} 发表 ${String(rating ?? '?')} 星评价？评论正文也会作为普通快记显示在首页。`
      : `是否确认回复扩展 ${extensionId} 的这条评论？回复正文也会作为普通快记显示在首页。`
  }
  if (name === 'arkme_world_publish_text') {
    return `是否确认将以下内容公开发布到即我世界：“${cleanArgument(args.text, 120)}”？`
  }
  if (name === 'arkme_bot_create') {
    return `是否确认创建名为“${cleanArgument(args.name, 64)}”（类型：${cleanArgument(args.provider, 24)}）的 Bot？`
  }
  if (name === 'arkme_group_bot_add') {
    return '是否确认将所选 Bot 添加到该群聊？添加后 Bot 将按群权限参与协作。'
  }
  if (name === 'arkme_group_bot_remove') {
    return '是否确认将所选 Bot 从该群聊移除？这不会删除 Bot 本身。'
  }
  if (name === 'arkme_call_start') {
    const kind = args.media_type === 'video' ? '视频' : '语音'
    return `是否确认向选定私聊发起${kind}通话？`
  }
  if (name === 'arkme_direct_text_send') {
    return `是否确认向即我号“${cleanArgument(args.recipient_arkme_id, 64)}”发送消息：“${cleanArgument(args.text, 120)}”？`
  }
  if (name === 'arkme_ai_video') {
    return '是否确认使用选定的录音片段生成 AI 视频？这会消耗当前账号的相应权益或积分。'
  }
  if (name === 'arkme_text_ai_video') {
    return `是否确认使用选定文字生成 AI 视频${typeof args.title === 'string' && args.title.trim() !== '' ? `（标题：“${cleanArgument(args.title, 64)}”）` : ''}？这会消耗当前账号的相应权益或积分。`
  }
  if (name === 'arkme_copy_link_extend') {
    return `是否确认在分享链接“${cleanArgument(args.sid, 32)}”下延展内容：“${cleanArgument(args.text, 120)}”？`
  }
  throw new Error(`Unhandled confirmation question for tool "${name}"`)
}

function parseJsonRequestArg(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

/**
 * Declares exact, branch-specific Chinese action verbs allowed for "确认<verb>" replies.
 * Opposing branches (enable vs disable, delete vs restore, archive vs unarchive, pin vs unpin,
 * share vs unshare, ban vs unban) never share verbs; unlisted tools accept only unconditional approvals.
 */
function coreConfirmationAllowedActions(name: string, args: Record<string, unknown>): readonly string[] {
  switch (name) {
    case 'arkme_arko_change_lifecycle':
      return args.action === 'restore' ? ['恢复'] : ['删除']
    case 'arkme_account_model_disable':
      return args.disabled === true ? ['停用', '关闭'] : ['启用', '开启']
    case 'arkme_social_write':
      switch (args.operation) {
        case 'join': return ['加入']
        case 'chat': return ['打开']
        case 'listing': return args.enabled === true ? ['展示', '公开', '开启'] : ['下架', '关闭', '取消公开']
        case 'group': return args.enabled === true ? ['公开', '开启'] : ['关闭', '取消公开']
        case 'showcase': return args.enabled === true ? ['展示', '开启'] : ['移除', '取消展示', '关闭']
        case 'resolve': return args.enabled === true ? ['同意', '批准'] : ['拒绝']
        default: return []
      }
    case 'arkme_bot_conversation_pin':
      return args.pinned === true ? ['置顶'] : ['取消置顶']
    case 'arkme_archive_set':
      return args.self_archived === true ? ['归档'] : ['取消归档']
    case 'arkme_team_external_chat_share':
      return args.operation === 'unshare' ? ['取消共享'] : ['共享', '分享']
    case 'arkme_direct_message_refusal_set':
      return args.refused === true ? ['拒收'] : ['解除拒收', '取消拒收']
    case 'arkme_topic_home_visibility':
      return args.show_in_home === true ? ['展示'] : ['隐藏']
    case 'arkme_topic_create':
      return ['创建']
    case 'arkme_topic_move':
      return ['移动']
    case 'arkme_docs_notifications_read':
    case 'arkme_arrangement_reminders_mark_read':
      return ['已读']
    case 'arkme_music_work_publish_change':
      return args.action === 'publish' ? ['发布', '公开', '上架'] : ['下架', '设为私有', '取消公开']
    case 'arkme_arrangement_edit':
    case 'arkme_bot_manage_update':
      return ['修改', '更新', '保存']
    case 'arkme_arrangement_mutate':
      switch (args.intent) {
        case 'start-follow': return ['跟进', '开始跟进']
        case 'cancel-follow': return ['取消跟进']
        case 'complete': return ['完成']
        case 'cancel-complete': return ['取消完成']
        case 'delete': return ['删除']
        default: return []
      }
    case 'arkme_arrangement_reminder_set':
      return args.enabled === true ? ['开启', '启用'] : ['关闭', '停用']
    case 'arkme_bot_manage_delete':
      return ['删除']
    case 'arkme_team_notification_policy_set':
      return args.muted === true ? ['开启'] : ['关闭']
    case 'arkme_group_join_restriction_set':
      return args.restricted === true ? ['禁止', '限制'] : ['解除']
    case 'arkme_world_sound_write': {
      const req = parseJsonRequestArg(args.request_json)
      return req.action === 'management' ? ['取消发布'] : ['提交', '发布']
    }
    case 'arkme_world_suggestions_change': {
      const req = parseJsonRequestArg(args.request_json)
      if (req.action === 'create') return ['生成', '分析']
      if (req.action === 'cancel') return ['停止']
      return []
    }
    case 'arkme_team_world_write': {
      const req = parseJsonRequestArg(args.request_json)
      if (req.action === 'feedback-read') return ['已读']
      if (req.action === 'image-upload') return ['上传']
      switch (req.change) {
        case 'publish': return ['发布']
        case 'edit': return ['编辑']
        case 'unpublish': return ['撤回公开', '撤回']
        case 'delete': return ['删除']
        case 'restore': return ['恢复']
        default: return []
      }
    }
    case 'arkme_reactions_write':
    case 'arkme_world_reactions_write': {
      const req = parseJsonRequestArg(args.request_json)
      if (req.action === 'history-policy-set') return req.locked === true ? ['锁定'] : ['解锁']
      if (req.action === 'notifications-read') return ['已查看']
      if (req.action === 'library-set') return ['保存']
      return req.active === true ? ['添加'] : ['取消表态']
    }
    case 'arkme_chat_message_action':
      return args.action === 'delete' ? ['删除'] : ['撤回']
    case 'arkme_team_message_recall':
    case 'arkme_message_withdraw':
      return ['撤回']
    case 'arkme_team_message_delete':
      return ['删除']
    case 'arkme_team_message_send':
    case 'arkme_files_send':
    case 'arkme_direct_text_send':
    case 'arkme_selected_text_forward':
      return ['发送']
    case 'arkme_thought_reply':
    case 'arkme_world_reply':
      return ['发送', '回复']
    case 'arkme_team_message_forward':
      return ['转发']
    case 'arkme_file_stage':
    case 'arkme_file_prepare':
      return ['暂存']
    case 'arkme_file_task':
      return cleanArgument(args.action, 30) === 'open-local' ? ['打开'] : []
    case 'arkme_recording_import_folder':
      return ['上传', '导入']
    case 'arkme_recording_import':
      return args.action === 'retry' ? ['重试'] : ['上传', '导入']
    case 'arkme_records_import_manifest':
      return ['导入']
    case 'arkme_records_export':
      return ['导出']
    case 'arkme_disable_automatic_ai':
    case 'arkme_background_sound_disable':
      return ['关闭', '停用']
    case 'arkme_login_device_change':
      return args.kind === 'logout' ? ['退出', '登出'] : []
    case 'arkme_team_entry_preference_change':
      switch (args.action) {
        case 'pin': return ['置顶']
        case 'unpin': return ['取消置顶']
        case 'dismiss': return ['移除']
        case 'restore': return ['恢复']
        default: return []
      }
    case 'arkme_team_groups_change': {
      const command = args.command as Record<string, unknown> | undefined
      switch (command?.action) {
        case 'join': return ['申请加入', '加入']
        case 'leave': return ['退出']
        case 'remove': return ['移除']
        case 'approve': return ['批准', '同意']
        case 'reject':
        case 'decline_invite': return ['拒绝']
        case 'invite': return ['邀请']
        case 'accept_invite': return ['同意', '加入']
        default: return []
      }
    }
    case 'arkme_team_member_set_role':
      return args.role === 'admin' ? ['设为管理员'] : ['取消管理员']
    case 'arkme_team_self_nickname_set': {
      const rawNick = typeof args.nickname === 'string' ? args.nickname : ''
      const sanitized = sanitizeTeamMemberNickname(rawNick)
      if (!isBlankTeamNicknameInput(rawNick) && sanitized === '') return []
      return sanitized === '' ? ['恢复', '清空', '重置'] : ['修改', '保存', '设置']
    }
    case 'arkme_team_invite_manage': {
      const a = String(args.action ?? '')
      if (a === 'disable') return ['暂停', '关闭', '停用']
      if (a === 'rotate') return ['重置', '刷新']
      if (a === 'create' || a === 'enable') return ['开启', '启用', '生成']
      return ['更新', '修改', '调整']
    }
    case 'arkme_team_hardware_door_open':
      return ['开门', '解锁', '打开门禁']
    case 'arkme_team_hardware_door_policy':
      return ['修改', '设置', '更新']
    case 'arkme_group_owner_transfer':
      return ['转让']
    case 'arkme_recording_favorites_change':
      if (args.action === 'revoke') return ['撤销']
      if (args.action === 'remove') return ['取消收藏']
      if (args.action === 'read') return ['已读']
      return ['收藏']
    case 'arkme_recall_policy_change': {
      const command = parseJsonRequestArg(args.command_json)
      if (command.action === 'accept') return ['同意']
      if (command.action === 'reject') return ['拒绝']
      if (command.action === 'propose') return ['提议']
      return ['修改', '设置']
    }
    case 'arkme_team_send_task':
      return cleanArgument(args.action, 30) === 'cancel' ? ['停止'] : ['继续']
    case 'arkme_official_notifications_read':
      return ['已读']
    case 'arkme_message_sync_retry':
      return ['重试', '检查']
    case 'arkme_device_lock':
      return ['锁定']
    case 'arkme_device_unlock_request':
      return ['解锁']
    case 'arkme_team_join':
      return ['加入']
    case 'arkme_team_outbound_open':
    case 'arkme_contact_private_chat_open':
    case 'arkme_world_private_chat_open':
      return ['打开']
    case 'arkme_team_message_edit':
      return ['修改', '编辑', '保存']
    case 'arkme_team_message_copy_link':
    case 'arkme_voiceprint_invite':
      return ['生成']
    case 'arkme_world_voiceprint_invite':
      return ['邀请', '发送']
    case 'arkme_voiceprint_revoke':
      return ['撤销']
    case 'arkme_voiceprint_restore_playback':
      return ['恢复']
    case 'arkme_bot_openclaw_connect':
      return ['连接']
    case 'arkme_team_message_report':
    case 'arkme_message_report':
      return ['举报']
    case 'arkme_recording_speaker_evidence_build':
      return ['计算']
    case 'arkme_day_review_generate':
      return args.action === 'reconcile' ? ['核对'] : args.action === 'resume' ? ['继续'] : ['生成']
    case 'arkme_conversation_words_generate':
    case 'arkme_voiceprint_recognized_person_invite':
    case 'arkme_ai_video':
    case 'arkme_text_ai_video':
      return ['生成']
    case 'arkme_team_profile_update':
    case 'arkme_transcript_view_change':
      return ['保存', '更新']
    case 'arkme_group_create':
    case 'arkme_bot_create':
      return ['创建']
    case 'arkme_group_bot_add':
    case 'arkme_group_member_add':
    case 'arkme_team_members_add':
    case 'arkme_contact_add':
      return ['添加']
    case 'arkme_contact_remark_update':
      return args.action === 'clear' ? ['清除', '清空', '删除'] : ['修改', '设置', '保存', '更新']
    case 'arkme_group_bot_remove':
    case 'arkme_group_member_remove':
      return ['移除']
    case 'arkme_world_publish_text':
      return ['发布']
    case 'arkme_beans_buy_ai_points':
      return ['购买', '兑换']
    case 'arkme_user_ban':
      return ['封禁']
    case 'arkme_user_unban':
      return ['解封']
    case 'arkme_call_start':
      return ['呼叫', '拨打', '通话', '发起通话']
    case 'arkme_group_rename':
    case 'arkme_group_self_nickname_set':
    case 'arkme_team_mark_change':
      return ['修改', '保存']
    case 'arkme_recording_analysis':
      if (args.action === 'select') return ['保存']
      if (args.action === 'continue') return ['继续']
      return ['生成']
    case 'arkme_recording_speaker_correct':
      return args.action === 'undo' ? ['撤销'] : ['保存']
    case 'arkme_recording_strategy_preference':
      return ['设置', '保存']
    case 'arkme_recording_strategy_start':
      return ['处理', '开始']
    case 'arkme_realtime_dictation':
      return ['听写', '开始']
    case 'arkme_id_set':
      return ['设置']
    case 'arkme_account_model_preference':
      return ['切换', '设置', '保存']
    case 'arkme_extension_review_create':
      return cleanArgument(args.parent_review_ref, 128) === '' ? ['发表', '发布', '提交'] : ['回复', '提交']
    case 'arkme_copy_link_extend':
      return ['延展', '发布', '发送']
    case 'arkme_recall_snapshot':
      return ['读取']
    default:
      return []
  }
}

function withCoreConversationalConfirmation(
  definition: ToolDefinition,
  conversation: ArkmeConversationalConfirmation,
): ToolDefinition {
  if (!CORE_CONFIRMATION_TOOLS.has(definition.name)) return definition
  return {
    ...definition,
    async execute(args, exec) {
      const violations = validateJsonSchemaValue(definition.parameters, args, '')
      if (violations.length > 0) throw new ToolArgsError(violations)
      if (definition.name === 'arkme_recording_import'
        && typeof args === 'object' && args !== null && 'action' in args && args.action === 'status') {
        return await definition.execute(args, exec)
      }
      if (definition.name === 'arkme_records_import_manifest'
        && typeof args === 'object' && args !== null && 'action' in args
        && (args.action === 'status' || args.action === 'cancel')) {
        return await definition.execute(args, exec)
      }
      if (definition.name === 'arkme_topic_home_visibility' && (args as Record<string, unknown>).show_in_home === undefined) {
        return await definition.execute(args, exec)
      }
      if (definition.name === 'arkme_realtime_dictation') {
        const request = JSON.parse(String((args as Record<string, unknown>).request_json)) as { action?: string }
        // The confirmed start returns a short-lived account-bound capability; audio/control use it.
        if (['audio', 'status', 'finish', 'cancel'].includes(request.action ?? '')) return await definition.execute(args, exec)
      }
      if (definition.name === 'arkme_ai_video'
        && typeof args === 'object' && args !== null && 'action' in args
        && (args.action === 'list' || args.action === 'status')) {
        return await definition.execute(args, exec)
      }
      if (definition.name === 'arkme_text_ai_video'
        && typeof args === 'object' && args !== null && 'action' in args
        && args.action === 'status') {
        return await definition.execute(args, exec)
      }
      if (exec.agent === undefined) throw new Error('该 Arkme 操作必须在一个真实 DSH Agent 会话中执行')
      const hooks = arkmeConfirmationContextHooks(definition)
      const request = hooks?.confirmationRequest?.(args)
      const argsRecord = typeof args === 'object' && args !== null ? args as Record<string, unknown> : {}
      const result = await conversation.prepareOrExecute<unknown, unknown>({
        agent: exec.agent as Agent,
        callId: exec.callId, rootCallId: exec.rootCallId,
        operationKey: definition.name,
        arguments: request === undefined ? args : request.arguments,
        ...(request === undefined ? {} : { forcePrepare: request.forcePrepare }),
        allowedActions: coreConfirmationAllowedActions(definition.name, argsRecord),
        question: hooks?.question === undefined ? coreConfirmationQuestion(
          definition.name,
          argsRecord,
        ) : prepared => hooks.question!(args, prepared),
        ...(hooks === undefined ? {} : { prepare: async () => await hooks.prepare(args, exec) }),
        ...(hooks?.verifyPresentedPrompt === undefined ? {} : { verifyPresentedPrompt: (assistantTexts, preparedContext) => hooks.verifyPresentedPrompt!(assistantTexts, preparedContext) }),
        ...(hooks?.verifyUserReply === undefined ? {} : { verifyUserReply: (messages, preparedContext) => hooks.verifyUserReply!(messages, preparedContext) }),
        ...(hooks?.onDiscard === undefined ? {} : { onDiscard: preparedContext => hooks.onDiscard!(preparedContext) }),
        execute: async (preparedContext, confirmedAccountScope) => hooks === undefined
          ? await definition.execute(args, exec)
          : await hooks.execute(args, exec, preparedContext, confirmedAccountScope),
      })
      return typeof result === 'string' ? result : JSON.stringify(result, undefined, 2)
    },
  }
}

export function registerArkmeTools(
  ctx: Context,
  ports: ArkmeToolPorts,
  profile: ArkmeToolProfile = 'business',
  presentation?: GroupGovernancePresentation,
  surface?: ArkmeToolSurface,
): void {
  const isCompact = surface?.mode === 'compact'
  const prompt = promptForArkmeToolProfile(profile)
  if (prompt !== '') {
    ctx.systemPrompt.section({
      name: 'tool:arkme',
      order: 116,
      text: () => {
        const attachments = ctx.get('attachments') !== undefined
        return isCompact
          ? buildCompactArkmeToolPrompt({ attachments })
          : promptForArkmeToolProfile(profile, { attachments })
      },
    })
    ctx.systemPrompt.section({
      name: 'tool:arkme-conversational-confirmation',
      order: 118,
      text: () => ARKME_CONVERSATIONAL_CONFIRMATION_PROMPT,
    })
  }
  const resolveAccountScope = async (): Promise<string | undefined> => {
    if (typeof ports.providerState === 'function') {
      const state = await ports.providerState()
      return state.userId === undefined ? undefined : `${state.environment}:${String(state.userId)}`
    }
    if (presentation?.currentAccount !== undefined) {
      const userId = await presentation.currentAccount()
      if (userId === undefined) return undefined
      const env = typeof ports.providerCapabilities === 'function' ? ports.providerCapabilities().environment : ''
      return env === '' ? String(userId) : `${env}:${String(userId)}`
    }
    return undefined
  }
  const coreConversation = new ArkmeConversationalConfirmation({ currentAccountScope: resolveAccountScope })
  bindConversationalConfirmationLifecycle(ctx, coreConversation)
  registerGroupGovernanceConfirmation(ctx, coreConversation, presentation)
  const registerDefinition = (targetCtx: Context, definition: ToolDefinition) => {
    targetCtx.tools.register(withCoreConversationalConfirmation(definition, coreConversation))
  }
  for (const definition of createArkmeCoreToolDefinitions(ports, profile)) {
    registerDefinition(ctx, definition)
  }
  for (const definition of createArkmeContextToolDefinitions(ctx, ports, profile, 'host')) {
    registerDefinition(ctx, definition)
  }
  if (arkmeToolCatalog.modulesFor(profile, 'attachments').length === 0) return
  ctx.inject(['attachments'], imageCtx => {
    for (const definition of createArkmeContextToolDefinitions(imageCtx, ports, profile, 'attachments')) {
      registerDefinition(imageCtx, definition)
    }
  })
}
