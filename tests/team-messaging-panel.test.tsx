import { beforeEach as beforeForegroundCase } from 'vitest'
import { resetTeamTimelineCache } from '../src/client/team-timeline-cache.js'
beforeForegroundCase(() => { resetTeamTimelineCache(); vi.spyOn(document, 'hasFocus').mockReturnValue(true) })
import { ArkmeArticlePicker } from '../src/client/ArkmeArticlePicker.js'
import { ArkmeComposerResourcePicker } from '../src/client/ArkmeComposerResourcePicker.js'
import {ArkmeRecordInputCaptureOwner} from '../src/client/record-input-capture.js'
import * as recordLocation from '../src/client/record-capture-location.js'
import {ArkmeComposerTargetPreview} from '../src/client/ArkmeComposerTargetPreview.js'
import {liveTeamSnapshotStack} from './fixtures/team-snapshot-live.js'
import { socialAccessStore } from '../src/client/social-access-store.js'
import * as socialActionGuard from '../src/client/social-action-guard.js'
import { TeamConversationTools } from '../src/client/TeamConversationTools.js'
import { TeamWorkspaceDirectory } from '../src/client/TeamWorkspaceDirectory.js'
import { TeamPublicCardDialog } from '../src/client/TeamPublicCardDialog.js'
vi.mock('../src/client/TeamPublicCardDialog.js', () => ({ TeamPublicCardDialog: () => <div data-team-public-card-test /> }))
import { ArkmeComposerInfoRow } from '../src/client/ArkmeComposerInfoRow.js'
import { ArkmeMessageSnapshotDialog } from '../src/client/ArkmeMessageSnapshotDialog.js'
import { ArkmeMessageSelectionBar } from '../src/client/ArkmeMessageSelectionBar.js'
import { ArkmeTimelineDetailDrawer } from '../src/client/ArkmeNoteDetails.js'
import { ArkmeDetailExtensionInput } from '../src/client/ArkmeDetailExtensionInput.js'
import { TeamMessageDetail } from '../src/client/TeamMessageDetail.js'
import { TeamVisitorRecords } from '../src/client/TeamVisitorRecords.js'
import { ArkmeMemberProfileCard } from '../src/client/ArkmeChatMemberActions.js'
import { ArkmeDetailShell } from '../src/client/ArkmeDetailShell.js'
import { createRoot } from 'react-dom/client'
// @vitest-environment jsdom
import { ArkmeRichText } from '../src/client/ArkmeRichText.js'
import { ArkmeMuteIcon } from '../src/client/ArkmeMuteIcon.js'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import { arkmeEmojiById } from '../src/client/arkme-emoji.js'
import { ArkmeComposerSendButton } from '../src/client/ArkmeComposerSendButton.js'
import { ArkmeSendTaskStatus } from '../src/client/ArkmeSendTaskStatus.js'
import { ArkmeRichComposerInput } from '../src/client/ArkmeRichComposerInput.js'
import { TeamConversationMessage } from '../src/client/TeamConversationMessage.js'
import { ArkmeAttachmentDraftTile } from '../src/client/ArkmeRichContent.js'
import { ArkmeConfirmDialog } from '../src/client/ArkmeConfirmDialog.js'
import { ArkmeReadReceiptPanel } from '../src/client/ArkmeReadReceiptPanel.js'
import { ArkmeActionMenu } from '../src/client/ArkmeDshMenu.js'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
// Native MenuSurface portals its material backing; refs must be DOM Nodes.
const create: typeof createRenderer = (element, options) => createRenderer(element, {
  ...options,
  createNodeMock: node => {
    const ref = options?.createNodeMock?.(node)
      ?? (typeof node.type === 'string' ? document.createElement(node.type) : null)
    if (ref instanceof HTMLElement && 'data-menu-backing' in node.props) ref.setAttribute('data-menu-backing', '')
    return ref
  },
})
afterEach(() => { document.querySelectorAll('[data-menu-backing]').forEach(node => node.remove()) })
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamConversation, TeamMessage } from '../src/team-app-contract.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { invalidateTeamMessages, subscribeTeamMessageChanges } from '../src/client/team-messaging-events.js'

