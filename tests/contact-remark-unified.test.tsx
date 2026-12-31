// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  countContactRemarkGraphemes,
  formatContactRemarkChangeSummary,
  normalizeContactRemarkInput,
  validateContactRemarkWrite,
} from '../src/contact-remark.js'
import { notifyContactRemarksInvalidated } from '../src/client/contact-remark-events.js'
import { ContactRemarkDialog } from '../src/client/redesign/contacts/ContactRemarkDialog.js'
import { useTeamPersonNames } from '../src/client/use-team-person-names.js'
import { contactRemarkUpdateToolModule } from '../src/tools/business/contacts/remark.js'
import { arkmeConfirmationContextHooks } from '../src/tools/shared/conversational-confirmation.js'
import { ChatRealtimeService } from '../src/services/chat-realtime-service.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import type { TeamConversation, TeamIdentity } from '../src/team-app-contract.js'

const callArkmeMock = vi.fn()
vi.mock('../src/client/api.js', () => ({
  callArkme: (...args: unknown[]) => callArkmeMock(...args),
}))

describe('contact-remark shared validation (cross-language vectors)', () => {
  it('counts extended grapheme clusters accurately and matches contract vectors', () => {
    expect(countContactRemarkGraphemes('张总-产品合作')).toBe(7)
    expect(validateContactRemarkWrite({ action: 'set', remark: '张总-产品合作' })).toEqual({
      ok: true, action: 'set', remark: '张总-产品合作', graphemeCount: 7,
    })

    // 40 valid / 41 invalid for Chinese, ZWJ family emoji, skin-tone, combining acute, regional flags
    for (const unit of ['备', '👨‍👩‍👧‍👦', '👍🏽', 'e\u0301', '🇨🇳']) {
      expect(countContactRemarkGraphemes(unit)).toBe(1)
      expect(validateContactRemarkWrite({ action: 'set', remark: unit.repeat(40) })).toMatchObject({
        ok: true, action: 'set', graphemeCount: 40,
      })
      expect(validateContactRemarkWrite({ action: 'set', remark: unit.repeat(41) })).toMatchObject({
        ok: false, code: 'remark-too-long',
      })
    }

    expect(validateContactRemarkWrite({ action: 'set', remark: '  张总  ' })).toEqual({
      ok: true, action: 'set', remark: '张总', graphemeCount: 2,
    })
    expect(validateContactRemarkWrite({ action: 'set', remark: '张总\n备注' })).toMatchObject({
      ok: false, code: 'remark-control-char',
    })
    expect(validateContactRemarkWrite({ action: 'set', remark: '\t张总' })).toMatchObject({
      ok: false, code: 'remark-control-char',
    })
    expect(validateContactRemarkWrite({ action: 'set', remark: '张总\u0085备注' })).toMatchObject({
      ok: false, code: 'remark-control-char',
    })
    expect(validateContactRemarkWrite({ action: 'set', remark: '   ' })).toMatchObject({
      ok: false, code: 'remark-empty',
    })
    expect(validateContactRemarkWrite({ action: 'clear', remark: 'abc' })).toMatchObject({
      ok: false, code: 'remark-clear-non-empty',
    })
    expect(validateContactRemarkWrite({ action: 'clear', remark: '' })).toEqual({
      ok: true, action: 'clear', remark: '', graphemeCount: 0,
    })
    expect(normalizeContactRemarkInput('   ', { allowClear: true })).toEqual({
      ok: true, action: 'clear', remark: '', graphemeCount: 0,
    })
    expect(formatContactRemarkChangeSummary('小满', '旧备注', '新备注')).toBe('小满 / 旧备注 → 新备注（仅自己可见）')
    expect(formatContactRemarkChangeSummary('小满', '', '')).toBe('小满 / 无 → 已清空（仅自己可见）')
  })
})

