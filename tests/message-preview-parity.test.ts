import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import {
  arkmeActivityPreviewWins,
  arkmeChatActivityPreview,
  arkmeWorldSubscriptionAlertPreview,
  retainNewerArkmeChatActivity,
} from '../src/chat-activity-preview.js'
import {
  decodeArkmeChatTimelineChangedDataLine,
  decodeArkmeMemberJoinedDataLine,
  decodeArkmeTeamNotificationDataLine,
} from '../src/chat-realtime.js'
import {
  ARKME_PROTECTED_MESSAGE_PREVIEW,
  ARKME_UNRECOGNIZED_MESSAGE_PREVIEW,
  arkmeChatConversationPreview,
  arkmeTimelineConversationPreview,
  formatArkoWorkroomReportPreview,
  formatContentBlocksMediaMarker,
  formatRecallPolicyModeTitle,
  formatRecallPolicyUpdatedPreview,
  formatTeamConversationPreview,
  formatWorldAlertPreviewText,
  normalizeLatestPreviewState,
  normalizePreviewDisplayText,
  resolveArkmeMessagePreview,
} from '../src/message-preview.js'
import { retainNewerArkmeChatPolicy } from '../src/chat-policy-projection.js'
import { ArkmeArkoConversationPreviewStore } from '../src/client/arko-conversation-preview-store.js'
import { ArkmeChatDirectoryStore } from '../src/client/chat-directory-store.js'
import { readNavigationCache, writeNavigationCache } from '../src/client/navigation-cache.js'
import { arkmeRootChatPreviewParts } from '../src/client/ArkmeVirtualWorkspace.js'
import { ChatRealtimeService } from '../src/services/chat-realtime-service.js'
import { ConversationDirectoryService, mergeDirectorySource } from '../src/services/conversation-directory-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ServiceRuntime } from '../src/services/service.js'
import { SourceService } from '../src/services/source-service.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { listSourcesToolModule } from '../src/tools/business/conversation/list-sources.js'
import { unreadConversationsToolModule } from '../src/tools/business/conversation/unread.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import type { StateStore } from '../src/state-store.js'
import type { TeamConversation } from '../src/team-app-contract.js'
import type { ArkmeChatClientEvent, ArkmePluginConfig, ArkmeSourceItem, ArkmeSourceList } from '../src/types.js'

const testConfig: ArkmePluginConfig = {
  recordBaseUrl: 'https://record.example.test',
  chatBaseUrl: 'https://chat.example.test',
  userBaseUrl: 'https://user.example.test',
  teamBaseUrl: 'https://team.example.test',
  imBaseUrl: 'https://im.example.test',
  worldBaseUrl: 'https://world.example.test',
  extensionBaseUrl: 'https://extension.example.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  keychainService: 'arkme-preview-parity-test',
}

describe('Unified message preview engine (iOS/Backend full parity)', () => {
  it('enforces protected content_access_state === 2 gate across outer and nested payloads without leaking content', () => {
    const samples = [
      { content_access_state: 2, text_content: '绝密正文', title: '绝密标题', media_refs: [{ file_type: 1 }] },
      { record: { status: 4, payload: { text_content: '不可见正文' } } },
      { record: { payload: { content_access_state: 2, text_content: '敏感内容' } } },
      { content_payload: { content_access_state: 2, media_refs: [{ file_type: 6 }] }, text_content: '机密' },
      { status: 'protected', text_content: '受保护文本' },
    ]
    for (const sample of samples) {
      const resolved = resolveArkmeMessagePreview(sample, 42)
      expect(resolved).toEqual({ text: ARKME_PROTECTED_MESSAGE_PREVIEW, isMuted: true })
      expect(resolved.text).not.toContain('绝密')
      expect(resolved.text).not.toContain('机密')
    }
  })

  it('orders media markers with space-separated text, avoids duplicate prefixes, and omits [表情] for known emoji tokens', () => {
    expect(arkmeChatConversationPreview({
      text_content: '一起看',
      content_payload: {
        media_refs: [
          { file_type: 1, file_name: 'a.jpg' },
          { file_type: 3, file_name: 'b.mp4' },
        ],
      },
    })).toBe('[图片] [视频] 一起看')

    expect(arkmeChatConversationPreview({
      text_content: '打包',
      content_payload: {
        media_refs: [
          { file_type: 1, file_name: 'a.jpg' },
          { file_type: 3, file_name: 'b.mp4' },
          { file_type: 6, file_name: 'doc.pdf' },
        ],
      },
    })).toBe('[文件] 打包')

    // Avoid duplicating prefix when text already starts with the marker
    expect(arkmeChatConversationPreview({
      text_content: '[图片] 已带前缀',
      content_payload: { media_refs: [{ file_type: 1, file_name: 'a.png' }] },
    })).toBe('[图片] 已带前缀')

    // Known emoji token omits [表情]
    expect(arkmeChatConversationPreview({
      text_content: '[jm_emoji:thumb_up] 棒',
      content_payload: { media_refs: [{ render_role: 3, file_type: 1, file_name: 'sticker.webp' }] },
    })).toBe('[jm_emoji:thumb_up] 棒')

    // Unknown emoji token preserves [表情]
    expect(arkmeChatConversationPreview({
      text_content: '[jm_emoji:nonexistent_emoji]',
      content_payload: { media_refs: [{ render_role: 3, file_type: 1, file_name: 'sticker.webp' }] },
    })).toBe('[表情] [jm_emoji:nonexistent_emoji]')
  })

  it('filters live-photo motion tracks, background sounds, non-cover covers, deleted/preview attachments, and empty voice/sticker objects', () => {
    // Live photo: cover (image) + motion (render_role=4 / dynamic_photo.role='motion') must NOT become [图片] [视频]
    expect(arkmeChatConversationPreview({
      content_payload: {
        media_refs: [
          { file_type: 1, render_role: 2, dynamic_photo: { role: 'cover' }, file_name: 'live.heic' },
          { file_type: 3, render_role: 4, dynamic_photo: { role: 'motion' }, file_name: 'live.mov' },
        ],
      },
    })).toBe('[图片]')

    expect(arkmeChatConversationPreview({
      content_payload: {
        media_refs: [
          { file_type: 1, file_name: 'cover.jpg' },
          { file_type: 3, dynamic_photo: { role: 'motion' }, file_name: 'motion.mp4' },
        ],
      },
    })).toBe('[图片]')

    // Background sounds across all wire variants are excluded
    for (const bg of [
      { file_type: 2, content_file_role: 4, file_name: 'bgm1.m4a' },
      { file_type: 2, binding_type: 4, file_name: 'bgm2.m4a' },
      { file_type: 5, file_name: 'bgm3.mp3' },
      { file_type: 2, attachment_role: 'backgroundSound', file_name: 'bgm4.m4a' },
      { file_type: 2, attachment_role: 'background_sound', file_name: 'bgm5.m4a' },
      { file_type: 2, attachment_role: 'BACKGROUND_AUDIO', file_name: 'bgm6.m4a' },
      { file_type: 2, attachment_role: 'background-sound', file_name: 'bgm7.m4a' },
    ]) {
      expect(arkmeChatConversationPreview({
        text_content: '带环境音的快记',
        content_payload: { media_refs: [bg] },
      })).toBe('带环境音的快记')
    }

    // Auxiliary non-cover thumbnail (render_role=2 without dynamic_photo.role='cover'), deleted item, preview_for_attachment_uid
    expect(arkmeChatConversationPreview({
      text_content: '仅正文',
      content_payload: {
        media_refs: [
          { file_type: 1, render_role: 2, file_name: 'thumb.jpg' },
          { file_type: 3, is_delete: true, file_name: 'deleted.mp4' },
          { file_type: 1, preview_for_attachment_uid: 'att-1', file_name: 'poster.jpg' },
        ],
      },
    })).toBe('仅正文')

    // Ordinary audio files classify as [文件], never [语音]
    for (const audioFile of [
      { content_file_role: 1, file_type: 2, file_name: 'song.mp3' },
      { file_type: 6, mime_type: 'audio/mpeg', file_name: 'track.mp3' },
      { file_kind: 4, file_name: 'recording.wav' },
      { file_name: 'podcast.mp3' },
      { file_name: 'memo.m4a' },
      { file_name: 'sample.wav' },
    ]) {
      expect(arkmeChatConversationPreview({ content_payload: { media_refs: [audioFile] } })).toBe('[文件]')
    }

    // Empty voice: {} / zero-value voice & empty sticker: {} must NOT trigger false [语音]/[表情]
    expect(arkmeChatConversationPreview({
      text_content: '纯文本',
      content_payload: { voice: {}, sticker: {} },
    })).toBe('纯文本')
    expect(arkmeChatConversationPreview({
      text_content: '零值语音对象',
      content_payload: { voice: { duration: 0, url: '', file_asset_uid: '' } },
    })).toBe('零值语音对象')
    expect(arkmeChatConversationPreview({
      content_payload: { voice: { duration_sec: 12, file_asset_uid: 'v-1' } },
    })).toBe('[语音]')
    expect(arkmeChatConversationPreview({
      content_payload: { sticker: { sticker_uid: 'st-1' } },
    })).toBe('[表情]')
  })

  it('formats structured cards: call records, forwards, shared recordings, workroom reports, voiceprint, long articles, and locations', () => {
    // Call record (crd / call_record / local_mirror_call_record_extra)
    expect(arkmeChatConversationPreview({
      content_payload: {
        local_mirror_call_record_extra: {
          call_type: 'video',
          status: 'ended',
          duration_sec: 65,
        },
      },
    })).toContain('视频通话')
    expect(arkmeChatConversationPreview({
      content_payload: {
        crd: {
          call_type: 'voice',
          status: 'missed',
          caller_user_id: 99,
        },
      },
    }, 42)).toContain('语音通话')

    // Forward card
    expect(arkmeChatConversationPreview({ forward_records: [{ record_uid: 'r1' }], forward_title: '项目周会' })).toBe('[转发] 项目周会')
    expect(arkmeChatConversationPreview({ forward_records: [{ record_uid: 'r1' }] })).toBe('[转发] 转发快记')

    // Shared recording
    expect(arkmeChatConversationPreview({
      content_payload: { shared_recording: { title: '季度复盘录音' } },
    })).toBe('[录音] 季度复盘录音')
    expect(arkmeChatConversationPreview({
      structured_anchor: { anchor_kind: 1 },
    })).toBe('[录音]')

    // Workroom report beats raw content
    expect(arkmeChatConversationPreview({
      text_content: '原始杂乱正文不应该胜出',
      content_payload: {
        card_kind: 'workroom_report',
        workroom_report: { title: '产品周报' },
      },
    })).toBe('[报告] 产品周报')
    expect(arkmeChatConversationPreview({
      text_content: '不应该胜出',
      content_payload: { card_kind: 'workroom_report' },
    })).toBe('[报告]')

    // Voiceprint
    expect(arkmeChatConversationPreview({
      content_payload: { render_kind: 'world_voiceprint_reminder' },
    })).toBe('[声纹邀请]')
    expect(arkmeChatConversationPreview({
      content_payload: { render_kind: 'world_voiceprint_ready' },
    })).toBe('[声纹提醒]')

    // Long article (display_kind === 1)
    expect(arkmeChatConversationPreview({
      display_kind: 1,
      title: '## **架构升级方案**',
      text_content: '正文细节',
      text_format: 'markdown',
    })).toBe('架构升级方案')
    expect(arkmeChatConversationPreview({
      display_kind: 1,
      title: '   ',
      text_content: '仅有长文正文',
    })).toBe('仅有长文正文')
    expect(arkmeChatConversationPreview({ display_kind: 1 })).toBe('[长文]')

    // Single location card & inline \uFFFC expansion
    expect(arkmeChatConversationPreview({
      content_payload: {
        single_location_card: { name: '西湖文化广场' },
      },
    })).toBe('[位置] 西湖文化广场')
    expect(arkmeChatConversationPreview({
      content_payload: {
        location_render_mode: 'single_location_card',
        location_mentions: [{ name: '钱江新城' }],
      },
    })).toBe('[位置] 钱江新城')
    expect(arkmeChatConversationPreview({
      content_payload: {
        single_location_card: { latitude: 30.27, longitude: 120.16 },
      },
    })).toBe('[位置]')
    expect(arkmeChatConversationPreview({
      text_content: '我们在\uFFFC集合',
      content_payload: {
        location_mentions: [{ name: '杭州东站' }],
      },
    })).toBe('我们在杭州东站集合')
  })

  it('parses WeChat <appmsg> XML without ever leaking raw XML markup', () => {
    const xmlCases: Array<[string, string]> = [
      ['<msg><appmsg><type>3</type><title>晴天</title></appmsg></msg>', '[音乐] 晴天'],
      ['<msg><appmsg><type>5</type><title>深度技术解析</title></appmsg></msg>', '[链接] 深度技术解析'],
      ['<msg><appmsg><type>6</type><title>合同.pdf</title></appmsg></msg>', '[文件] 合同.pdf'],
      ['<msg><appmsg><type>17</type><title>我发起了位置共享</title></appmsg></msg>', '[位置共享] 我发起了位置共享'],
      ['<msg><appmsg><type>19</type><title>群聊的聊天记录</title></appmsg></msg>', '[聊天记录] 群聊的聊天记录'],
      ['<msg><appmsg><type>33</type><title>美团外卖</title></appmsg></msg>', '[小程序] 美团外卖'],
      ['<msg><appmsg><type>51</type><finderFeed><desc>海边日落</desc></finderFeed></appmsg></msg>', '[视频号] 海边日落'],
      ['<msg><appmsg><type>57</type><title>收到，马上处理</title></appmsg></msg>', '收到，马上处理'],
      ['<msg><appmsg><type>87</type><title>周五聚餐</title></appmsg></msg>', '[群公告] 周五聚餐'],
      ['<msg><appmsg><type>2000</type><title>微信转账</title></appmsg></msg>', '[转账]'],
      ['<msg><appmsg><type>2001</type><wcpayinfo><sendertitle>恭喜发财</sendertitle></wcpayinfo></appmsg></msg>', '[红包] 恭喜发财'],
      ['<msg><appmsg><type>9999</type></appmsg></msg>', '[卡片]'],
    ]
    for (const [xml, expected] of xmlCases) {
      const got = arkmeChatConversationPreview({ text_content: xml })
      expect(got).toBe(expected)
      expect(got).not.toContain('<appmsg')
      expect(got).not.toContain('<msg')
    }
  })

  it('normalizes Arkme/Jotmo share links and deep links including AI video, storyboard, model-hub, music, miniapp, and sticker packs', () => {
    const cases: Array<[string, string]> = [
      ['arkme://video-work/vw-123', '[视频]'],
      ['https://jiwo.cc/share/video/v-456', '[视频]'],
      ['https://jiwo.cc/app/share/video/v-789?from=share', '[视频]'],
      ['https://jiwo.cc/openVideoWork?id=1', '[视频]'],
      ['arkme://video-storyboard/sb-1', '[AI创作]'],
      ['arkme://model-hub/mh-1', '[AI创作]'],
      ['arkme://music-work/mw-1', '[音乐]'],
      ['arkme-music://track/99', '[音乐]'],
      ['https://jiwo.cc/share/music/m-1', '[音乐]'],
      ['https://jiwo.cc/openMusicWork?id=2', '[音乐]'],
      ['https://jiwo.cc/share/miniapp-room/rm-1', '[小程序房间]'],
      ['https://jiwo.cc/openMiniAppRoom?room=rm-1', '[小程序房间]'],
      ['arkme-miniapp://app/todo', '[小程序]'],
      ['https://jiwo.cc/share/extension/extshare_abc123#miniapp', '[小程序]'],
      ['#miniapp 「每日待办」', '[小程序] 每日待办'],
      ['#miniapp', '[小程序]'],
      ['arkme-sticker-pack://pack/cute', '[表情包]'],
      ['https://jiwo.cc/share/sticker-pack/sp-1', '[表情包]'],
      ['https://jiwo.cc/share/group/g-1', '[群聊邀请]'],
      ['https://jiwo.cc/share/world/w-1', '[个人世界]'],
      ['https://jiwo.cc/share/record/r-1', '[公开快记]'],
    ]
    for (const [input, expected] of cases) {
      expect(arkmeChatConversationPreview({ text_content: input }), input).toBe(expected)
    }
  })

  it('strips Markdown with block separation, protects share tags, strips invisible chars while preserving ZWJ emoji, handles unknown fallback, and truncates safely', () => {
    // Markdown block separation prevents "# Title\nBody" -> "TitleBody"
    expect(arkmeChatConversationPreview({
      text_content: '# Title\nBody\n- Item',
      text_format: 'markdown',
    })).toBe('Title Body Item')

    // Share tag inside Markdown bold survives intact
    expect(arkmeChatConversationPreview({
      text_content: '**快看 https://jiwo.cc/share/video/v1 吧**',
      text_format: 'markdown',
    })).toBe('快看 [视频] 吧')

    // Invisible chars stripped, ZWJ family emoji preserved
    const family = '👨\u200D👩\u200D👧\u200D👦'
    expect(normalizePreviewDisplayText(`\u200B\uFEFFHello\u00AD ${family}\u200C`)).toBe(`Hello ${family}`)

    // Pure invisible characters fall back to media marker or unrecognized fallback
    expect(arkmeChatConversationPreview({
      text_content: '\u200B\uFEFF\u2060\u00AD   ',
      content_payload: { media_refs: [{ file_type: 1, file_name: 'p.png' }] },
    })).toBe('[图片]')
    expect(resolveArkmeMessagePreview(
      { text_content: '\u200B\uFEFF' },
      42,
      { unrecognizedFallback: true },
    )).toEqual({ text: ARKME_UNRECOGNIZED_MESSAGE_PREVIEW, isMuted: true })

    // Unknown valid record with structured_anchor -> [卡片]
    expect(arkmeChatConversationPreview({
      template_kind: 5,
      structured_anchor: { anchor_kind: 99 },
    })).toBe('[卡片]')

    // Grapheme-safe truncation never splits multi-codepoint ZWJ emoji or [jm_emoji:...]
    const nearLimit = 'a'.repeat(10) + family + 'tail'
    const truncatedEmoji = normalizePreviewDisplayText(nearLimit, { maxLength: 12 })
    expect(truncatedEmoji).toBe('a'.repeat(10))
    const truncatedToken = normalizePreviewDisplayText(`${'a'.repeat(10)}[jm_emoji:heart_eyes]tail`, { maxLength: 15 })
    expect(truncatedToken).toBe('a'.repeat(10))
  })
})

