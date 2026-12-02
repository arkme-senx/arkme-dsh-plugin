// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TeamConversationGroupRow } from '../src/client/TeamConversationDirectory.js'
import { groupTeamConversations } from '../src/client/team-conversation-directory.js'
import type { TeamConversation } from '../src/team-app-contract.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn(async () => ({})) }))

const baseChannel = {
  entryKey: 'folder:team-1',
  teamRef: 'team-ref-1',
  name: '客服支持',
  jotmoId: 'support-team',
  publicRef: '',
  link: '',
  enabled: true,
  revision: 1,
  canManage: false,
}

function makeConversation(overrides: Partial<TeamConversation> = {}): TeamConversation {
  return {
    entryKey: 'conv-1',
    key: 'conv-1',
    ref: 'conv-ref-1',
    side: 'team',
    channel: baseChannel,
    visitor: { nickname: '访客小李' },
    lastSeq: 10,
    unread: 1,
    myReadSeq: 9,
    latestTeamReplySeq: 8,
    needsReply: true,
    blocked: false,
    revision: 1,
    updatedAt: 2000,
    ...overrides,
  }
}

describe('[R1-008] TeamConversationGroupRow unified preview parity', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    vi.unstubAllGlobals()
  })

  async function renderConversation(conversation: TeamConversation) {
    const group = groupTeamConversations([conversation])[0]!
    await act(async () => {
      root.render(<TeamConversationGroupRow group={group} accountKey="test:42" onClick={() => {}} />)
    })
    const previewSpan = host.querySelector<HTMLElement>('[data-arkme-conversation-content] > span:last-child > span')!
    return {
      text: previewSpan.textContent ?? '',
      muted: previewSpan.getAttribute('data-arkme-preview-muted'),
    }
  }

  it('renders recalledPreview with member name and muted style without visitor nickname prefix', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      recalledPreview: {
        messageUid: 'm-10',
        recalledAt: 2500,
        recallOwn: false,
        recallSenderName: '客服小王',
        summary: '客服小王撤回了一条消息',
      },
      preview: { status: 'available', text: '旧正文', hasMedia: false },
    }))
    expect(text).toBe('客服小王撤回了一条消息')
    expect(text).not.toContain('访客小李：')
    expect(muted).toBe('true')
  })

  it('renders recalled status preview without visitor nickname prefix', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      preview: { status: 'recalled', text: '', hasMedia: false, recallOwn: false },
    }))
    expect(text).toBe('对方撤回了一条消息')
    expect(text).not.toContain('访客小李：')
    expect(muted).toBe('true')
  })

  it('renders protected preview as hidden without visitor nickname prefix or plaintext leak', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      preview: { status: 'protected', text: '绝密信息', hasMedia: false },
    }))
    expect(text).toBe('已隐藏')
    expect(text).not.toContain('访客小李：')
    expect(text).not.toContain('绝密信息')
    expect(muted).toBe('true')
  })

  it('renders unavailable preview without visitor nickname prefix and applies muted style', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      preview: { status: 'unavailable', text: '', hasMedia: false },
    }))
    expect(text).toBe('内容暂不可用')
    expect(text).not.toContain('访客小李：')
    expect(muted).toBe('true')
  })

  it('renders recall_policy activity with formatted mode text without visitor nickname prefix', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      preview: { status: 'available', text: '', hasMedia: false, eventKind: 'recall_policy', recallPolicyMode: '2m' },
    }))
    expect(text).toBe('撤回规则已更新为“限时2分钟”')
    expect(text).not.toContain('访客小李：')
    expect(muted).toBe('true')
  })

  it('renders regular available message with visitor nickname prefix and non-muted style', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      preview: { status: 'available', text: '请问订单发货了吗', hasMedia: false },
    }))
    expect(text).toBe('访客小李：请问订单发货了吗')
    expect(muted).toBeNull()
  })

  it('renders world subscription alert over older message with visitor nickname prefix and non-muted style', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      updatedAt: 2000,
      worldAlertPreview: '新品发布公告',
      worldAlertAt: 3000,
      worldAlertUnread: 1,
      preview: { status: 'available', text: '较早的普通消息', hasMedia: false },
    }))
    expect(text).toBe('访客小李：[世界动态] 新品发布公告')
    expect(muted).toBeNull()
  })

  it('renders confirmed_empty cleanly without dangling colon and marks muted', async () => {
    const { text, muted } = await renderConversation(makeConversation({
      latestPreviewState: 'confirmed_empty',
      preview: { status: 'deleted', text: '旧消息', hasMedia: false },
    }))
    expect(text).toBe('')
    expect(muted).toBe('true')
  })
})