describe('ContactRemarkDialog unified clear & overlong display behavior', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
    vi.unstubAllGlobals()
  })

  it('displays historical >40-char remarks without truncation, notes visibility, and allows empty clear save', async () => {
    const historical = '历'.repeat(52)
    const saveRemark = vi.fn(async (contactRef: string, remark: string) => ({
      contactRef, displayName: remark || '小满', nickname: '小满', remark,
    }))
    const onSaved = vi.fn()
    act(() => {
      root.render(<ContactRemarkDialog
        profile={{ contactRef: 'ref-1', displayName: historical, nickname: '小满', remark: historical }}
        saveRemark={saveRemark}
        onClose={() => {}}
        onSaved={onSaved}
      />)
    })
    const input = document.querySelector<HTMLInputElement>('input')!
    expect(input.value).toBe(historical)
    expect(input.hasAttribute('maxlength')).toBe(false)
    expect(document.body.textContent).toContain('仅自己可见')

    // Submitting 52 chars directly is rejected
    act(() => { document.querySelector<HTMLButtonElement>('button[type=submit]')!.click() })
    expect(saveRemark).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('40')

    // Clearing via empty input save submits ''
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '   ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
    })
    expect(saveRemark).toHaveBeenCalledWith('ref-1', '', expect.any(AbortSignal))
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ remark: '' }))
  })
})

describe('arkme_contact_remark_update tool confirmation & echo', () => {
  it('prepares preview, asks explicit confirmation, validates strict action, and echoes old->new', async () => {
    const ports = {
      previewContactRemarkTarget: vi.fn(async () => ({
        targetUserId: 86, nickname: '原昵称', remark: '旧备注', revision: 1, sourceKind: 'team_visitor' as const, sourceRef: 'tconv_1',
      })),
      updateContactRemark: vi.fn(async () => ({
        outcome: 'updated' as const,
        item: { targetUserId: 86, remark: '张总', cleared: false, revision: 2, updatedAtMillis: 123 },
      })),
    }
    const def = contactRemarkUpdateToolModule.create(ports as never)
    const hooks = arkmeConfirmationContextHooks(def)!

    await expect(hooks.prepare({ target_user_id: 86, action: 'set', remark: '   ' }, { signal: new AbortController().signal } as never)).rejects.toThrow()
    await expect(hooks.prepare({ target_user_id: 86, action: 'clear', remark: 'abc' }, { signal: new AbortController().signal } as never)).rejects.toThrow()

    const prepared = await hooks.prepare(
      { target_user_id: 86, action: 'set', remark: '  张总  ', source_kind: 'team_visitor', source_ref: 'tconv_1' },
      { signal: new AbortController().signal, callId: 'call-1' } as never,
    )
    expect(hooks.question!({} as never, prepared)).toBe('是否确认将「原昵称」（当前备注：旧备注）的个人备注修改为“张总”？（仅自己可见）')

    const output = await hooks.execute(
      {} as never,
      { signal: new AbortController().signal, callId: 'call-1' } as never,
      prepared,
      'prod:11',
    )
    expect(String(output)).toContain('原昵称 / 旧备注 → 张总（仅自己可见）')
    expect(ports.updateContactRemark).toHaveBeenCalledWith(expect.objectContaining({
      targetUserId: 86, action: 'set', remark: '张总', sourceKind: 'team_visitor', sourceRef: 'tconv_1',
    }), expect.any(AbortSignal))
  })
})

describe('useTeamPersonNames tombstone and external-side isolation', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    callArkmeMock.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
    vi.unstubAllGlobals()
  })

  function Harness({ conversation, person }: { conversation: TeamConversation; person: TeamIdentity }) {
    const resolve = useTeamPersonNames(conversation, 'prod:11', [person])
    const resolved = resolve(person)
    return <span data-name={resolved.nickname} data-remark={resolved.remark ?? ''} />
  }

  it('keeps cleared tombstone empty over stale identity.remark and never overlays on side=external', async () => {
    callArkmeMock.mockResolvedValue({ items: [{ personKey: 'pk-1', remark: '' }] })
    const baseConv = {
      ref: 'cref', key: 'ckey', side: 'team' as const,
      channel: { teamRef: 't', name: '团队', jotmoId: 'team1', publicRef: 'p', link: '', enabled: true, revision: 1, canManage: false },
      lastSeq: 1, latestTeamReplySeq: 0, myReadSeq: 0, unread: 0, needsReply: false, blocked: false, revision: 1, updatedAt: 1,
    }
    const person: TeamIdentity = { nickname: '原昵称', personKey: 'pk-1', personRef: 'pref-1', remark: '旧备注' }
    await act(async () => { root.render(<Harness conversation={baseConv} person={person} />) })
    const el = host.querySelector('span')!
    expect(el.dataset.name).toBe('原昵称')
    expect(el.dataset.remark).toBe('')

    // Local invalidation immediately applies updated remark
    await act(async () => {
      callArkmeMock.mockResolvedValueOnce({ items: [{ personKey: 'pk-1', remark: '新备注' }] })
      notifyContactRemarksInvalidated({ accountScope: 'prod:11', origin: 'local', personKey: 'pk-1', remark: '新备注' })
    })
    expect(el.dataset.name).toBe('新备注')

    // side === 'external' never calls remarks or overlays remark
    callArkmeMock.mockClear()
    await act(async () => { root.render(<Harness conversation={{ ...baseConv, side: 'external' }} person={person} />) })
    expect(callArkmeMock).not.toHaveBeenCalled()
    expect(host.querySelector('span')!.dataset.name).toBe('原昵称')
    expect(host.querySelector('span')!.dataset.remark).toBe('')
  })
})