describe('Chat latest_activity (kinds 1..4 & >=5), latest_preview_state, world_subscription_alert, and privacy lock', () => {
  it('formats kind=1 public_directory & public_directory_qualified self-join activities', () => {
    const publicDir = arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 1,
        activity_uid: 'join-pub-1',
        activity_at: 1000,
        member_joined: {
          actor_user_id: 0,
          member_user_id: 88,
          member_display_name_snapshot: '小明',
          join_source: 'public_directory',
        },
      },
    }, 42)
    expect(publicDir).toEqual({
      latestActivityAtMillis: 1000,
      latestActivityKind: 'member_joined',
      latestPreview: '小明 加入了群聊',
    })

    const qualifiedSelf = arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 1,
        activity_uid: 'join-pub-2',
        activity_at: 1100,
        member_joined: {
          actor_user_id: 0,
          member_user_id: 42,
          member_display_name_snapshot: '我',
          join_source: 'public_directory_qualified',
        },
      },
    }, 42)
    expect(qualifiedSelf).toEqual({
      latestActivityAtMillis: 1100,
      latestActivityKind: 'member_joined',
      latestPreview: '你 加入了群聊',
    })
  })

  it('formats kind=3 message_recalled for both direct and group chats and breaks equal-ms ties in favor of recall', () => {
    const selfDirect = arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 3,
        activity_uid: 'recall:s1:rel1',
        activity_at: 5000,
        message_recalled: { rel_uid: 'rel1', sender_user_id: 42 },
      },
    }, 42)
    expect(selfDirect).toEqual({
      latestActivityAtMillis: 5000,
      latestActivityKind: 'message_recalled',
      latestPreview: '我撤回了一条消息',
    })

    const peerDirect = arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 3,
        activity_uid: 'recall:s1:rel2',
        activity_at: 5000,
        message_recalled: { rel_uid: 'rel2', sender_user_id: 99, sender_display_name_snapshot: '小红' },
      },
    }, 42)
    expect(peerDirect.latestPreview).toBe('对方撤回了一条消息')

    const groupMember = arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 3,
        activity_uid: 'recall:g1:rel3',
        activity_at: 5000,
        message_recalled: { rel_uid: 'rel3', sender_user_id: 99, sender_display_name_snapshot: '阿强' },
      },
    }, 42)
    expect(groupMember.latestPreview).toBe('阿强撤回了一条消息')

    const namelessGroup = arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 3,
        activity_uid: 'recall:g1:rel4',
        activity_at: 5000,
        message_recalled: { rel_uid: 'rel4' },
      },
    }, 42)
    expect(namelessGroup.latestPreview).toBe('此消息已撤回')

    // Equal-ms tie-breaking: kind=3 wins on >=, kind=1/4 require >
    expect(arkmeActivityPreviewWins(selfDirect, '旧消息', 5000)).toBe(true)
    expect(arkmeActivityPreviewWins({
      latestActivityAtMillis: 5000,
      latestActivityKind: 'recall_policy',
      latestPreview: '撤回规则已更新',
    }, '旧消息', 5000)).toBe(false)
    expect(arkmeActivityPreviewWins({
      latestActivityAtMillis: 5001,
      latestActivityKind: 'recall_policy',
      latestPreview: '撤回规则已更新',
    }, '旧消息', 5000)).toBe(true)
  })

  it('formats kind=4 recall_policy (group set + direct propose/accepted/rejected), shields >7d pending proposals, and supports kind>=5 forward-compat', () => {
    expect(formatRecallPolicyModeTitle('unread_or_10m')).toBe('默认规则')
    expect(formatRecallPolicyModeTitle('2m')).toBe('限时2分钟')
    expect(formatRecallPolicyModeTitle('disabled')).toBe('禁止撤回')
    expect(formatRecallPolicyUpdatedPreview('')).toBe('撤回规则已更新')

    const now = 2_000_000_000_000
    // Group set
    expect(arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-1',
        activity_at: now - 1000,
        recall_policy: { status: 'set', mode: '2m', actor_user_id: 10 },
      },
    }, 42, now).latestPreview).toBe('撤回规则已更新为“限时2分钟”')

    // Direct propose pending (self vs peer)
    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-2',
        activity_at: now - 1000,
        recall_policy: { status: 'pending', mode: 'disabled', actor_user_id: 42, created_at: now - 1000 },
      },
    }, 42, now).latestPreview).toBe('你发起了撤回规则修改')

    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-3',
        activity_at: now - 1000,
        recall_policy: { status: 'pending', mode: 'disabled', actor_user_id: 99, created_at: now - 1000 },
      },
    }, 42, now).latestPreview).toBe('对方请求修改撤回规则')

    // Direct propose accepted / rejected
    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-4',
        activity_at: now - 1000,
        recall_policy: { status: 'accepted', mode: 'unread_or_10m' },
      },
    }, 42, now).latestPreview).toBe('撤回规则已更新为“默认规则”')

    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-5',
        activity_at: now - 1000,
        recall_policy: { status: 'rejected', decided_by: 42 },
      },
    }, 42, now).latestPreview).toBe('你拒绝了撤回规则修改')

    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-6',
        activity_at: now - 1000,
        recall_policy: { status: 'rejected', decided_by: 99 },
      },
    }, 42, now).latestPreview).toBe('对方拒绝了撤回规则修改')

    // Expired >7d pending proposal shielded
    const eightDaysMs = 8 * 24 * 60 * 60 * 1000
    expect(arkmeChatActivityPreview({
      session: { session_kind: 1 },
      latest_activity: {
        kind: 4,
        activity_uid: 'rp-expired',
        activity_at: now - eightDaysMs,
        recall_policy: { status: 'pending', mode: '2m', actor_user_id: 99, created_at: now - eightDaysMs },
      },
    }, 42, now)).toEqual({})

    // Forward-compat kind >= 5
    expect(arkmeChatActivityPreview({
      latest_activity: { kind: 7, activity_at: now, preview_text: '未来活动提示' },
    }, 42, now)).toEqual({ latestActivityAtMillis: now, latestPreview: '未来活动提示' })
    expect(arkmeChatActivityPreview({
      latest_activity: { kind: 8, activity_at: now },
    }, 42, now)).toEqual({ latestActivityAtMillis: now, latestPreview: ARKME_UNRECOGNIZED_MESSAGE_PREVIEW })
  })

  it('projects world_subscription_alert for public direct chats, elevates activeAtMillis, and clears on revocation or privacy lock', async () => {
    expect(formatWorldAlertPreviewText('周末徒步日记')).toBe('[世界动态] 周末徒步日记')
    expect(formatWorldAlertPreviewText('[世界动态] 已带前缀')).toBe('[世界动态] 已带前缀')
    expect(formatWorldAlertPreviewText('')).toBe('[世界动态]')

    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const runtime = new ServiceRuntime(testConfig, sessions, { async uniqueCode() { return 'secret' } } as StateStore)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }

    // Newer world alert beats older message and updates activeAtMillis
    const withAlert = await service.chatSourceFromBundle({
      session: { chat_session_uid: 'direct-1', session_kind: 1, last_seq: 5, last_active_at: 1000 },
      unread_snapshot: { unread_count: 0, session_last_seq: 5 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 5, attach_at: 1000 }, record: { status: 1, payload: { text_content: '普通消息' } } },
      world_subscription_alert: { preview_text: '发布了一条新动态', published_at: 2000, unread_count: 2 },
    }, session, undefined, [], { previewSnapshot: true })

    expect(withAlert.latestPreview).toBe('[世界动态] 发布了一条新动态')
    expect(withAlert.activeAtMillis).toBe(2000)
    expect(withAlert.worldSubscriptionAlertAtMillis).toBe(2000)
    expect(withAlert.worldSubscriptionAlertUnreadCount).toBe(2)

    // Revocation clears world alert and falls back cleanly to regular preview
    const revoked = await service.chatSourceFromBundle({
      session: { chat_session_uid: 'direct-1', session_kind: 1, last_seq: 5, last_active_at: 1000 },
      unread_snapshot: { unread_count: 0, session_last_seq: 5 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 5, attach_at: 1000 }, record: { status: 1, payload: { text_content: '普通消息' } } },
    }, session, withAlert, [], { previewSnapshot: true })

    expect(revoked.latestPreview).toBe('普通消息')
    expect(revoked.worldSubscriptionAlertAtMillis).toBeUndefined()

    // Privacy-locked direct chat strips preview, activity, state, and world alert and never resurrects cached preview
    const locked = await service.chatSourceFromBundle({
      session: { chat_session_uid: 'direct-1', session_kind: 1, last_seq: 5, last_active_at: 1000 },
      current_policy: { privacy_state: 2, update_at: 3000 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 5, attach_at: 1000 }, record: { status: 1, payload: { text_content: '隐私消息' } } },
      latest_activity: { kind: 3, activity_uid: 'recall:direct-1:r1', activity_at: 2500, message_recalled: { sender_user_id: 99 } },
      world_subscription_alert: { preview_text: '私密动态', published_at: 2600, unread_count: 1 },
    }, session, withAlert, [], { previewSnapshot: true })

    expect(locked.latestPreview).toBeUndefined()
    expect(locked.latestPreviewState).toBeUndefined()
    expect(locked.latestActivityAtMillis).toBeUndefined()
    expect(locked.latestActivityKind).toBeUndefined()
    expect(locked.worldSubscriptionAlertAtMillis).toBeUndefined()

    // Privacy lock policy confirmation immediately scrubs cached source
    service.setChatSource(42, 'direct-1', withAlert)
    service.applyConfirmedChatPolicy({
      chat_session_uid: 'direct-1',
      user_id: 42,
      privacy_state: 2,
      pin_state: 1,
      mute_state: 1,
      notify_state: 1,
      show_in_home_state: 1,
      update_at: 4000,
    })
    const scrubbed = service.cachedChatSource(42, 'direct-1')
    expect(scrubbed?.latestPreview).toBeUndefined()
    expect(scrubbed?.worldSubscriptionAlertAtMillis).toBeUndefined()

    // Group chat never renders world_subscription_alert
    expect(arkmeWorldSubscriptionAlertPreview({
      session: { session_kind: 2 },
      world_subscription_alert: { preview_text: '不应出现在群聊', published_at: 2000, unread_count: 1 },
    })).toBeUndefined()
  })

  it('handles latest_preview_state three-state contract (confirmed_empty clears cache & suppresses recovery; scan_exhausted retains/recovers)', async () => {
    expect(normalizeLatestPreviewState('has_preview')).toBe('has_preview')
    expect(normalizeLatestPreviewState('confirmed_empty')).toBe('confirmed_empty')
    expect(normalizeLatestPreviewState('scan_exhausted')).toBe('scan_exhausted')
    expect(normalizeLatestPreviewState('')).toBeUndefined()

    // retainNewerArkmeChatActivity: confirmed_empty clears stale activity without resurrecting
    const prevWithActivity: ArkmeSourceItem = {
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: '同事',
      activeAtMillis: 2000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreview: '我撤回了一条消息',
      latestActivityAtMillis: 2000,
      latestActivityKind: 'message_recalled',
    }
    const emptyIncoming: ArkmeSourceItem = {
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: '同事',
      activeAtMillis: 2000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreviewState: 'confirmed_empty',
    }
    expect(retainNewerArkmeChatActivity(prevWithActivity, emptyIncoming)).toEqual(emptyIncoming)

    // Authoritative has_preview with cleared activity does not resurrect old recall_policy activity
    const clearedActivityIncoming: ArkmeSourceItem = {
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: '同事',
      activeAtMillis: 2000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreview: '普通消息',
      latestPreviewState: 'has_preview',
    }
    expect(retainNewerArkmeChatActivity({
      ...prevWithActivity,
      latestPreview: '对方请求修改撤回规则',
      latestActivityKind: 'recall_policy',
    }, clearedActivityIncoming).latestPreview).toBe('普通消息')

    // ConversationDirectoryService: confirmed_empty clears stale cache & never triggers recovery timeline read;
    // scan_exhausted preserves valid same-sequence cache or recovers when absent.
    let currentRow: ArkmeSourceItem = {
      sourceRef: 'ref-dir-1',
      sourceKey: 'key-dir-1',
      kind: 'private_chat',
      displayName: '测试对象',
      activeAtMillis: 1000,
      unreadCount: 0,
      latestSequence: 10,
      latestPreview: '缓存中的旧预览',
      latestPreviewState: 'has_preview',
    }
    const recoverTimeline = vi.fn(async (_sourceRef: string, _signal: AbortSignal) => ({
      source: currentRow,
      items: [{
        itemUid: 'rec-11',
        sequence: 11,
        title: '',
        textContent: '补拉恢复的正文',
        senderName: '测试对象',
        isMe: false,
        status: 1,
        sendAtMillis: 1100,
        contentBlocks: [],
      }],
      hasMore: false,
    }))
    const mockRuntime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 42 }),
      accountScopedSession: async () => ({ userId: 42 }),
      authenticatedChatPost: vi.fn(async () => ({ items: [] })),
      stateStore: {
        readDirectoryCache: async () => undefined,
        writeDirectoryCache: async () => undefined,
      },
    }
    const mockSource = {
      listSources: vi.fn(async () => ({ directory: 'root' as const, items: [currentRow], hasMore: false })),
      chatDirectorySourceKey: vi.fn(async () => 'key-dir-1'),
      openSourceRef: vi.fn(async () => ({ userId: 42 })),
      hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
    }
    const mockPreferences = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async () => ({ items: [] })),
    }
    const owner = new ConversationDirectoryService(
      mockRuntime as unknown as ServiceRuntime,
      mockSource as unknown as SourceService,
      mockPreferences as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      () => {},
      undefined,
      recoverTimeline,
    )

    await owner.read()
    await owner.settled()
    expect((await owner.read()).items[0]?.latestPreview).toBe('缓存中的旧预览')

    // confirmed_empty clears stale preview & does NOT call recoverTimeline
    currentRow = {
      sourceRef: 'ref-dir-1',
      sourceKey: 'key-dir-1',
      kind: 'private_chat',
      displayName: '测试对象',
      activeAtMillis: 1000,
      unreadCount: 0,
      latestSequence: 10,
      latestPreviewState: 'confirmed_empty',
      latestPreviewUnavailable: false,
    }
    await owner.read(true)
    await owner.settled()
    expect((await owner.read()).items[0]?.latestPreview).toBeUndefined()
    expect((await owner.read()).items[0]?.latestPreviewState).toBe('confirmed_empty')
    expect(recoverTimeline).not.toHaveBeenCalled()

    // scan_exhausted with unavailable preview triggers bounded recovery instead of treating as empty
    currentRow = {
      sourceRef: 'ref-dir-1',
      sourceKey: 'key-dir-1',
      kind: 'private_chat',
      displayName: '测试对象',
      activeAtMillis: 1100,
      unreadCount: 0,
      latestSequence: 11,
      latestPreviewState: 'scan_exhausted',
      latestPreviewUnavailable: true,
    }
    await owner.read(true)
    await owner.settled()
    expect(recoverTimeline).toHaveBeenCalledTimes(1)
    expect((await owner.read()).items[0]?.latestPreview).toBe('补拉恢复的正文')
    owner.reset()
  })
})