vi.mock('react-dom', async original => ({...await original<typeof import('react-dom')>(),createPortal:(children:unknown)=>children}))
const mocks = vi.hoisted(() => ({ call: vi.fn(), upload: vi.fn(), stage: vi.fn(), extensions: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
vi.mock('../src/sdk/index.js', () => ({ createArkmeSdk: () => ({ readTeamExtensions: mocks.extensions, upload: mocks.upload, fileCapabilities:async()=>({version:1,maxAttachments:9,maxFileBytes:1024,maxImageBytes:1024}),stageFile:mocks.stage,localFileUrl:(ref:string)=>`/local/${ref}` }) }))
import { TeamMessagingPanel, TeamConversationPane, TeamConversationRow } from '../src/client/TeamMessagingPanel.js'
import { conversationDirectoryStyles } from '../src/client/conversation-directory-presentation.js'
import { connectArkmeLocale } from '../src/client/locale.js'

import { readTeamDirectory, startTeamDirectory, refreshTeamDirectory } from '../src/client/team-conversation-directory.js'

const conversation: TeamConversation = { ref: 'conv', key: 'key', channel: { teamRef: 'team', name: '团队', jotmoId: 'arkme_cn', publicRef: 'a'.repeat(32), link: '', enabled: true, revision: 1, canManage: false }, side: 'external', lastSeq: 0, latestTeamReplySeq: 0, myReadSeq: 0, unread: 0, needsReply: false, blocked: false, revision: 1, updatedAt: 1 }
const storageKey = 'arkme.team.draft:test:11:key'
let renderer: ReactTestRenderer | undefined
const tick = async () => { await Promise.resolve(); await Promise.resolve() }

function accepted(overrides: Record<string, unknown> = {}) {
  const command = mocks.call.mock.calls.filter(v=>v[0]==='team.app.send.enqueue').at(-1)![1]
  return {...command,taskRef:'task',conversationKey:'key',createdAtMillis:Date.now(),state:'queued',files:[],attempts:0,nextAttemptAt:0,...overrides}
}

describe('Team send UI recovery', () => {
  beforeEach(() => {
    localStorage.clear(); mocks.call.mockReset()
    arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:11})
    socialAccessStore.confirm('test:11', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 16))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
    localStorage.setItem(storageKey, JSON.stringify({ text: '问题', assets: [] }))
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      throw new Error('network lost')
    })
  })
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; socialAccessStore.activate(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const mount = async (options?: Parameters<typeof create>[1]) => { await act(async () => { renderer = create(<TeamConversationPane conversation={conversation} accountKey="test:11" />, options); await tick() }) }
  const send = async () => { await act(async () => { renderer!.root.findByType(ArkmeComposerSendButton).props.onClick(); await tick() }) }

  it('starts an explicit conversation in the same commit before its sibling workspace read', async () => {
    mocks.call.mockImplementation(() => new Promise(() => {}))
    await act(async () => {
      renderer = create(<>
        <TeamWorkspaceDirectory accountKey="test:11" teamRef={conversation.channel.teamRef} channel={conversation.channel} onBack={() => {}} />
        <TeamMessagingPanel accountKey="test:11" intent={{ kind: 'conversation', conversation }} />
      </>)
      await tick()
    })
    const operations = mocks.call.mock.calls.map(([operation]) => operation)
    expect(operations.filter(operation => operation === 'team.app.timeline')).toHaveLength(1)
    expect(operations).toContain('team.app.workspace')
    expect(operations.indexOf('team.app.timeline')).toBeLessThan(operations.indexOf('team.app.workspace'))
  })

  it('switches and returns to explicit conversations without replaying an older intent on rerender', async () => {
    const next = { ...conversation, key: 'next', ref: 'next' }
    const reads: { ref: string; signal: AbortSignal }[] = []
    mocks.call.mockImplementation((operation: string, params: { conversationRef?: string }, signal: AbortSignal) => {
      if (operation === 'team.app.timeline') reads.push({ ref: params.conversationRef!, signal })
      return new Promise(() => {})
    })
    for (const target of [conversation, next, conversation]) {
      const intent = { kind: 'conversation' as const, conversation: target }
      await act(async () => {
        if (renderer) renderer.update(<TeamMessagingPanel accountKey="test:11" intent={intent} />)
        else renderer = create(<TeamMessagingPanel accountKey="test:11" intent={intent} />)
        await tick()
      })
      const count = reads.length
      await act(async () => { renderer!.update(<TeamMessagingPanel accountKey="test:11" intent={{ ...intent }} />); await tick() })
      expect(reads).toHaveLength(count)
      expect(renderer!.root.findByType(TeamConversationPane).props.conversation).toBe(target)
    }
    expect(reads.map(read => read.ref)).toEqual([conversation.ref, next.ref, conversation.ref])
    expect(reads.map(read => read.signal.aborted)).toEqual([true, true, false])
    await act(async () => renderer!.update(<TeamMessagingPanel accountKey="test:12" intent={{ kind: 'conversation', conversation }} />))
    expect(reads.map(read => read.signal.aborted)).toEqual([true, true, true, false])
    expect(renderer!.root.findByType(TeamConversationPane).props.accountKey).toBe('test:12')
  })

  it.each(['link', 'official'] as const)('keeps %s opening results scoped to the current intent', async kind => {
    const reads: { signal: AbortSignal; resolve(value: unknown): void }[] = []
    mocks.call.mockImplementation((operation: string, _params: unknown, signal: AbortSignal) => {
      if (operation === 'team.app.official') return Promise.resolve(conversation.channel)
      if (operation === 'team.app.open') return new Promise(resolve => { reads.push({ signal, resolve }) })
      return new Promise(() => {})
    })
    const opening = kind === 'link' ? { kind, publicRef: 'b'.repeat(32) } : { kind }
    await act(async () => { renderer = create(<TeamMessagingPanel accountKey="test:11" intent={opening} />); await tick() })
    expect(reads).toHaveLength(1)
    expect(renderer!.root.findAllByType(TeamConversationPane)).toHaveLength(0)
    await act(async () => renderer!.update(<TeamMessagingPanel accountKey="test:11" intent={{ kind: 'conversation', conversation }} />))
    expect(reads[0]!.signal.aborted).toBe(true)
    const other = { ...conversation, key: 'opened', ref: 'opened' }
    await act(async () => { reads[0]!.resolve({ channel: conversation.channel, conversation: other }); await tick() })
    expect(renderer!.root.findByType(TeamConversationPane).props.conversation).toBe(conversation)
    const current = { ...opening }
    await act(async () => { renderer!.update(<TeamMessagingPanel accountKey="test:11" intent={current} />); await tick() })
    expect(renderer!.root.findAllByType(TeamConversationPane)).toHaveLength(0)
    await act(async () => { reads[1]!.resolve({ channel: conversation.channel, conversation: other }); await tick() })
    expect(renderer!.root.findByType(TeamConversationPane).props.conversation).toBe(other)
    await act(async () => renderer!.update(<TeamMessagingPanel accountKey="test:11" intent={current} />))
    expect(reads).toHaveLength(2)
    expect(renderer!.root.findByType(TeamConversationPane).props.conversation).toBe(other)
    await act(async () => { renderer!.update(<TeamMessagingPanel accountKey="test:12" intent={current} />); await tick() })
    expect(renderer!.root.findAllByType(TeamConversationPane)).toHaveLength(0)
    expect(reads).toHaveLength(3)
    await act(async () => renderer!.unmount()); renderer = undefined
    expect(reads[2]!.signal.aborted).toBe(true)
  })

  it('starts the first timeline read before mounted ancillary reads', async () => {
    // Keep every read pending so response timing cannot affect the observed
    // mount order. Use the real Pane hooks and child components.
    mocks.call.mockImplementation(() => new Promise(() => {}))
    await mount()
    const operations = mocks.call.mock.calls.map(([operation]) => operation)
    expect(operations).toEqual(expect.arrayContaining([
      'team.app.timeline', 'team.app.send.tasks',
      'team.app.local-mark.capabilities', 'team.app.snapshot.capabilities',
    ]))
    expect(operations.filter(operation => operation === 'team.app.timeline')).toHaveLength(1)
    expect(operations.slice(0, operations.indexOf('team.app.timeline'))).toEqual([])
    for (const operation of ['team.app.snapshot.capabilities', 'provider.capabilities', 'settings.background-sound.get']) {
      expect(mocks.call.mock.calls.find(([op]) => op === operation)?.[3]).toEqual({ priority: 'background' })
    }
  })

  it('keeps the delivery owner first read on entry and refreshes it only on later recovery', async () => {
    const base = mocks.call.getMockImplementation()!
    const reads: AbortSignal[] = []
    mocks.call.mockImplementation((op: string, params: unknown, signal: AbortSignal) => {
      if (op !== 'team.app.send.tasks') return base(op, params, signal)
      reads.push(signal)
      return new Promise(() => {})
    })
    await mount()
    expect(reads).toHaveLength(1)
    expect(reads[0]!.aborted).toBe(false)
    expect(mocks.call.mock.calls.filter(([op]) => op === 'team.app.timeline')).toHaveLength(1)
    await act(async () => { window.dispatchEvent(new Event('focus')); await tick() })
    expect(reads).toHaveLength(2)
    expect(reads[0]!.aborted).toBe(true)
    expect(reads[1]!.aborted).toBe(false)
    expect(mocks.call.mock.calls.filter(([op]) => op === 'team.app.timeline')).toHaveLength(2)
    await act(async () => renderer!.unmount()); renderer = undefined
    expect(reads[1]!.aborted).toBe(true)
  })

  it.each(['team', 'external'] as const)('keeps the %s panel readable after a send ACK while the timeline refresh is pending', async side => {
    const current: TeamConversation = {
      ...conversation, side, lastSeq: 2, revision: 2,
      preview: { text: '上一条消息', status: 'available', hasMedia: false, templateKind: 1 },
    }
    const own: TeamMessage = {
      key: 'own', ref: 'own-ref', seq: 1, revision: 1, side, sender: { nickname: '我' },
      own: true, state: 'published', createdAt: 1, canEdit: false, canDelete: false, version: 1,
      contentStatus: 'available', content: { template_kind: 1, text_content: '我之前发的消息' }, media: [],
    }
    const peer: TeamMessage = {
      ...own, key: 'peer', ref: 'peer-ref', seq: 2, side: side === 'team' ? 'external' : 'team',
      own: false, sender: { nickname: '对方' }, content: { template_kind: 1, text_content: '上一条消息' },
    }
    const ack: TeamMessage = {
      ...own, key: 'sent', ref: 'sent-ref', seq: 3, createdAt: Date.now(), version: 0, contentStatus: '', content: undefined,
    }
    const published = { ...current, lastSeq: 3, revision: 3, preview: { ...current.preview!, text: '问题' } }
    let sent = false
    const pending: Array<(page: unknown) => void> = []
    mocks.call.mockImplementation(async (op, params) => {
      if (op === 'team.app.conversations') return { items: params.side === side ? [sent ? published : current] : [], hasMore: false }
      if (op === 'team.app.timeline') {
        if (sent) return new Promise(resolve => pending.push(resolve))
        return { conversation: current, messages: [own, peer], hasMore: false, beforeSeq: 1 }
      }
      if (op === 'team.app.send.enqueue') {
        sent = true
        return accepted({ state: 'sent', message: ack })
      }
      return []
    })
    const stop = startTeamDirectory('test:11')
    try {
      await act(async () => {
        renderer = create(<TeamMessagingPanel accountKey="test:11" intent={{ kind: 'conversation', conversation: current }} />)
        await tick()
      })
      const rows = () => renderer!.root.findAllByType(TeamConversationMessage).map(row => row.props.message as TeamMessage)
      expect(rows().map(row => row.content?.text_content)).toEqual(['我之前发的消息', '上一条消息'])
      await send()
      expect(pending).toHaveLength(1)
      expect(rows().map(row => row.content?.text_content)).toEqual(['我之前发的消息', '上一条消息', '问题'])
      expect(JSON.stringify(renderer!.toJSON())).not.toContain('内容当前不可用')
      expect(readTeamDirectory('test:11').items.find(row => row.key === current.key)?.preview?.text).toBe('问题')
      await act(async () => {
        const messages = [own, peer, { ...ack, contentStatus: 'available', version: 1, content: { template_kind: 1, text_content: '问题' } }]
        for (const resolve of pending) resolve({ conversation: published, messages, hasMore: false, beforeSeq: 1 })
        await tick()
      })
      expect(rows().map(row => [row.key, row.version])).toEqual([['own', 1], ['peer', 1], ['sent', 1]])
    } finally {
      await act(async () => { stop() })
    }
  })

  it.each(['recall', 'edit', 'delete', 'unreadable-ack', 'locate-denied'] as const)('keeps unrelated message material while confirming %s', async operation => {
    const current: TeamConversation = { ...conversation, side:'team', lastSeq:2, revision:2 }
    const own: TeamMessage = {
      key:'own', ref:'own-ref', seq:1, revision:1, side:'team', sender:{nickname:'我'}, own:true, state:'published',
      createdAt:Date.now(), canEdit:true, canDelete:true, canRecall:true, version:1, contentStatus:'available',
      content:{template_kind:1,text_content:'被操作消息'}, media:[],
    }
    const peer: TeamMessage = { ...own, key:'peer',ref:'peer-ref',seq:2, side:'external', own:false, canEdit:false, canDelete:false, canRecall:false, sender:{nickname:'访客'},content:{template_kind:1,text_content:'无关消息正文'} }
    const recalled:TeamMessage = {...own,state:'recalled',revision:2,content:undefined,contentStatus:'recalled',version:0}
    const edited:TeamMessage = {...own,version:2,revision:2,content:{template_kind:1,text_content:'编辑后的新正文'}}
    const denied:TeamMessage = {...own,key:'denied',ref:'denied-ref',seq:3,content:undefined,contentStatus:'unavailable',version:0}
    let mutated=false, reads=0
    const timeline=(messages:TeamMessage[])=>({conversation:current,messages,hasMore:false,beforeSeq:1})
    mocks.call.mockImplementation(async op => {
      if (op==='team.app.timeline') {
        if (!mutated) return timeline([own,peer])
        reads++
        if (reads===1 && operation==='edit') return timeline([edited,peer])
        if (reads===1 && operation==='delete') return timeline([peer])
        return new Promise(()=>{})
      }
      if (op==='team.app.preflight') return [own]
      if (op==='team.app.locate') {
        mutated=true
        throw Object.assign(new Error('原消息无权访问'), { body: { code: 'team-not_accessible' } })
      }
      if (op==='team.app.recall') { mutated=true; return {message:recalled,changed:true} }
      if (op==='team.app.edit'||op==='team.app.delete') { mutated=true; return {} }
      if (op==='team.app.send.enqueue') { mutated=true; return accepted({state:'sent',message:denied}) }
      return []
    })
    await act(async()=>{ renderer=create(<TeamMessagingPanel accountKey="test:11" intent={{kind:'conversation',conversation:current}}/>); await tick() })
    const row = (key:string) => renderer!.root.findAllByType(TeamConversationMessage).find(node=>node.props.message.key===key)!
    expect(row('peer').props.message.content?.text_content).toBe('无关消息正文')
    if (operation==='recall') {
      await act(async()=>row('own').props.onRecall())
      await act(async()=>{renderer!.root.findByType(ArkmeConfirmDialog).props.onConfirm();await tick()})
      expect(row('own').props.message.state).toBe('recalled')
    } else if (operation==='edit') {
      await act(async()=>row('own').props.onEdit())
      await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('编辑后的新正文'))
      await send()
      expect(mocks.call.mock.calls.some(([op])=>op==='team.app.edit')).toBe(true)
    } else if (operation==='delete') {
      await act(async()=>row('own').props.onSelect())
      await act(async()=>renderer!.root.findByType(ArkmeMessageSelectionBar).props.actions.find((action:{id:string})=>action.id==='delete').onSelect())
      await act(async()=>{renderer!.root.findByType(ArkmeConfirmDialog).props.onConfirm();await tick()})
      expect(mocks.call.mock.calls.some(([op])=>op==='team.app.delete')).toBe(true)
    } else if (operation==='locate-denied') {
      const locate = renderer!.root.findByType(TeamConversationTools).props.onLocate
      await act(async()=>{
        await expect(locate(own, new AbortController().signal)).rejects.toThrow('原消息无权访问')
      })
      expect(row('own').props.message.content).toBeUndefined()
    } else {
      await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('要发送的正文'))
      await send()
      expect(mocks.call.mock.calls.some(([op])=>op==='team.app.send.enqueue')).toBe(true)
    }
    expect(reads).toBe(1)
    expect(row('peer').props.message).toMatchObject({contentStatus:'available',content:{text_content:'无关消息正文'}})
    if (operation==='unreadable-ack') expect(row('denied').props.message.content).toBeUndefined()
  })

  it('offers four composer sources and adds cloud files without sending the normal draft', async () => {
    const base = mocks.call.getMockImplementation()!
    mocks.call.mockImplementation(async (op: string, params: unknown) => op === 'composer.resources.list' ? { items: [], hasMore: false } : base(op, params))
    await mount()
    act(() => renderer!.root.findByProps({ 'aria-label': '添加内容' }).props.onClick())
    const actions = renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '添加内容')!.props.actions.filter(Boolean)
    expect(actions.map((action: { label: string }) => action.label)).toEqual(['本地文件', '云端文件', '即我文档', '视图库'])
    act(() => actions.find((action: { id: string }) => action.id === 'cloud').onSelect())
    const picker = renderer!.root.findByType(ArkmeComposerResourcePicker)
    act(() => { picker.props.onSelect([{ key: 'cloud', recordUid: 'r', asset: { fileAssetUid: 'cloud', fileName: '文件.pdf', mimeType: 'application/pdf', size: 1, fileKind: 4 }, sendAtMillis: 1 }]); picker.props.onClose() })
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ text: '问题', assets: [{ fileAssetUid: 'cloud' }] })
    expect(mocks.call.mock.calls.some(([op]) => op === 'team.app.send.enqueue')).toBe(false)
  })

  it('keeps a new document ACK readable after reconnect and preserves text typed during preparation', async () => {
    let finish!: (value: unknown) => void
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      if (op === 'sources.self-target') return { sourceRef: 'self' }
      if (op === 'search.scene') return { items: [], hasMore: false }
      if (op === 'composer.document.prepare') return new Promise(resolve => { finish = resolve })
      if (op === 'team.app.send.enqueue') return accepted({state:'sent',message:{
        ref:'doc-ref',key:'doc',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,
        state:'published',createdAt:Date.now(),canEdit:false,canDelete:false,version:0,contentStatus:'',media:[],
      }})
      if (op === 'team.app.send.tasks') return []
      throw new Error(op)
    })
    await mount()
    act(() => renderer!.root.findByProps({ 'aria-label': '添加内容' }).props.onClick())
    const actions = renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '添加内容')!.props.actions.filter(Boolean)
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    act(() => actions.find((action: { id: string }) => action.id === 'document').onSelect())
    const picker = renderer!.root.findByType(ArkmeArticlePicker)
    act(() => { picker.props.onSelect({ kind: 'existing', detail: { itemUid: 'document', title: '文档标题', textContent: '全文', version: 3, sourceRef: 'self' }, messageActionRef: 'action' }); picker.props.onClose() })
    await send()
    expect(finish).toBeTypeOf('function')
    act(() => renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条普通消息'))
    await act(async () => { finish({ content: { title: '文档标题', text_content: '全文', template_kind: 1, display_kind: 1 }, fileRefs: [] }); await tick(); await tick() })
    expect(mocks.call.mock.calls.find(([op]) => op === 'team.app.send.enqueue')?.[1]).toMatchObject({ content: { display_kind: 1, title: '文档标题', text_content: '全文' }, fileRefs: [] })
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ text: '下一条普通消息', assets: [] })
    expect(JSON.parse(localStorage.getItem(storageKey)!).document).toBeUndefined()
    expect(mocks.call.mock.calls.some(([op]) => op === 'source.long-article.publish')).toBe(false)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message).toMatchObject({
      key:'doc',contentStatus:'available',content:{text_content:'全文'},
    })
  })

  it.each(['editing','next-draft'] as const)('inserts and deletes a structured mention in the %s without changing an accepted command',async mode=>{
    const visitor={nickname:'访客',personRef:'sealed-visitor',personKey:'visitor'}
    const current={...conversation,side:'team' as const,visitor}
    const message:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'team',sender:{nickname:'自己',isMe:true},own:true,state:'published',createdAt:1,canEdit:true,canDelete:true,version:1,contentStatus:'available',media:[],content:{template_kind:1,text_content:'原消息'}}
    const external:TeamMessage={...message,key:'visitor',ref:'visitor-ref',seq:2,side:'external',sender:visitor,own:false,canEdit:false}
    let release!: (value:unknown)=>void
    mocks.call.mockImplementation(async op=>{
      if(op==='team.app.timeline')return {conversation:current,messages:[message,external],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue')return new Promise(resolve=>{release=resolve})
      throw new Error('unavailable')
    })
    await act(async()=>{renderer=create(<TeamConversationPane conversation={current} accountKey="test:11" />);await tick()})
    if(mode==='editing')await act(async()=>renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.key==='own')!.props.onEdit())
    else await send()
    const avatar=renderer!.root.findAllByProps({'aria-label':'访客 的用户卡片'}).find(node=>node.type==='button')!
    await act(async()=>avatar.props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:0,clientY:0}))
    const mention=renderer!.root.findAllByType(ArkmeActionMenu).flatMap(node=>node.props.actions).find(action=>action.id==='mention')!
    await act(async()=>{mention.onSelect();await tick()})
    const input=renderer!.root.findByType(ArkmeRichComposerInput)
    expect(input.props.value).toContain('@访客')
    expect(input.props.mentions).toEqual([expect.objectContaining({mentionRef:'sealed-visitor'})])
    if(mode==='next-draft'){
      expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')![1].content).toEqual({text_content:'问题',template_kind:1})
      await act(async()=>{release(accepted());await tick()})
      expect(JSON.parse(localStorage.getItem(storageKey)!).mentions).toEqual([expect.objectContaining({personRef:'sealed-visitor'})])
    }
    const caret = input.props.mentions[0].startIndex
    const preventDefault = vi.fn()
    await act(async () => input.props.onKeyDown({key:'Backspace',nativeEvent:{isComposing:true},preventDefault}))
    expect(preventDefault).not.toHaveBeenCalled()
    expect(input.props.value).toContain('@访客')

    await act(async () => input.props.onKeyDown({key:'Backspace',nativeEvent:{},preventDefault}))
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(input.props.value).toBe(mode === 'editing' ? '原消息' : '')
    expect(input.props.mentions).toEqual([])
    expect(input.props.selectionRequest).toEqual({text:input.props.value,start:caret,end:caret})
  })

  it.each(['paused', 'blocked'] as const)('preserves the extension draft if the conversation becomes %s during phone preflight', async reason => {
    const reply = {messageRef:'parent-ref',messageKey:'parent',version:3,text:'原文',senderName:'同事'}
    localStorage.setItem(storageKey, JSON.stringify({text:'待发送',assets:[],reply}))
    let current = conversation, release!: () => void
    mocks.call.mockImplementation(async op => op === 'team.app.timeline'
      ? {conversation:current,messages:[],hasMore:false,beforeSeq:0}
      : op === 'team.app.send.enqueue' ? accepted() : [])
    await mount()
    vi.spyOn(socialActionGuard, 'requirePhoneForSocialAction').mockImplementation(() => new Promise(resolve => {release = resolve}))
    await send()
    current = {...conversation, blocked:reason === 'blocked', channel:{...conversation.channel,enabled:reason !== 'paused'}}
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    await act(async () => { release(); await tick() })
    expect(mocks.call.mock.calls.filter(([op]) => op === 'team.app.send.enqueue')).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({text:'待发送',assets:[],reply})
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('待发送')
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
  })

  it('retains the open detail and independent replies while its timeline source is revalidating', async () => {
    const source:TeamMessage={key:'source',ref:'source-ref',seq:1,revision:1,side:'external',sender:{nickname:'访客'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[],content:{template_kind:1,text_content:'原文'}}
    const child={...source,key:'child',ref:'child-ref',seq:2,content:{template_kind:1,text_content:'独立子回复'}}
    mocks.extensions.mockResolvedValue({message:source,items:[child],totalCount:1,hasMore:false,nextSeq:2,throughSeq:2})
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[source],hasMore:false,beforeSeq:0}:[])
    await mount()
    await act(async()=>{renderer!.root.findByType(TeamConversationMessage).props.onDetail();await tick()})
    const detail=renderer!.root.findByType(TeamMessageDetail)
    const reply=renderer!.root.findByProps({'data-team-extension-item':'child'})
    const input=renderer!.root.findByProps({'data-team-composer':'message'}).findByType(ArkmeRichComposerInput)
    mocks.extensions.mockImplementation(()=>new Promise(()=>{}))
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?await new Promise(()=>{}):[])
    await act(async()=>invalidateTeamMessages('test:11',false,{kind:'team.message.changed',messageKey:'source',conversationKeys:['key']}))
    expect(renderer!.root.findAllByType(TeamMessageDetail)).toHaveLength(1)
    expect(renderer!.root.findByType(TeamMessageDetail)).toBe(detail)
    expect(renderer!.root.findByProps({'data-team-extension-item':'child'})).toBe(reply)
    expect(renderer!.root.findByProps({'data-team-composer':'message'}).findByType(ArkmeRichComposerInput)).toBe(input)
  })

  it('keeps a just-sent body for its publication/older hints, but invalidates a newer occurrence revision',async()=>{
    let sent=false
    mocks.call.mockImplementation(async op=>{
      if(op==='team.app.timeline')return sent?await new Promise(()=>{}):{conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue'){
        sent=true
        return accepted({state:'sent',message:{key:'own',ref:'own-ref',seq:1,revision:2,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,media:[],version:0,contentStatus:''}})
      }
      return []
    })
    await mount();await send()
    const row=()=>renderer!.root.findByType(TeamConversationMessage)
    expect(row().props.message.content.text_content).toBe('问题')
    for(const revision of [2,1,2]){
      await act(async()=>{invalidateTeamMessages('test:11',false,{kind:'team.message.changed',messageKey:'own',conversationKeys:['key'],messageRevision:revision,sequence:1});await tick()})
      expect(row().props.message.content?.text_content).toBe('问题')
    }
    await act(async()=>{invalidateTeamMessages('test:11',false,{kind:'team.message.changed',messageKey:'own',conversationKeys:['key'],messageRevision:3,sequence:1});await tick()})
    expect(row().props.message.content).toBeUndefined()
    expect(row().props.message.contentStatus).toBe('revalidating')
  })

  it('does not restore draft material when a newer source change arrives before the send ACK', async () => {
    let sent=false, finish!:(value:unknown)=>void
    mocks.call.mockImplementation(async op=>{
      if(op==='team.app.timeline')return sent?await new Promise(()=>{}):{conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue'){sent=true;return new Promise(resolve=>{finish=resolve})}
      return []
    })
    await mount();await send()
    await act(async()=>{invalidateTeamMessages('test:11',false,{kind:'team.message.changed',messageKey:'own',conversationKeys:['key'],messageRevision:3,sequence:1});await tick()})
    await act(async()=>{finish(accepted({state:'sent',message:{key:'own',ref:'own-ref',seq:1,revision:2,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,media:[],version:0,contentStatus:''}}));await tick()})
    const row=renderer!.root.findByType(TeamConversationMessage)
    expect(row.props.message.content).toBeUndefined()
    expect(row.props.message.contentStatus).toBe('revalidating')
  })
  it('does not supplement an explicitly unavailable recovery ACK with the send draft', async () => {
    let sent=false
    mocks.call.mockImplementation(async op=>{
      if(op==='team.app.timeline')return sent?await new Promise(()=>{}):{conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue'){
        sent=true
        return accepted({state:'sent',message:{key:'own',ref:'own-ref',seq:1,revision:3,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,media:[],version:0,contentStatus:'unavailable'}})
      }
      return []
    })
    await mount();await send()
    const row=renderer!.root.findByType(TeamConversationMessage)
    expect(row.props.message.content).toBeUndefined()
    expect(row.props.message.contentStatus).toBe('unavailable')
  })
  it('binds the focused nested extension when sending from its detail composer', async () => {
    const source: TeamMessage = {key:'source',ref:'source-ref',seq:1,revision:1,side:'external',sender:{nickname:'访客'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[],content:{template_kind:1,text_content:'原文'}}
    const child = {...source,key:'child',ref:'child-ref',seq:2,content:{template_kind:1,text_content:'子层正文'}}
    mocks.extensions.mockImplementation(async (_conversation,ref) => ({message:ref==='child-ref'?child:source,items:ref==='child-ref'?[]:[child],totalCount:ref==='child-ref'?0:1,hasMore:false,nextSeq:2,throughSeq:2}))
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? {conversation,messages:[source],hasMore:false,beforeSeq:0} : op === 'team.app.send.enqueue' ? accepted() : [])
    await mount()
    await act(async () => { renderer!.root.findByType(TeamConversationMessage).props.onDetail(); await tick() })
    await act(async () => { renderer!.root.findByProps({'data-team-extension-item':'child'}).props.onClick(); await tick() })
    const reply = renderer!.root.findByType(TeamMessageDetail).findByType(ArkmeTimelineDetailDrawer).findByType(ArkmeDetailExtensionInput)
    await act(async () => reply.findByType(ArkmeRichComposerInput).props.onTextChange('详情里的独立草稿'))
    await act(async () => { reply.findByProps({ 'aria-label': '发送延展' }).props.onClick(); await tick() })
    expect(renderer!.root.findByProps({ 'data-team-composer': 'message' }).findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')?.[1].reply).toMatchObject({messageRef:'child-ref',messageKey:'child',version:1})
  })

  it('opens the shared team introduction from the external conversation badge without changing its draft', async () => {
    await mount()
    const badge = renderer!.root.findByProps({ 'aria-label': '查看团队资料与功能介绍' })
    await act(async () => badge.props.onClick())
    const card = renderer!.root.findByType(TeamPublicCardDialog)
    expect(card.props.currentChannel).toEqual(conversation.channel)
    expect(card.props.accountKey).toBe('test:11')
    expect(JSON.parse(localStorage.getItem(storageKey)!).text).toBe('问题')
    expect(renderer!.root.findByType(TeamConversationTools).props.overlayOpen).toBe(true)
    await act(async () => card.props.onClose())
    expect(renderer!.root.findAllByType(TeamPublicCardDialog)).toHaveLength(0)
    expect(mocks.call.mock.calls.some(([op]) => ['team.app.open', 'team.app.create', 'team.app.send.enqueue'].includes(op))).toBe(false)
  })

  it('does not attach an external team promotion badge to the visitor name on the team side', async () => {
    const own = { ...conversation, side: 'team' as const, visitor: { nickname: '客户' } }
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? { conversation: own, messages: [], hasMore: false, beforeSeq: 0 } : [])
    await act(async () => { renderer = create(<TeamConversationPane conversation={own} accountKey="test:11" />) })
    expect(renderer!.root.findAllByProps({ 'aria-label': '查看团队资料与功能介绍' })).toHaveLength(0)
  })

  it('persists a reply draft across remount, enqueues the original reference and clears only the accepted reply', async () => {
    const parent: TeamMessage = {ref:'parent-ref',key:'parent',seq:1,revision:1,side:'team',sender:{nickname:'同事'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',content:{text_content:'需要回复的问题',template_kind:1},media:[]}
    mocks.call.mockImplementation(async op => {
      if(op==='team.app.timeline')return {conversation,messages:[parent],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue')return accepted()
      return []
    })
    await mount()
    await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onReply())
    expect(JSON.parse(localStorage.getItem(storageKey)!).reply).toMatchObject({messageRef:'parent-ref',messageKey:'parent',version:1,text:'需要回复的问题'})
    expect(renderer!.root.findByProps({'data-arkme-composer-extension-target':'true'})).toBeDefined()
    await act(async()=>renderer!.unmount());await mount()
    expect(renderer!.root.findByProps({'data-arkme-composer-extension-target':'true'})).toBeDefined()
    await send()
    expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')?.[1]).toMatchObject({reply:{messageRef:'parent-ref',version:1}})
    expect(JSON.parse(localStorage.getItem(storageKey)!).reply).toBeUndefined()
    expect(renderer!.root.findAllByProps({'data-arkme-composer-extension-target':'true'})).toHaveLength(0)
  })
  it('joins the Team extension target to the same input card shape as private chat', async () => {
    localStorage.setItem(storageKey, JSON.stringify({text:'下一条',assets:[],reply:{messageRef:'parent',messageKey:'parent',version:1,text:'原文',senderName:'同事'}}))
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<TeamConversationPane conversation={conversation} accountKey="test:11" />); await tick() })
      const target = host.querySelector('[data-arkme-composer-extension-target]')!
      const card = host.querySelector<HTMLElement>('[data-arkme-primary-composer]')!
      expect(target.nextElementSibling).toBe(card)
      expect(card.style.borderRadius).toBe('0 0 15px 15px')
      expect(card.style.borderTopWidth).toBe('0px')
      expect(card.style.borderColor).not.toBe('transparent')
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="取消延展"]')!.click(); await tick() })
      expect(host.querySelector('[data-arkme-composer-extension-target]')).toBeNull()
      expect(card.style.borderRadius).toBe('15px')
      expect(card.style.borderTopWidth).toBe('1px')
      expect(host.querySelector('[contenteditable]')?.textContent).toBe('下一条')
    } finally { await act(async () => root.unmount()); host.remove() }
  })

  it.each([['team',false],['external',false],['team',true],['external',true]] as const)('%s consumes the extension immediately and keeps it through a minimal sent ACK and delayed refresh (quote=%s)', async (side, quoted) => {
    const current = {...conversation,side}
    const quote = {version:1 as const,projection:'arkme-text-v1' as const,sourceDigest:'a'.repeat(64),recordVersion:3,start:0,end:4,text:'延展原文',prefix:'',suffix:''}
    const reply = {messageRef:'parent-ref',messageKey:'parent',version:3,text:'延展原文',senderName:'同事',media:[],...(quoted ? {quote} : {})}
    localStorage.setItem(storageKey,JSON.stringify({text:'本条延展',assets:[],reply}))
    let release!: (value: unknown) => void
    let tasks: ReturnType<typeof accepted>[] = []
    mocks.call.mockImplementation(async op => {
      if (op === 'team.app.timeline') return {conversation:current,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.tasks') return tasks
      if (op === 'team.app.send.enqueue') return new Promise(resolve => { release = resolve })
      return []
    })
    await act(async () => { renderer = create(<TeamConversationPane conversation={current} accountKey="test:11" />); await tick() })
    await send()
    const stored = () => JSON.parse(localStorage.getItem(storageKey)!)
    expect(stored().reply).toBeUndefined()
    expect(stored().attempt.reply).toEqual(reply)
    expect(stored().text).toBe('')
    expect(renderer!.root.findAllByProps({'data-arkme-composer-extension-target':'true'})).toHaveLength(0)
    const outgoing = () => renderer!.root.findByType(TeamConversationMessage).props.message
    expect(outgoing().reply).toMatchObject({key:'parent',version:3,text:'延展原文'})
    await act(async () => renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条普通消息'))
    await act(async () => {
      tasks = [accepted({state:'sent',message:{key:'sent',ref:'sent-ref',seq:2,revision:1,side,sender:{nickname:''},own:false,state:'published',createdAt:0,version:0,contentStatus:'',media:[],canEdit:false,canDelete:false}})]
      release(tasks[0]); await tick()
    })
    expect(outgoing().state).toBe('published')
    expect(outgoing().own).toBe(true)
    expect(outgoing().createdAt).toBeGreaterThan(0)
    expect(outgoing().reply).toMatchObject({key:'parent',version:3,text:'延展原文'})
    expect(outgoing().reply?.quote).toEqual(quoted ? quote : undefined)
    expect(stored().text).toBe('下一条普通消息')
    expect(stored().reply).toBeUndefined()
    await act(async () => {invalidateTeamMessages('test:11');await tick()})
    expect(outgoing().reply).toBeUndefined()
    expect(outgoing().content).toBeUndefined()
    expect(outgoing().contentStatus).toBe('revalidating')
    expect(stored().text).toBe('下一条普通消息')
  })

  it('replaces a locally retained parent with the authoritative unavailable preview', async () => {
    const reply = {messageRef:'parent-ref',messageKey:'parent',version:3,text:'撤权前的原文',senderName:'同事'}
    localStorage.setItem(storageKey,JSON.stringify({text:'回复正文',assets:[],reply}))
    const messages: TeamMessage[] = []
    let tasks: ReturnType<typeof accepted>[] = []
    mocks.call.mockImplementation(async op => {
      if (op === 'team.app.timeline') return {conversation,messages,hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.tasks') return tasks
      if (op === 'team.app.send.enqueue') {
        tasks = [accepted({state:'sent',message:{key:'sent',ref:'sent-ref',seq:2,revision:1,side:'external',sender:{nickname:''},own:false,state:'published',createdAt:0,version:0,contentStatus:'',media:[]}})]
        return tasks[0]
      }
      return []
    })
    await mount(); await send()
    const row = () => renderer!.root.findByType(TeamConversationMessage).props.message
    expect(row().reply?.text).toBe('撤权前的原文')
    messages.push({...row(),version:1,contentStatus:'available',reply:{ref:'parent-ref',key:'parent',seq:1,version:3,state:'unavailable',text:'',sender:{nickname:''}}})
    await act(async () => {invalidateTeamMessages('test:11');await tick()})
    expect(row().reply).toMatchObject({state:'unavailable',text:''})
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('撤权前的原文')
  })

  it('restores the consumed extension and text on explicit rejection without dropping the next draft', async () => {
    const reply = {messageRef:'parent-ref',messageKey:'parent',version:3,text:'原文',senderName:'同事'}
    localStorage.setItem(storageKey,JSON.stringify({text:'待发送',assets:[],reply}))
    let reject!: (reason: unknown) => void
    mocks.call.mockImplementation(async op => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.enqueue') return new Promise((_resolve,fail) => { reject = fail })
      return []
    })
    await mount(); await send()
    expect(renderer!.root.findAllByProps({'data-arkme-composer-extension-target':'true'})).toHaveLength(0)
    await act(async () => renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('继续输入'))
    await act(async () => { reject({body:{code:'team-channel_paused'}}); await tick() })
    const saved = JSON.parse(localStorage.getItem(storageKey)!)
    expect(saved.reply).toEqual(reply)
    expect(saved.text).toBe('待发送\n\n继续输入')
    expect(saved.attempt).toBeUndefined()
    expect(renderer!.root.findAllByProps({'data-arkme-composer-extension-target':'true'})).toHaveLength(1)
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
  })

  it('locates each history result in one authorized bounded window and recovers in that window', async () => {
    const old: TeamMessage = {ref:'old-ref',key:'old',seq:10,revision:1,side:'team',sender:{nickname:'同事'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[]}
    const head = {...old,key:'new',seq:1000000}, later = {...old,ref:'later-ref',key:'later',seq:60}
    mocks.call.mockImplementation(async (op,p) => op === 'team.app.locate'
      ? {conversation:{...conversation,lastSeq:1000000},messages:p.messageRef==='later-ref'?[later]:[old],hasMore:true,beforeSeq:p.messageRef==='later-ref'?60:10}
      : op === 'team.app.timeline' ? {conversation:{...conversation,lastSeq:1000000},messages:p.beforeSeq?[old]:[head],hasMore:!p.beforeSeq,beforeSeq:p.beforeSeq?10:1000000} : {})
    await mount()
    const tools=()=>renderer!.root.findByType(TeamConversationTools)
    const pages=mocks.call.mock.calls.filter(([op])=>op==='team.app.timeline').length
    await act(async()=>tools().props.onLocate(old,new AbortController().signal))
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('old')
    expect(mocks.call.mock.calls.filter(([op])=>op==='team.app.timeline')).toHaveLength(pages)
    expect(mocks.call).toHaveBeenCalledWith('team.app.locate',{conversationRef:'conv',messageRef:'old-ref'},expect.any(AbortSignal))
    await act(async()=>{invalidateTeamMessages('test:11');await tick()})
    expect(mocks.call.mock.calls.filter(([op])=>op==='team.app.timeline').at(-1)?.[1].beforeSeq).toBe(11)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('old')
    await act(async()=>tools().props.onLocate(later,new AbortController().signal))
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('later')
    expect(mocks.call.mock.calls.filter(([op])=>op==='team.app.locate')).toHaveLength(2)
    const latestButton=renderer!.root.findAllByType('button').find(node=>node.props['aria-label']==='回到最新')!
    await act(async()=>{latestButton.props.onClick();await tick()})
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('new')
  })
  it('does not replace the window after denied, unavailable or cancelled history location', async () => {
    const head: TeamMessage = {ref:'head-ref',key:'head',seq:1000000,revision:1,side:'team',sender:{nickname:'同事'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[]}
    let mode='denied',finish!:(page:unknown)=>void
    mocks.call.mockImplementation(async(op)=>{
      if(op==='team.app.locate'){
        if(mode==='denied')throw new Error('无权访问')
        if(mode==='cancelled')return new Promise(resolve=>{finish=resolve})
        return {conversation,messages:[{...head,key:'old',state:'withdrawn',contentStatus:'unavailable'}],hasMore:false,beforeSeq:0}
      }
      return op==='team.app.timeline'?{conversation,messages:[head],hasMore:false,beforeSeq:0}:{}
    })
    await mount()
    const locate=(signal:AbortSignal)=>renderer!.root.findByType(TeamConversationTools).props.onLocate({...head,ref:'old-ref',key:'old'},signal)
    await act(async()=>{await expect(locate(new AbortController().signal)).rejects.toThrow('无权访问')})
    mode='unavailable'
    await act(async()=>{await expect(locate(new AbortController().signal)).rejects.toThrow('原消息已删除')})
    mode='cancelled';const controller=new AbortController();let pending!:Promise<unknown>
    await act(async()=>{pending=locate(controller.signal);pending.catch(()=>{})})
    controller.abort()
    await act(async()=>{finish({conversation,messages:[{...head,key:'old'}],hasMore:false,beforeSeq:0});await expect(pending).rejects.toThrow()})
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('head')
  })
  it('does not render a zero cursor as message content in the live window', async () => {
    await mount()
    expect(renderer!.root.findByProps({className:'team-conversation-pane'}).children.filter(child=>typeof child==='string')).not.toContain('0')
  })
  it('can cancel extension without clearing the existing message draft', async () => {
    localStorage.setItem(storageKey,JSON.stringify({text:'已有草稿',assets:[],reply:{messageRef:'parent',messageKey:'parent',version:1,senderName:'同事',text:'问题'}}))
    await mount()
    await act(async()=>renderer!.root.findByProps({'aria-label':'取消延展'}).props.onClick())
    const saved = JSON.parse(localStorage.getItem(storageKey)!)
    expect(saved.text).toBe('已有草稿');expect(saved.reply).toBeUndefined()
  })
  it('shows a server reply after refresh and locates an earlier parent by pagination', async () => {
    const parent: TeamMessage = {ref:'parent-ref',key:'parent',seq:1,revision:1,side:'team',sender:{nickname:'同事'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',content:{text_content:'原文',template_kind:1},media:[]}
    const reply = {...parent,key:'reply',ref:'reply-ref',seq:10,reply:{ref:'parent-ref',key:'parent',seq:1,version:1,state:'available',text:'原文',sender:{nickname:'同事'}},content:{text_content:'回复',template_kind:1}}
    mocks.call.mockImplementation(async (op,p) => (op==='team.app.timeline'||op==='team.app.locate') ? {conversation:{...conversation,lastSeq:10},messages:op==='team.app.locate'?[parent]:p.beforeSeq?[parent]:[reply],hasMore:!p.beforeSeq,beforeSeq:p.beforeSeq?1:10} : [])
    await mount()
    expect(renderer!.root.findByType(TeamConversationMessage)).toBeDefined()
    await act(async()=>{await renderer!.root.findByType(TeamConversationMessage).props.onOpenReply();await tick()})
    await vi.waitFor(()=>expect(renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.key==='parent')?.props.message.key).toBe('parent'))
  })
  it('keeps the shared composer hint stable and preserves each draft timer across remount', async () => {
    localStorage.setItem(storageKey, JSON.stringify({ text: '', assets: [] }))
    await mount()
    const input = () => renderer!.root.findByType(ArkmeRichComposerInput)
    const stats = () => renderer!.root.findByType(ArkmeComposerInfoRow).props.children
    expect(stats().props.visible).toBe(false)
    await act(async () => input().props.onFocus())
    expect(renderer!.root.findByType(ArkmeComposerInfoRow).props.focused).toBe(true)
    expect(stats().props.textLength).toBe(0)
    await act(async () => input().props.onTextChange('你好🌱'))
    expect(stats().props.textLength).toBe(3)
    const start = stats().props.startedAtMillis
    expect(start).toBeGreaterThan(0)
    await act(async () => input().props.onBlur())
    expect(renderer!.root.findByType(ArkmeComposerInfoRow).props.focused).toBe(false)
    expect(JSON.parse(localStorage.getItem(storageKey)!).startedAtMillis).toBe(start)
    await act(async () => renderer!.unmount()); await mount()
    expect(stats().props.startedAtMillis).toBe(start)
    await act(async () => stats().props.onToggle())
    expect(localStorage.getItem('arkme.composer.show-input-time')).toBe('hidden')
    await act(async () => input().props.onTextChange(''))
    expect(stats().props.startedAtMillis).toBeUndefined()
  })

  it('freezes a failed attempt timer separately from the next draft and restores it on rejection', async () => {
    localStorage.setItem(storageKey, JSON.stringify({ text: '原草稿', assets: [], startedAtMillis: 1234 }))
    let reject!: (error: unknown) => void
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      if (op === 'team.app.send.enqueue') return new Promise((_resolve, fail) => { reject = fail })
      return []
    })
    await mount(); await send()
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.startedAtMillis).toBe(1234)
    expect(renderer!.root.findByType(ArkmeComposerInfoRow).props.children.props.startedAtMillis).toBeUndefined()
    await act(async () => reject({ body: { code: 'team-invalid_request' } }))
    expect(renderer!.root.findByType(ArkmeComposerInfoRow).props.children.props.startedAtMillis).toBe(1234)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('原草稿')
  })

  it('opens the common snapshot for own messages without requesting unrelated Chat record metadata', async () => {
    const own: TeamMessage = {key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1800000000000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'我的消息',template_kind:1},media:[]}
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? {conversation,messages:[own],hasMore:false,beforeSeq:0} : [])
    await mount()
    await act(async () => renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    const snapshot = renderer!.root.findByType(ArkmeMessageSnapshotDialog)
    expect(snapshot.props.createdAtMillis).toBeUndefined()
    expect(snapshot.props.metadataUnavailable).toBeUndefined()
    expect(snapshot.props.onEnableBackgroundSound).toBeTypeOf('function')
    expect(mocks.call.mock.calls.some(([op]) => op === 'team.app.snapshot.read')).toBe(true)
    expect(renderer!.root.findAllByType(TeamMessageDetail)).toHaveLength(0)
    expect(mocks.call.mock.calls.some(([op]) => op === 'source.message-snapshot.detail')).toBe(false)
    await act(async () => snapshot.props.onClose())
    expect(renderer!.root.findAllByType(ArkmeMessageSnapshotDialog)).toHaveLength(0)
  })

  it.each(['vip', 'svip', 'free', 'unknown', undefined] as const)('shows visitor %s with the private-chat star only on the team side', async memberType => {
    const visitor = { nickname: '访客', ...(memberType ? { memberType } : {}) }
    for (const side of ['team', 'external'] as const) {
      await act(async () => { renderer?.unmount(); renderer = create(<TeamConversationRow conversation={{ ...conversation, side, visitor }} onClick={() => {}} />) })
      const badges = renderer!.root.findAll(node => node.type === 'svg' && !!node.props['data-arkme-membership'])
      const visible = side === 'team' && (memberType === 'vip' || memberType === 'svip')
      expect(badges).toHaveLength(visible ? 1 : 0)
      if (visible) {
        expect(badges[0]!.parent!.props['aria-label']).toBe(`${memberType.toUpperCase()} 会员`)
        expect(badges[0]!.props.width).toBe('13')
      }
    }
  })

  it.each(['team', 'external'] as const)('%s places the shared mute icon at the preview end, outside the avatar', async side => {
    const row = (muted: boolean) => <TeamConversationRow conversation={{ ...conversation, side,
      notificationPolicy: { muted, policyVersion: 1, notifyAfterSeq: 0 },
      preview: { status: 'available', text: '预览内容', hasMedia: false }, unread: 3,
    }} onClick={() => {}} />
    await act(async () => { renderer = create(row(true)) })
    const icon = renderer!.root.findByType(ArkmeMuteIcon)
    expect(icon.props.size).toBe(15)
    expect(icon.parent!.props.style).toMatchObject({ color: conversationDirectoryStyles.preview.color, flex: 'none', display: 'inline-flex' })
    expect(icon.parent!.parent!.props.style).toBe(conversationDirectoryStyles.chatBottom)
    expect(renderer!.root.findByProps({ style: conversationDirectoryStyles.sourceAvatarWrap }).findAllByType(ArkmeMuteIcon)).toHaveLength(0)
    expect(renderer!.root.findByProps({ style: conversationDirectoryStyles.mentionUnread }).children).toEqual(['3'])
    await act(async () => renderer!.update(row(false)))
    expect(renderer!.root.findAllByType(ArkmeMuteIcon)).toHaveLength(0)
  })

  it('refreshes the conversation title membership from the authorized timeline', async () => {
    const value = { ...conversation, side: 'team' as const, visitor: { nickname: '访客', memberType: 'vip' as const } }
    let fresh: TeamConversation = { ...value, visitor: { nickname: '访客', memberType: 'svip' } }
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? { conversation: fresh, messages: [], hasMore: false, beforeSeq: 0 } : [])
    await act(async () => { renderer = create(<TeamConversationPane conversation={value} accountKey="test:11" />); await tick() })
    const badges = () => renderer!.root.findByType('header').findAll(node => node.type === 'svg' && !!node.props['data-arkme-membership'])
    expect(badges()[0]!.props['data-arkme-membership']).toBe('svip')
    fresh = { ...value, visitor: { nickname: '访客', memberType: 'free' } }
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    expect(badges()).toHaveLength(0)
  })

  it('retains selected identities while hiding unverified material and disables operations until refreshed', async () => {
    const mine: TeamMessage = {ref:'own-ref',key:'own',seq:1,revision:1,side:'team',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'临时材料',template_kind:1},media:[]}
    let hold = false, release!: (value: unknown) => void
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? hold ? new Promise(resolve => { release = resolve }) : {conversation,messages:[mine],hasMore:false,beforeSeq:0} : [])
    await mount()
    await act(async () => renderer!.root.findByType(TeamConversationMessage).props.onSelect())
    hold = true
    await act(async () => {invalidateTeamMessages('test:11');await tick()})
    const bar = () => renderer!.root.findByType(ArkmeMessageSelectionBar)
    expect(bar().props.count).toBe(1)
    expect(bar().props.actions.filter((a:any) => a.id !== 'close').every((a:any) => a.disabled)).toBe(true)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content).toBeUndefined()
    await act(async () => {release({conversation,messages:[mine],hasMore:false,beforeSeq:0});await tick()})
    expect(bar().props.count).toBe(1)
    expect(bar().props.actions.find((a:any) => a.id==='copy').disabled).toBe(false)
  })

  it('recalls only after confirmation, retains the next draft and rejects a late published snapshot', async () => {
    const mine: TeamMessage = {ref:'own-ref',key:'own',seq:1,revision:1,side:'team',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canRecall:true,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'撤回目标',template_kind:1},media:[]}
    const sibling: TeamMessage = {...mine,ref:'stable-ref',key:'stable',seq:2,content:{text_content:'其他消息保持可读',template_kind:1}}
    let finishRecall!:(value:unknown)=>void
    mocks.call.mockImplementation(async op => op === 'team.app.timeline' ? {conversation,messages:[mine,sibling],hasMore:false,beforeSeq:0} : op === 'team.app.recall' ? new Promise(resolve=>{finishRecall=resolve}) : [])
    await mount()
    const row=(key:string)=>renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.key===key)!
    const stable=row('stable')
    const invalidated = vi.fn()
    const stop = subscribeTeamMessageChanges(invalidated)
    await act(async () => row('own').props.onRecall())
    expect(mocks.call.mock.calls.filter(c=>c[0]==='team.app.recall')).toHaveLength(0)
    await act(async () => {renderer!.root.findByType(ArkmeConfirmDialog).props.onConfirm();await tick()})
    expect(mocks.call.mock.calls.filter(c=>c[0]==='team.app.recall')).toHaveLength(1)
    expect(row('stable')).toBe(stable)
    expect(row('stable').props.message.content).toBe(sibling.content)
    await act(async () => {finishRecall({message:{...mine,state:'recalled',revision:2},changed:true});await tick()})
    expect(invalidated).toHaveBeenCalledWith('test:11',false,{kind:'team.message.changed',messageKey:'own',conversationKeys:[conversation.key]})
    stop()
    const shown = row('own').props.message
    expect(shown.state).toBe('recalled')
    expect(shown.content).toBeUndefined()
    expect(row('stable')).toBe(stable)
    expect(row('stable').props.message.content).toBe(sibling.content)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(renderer!.root.findAllByType(ArkmeConfirmDialog)).toHaveLength(0)
  })

  it('keeps unrelated message material mounted and invalidates only the changed occurrence',async()=>{
    const first:TeamMessage={ref:'first-ref',key:'first',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:true,canDelete:true,version:3,contentStatus:'available',content:{text_content:'正在阅读的原界面',template_kind:1},media:[]}
    const second={...first,ref:'second-ref',key:'second',seq:2}
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[first,second],hasMore:false,beforeSeq:0}:[])
    await mount()
    mocks.call.mockImplementation(op=>op==='team.app.timeline'?new Promise(()=>{}):Promise.resolve([]))
    const row=(key:string)=>renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.key===key)!.props.message
    await act(async()=>invalidateTeamMessages('test:11',false,{kind:'team.notification-policy.changed'}))
    expect(row('first').contentStatus).toBe('available')
    await act(async()=>invalidateTeamMessages('test:11',false,{kind:'team.message.changed',messageKey:'second',conversationKeys:[conversation.key]}))
    expect(row('first').contentStatus).toBe('available')
    expect(row('first').version).toBe(3)
    expect(row('second').contentStatus).toBe('revalidating')
    expect(row('second').content).toBeUndefined()
  })

  it('hides an invalidated reedit source header while retaining the editable input', async () => {
    const mine: TeamMessage = {ref:'own-ref',key:'own',seq:1,revision:1,side:'team',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canRecall:true,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'编辑源旧正文',template_kind:1},media:[]}
    let recalled=false
    mocks.call.mockImplementation(async op => {
      if(op==='team.app.preflight') {if(recalled)throw new Error('message_recalled');return [mine]}
      if(op==='team.app.timeline')return {conversation,messages:recalled?[{...mine,state:'recalled',revision:2}]:[mine],hasMore:false,beforeSeq:0}
      return []
    })
    await mount()
    await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onEdit())
    await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('我的独立修改'))
    recalled=true
    await act(async()=>{invalidateTeamMessages('test:11');await tick()})
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('我的独立修改')
    expect(renderer!.root.findAll(node=>node.props.mode==='reedit'&&node.props.text==='编辑源旧正文')).toHaveLength(0)
  })

  it('removes cached material when the conversation read after a denied recall confirms access loss', async () => {
    const mine: TeamMessage = {ref:'own-ref',key:'own',seq:1,revision:1,side:'team',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canRecall:true,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'撤权前材料',template_kind:1},media:[]}
    const lost = vi.fn()
    let denied = false
    mocks.call.mockImplementation(async op => {
      if(op==='team.app.recall') { denied = true; throw {body:{code:'team-not_accessible',message:'无权访问'}} }
      if(op==='team.app.timeline') {
        if (denied) throw {body:{code:'team-not_accessible',message:'无权访问'}}
        return {conversation,messages:[mine],hasMore:false,beforeSeq:0}
      }
      return []
    })
    await act(async () => {renderer=create(<TeamConversationPane conversation={conversation} accountKey="test:11" onAccessLost={lost}/>);await tick()})
    await act(async () => renderer!.root.findByType(TeamConversationMessage).props.onRecall())
    await act(async () => {renderer!.root.findByType(ArkmeConfirmDialog).props.onConfirm();await tick()})
    expect(lost).toHaveBeenCalledOnce()
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem(storageKey)!).text).toBe('问题')
  })

  it.each(['team', 'external'] as const)('%s uses shared selection and detail UI without clearing the composer or issuing writes', async side => {
    const mine: TeamMessage = { ref:'own-ref',key:'own',seq:1,revision:1,side,sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{text_content:'自己的消息',template_kind:1},media:[] }
    const other: TeamMessage = {...mine,ref:'other-ref',key:'other',seq:2,own:false,canEdit:false,canDelete:false,content:{text_content:'对方消息',template_kind:1}}
    let messages = [mine,other]
    mocks.call.mockImplementation(async (op: string) => op === 'team.app.timeline' ? {conversation:{...conversation,side},messages,hasMore:false,beforeSeq:0} : [])
    await mount()
    const rows = () => renderer!.root.findAllByType(TeamConversationMessage)
    await act(async () => rows()[1]!.props.onDetail())
    expect(renderer!.root.findAllByType(ArkmeDetailShell)).toHaveLength(1)
    await act(async () => rows()[0]!.props.onSelect())
    expect(renderer!.root.findAllByType(ArkmeDetailShell)).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeMessageSelectionBar).props.count).toBe(1)
    const slot = renderer!.root.findByProps({ className: 'arkme-conversation-input-slot' })
    expect(slot.findByProps({'data-team-composer':'message'}).props.style.visibility).toBe('hidden')
    expect(slot.findByType(ArkmeMessageSelectionBar).props.style).toMatchObject({ position: 'absolute', inset: 0 })
    await act(async () => rows()[1]!.props.onToggle())
    const bar = () => renderer!.root.findByType(ArkmeMessageSelectionBar)
    expect(bar().props.count).toBe(2)
    expect(bar().props.actions.map((action:any) => action.id)).toEqual(['copy','link','forward','ask-dsh','delete','close'])
    expect(bar().props.actions.find((action:any) => action.id==='delete').disabled).toBe(true)
    messages = messages.map(message => ({...message,ref:`rotated-${message.key}`}))
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    expect(bar().props.count).toBe(2)
    await act(async () => bar().props.actions.find((action:any) => action.id==='close').onSelect())
    expect(renderer!.root.findAllByType(ArkmeMessageSelectionBar)).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(mocks.call.mock.calls.filter(call=>/delete|edit|send.enqueue/.test(call[0]))).toHaveLength(0)
  })

  for (const side of ['team', 'external'] as const) {
    it.each([
      ['available', '', 3, true, '[语音]'],
      ['available', '', 3, false, '[语音]'],
      ['available', '转写内容', 3, true, '转写内容'],
      ['available', '', 4, true, '[附件]'],
      ['available', '', undefined, true, '[附件]'],
      ['available', '', undefined, false, ''],
      ['deleted', '旧正文不能泄露', 3, true, '内容暂不可用'],
      ['unavailable', '旧正文不能泄露', 3, true, '内容暂不可用'],
    ] as const)(`${side} preview %s/%s/%s/%s renders %s`, async (status, text, templateKind, hasMedia, expected) => {
      await act(async () => { renderer = create(<TeamConversationRow conversation={{ ...conversation, side,
        preview: { status, text, hasMedia, ...(templateKind === undefined ? {} : { templateKind }) },
      }} onClick={() => {}} />) })
      expect(renderer!.root.findByProps({ style: conversationDirectoryStyles.preview }).findByType(ArkmeRichText).props.text).toBe(expected)
    })
  }

  it.each(['team', 'external'] as const)('%s preview renders current and legacy emoji tokens through ordinary Chat presentation', async side => {
    const text = '你好 [im_emoji:yummy_face] [jm_emoji:thumb_up] [im_emoji:unknown] https://example.com'
    await act(async () => { renderer = create(<TeamConversationRow conversation={{...conversation, side,
      preview:{status:'available',text,hasMedia:false}}} onClick={() => {}} />) })
    const preview = renderer!.root.findByProps({style:conversationDirectoryStyles.preview})
    expect(preview.findAllByType('img').map(image => image.props['data-arkme-rich-emoji'])).toEqual(['yummy_face','thumb_up'])
    expect(preview.findByType(ArkmeRichText).props).toMatchObject({presentation:'preview',emojiSize:20})
    expect(preview.findAllByType('a')).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('[im_emoji:unknown]')
  })

  it('uses existing voice translation and preserves user transcription after refresh', async () => {
    const setLocale = (active: string) => connectArkmeLocale({ getLocale: () => ({ active }), subscribe: () => () => {} })()
    setLocale('en')
    try {
      const row = (text: string) => <TeamConversationRow conversation={{ ...conversation,
        preview: { status: 'available', text, hasMedia: true, templateKind: 3 },
      }} onClick={() => {}} />
      await act(async () => { renderer = create(row('')) })
      const preview = () => renderer!.root.findByProps({ style: conversationDirectoryStyles.preview })
      expect(preview().findByType(ArkmeRichText).props.text).toBe('[Voice]')
      const first = preview()
      await act(async () => { renderer!.update(row('语音原文')) })
      expect(preview()).toBe(first)
      expect(preview().findByType(ArkmeRichText).props.text).toBe('语音原文')
    } finally { setLocale('zh') }
  })

  for (const kind of ['text', 'image', 'file'] as const) {
    it.each(['queued','uploading','sending'])(`keeps initial %s ${kind} delivery in the message without extra status controls`,async state=>{
      const files = kind === 'text' ? [] : [{fileRef:'local-attachment',fileName:kind === 'image' ? 'photo.png' : 'document.pdf',mimeType:kind === 'image' ? 'image/png' : 'application/pdf',fileKind:kind === 'image' ? 1 : 4,size:100}]
      localStorage.setItem(storageKey, JSON.stringify({text:'问题',assets:[],localFiles:files}))
      let tasks:ReturnType<typeof accepted>[]=[]
      mocks.call.mockImplementation(async(op:string)=>{
        if(op==='team.app.timeline')return {conversation,messages:[],hasMore:false,beforeSeq:0}
        if(op==='team.app.send.enqueue'){tasks=[accepted({state,files,fileRefs:files.map(file=>file.fileRef)})];return tasks[0]}
        return tasks
      })
      await mount();await send()
      const message = renderer!.root.findByType(TeamConversationMessage).props.message
      expect(message.state).toBe('sending')
      expect(message.media).toHaveLength(files.length)
      expect(renderer!.root.findAllByType(ArkmeSendTaskStatus)).toHaveLength(0)
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
      await act(async()=>{renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条');await tick()})
      expect(renderer!.root.findByType(ArkmeComposerSendButton).props.disabled).toBe(false)
    })
  }
  it.each(['retrying','failed','cancelling'])('keeps %s delivery actionable in the shared status component',async state=>{
    let tasks:ReturnType<typeof accepted>[]=[]
    mocks.call.mockImplementation(async(op:string)=>{
      if(op==='team.app.timeline')return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.enqueue'){tasks=[accepted({state,fileRefs:['local-image'],files:[],attempts:1,error:'网络断开',cancelRequested:state==='cancelling'})];return tasks[0]}
      return tasks
    })
    await mount();await send()
    expect(renderer!.root.findAllByType(ArkmeSendTaskStatus)).toHaveLength(1)
    expect(renderer!.root.findByType(ArkmeSendTaskStatus).props.state).toBe(state)
  })

  it('keeps automatic offline retries quiet and allows composing the next message', async () => {
    let tasks: ReturnType<typeof accepted>[] = []
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.enqueue') { tasks = [accepted({state:'retrying',attempts:2,reason:'dependency_unavailable',error:'服务暂时不可用，请使用原请求重试'})]; return tasks[0] }
      return tasks
    })
    await mount(); await send()
    const status = renderer!.root.findByType(ArkmeSendTaskStatus)
    expect(status.findAllByType('button')).toHaveLength(0)
    expect(status.findByType('div').children.join('')).toBe('等待发送')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('原请求')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
  })

  it('uses the shared composer geometry, recipient placeholder and token-preserving emoji edit', async () => {
    await mount()
    const input = () => renderer!.root.findByType(ArkmeRichComposerInput)
    expect(input().props.className).toBe('arkme-conversation-textarea')
    expect(input().props.placeholder).toBe('发消息到 团队')
    const surface = () => renderer!.root.findByProps({'data-arkme-primary-composer':'true'})
    expect(surface().props.style.borderColor).toBe('transparent')
    await act(async () => input().props.onFocus())
    expect(surface().props.style.borderColor).not.toBe('transparent')
    await act(async () => input().props.onSelectionChange('问题',2,2))
    await act(async () => renderer!.root.findByType(ArkmeEmojiPicker).props.onSelect(arkmeEmojiById.smiling_face))
    expect(input().props.value).toBe('问题\uFFFC')
    expect(input().props.emojis).toEqual([{emojiId:'smiling_face',startIndex:2}])
    await send()
    expect(mocks.call.mock.calls.find(call=>call[0]==='team.app.send.enqueue')?.[1].content.text_content).toBe('问题[jm_emoji:smiling_face]')
  })

  it('retries a failed timeline read without losing the draft', async () => {
    mocks.call.mockRejectedValue(new Error('无法连接本机插件，请确认插件正在运行后重试'))
    await mount()
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    const retry = renderer!.root.findAllByType('button').find(button=>button.children.join('')==='重试')!
    mocks.call.mockImplementation(async(op:string)=>op==='team.app.timeline'?{conversation,messages:[],hasMore:false,beforeSeq:0}:[])
    await act(async()=>{retry.props.onClick();await tick()})
    expect(renderer!.root.findAllByProps({role:'alert'})).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
  })

  it.each([false, undefined, true])('requires explicit inbox authority even when the directory has cached rows: %s', async openInbox => {
    arkmeUi.authChanged(true,true)
    mocks.call.mockImplementation(async(op:string,p:{side?:string}) => {
      if(op==='team.app.official') return conversation.channel
      if(op==='team.app.open') return {channel:conversation.channel,openInbox}
      if(op==='team.app.conversations') return {items:p.side==='team'?[{...conversation,side:'team'}]:[],hasMore:false}
      return []
    })
    const stop=startTeamDirectory('test:11')
    try {
      await act(async()=>{renderer=create(<TeamMessagingPanel accountKey="test:11" intent={{kind:'official'}} />);await tick()})
      await act(async()=>{await refreshTeamDirectory('test:11');await tick()})
      expect(JSON.stringify(renderer!.toJSON()).includes('暂时无法打开对话，请重试')).toBe(openInbox!==true)
      expect(renderer!.root.findAllByType(TeamConversationRow)).toHaveLength(0)
      expect(arkmeUi.getSnapshot().teamDirectory?.channel).toEqual(openInbox===true?conversation.channel:undefined)
    } finally { await act(async()=>stop()) }
  })

  it('online recovery retries the same command once and keeps the next draft and original time', async () => {
    await mount(); await send()
    const original = JSON.parse(localStorage.getItem(storageKey)!).attempt
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条'); await tick() })
    let release!: (value: unknown) => void
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.enqueue') return new Promise(resolve => { release = resolve })
      return {}
    })
    await act(async () => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); await tick() })
    const sends = mocks.call.mock.calls.filter(call => call[0] === 'team.app.send.enqueue')
    expect(sends).toHaveLength(2)
    expect(sends.map(call => call[1].clientUid)).toEqual([original.uid, original.uid])
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.createdAt).toBe(original.createdAt)
    await act(async () => {
      release(accepted())
      await tick()
    })
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({text:'下一条',assets:[],startedAtMillis:expect.any(Number)})
  })

  it.each(['idempotency_conflict', 'not_accessible'])('does not automatically retry %s after reconnect', async reason => {
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      throw Object.assign(new Error(reason), {body:{code:`team-${reason}`}})
    })
    await mount(); await send()
    await act(async () => { window.dispatchEvent(new Event('online')); await tick() })
    expect(mocks.call.mock.calls.filter(call => call[0] === 'team.app.send.enqueue')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.reason).toBe(reason)
  })

  it('does not lose an invalidation arriving during an in-flight refresh', async () => {
    await mount()
    let release!: (value: unknown) => void
    let reads = 0
    mocks.call.mockImplementation(async (op: string) => {
      if (op !== 'team.app.timeline') return {}
      if (++reads === 1) return new Promise(resolve => { release = resolve })
      return {conversation,messages:[{key:'latest',ref:'latest',seq:1,revision:1,createdAt:1,canEdit:false,canDelete:false,state:'published',side:'external',own:true,
        sender:{nickname:'我'},media:[],version:1,contentStatus:'available',content:{text_content:'最新回复'}}],hasMore:false,beforeSeq:0}
    })
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    await act(async () => { release({conversation,messages:[],hasMore:false,beforeSeq:0}); await tick() })
    expect(reads).toBe(2)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.key).toBe('latest')
  })

  it('does not recover a pending write without a fresh authorized timeline', async () => {
    await mount(); await send()
    mocks.call.mockRejectedValue(new Error('still offline'))
    await act(async () => { window.dispatchEvent(new Event('online')); await tick() })
    expect(mocks.call.mock.calls.filter(call => call[0] === 'team.app.send.enqueue')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt).toBeDefined()
  })

  it('stages attachments locally through the SDK and restores their shared preview without uploading', async () => {
    mocks.stage.mockClear()
    mocks.stage.mockResolvedValue({fileRef:'local-image',fileName:'image.png',mimeType:'image/png',fileKind:1,size:10})
    await mount()
    const picker=renderer!.root.findByProps({type:'file'})
    const image = new File(['image'],'image.png',{type:'image/png'})
    const files = [image]
    // A browser FileList is live: resetting the picker empties the same list.
    const target = {files, set value(_value: string) { files.length = 0 }}
    await act(async()=>{picker.props.onChange({target});await tick()})
    expect(files).toHaveLength(0)
    expect(mocks.stage).toHaveBeenCalledWith(image, expect.objectContaining({signal:expect.any(AbortSignal)}))
    expect(renderer!.root.findByType(ArkmeAttachmentDraftTile).props.previewUrl).toMatch(/^blob:/)
    expect(mocks.upload).not.toHaveBeenCalled()
    await act(async()=>renderer!.unmount());await mount()
    expect(renderer!.root.findByType(ArkmeAttachmentDraftTile).props.previewUrl).toBe('/local/local-image')
    await act(async()=>{renderer!.root.findByType(ArkmeAttachmentDraftTile).props.onRemove();await tick()})
    expect(JSON.parse(localStorage.getItem(storageKey)!).localFiles).toEqual([])
  })

  it('shows an accepted row immediately, permits the next draft and retains an acknowledged body through refresh failure', async () => {
    let release!: (value: unknown) => void
    let refreshFails = false
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') {
        if (refreshFails) throw new Error('刷新失败')
        return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      }
      if (op === 'team.app.send.enqueue') return new Promise(resolve => {release=resolve})
      return {}
    })
    await mount(); await send()
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('问题')
    const editor = renderer!.root.findByType(ArkmeRichComposerInput)
    expect(editor.props.disabled).toBe(false)
    await act(async () => {editor.props.onTextChange('下一条'); await tick()})
    refreshFails = true
    await act(async () => {
      release(accepted({state:'sent',message:{key:'sent',ref:'sent',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,media:[],version:0,contentStatus:''}}))
      await tick()
    })
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('问题')
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.state).toBe('published')
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({text:'下一条',assets:[],startedAtMillis:expect.any(Number)})
    expect(JSON.stringify(renderer!.toJSON())).toContain('刷新失败')
    refreshFails = false
    await act(async () => {invalidateTeamMessages('test:11');await tick()})
    const invalidated = renderer!.root.findByType(TeamConversationMessage).props.message
    expect(invalidated.content).toBeUndefined()
    expect(invalidated.contentStatus).toBe('revalidating')
    expect(JSON.parse(localStorage.getItem(storageKey)!).text).toBe('下一条')
  })

  it('keeps only staged visible media when a minimal published ACK is followed by a failed refresh',async()=>{
    const file={fileRef:'local-image',fileName:'image.png',mimeType:'image/png',fileKind:1,size:10}
    localStorage.setItem(storageKey,JSON.stringify({text:'图片',assets:[],localFiles:[file]}))
    let refreshFails=false
    mocks.call.mockImplementation(async(op:string)=>{
      if(op==='team.app.timeline'){
        if(refreshFails)throw new Error('刷新失败')
        return {conversation,messages:[],hasMore:false,beforeSeq:0}
      }
      if(op==='team.app.send.enqueue'){
        refreshFails=true
        return accepted({state:'sent',createdAtMillis:Date.now()-8*86400000,completedAtMillis:Date.now(),backgroundSound:{fileRefs:['private-recording'],amplitudes:[0,0.5]},files:[file,{fileRef:'private-recording',fileName:'private.webm',mimeType:'audio/webm',fileKind:2,size:10}],message:{key:'image-ack',ref:'image-ack',seq:1,revision:1,side:'external',own:true,sender:{nickname:'我'},state:'published',createdAt:1,version:0,contentStatus:'',media:[]}})
      }
      throw new Error(op)
    })
    await mount();await send()
    const shown=renderer!.root.findByType(TeamConversationMessage).props.message
    expect(shown.contentStatus).toBe('available')
    expect(shown.content.text_content).toBe('图片')
    expect(shown.media[0].url).toBe('/local/local-image')
    expect(shown.media).toHaveLength(1)
    expect(JSON.stringify(shown)).not.toContain('private-recording')
  })

  it('keeps the Team timeline at the bottom when a message expands after the page renders', async () => {
    const observers = new Map<ResizeObserverCallback, Set<Element>>()
    vi.stubGlobal('ResizeObserver', class {
      readonly elements = new Set<Element>()
      constructor(callback: ResizeObserverCallback) { observers.set(callback, this.elements) }
      observe(element: Element) { this.elements.add(element) }
      disconnect() { this.elements.clear() }
    })
    let height = 2000
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.parentElement?.classList.contains('team-message-list')
        ? new DOMRect(0, 0, 500, height) : originalRect.call(this)
    })
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<TeamConversationPane conversation={conversation} accountKey="test:11" />); await tick() })
      const scroller = host.querySelector<HTMLDivElement>('.team-message-list')!
      const records = scroller.firstElementChild!
      Object.defineProperties(scroller, { scrollHeight: { get: () => height }, clientHeight: { value: 600 } })
      const resize = () => {
        for (const [callback, elements] of observers) if (elements.has(records)) callback([], {} as ResizeObserver)
      }
      await act(async () => { scroller.scrollTop = 1400; resize(); scroller.dispatchEvent(new Event('scroll')) })
      await act(async () => { height += 500; resize() })
      expect(scroller.scrollTop).toBe(1900)
      await act(async () => { scroller.scrollTop = 300; scroller.dispatchEvent(new Event('scroll')) })
      await act(async () => { height += 500; resize() })
      expect(scroller.scrollTop).toBe(300)
    } finally {
      await act(async () => root.unmount()); host.remove(); rect.mockRestore(); vi.unstubAllGlobals()
    }
  })

  it('retains the live editor DOM and selection on background invalidation', async () => {
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<TeamConversationPane conversation={conversation} accountKey="test:11" />); await tick() })
      const editor = host.querySelector('[contenteditable="true"]') as HTMLElement
      editor.focus()
      const text = editor.firstChild!
      const range = document.createRange(); range.setStart(text, 1); range.collapse(true)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
      await act(async () => { invalidateTeamMessages('test:11'); await tick() })
      expect(editor.firstChild).toBe(text)
      expect(text.isConnected).toBe(true)
      expect(window.getSelection()!.anchorOffset).toBe(1)
      expect(document.activeElement).toBe(editor)
    } finally { await act(async () => root.unmount()); host.remove() }
  })
  it.each([false, true, undefined])('external receipt is status only and disappears when read: %s', async read => {
    const own = {key:'m',ref:'m',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[],recipientRead:read}
    mocks.call.mockImplementation(async (op: string) => op === 'team.app.timeline'
      ? {conversation,messages:[own,{...own,key:'other',own:false,side:'team'}],hasMore:false,beforeSeq:0}
      : {teamRead:true,visitorRead:true,members:[]})
    await mount()
    const indicators = renderer!.root.findAll(v => typeof v.type === 'string' && v.props['data-arkme-read-receipt-indicator'])
    expect(indicators).toHaveLength(read === true ? 0 : 1)
    if (read !== true) {
      expect(indicators[0]!.props['data-arkme-read-receipt-indicator']).toBe(read === undefined ? 'error' : 'unread')
      expect(indicators[0]!.parent!.type).toBe('span')
      expect(indicators[0]!.parent!.props.onClick).toBeUndefined()
    }
    expect(renderer!.root.findAllByType(TeamConversationMessage).every(v => !v.props.showReceipts)).toBe(true)
    expect(mocks.call.mock.calls.some(v => v[0] === 'team.app.receipts')).toBe(false)
    expect(renderer!.root.findAllByType(ArkmeReadReceiptPanel)).toHaveLength(0)
  })
  it.each(['team', 'external'] as const)('keeps all-read %s messages inspectable and separates external contact from team readers without filters',async side=>{
    const msg:TeamMessage={key:'m',ref:'m',seq:1,revision:1,side,sender:{nickname:'发信人'},own:false,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[]}
    mocks.call.mockImplementation(async(op:string)=>op==='team.app.timeline'
      ? {conversation:{...conversation,side:'team',visitor:{nickname:'外部甲'}},messages:[msg],hasMore:false,beforeSeq:0}
      : {summary:{read:2,unread:0,total:2},visitorRead:true,teamRead:true,senderExcluded:true,hasMore:false,members:[{key:'a',nickname:'内部甲',read:true},{key:'b',nickname:'内部乙',read:true}]})
    await mount({ createNodeMock: element => element.type === 'button' ? document.createElement('button') : null })
    const receiptButton = () => renderer!.root.findAllByType('button').find(button => button.props['aria-label']?.startsWith('查看阅读状态：'))!
    await act(async()=>{receiptButton().props.onClick({currentTarget:null});await tick()})
    expect(JSON.stringify(renderer!.toJSON())).toContain('团队已读 2/2')
    const panel=renderer!.root.findByType(ArkmeReadReceiptPanel)
    expect(panel.findAllByProps({className:'team-receipt-heading'})).toHaveLength(side==='team'?2:1)
    expect(panel.findAllByProps({className:'team-receipt-filters'})).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('内部甲')
    expect(receiptButton()).toBeDefined()
  })
  it('lets a team member open the shared receipt panel from its persistent status', async () => {
    const own = {key:'m',ref:'m',seq:1,revision:1,side:'team',sender:{nickname:'我'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[],recipientRead:false}
    mocks.call.mockImplementation(async (op: string) => op === 'team.app.timeline'
      ? {conversation:{...conversation,side:'team'},messages:[own],hasMore:false,beforeSeq:0}
      : {teamRead:true,visitorRead:false,members:[]})
    await mount({ createNodeMock: element => element.type === 'button' ? document.createElement('button') : null })
    const button = renderer!.root.findAllByType('button').find(node => node.props['aria-label']?.startsWith('查看阅读状态：'))!
    expect(button.type).toBe('button')
    await act(async () => { button.props.onClick({currentTarget:null}); await tick() })
    expect(renderer!.root.findAllByType(ArkmeReadReceiptPanel)).toHaveLength(1)
    await act(async () => { button.props.onClick({currentTarget:null}); await tick() })
    expect(renderer!.root.findAllByType(ArkmeReadReceiptPanel)).toHaveLength(0)
  })
  it('uses visitor avatar actions in the timeline and receipt panel while preserving the team draft', async () => {
    const incoming: TeamMessage = { key: 'visitor-m', ref: 'visitor-ref', seq: 2, revision: 1, side: 'external', sender: { nickname: '访客' }, own: false,
      state: 'published', createdAt: 1, canEdit: false, canDelete: false, version: 1, contentStatus: 'available', media: [] }
    const sent = { ...incoming, key: 'sent', ref: 'sent-ref', side: 'team', own: true }
    mocks.call.mockImplementation(async (op: string) => (op === 'team.app.timeline' || op === 'team.app.locate')
      ? { conversation: { ...conversation, side: 'team', visitor: { nickname: '访客' } }, messages: [incoming, sent], hasMore: false, beforeSeq: 0 }
      : { visitorRead: true, members: [], hasMore: false, senderExcluded: true })
    await mount({ createNodeMock: element => element.type === 'button' ? document.createElement('button') : null })
    const rows = renderer!.root.findAllByType(TeamConversationMessage)
    const avatar = () => rows[0]!.findByProps({ 'aria-label': '访客 的用户卡片' })
    await act(async () => avatar().props.onClick({ stopPropagation() {} }))
    expect(renderer!.root.findAllByType(ArkmeMemberProfileCard)).toHaveLength(1)
    await act(async () => renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose())
    await act(async () => avatar().props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 20, clientY: 20 }))
    await act(async () => { renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.actions.some((a: { id: string }) => a.id === 'owner-records'))!.props.actions[0].onSelect(); await tick() })
    expect(renderer!.root.findAllByType(TeamVisitorRecords)).toHaveLength(1)
    await act(async () => renderer!.root.findByType(TeamVisitorRecords).props.onLocate(incoming, new AbortController().signal))
    expect(renderer!.root.findAllByType(TeamConversationMessage)[0]!.props.located).toBe(true)
    await act(async () => renderer!.root.findByType(TeamVisitorRecords).props.onClose())
    await act(async () => { rows[1]!.props.onReceipts(document.createElement('button')); await tick() })
    const panel = renderer!.root.findByType(ArkmeReadReceiptPanel)
    await act(async () => panel.findByProps({ 'aria-label': '访客 的用户卡片' }).props.onClick({ stopPropagation() {} }))
    expect(renderer!.root.findAllByType(ArkmeReadReceiptPanel)).toHaveLength(0)
    expect(renderer!.root.findAllByType(ArkmeMemberProfileCard)).toHaveLength(1)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(mocks.call.mock.calls.some(v => v[0] === 'team.app.send.enqueue')).toBe(false)
  })
  it('applies private remarks across internal message, card, records and detail without changing the draft', async () => {
    const person = { nickname: '同事昵称', personKey: 'person-key', personRef: 'person-ref' }
    const msg: TeamMessage = {key:'internal',ref:'internal-ref',seq:1,revision:1,side:'team',sender:person,own:false,state:'published',createdAt:Date.now(),canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[],content:{template_kind:1,text_content:'正文'}}
    mocks.call.mockImplementation(async (op: string) => op === 'team.app.timeline'
      ? {conversation:{...conversation,side:'team',visitor:{nickname:'访客'}},messages:[msg],hasMore:false,beforeSeq:0}
      : op === 'team.app.people.remarks' ? {items:[{personKey:'person-key',remark:'宏顺'}]} : {})
    await mount()
    const row = () => renderer!.root.findByType(TeamConversationMessage)
    expect(row().props.message.sender.nickname).toBe('宏顺')
    await act(async()=>row().props.onOpenPerson({personRef:'person-ref',nickname:'同事昵称'}))
    expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member.displayName).toBe('宏顺')
    await act(async()=>renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose())
    await act(async()=>row().findByProps({'aria-label':'宏顺 的用户卡片'}).props.onClick({stopPropagation(){}}))
    expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member.displayName).toBe('宏顺')
    await act(async()=>renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose())
    await act(async()=>row().props.onDetail())
    const detail = renderer!.root.findByType(TeamMessageDetail)
    expect(detail.props.message.sender.nickname).toBe('宏顺')
    await act(async()=>detail.props.onOpenPerson({personRef:'person-ref',nickname:'同事昵称'}))
    expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member.displayName).toBe('宏顺')
    expect(renderer!.root.findAllByType(TeamMessageDetail)).toHaveLength(1)
    await act(async()=>renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose())
    await act(async()=>detail.props.onLocate())
    expect(row().props.located).toBe(true)
    await act(async()=>row().findByProps({'aria-label':'宏顺 的用户卡片'}).props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:10,clientY:10}))
    await act(async()=>renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.actions.some((a: { id: string }) => a.id === 'owner-records'))!.props.actions.find((a:{id:string})=>a.id==='owner-records').onSelect())
    expect(renderer!.root.findByType(TeamVisitorRecords).props.person).toMatchObject({personKey:'person-key',nickname:'宏顺'})
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(mocks.call.mock.calls.some(v=>v[0]==='team.app.send.enqueue')).toBe(false)
  })
  it('shows directory failure and retries without claiming there are no conversations', async () => {
    let failed = true
    mocks.call.mockImplementation(async (op: string, payload: { side?: string }) => {
      if (op === 'team.app.conversations') {
        if (failed) throw new Error('团队对话暂时无法刷新')
        return { items: payload.side === 'external' ? [conversation] : [], hasMore: false }
      }
      throw new Error(op)
    })
    const stop = startTeamDirectory('test:11')
    try {
      await act(async () => { renderer = create(<TeamMessagingPanel accountKey="test:11" intent={{ kind: 'inbox' }} />); await tick() })
      await act(async () => { await refreshTeamDirectory('test:11'); await tick() })
      expect(JSON.stringify(renderer!.toJSON())).toContain('团队对话暂时无法刷新')
      expect(JSON.stringify(renderer!.toJSON())).not.toContain('还没有团队对话')
      failed = false
      await act(async () => { renderer!.root.findAllByType('button').find(v => v.children.join('') === '重试')!.props.onClick(); await tick() })
      expect(renderer!.root.findAllByProps({ className: 'team-conversation-row' })).toHaveLength(1)
      failed = true
      await act(async () => { await refreshTeamDirectory('test:11'); await tick() })
      expect(renderer!.root.findAllByProps({ className: 'team-conversation-row' })).toHaveLength(1)
      expect(JSON.stringify(renderer!.toJSON())).toContain('团队对话暂时无法刷新')
    } finally { await act(async () => { stop() }) }
  })

  it.each(['arkme_cn', 'project_team'])('omits redundant explanation and Home controls for external conversations: %s', async jotmoId => {
    const target = { ...conversation, channel: { ...conversation.channel, jotmoId } }
    mocks.call.mockImplementation(async () => ({ conversation: target, messages: [], hasMore: false, beforeSeq: 0 }))
    await act(async () => { renderer = create(<TeamConversationPane conversation={target} accountKey="test:11" />); await tick() })
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('与作者的历史私聊')
    expect(renderer!.root.findAllByType(ArkmeActionMenu).flatMap(node => node.props.actions).map(action => action.id)).toEqual(['audio', 'video'])
    expect(mocks.call.mock.calls.some(v => v[0] === 'team.app.home.visibility')).toBe(false)
  })

  it.each(['team', 'external'] as const)('hides moderation and empty menus for owners on the %s side', async side => {
    const target = { ...conversation, side, channel: { ...conversation.channel, canManage: true } }
    mocks.call.mockImplementation(async () => ({ conversation: target, messages: [], hasMore: false, beforeSeq: 0 }))
    await act(async () => { renderer = create(<TeamConversationPane conversation={target} accountKey="test:11" />); await tick() })
    expect(renderer!.root.findAllByType(ArkmeActionMenu).flatMap(node => node.props.actions).map(action => action.id)).toEqual(['audio', 'video'])
    expect(JSON.stringify(renderer!.toJSON())).not.toMatch(/屏蔽此用户|解除屏蔽|对话选项/)
    expect(renderer!.root.findAllByProps({'aria-label':'返回团队对话'}).some(node => node.type === 'button')).toBe(false)
    expect(mocks.call.mock.calls.some(v => v[0] === 'team.app.block')).toBe(false)
  })

  it('persists the stable request before network I/O, refuses double admission, and reuses it after remount', async () => {
    let release!: (value: unknown) => void
    mocks.call.mockImplementation(async (op: string, payload: { clientUid?: string }) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      if (op === 'team.app.send.enqueue') {
        expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.uid).toBe(payload.clientUid)
        return await new Promise(resolve => { release = resolve })
      }
      throw new Error(op)
    })
    await mount()
    await act(async () => {
      const submit = renderer!.root.findByType(ArkmeComposerSendButton).props.onClick
      submit({ preventDefault() {} }); submit({ preventDefault() {} }); await tick()
    })
    const first = mocks.call.mock.calls.filter(v => v[0] === 'team.app.send.enqueue')
    expect(first).toHaveLength(1)
    await act(async () => { renderer?.unmount(); release({ reason: 'dependency_unavailable' }); await tick() })
    await mount(); await send()
    const sends = mocks.call.mock.calls.filter(v => v[0] === 'team.app.send.enqueue')
    expect(sends[1]?.[1].clientUid).toBe(first[0]?.[1].clientUid)
    await act(async () => { release(accepted()); await tick() })
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt).toBeUndefined()
  })
  it.each(['team-invalid_request', 'team-channel_paused', 'team-conversation_blocked'])('restores both drafts after a pre-admission rejection: %s', async code => {
    let reject!: (error: unknown) => void
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      if (op === 'team.app.send.enqueue') return new Promise((_, fail) => { reject = fail })
      return {}
    })
    await mount(); await send()
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条'); await tick() })
    await act(async () => { reject(Object.assign(new Error('发送未接受'), { body: { code } })); await tick() })
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({text: '问题\n\n下一条', assets: [], startedAtMillis: expect.any(Number)})
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题\n\n下一条')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    expect(mocks.call.mock.calls.filter(v => v[0] === 'team.app.send.enqueue')).toHaveLength(1)
  })
  it('keeps a recovering legacy send in its bubble without reply confirmation',async()=>{
    const task={conversationRef:conversation.ref,clientUid:'client',content:{text_content:'原消息',template_kind:1},expectedReplySeq:0,fileRefs:[],files:[],taskRef:'legacy',conversationKey:'key',createdAtMillis:Date.now(),state:'retrying',attempts:1,nextAttemptAt:0,reason:'reply_conflict'}
    mocks.call.mockImplementation(async(op:string)=>{
      if(op==='team.app.timeline')return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.tasks')return [task]
      if(op==='team.app.send.retry-task')return {...task,state:'queued'}
      throw new Error(op)
    })
    await mount()
    const buttons=renderer!.root.findAllByType('button')
    expect(buttons.some(v=>v.children.join('').includes('仍要发送'))).toBe(false)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('原消息')
    expect(buttons.some(v=>v.children.join('')==='重试')).toBe(false)
    expect(JSON.stringify(renderer!.toJSON())).toContain('等待发送')
    expect(mocks.call.mock.calls.some(v=>v[0]==='team.app.send.confirm')).toBe(false)
  })

  it('shows durable failed tasks after remount and cancels through the Host owner', async () => {
    const task={conversationRef:conversation.ref,clientUid:'client',content:{text_content:'未发出',template_kind:1},expectedReplySeq:0,fileRefs:[],files:[],taskRef:'failed-task',conversationKey:'key',createdAtMillis:Date.now(),state:'failed',attempts:1,nextAttemptAt:0,error:'无权发送'}
    let tasks=[task]
    mocks.call.mockImplementation(async(op:string)=>{
      if(op==='team.app.timeline')return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if(op==='team.app.send.tasks')return tasks
      if(op==='team.app.send.cancel-task'){tasks=[{...task,state:'cancelled'}];return tasks[0]}
      throw new Error(op)
    })
    await mount()
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('未发出')
    const cancel=renderer!.root.findAllByType('button').find(v=>v.children.join('')==='取消发送')!
    await act(async()=>{cancel.props.onClick();await tick()})
    expect(mocks.call.mock.calls.find(v=>v[0]==='team.app.send.cancel-task')?.[1]).toEqual({conversationRef:conversation.ref,taskRef:'failed-task'})
    expect(mocks.call.mock.calls.some(v=>v[0]==='team.app.cancel')).toBe(false)
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
  })

  it('keeps a plain draft unsent across remount and reconnect',async()=>{
    await mount();await act(async()=>renderer!.unmount());await mount()
    await act(async()=>{window.dispatchEvent(new Event('online'));await tick()})
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(mocks.call.mock.calls.some(v=>v[0]==='team.app.send.enqueue')).toBe(false)
  })
  it.each([false,true])('rechecks edit authorization before overwriting a version conflict (denied = %s)', async denied => {
    let message: TeamMessage = { ref: 'message', key: 'message', seq: 1, revision: 1, side: 'team', sender: { nickname: '成员' }, own: true, state: 'published', createdAt: 1, canEdit: true, canDelete: true, content: { text_content: '原内容', template_kind: 1 }, version: 1, contentStatus: 'available', media: [] }
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') {
        if (denied && message.version > 1) throw Object.assign(new Error('会话访问已撤销'),{body:{code:'team-not_accessible'}})
        return { conversation: { ...conversation, side: 'team' }, messages: [message], hasMore: false, beforeSeq: 0 }
      }
      if (op === 'team.app.edit' && message.version === 1) {
        message = { ...message, version: 2, content: { text_content: '另一位成员的新内容', template_kind: 1 } }
        throw Object.assign(new Error('内容已更新'), { body: { code: 'team-version_conflict' } })
      }
      return {}
    })
    const button = (label: string) => renderer!.root.findAllByType('button').find(v => v.children.join('') === label || v.props['aria-label'] === label)!
    const click = async (label: string) => { await act(async () => { button(label).props.onClick(); await tick() }) }
    await mount()
    expect(button('屏蔽此用户')).toBeUndefined()
    await act(async () => { renderer!.root.findByType(TeamConversationMessage).findByProps({ 'aria-label': '消息操作' }).props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 }); await tick() })
    await act(async () => { renderer!.root.findAllByType(ArkmeActionMenu).find(v => v.props.label === '消息操作')!.props.actions.find((v: {id?:string}) => v.id === 'edit').onSelect(); await tick() })
    expect(renderer!.root.findAllByType(ArkmeActionMenu).filter(v => v.props.label === '消息操作')).toHaveLength(0)
    await act(async () => { renderer!.root.findAllByType(ArkmeRichComposerInput).find(v=>v.props.ariaLabel==='修改消息内容')!.props.onTextChange('我的修改') })
    await click('保存修改')
    expect(button('保存修改').props.disabled).toBe(true)
    expect(renderer!.root.findAllByType(ArkmeRichComposerInput).find(v=>v.props.ariaLabel==='修改消息内容')!.props.value).toBe('我的修改')
    await click('读取最新版本')
    if (denied) {
      expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(0)
      expect(renderer!.root.findAllByProps({'aria-label':'修改消息内容'})).toHaveLength(0)
      expect(button('重试')).toBeDefined()
      expect(mocks.call.mock.calls.filter(v => v[0] === 'team.app.edit')).toHaveLength(1)
      return
    }
    expect(JSON.stringify(renderer!.toJSON())).toContain('另一位成员的新内容')
    expect(mocks.call.mock.calls.filter(v => v[0] === 'team.app.edit')).toHaveLength(1)
    await click('确认覆盖最新版本')
    const edits = mocks.call.mock.calls.filter(v => v[0] === 'team.app.edit')
    expect(edits.map(v => v[1].version)).toEqual([1, 2])
    expect(edits[1]![1].content.text_content).toBe('我的修改')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('问题')
    expect(renderer!.root.findAllByType(ArkmeConfirmDialog)).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '修改消息内容' })).toHaveLength(0)
  })
  it('regression: definite paused rejection keeps the draft editable', async () => {
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return { conversation, messages: [], hasMore: false, beforeSeq: 0 }
      throw Object.assign(new Error('团队已暂停接收新消息'), { body: { code: 'team-channel_paused' } })
    })
    await mount(); await send()
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt).toBeUndefined()
    expect(renderer!.root.findAllByType(ArkmeRichComposerInput).find(v=>v.props.ariaLabel==='团队消息内容')!.props.disabled).toBe(false)
    expect(renderer!.root.findAllByType('button').filter(v => v.children.join('').includes('取消本次发送'))).toHaveLength(0)
  })
  it('regression: real-time refresh reauthorizes and retains the loaded history window', async () => {
    const message = (key: string, seq: number) => ({ ref:key,key,seq,revision:1,side:'external',sender:{nickname:'用户'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,content:{text_content:key},version:1,contentStatus:'available',media:[] })
    mocks.call.mockImplementation(async (op: string, p: {beforeSeq?: number}) => {
      if(op === 'team.app.timeline') return {conversation,messages:p.beforeSeq ? [message('older',10)] : [message('latest',60)],hasMore: !p.beforeSeq,beforeSeq: p.beforeSeq ? 0:60}
      return {}
    })
    await mount()
    await act(async () => { renderer!.root.findAllByType('button').find(v => v.children.join('') === '继续加载更早消息')!.props.onClick(); await tick() })
    expect(renderer!.root.findAllByType('article')).toHaveLength(2)
    await act(async () => { invalidateTeamMessages('test:11'); await tick() })
    expect(renderer!.root.findAllByType('article')).toHaveLength(2)
  })
  it.each([false,true])('checks the timeline after a receipt-only denial (conversation denied = %s)', async denied => {
    const current:TeamConversation = {...conversation,side:'team'}
    const message:TeamMessage = {ref:'m',key:'m',seq:1,revision:1,side:'team',sender:{nickname:'成员'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',content:{template_kind:1,text_content:'已授权正文'},media:[]}
    const page = {conversation:current,messages:[message],hasMore:false,beforeSeq:0}
    const failure = Object.assign(new Error('阅读状态无权访问'),{body:{code:'team-not_accessible'}})
    const lost = vi.fn()
    let check = false, finish!: () => void
    mocks.call.mockImplementation(async op => {
      if (op === 'team.app.timeline') return check ? new Promise((resolve,reject) => {finish=()=>denied?reject(failure):resolve(page)}) : page
      if (op === 'team.app.receipts') throw failure
      return {}
    })
    await act(async () => {renderer=create(<TeamConversationPane conversation={current} accountKey="test:11" onAccessLost={lost}/>);await tick()})
    check = true
    await act(async () => {renderer!.root.findByType(TeamConversationMessage).props.onReceipts();await tick()})
    expect(lost).not.toHaveBeenCalled()
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('已授权正文')
    expect(finish).toBeTypeOf('function')
    await act(async () => {finish();await tick()})
    expect(lost).toHaveBeenCalledTimes(denied ? 1 : 0)
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(denied ? 0 : 1)
  })
  it('bounds receipt retries when the timeline remains readable after repeated receipt denial', async () => {
    const message:TeamMessage = {ref:'m',key:'m',seq:1,revision:1,side:'team',sender:{nickname:'成员'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',content:{text_content:'保留正文'},media:[]}
    let timelineReads=0, receiptReads=0
    mocks.call.mockImplementation(async op => {
      if(op==='team.app.timeline') {
        timelineReads++
        if(timelineReads>15) return new Promise(()=>{})
        return {conversation:{...conversation,side:'team'},messages:[message],hasMore:false,beforeSeq:0}
      }
      if(op==='team.app.receipts') {
        receiptReads++
        throw Object.assign(new Error('回执不可用'),{body:{code:'team-not_accessible'}})
      }
      return {}
    })
    await mount()
    await act(async()=>{renderer!.root.findByType(TeamConversationMessage).props.onReceipts();await tick()})
    await act(async()=>{window.dispatchEvent(new Event('online'));await tick()})
    for(let i=0;i<8;i++) await act(async()=>{await tick()})
    expect(timelineReads).toBeLessThanOrEqual(6)
    expect(receiptReads).toBeLessThanOrEqual(3)
    expect(renderer!.root.findByType(TeamConversationMessage).props.message.content.text_content).toBe('保留正文')
  })
  it('refreshes open receipts without dropping pages and never reopens a dismissed receipt', async () => {
    const message: TeamMessage = {ref:'message',key:'message',seq:1,revision:1,side:'team',sender:{nickname:'成员'},own:true,state:'published',createdAt:1,canEdit:false,canDelete:false,version:1,contentStatus:'available',media:[]}
    let read=false, deferred: ((value: unknown)=>void) | undefined, hold=false
    mocks.call.mockImplementation(async (op: string,p:{cursor?:string}) => {
      if(op==='team.app.timeline') return {conversation:{...conversation,side:'team'},messages:[message],hasMore:false,beforeSeq:0}
      if(op==='team.app.receipts') {
        if(hold) return new Promise(resolve=>{deferred=resolve})
        return {summary:{read:read?2:0,unread:read?0:2,total:2},teamRead:read,visitorRead:read,senderExcluded:true,members:[{key:p.cursor?'two':'one',nickname:p.cursor?'two':'one',read}],hasMore:!p.cursor,nextCursor:p.cursor?'':'next'}
      }
      return {}
    })
    const click=async(label:string)=>{await act(async()=>{renderer!.root.findAllByType('button').find(v=>v.children.join('')===label)!.props.onClick();await tick()})}
    await mount();await act(async()=>{renderer!.root.findByType(TeamConversationMessage).props.onReceipts();await tick()});await click('更多成员')
    read=true;await act(async()=>{invalidateTeamMessages('test:11');await tick()})
    expect(JSON.stringify(renderer!.toJSON())).toContain('two')
    expect(JSON.stringify(renderer!.toJSON())).toContain('对方已读')
    expect(JSON.stringify(renderer!.toJSON())).toContain('已读 2/2')
    expect(renderer!.root.findAllByType(ArkmeConfirmDialog)).toHaveLength(0)
    hold=true;await act(async()=>{invalidateTeamMessages('test:11');await tick()})
    await act(async()=>{renderer!.root.findByType(ArkmeReadReceiptPanel).props.onClose();await tick()});await act(async()=>{deferred?.({members:[],hasMore:false,teamRead:true});await tick()})
    expect(renderer!.root.findAllByType(ArkmeReadReceiptPanel)).toHaveLength(0)
  })
  it('notifies the inbox owner immediately when detail authorization is revoked', async () => {
    const revoked=vi.fn()
    mocks.call.mockRejectedValue(Object.assign(new Error('no access'),{body:{code:'team-not_accessible'}}))
    await act(async()=>{renderer=create(<TeamConversationPane conversation={conversation} accountKey="test:11" onAccessLost={revoked}/>);await tick()})
    expect(revoked).toHaveBeenCalledTimes(1)
    expect(renderer!.root.findAllByType('article')).toHaveLength(0)
  })
  it('does not send when durable local storage is unavailable', async () => {
    await mount()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await send()
    expect(mocks.call.mock.calls.some(v => v[0] === 'team.app.send.enqueue')).toBe(false)
    expect(JSON.stringify(renderer!.toJSON())).toContain('无法保存发送请求')
  })
  it('keeps Host admission authoritative when browser draft cleanup fails', async () => {
    let task: ReturnType<typeof accepted> | undefined
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.tasks') return task ? [task] : []
      if (op === 'team.app.send.enqueue') {
        task = accepted()
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
        return task
      }
      throw new Error(op)
    })
    await mount(); await send()
    expect(renderer!.root.findAllByType(TeamConversationMessage)).toHaveLength(1)
    expect(renderer!.root.findByType(ArkmeComposerSendButton).props.ariaLabel).toBe('发送')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('')
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.uid).toBe(task!.clientUid)
    expect(JSON.stringify(renderer!.toJSON())).toContain('草稿未能')
  })
  it('retains the original request if browser storage also fails during a lost acceptance response', async () => {
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return {conversation,messages:[],hasMore:false,beforeSeq:0}
      if (op === 'team.app.send.enqueue') {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
        throw new Error('connection lost')
      }
      return []
    })
    await mount(); await send()
    const request = mocks.call.mock.calls.find(call => call[0] === 'team.app.send.enqueue')![1]
    expect(JSON.parse(localStorage.getItem(storageKey)!).attempt.uid).toBe(request.clientUid)
    expect(renderer!.root.findByType(ArkmeComposerSendButton).props.ariaLabel).toBe('重试')
    expect(JSON.stringify(renderer!.toJSON())).toContain('草稿未能保存到本机')
  })
  it('recovers a frozen edit by exact receipt after remount without overwriting a later version',async()=>{
    const pending={messageKey:'own',messageRef:'old-opaque-ref',version:1,content:{template_kind:1,text_content:'未确认的修改'},revisionUid:'stable-edit',protocolVersion:1,metadataRef:'sealed-private'}
    localStorage.setItem(storageKey,JSON.stringify({text:'下一条草稿',assets:[],pendingEdit:pending}))
    const own:TeamMessage={key:'own',ref:'refreshed-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:3,contentStatus:'available',content:{template_kind:1,text_content:'后续版本'},media:[]}
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.receipt'?{revisionUid:'stable-edit',accepted:true,acceptedVersion:2,currentVersion:3}:[])
    await mount()
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('未确认的修改')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(true)
    await send()
    expect(mocks.call.mock.calls.filter(([op])=>op==='team.app.edit')).toHaveLength(0)
    const saved=JSON.parse(localStorage.getItem(storageKey)!)
    expect(saved.pendingEdit).toBeUndefined();expect(saved.text).toBe('下一条草稿')
  })
  it.skipIf(!process.env.T15_OWNER_STACK)('UI input/send/edit/snapshot reaches the real owner stack',async()=>{
    const live=await liveTeamSnapshotStack(process.env.T15_OWNER_STACK!)
    try {
      const opened=await live.dispatch('team.app.open',{publicRef:'a'.repeat(32)}) as {conversation:TeamConversation}
      arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:2});socialAccessStore.confirm('test:2',true)
      mocks.call.mockImplementation((op,params,signal)=>live.dispatch(op,params??{},signal))
      await act(async()=>{renderer=create(<TeamConversationPane conversation={opened.conversation} accountKey="test:2" />);await tick()})
      await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('T15 PC UI input'))
      await vi.waitFor(()=>expect(renderer!.root.findByType(ArkmeComposerSendButton).props.disabled).toBe(false),{timeout:10000})
      await send()
      await vi.waitFor(()=>expect(mocks.call.mock.calls.some(([op])=>op==='team.app.send.enqueue'),JSON.stringify(renderer!.toJSON())).toBe(true),{timeout:10000})
      await live.teamDelivery.recover()
      await act(async()=>{invalidateTeamMessages('test:2');await tick()})
      const ownRow=()=>renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.content?.text_content==='T15 PC UI input')!
      await vi.waitFor(()=>expect(ownRow()?.props.message.canEdit).toBe(true),{timeout:10000})
      await act(async()=>{ownRow().props.onSnapshot();await tick()})
      await vi.waitFor(()=>expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail?.startAtMillis).toBeGreaterThan(0),{timeout:10000})
      const initial=renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail
      expect(initial.completeAtMillis).toBeGreaterThanOrEqual(initial.startAtMillis)
      await act(async()=>renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.onClose())
      await act(async()=>ownRow().props.onEdit())
      await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('T15 PC UI edited'))
      await send()
      await vi.waitFor(()=>expect(renderer!.root.findAllByType(TeamConversationMessage).some(row=>row.props.message.content?.text_content==='T15 PC UI edited'),JSON.stringify(live.trace.slice(-8))).toBe(true),{timeout:10000})
      const edited=renderer!.root.findAllByType(TeamConversationMessage).find(row=>row.props.message.content?.text_content==='T15 PC UI edited')!
      await act(async()=>edited.props.onSnapshot())
      await vi.waitFor(()=>expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail?.editDurationMillis).toBeGreaterThanOrEqual(0),{timeout:10000})
      expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail.startAtMillis).toBe(initial.startAtMillis)
      live.fixture.pcUIEndToEnd=true;await live.save()
    } finally {await act(async()=>renderer?.unmount());renderer=undefined;await live.close()}
  },30000)
  it('uses the input-time location while a slow background-file stage remains pending',async()=>{
    const finish=vi.spyOn(ArkmeRecordInputCaptureOwner.prototype,'finishForSubmit').mockResolvedValue({schemaVersion:1,captureId:'frozen',completedAtMillis:1000,recordDurationMillis:0,captureContext:{clientName:'frozen device'},location:{latitude:30,longitude:114,capturedAtMillis:1000},backgroundSound:{enabled:true,state:'captured',segments:[{blob:new Blob(['recorded']),fileName:'background.webm',amplitudes:[0,0.5]}],amplitudes:[0,0.5]}} as never);
    const location=vi.spyOn(recordLocation,'captureArkmeRecordLocation').mockResolvedValue({latitude:30,longitude:114,capturedAtMillis:1000});
    let release!:(v:unknown)=>void;
    mocks.stage.mockImplementation(()=>new Promise(resolve=>release=resolve));
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.capabilities'?{schemaVersion:1,recordPropertiesVersion:1}:op==='team.app.snapshot.seal'?{metadataRef:'sealed'}:op==='team.app.send.enqueue'?accepted():[]);
    try {
      await mount();await send();
      await vi.waitFor(()=>expect(mocks.stage).toHaveBeenCalled());
      expect(location).not.toHaveBeenCalled();
      expect(mocks.call.mock.calls.find(([op])=>op==='team.app.snapshot.seal')![1].metadata.capture_context.automatic_location).toMatchObject({lat:30,lon:114,captured_at:1000});
      expect(mocks.call.mock.calls.some(([op])=>op==='team.app.send.enqueue')).toBe(false);
      await act(async()=>{release({fileRef:'background-local',fileName:'background.webm',mimeType:'audio/webm',size:8,fileKind:2});await tick()});
      await vi.waitFor(()=>expect(mocks.call.mock.calls.some(([op])=>op==='team.app.send.enqueue')).toBe(true));
      expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')![1].backgroundSound.fileRefs).toEqual(['background-local']);
    } finally {finish.mockRestore();location.mockRestore();mocks.stage.mockReset()}
  });
  it('freezes the input only during metadata preparation and accepts the original send',async()=>{
    const reply={messageRef:'parent-ref',messageKey:'parent',version:1,text:'original parent',senderName:'同事'}
    localStorage.setItem(storageKey,JSON.stringify({text:'问题',assets:[],reply}))
    let release!:(value:unknown)=>void
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.capabilities'?new Promise(resolve=>release=resolve):op==='team.app.send.enqueue'?accepted():[])
    await mount();await send()
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(true)
    expect(renderer!.root.findByType(ArkmeComposerTargetPreview).props.disabled).toBe(true)
    await act(async()=>renderer!.root.findByType(ArkmeComposerTargetPreview).props.onClose())
    await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('must not replace frozen input'))
    await act(async()=>release({schemaVersion:0}))
    await vi.waitFor(()=>expect(mocks.call.mock.calls.some(([op])=>op==='team.app.send.enqueue')).toBe(true))
    expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')![1].content.text_content).toBe('问题')
    expect(mocks.call.mock.calls.find(([op])=>op==='team.app.send.enqueue')![1].reply).toEqual(reply)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    await act(async()=>renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('next draft'))
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('next draft')
  })
  it('can dismiss an orphaned edit recovery item while preserving the next composer',async()=>{
    localStorage.setItem(storageKey,JSON.stringify({text:'下一条草稿',assets:[],pendingEdit:{messageKey:'deleted',messageRef:'old-ref',version:1,content:{template_kind:1,text_content:'old edit'},revisionUid:'stable-edit',protocolVersion:1,metadataRef:'sealed-private'}}))
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[],hasMore:false,beforeSeq:0}:[])
    await mount()
    const dismiss=renderer!.root.findAllByType('button').find(button=>button.children.includes('关闭待核对项'))!
    await act(async()=>dismiss.props.onClick())
    const saved=JSON.parse(localStorage.getItem(storageKey)!)
    expect(saved.pendingEdit).toBeUndefined();expect(saved.text).toBe('下一条草稿')
    expect(mocks.call.mock.calls.some(([op])=>op==='team.app.edit')).toBe(false)
  })
  it('discards a late private snapshot after closing the dialog',async()=>{
    const own:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{template_kind:1,text_content:'body'},media:[]}
    let finish!:(value:unknown)=>void
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.read'?new Promise(resolve=>finish=resolve):[])
    await mount();await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    await act(async()=>renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.onClose())
    await act(async()=>finish({schemaVersion:1,version:1,snapshotVersion:1,recorded:true,detail:{itemUid:'opaque',textContent:'',backgroundSound:'unknown',captureContext:{clientName:'private-device'}}}))
    expect(renderer!.root.findAllByType(ArkmeMessageSnapshotDialog)).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('private-device')
  })

  it('does not reload private snapshots from focus online or retry while hidden',async()=>{
    const own:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{template_kind:1,text_content:'original preview'},media:[]}
    const value={schemaVersion:1,version:1,snapshotVersion:1,recorded:true,detail:{itemUid:'opaque',textContent:'',backgroundSound:'unknown',captureContext:{clientName:'private-device'}}}
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.read'?value:[])
    await mount();await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    const reads=()=>mocks.call.mock.calls.filter(([op])=>op==='team.app.snapshot.read').length
    const before=reads()
    const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
    await act(async()=>document.dispatchEvent(new Event('visibilitychange')))
    await act(async()=>{window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('online'))})
    await act(async()=>renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.onRetry())
    expect(reads()).toBe(before)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('private-device')
    visibility.mockReturnValue('visible')
    await act(async()=>document.dispatchEvent(new Event('visibilitychange')))
    expect(reads()).toBe(before+1)
    expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail.captureContext.clientName).toBe('private-device')
  })
  it('preserves the original snapshot message preview during loading and failure',async()=>{
    const own:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{template_kind:1,text_content:'original message preview'},media:[]}
    let reject!:(reason:unknown)=>void
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.read'?new Promise((_,fail)=>reject=fail):[])
    await mount();await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).findByType(ArkmeRichText).props.text).toBe('original message preview')
    await act(async()=>reject(new Error('temporary read failure')))
    expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).findByType(ArkmeRichText).props.text).toBe('original message preview')
  })

  it('discards a private response if visibility changed before the lifecycle event',async()=>{
    const own:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{template_kind:1,text_content:'body'},media:[]}
    let finish!:(value:unknown)=>void
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.read'?new Promise(resolve=>finish=resolve):[])
    await mount();await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
    await act(async()=>finish({schemaVersion:1,detail:{captureContext:{clientName:'private-hidden-device'}}}))
    expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.detail).toBeUndefined()
  })

  it('rejects snapshot facts for a newer version than the displayed message',async()=>{
    const own:TeamMessage={key:'own',ref:'own-ref',seq:1,revision:1,side:'external',sender:{nickname:'我'},own:true,state:'published',createdAt:1000,canEdit:true,canDelete:true,version:1,contentStatus:'available',content:{template_kind:1,text_content:'version one preview'},media:[]}
    mocks.call.mockImplementation(async op=>op==='team.app.timeline'?{conversation,messages:[own],hasMore:false,beforeSeq:0}:op==='team.app.snapshot.read'?{schemaVersion:1,version:2,snapshotVersion:1,recorded:true,detail:{itemUid:'opaque',textContent:'',backgroundSound:'unknown',captureContext:{clientName:'newer-private-device'}}}:[])
    await mount();await act(async()=>renderer!.root.findByType(TeamConversationMessage).props.onSnapshot())
    const snapshot=renderer!.root.findByType(ArkmeMessageSnapshotDialog)
    expect(snapshot.props.detail).toBeUndefined()
    expect(snapshot.props.loadError).toContain('消息已更新')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('newer-private-device')
  })

  it('ignores a stale microphone authorization failure from a previously closed team snapshot', async () => {
    const msgA: TeamMessage = { key: 'own-a', ref: 'own-a-ref', seq: 1, revision: 1, side: 'external', sender: { nickname: '我' }, own: true, state: 'published', createdAt: 1000, canEdit: true, canDelete: true, version: 1, contentStatus: 'available', content: { template_kind: 1, text_content: '消息A' }, media: [] }
    const msgB: TeamMessage = { key: 'own-b', ref: 'own-b-ref', seq: 2, revision: 1, side: 'external', sender: { nickname: '我' }, own: true, state: 'published', createdAt: 2000, canEdit: true, canDelete: true, version: 1, contentStatus: 'available', content: { template_kind: 1, text_content: '消息B' }, media: [] }
    let rejectMic!: (error: unknown) => void
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((_resolve, reject) => { rejectMic = reject }))
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions')
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: vi.fn(async () => ({ state: 'prompt' as PermissionState })) } })
    const openSettings = vi.spyOn(arkmeUi, 'openDshSettings').mockImplementation(() => {})
    try {
      mocks.call.mockImplementation(async (op: string) => {
        if (op === 'team.app.timeline') return { conversation, messages: [msgA, msgB], hasMore: false, beforeSeq: 0 }
        if (op === 'provider.capabilities') return { contractVersion: 1, provider: '@senguoyun/dsh-arkme', sdk: '@senguoyun/dsh-arkme/sdk', environment: 'prod', features: { backgroundSound: true }, limits: {} }
        if (op === 'settings.background-sound.get') return { userId: 7, found: true, enabled: true, eligible: true, memberType: 2, eligibilityReason: 'eligible' }
        if (op === 'team.app.snapshot.read') return { schemaVersion: 1, version: 1, snapshotVersion: 1, recorded: true, detail: { itemUid: 'opaque', textContent: '', backgroundSound: 'not-recorded' } }
        return []
      })
      await mount()
      const messages = renderer!.root.findAllByType(TeamConversationMessage)
      await act(async () => messages[0]!.props.onSnapshot())
      const snapshotA = renderer!.root.findByType(ArkmeMessageSnapshotDialog)
      expect(snapshotA.props.item.textContent).toBe('消息A')
      await act(async () => { snapshotA.props.onAuthorizeBackgroundSound() })
      expect(getUserMedia).toHaveBeenCalledTimes(1)

      // Close A and open B before A's microphone request settles.
      await act(async () => snapshotA.props.onClose())
      await act(async () => messages[1]!.props.onSnapshot())
      expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.item.textContent).toBe('消息B')

      // Old request fails with a transient device-busy error mapped to 'prompt'.
      await act(async () => { rejectMic(Object.assign(new Error('busy'), { name: 'NotReadableError' })); await tick() })
      expect(openSettings).not.toHaveBeenCalled()
      expect(renderer!.root.findByType(ArkmeMessageSnapshotDialog).props.item.textContent).toBe('消息B')
    } finally {
      openSettings.mockRestore()
      if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
      else delete (navigator as unknown as Record<string, unknown>).mediaDevices
      if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions)
      else delete (navigator as unknown as Record<string, unknown>).permissions
    }
  })

})