describe('ChatRealtimeService contact_remark projection invalidation (SSE t=25)', () => {
  it('invalidates host remark cache and emits contact_remark event for matching account', async () => {
    const runtime = {
      config: { environment: 'prod', imBaseUrl: 'https://im.invalid' },
      sessionStore: { read: async () => ({ userId: 11, accessToken: 't', refreshToken: 'r' }) },
      accountScopedSession: async () => ({ userId: 11, accessToken: 't', refreshToken: 'r' }),
    }
    const svc = new ChatRealtimeService(runtime as never, {} as never, {} as never)
    const invalidated = vi.fn()
    const emitted: unknown[] = []
    svc.contactRemarkInvalidation = invalidated
    svc.subscribeChatRealtime(event => { emitted.push(event) })
    const handleNotice = (svc as unknown as { handleChatRealtimeNotice(notice: unknown): void }).handleChatRealtimeNotice.bind(svc)
    handleNotice({
      cause: 'projection-invalidation',
      connectionUserId: 11,
      projectionInvalidation: { eventUid: 'contact-remark:11:86:2', projection: 'contact_remark', eventAtMillis: Date.now() },
    })
    await vi.waitFor(() => {
      expect(invalidated).toHaveBeenCalledWith(11)
    })
    expect(emitted).toContainEqual(expect.objectContaining({
      type: 'projection-invalidated',
      projection: 'contact_remark',
      accountScope: 'prod:11',
    }))
    svc.dispose()
  })
})

describe('TeamAppService visitor remark privacy boundary', () => {
  it('hydrates visitor.remark only on side=team for active human persons and strips it on external/subscription/email', async () => {
    const runtime = {
      config: { environment: 'prod', shareWebsite: 'https://www.jotmo.cc', routePath: '/api' },
      stateStore: { uniqueCode: async () => 'secret-code-1234567890' },
      requireSession: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
      authenticatedTeamPost: vi.fn(),
    }
    const service = new TeamAppService(runtime as never, { publicAvatarPresentationsByArkmeIds: async () => new Map() } as never)
    const toConversation = (service as unknown as { conversation(raw: unknown, actor: number): Promise<TeamConversation> }).conversation.bind(service)
    const channel = { team_id: 2, name: '产品团队', jotmo_id: 'prodteam', enabled: true, revision: 1, can_manage: true }

    const teamHuman = await toConversation({
      conversation_uid: 'c1', side: 'team', channel, external_user_id: 86,
      visitor: { kind: 'person', account_state: 'active', nickname: '原昵称', remark: 'VIP客户' },
    }, 11)
    expect(teamHuman.visitor?.remark).toBe('VIP客户')

    const externalSide = await toConversation({
      conversation_uid: 'c2', side: 'external', channel, external_user_id: 86,
      visitor: { kind: 'person', account_state: 'active', nickname: '原昵称', remark: '不应透出' },
    }, 11)
    expect(externalSide.visitor?.remark).toBeUndefined()

    const emailVisitor = await toConversation({
      conversation_uid: 'c3', side: 'team', channel, external_email: 'guest@example.com',
      visitor: { kind: 'external_email', account_state: 'active', nickname: '邮箱访客', remark: '不应透出' },
    }, 11)
    expect(emailVisitor.visitor?.remark).toBeUndefined()

    const subscription = await toConversation({
      conversation_uid: 'c4', side: 'team', channel, channel_kind: 'team_subscription', external_user_id: 99,
      visitor: { kind: 'person', account_state: 'active', nickname: '某团队', remark: '不应透出' },
    }, 11)
    expect(subscription.visitor?.remark).toBeUndefined()
  })
})
