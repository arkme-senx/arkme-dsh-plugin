import { describe, expect, it, vi } from 'vitest'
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
import { ArkmeArkoConversationPreviewStore } from '../src/client/arko-conversation-preview-store.js'
import { ChatRealtimeService } from '../src/services/chat-realtime-service.js'
import { ConversationDirectoryService } from '../src/services/conversation-directory-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ServiceRuntime } from '../src/services/service.js'
import { SourceService } from '../src/services/source-service.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import type { StateStore } from '../src/state-store.js'
import type { TeamConversation } from '../src/team-app-contract.js'
import type { ArkmePluginConfig, ArkmeSourceItem } from '../src/types.js'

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
