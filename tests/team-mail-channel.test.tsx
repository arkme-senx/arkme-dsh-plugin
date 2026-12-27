// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamConversation, TeamMessage, TeamTimeline } from '../src/team-app-contract.js'
import { teamMessagePresentation, TeamMessageContent } from '../src/client/TeamMessageContent.js'
import { TeamConversationMessage } from '../src/client/TeamConversationMessage.js'
import { TeamMessageDetail } from '../src/client/TeamMessageDetail.js'
import { TeamConversationPane, TeamConversationRow } from '../src/client/TeamMessagingPanel.js'
import { mergeTeamMessages, withoutTeamMessageMaterial } from '../src/team-message-projection.js'
import { arkmeMailMiniApp } from '../src/client/mail-miniapp-controller.js'
import { acquireTeamReceiptStore } from '../src/client/team-read-receipts.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import { stringifyOwnerJson } from '../src/record-owner-id.js'

const mocks = vi.hoisted(() => ({ call: vi.fn(), open: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
vi.mock('../src/client/team-messaging-events.js', async original => ({
  ...await original<typeof import('../src/client/team-messaging-events.js')>(),
  openTeamMessages: mocks.open,
}))

const channel = {
  teamRef: 'team_ref_42',
  name: '森果云',
  jotmoId: 'senguo',
  publicRef: 'pub_senguo',
  link: 'https://www.jotmo.cc/team-message?channel=pub_senguo',
  enabled: true,
  revision: 1,
  canManage: true,
}

const extConversation: TeamConversation = {
  ref: 'conv_ext_1',
  key: 'conv_ext_1',
  channel,
  visitor: { nickname: 'Alice Wang' },
  side: 'team',
  externalEmail: 'alice@corp.com',
  externalName: 'Alice Wang',
  isExternalEmail: true,
  canSendTeamMail: true,
  lastSeq: 1,
  latestTeamReplySeq: 0,
  myReadSeq: 0,
  unread: 1,
  needsReply: true,
  blocked: false,
  revision: 1,
  updatedAt: 1_735_000_001_000,
  preview: { text: '✉️ [邮件] 企业合作咨询', status: 'available', hasMedia: false },
}

const inboundMailMsg: TeamMessage = {
  key: 'msg_mail_1',
  ref: 'msg_mail_1_ref',
  seq: 1,
  revision: 1,
  side: 'external',
  sender: { nickname: 'Alice Wang' },
  own: false,
  state: 'published',
  createdAt: 1_735_000_001_000,
  canEdit: false,
  canRecall: false,
  canDelete: true,
  version: 1,
  contentStatus: 'available',
  content: {
    title: '企业合作咨询',
    text_content: '✉️ [邮件] 企业合作咨询\n请问如何接入？',
    template_kind: 1,
    display_kind: 2,
  },
  mailCard: {
    schemaVersion: 1,
    mailUid: 'mail_team_in_1',
    direction: 'inbound',
    fromEmail: 'alice@corp.com',
    fromName: 'Alice Wang',
    primaryToEmail: 'senguo@arkme.cn',
    matchedAliasEmail: '',
    toCount: 1,
    ccCount: 0,
    attachmentCount: 1,
    firstAttachmentName: 'proposal.pdf',
    trustTier: 'external_unbound',
    hasUnverifiedWarning: false,
    deliveryStatus: 'delivered',
    repliedByMemberName: '',
  },
  media: [],
}

describe('Team mail channel presentation and composer guard', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    localStorage.clear()
    mocks.call.mockReset()
    mocks.open.mockReset()
    arkmeMailMiniApp.close()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('forwards mailCard on teamMessagePresentation', () => {
    const item = teamMessagePresentation(inboundMailMsg)
    expect(item.displayKind).toBe(2)
    expect(item.mailCard?.mailUid).toBe('mail_team_in_1')
    expect(item.mailCard?.fromEmail).toBe('alice@corp.com')
    expect(item.title).toBe('企业合作咨询')
  })

  it('renders external email avatar and tag in TeamConversationRow', async () => {
    await act(async () => {
      root.render(<TeamConversationRow conversation={extConversation} accountKey="test:11" onClick={() => {}} />)
    })
    expect(host.querySelector('[data-team-external-email-avatar="true"]')).not.toBeNull()
    expect(host.textContent).toContain('Alice Wang')
    expect(host.textContent).toContain('外部邮箱')
  })

  it('shows reply bar for authorized member and opens mail-miniapp reply with latest inbound mail_uid', async () => {
    const tl: TeamTimeline = { conversation: extConversation, messages: [inboundMailMsg], hasMore: false, beforeSeq: 0 }
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return tl
      if (op === 'team.app.read') return {}
      return {}
    })
    const openSpy = vi.spyOn(arkmeMailMiniApp, 'open')
    await act(async () => {
      root.render(<TeamConversationPane accountKey="test:11" conversation={extConversation} />)
    })
    const replyBtn = host.querySelector<HTMLButtonElement>('[data-team-external-email-reply-bar="true"]')
    expect(replyBtn).not.toBeNull()
    const cardEl = host.querySelector<HTMLElement>('[data-arkme-mail-card="mail_team_in_1"]')
    expect(cardEl).not.toBeNull()
    const cardReplyBtn = host.querySelector<HTMLButtonElement>('[data-arkme-mail-card-reply="mail_team_in_1"]')
    expect(cardReplyBtn).not.toBeNull()
    expect(host.querySelector('[data-team-open-world="true"]')).toBeNull()
    await act(async () => { replyBtn!.click() })
    expect(openSpy).toHaveBeenCalledWith({
      route: 'reply',
      mail_uid: 'mail_team_in_1',
      team_ref: 'team_ref_42',
    })
    openSpy.mockClear()
    await act(async () => { cardReplyBtn!.click() })
    expect(openSpy).toHaveBeenCalledWith({
      route: 'reply',
      mail_uid: 'mail_team_in_1',
      team_ref: 'team_ref_42',
    })
    openSpy.mockClear()
    await act(async () => { cardEl!.click() })
    expect(openSpy).toHaveBeenCalledWith({
      route: 'detail',
      mail_uid: 'mail_team_in_1',
      team_ref: 'team_ref_42',
    })
  })

  it('shows read-only permission banner and hides card reply button when canSendTeamMail is false', async () => {
    const readOnlyConv: TeamConversation = { ...extConversation, canSendTeamMail: false }
    const tl: TeamTimeline = { conversation: readOnlyConv, messages: [inboundMailMsg], hasMore: false, beforeSeq: 0 }
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return tl
      return {}
    })
    await act(async () => {
      root.render(<TeamConversationPane accountKey="test:11" conversation={readOnlyConv} />)
    })
    expect(host.querySelector('[data-team-external-email-reply-bar="true"]')).toBeNull()
    expect(host.querySelector('[data-arkme-mail-card-reply="mail_team_in_1"]')).toBeNull()
    const readonlyBanner = host.querySelector('[data-team-external-email-readonly="true"]')
    expect(readonlyBanner).not.toBeNull()
    expect(readonlyBanner?.textContent).toContain('仅管理员或授权成员可代表团队回复邮件')
  })

  it('aligns self-sent email to own team on the left when message.side differs from conversationSide', async () => {
    const receiptStore = acquireTeamReceiptStore('test:11', 'conv_self_mail')
    const selfInboundMail: TeamMessage = { ...inboundMailMsg, key: 'msg_self_in', own: true, side: 'external', sender: { nickname: '黄铁森' } }
    const selfOutboundMail: TeamMessage = { ...inboundMailMsg, key: 'msg_self_out', own: true, side: 'team', sender: { nickname: '黄铁森' } }
    await act(async () => {
      root.render(<div>
        <TeamConversationMessage
          message={selfInboundMail}
          conversationSide="team"
          avatar={<span>A</span>}
          writable={false}
          showReceipts={false}
          receiptStore={receiptStore}
          busy={false}
          onEdit={() => {}}
          onReceipts={() => {}}
          onError={() => {}}
        />
        <TeamConversationMessage
          message={selfOutboundMail}
          conversationSide="team"
          avatar={<span>B</span>}
          writable={false}
          showReceipts={false}
          receiptStore={receiptStore}
          busy={false}
          onEdit={() => {}}
          onReceipts={() => {}}
          onError={() => {}}
        />
      </div>)
    })
    const inboundRow = host.querySelector<HTMLElement>('[data-team-message-key="msg_self_in"]')!
    const outboundRow = host.querySelector<HTMLElement>('[data-team-message-key="msg_self_out"]')!
    expect(inboundRow.textContent).toContain('黄铁森')
    // Left-aligned inbound row renders sender header & flex-start cluster; right-aligned outbound row omits sender header & uses flex-end cluster
    const inboundCluster = inboundRow.firstElementChild as HTMLElement
    const outboundCluster = outboundRow.firstElementChild as HTMLElement
    expect(inboundCluster.style.alignItems).toBe('flex-start')
    expect(outboundCluster.style.alignItems).toBe('flex-end')
    expect(inboundRow.querySelector('strong')?.textContent).toBe('黄铁森')
    expect(outboundRow.querySelector('strong')?.textContent).not.toBe('黄铁森')
  })

  it('decodes raw TeamAppService timeline payloads for top-level mail_card, synthetic record, recalled mail, and external email flags', async () => {
    const session = { userId: 11, accessToken: 'tok', refreshToken: 'ref' }
    const rawChannel = { team_id: 42, name: '森果云', jotmo_id: 'senguo', public_ref: 'a'.repeat(32), enabled: true, revision: 1, can_manage: true }
    const rawConv = {
      conversation_uid: 'conv_raw_ext_1',
      team_id: 42,
      external_user_id: 0,
      external_email: 'Alice@Corp.COM',
      external_name: 'Alice Wang',
      can_send_team_mail: false,
      visitor: { nickname: 'Alice Wang', kind: 'external_email' },
      channel: rawChannel,
      side: 'team',
      last_seq: 3,
      latest_team_reply_seq: 0,
      my_read_seq: 0,
      unread: 2,
    }
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/team/conversations/list')) {
        return new Response(stringifyOwnerJson({ code: 200, data: { items: [rawConv], has_more: false } }), { headers: { 'content-type': 'application/json' } })
      }
      if (path.endsWith('/team/conversations/timeline/page')) {
        return new Response(stringifyOwnerJson({
          code: 200,
          data: {
            conversation: rawConv,
            messages: [
              {
                message_uid: 'msg_top',
                seq: 1,
                revision: 1,
                side: 'external',
                actor_user_id: 0,
                own: false,
                state: 'published',
                created_at: 1000,
                can_edit: true,
                can_recall: true,
                display_kind: 2,
                mail_subject: '顶层邮件卡',
                mail_snippet: '无 record 摘要',
                mail_card: { schema_version: 1, mail_uid: 'mail_top_1', direction: 'inbound', from_email: 'alice@corp.com', from_name: 'Alice Wang' },
                sender: { nickname: 'Alice Wang' },
              },
              {
                message_uid: 'msg_syn',
                seq: 2,
                revision: 1,
                side: 'team',
                actor_user_id: 11,
                own: true,
                state: 'published',
                created_at: 2000,
                can_edit: true,
                can_recall: true,
                sender: { nickname: '黄铁森' },
                record: {
                  status: 'available',
                  version: 1,
                  template_kind: 1,
                  display_kind: 2,
                  title: '合成记录卡',
                  text_content: '合成摘要',
                  content_payload: {
                    template_extra: {
                      mail_card: { schema_version: 1, mail_uid: 'mail_syn_2', direction: 'outbound', from_email: 'senguo@arkme.cn', primary_to_email: 'alice@corp.com' },
                    },
                  },
                },
              },
              {
                message_uid: 'msg_rec',
                seq: 3,
                revision: 2,
                side: 'external',
                actor_user_id: 0,
                own: false,
                state: 'recalled',
                created_at: 3000,
                display_kind: 2,
                mail_card: { schema_version: 1, mail_uid: 'mail_recalled_3', direction: 'inbound' },
                sender: { nickname: 'Alice Wang' },
              },
            ],
            has_more: false,
            before_seq: 0,
          },
        }), { headers: { 'content-type': 'application/json' } })
      }
      return new Response(stringifyOwnerJson({ code: 200, data: {} }), { headers: { 'content-type': 'application/json' } })
    })
    const config = { environment: 'test', teamBaseUrl: 'https://team.test', authBaseUrl: 'https://auth.test', chatBaseUrl: 'https://chat.test', recordBaseUrl: 'https://record.test', subjectBaseUrl: 'https://subject.test', routePath: '/api', requestTimeoutMs: 500, shareWebsite: 'https://share.test', maxTextLength: 20000 } as ArkmeServiceConfig
    const runtime = new ServiceRuntime(config, {} as ArkmeSessionStore, { uniqueCode: async () => 'test-key-32bytes' } as StateStore, fetchImpl as typeof fetch)
    vi.spyOn(runtime, 'requireSession').mockResolvedValue(session)
    vi.spyOn(runtime, 'accountScopedSession').mockResolvedValue(session)
    const service = new TeamAppService(runtime, { publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()) })

    const listPage = await service.execute('team.app.conversations', { side: 'team' }) as { items: TeamConversation[] }
    expect(listPage.items).toHaveLength(1)
    const conv = listPage.items[0]!
    expect(conv.isExternalEmail).toBe(true)
    expect(conv.externalEmail).toBe('alice@corp.com')
    expect(conv.externalName).toBe('Alice Wang')
    expect(conv.canSendTeamMail).toBe(false)

    const tl = await service.execute('team.app.timeline', { conversationRef: conv.ref, beforeSeq: 0 }) as TeamTimeline
    expect(tl.messages).toHaveLength(3)
    const [topMsg, synMsg, recMsg] = tl.messages
    expect(topMsg?.mailCard?.mailUid).toBe('mail_top_1')
    expect(topMsg?.contentStatus).toBe('available')
    expect(topMsg?.version).toBe(0)
    expect(topMsg?.content?.title).toBe('顶层邮件卡')
    expect(topMsg?.canEdit).toBe(false)
    expect(topMsg?.canRecall).toBe(false)
    expect(topMsg?.canDelete).toBe(false)

    // Invalidated top-level mail card (version 0) MUST NOT be reauthorized by a late snapshot
    const strippedTop = withoutTeamMessageMaterial(topMsg!)
    expect(strippedTop.contentStatus).toBe('revalidating')
    expect(strippedTop.mailCard).toBeUndefined()
    const mergedAfterInvalidate = mergeTeamMessages([strippedTop], [topMsg!])
    expect(mergedAfterInvalidate[0]?.contentStatus).toBe('revalidating')
    expect(mergedAfterInvalidate[0]?.mailCard).toBeUndefined()
    expect(mergedAfterInvalidate[0]?.content).toBeUndefined()

    expect(synMsg?.mailCard?.mailUid).toBe('mail_syn_2')
    expect(synMsg?.version).toBe(1)
    expect(synMsg?.canEdit).toBe(false)
    expect(synMsg?.canRecall).toBe(false)
    expect(synMsg?.canDelete).toBe(false)

    expect(recMsg?.state).toBe('recalled')
    expect(recMsg?.mailCard).toBeUndefined()
  })

  it('fails closed when TeamMessageContent omits mailContext, strips mailCard on invalidation, and omits IM composer in TeamMessageDetail for external email', async () => {
    const stripped = withoutTeamMessageMaterial(inboundMailMsg)
    expect(stripped.mailCard).toBeUndefined()
    expect(stripped.contentStatus).toBe('revalidating')

    await act(async () => {
      root.render(<TeamMessageContent message={inboundMailMsg} />)
    })
    expect(host.querySelector('[data-arkme-mail-card="mail_team_in_1"]')).not.toBeNull()
    expect(host.querySelector('[data-arkme-mail-card-reply="mail_team_in_1"]')).toBeNull()

    const readOnlyConv: TeamConversation = { ...extConversation, canSendTeamMail: false }
    mocks.call.mockImplementation(async () => ({ items: [], totalCount: 0, hasMore: false, nextSeq: 0, throughSeq: 0, message: inboundMailMsg }))
    await act(async () => {
      root.render(<TeamMessageDetail
        accountKey="test:11"
        message={inboundMailMsg}
        conversation={readOnlyConv}
        mailContext={{ teamRef: 'team_ref_42', canReply: false }}
        avatar={<span>A</span>}
        onClose={() => {}}
        onLocate={() => {}}
      />)
    })
    expect(host.querySelector('[data-arkme-mail-card="mail_team_in_1"]')).not.toBeNull()
    expect(host.querySelector('[data-arkme-mail-card-reply="mail_team_in_1"]')).toBeNull()
    expect(host.querySelector('textarea,[contenteditable="true"]')).toBeNull()
  })
})
