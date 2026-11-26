import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineArkmeCoreToolModule } from '../../contract/module.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'
import { stableUidForToolCall } from '../../shared/stable-id.js'

export const listFavoriteStickersToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.conversation.favorite-stickers-list.v1', toolName: 'arkme_favorite_stickers_list',
    kind: 'business', phase: 'core', effect: 'read', profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return defineTool({
      name: 'arkme_favorite_stickers_list',
      description: 'List the current Arkme account\'s favorite chat stickers and their account-bound file_asset_uid values.',
      parameters: {}, output: TEXT_OUTPUT,
      async execute(_args, exec) {
        return taggedJSON('Arkme 收藏表情', await ports.favoriteStickers(exec.signal))
      },
    })
  },
})

export const addFavoriteStickerToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.conversation.favorite-sticker-add.v1', toolName: 'arkme_favorite_sticker_add',
    kind: 'business', phase: 'core', effect: 'write', grant: 'explicit-user-write', profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return defineTool({
      name: 'arkme_favorite_sticker_add',
      description: 'Add one account-bound image asset to Arkme favorite stickers after an explicit human request. Use only metadata returned by a trusted Arkme upload or file-asset operation; never invent file_asset_uid.',
      parameters: {
        file_asset_uid: { type: 'string', required: true, description: 'Account-bound file_asset_uid returned by Arkme.' },
        file_name: { type: 'string', required: true, description: 'Original file name returned by Arkme.' },
        mime_type: { type: 'string', required: true, description: 'Image MIME type returned by Arkme.' },
        size: { type: 'number', required: true, description: 'Non-negative file size returned by Arkme.' },
        is_animated: { type: 'boolean', description: 'Whether the image is animated.' },
        sticker_pack_id: { type: 'string', description: 'Optional sticker pack ID (<=64 UTF-8 bytes) for pack provenance.' },
        sticker_pack_version: { type: 'string', description: 'Optional sticker pack semver version (<=32 UTF-8 bytes).' },
        sticker_id: { type: 'string', description: 'Optional sticker item ID inside the pack (<=64 UTF-8 bytes).' },
        sticker_caption: { type: 'string', description: 'Optional short caption (<=24 Unicode runes and <=96 UTF-8 bytes).' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        return taggedJSON('Arkme 收藏表情新增结果', await ports.addFavoriteSticker({
          fileAssetUid: args.file_asset_uid,
          fileName: args.file_name,
          mimeType: args.mime_type,
          size: args.size,
          fileKind: 1,
          ...(args.is_animated === true ? { isAnimated: true } : {}),
          ...(typeof args.sticker_pack_id === 'string' && args.sticker_pack_id.trim() !== '' ? { stickerPackId: args.sticker_pack_id.trim() } : {}),
          ...(typeof args.sticker_pack_version === 'string' && args.sticker_pack_version.trim() !== '' ? { stickerPackVersion: args.sticker_pack_version.trim() } : {}),
          ...(typeof args.sticker_id === 'string' && args.sticker_id.trim() !== '' ? { stickerId: args.sticker_id.trim() } : {}),
          ...(typeof args.sticker_caption === 'string' && args.sticker_caption.trim() !== '' ? { stickerCaption: args.sticker_caption.trim() } : {}),
        }, exec.signal))
      },
    })
  },
})

export const sendFavoriteStickerToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.conversation.favorite-sticker-send.v1', toolName: 'arkme_favorite_sticker_send',
    kind: 'business', phase: 'core', effect: 'write', grant: 'explicit-user-write', profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return defineTool({
      name: 'arkme_favorite_sticker_send',
      description: 'Send one existing Arkme favorite sticker to a private or group chat after an explicit human request. source_ref must come from arkme_sources_list and file_asset_uid must come from arkme_favorite_stickers_list.',
      parameters: {
        source_ref: { type: 'string', required: true, description: 'Account-bound chat source_ref.' },
        file_asset_uid: { type: 'string', required: true, description: 'Account-bound favorite sticker file_asset_uid.' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const callId = String(exec.callId)
        const result = await ports.sendFavoriteSticker(args.source_ref, args.file_asset_uid, {
          recordUid: stableUidForToolCall('sticker-record', callId),
          relationUid: stableUidForToolCall('sticker-relation', callId),
          signal: exec.signal,
        })
        return taggedJSON('Arkme 收藏表情发送结果', result)
      },
    })
  },
})

export const manageFavoriteStickerToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.conversation.favorite-sticker-manage.v1', toolName: 'arkme_favorite_sticker_manage',
    kind: 'business', phase: 'core', effect: 'write', grant: 'explicit-user-write', profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return defineTool({
      name: 'arkme_favorite_sticker_manage',
      description: 'Move an existing Arkme favorite sticker to the front or delete it after an explicit human request. file_asset_uid must come from arkme_favorite_stickers_list.',
      parameters: {
        file_asset_uid: { type: 'string', required: true, description: 'Account-bound favorite sticker file_asset_uid.' },
        action: { type: 'string', required: true, enum: ['move-to-front', 'delete'], description: 'The explicitly requested management action.' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        return taggedJSON('Arkme 收藏表情管理结果', await ports.manageFavoriteSticker(args.file_asset_uid, args.action, exec.signal))
      },
    })
  },
})
