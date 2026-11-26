import type {
  ArkmeAppearanceThemeMarketItem,
  ArkmeAppearanceThemeMarketPage,
  ArkmeAppearanceThemeShareDetail,
  ArkmeAppearanceThemeShareLink,
} from '../types.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'

export class AppearanceThemeService {
  constructor(private readonly runtime: ServiceRuntime) {}

  async createShare(
    theme: Record<string, unknown>,
    cardLayout?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ArkmeAppearanceThemeShareLink> {
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/messages/copy-link/get-or-create',
      {
        sources: [{
          kind: 'appearance_theme',
          appearance_theme: {
            theme,
            ...(cardLayout ? { card_layout: cardLayout } : {}),
          },
        }],
      },
      undefined,
      signal,
    )
    const sid = typeof data.sid === 'string' ? data.sid.trim() : ''
    const shareBase = (this.runtime.config.shareWebsite ?? 'https://jiwo.cc').replace(/\/+$/, '')
    const url = typeof data.url === 'string' ? data.url.trim() : (sid ? `${shareBase}/s/${sid}` : '')
    if (!sid || !url) {
      throw new ArkmePluginError('appearance-share-failed', '生成主题分享链接失败，请稍后重试', true, 502)
    }
    return { sid, url }
  }

  async resolveShare(
    sid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeAppearanceThemeShareDetail> {
    const trimmed = sid.trim()
    if (!/^[A-Za-z0-9]{10,32}$/.test(trimmed)) {
      throw new ArkmePluginError('appearance-share-invalid', '主题分享链接无效', false, 400)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/messages/copy-link/resolve',
      { sid: trimmed },
      undefined,
      signal,
    )
    const items = Array.isArray(data.items) ? data.items : []
    const matched = items.find(entry => {
      if (!entry || typeof entry !== 'object') return false
      const item = entry as Record<string, unknown>
      return item.source_kind === 'appearance_theme' && item.appearance_theme && typeof item.appearance_theme === 'object'
    }) as Record<string, unknown> | undefined
    const auditStatus = typeof data.audit_status === 'string' ? data.audit_status : undefined
    if (!matched) {
      if (auditStatus === 'auditing') {
        throw new ArkmePluginError('appearance-share-auditing', '该主题分享正在审核中，请稍后再试', true, 202)
      }
      throw new ArkmePluginError('appearance-share-not-found', '未找到该主题分享或链接已过期', false, 404)
    }
    const payload = matched.appearance_theme as Record<string, unknown>
    const shareBase = (this.runtime.config.shareWebsite ?? 'https://jiwo.cc').replace(/\/+$/, '')
    return {
      sid: trimmed,
      url: `${shareBase}/s/${trimmed}`,
      theme: (payload.theme && typeof payload.theme === 'object' ? payload.theme : {}) as Record<string, unknown>,
      ...(payload.card_layout && typeof payload.card_layout === 'object' ? { cardLayout: payload.card_layout as Record<string, unknown> } : {}),
      ...(typeof payload.sender_display_name === 'string' && payload.sender_display_name.trim() !== '' ? { senderDisplayName: payload.sender_display_name.trim() } : {}),
      ...(typeof payload.owner_user_id === 'number' && Number.isSafeInteger(payload.owner_user_id) ? { ownerUserId: payload.owner_user_id } : {}),
      ...(auditStatus ? { auditStatus } : {}),
    }
  }

  async queryMarket(
    options: { limit?: number; beforeAt?: number; afterUid?: string; userId?: number } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeAppearanceThemeMarketPage> {
    const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)))
    const body: Record<string, unknown> = {
      limit,
      ...(typeof options.beforeAt === 'number' && options.beforeAt > 0 ? { before_at: options.beforeAt } : {}),
      ...(typeof options.afterUid === 'string' && options.afterUid.trim() !== '' ? { after_uid: options.afterUid.trim() } : {}),
      ...(typeof options.userId === 'number' && options.userId > 0 ? { user_id: options.userId } : {}),
    }
    const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/public/v1/theme-market/query',
      body,
      undefined,
      signal,
    )
    const rawItems = Array.isArray(data.items) ? data.items : []
    const items: ArkmeAppearanceThemeMarketItem[] = []
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      const pub = row.theme_publication && typeof row.theme_publication === 'object'
        ? (row.theme_publication as Record<string, unknown>)
        : undefined
      if (!pub || !pub.theme || typeof pub.theme !== 'object') continue
      const principal = row.principal && typeof row.principal === 'object'
        ? (row.principal as Record<string, unknown>)
        : {}
      items.push({
        recordUid: typeof row.record_uid === 'string' ? row.record_uid : '',
        publishedAtMillis: typeof row.published_at === 'number' ? row.published_at : 0,
        shareSid: typeof pub.share_sid === 'string' ? pub.share_sid : '',
        shareUrl: typeof pub.share_url === 'string' ? pub.share_url : '',
        name: typeof pub.name === 'string' ? pub.name : '自定义主题',
        ...(typeof pub.caption === 'string' && pub.caption.trim() !== '' ? { caption: pub.caption.trim() } : {}),
        theme: pub.theme as Record<string, unknown>,
        ...(pub.card_layout && typeof pub.card_layout === 'object' ? { cardLayout: pub.card_layout as Record<string, unknown> } : {}),
        author: {
          ...(typeof principal.user_id === 'number' ? { userId: principal.user_id } : {}),
          name: typeof principal.name === 'string' && principal.name.trim() !== '' ? principal.name.trim() : '即我用户',
          ...(typeof principal.avatar === 'string' && principal.avatar.trim() !== '' ? { avatar: principal.avatar.trim() } : {}),
        },
      })
    }
    return {
      items,
      hasMore: data.has_more === true,
      ...(typeof data.before_at === 'number' ? { beforeAt: data.before_at } : {}),
      ...(typeof data.after_uid === 'string' && data.after_uid !== '' ? { afterUid: data.after_uid } : {}),
    }
  }

  async publishMarket(input: {
    shareSid: string
    name: string
    theme: Record<string, unknown>
    cardLayout?: Record<string, unknown> | null
    caption?: string
  }, signal?: AbortSignal): Promise<{ created: boolean; state: 'published' | 'pending' | 'rejected'; recordUid?: string }> {
    const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/theme-market/publish',
      {
        share_sid: input.shareSid.trim(),
        name: input.name.trim(),
        theme: input.theme,
        card_layout: input.cardLayout ?? null,
        caption: (input.caption ?? '').trim().slice(0, 500),
      },
      undefined,
      signal,
    )
    const state = data.state === 'pending' || data.state === 'rejected' ? data.state : 'published'
    const item = data.item && typeof data.item === 'object' ? (data.item as Record<string, unknown>) : undefined
    const recordUid = typeof item?.record_uid === 'string' ? item.record_uid : undefined
    return {
      created: data.created === true,
      state,
      ...(recordUid ? { recordUid } : {}),
    }
  }

  async unpublishMarket(recordUid: string, signal?: AbortSignal): Promise<{ ok: true }> {
    const trimmed = recordUid.trim()
    if (!trimmed) throw new ArkmePluginError('appearance-market-invalid', '缺少主题记录标识', false, 400)
    await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/public-record/unpublish',
      { record_uid: trimmed },
      undefined,
      signal,
    )
    return { ok: true }
  }
}