describe('Team preview parity & Arko preview parity', () => {
  function teamFixture(handler: (path: string, body: Record<string, unknown>) => unknown) {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ code: 200, data: handler(url.pathname, body) }), { status: 200 })
    })
    const runtime = new ServiceRuntime(testConfig, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const service = new TeamAppService(runtime, {
      chatDirectorySourceKey: async () => 'key-group',
    } as unknown as SourceService)
    return { service, runtime }
  }

  const baseConv = {
    conversation_uid: 'tc-1',
    team_id: 7,
    revision: 3,
    channel_uid: 'ch-1',
    title: '客服支持',
    last_seq: 12,
    unread_count: 1,
    active_at: 2000,
    updated_at: 2000,
  }

  it('enforces external visitor nickname privacy isolation on recalled_preview while preserving member names on team side', async () => {
    const recalledPayload = {
      recalled_preview: {
        message_uid: 'm-12',
        recalled_at: 2500,
        own: false,
        sender_nickname: '内部客服小王',
      },
      preview: { status: 'available', text: '旧正文' },
    }

    const teamF = teamFixture(() => ({ items: [{ ...baseConv, side: 'team', ...recalledPayload }] }))
    const teamList = await teamF.service.execute('team.app.conversations', { side: 'team' }) as { items: TeamConversation[] }
    expect(teamList.items[0]?.recalledPreview?.summary).toBe('内部客服小王撤回了一条消息')
    expect(formatTeamConversationPreview(teamList.items[0]!)).toEqual({
      text: '内部客服小王撤回了一条消息',
      isMuted: true,
    })

    const externalF = teamFixture(() => ({ items: [{ ...baseConv, side: 'external', ...recalledPayload }] }))
    const extList = await externalF.service.execute('team.app.conversations', { side: 'external' }) as { items: TeamConversation[] }
    expect(extList.items[0]?.recalledPreview?.summary).toBe('对方撤回了一条消息')
    expect(extList.items[0]?.recalledPreview?.summary).not.toContain('小王')
    expect(formatTeamConversationPreview(extList.items[0]!)).toEqual({
      text: '对方撤回了一条消息',
      isMuted: true,
    })
  })

  it('projects team recall_policy, world_alert_preview, protected/deleted/confirmed_empty, and unified media/AI-video previews', async () => {
    const f = teamFixture(() => ({
      items: [
        {
          ...baseConv,
          conversation_uid: 'tc-policy',
          side: 'team',
          preview: { status: 'available', event_kind: 'recall_policy', recall_policy_mode: '2m' },
        },
        {
          ...baseConv,
          conversation_uid: 'tc-world',
          side: 'external',
          active_at: 1000,
          world_alert_preview: '新品上线公告',
          world_alert_at: 3000,
          world_alert_unread: 1,
          preview: { status: 'available', text: '早前的消息' },
        },
        {
          ...baseConv,
          conversation_uid: 'tc-protected',
          side: 'team',
          preview: { status: 'protected', text: '绝密' },
        },
        {
          ...baseConv,
          conversation_uid: 'tc-empty',
          side: 'team',
          latest_preview_state: 'confirmed_empty',
          preview: { status: 'deleted', text: '旧消息' },
        },
        {
          ...baseConv,
          conversation_uid: 'tc-rich',
          side: 'team',
          preview: {
            status: 'available',
            record: {
              text_content: '看看 https://jiwo.cc/share/video/v-9',
              content_payload: {
                voice: {},
                media_refs: [
                  { file_type: 1, render_role: 2, dynamic_photo: { role: 'cover' }, file_name: 'live.heic' },
                  { file_type: 3, render_role: 4, dynamic_photo: { role: 'motion' }, file_name: 'live.mov' },
                ],
              },
            },
          },
        },
      ],
    }))

    const list = await f.service.execute('team.app.conversations', { side: 'team' }) as { items: TeamConversation[] }
    const byId = new Map(list.items.map(item => [item.title + ':' + item.unreadCount + ':' + (item.preview?.eventKind ?? item.preview?.status ?? ''), item]))
    expect(byId.size).toBeGreaterThan(0)

    const [policyConv, worldConv, protectedConv, emptyConv, richConv] = list.items
    expect(formatTeamConversationPreview(policyConv!)).toEqual({ text: '撤回规则已更新为“限时2分钟”', isMuted: true })
    expect(formatTeamConversationPreview(worldConv!)).toEqual({ text: '[世界动态] 新品上线公告', isMuted: false })
    expect(worldConv?.updatedAt).toBe(3000)
    expect(formatTeamConversationPreview(protectedConv!)).toEqual({ text: ARKME_PROTECTED_MESSAGE_PREVIEW, isMuted: true })
    expect(protectedConv?.preview?.summary).not.toContain('绝密')
    expect(formatTeamConversationPreview(emptyConv!)).toEqual({ text: '', isMuted: true })
    expect(emptyConv?.latestPreviewState).toBe('confirmed_empty')
    expect(formatTeamConversationPreview(richConv!)).toEqual({ text: '[图片] 看看 [视频]', isMuted: false })
  })

  it('prioritizes workroomReport, strips Markdown/AI links, and accurately formats media markers in Arko preview store', () => {
    expect(formatArkoWorkroomReportPreview({ title: '周度进展汇报' })).toBe('[报告] 周度进展汇报')
    expect(formatContentBlocksMediaMarker([
      { kind: 'image', renderRole: 1 },
      { kind: 'video', renderRole: 4 },
    ])).toBe('[图片]')

    const store = new ArkmeArkoConversationPreviewStore()
    store.activateUser(42)

    // workroomReport overrides content text
    const req1 = store.beginHistoryRequest(42)!
    store.setLatestFromHistory(req1, [{
      messageId: 1,
      role: 'assistant',
      text: '普通回复文本不应该盖过报告卡',
      createdAtMillis: 1000,
      workroomReport: { title: '季度研究报告' },
    } as never])
    expect(store.getSnapshot().latestPreview).toBe('[报告] 季度研究报告')

    // Markdown + AI video link + invisible char normalization
    const req2 = store.beginHistoryRequest(42)!
    store.setLatestFromHistory(req2, [{
      messageId: 2,
      role: 'assistant',
      text: '# 成果\n\u200B查看 https://jiwo.cc/share/video/ai-1',
      createdAtMillis: 2000,
    } as never])
    expect(store.getSnapshot().latestPreview).toBe('成果 查看 [视频]')
  })
})

describe('Realtime event refresh loop & frame decoder robustness', () => {
  it('decodes t=24 public_directory join with actor_user_id=0 and t=28 safe metadata while rejecting content leaks', () => {
    expect(decodeArkmeMemberJoinedDataLine(`data: ${JSON.stringify({
      t: 24,
      event_uid: 'join-pd-1',
      chat_session_uid: 'group-pd',
      actor_user_id: 0,
      member_user_id: 42,
      join_at: 1000,
      event_at: 1005,
      join_source: 'public_directory',
    })}`)).toEqual({
      eventUid: 'join-pd-1',
      chatSessionUid: 'group-pd',
      joinAtMillis: 1000,
      eventAtMillis: 1005,
    })

    // Non-public-directory still rejects actor_user_id=0
    expect(decodeArkmeMemberJoinedDataLine(`data: ${JSON.stringify({
      t: 24,
      event_uid: 'join-bad',
      chat_session_uid: 'group-pd',
      actor_user_id: 0,
      member_user_id: 42,
      join_at: 1000,
      event_at: 1005,
      join_source: 'invite',
    })}`)).toBeUndefined()

    // t=28 allows safe forward-compat metadata (source_client_id / schema_version / version)
    expect(decodeArkmeTeamNotificationDataLine(`data: ${JSON.stringify({
      t: 28,
      event_uid: 'rp-hint-1',
      kind: 'chat.recall-policy.changed',
      chat_session_uid: 'chat-1',
      revision: 3,
      event_at: 9000,
      source_client_id: 0,
      schema_version: 2,
    })}`)).toEqual({
      eventUid: 'rp-hint-1',
      eventAtMillis: 9000,
      receiptOnly: false,
      change: { kind: 'chat.recall-policy.changed', groupUid: 'chat-1' },
    })

    // Rejects forbidden content/identity fields
    for (const forbidden of [{ body: 'secret' }, { summary: 'secret' }, { nickname: 'Alice' }, { preview: 'x' }]) {
      expect(decodeArkmeTeamNotificationDataLine(`data: ${JSON.stringify({
        t: 28,
        event_uid: 'rp-leak',
        kind: 'team.recall-policy.changed',
        conversation_uid: 'tc-1',
        revision: 3,
        event_at: 9000,
        ...forbidden,
      })}`)).toBeUndefined()
    }

    // t=20 MessageReedited (change_kind=3) with Group AI Polish V2 source_client_id=0 decodes cleanly
    expect(decodeArkmeChatTimelineChangedDataLine(`data: ${JSON.stringify({
      t: 20,
      event_uid: 'polish-1',
      chat_session_uid: 'group-1',
      rel_uid: 'rel-88',
      change_kind: 3,
      change_version: 2,
      actor_user_id: 42,
      latest_seq: 20,
      event_at: 8888,
      source_client_id: 0,
    })}`)).toMatchObject({
      eventUid: 'polish-1',
      chatSessionUid: 'group-1',
      relationUid: 'rel-88',
      changeKind: 'reedited',
      changeVersion: 2,
      actorUserId: 42,
      latestSequence: 20,
      eventAtMillis: 8888,
    })
  })

  it('schedules preview refresh on chat.recall-policy.changed, MessageReedited (edited), and message recall/delete', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const runtime = new ServiceRuntime(testConfig, sessions, { async uniqueCode() { return 'secret' } } as StateStore)
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const service = new ChatRealtimeService(runtime, source, { chatTimelineItems: vi.fn(async () => []) })
    const schedule = vi.spyOn(service, 'scheduleChatSessionProjection').mockImplementation(() => {})
    const emitted: Array<{ type: string }> = []
    service.subscribeChatRealtime(event => { emitted.push(event) })

    // 1) chat.recall-policy.changed refreshes sidebar preview without reloading timeline
    service.handleChatRealtimeNotice({
      cause: 'team-invalidation',
      state: { revision: 1, connected: true, connectionGeneration: 1 },
      connectionUserId: 42,
      teamEventAtMillis: 7777,
      teamChange: { kind: 'chat.recall-policy.changed', groupUid: 'chat-rp' },
    })
    await vi.waitFor(() => {
      expect(schedule).toHaveBeenCalledWith('chat-rp', 0, undefined, false, true, 0, 7777)
    })

    // 2) MessageReedited (Group AI Polish V2) refreshes preview snapshot
    schedule.mockClear()
    service.handleChatRealtimeNotice({
      cause: 'chat-hint',
      state: { revision: 2, connected: true, connectionGeneration: 1 },
      connectionUserId: 42,
      timelineChanged: {
        eventUid: 'polish-edit-1',
        chatSessionUid: 'group-ai',
        relationUid: 'rel-5',
        changeKind: 'reedited',
        changeVersion: 2,
        actorUserId: 42,
        relationTerminal: false,
        latestSequence: 15,
        eventAtMillis: 8888,
      },
    })
    await vi.waitFor(() => {
      expect(schedule).toHaveBeenCalledWith('group-ai', 15, undefined, false, true, 0, 8888)
    })

    // 2b) Message deleted/recalled refreshes preview snapshot
    schedule.mockClear()
    service.handleChatRealtimeNotice({
      cause: 'chat-hint',
      state: { revision: 3, connected: true, connectionGeneration: 1 },
      connectionUserId: 42,
      timelineChanged: {
        eventUid: 'recall-del-1',
        chatSessionUid: 'direct-del',
        relationUid: 'rel-9',
        changeKind: 'deleted',
        changeVersion: 1,
        actorUserId: 42,
        relationTerminal: true,
        latestSequence: 19,
        eventAtMillis: 9001,
      },
    })
    await vi.waitFor(() => {
      expect(schedule).toHaveBeenCalledWith('direct-del', 19, undefined, false, true, 0, 9001)
    })

    // 3) team.recall-policy.changed emits team-invalidated event
    service.handleChatRealtimeNotice({
      cause: 'team-invalidation',
      state: { revision: 3, connected: true, connectionGeneration: 1 },
      connectionUserId: 42,
      teamEventAtMillis: 9999,
      teamChange: { kind: 'team.recall-policy.changed', conversationUid: 'team-conv-1' },
    })
    await vi.waitFor(() => {
      expect(emitted.some(e => e.type === 'team-invalidated')).toBe(true)
    })

    service.dispose()
  })
})

