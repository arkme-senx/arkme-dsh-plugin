import { describe, expect, it } from 'vitest'
import {
  arkmeToolCatalog, defineArkmeToolCatalog,
} from '../../src/tools/registry/catalog.js'
import {
  defineArkmeCoreToolModule, type ArkmeCoreToolModule,
} from '../../src/tools/contract/module.js'
import { ARKME_TOOL_PROMPT } from '../../src/tools/prompts/index.js'

function moduleWith(meta: Partial<ArkmeCoreToolModule['meta']> = {}): ArkmeCoreToolModule {
  return defineArkmeCoreToolModule({
    meta: {
      id: 'business.test.example.v1',
      toolName: 'arkme_test_example',
      kind: 'business',
      phase: 'core',
      effect: 'read',
      profiles: ['business', 'hybrid'],
      ...meta,
    },
    create: () => ({ name: 'arkme_test_example' }) as never,
  })
}

describe('Arkme tool catalog', () => {
  it('keeps the current business tool surface and stable order', () => {
    expect(arkmeToolCatalog.toolNamesFor('business')).toEqual([
      'arkme_plugin_contract',
      'arkme_records_export_preflight', 'arkme_records_export',
      'arkme_team_outbound_open','arkme_group_identities', 'arkme_team_public_card','arkme_team_groups_read','arkme_team_groups_change','arkme_team_workspace',
      'arkme_realtime_dictation',
      'arkme_dsh_annotations_read', 'arkme_dsh_annotations_write',
      'arkme_message_sync_status', 'arkme_message_sync_retry',
      'arkme_self_roles_list', 'arkme_self_roles_write',
      'arkme_official_notifications_list', 'arkme_official_notification_detail', 'arkme_official_notifications_read',
      'arkme_directory_list', 'arkme_team_profile', 'arkme_team_profile_update', 'arkme_team_member_candidates', 'arkme_team_members_add', 'arkme_team_member_set_role',
      'arkme_team_external_chats', 'arkme_team_external_chat_share', 'arkme_team_message_delete', 'arkme_team_message_recall', 'arkme_team_message_edit', 'arkme_team_message_forward', 'arkme_team_message_copy_link', 'arkme_team_message_report', 'arkme_team_send_task', 'arkme_team_marks', 'arkme_team_mark_change', 'arkme_team_history', 'arkme_team_messages', 'arkme_team_message_send', 'arkme_codex_work_records', 'arkme_codex_work_record_change', 'arkme_codex_image_read',
      'arkme_team_notification_conversations',
      'arkme_team_notification_policy',
      'arkme_team_notification_policy_set',
      'arkme_team_entry_preferences',
      'arkme_team_entry_preference',
      'arkme_team_entry_preference_change',
      'arkme_records_recent',
      'arkme_user_profile',
      'arkme_device_lock_status', 'arkme_device_lock', 'arkme_device_unlock_request',
      'arkme_login_devices', 'arkme_login_device_change', 'arkme_login_device_notifications',
      'arkme_ai_points',
      'arkme_ai_points_consumption',
      'arkme_ai_points_statistics','arkme_ai_points_consumption_range',
      'arkme_beans_wallet', 'arkme_beans_ledger', 'arkme_beans_catalog', 'arkme_beans_buy_ai_points',
      'arkme_account_models','arkme_account_model_binding','arkme_account_model_usage','arkme_account_model_preference','arkme_account_model_disable',
      'arkme_automatic_ai_settings', 'arkme_disable_automatic_ai',
      'arkme_background_sound_status',
      'arkme_background_sound_disable',
      'arkme_id_set',
      'arkme_contact_search',
      'arkme_contact_add',
      'arkme_contact_private_chat_open',
      'arkme_team_join',
      'arkme_group_create',
      'arkme_group_rename',
      'arkme_group_owner_transfer',
      'arkme_arko_interactions', 'arkme_arko_interaction_open', 'arkme_arko_timeline_cache',
      'arkme_arko_lifecycle', 'arkme_arko_change_lifecycle',
      'arkme_arko_models', 'arkme_product_guide', 'arkme_arko_pending',
      'arkme_arko_profile', 'arkme_arko_history',
      'arkme_arko_session',
      'arkme_arko_ask',
      'arkme_arko_run_status',
      'arkme_arko_cancel',
      'arkme_memory_search',
      'arkme_memory_save',
      'arkme_memory_forget',
      'arkme_records_search',
      'arkme_record_calendar_days',
      'arkme_record_calendar_read',
      'arkme_day_review_read', 'arkme_day_review_generate',
      'arkme_arrangement_create',
      'arkme_images_list',
      'arkme_record_create',
      'arkme_record_reedit',
      'arkme_record_history',
      'arkme_bots_list',
      'arkme_bot_create',
      'arkme_bot_openclaw_connect',
      'arkme_bot_chat_open',
      'arkme_group_bots_list',
      'arkme_group_bot_add',
      'arkme_group_bot_remove',
      'arkme_world_recent',
      'arkme_world_reactions_read',
      'arkme_world_reactions_write',
      'arkme_team_world_read',
      'arkme_team_world_write',
      'arkme_world_reply',
      'arkme_world_sound_read','arkme_world_sound_write',
      'arkme_world_suggestions_read', 'arkme_world_suggestions_change',
      'arkme_world_mine',
      'arkme_world_user',
      'arkme_world_voiceprint_social_context',
      'arkme_world_voiceprint_invite',
      'arkme_world_private_chat_open',
      'arkme_voiceprint_status',
      'arkme_voiceprint_grants',
      'arkme_voiceprint_recognized_people',
      'arkme_voiceprint_recognized_person_invite',
      'arkme_voiceprint_invite',
      'arkme_voiceprint_revoke',
      'arkme_voiceprint_restore_playback',
      'arkme_world_publish_text',
      'arkme_extension_reviews_read',
      'arkme_extension_review_create',
      'arkme_relation_pages',
      'arkme_transcript_views', 'arkme_transcript_view_change', 'arkme_recording_transcript_versions',
      'arkme_recording_voice_triggers', 'arkme_recording_voice_trigger_command', 'arkme_recording_analysis_models', 'arkme_recording_analysis', 'arkme_recording_delivery', 'arkme_recording_file_storage', 'arkme_recording_delete_prepare', 'arkme_recording_strategies', 'arkme_recording_strategy_start', 'arkme_recording_strategy_preference',
      'arkme_offline_context_read', 'arkme_offline_context_command',
      'arkme_recording_speaker_evidence', 'arkme_recording_speaker_evidence_build', 'arkme_recording_speaker_correction_context', 'arkme_recording_speaker_correct',
      'arkme_recording_entities', 'arkme_recording_entities_start',
      'arkme_recording_notifications',
      'arkme_recording_notifications_read',
      'arkme_recording_favorites',
      'arkme_recording_favorites_change',
      'arkme_recording_import',
      'arkme_recording_import_folder',
      'arkme_speaker_presence',
      'arkme_wechat_conversations',
      'arkme_wechat_messages',
      'arkme_wechat_conversation_detail',
      'arkme_wechat_group_members',
      'arkme_wechat_phones',
      'arkme_wechat_common_groups',
      'arkme_wechat_money_flows',
      'arkme_wechat_locations',
      'arkme_sources_list',
      'arkme_bot_conversation_pin',
      'arkme_topic_home_visibility',
      'arkme_archives_list',
      'arkme_archive_state',
      'arkme_archive_set',
      'arkme_unread_conversations',
      'arkme_private_interaction_summary',
      'arkme_private_interactions_query',
      'arkme_group_member_candidates',
      'arkme_group_member_add',
      'arkme_group_member_remove',
      'arkme_group_join_restrictions',
      'arkme_group_join_restriction_set',
      'arkme_group_self_nickname',
      'arkme_group_self_nickname_set',
      'arkme_common_groups',
      'arkme_social_read', 'arkme_social_write',
      'arkme_source_read',
      'arkme_analytics_read', 'arkme_conversation_words_generate',
      'arkme_copy_link_extend',
      'arkme_articles_list',
      'arkme_source_members',
      'arkme_source_members_page',
      'arkme_source_members_presentation',
      'arkme_source_members_cached',
      'arkme_source_member_records',
      'arkme_person_records',
      'arkme_message_read_statuses',
      'arkme_message_read_members',
      'arkme_conversation_mark_read',
      'arkme_message_report',
      'arkme_message_withdraw', 'arkme_chat_message_action',
      'arkme_recall_policy', 'arkme_recall_policy_change', 'arkme_recall_snapshot',
      'arkme_related_recordings_read',
      'arkme_shared_recording_read',
      'arkme_user_ban_status',
      'arkme_user_ban',
      'arkme_user_unban',
      'arkme_direct_message_admission',
      'arkme_direct_message_refusal_set',
      'arkme_group_ai_polish_manage',
      'arkme_favorite_stickers_list',
      'arkme_reactions_read', 'arkme_reactions_write',
      'arkme_selected_text_prepare', 'arkme_selected_text_forward', 'arkme_selected_text_original',
      'arkme_message_comments_summary', 'arkme_message_marks_read', 'arkme_message_mark', 'arkme_message_quote_reply',
      'arkme_message_thoughts', 'arkme_thought_reply',
      'arkme_favorite_sticker_add',
      'arkme_favorite_sticker_send',
      'arkme_favorite_sticker_manage',
      'arkme_call_history',
      'arkme_call_detail',
      'arkme_call_summary_retry',
      'arkme_text_send',
      'arkme_direct_text_send',
      'arkme_call_start',
      'arkme_ai_video',
      'arkme_text_ai_video',
      'arkme_image_read',
      'arkme_files_list', 'arkme_files_search', 'arkme_file_prepare', 'arkme_file_stage', 'arkme_files_send', 'arkme_file_task', 'arkme_file_receive',
    ])
    expect(arkmeToolCatalog.toolNamesFor('atomic')).toEqual(['arkme_plugin_contract'])
    expect(arkmeToolCatalog.toolNamesFor('hybrid')).toEqual(arkmeToolCatalog.toolNamesFor('business'))
    expect(arkmeToolCatalog.toolNamesFor('disabled')).toEqual([])
  })

  it('separates registration phase from business kind and write policy', () => {
    const image = arkmeToolCatalog.modules.find(module => module.meta.toolName === 'arkme_image_read')
    const writes = arkmeToolCatalog.modules.filter(module => module.meta.effect === 'write')

    expect(image?.meta).toMatchObject({ kind: 'business', phase: 'attachments', effect: 'read' })
    expect(writes.map(module => module.meta.toolName)).toEqual([
      'arkme_records_export',
      'arkme_team_outbound_open', 'arkme_team_groups_change',
      'arkme_realtime_dictation',
      'arkme_dsh_annotations_write',
      'arkme_message_sync_retry',
      'arkme_self_roles_write',
      'arkme_official_notifications_read', 'arkme_team_profile_update', 'arkme_team_members_add', 'arkme_team_member_set_role', 'arkme_team_external_chat_share', 'arkme_team_message_delete', 'arkme_team_message_recall', 'arkme_team_message_edit', 'arkme_team_message_forward', 'arkme_team_message_copy_link', 'arkme_team_message_report', 'arkme_team_send_task', 'arkme_team_mark_change', 'arkme_team_message_send', 'arkme_codex_work_record_change',
      'arkme_team_notification_policy_set',
      'arkme_team_entry_preference_change',
      'arkme_device_lock', 'arkme_device_unlock_request',
      'arkme_login_device_change', 'arkme_login_device_notifications',
      'arkme_beans_buy_ai_points',
      'arkme_account_model_preference','arkme_account_model_disable',
      'arkme_disable_automatic_ai', 'arkme_background_sound_disable', 'arkme_id_set', 'arkme_contact_add', 'arkme_contact_private_chat_open', 'arkme_team_join', 'arkme_group_create', 'arkme_group_rename', 'arkme_group_owner_transfer', 'arkme_arko_timeline_cache', 'arkme_arko_change_lifecycle', 'arkme_arko_session', 'arkme_arko_ask', 'arkme_arko_cancel', 'arkme_memory_save', 'arkme_memory_forget',
      'arkme_day_review_generate', 'arkme_arrangement_create', 'arkme_record_create', 'arkme_record_reedit', 'arkme_bot_create', 'arkme_bot_openclaw_connect', 'arkme_bot_chat_open', 'arkme_group_bot_add', 'arkme_group_bot_remove',
      'arkme_world_reactions_write',
      'arkme_team_world_write',
      'arkme_world_reply',
      'arkme_world_sound_write',
      'arkme_world_suggestions_change',
      'arkme_world_voiceprint_invite', 'arkme_world_private_chat_open', 'arkme_voiceprint_recognized_person_invite', 'arkme_voiceprint_invite', 'arkme_voiceprint_revoke', 'arkme_voiceprint_restore_playback',
      'arkme_world_publish_text', 'arkme_extension_review_create', 'arkme_transcript_view_change', 'arkme_recording_voice_trigger_command', 'arkme_recording_analysis', 'arkme_recording_strategy_start', 'arkme_recording_strategy_preference', 'arkme_offline_context_command', 'arkme_recording_speaker_evidence_build', 'arkme_recording_speaker_correct', 'arkme_recording_entities_start', 'arkme_recording_notifications_read', 'arkme_recording_favorites_change', 'arkme_recording_import', 'arkme_recording_import_folder', 'arkme_bot_conversation_pin', 'arkme_topic_home_visibility', 'arkme_archive_set', 'arkme_group_member_add', 'arkme_group_member_remove', 'arkme_group_join_restriction_set', 'arkme_group_self_nickname_set', 'arkme_social_write', 'arkme_conversation_words_generate', 'arkme_copy_link_extend', 'arkme_conversation_mark_read', 'arkme_message_report', 'arkme_message_withdraw', 'arkme_chat_message_action', 'arkme_recall_policy_change', 'arkme_user_ban', 'arkme_user_unban', 'arkme_direct_message_refusal_set', 'arkme_group_ai_polish_manage', 'arkme_reactions_write',
      'arkme_selected_text_forward',
      'arkme_message_mark', 'arkme_message_quote_reply',
      'arkme_thought_reply',
      'arkme_favorite_sticker_add', 'arkme_favorite_sticker_send', 'arkme_favorite_sticker_manage',
      'arkme_call_summary_retry',
      'arkme_text_send', 'arkme_direct_text_send',
      'arkme_call_start',
      'arkme_ai_video',
      'arkme_text_ai_video',
      'arkme_file_prepare', 'arkme_file_stage', 'arkme_files_send', 'arkme_file_task',
    ])
    expect(writes.every(module => module.meta.grant === 'explicit-user-write')).toBe(true)
  })

  it('keeps every tool named by business guidance inside the business profile', () => {
    const mentioned = [...new Set(ARKME_TOOL_PROMPT.match(/arkme_[a-z_]+/g) ?? [])]
    const visible = new Set(arkmeToolCatalog.toolNamesFor('business'))

    expect(mentioned.filter(name => !visible.has(name))).toEqual([])
  })

  it('rejects duplicate ids and model-facing names', () => {
    expect(() => defineArkmeToolCatalog([moduleWith(), moduleWith({ toolName: 'arkme_other' })]))
      .toThrow('duplicate Arkme tool module id')
    expect(() => defineArkmeToolCatalog([moduleWith(), moduleWith({ id: 'business.test.other.v1' })]))
      .toThrow('duplicate Arkme model tool name')
  })

  it('rejects profile/category drift and writes without grant ownership', () => {
    expect(() => defineArkmeToolCatalog([moduleWith({ profiles: ['atomic'] })]))
      .toThrow('cannot join the atomic profile')
    expect(() => defineArkmeToolCatalog([moduleWith({ effect: 'write' })]))
      .toThrow('must declare explicit-user-write grant ownership')
    expect(() => defineArkmeToolCatalog([moduleWith({ id: 'business.bad.v0' })]))
      .toThrow('invalid Arkme tool module id')
  })
})