describe('R1 client closure regressions (privacy lock, confirmed_empty, scan_exhausted, /chats/list privacy_state)', () => {
  function memoryStorage(): Storage {
    const entries = new Map<string, string>()
    return {
      get length() { return entries.size },
      clear() { entries.clear() },
      getItem(key: string) { return entries.get(key) ?? null },
      key(index: number) { return [...entries.keys()][index] ?? null },
      removeItem(key: string) { entries.delete(key) },
      setItem(key: string, value: string) { entries.set(key, value) },
    }
  }

  it('[R1-002 / R1-004] propagates privacyLocked across Host policy refresh, Browser store, navigation cache, sidebar, and blocks /chats/list & arkme_sources_list leakage', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      requests.push({ path: url.pathname, body })
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [
              {
                session: { chat_session_uid: 'normal-chat', session_kind: 1, last_seq: 5, last_active_at: 2000 },
                private_counterpart: { user_id: 99, display_name_snapshot: '普通联系人' },
                current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, update_at: 1000 },
                unread_snapshot: { unread_count: 2, session_last_seq: 5, read_seq: 3 },
                latest_preview_state: 'has_preview',
                latest_preview: { relation: { seq: 5, attach_at: 2000 }, record: { status: 1, payload: { text_content: '普通消息' } } },
              },
              {
                session: { chat_session_uid: 'locked-chat', session_kind: 1, last_seq: 9, last_active_at: 3000 },
                private_counterpart: { user_id: 100, display_name_snapshot: '隐私联系人' },
                current_policy: { user_id: 42, pin_state: 1, privacy_state: 2, mute_state: 1, notify_state: 1, update_at: 3000 },
                unread_snapshot: { unread_count: 4, session_last_seq: 9, read_seq: 5 },
                latest_preview_state: 'has_preview',
                latest_preview: { relation: { seq: 9, attach_at: 3000 }, record: { status: 1, payload: { text_content: '隐私明文' } } },
                world_subscription_alert: { preview_text: '隐私世界动态', published_at: 3100, unread_count: 1 },
              },
            ],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [] } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(testConfig, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })

    // 1) /api/v1/chats/list must explicitly request privacy_state: 1
    const listed = await sourceService.listSources('root', { firstPaint: true })
    expect(requests.find(r => r.path === '/api/v1/chats/list')?.body).toMatchObject({ privacy_state: 1 })
    const normalRow = listed.items.find(item => item.displayName === '普通联系人')!
    const lockedRow = listed.items.find(item => item.displayName === '隐私联系人')!
    expect(normalRow.privacyLocked).toBe(false)
    expect(normalRow.latestPreview).toBe('普通消息')
    expect(lockedRow.privacyLocked).toBe(true)
    expect(lockedRow.latestPreview).toBeUndefined()
    expect(lockedRow.latestPreviewState).toBeUndefined()
    expect(lockedRow.worldSubscriptionAlertAtMillis).toBeUndefined()

    // 2) arkme_sources_list and arkme_unread_conversations never expose privacyLocked rows (remote & local_first)
    const ports = {
      listSources: vi.fn(async (_dir: 'root' | 'send_to_self', opts?: { localFirst?: boolean }) => ({
        directory: 'root' as const,
        items: listed.items,
        hasMore: false,
        ...(opts?.localFirst ? {
          projection: {
            revision: 1,
            phase: 'complete' as const,
            cachedAtMillis: 1000,
            bots: [],
            visibility: listed.items.map(item => ({ entryKind: 'source' as const, entryRef: item.sourceRef, hidden: false })),
          },
        } : {}),
      })),
    }
    const listTool = listSourcesToolModule.create(ports as never)
    const remoteOut = await listTool.execute({ directory: 'root', limit: 30 }, { signal: new AbortController().signal } as never)
    expect(String(remoteOut)).toContain('普通联系人')
    expect(String(remoteOut)).not.toContain('隐私联系人')
    expect(String(remoteOut)).not.toContain('隐私明文')

    const localOut = await listTool.execute({ directory: 'root', limit: 30, local_first: true }, { signal: new AbortController().signal } as never)
    expect(String(localOut)).toContain('普通联系人')
    expect(String(localOut)).not.toContain('隐私联系人')
    expect(String(localOut)).not.toContain(lockedRow.sourceRef)

    const unreadTool = unreadConversationsToolModule.create(ports as never)
    const unreadOut = await unreadTool.execute({ limit: 30 }, { signal: new AbortController().signal } as never)
    expect(String(unreadOut)).toContain('普通联系人')
    expect(String(unreadOut)).not.toContain('隐私联系人')

    // 3) Policy / activity retention never leaks plaintext when privacyLocked wins
    const withSecret: ArkmeSourceItem = {
      sourceRef: 'ref-priv',
      sourceKey: 'key-priv',
      kind: 'group_chat',
      displayName: '秘密群',
      activeAtMillis: 4000,
      unreadCount: 3,
      hasUnreadMention: true,
      latestSequence: 12,
      latestPreview: '绝密内容',
      latestPreviewState: 'has_preview',
      latestActivityAtMillis: 4000,
      latestActivityKind: 'record',
      worldSubscriptionAlertAtMillis: 4100,
      worldSubscriptionAlertUnreadCount: 1,
      privacyLocked: false,
      chatPolicyUpdatedAtMillis: 1000,
    }
    const tightened = retainNewerArkmeChatPolicy(withSecret, {
      ...withSecret,
      privacyLocked: true,
      chatPolicyUpdatedAtMillis: 2000,
    })
    expect(tightened.privacyLocked).toBe(true)
    expect(tightened.latestPreview).toBeUndefined()
    expect(tightened.latestPreviewState).toBeUndefined()
    expect(tightened.latestActivityAtMillis).toBeUndefined()
    expect(tightened.latestActivityKind).toBeUndefined()
    expect(tightened.worldSubscriptionAlertAtMillis).toBeUndefined()
    expect(tightened.hasUnreadMention).toBeUndefined()

    // Delayed unlocked payload with older policy timestamp cannot leak plaintext back
    const delayedUnlocked = retainNewerArkmeChatActivity(
      tightened,
      retainNewerArkmeChatPolicy(tightened, {
        ...withSecret,
        latestSequence: 13,
        latestPreview: '滞后明文',
        privacyLocked: false,
        chatPolicyUpdatedAtMillis: 1500,
      }),
    )
    expect(delayedUnlocked.privacyLocked).toBe(true)
    expect(delayedUnlocked.latestPreview).toBeUndefined()
    expect(delayedUnlocked.latestActivityAtMillis).toBeUndefined()

    // 4) Cross-device policy tightening & unlocking E2E: ConversationDirectoryService -> ArkmeChatDirectoryStore -> navigation-cache -> sidebar
    let currentPrivacyState: 1 | 2 = 1
    let currentPolicyVersion = 1000
    let remotePreviewText = '跨设备前明文'
    const emittedPages: ArkmeSourceList[] = []
    const dirRuntime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 42 }),
      accountScopedSession: async () => ({ userId: 42 }),
      authenticatedChatPost: vi.fn(async (_path: string, body: { chat_session_uids: string[] }) => ({
        items: body.chat_session_uids.map(uid => ({
          session: { chat_session_uid: uid },
          current_policy: {
            user_id: 42,
            pin_state: 1,
            privacy_state: currentPrivacyState,
            mute_state: 1,
            notify_state: 1,
            update_at: currentPolicyVersion,
          },
        })),
      })),
      stateStore: {
        readDirectoryCache: async () => undefined,
        writeDirectoryCache: async () => undefined,
      },
    }
    const dirSource = {
      listSources: vi.fn(async () => ({
        directory: 'root' as const,
        hasMore: false,
        items: [
          currentPrivacyState === 2
            ? {
                sourceRef: 'ref-e2e',
                sourceKey: 'key-e2e',
                kind: 'private_chat' as const,
                displayName: '好友',
                activeAtMillis: 2000,
                unreadCount: 1,
                latestSequence: 10,
                isPinned: false,
                privacyLocked: true,
                chatPolicyUpdatedAtMillis: currentPolicyVersion,
              }
            : {
                sourceRef: 'ref-e2e',
                sourceKey: 'key-e2e',
                kind: 'private_chat' as const,
                displayName: '好友',
                activeAtMillis: 2000,
                unreadCount: 1,
                latestSequence: 10,
                latestPreview: remotePreviewText,
                latestPreviewState: 'has_preview' as const,
                latestActivityAtMillis: 2000,
                latestActivityKind: 'record' as const,
                worldSubscriptionAlertAtMillis: 2050,
                worldSubscriptionAlertUnreadCount: 1,
                isPinned: false,
                privacyLocked: false,
                chatPolicyUpdatedAtMillis: currentPolicyVersion,
              },
        ],
      })),
      chatDirectorySourceKey: vi.fn(async (_uid: number, sessionUid: string) => `key-${sessionUid}`),
      openSourceRef: vi.fn(async () => ({ userId: 42 })),
      hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
    }
    const dirPrefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const browserStore = new ArkmeChatDirectoryStore()
    const directory = new ConversationDirectoryService(
      dirRuntime as unknown as ServiceRuntime,
      dirSource as unknown as SourceService,
      dirPrefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      page => {
        emittedPages.push(page)
        browserStore.applyHostPage(page)
      },
    )

    await directory.read()
    await directory.settled()
    expect(browserStore.getSnapshot().sources[0]).toMatchObject({
      privacyLocked: false,
      latestPreview: '跨设备前明文',
      worldSubscriptionAlertAtMillis: 2050,
    })

    // Cross-device privacy lock tightening (privacy_state: 2, update_at: 5000)
    currentPrivacyState = 2
    currentPolicyVersion = 5000
    await directory.invalidate({
      eventUid: 'ev-lock',
      userId: 42,
      chatSessionUid: 'e2e',
      policyUpdateAtMillis: 5000,
    })
    await vi.waitFor(() => {
      expect(browserStore.getSnapshot().sources[0]?.privacyLocked).toBe(true)
    })
    const lockedBrowserRow = browserStore.getSnapshot().sources[0]!
    expect(lockedBrowserRow.latestPreview).toBeUndefined()
    expect(lockedBrowserRow.latestPreviewState).toBeUndefined()
    expect(lockedBrowserRow.latestActivityAtMillis).toBeUndefined()
    expect(lockedBrowserRow.worldSubscriptionAlertAtMillis).toBeUndefined()
    expect(arkmeRootChatPreviewParts({ ...lockedBrowserRow, latestPreview: '意外残留', hasUnreadMention: true })).toEqual({
      mentionPrefix: '',
      preview: '',
    })

    // Browser stale/sparse upsert while locked must not resurrect plaintext
    browserStore.upsert({
      ...lockedBrowserRow,
      latestPreview: '滞后明文',
      latestSequence: 11,
      chatPolicyUpdatedAtMillis: 4000,
      privacyLocked: false,
    }, lockedBrowserRow.sourceKey)
    expect(browserStore.getSnapshot().sources[0]?.privacyLocked).toBe(true)
    expect(browserStore.getSnapshot().sources[0]?.latestPreview).toBeUndefined()

    // Navigation cache strips plaintext on both write and read when privacyLocked === true
    const storage = memoryStorage()
    writeNavigationCache({
      version: 1,
      userId: 42,
      directory: 'root',
      updatedAtMillis: 5001,
      sources: { root: [{ ...lockedBrowserRow, latestPreview: '不应落盘的明文', worldSubscriptionAlertAtMillis: 9999 }] },
    }, storage)
    const rawCached = storage.getItem('dsh-arkme:navigation:v1:user:42') ?? ''
    expect(rawCached).not.toContain('不应落盘的明文')
    const restoredNav = readNavigationCache(42, storage)?.sources.root?.[0]
    expect(restoredNav?.privacyLocked).toBe(true)
    expect(restoredNav?.chatPolicyUpdatedAtMillis).toBe(5000)
    expect(restoredNav?.latestPreview).toBeUndefined()
    expect(restoredNav?.worldSubscriptionAlertAtMillis).toBeUndefined()

    // Cross-device unlock (privacy_state: 1, update_at: 6000) restores preview via authoritative rescan
    currentPrivacyState = 1
    currentPolicyVersion = 6000
    remotePreviewText = '解锁后恢复的预览'
    await directory.invalidate({
      eventUid: 'ev-unlock',
      userId: 42,
      chatSessionUid: 'e2e',
      policyUpdateAtMillis: 6000,
    })
    await vi.waitFor(() => {
      expect(browserStore.getSnapshot().sources[0]?.privacyLocked).toBe(false)
      expect(browserStore.getSnapshot().sources[0]?.latestPreview).toBe('解锁后恢复的预览')
    }, { timeout: 3_000 })
    directory.reset()
    runtime.dispose()
  })

  it('[R1-003] preserves independent activity & world alert alongside confirmed_empty and switches back to has_preview on new messages', async () => {
    const previousMsg: ArkmeSourceItem = {
      sourceRef: 'ref-ce',
      sourceKey: 'key-ce',
      kind: 'group_chat',
      displayName: '协作群',
      activeAtMillis: 1000,
      unreadCount: 0,
      latestSequence: 10,
      latestPreview: '已被删除的旧消息',
      latestPreviewState: 'has_preview',
    }

    // 1) confirmed_empty + member_joined in Host mergeDirectorySource & Browser ArkmeChatDirectoryStore
    const emptyWithJoin: ArkmeSourceItem = {
      sourceRef: 'ref-ce',
      sourceKey: 'key-ce',
      kind: 'group_chat',
      displayName: '协作群',
      activeAtMillis: 2000,
      unreadCount: 0,
      latestSequence: 10,
      latestPreview: '张三 邀请 李四 加入群聊',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 2000,
      latestActivityKind: 'member_joined',
      latestPreviewUnavailable: false,
    }
    const mergedHostJoin = mergeDirectorySource(previousMsg, emptyWithJoin)
    expect(mergedHostJoin).toMatchObject({
      latestPreview: '张三 邀请 李四 加入群聊',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 2000,
      latestActivityKind: 'member_joined',
      latestPreviewUnavailable: false,
    })

    const store = new ArkmeChatDirectoryStore()
    store.publish([previousMsg])
    store.upsert(emptyWithJoin, emptyWithJoin.sourceKey)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestPreview: '张三 邀请 李四 加入群聊',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 2000,
      latestActivityKind: 'member_joined',
    })

    // 2) confirmed_empty + recall_policy
    const emptyWithRecallPolicy: ArkmeSourceItem = {
      ...previousMsg,
      activeAtMillis: 2500,
      latestPreview: '撤回规则已更新为“限时2分钟”',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 2500,
      latestActivityKind: 'recall_policy',
      latestPreviewUnavailable: false,
    }
    expect(mergeDirectorySource(previousMsg, emptyWithRecallPolicy)).toMatchObject({
      latestPreview: '撤回规则已更新为“限时2分钟”',
      latestPreviewState: 'confirmed_empty',
      latestActivityKind: 'recall_policy',
    })
    store.upsert(emptyWithRecallPolicy, emptyWithRecallPolicy.sourceKey)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestPreview: '撤回规则已更新为“限时2分钟”',
      latestPreviewState: 'confirmed_empty',
      latestActivityKind: 'recall_policy',
    })

    // 3) confirmed_empty + world_subscription_alert on direct chat
    const privatePrev: ArkmeSourceItem = {
      sourceRef: 'ref-ce-dm',
      sourceKey: 'key-ce-dm',
      kind: 'private_chat',
      displayName: '作者',
      activeAtMillis: 1000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreview: '已清空旧私聊消息',
      latestPreviewState: 'has_preview',
    }
    const emptyWithWorldAlert: ArkmeSourceItem = {
      sourceRef: 'ref-ce-dm',
      sourceKey: 'key-ce-dm',
      kind: 'private_chat',
      displayName: '作者',
      activeAtMillis: 3000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreview: '[世界动态] 发布了新文章',
      latestPreviewState: 'confirmed_empty',
      worldSubscriptionAlertAtMillis: 3000,
      worldSubscriptionAlertUnreadCount: 2,
      latestPreviewUnavailable: false,
    }
    expect(mergeDirectorySource(privatePrev, emptyWithWorldAlert)).toMatchObject({
      latestPreview: '[世界动态] 发布了新文章',
      latestPreviewState: 'confirmed_empty',
      worldSubscriptionAlertAtMillis: 3000,
      worldSubscriptionAlertUnreadCount: 2,
    })
    store.publish([privatePrev])
    store.upsert(emptyWithWorldAlert, emptyWithWorldAlert.sourceKey)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestPreview: '[世界动态] 发布了新文章',
      latestPreviewState: 'confirmed_empty',
      worldSubscriptionAlertAtMillis: 3000,
      worldSubscriptionAlertUnreadCount: 2,
    })

    // 4) Pure confirmed_empty still clears stale message cache without resurrecting previous preview
    const pureEmpty: ArkmeSourceItem = {
      sourceRef: 'ref-ce-dm',
      sourceKey: 'key-ce-dm',
      kind: 'private_chat',
      displayName: '作者',
      activeAtMillis: 3000,
      unreadCount: 0,
      latestSequence: 5,
      latestPreviewState: 'confirmed_empty',
      latestPreviewUnavailable: false,
    }
    const hostPureEmpty = mergeDirectorySource(privatePrev, pureEmpty)
    expect(hostPureEmpty.latestPreview).toBeUndefined()
    expect(hostPureEmpty.worldSubscriptionAlertAtMillis).toBeUndefined()
    expect(hostPureEmpty.latestPreviewState).toBe('confirmed_empty')
    store.upsert(pureEmpty, pureEmpty.sourceKey)
    expect(store.getSnapshot().sources[0]?.latestPreview).toBeUndefined()
    expect(store.getSnapshot().sources[0]?.latestPreviewState).toBe('confirmed_empty')

    // 5) New realtime message transitions latestPreviewState from confirmed_empty -> has_preview
    //    (both via sparse delta and via optimistic upsert carrying previous confirmed_empty)
    const realtimeNewMsg: ArkmeSourceItem = {
      sourceRef: 'ref-ce-dm',
      sourceKey: 'key-ce-dm',
      kind: 'private_chat',
      displayName: '作者',
      activeAtMillis: 4000,
      unreadCount: 1,
      latestSequence: 6,
      latestPreview: '新来的消息',
    }
    expect(mergeDirectorySource(hostPureEmpty, realtimeNewMsg)).toMatchObject({
      latestPreview: '新来的消息',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    })
    store.upsert({ ...store.getSnapshot().sources[0]!, latestSequence: 6, activeAtMillis: 4000, latestPreview: '刚发出的新消息' }, 'key-ce-dm')
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestPreview: '刚发出的新消息',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    })

    // Delayed older confirmed_empty cannot overwrite newer message's has_preview state
    const delayedStaleEmpty: ArkmeSourceItem = {
      ...pureEmpty,
      latestSequence: 5,
      latestPreviewState: 'confirmed_empty',
    }
    expect(mergeDirectorySource(store.getSnapshot().sources[0]!, delayedStaleEmpty)).toMatchObject({
      latestSequence: 6,
      latestPreview: '刚发出的新消息',
      latestPreviewState: 'has_preview',
    })
    store.upsert(delayedStaleEmpty, delayedStaleEmpty.sourceKey)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestSequence: 6,
      latestPreview: '刚发出的新消息',
      latestPreviewState: 'has_preview',
    })

    // SourceService.chatSourceFromBundle switches confirmed_empty to has_preview when a new timeline item arrives
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const runtime = new ServiceRuntime(testConfig, sessions, { async uniqueCode() { return 'secret' } } as StateStore)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const fromRealtime = await sourceService.chatSourceFromBundle(
      {
        session: { chat_session_uid: 'dm-1', session_kind: 1, last_seq: 6, last_active_at: 4000 },
        unread_snapshot: { session_last_seq: 6, unread_count: 1 },
      },
      { userId: 42, accessToken: 'access', refreshToken: 'refresh' },
      hostPureEmpty,
      [{
        itemUid: 'msg-6',
        sequence: 6,
        title: '',
        textContent: '实时推送的新消息',
        senderName: '作者',
        isMe: false,
        status: 1,
        sendAtMillis: 4000,
        contentBlocks: [],
      }],
    )
    expect(fromRealtime).toMatchObject({
      latestPreview: '实时推送的新消息',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    })
    runtime.dispose()
  })

  it('[R1-006] recovers scan_exhausted group preview from the latest displayable item in the authoritative latest window while rejecting older pages, confirmed_empty, and privacyLocked', async () => {
    let serverRow: ArkmeSourceItem = {
      sourceRef: 'ref-big-group',
      sourceKey: 'key-big-group',
      kind: 'group_chat',
      displayName: '千人大群',
      activeAtMillis: 5000,
      unreadCount: 0,
      latestSequence: 100,
      latestPreviewState: 'scan_exhausted',
      latestPreviewUnavailable: true,
    }
    const runtime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 42 }),
      accountScopedSession: async () => ({ userId: 42 }),
      authenticatedChatPost: vi.fn(async () => ({ items: [] })),
      stateStore: {
        readDirectoryCache: async () => undefined,
        writeDirectoryCache: async () => undefined,
      },
    }
    const sourceMock = {
      listSources: vi.fn(async () => ({ directory: 'root' as const, items: [serverRow], hasMore: false })),
      chatDirectorySourceKey: vi.fn(async () => 'key-big-group'),
      openSourceRef: vi.fn(async () => ({ userId: 42 })),
      hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
    }
    const prefsMock = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async () => ({ items: [] })),
    }
    const directory = new ConversationDirectoryService(
      runtime as unknown as ServiceRuntime,
      sourceMock as unknown as SourceService,
      prefsMock as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      () => {},
    )

    await directory.read()
    await directory.settled()
    const current = (await directory.read()).items[0]!
    expect(current.latestPreview).toBeUndefined()

    const latestWindowMeta = (newerHasMore: boolean, complete = true) => ({
      protocolVersion: 2 as const,
      events: [],
      sources: [{ source: 'messages' as const, status: 'ready' as const, itemCount: 3 }],
      complete,
      windowTokens: ['tok-1'],
      olderHasMore: true,
      newerHasMore,
      hasMore: true,
    })

    // 1) Older page (newerHasMore: true) must NOT recover preview
    directory.rememberTimelinePreview(42, {
      source: current,
      unified: latestWindowMeta(true, true),
      items: [{
        itemUid: 'old-50',
        sequence: 50,
        title: '',
        textContent: '历史页旧消息',
        senderName: '甲',
        isMe: false,
        status: 1,
        sendAtMillis: 4500,
      }],
      hasMore: true,
    })
    expect((await directory.read()).items[0]?.latestPreview).toBeUndefined()

    // 2) Stale local incomplete cache must NOT recover an earlier sequence for scan_exhausted
    directory.rememberTimelinePreview(42, {
      source: current,
      cache: { origin: 'local', persistence: 'committed', stale: true },
      unified: latestWindowMeta(false, false),
      items: [{
        itemUid: 'stale-90',
        sequence: 90,
        title: '',
        textContent: '过期本地缓存消息',
        senderName: '甲',
        isMe: false,
        status: 1,
        sendAtMillis: 4800,
      }],
      hasMore: false,
    })
    expect((await directory.read()).items[0]?.latestPreview).toBeUndefined()

    // 3a) Authoritative latest window where tail seq 98..100 are missing/unavailable (status 2/3)
    //     recovers from seq 97 (the latest displayable item)
    directory.rememberTimelinePreview(42, {
      source: current,
      cache: { origin: 'network', persistence: 'committed', stale: false },
      unified: latestWindowMeta(false, true),
      items: [
        { itemUid: 'm-95', sequence: 95, title: '', textContent: '更早的可展示消息', senderName: '甲', isMe: false, status: 1, sendAtMillis: 4900 },
        { itemUid: 'm-97', sequence: 97, title: '', textContent: '最后一条可展示消息', senderName: '乙', isMe: false, status: 1, sendAtMillis: 4950 },
        { itemUid: 'm-98', sequence: 98, title: '', textContent: '已删消息', senderName: '丙', isMe: false, status: 2, sendAtMillis: 4960 },
        { itemUid: 'm-99', sequence: 99, title: '', textContent: '暂不可用', senderName: '丁', isMe: false, status: 3, sendAtMillis: 4970 },
        { itemUid: 'm-100', sequence: 100, title: '', textContent: '已删尾消息', senderName: '戊', isMe: false, status: 2, sendAtMillis: 4980 },
      ],
      hasMore: true,
    })
    expect((await directory.read()).items[0]).toMatchObject({
      latestPreview: '最后一条可展示消息',
      latestPreviewUnavailable: false,
      latestPreviewState: 'has_preview',
    })

    // 3b) [R2-006] When the latest displayable item in scan_exhausted fallback (or exact tail) is
    //     status === 4 (protected), it MUST render "已隐藏" rather than skipping to earlier plaintext
    //     and MUST NEVER parse its textContent or conversationPreview.
    serverRow = {
      ...serverRow,
      latestSequence: 103,
      latestPreviewState: 'scan_exhausted',
      latestPreviewUnavailable: true,
    }
    await directory.read(true)
    await directory.settled()
    const protectedFallbackCurrent = (await directory.read()).items[0]!
    directory.rememberTimelinePreview(42, {
      source: protectedFallbackCurrent,
      cache: { origin: 'network', persistence: 'committed', stale: false },
      unified: latestWindowMeta(false, true),
      items: [
        { itemUid: 'm-101', sequence: 101, title: '', textContent: '更早的普通正文', senderName: '甲', isMe: false, status: 1, sendAtMillis: 5010 },
        { itemUid: 'm-102', sequence: 102, title: '绝密标题', textContent: '受保护绝密正文', conversationPreview: '受保护绝密摘要', senderName: '乙', isMe: false, status: 4, sendAtMillis: 5020 },
        { itemUid: 'm-103', sequence: 103, title: '', textContent: '已删尾消息', senderName: '丙', isMe: false, status: 2, sendAtMillis: 5030 },
      ],
      hasMore: true,
    })
    expect((await directory.read()).items[0]).toMatchObject({
      latestPreview: ARKME_PROTECTED_MESSAGE_PREVIEW,
      latestPreviewUnavailable: false,
      latestPreviewState: 'has_preview',
    })

    // Exact match on latestSequence with status === 4 also renders "已隐藏" without parsing plaintext
    serverRow = {
      ...serverRow,
      latestSequence: 104,
      latestPreviewState: 'scan_exhausted',
      latestPreviewUnavailable: true,
    }
    await directory.read(true)
    await directory.settled()
    const protectedExactCurrent = (await directory.read()).items[0]!
    directory.rememberTimelinePreview(42, {
      source: protectedExactCurrent,
      cache: { origin: 'network', persistence: 'committed', stale: false },
      unified: latestWindowMeta(false, true),
      items: [
        { itemUid: 'm-101', sequence: 101, title: '', textContent: '更早的普通正文', senderName: '甲', isMe: false, status: 1, sendAtMillis: 5010 },
        { itemUid: 'm-104', sequence: 104, title: '', textContent: '绝密精确尾正文', conversationPreview: '绝密精确尾摘要', senderName: '丁', isMe: false, status: 4, sendAtMillis: 5040 },
      ],
      hasMore: true,
    })
    expect((await directory.read()).items[0]).toMatchObject({
      latestPreview: ARKME_PROTECTED_MESSAGE_PREVIEW,
      latestPreviewUnavailable: false,
      latestPreviewState: 'has_preview',
    })

    // 4) confirmed_empty strictly refuses recovery even from latest window
    serverRow = {
      ...serverRow,
      latestSequence: 105,
      latestPreviewState: 'confirmed_empty',
      latestPreviewUnavailable: false,
    }
    await directory.read(true)
    await directory.settled()
    const emptyCurrent = (await directory.read()).items[0]!
    directory.rememberTimelinePreview(42, {
      source: emptyCurrent,
      unified: latestWindowMeta(false, true),
      items: [{
        itemUid: 'm-105',
        sequence: 105,
        title: '',
        textContent: '不应恢复的空会话消息',
        senderName: '甲',
        isMe: false,
        status: 1,
        sendAtMillis: 5100,
      }],
      hasMore: false,
    })
    expect((await directory.read()).items[0]?.latestPreview).toBeUndefined()
    expect((await directory.read()).items[0]?.latestPreviewState).toBe('confirmed_empty')

    // 5) privacyLocked strictly refuses recovery even when scan_exhausted
    serverRow = {
      ...serverRow,
      latestSequence: 106,
      latestPreviewState: 'scan_exhausted',
      latestPreviewUnavailable: true,
      privacyLocked: true,
      chatPolicyUpdatedAtMillis: 9000,
    }
    await directory.read(true)
    await directory.settled()
    const lockedCurrent = (await directory.read()).items[0]!
    directory.rememberTimelinePreview(42, {
      source: lockedCurrent,
      unified: latestWindowMeta(false, true),
      items: [{
        itemUid: 'm-106',
        sequence: 106,
        title: '',
        textContent: '隐私会话严禁恢复',
        senderName: '甲',
        isMe: false,
        status: 1,
        sendAtMillis: 5200,
      }],
      hasMore: false,
    })
    expect((await directory.read()).items[0]?.latestPreview).toBeUndefined()
    expect((await directory.read()).items[0]?.privacyLocked).toBe(true)

    directory.reset()
  })

  it('[R3-003 + R2-003 + R2-004] bypasses 30s SourceService cache on unverified local_first fallback, verifies absent chats via /chats/display-snapshots (evicting locked while preserving drifted), and invalidates SourceService cache', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r3-003-privacy-closure-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let chatAPrivacyState: 1 | 2 = 1
    let chatAPolicyUpdatedAt = 1000
    let chatAPreview = '绝密内容'
    let omitDriftedDFromList = false
    let failDisplaySnapshots = false
    let holdScanVisibilityGate: { promise: Promise<void>; resolve: () => void } | undefined
    const listRequests: Array<Record<string, unknown>> = []
    const displaySnapshotRequests: Array<string[]> = []

    const makeServerChatItems = () => [
      {
        session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 10, last_active_at: 2000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 101, display_name_snapshot: '绝密联系人A' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: chatAPrivacyState, mute_state: 1, notify_state: 1, status: 1, update_at: chatAPolicyUpdatedAt },
        unread_snapshot: { unread_count: 2, session_last_seq: 10, read_seq: 8 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 10, attach_at: 2000 }, record: { status: 1, payload: { text_content: chatAPreview } } },
      },
      {
        session: { chat_session_uid: 'chat-b', session_kind: 1, status: 1, last_seq: 6, last_active_at: 1500 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 102, display_name_snapshot: '普通联系人B' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 1000 },
        unread_snapshot: { unread_count: 1, session_last_seq: 6, read_seq: 5 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 6, attach_at: 1500 }, record: { status: 1, payload: { text_content: '公开消息' } } },
      },
      {
        session: { chat_session_uid: 'chat-d', session_kind: 1, status: 1, last_seq: 8, last_active_at: 3000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 104, display_name_snapshot: '置顶漂移联系人D' },
        current_policy: { user_id: 42, pin_state: omitDriftedDFromList ? 2 : 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: omitDriftedDFromList ? 6000 : 1000 },
        unread_snapshot: { unread_count: 1, session_last_seq: 8, read_seq: 7 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 8, attach_at: 3000 }, record: { status: 1, payload: { text_content: '漂移正常消息' } } },
      },
    ]

    const extraServerChats = new Map<string, ReturnType<typeof makeServerChatItems>[number]>()

    const buildFetch = (): typeof fetch => vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (url.pathname === '/api/v1/chats/list') {
        listRequests.push(body)
        const allItems = makeServerChatItems()
        const filtered = (body.privacy_state === 1
          ? allItems.filter(item => item.current_policy.privacy_state === 1)
          : allItems).filter(item => !(omitDriftedDFromList && item.session.chat_session_uid === 'chat-d'))
        return new Response(JSON.stringify({ code: 200, data: { items: filtered, has_more: false } }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        const uids = Array.isArray(body.chat_session_uids) ? body.chat_session_uids.map(String) : []
        displaySnapshotRequests.push(uids)
        if (failDisplaySnapshots) {
          return new Response(JSON.stringify({ code: 500, msg: 'snapshot unavailable' }), { status: 503 })
        }
        const byUid = new Map([
          ...makeServerChatItems().map(item => [item.session.chat_session_uid, item] as const),
          ...extraServerChats.entries(),
        ])
        const items = uids.flatMap(uid => {
          const matched = byUid.get(uid)
          if (!matched) return []
          // Mirror real /api/v1/chats/display-snapshots contract: latest_preview is omitted.
          const { latest_preview: _lp, latest_preview_state: _lps, ...snapshotBundle } = matched
          return [snapshotBundle]
        })
        return new Response(JSON.stringify({ code: 200, data: { items } }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        const uid = String(body.chat_session_uid ?? '').trim()
        const byUid = new Map([
          ...makeServerChatItems().map(item => [item.session.chat_session_uid, item] as const),
          ...extraServerChats.entries(),
        ])
        const matched = byUid.get(uid)
        if (!matched) {
          return new Response(JSON.stringify({ code: 2001, message: 'session not found' }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 200, data: matched }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, buildFetch())
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    let holdVisibilityUidFilter = ''
    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => {
        if (holdScanVisibilityGate !== undefined && (holdVisibilityUidFilter === '' || !refs.includes(holdVisibilityUidFilter))) {
          const gate = holdScanVisibilityGate
          holdScanVisibilityGate = undefined
          await gate.promise
        }
        return { items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) }
      }),
    }
    const browserStore = new ArkmeChatDirectoryStore()
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      page => { browserStore.applyHostPage(page) },
    )
    const ports = {
      listSources: vi.fn(async (dir: 'root' | 'send_to_self', opts?: { limit?: number; cursor?: string; signal?: AbortSignal; refresh?: boolean; localFirst?: boolean }) => (
        opts?.localFirst === true
          ? await directory.read(opts.refresh === true, opts.signal)
          : await sourceService.listSources(dir, opts)
      )),
    }
    const listTool = listSourcesToolModule.create(ports as never)
    const unreadTool = unreadConversationsToolModule.create(ports as never)

    try {
      // 1) Initial sync + warm up SourceService 30s 'full' (limit=30) cache in the SAME process!
      await directory.read()
      await directory.settled()
      const warmedFullList = await sourceService.listSources('root', { limit: 30 })
      expect(warmedFullList.items.map(item => item.displayName).sort()).toEqual(['普通联系人B', '绝密联系人A', '置顶漂移联系人D'])
      const chatAKey = warmedFullList.items.find(item => item.displayName === '绝密联系人A')!.sourceKey!
      const chatDKey = warmedFullList.items.find(item => item.displayName === '置顶漂移联系人D')!.sourceKey!

      // 2) Same-process offline/reconnect scenario (SourceService NOT recreated, 30s list cache STILL valid!):
      //    Another device locks chat A (privacy_state=2), while chat D drifts out of paginated /chats/list
      //    due to pinning. Trigger an in-flight reconnect scan (phase !== 'complete').
      chatAPrivacyState = 2
      chatAPolicyUpdatedAt = 5000
      omitDriftedDFromList = true
      let releaseScan!: () => void
      holdScanVisibilityGate = { promise: new Promise<void>(resolve => { releaseScan = resolve }), resolve: () => releaseScan() }
      listRequests.length = 0
      displaySnapshotRequests.length = 0

      // Start reconnect scan (paused at visibility gate so directory phase is 'loading'/'syncing', NOT 'complete').
      const reconnectRead = await directory.read(true)
      expect(reconnectRead.projection?.phase).not.toBe('complete')

      // 3) [R3-003] Calling arkme_sources_list(local_first: true, limit: 30) while phase !== 'complete'
      //    MUST pass refresh: true to bypass the still-warm 30s SourceService 'full' cache AND transport cache,
      //    so locked chat A ("绝密内容") is NEVER leaked!
      ports.listSources.mockClear()
      const fallbackOut = String(await listTool.execute({ directory: 'root', limit: 30, local_first: true }, { signal: new AbortController().signal } as never))
      expect(fallbackOut).toContain('普通联系人B')
      expect(fallbackOut).not.toContain('绝密联系人A')
      expect(fallbackOut).not.toContain('绝密内容')
      expect(ports.listSources).toHaveBeenCalledWith('root', expect.objectContaining({ localFirst: true }))
      expect(ports.listSources).toHaveBeenCalledWith('root', expect.objectContaining({ localFirst: false, refresh: true }))

      // 4) While the authoritative scan is in flight, a real signed live arrival C arrives via sessions-delta.
      const chatCBundle = {
        session: { chat_session_uid: 'chat-c', session_kind: 1, status: 1, last_seq: 1, last_active_at: 9000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 103, display_name_snapshot: '实时新会话C' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 9000 },
        unread_snapshot: { unread_count: 1, session_last_seq: 1, read_seq: 0 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 1, attach_at: 9000 }, record: { status: 1, payload: { text_content: '并发新到达消息' } } },
      }
      extraServerChats.set('chat-c', chatCBundle)
      const chatC = await sourceService.chatSourceFromBundle(
        chatCBundle,
        { userId: 42, accessToken: 'access', refreshToken: 'refresh' },
        undefined,
        [],
        { previewSnapshot: true },
      )
      holdVisibilityUidFilter = chatC.sourceRef
      await directory.accept({
        type: 'sessions-delta',
        revision: 20,
        updates: [{ sourceKey: chatC.sourceKey!, source: chatC, timelineItems: [] }],
      })

      // Also warm an unrelated 30s cache bucket (limit=50) right before scan completes to verify invalidation.
      const invalidateSpy = vi.spyOn(sourceService, 'invalidateSourceListCache')

      // 5) Complete the authoritative full scan:
      //    - Absent chats [chat-a, chat-d, chat-c] are verified via /api/v1/chats/display-snapshots:
      //      * chat-a (privacy_state: 2) -> evicted from directory, SQLite, Browser store, and SourceService.chatSourceCache
      //      * chat-d (privacy_state: 1, pin_state: 2) -> preserved & updated (no false deletion on pagination drift!)
      //      * chat-c (privacy_state: 1) -> preserved
      //    - SourceService root list cache (30s first/full) is invalidated on completion!
      releaseScan()
      await directory.settled()

      expect(listRequests.every(req => req.privacy_state === 1)).toBe(true)
      expect(displaySnapshotRequests.some(uids => uids.includes('chat-a') && uids.includes('chat-d'))).toBe(true)
      expect(invalidateSpy).toHaveBeenCalledWith(42, 'root', { preservePrivacyEpoch: true })
      expect(sourceService.cachedChatSource(42, 'chat-a')).toBeUndefined()

      const postScan = await directory.read()
      expect(postScan.projection?.phase).toBe('complete')
      expect(postScan.items.map(item => item.displayName).sort()).toEqual(['实时新会话C', '普通联系人B', '置顶漂移联系人D'])
      expect(postScan.items.find(item => item.sourceKey === chatDKey)).toMatchObject({
        isPinned: true,
        privacyLocked: false,
        latestPreview: '漂移正常消息',
      })
      expect(postScan.items.some(item => item.sourceKey === chatAKey)).toBe(false)
      expect(postScan.projection?.removedSourceKeys).toContain(chatAKey)

      const diskAfterScan = await localDb.readDirectoryCache(42)
      expect(diskAfterScan?.items.map(item => item.displayName).sort()).toEqual(['实时新会话C', '普通联系人B', '置顶漂移联系人D'])
      expect(JSON.stringify(diskAfterScan)).not.toContain('绝密内容')
      expect(JSON.stringify(diskAfterScan)).not.toContain('绝密联系人A')
      expect(browserStore.getSnapshot().sources.map(item => item.displayName).sort()).toEqual(['实时新会话C', '普通联系人B', '置顶漂移联系人D'])

      // Non-refresh unread tool call also misses the invalidated 30s cache and never leaks chat A.
      const unreadOut = String(await unreadTool.execute({ limit: 30 }, { signal: new AbortController().signal } as never))
      expect(unreadOut).toContain('普通联系人B')
      expect(unreadOut).not.toContain('绝密联系人A')
      expect(unreadOut).not.toContain('绝密内容')

      // Verified complete directory serves arkme_sources_list(local_first: true) directly from local cache.
      ports.listSources.mockClear()
      const warmLocalOut = String(await listTool.execute({ directory: 'root', limit: 30, local_first: true }, { signal: new AbortController().signal } as never))
      expect(warmLocalOut).toContain('普通联系人B')
      expect(warmLocalOut).toContain('置顶漂移联系人D')
      expect(warmLocalOut).toContain('实时新会话C')
      expect(warmLocalOut).not.toContain('绝密联系人A')
      expect(ports.listSources).toHaveBeenCalledTimes(1)

      // 6) [R2-004] When /api/v1/chats/display-snapshots fails during full scan:
      //    - Neither deletes absent chats (chat-d / chat-c) nor marks phase === 'complete'
      //    - arkme_sources_list(local_first: true) stays on refresh: true live fallback (never trusts unverified cache)
      failDisplaySnapshots = true
      await directory.read(true)
      await directory.settled()
      const degraded = await directory.read()
      expect(degraded.projection?.phase).toBe('failed')
      expect(degraded.items.map(item => item.displayName).sort()).toEqual(['实时新会话C', '普通联系人B', '置顶漂移联系人D'])
      ports.listSources.mockClear()
      const degradedToolOut = String(await listTool.execute({ directory: 'root', limit: 30, local_first: true }, { signal: new AbortController().signal } as never))
      expect(degradedToolOut).not.toContain('绝密联系人A')
      expect(ports.listSources).toHaveBeenCalledWith('root', expect.objectContaining({ localFirst: false, refresh: true }))

      // 7) Cross-device privacy policy invalidation immediately invalidates SourceService root list cache,
      //    and subsequent unlock restores chat A cleanly.
      failDisplaySnapshots = false
      omitDriftedDFromList = false
      chatAPrivacyState = 1
      chatAPolicyUpdatedAt = 9500
      chatAPreview = '解锁后新消息'
      invalidateSpy.mockClear()
      await directory.invalidate({
        eventUid: 'ev-cross-device-privacy',
        userId: 42,
        chatSessionUid: 'chat-a',
        policyUpdateAtMillis: 9500,
      })
      expect(invalidateSpy).toHaveBeenCalledWith(42, 'root')
      await vi.waitFor(async () => {
        const unlocked = await directory.read()
        expect(unlocked.projection?.phase).toBe('complete')
        expect(unlocked.items.find(item => item.sourceKey === chatAKey)).toMatchObject({
          displayName: '绝密联系人A',
          privacyLocked: false,
          latestPreview: '解锁后新消息',
        })
      }, { timeout: 2500 })
      const unlocked = await directory.read()
      expect(unlocked.projection?.removedSourceKeys).not.toContain(chatAKey)
      expect(browserStore.getSnapshot().sources.some(item => item.sourceKey === chatAKey)).toBe(true)
    } finally {
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Backend R4-003] full directory scan and privacy policy change prune orphaned SourceService.chatSourceCache entries not held in ConversationDirectoryService.sources', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r4-003-orphan-cache-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let orphanPrivacyState: 1 | 2 = 1
    let omitOrphanFromDisplaySnapshots = false
    let displaySnapshotsCalls = 0

    const makeChats = () => ({
      'chat-visible': {
        session: { chat_session_uid: 'chat-visible', session_kind: 1, status: 1, last_seq: 5, last_active_at: 2000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 201, display_name_snapshot: '公开联系人' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
        unread_snapshot: { unread_count: 0, session_last_seq: 5, read_seq: 5 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 5, attach_at: 2000 }, record: { status: 1, payload: { text_content: '公开消息' } } },
      },
      'chat-orphan': {
        session: { chat_session_uid: 'chat-orphan', session_kind: 1, status: 1, last_seq: 8, last_active_at: 3000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 202, display_name_snapshot: '孤立私聊联系人' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: orphanPrivacyState, mute_state: 1, notify_state: 1, status: 1, update_at: orphanPrivacyState === 2 ? 9000 : 3000 },
        unread_snapshot: { unread_count: 1, session_last_seq: 8, read_seq: 7 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 8, attach_at: 3000 }, record: { status: 1, payload: { text_content: '孤立缓存绝密消息' } } },
      },
    })

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const chats = makeChats()
      if (url.pathname === '/api/v1/chats/list') {
        const items = Object.values(chats).filter(item => item.current_policy.privacy_state === 1)
        return new Response(JSON.stringify({ code: 200, data: { items, has_more: false } }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        displaySnapshotsCalls += 1
        const uids = Array.isArray(body.chat_session_uids) ? body.chat_session_uids.map(String) : []
        const items = uids.flatMap(uid => {
          if (uid === 'chat-orphan' && omitOrphanFromDisplaySnapshots) return []
          const matched = chats[uid as keyof typeof chats]
          if (!matched) return []
          const { latest_preview: _lp, latest_preview_state: _lps, ...snapshotBundle } = matched
          return [snapshotBundle]
        })
        return new Response(JSON.stringify({ code: 200, data: { items } }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      () => undefined,
    )

    try {
      // 1) Populate SourceService.chatSourceCache via ordinary listSources BEFORE ConversationDirectoryService ever scans,
      //    so chat-orphan lives in chatSourceCache (with plaintext preview) without being in directory.sources.
      const preLockList = await sourceService.listSources('root', { limit: 30, firstPaint: true })
      expect(preLockList.items.map(item => item.displayName).sort()).toEqual(['公开联系人', '孤立私聊联系人'])
      expect(sourceService.cachedChatSource(42, 'chat-orphan')?.latestPreview).toBe('孤立缓存绝密消息')

      // Confirm chatSourcesBySessionUids hits cache before lock (0 network calls to display-snapshots).
      const cachedHit = await sourceService.chatSourcesBySessionUids(['chat-orphan'])
      expect(cachedHit.get('chat-orphan')?.latestPreview).toBe('孤立缓存绝密消息')
      expect(displaySnapshotsCalls).toBe(0)

      // 2) Lock chat-orphan on server, then run ConversationDirectoryService full scan (chat-orphan is NOT in directory.sources).
      orphanPrivacyState = 2
      await directory.read()
      await directory.settled()

      // Full scan MUST prune orphaned chat-orphan from SourceService.chatSourceCache while keeping confirmed chat-visible!
      expect(sourceService.cachedChatSource(42, 'chat-orphan')).toBeUndefined()
      expect(sourceService.cachedChatSource(42, 'chat-visible')?.latestPreview).toBe('公开消息')

      // 3) Calling chatSourcesBySessionUids(['chat-orphan']) now MUST miss cache, query server, and NEVER expose old preview!
      const recheckedLocked = await sourceService.chatSourcesBySessionUids(['chat-orphan'])
      expect(displaySnapshotsCalls).toBe(1)
      expect(recheckedLocked.get('chat-orphan')?.privacyLocked).toBe(true)
      expect(recheckedLocked.get('chat-orphan')?.latestPreview).toBeUndefined()

      // 4) If chat-orphan is also pruned on privacy policy invalidation and server omits it, chatSourcesBySessionUids returns empty.
      omitOrphanFromDisplaySnapshots = true
      await directory.accept({ type: 'chat-policy-invalidated', revision: 5 })
      await directory.settled()
      expect(sourceService.cachedChatSource(42, 'chat-orphan')).toBeUndefined()
      const recheckedDeleted = await sourceService.chatSourcesBySessionUids(['chat-orphan'])
      expect(displaySnapshotsCalls).toBe(2)
      expect(recheckedDeleted.get('chat-orphan')).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Clients R3-003] prevents ChatRealtimeService from establishing a partial notification baseline when absent-chat verification fails, then suppresses historical events after recovery', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r3-003-notification-baseline-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let failAbsentVerification = true
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [{
              session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 10, last_active_at: 2000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 101, display_name_snapshot: '联系人A' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 10, read_seq: 10 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 10, attach_at: 2000 }, record: { status: 1, payload: { text_content: 'A消息' } } },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        const uids = Array.isArray(body.chat_session_uids) ? body.chat_session_uids.map(String) : []
        if (failAbsentVerification && uids.includes('chat-b')) {
          return new Response(JSON.stringify({ code: 500, message: 'temporary outage' }), { status: 503 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: uids.filter(uid => uid === 'chat-b').map(() => ({
              session: { chat_session_uid: 'chat-b', session_kind: 1, status: 1, last_seq: 20, last_active_at: 4000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 102, display_name_snapshot: '漂移联系人B' },
              current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 4000 },
              unread_snapshot: { unread_count: 1, session_last_seq: 20, read_seq: 19 },
            })),
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            session: { chat_session_uid: 'chat-b', session_kind: 1, status: 1, last_seq: 20, last_active_at: 4000 },
            current_member: { status: 1 },
            private_counterpart: { user_id: 102, display_name_snapshot: '漂移联系人B' },
            current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 4000 },
            unread_snapshot: { unread_count: 1, session_last_seq: 20, read_seq: 19 },
            latest_preview_state: 'has_preview',
            latest_preview: { relation: { seq: 20, attach_at: 4000 }, record: { status: 1, payload: { text_content: '历史消息20' } } },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chat/timeline/tail') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: [
              { relation: { rel_uid: 'rel-20', record_uid: 'rec-20', seq: 20, sender_user_id: 102, attach_at: 4000 }, record: { status: 1, payload: { record_uid: 'rec-20', text_content: '历史消息20' } } },
              { relation: { rel_uid: 'rel-21', record_uid: 'rec-21', seq: 21, sender_user_id: 102, attach_at: 5000 }, record: { status: 1, payload: { record_uid: 'rec-21', text_content: '全新消息21' } } },
            ],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const seededB = await sourceService.chatSourceFromBundle({
      session: { chat_session_uid: 'chat-b', session_kind: 1, status: 1, last_seq: 20, last_active_at: 4000 },
      current_member: { status: 1 },
      private_counterpart: { user_id: 102, display_name_snapshot: '漂移联系人B' },
      current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 4000 },
      unread_snapshot: { unread_count: 1, session_last_seq: 20, read_seq: 19 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 20, attach_at: 4000 }, record: { status: 1, payload: { text_content: '历史消息20' } } },
    }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, undefined, [], { previewSnapshot: true })
    await localDb.writeDirectoryCache(42, {
      directory: 'root',
      items: [seededB],
      hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
    })

    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      () => undefined,
    )
    const dispatchedNotifications: Array<{ idempotencyKey: string; body: string }> = []
    const realtime = new ChatRealtimeService(runtime, sourceService, {
      async chatTimelineItems() {
        return [
          { itemUid: 'rec-20', sequence: 20, senderName: '漂移联系人B', isMe: false, status: 1, sendAtMillis: 4000, title: '', textContent: '历史消息20' },
          { itemUid: 'rec-21', sequence: 21, senderName: '漂移联系人B', isMe: false, status: 1, sendAtMillis: 5000, title: '', textContent: '全新消息21' },
        ]
      },
    }, {
      async showNotification(input) {
        dispatchedNotifications.push({ idempotencyKey: input.idempotencyKey, body: input.presentation.body })
        return { outcome: 'delivered', fallbackToBrowser: false }
      },
      async applyBadgeSummary() { return true },
      async resetBadgeCount() { return true },
    })
    // Same wiring as ArkmeService (src/arkme-service.ts:1153)
    realtime.directoryBaseline = async () => await directory.complete()
    const internals = realtime as unknown as {
      chatRealtime: { state(): { revision: number; connected: boolean; connectionGeneration: number } }
      reconcileChatConnectionBaseline(generation: number, userId: number): Promise<void>
      notificationBaselineGeneration: number
      notificationBaselineSequences: Map<string, number>
    }
    vi.spyOn(internals.chatRealtime, 'state').mockReturnValue({ revision: 1, connected: true, connectionGeneration: 1 })

    try {
      // 1) Initial reconnect reconcile fails absent verification for chat-b.
      //    Must NOT mark notificationBaselineGeneration or leak historical seq=20 as a new notification!
      await internals.reconcileChatConnectionBaseline(1, 42)
      await directory.settled()
      expect(internals.notificationBaselineGeneration).toBe(0)
      expect((await directory.read()).projection?.phase).toBe('failed')

      const now = Date.now()
      realtime.scheduleChatSessionProjection('chat-b', 20, {
        connectionGeneration: 1,
        attempts: 0,
        receivedAtMillis: now,
        hint: { eventUid: 'ev-hist-20', chatSessionUid: 'chat-b', relationUid: 'rel-20', latestSequence: 20, senderUserId: 102, eventAtMillis: now },
      })
      realtime.scheduleChatSessionProjection('chat-b', 21, {
        connectionGeneration: 1,
        attempts: 0,
        receivedAtMillis: now,
        hint: { eventUid: 'ev-new-21', chatSessionUid: 'chat-b', relationUid: 'rel-21', latestSequence: 21, senderUserId: 102, eventAtMillis: now },
      })
      await new Promise(resolve => setTimeout(resolve, 120))
      expect(dispatchedNotifications).toEqual([])

      // 2) Once absent verification recovers on retry, baseline records chat-b -> seq 20:
      //    historical seq 20 is suppressed while genuinely new seq 21 is delivered!
      failAbsentVerification = false
      await vi.waitFor(() => {
        expect(internals.notificationBaselineGeneration).toBe(1)
        expect(internals.notificationBaselineSequences.get('chat-b')).toBe(20)
        expect(dispatchedNotifications).toEqual([{ idempotencyKey: 'ev-new-21', body: '全新消息21' }])
      }, { timeout: 3000 })
      expect((await directory.read()).projection?.phase).toBe('complete')
    } finally {
      realtime.dispose()
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Clients R3-004] real SourceService + ConversationDirectoryService replaces recalled/protected previews via /chats/detail and strips unverified plaintext when /chats/detail fails', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r3-004-real-detail-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let detailMode: 'recalled' | 'protected' | 'fail' = 'recalled'
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [{
              session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 3, last_active_at: 2000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 101, display_name_snapshot: '首页联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 3, read_seq: 3 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 3, attach_at: 2000 }, record: { status: 1, payload: { text_content: '首页消息' } } },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: [{
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 6000 },
              unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        expect(body.chat_session_uid).toBe('chat-drift')
        if (detailMode === 'fail') {
          return new Response(JSON.stringify({ code: 500, message: 'detail unavailable' }), { status: 503 })
        }
        const base = {
          session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
          current_member: { status: 1 },
          private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
          current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 6000 },
          unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
        }
        if (detailMode === 'recalled') {
          return new Response(JSON.stringify({
            code: 200,
            data: {
              ...base,
              latest_preview_state: 'confirmed_empty',
              latest_activity: { kind: 3, activity_at: 6500, activity_uid: 'act-recall', message_recalled: { actor_user_id: 105 } },
            },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            ...base,
            latest_preview_state: 'has_preview',
            latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 4 } },
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const seededDrift = await sourceService.chatSourceFromBundle({
      session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
      current_member: { status: 1 },
      private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
      current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
      unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 1, payload: { text_content: '已撤回的旧明文' } } },
    }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, undefined, [], { previewSnapshot: true })
    await localDb.writeDirectoryCache(42, {
      directory: 'root',
      items: [seededDrift],
      hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
    })

    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      () => undefined,
    )

    try {
      // 1) Recalled via real SourceService.chatSourceFromBundle
      detailMode = 'recalled'
      await directory.read()
      await directory.settled()
      const afterRecall = await directory.read()
      expect(afterRecall.projection?.phase).toBe('complete')
      expect(afterRecall.items.find(item => item.displayName === '漂移联系人')?.latestPreview).toBe('对方撤回了一条消息')
      expect(sourceService.cachedChatSource(42, 'chat-drift')?.latestPreview).toBe('对方撤回了一条消息')
      expect(JSON.stringify(afterRecall)).not.toContain('已撤回的旧明文')

      // 2) Protected ("已隐藏") via real SourceService.chatSourceFromBundle
      detailMode = 'protected'
      await directory.read(true)
      await directory.settled()
      const afterProtect = await directory.read()
      expect(afterProtect.projection?.phase).toBe('complete')
      expect(afterProtect.items.find(item => item.displayName === '漂移联系人')?.latestPreview).toBe(ARKME_PROTECTED_MESSAGE_PREVIEW)
      expect(sourceService.cachedChatSource(42, 'chat-drift')?.latestPreview).toBe(ARKME_PROTECTED_MESSAGE_PREVIEW)

      // 3) Transient /chats/detail failure clears unverified preview & blocks complete()
      detailMode = 'fail'
      await expect(directory.complete()).rejects.toMatchObject({ code: 'directory-absent-verification-failed' })
      await directory.settled()
      const afterFail = await directory.read()
      expect(afterFail.projection?.phase).toBe('failed')
      const clearedRow = afterFail.items.find(item => item.displayName === '漂移联系人')
      expect(clearedRow).toBeDefined()
      expect(clearedRow?.latestPreview).toBeUndefined()
      expect(clearedRow?.latestPreviewState).toBeUndefined()
      expect(clearedRow?.previewClearedUnverified).toBe(true)
      expect(sourceService.cachedChatSource(42, 'chat-drift')).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Clients R4-002] end-to-end Host directory-update -> ArkmeChatDirectoryStore clears unverified plaintext without reviving activity or faking confirmed_empty, persists to SQLite, and recovers on retry', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r4-002-e2e-store-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let failDetail = true
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [{
              session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 3, last_active_at: 2000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 101, display_name_snapshot: '首页联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 3, read_seq: 3 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 3, attach_at: 2000 }, record: { status: 1, payload: { text_content: '首页消息' } } },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: [{
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 6000 },
              unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        if (failDetail) {
          return new Response(JSON.stringify({ code: 500, message: 'detail temporary failure' }), { status: 500 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
            current_member: { status: 1 },
            private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
            current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 6000 },
            unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            latest_preview_state: 'has_preview',
            latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 4 } },
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [], users: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const seededDrift = await sourceService.chatSourceFromBundle({
      session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
      current_member: { status: 1 },
      private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
      current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
      unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 1, payload: { text_content: '未核验旧明文' } } },
      latest_activity: { kind: 2, activity_uid: 'rec-9', activity_at: 5000 },
      world_subscription_alert: { record_uid: 'w-1', preview_text: '世界旧提醒', published_at: 5500, unread_count: 1 },
    }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, undefined, [], { previewSnapshot: true })
    await localDb.writeDirectoryCache(42, {
      directory: 'root',
      items: [seededDrift],
      hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
    })

    // Wire real client ArkmeChatDirectoryStore directly to Host ConversationDirectoryService directory-update emissions.
    const clientStore = new ArkmeChatDirectoryStore()
    clientStore.activateAccount('test:42')
    const deliveries: Promise<void>[] = []
    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      page => { deliveries.push(clientStore.receiveHostPage(page)) },
    )

    try {
      // 1) Initial cached load populates client store with plaintext + activity + world alert.
      const initialPage = await directory.read()
      await clientStore.receiveHostPage(initialPage)
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')?.latestPreview).toBe('[世界动态] 世界旧提醒')

      // 2) Wait for scan where drifted /detail fails transiently; Host emits directory-update -> clientStore.receiveHostPage.
      await directory.settled()
      await Promise.all(deliveries)

      const clientRowAfterFail = clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')
      expect(clientRowAfterFail).toBeDefined()
      expect(clientRowAfterFail?.previewClearedUnverified).toBe(true)
      expect(clientRowAfterFail?.latestPreview).toBeUndefined()
      expect(clientRowAfterFail?.latestPreviewState).toBeUndefined()
      expect(clientRowAfterFail?.latestActivityAtMillis).toBeUndefined()
      expect(clientRowAfterFail?.worldSubscriptionAlertAtMillis).toBeUndefined()
      expect(JSON.stringify(clientStore.getSnapshot())).not.toContain('未核验旧明文')
      expect(JSON.stringify(clientStore.getSnapshot())).not.toContain('世界旧提醒')

      // Persisted SQLite cache also reflects the unverified-cleared state without old plaintext.
      const persisted = await localDb.readDirectoryCache(42)
      const persistedDrift = persisted?.items.find(item => item.displayName === '漂移联系人')
      expect(persistedDrift?.previewClearedUnverified).toBe(true)
      expect(persistedDrift?.latestPreview).toBeUndefined()
      expect(persistedDrift?.latestPreviewState).toBeUndefined()

      // 3) Retry succeeds -> Host verifies /detail ("已隐藏") -> client store restores authoritative preview and clears flag.
      failDetail = false
      await directory.read(true)
      await directory.settled()
      await Promise.all(deliveries)

      const clientRowAfterRecover = clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')
      expect(clientRowAfterRecover?.latestPreview).toBe(ARKME_PROTECTED_MESSAGE_PREVIEW)
      expect(clientRowAfterRecover?.latestPreviewState).toBe('has_preview')
      expect(clientRowAfterRecover?.previewClearedUnverified).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Clients R4-003] real SourceService + ConversationDirectoryService prevents slow /chats/detail from overwriting concurrent same-sequence live recall or protected update in both directory owner and chatSourceCache', async () => {
    for (const mode of ['recalled', 'protected'] as const) {
      const tempDir = await mkdtemp(join(tmpdir(), `arkme-r4-003-real-${mode}-`))
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {},
        async delete() {},
      }
      let releaseSlowDetail!: (response: Response) => void
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/v1/chats/list') {
          return new Response(JSON.stringify({
            code: 200,
            data: {
              has_more: false,
              items: [{
                session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 3, last_active_at: 2000 },
                current_member: { status: 1 },
                private_counterpart: { user_id: 101, display_name_snapshot: '首页联系人' },
                current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
                unread_snapshot: { unread_count: 0, session_last_seq: 3, read_seq: 3 },
                latest_preview_state: 'has_preview',
                latest_preview: { relation: { seq: 3, attach_at: 2000 }, record: { status: 1, payload: { text_content: '首页消息' } } },
              }],
            },
          }), { status: 200 })
        }
        if (url.pathname === '/api/v1/chats/display-snapshots') {
          return new Response(JSON.stringify({
            code: 200,
            data: {
              items: [{
                session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
                current_member: { status: 1 },
                private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
                current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
                unread_snapshot: { unread_count: 0, session_last_seq: 9, read_seq: 9 },
              }],
            },
          }), { status: 200 })
        }
        if (url.pathname === '/api/v1/chats/detail') {
          return await new Promise<Response>(resolve => { releaseSlowDetail = resolve })
        }
        return new Response(JSON.stringify({ code: 200, data: { items: [], users: [] } }), { status: 200 })
      }) as typeof fetch

      const operational = new ArkmeStateStore(tempDir)
      const localDb = new ArkmeLocalDatabase(tempDir, operational)
      const stateStore = {
        uniqueCode: () => operational.uniqueCode(),
        readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
        writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
      } as unknown as StateStore
      const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
      const sourceService = new SourceService(runtime, new ProfileService(runtime), {
        async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
        recordItem() { return undefined },
      })
      const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
      const seededDrift = await sourceService.chatSourceFromBundle({
        session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
        current_member: { status: 1 },
        private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
        current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
        unread_snapshot: { unread_count: 0, session_last_seq: 9, read_seq: 9 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 1, payload: { text_content: '旧可读明文' } } },
        latest_activity: { kind: 2, activity_uid: 'rec-9', activity_at: 5000 },
      }, session, undefined, [], { previewSnapshot: true })
      await localDb.writeDirectoryCache(42, {
        directory: 'root',
        items: [seededDrift],
        hasMore: false,
        projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
      })

      const prefs = {
        queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
        query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
      }
      const directory = new ConversationDirectoryService(
        runtime,
        sourceService,
        prefs as never,
        vi.fn(async () => ({ items: [] })),
        vi.fn(async () => undefined),
        () => undefined,
      )

      try {
        // t0: scan starts and issues /api/v1/chats/detail for drifted chat-drift.
        await directory.read()
        await vi.waitFor(() => { expect(releaseSlowDetail).toBeTypeOf('function') })

        // t1: live same-sequence recall or protected update commits while /chats/detail is in flight.
        const liveBundle = mode === 'recalled'
          ? {
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 6000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 9, read_seq: 9 },
              latest_preview_state: 'confirmed_empty',
              latest_activity: { kind: 3, activity_at: 6000, activity_uid: 'recall-9', message_recalled: { sender_user_id: 105 } },
            }
          : {
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 9, read_seq: 9 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 4 } },
            }
        const liveSource = await sourceService.chatSourceFromBundle(liveBundle, session, seededDrift, [], { previewSnapshot: true })
        await directory.accept({
          type: 'sessions-delta',
          revision: 9,
          updates: [{ sourceKey: liveSource.sourceKey!, source: liveSource, timelineItems: [] }],
        })

        // t2: slow /chats/detail resolves with pre-t1 readable plaintext at the same sequence 9.
        releaseSlowDetail(new Response(JSON.stringify({
          code: 200,
          data: {
            session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
            current_member: { status: 1 },
            private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
            current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
            unread_snapshot: { unread_count: 0, session_last_seq: 9, read_seq: 9 },
            latest_preview_state: 'has_preview',
            latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 1, payload: { text_content: '旧可读明文' } } },
            latest_activity: { kind: 2, activity_uid: 'rec-9', activity_at: 5000 },
          },
        }), { status: 200 }))
        await directory.settled()

        const expectedPreview = mode === 'recalled' ? '对方撤回了一条消息' : ARKME_PROTECTED_MESSAGE_PREVIEW
        const after = await directory.read()
        expect(after.projection?.phase).toBe('complete')
        const dirRow = after.items.find(item => item.displayName === '漂移联系人')
        expect(dirRow?.latestPreview).toBe(expectedPreview)
        expect(sourceService.cachedChatSource(42, 'chat-drift')?.latestPreview).toBe(expectedPreview)
        expect(JSON.stringify(after)).not.toContain('旧可读明文')
        expect(JSON.stringify(sourceService.cachedChatSource(42, 'chat-drift'))).not.toContain('旧可读明文')
      } finally {
        directory.dispose()
        runtime.dispose()
        localDb.close()
        await rm(tempDir, { recursive: true, force: true })
      }
    }
  })

  it('[Clients R5-003] end-to-end Host ConversationDirectoryService -> SourceService -> Client ArkmeChatDirectoryStore allows authoritative /chats/detail without concurrent live mutation to roll back recalled activity to earlier normal message', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r5-003-rollback-e2e-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [{
              session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 3, last_active_at: 2000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 101, display_name_snapshot: '首页联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 3, read_seq: 3 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 3, attach_at: 2000 }, record: { status: 1, payload: { text_content: '首页消息' } } },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: [{
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 4000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5500 },
              unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        // Server deleted the latest recalled message and legally re-selected an earlier surviving normal message (activity_at 4000 < cached 6000).
        return new Response(JSON.stringify({
          code: 200,
          data: {
            session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 4000 },
            current_member: { status: 1 },
            private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
            current_policy: { user_id: 42, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5500 },
            unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            latest_preview_state: 'has_preview',
            latest_preview: { relation: { seq: 8, attach_at: 4000 }, record: { status: 1, payload: { text_content: '更早的普通消息' } } },
            latest_activity: { kind: 2, activity_uid: 'rec-8', activity_at: 4000 },
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [], users: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const seededRecalled = await sourceService.chatSourceFromBundle({
      session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 6000 },
      current_member: { status: 1 },
      private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
      current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
      unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
      latest_preview_state: 'confirmed_empty',
      latest_activity: { kind: 3, activity_at: 6000, activity_uid: 'recall-9', message_recalled: { sender_user_id: 105 } },
    }, session, undefined, [], { previewSnapshot: true })
    sourceService.setChatSource(42, 'chat-drift', seededRecalled)
    await localDb.writeDirectoryCache(42, {
      directory: 'root',
      items: [seededRecalled],
      hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
    })

    const clientStore = new ArkmeChatDirectoryStore()
    clientStore.activateAccount('test:42')
    const deliveries: Promise<void>[] = []
    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      page => { deliveries.push(clientStore.receiveHostPage(page)) },
    )

    try {
      // 1) Initial cached load populates Client store with the older recall preview at activity_at=6000.
      const initialPage = await directory.read()
      await clientStore.receiveHostPage(initialPage)
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')).toMatchObject({
        latestPreview: '对方撤回了一条消息',
        latestActivityAtMillis: 6000,
        latestActivityKind: 'message_recalled',
        activeAtMillis: 6000,
      })

      // 2) Full scan completes with authoritative /chats/detail (liveMutatedWhileInFlight === false) rolling back to 4000.
      await directory.settled()
      await Promise.all(deliveries)

      const hostRow = (await directory.read()).items.find(item => item.displayName === '漂移联系人')
      const cachedRow = sourceService.cachedChatSource(42, 'chat-drift')
      const clientRow = clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')

      for (const row of [hostRow, cachedRow, clientRow]) {
        expect(row).toMatchObject({
          latestPreview: '更早的普通消息',
          latestPreviewState: 'has_preview',
          latestActivityAtMillis: 4000,
          latestActivityKind: 'record',
          activeAtMillis: 4000,
          isPinned: true,
          unreadCount: 1,
        })
        expect(row?.authoritativePreviewRevision).toBe(1)
        expect(row?.latestPreviewUpdatedAtMillis).toBeUndefined()
      }
      expect(JSON.stringify(clientStore.getSnapshot())).not.toContain('对方撤回了一条消息')

      // 3) Live realtime recall arriving later wins in Client store, and replaying the old rev=1 row cannot undo it!
      clientStore.upsert({
        ...clientRow!,
        latestPreview: '对方撤回了一条消息',
        latestPreviewState: 'confirmed_empty',
        latestActivityAtMillis: 7000,
        latestActivityKind: 'message_recalled',
        activeAtMillis: 7000,
        authoritativePreviewRevision: undefined,
      }, clientRow!.sourceKey)
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')).toMatchObject({
        latestPreview: '对方撤回了一条消息',
        latestActivityAtMillis: 7000,
        authoritativePreviewRevision: 1,
      })
      clientStore.upsert(clientRow!, clientRow!.sourceKey)
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')).toMatchObject({
        latestPreview: '对方撤回了一条消息',
        latestActivityAtMillis: 7000,
        authoritativePreviewRevision: 1,
      })
    } finally {
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('[Backend R6-001 / Clients R5-002] end-to-end ChatRealtimeService + SourceService + ConversationDirectoryService + ArkmeChatDirectoryStore blocks stale realtime projection and unverified sparse updates from resurrecting previewClearedUnverified plaintext', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'arkme-r6-001-r5-002-e2e-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    let releaseRealtimeDisplay!: (response: Response) => void
    let realtimeDisplayCaptured = false
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (url.pathname === '/api/v1/chats/list') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            has_more: false,
            items: [{
              session: { chat_session_uid: 'chat-a', session_kind: 1, status: 1, last_seq: 3, last_active_at: 2000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 101, display_name_snapshot: '首页联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 2000 },
              unread_snapshot: { unread_count: 0, session_last_seq: 3, read_seq: 3 },
              latest_preview_state: 'has_preview',
              latest_preview: { relation: { seq: 3, attach_at: 2000 }, record: { status: 1, payload: { text_content: '首页消息' } } },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/display-snapshots') {
        // First display-snapshots call comes from ChatRealtimeService (holds open across previewClearedUnverified);
        // second comes from ConversationDirectoryService absent verification (resolves immediately).
        if (!realtimeDisplayCaptured && Array.isArray(body.chat_session_uids) && body.chat_session_uids.includes('chat-drift')) {
          realtimeDisplayCaptured = true
          return await new Promise<Response>(resolve => { releaseRealtimeDisplay = resolve })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            items: [{
              session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
              current_member: { status: 1 },
              private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
              current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
              unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/chats/detail') {
        return new Response(JSON.stringify({ code: 500, message: 'detail temporary failure' }), { status: 500 })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [], users: [] } }), { status: 200 })
    }) as typeof fetch

    const operational = new ArkmeStateStore(tempDir)
    const localDb = new ArkmeLocalDatabase(tempDir, operational)
    const stateStore = {
      uniqueCode: () => operational.uniqueCode(),
      readDirectoryCache: (userId: number) => localDb.readDirectoryCache(userId),
      writeDirectoryCache: (userId: number, page: ArkmeSourceList) => localDb.writeDirectoryCache(userId, page),
    } as unknown as StateStore
    const runtime = new ServiceRuntime(testConfig, sessions, stateStore, fetchImpl)
    const sourceService = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem() { return undefined },
    })
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const seededDrift = await sourceService.chatSourceFromBundle({
      session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
      current_member: { status: 1 },
      private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
      current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
      unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 9, attach_at: 5000 }, record: { status: 1, payload: { text_content: '未核验绝密明文' } } },
    }, session, undefined, [], { previewSnapshot: true })
    sourceService.setChatSource(42, 'chat-drift', seededDrift)
    await localDb.writeDirectoryCache(42, {
      directory: 'root',
      items: [seededDrift],
      hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [] },
    })

    const clientStore = new ArkmeChatDirectoryStore()
    clientStore.activateAccount('test:42')
    const deliveries: Promise<void>[] = []
    const prefs = {
      queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const directory = new ConversationDirectoryService(
      runtime,
      sourceService,
      prefs as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      page => { deliveries.push(clientStore.receiveHostPage(page)) },
    )
    const realtime = new ChatRealtimeService(runtime, sourceService, { chatTimelineItems: vi.fn(async () => []) })
    vi.spyOn(realtime, 'refreshAttentionSummary').mockResolvedValue()
    const realtimeDeltas: ArkmeChatClientEvent[] = []
    realtime.subscribeChatRealtime(event => {
      if (event.type === 'sessions-delta') {
        realtimeDeltas.push(event)
        deliveries.push(directory.accept(event))
        for (const update of event.updates) clientStore.upsert(update.source, update.sourceKey)
      }
    })

    try {
      // 1) Start an in-flight realtime projection before directory scan clears unverified preview.
      const staleRealtime = realtime.refreshChatSessionProjectionBatch([[
        'chat-drift',
        { latestSequence: 9, notificationHints: [], refreshTimeline: false },
      ]])
      await vi.waitFor(() => { expect(releaseRealtimeDisplay).toBeTypeOf('function') })

      // 2) Directory scan runs, drifted /chats/detail fails -> previewClearedUnverified + deleteChatSource bumps privacy epoch.
      const initialPage = await directory.read()
      await clientStore.receiveHostPage(initialPage)
      await directory.settled()
      await Promise.all(deliveries)

      expect(sourceService.cachedChatSource(42, 'chat-drift')).toBeUndefined()
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')?.previewClearedUnverified).toBe(true)

      // 3) Now release the pre-clear realtime display-snapshots response.
      releaseRealtimeDisplay(new Response(JSON.stringify({
        code: 200,
        data: {
          items: [{
            session: { chat_session_uid: 'chat-drift', session_kind: 1, status: 1, last_seq: 9, last_active_at: 5000 },
            current_member: { status: 1 },
            private_counterpart: { user_id: 105, display_name_snapshot: '漂移联系人' },
            current_policy: { user_id: 42, pin_state: 1, privacy_state: 1, mute_state: 1, notify_state: 1, status: 1, update_at: 5000 },
            unread_snapshot: { unread_count: 1, session_last_seq: 9, read_seq: 8 },
          }],
        },
      }), { status: 200 }))
      await staleRealtime
      await Promise.all(deliveries)

      // Zero cache writes and zero sessions-delta resurrection!
      expect(realtimeDeltas).toEqual([])
      expect(sourceService.cachedChatSource(42, 'chat-drift')).toBeUndefined()
      const hostAfterRealtime = (await directory.read()).items.find(item => item.displayName === '漂移联系人')
      expect(hostAfterRealtime?.previewClearedUnverified).toBe(true)
      expect(hostAfterRealtime?.latestPreview).toBeUndefined()
      const clientAfterRealtime = clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')
      expect(clientAfterRealtime?.previewClearedUnverified).toBe(true)
      expect(clientAfterRealtime?.latestPreview).toBeUndefined()

      // 4) Even a direct unverified same-sequence sparse sessions-delta cannot clear previewClearedUnverified in Host or Client!
      const sparseStale: ArkmeSourceItem = {
        ...seededDrift,
        latestPreviewState: undefined,
        latestPreviewUpdatedAtMillis: undefined,
        latestPreview: '未核验绝密明文',
      }
      await directory.accept({
        type: 'sessions-delta',
        revision: 30,
        updates: [{ sourceKey: seededDrift.sourceKey!, source: sparseStale, timelineItems: [] }],
      })
      await Promise.all(deliveries)
      clientStore.upsert(sparseStale, seededDrift.sourceKey)

      expect((await directory.read()).items.find(item => item.displayName === '漂移联系人')?.previewClearedUnverified).toBe(true)
      expect((await directory.read()).items.find(item => item.displayName === '漂移联系人')?.latestPreview).toBeUndefined()
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')?.previewClearedUnverified).toBe(true)
      expect(clientStore.getSnapshot().sources.find(item => item.displayName === '漂移联系人')?.latestPreview).toBeUndefined()
      expect(JSON.stringify(clientStore.getSnapshot())).not.toContain('未核验绝密明文')
    } finally {
      realtime.dispose()
      directory.dispose()
      runtime.dispose()
      localDb.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
