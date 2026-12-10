// @vitest-environment jsdom
import { useState } from 'react'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { detailExtensionSends } from '../src/client/detail-extension-send.js'
import { socialAccessStore } from '../src/client/social-access-store.js'
import type { ArkmeTimelineItem } from '../src/types.js'

vi.mock('react-dom', async original => ({ ...await original<object>(), createPortal: (children: unknown) => children }))

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  continuations: vi.fn(),
  retryContinuation: vi.fn(),
  fileCapabilities: vi.fn(async () => ({ version: 1, maxFileBytes: 1_000, maxImageBytes: 1_000, maxAttachments: 9 })),
  stageFile: vi.fn(async (file: { name: string; type: string; size: number }) => ({
    fileRef: 'arkme-file-v1.11111111-1111-4111-8111-111111111111',
    fileName: file.name, mimeType: file.type, size: file.size, fileKind: 1,
  })),
  removeLocalFile: vi.fn(async () => undefined),
  openLocalFile: vi.fn(async () => ({ opened: true })),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
  ArkmeClientError: class ArkmeClientError extends Error {
    constructor(readonly body: { code: string; message: string; retryable: boolean }) {
      super(body.message)
    }
  },
}))

vi.mock('../src/sdk/index.js', () => ({
  createArkmeSdk: () => ({
    fileCapabilities: mocks.fileCapabilities,
    stageFile: mocks.stageFile,
    removeLocalFile: mocks.removeLocalFile,
    openLocalFile: mocks.openLocalFile,
    localFileUrl: (fileRef: string) => `/arkme-local/${fileRef}`,
    sourceMessageThoughtContinuations: mocks.continuations,
    retrySourceMessageThoughtContinuation: mocks.retryContinuation,
  }),
}))

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditor: () => null }
})

import { ArkmeTimelineDetailDrawer } from '../src/client/ArkmeNoteDetails.js'
import { ArkmeRichComposerInput } from '../src/client/ArkmeRichComposerInput.js'
import { RecordThoughtMessageFooter, RecordThoughtsProvider } from '../src/client/RecordThoughts.js'
import { publishThoughtInvalidation } from '../src/client/thought-invalidations.js'

const ownChatMessage: ArkmeTimelineItem = {
  itemUid: 'chat-root-1',
  messageActionRef: 'signed-chat-action',
  senderName: '我',
  isMe: true,
  sendAtMillis: 1_710_000_000_000,
  title: '',
  textContent: '刚才发的私聊消息',
  status: 1,
}

const mounted = new Set<ReactTestRenderer>()
function renderTree(element: Parameters<typeof createRenderer>[0]): ReactTestRenderer {
  const view = createRenderer(element)
  mounted.add(view)
  return view
}
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  const children = (node as { children?: unknown[] }).children
  return Array.isArray(children) ? children.map(textOf).join('') : ''
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  mocks.callArkme.mockReset()
  mocks.continuations.mockReset().mockResolvedValue({ accountScope: 'test:11', supported: true, items: [] })
  mocks.retryContinuation.mockReset()
  mocks.stageFile.mockClear()
  mocks.removeLocalFile.mockClear()
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
  socialAccessStore.confirm('test:11', true)
  detailExtensionSends.clear()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:detail-preview')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(() => {
  for (const view of mounted) act(() => view.unmount())
  mounted.clear()
  detailExtensionSends.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('chat companion thought sidebar detail and multi-turn private reply', () => {
  it('opens scene 5 thought directly in sidebar detail with inline content and completes multi-turn private replies with biz_type=10 wakeup', async () => {
    const initialThought = {
      id: 'chat-root-1:5', recordUid: 'chat-root-1', content: '**Arko 初始伴随想法**',
      biz: 1 as const, scene: 5 as const, visibility: 'user' as const, status: 'ready' as const, generation: 1,
      replyTargetRef: 'signed-initial-thought-ref',
    }
    const uuids = [
      '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
    ]
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => uuids.shift()!) })

    const remoteExtensions: unknown[] = []
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.thoughts.query') return { accountScope: 'test:11', items: [initialThought] }
      if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [], recallMode: 'embedding' }
      if (operation === 'source.message-extension.context') return { parentRecordUid: 'chat-root-1', extensionCount: remoteExtensions.length, extensions: [...remoteExtensions] }
      if (operation === 'provider.capabilities') return { features: { markdownQuickNotes: false } }
      if (operation === 'source.message-extension.extend') {
        const ext = {
          recordUid: params?.recordUid, parentRecordUid: 'chat-root-1', level: 2, sourceKind: 'record_extension',
          senderDisplayName: '我', title: '', textContent: params?.textContent, sendAtMillis: 1_710_000_010_000,
          templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [],
          privateThoughtReply: true, privateThoughtReplyRef: `priv-ref-${String(params?.recordUid)}`,
          thoughtReply: { thoughtId: initialThought.id, recordUid: 'chat-root-1', generation: 1, visibility: 'user', content: initialThought.content },
        }
        remoteExtensions.push(ext)
        return { recordUid: params?.recordUid, parentRecordUid: 'chat-root-1', status: 1, localState: 'synced', privateThoughtReply: true, extension: ext }
      }
      throw new Error(`unexpected ${operation}`)
    })

    function Harness() {
      const [drawerOpen, setDrawerOpen] = useState(false)
      return <RecordThoughtsProvider accountScope="test:11" sourceRef="private-source" sourceKey="private-key" chat enabled>
        <RecordThoughtMessageFooter item={ownChatMessage} onOpen={() => setDrawerOpen(true)}><span>12:00</span></RecordThoughtMessageFooter>
        {drawerOpen && <ArkmeTimelineDetailDrawer
          item={ownChatMessage} sourceRef="private-source" sourceIdentityKey="private-key" sourceKind="private_chat"
          showOriginal={false} onClose={() => setDrawerOpen(false)} onToggleOriginal={() => {}}
        />}
      </RecordThoughtsProvider>
    }

    let view!: ReactTestRenderer
    await act(async () => { view = renderTree(<Harness/>) })
    await act(async () => vi.advanceTimersByTimeAsync(32))

    // 1. Click bubble entry -> opens sidebar detail directly (no popup dialog).
    const entryBtn = view.root.findByProps({ 'data-arkme-thought-entry-button': true })
    expect(JSON.stringify(view.toJSON())).toContain('Arko有想法')
    expect(JSON.stringify(view.toJSON())).toContain('仅你可见')
    await act(async () => { entryBtn.props.onClick({ stopPropagation() {} }) })
    await act(async () => Promise.resolve())

    expect(view.root.findAllByProps({ 'data-arkme-chat-suggestion-dialog': true })).toHaveLength(0)
    expect(view.root.findAllByProps({ 'data-arkme-chat-suggestion-entry': true })).toHaveLength(0)
    const thoughtRow = view.root.findByProps({ 'data-arkme-thought-reply': 'chat-root-1:5' })
    expect(textOf(thoughtRow)).toContain('Arko 初始伴随想法')

    // 2. Click explicit "回复" button on Arko's reply -> composer enters isolated private reply mode.
    const replyAction = thoughtRow.findByProps({ 'data-arkme-thought-reply-action': 'chat-root-1:5' })
    await act(async () => { replyAction.props.onClick({ stopPropagation() {} }) })
    expect(view.root.findByProps({ 'data-arkme-detail-reply-private': 'true' })).toBeDefined()
    expect(view.root.findByType(ArkmeRichComposerInput).props.placeholder).toBe('回复 Arko（仅你可见）…')
    expect(view.root.findByProps({ 'data-arkme-detail-extension-file-input': 'true' }).props.disabled).toBe(true)

    // 3. Send Turn 1 private follow-up -> triggers thoughtReplyRef and shows generating continuation.
    act(() => { view.root.findByType(ArkmeRichComposerInput).props.onTextChange('展开说说第一点') })
    await act(async () => {
      view.root.findByProps({ 'aria-label': '发送延展' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const extendCall1 = mocks.callArkme.mock.calls.find(([op]) => op === 'source.message-extension.extend')!
    expect(extendCall1[1]).toMatchObject({
      textContent: '展开说说第一点',
      thoughtReplyRef: 'signed-initial-thought-ref',
      fileRefs: [],
    })
    expect(JSON.stringify(view.toJSON())).toContain('Arko 正在回复')

    // While Arko continuation is pending, trying to reply again shows pending guard and disables send.
    await act(async () => { replyAction.props.onClick({ stopPropagation() {} }) })
    expect(view.root.findByProps({ 'data-arkme-thought-reply-pending': true })).toBeDefined()
    act(() => { view.root.findByType(ArkmeRichComposerInput).props.onTextChange('重复发送测试') })
    expect(view.root.findByProps({ 'aria-label': '发送延展' }).props.disabled).toBe(true)
    await act(async () => { view.root.findByProps({ 'aria-label': '取消回复' }).props.onClick() })

    // 4. biz_type=10 SSE arrives -> immediately wakes continuation fetch without waiting 3s!
    const contId = 'a'.repeat(64)
    mocks.continuations.mockResolvedValue({
      accountScope: 'test:11', supported: true, items: [{
        id: contId, recordUid: 'chat-root-1', replyRecordUid: '11111111-1111-4111-8111-111111111111',
        biz: 2, status: 'ready', visibility: 'user', generation: 1, createdAtMillis: 1_710_000_020_000,
        canRetry: false, content: '第一点的具体建议如下', replyTargetRef: 'signed-cont-turn-1-ref',
      }],
    })
    await act(async () => {
      publishThoughtInvalidation({ accountScope: 'test:11', sourceKey: 'private-key', thoughtReplyRootUid: 'chat-root-1' })
      await Promise.resolve(); await Promise.resolve()
    })
    const contRow = view.root.findByProps({ 'data-arkme-thought-reply': contId })
    expect(textOf(contRow)).toContain('第一点的具体建议如下')

    // 5. Continue Turn 2 by clicking "回复" on Arko's continuation -> sends Turn 1 continuation's replyTargetRef!
    await act(async () => { contRow.findByProps({ 'data-arkme-thought-reply-action': contId }).props.onClick({ stopPropagation() {} }) })
    act(() => { view.root.findByType(ArkmeRichComposerInput).props.onTextChange('那第二步呢？') })
    await act(async () => {
      view.root.findByProps({ 'aria-label': '发送延展' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const extendCalls = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.message-extension.extend')
    expect(extendCalls).toHaveLength(2)
    expect(extendCalls[1]![1]).toMatchObject({
      textContent: '那第二步呢？',
      thoughtReplyRef: 'signed-cont-turn-1-ref',
      fileRefs: [],
    })
  })

  it('enforces P0 group-chat visibility isolation, chronological continuation ordering, and read-only human private turns', async () => {
    const publicExt = {
      recordUid: 'pub-turn', parentRecordUid: 'chat-root-1', level: 2, sourceKind: 'record_extension',
      senderDisplayName: '同事', title: '', textContent: '公开群延展', sendAtMillis: 1_710_000_010_000,
      templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [],
    }
    const privateExt = {
      recordUid: 'priv-turn', parentRecordUid: 'chat-root-1', level: 2, sourceKind: 'record_extension',
      senderDisplayName: '我', title: '', textContent: '私密追问', sendAtMillis: 1_710_000_020_000,
      templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [],
      privateThoughtReply: true, privateThoughtReplyRef: 'priv-ref-should-not-trigger',
      thoughtReply: { thoughtId: 'chat-root-1:4', recordUid: 'chat-root-1', generation: 1, visibility: 'user', content: '群聊初始伴随想法' },
    }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'chat.thoughts.query') return { accountScope: 'test:11', items: [
        { id: 'chat-root-1:4', recordUid: 'chat-root-1', content: '群聊初始伴随想法', biz: 1, scene: 4, visibility: 'user', status: 'ready', generation: 1, replyTargetRef: 'signed-group-thought' },
      ] }
      if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [], recallMode: 'embedding' }
      if (operation === 'source.message-extension.context') return { parentRecordUid: 'chat-root-1', extensionCount: 2, extensions: [publicExt, privateExt] }
      if (operation === 'provider.capabilities') return { features: { markdownQuickNotes: false } }
      throw new Error(`unexpected ${operation}`)
    })
    // API returns newest-first mixed user + members continuations, including mismatched visibility entries.
    mocks.continuations.mockResolvedValue({
      accountScope: 'test:11', supported: true, items: [
        { id: 'b'.repeat(64), recordUid: 'chat-root-1', replyRecordUid: 'priv-turn', biz: 2, status: 'ready', visibility: 'user', generation: 2, createdAtMillis: 200, canRetry: false, content: '私密续答第二条', replyTargetRef: 'ref-priv-2' },
        { id: 'a'.repeat(64), recordUid: 'chat-root-1', replyRecordUid: 'priv-turn', biz: 2, status: 'ready', visibility: 'user', generation: 1, createdAtMillis: 100, canRetry: false, content: '私密续答第一条', replyTargetRef: 'ref-priv-1' },
        { id: 'c'.repeat(64), recordUid: 'chat-root-1', replyRecordUid: 'priv-turn', biz: 2, status: 'ready', visibility: 'members', generation: 1, createdAtMillis: 150, canRetry: false, content: '不应混入私密区的公开续答', replyTargetRef: 'ref-leak-members' },
        { id: 'd'.repeat(64), recordUid: 'chat-root-1', replyRecordUid: 'pub-turn', biz: 2, status: 'ready', visibility: 'members', generation: 1, createdAtMillis: 120, canRetry: false, content: '公开群续答', replyTargetRef: 'ref-pub-1' },
        { id: 'e'.repeat(64), recordUid: 'chat-root-1', replyRecordUid: 'pub-turn', biz: 2, status: 'ready', visibility: 'user', generation: 1, createdAtMillis: 130, canRetry: false, content: '不应混入公开区的私密续答', replyTargetRef: 'ref-leak-user' },
      ],
    })

    let view!: ReactTestRenderer
    await act(async () => {
      view = renderTree(<RecordThoughtsProvider accountScope="test:11" sourceRef="group-source" sourceKey="group-key" chat enabled>
        <ArkmeTimelineDetailDrawer
          item={ownChatMessage} sourceRef="group-source" sourceIdentityKey="group-key" sourceKind="group_chat"
          showOriginal={false} onClose={() => {}} onToggleOriginal={() => {}}
        />
      </RecordThoughtsProvider>)
    })
    await act(async () => vi.advanceTimersByTimeAsync(32))

    const privSlot = textOf(view.root.findByProps({ 'data-arkme-detail-continuation-slot': 'priv-turn' }))
    expect(privSlot).toContain('私密续答第一条')
    expect(privSlot).toContain('私密续答第二条')
    expect(privSlot.indexOf('私密续答第一条')).toBeLessThan(privSlot.indexOf('私密续答第二条'))
    expect(privSlot).not.toContain('不应混入私密区的公开续答')

    const pubSlot = textOf(view.root.findByProps({ 'data-arkme-detail-continuation-slot': 'pub-turn' }))
    expect(pubSlot).toContain('公开群续答')
    expect(pubSlot).not.toContain('不应混入公开区的私密续答')

    // Human private follow-up row is NOT a selectable reply target (prevents silent private_thought_reply_ref without Arko).
    const privRow = view.root.findByProps({ 'data-arkme-note-extension-item': 'priv-turn' })
    expect(privRow.props.role).toBeUndefined()
    await act(async () => { privRow.props.onClick?.({ stopPropagation() {} }) })
    expect(view.root.findAllByProps({ 'data-arkme-detail-reply-target': 'extension' })).toHaveLength(0)

    // Public human comment row remains selectable as normal.
    const pubRow = view.root.findByProps({ 'data-arkme-note-extension-item': 'pub-turn' })
    expect(pubRow.props.role).toBe('button')
    await act(async () => { pubRow.props.onClick({ stopPropagation() {} }) })
    expect(view.root.findByProps({ 'data-arkme-detail-reply-target': 'extension' })).toBeDefined()
  })

  it('enforces P1 draft and attachment isolation between public extensions and private Arko replies', async () => {
    const uuids = [
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', // Attachment placeholder
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', // Private send recordUid
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc', // Private send relationUid
    ]
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => uuids.shift()!) })

    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.thoughts.query') return { accountScope: 'test:11', items: [
        { id: 'chat-root-1:5', recordUid: 'chat-root-1', content: '私聊想法', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 1, replyTargetRef: 'signed-private-ref' },
      ] }
      if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [], recallMode: 'embedding' }
      if (operation === 'source.message-extension.context') return { parentRecordUid: 'chat-root-1', extensionCount: 0, extensions: [] }
      if (operation === 'provider.capabilities') return { features: { markdownQuickNotes: false } }
      if (operation === 'source.message-extension.extend') return {
        recordUid: params?.recordUid, parentRecordUid: 'chat-root-1', status: 1, localState: 'synced', privateThoughtReply: true,
        extension: { recordUid: params?.recordUid, parentRecordUid: 'chat-root-1', level: 2, sourceKind: 'record_extension', senderDisplayName: '我', title: '', textContent: params?.textContent, sendAtMillis: 1, templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [], privateThoughtReply: true },
      }
      throw new Error(`unexpected ${operation}`)
    })

    let view!: ReactTestRenderer
    await act(async () => {
      view = renderTree(<RecordThoughtsProvider accountScope="test:11" sourceRef="private-source" sourceKey="private-key" chat enabled>
        <ArkmeTimelineDetailDrawer
          item={ownChatMessage} sourceRef="private-source" sourceIdentityKey="private-key" sourceKind="private_chat"
          showOriginal={false} onClose={() => {}} onToggleOriginal={() => {}}
        />
      </RecordThoughtsProvider>)
    })
    await act(async () => vi.advanceTimersByTimeAsync(32))

    // 1. Draft a public comment + attach an image.
    act(() => { view.root.findByType(ArkmeRichComposerInput).props.onTextChange('公开讨论草稿') })
    const fileInput = view.root.findByProps({ 'data-arkme-detail-extension-file-input': 'true' })
    await act(async () => {
      await fileInput.props.onChange({ currentTarget: { files: [{ name: 'public.png', type: 'image/png', size: 12 }], value: '' } })
      await Promise.resolve()
    })
    expect(view.root.findAllByProps({ 'aria-label': 'public.png，第 1 个附件' })).toHaveLength(1)

    // 2. Switch to replying privately to Arko -> public text & attachment are hidden, composer starts clean.
    await act(async () => { view.root.findByProps({ 'data-arkme-thought-reply-action': 'chat-root-1:5' }).props.onClick({ stopPropagation() {} }) })
    expect(view.root.findByType(ArkmeRichComposerInput).props.value).toBe('')
    expect(view.root.findAllByProps({ 'aria-label': 'public.png，第 1 个附件' })).toHaveLength(0)

    // Pasting files in private mode must be blocked.
    await act(async () => {
      view.root.findByType(ArkmeRichComposerInput).props.onPaste({
        clipboardData: { items: [], files: [{ name: 'secret.png', type: 'image/png', size: 10 }] },
        preventDefault() {},
      })
      await Promise.resolve()
    })
    expect(mocks.stageFile).toHaveBeenCalledTimes(1) // Only the earlier public.png!

    // 3. Type sensitive private draft, then cancel reply -> private text MUST NOT leak to public composer!
    act(() => { view.root.findByType(ArkmeRichComposerInput).props.onTextChange('仅我可见的私密想法') })
    await act(async () => { view.root.findByProps({ 'aria-label': '取消回复' }).props.onClick() })
    expect(view.root.findByType(ArkmeRichComposerInput).props.value).toBe('公开讨论草稿')
    expect(view.root.findAllByProps({ 'aria-label': 'public.png，第 1 个附件' })).toHaveLength(1)

    // 4. Re-enter private reply mode -> private draft is preserved, sending sends ONLY private text with fileRefs: [].
    await act(async () => { view.root.findByProps({ 'data-arkme-thought-reply-action': 'chat-root-1:5' }).props.onClick({ stopPropagation() {} }) })
    expect(view.root.findByType(ArkmeRichComposerInput).props.value).toBe('仅我可见的私密想法')
    await act(async () => {
      view.root.findByProps({ 'aria-label': '发送延展' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-extension.extend', expect.objectContaining({
      textContent: '仅我可见的私密想法',
      thoughtReplyRef: 'signed-private-ref',
      fileRefs: [],
    }), expect.any(AbortSignal))
    // After sending private reply, returns to public mode with untouched public draft & attachment!
    expect(view.root.findByType(ArkmeRichComposerInput).props.value).toBe('公开讨论草稿')
    expect(view.root.findAllByProps({ 'aria-label': 'public.png，第 1 个附件' })).toHaveLength(1)
  })

  it('preserves a concurrently staging public attachment when switching into private Arko reply mode and back', async () => {
    let finishStage!: (value: { fileRef: string; fileName: string; mimeType: string; size: number; fileKind: 1 }) => void
    mocks.stageFile.mockImplementationOnce(() => new Promise(resolve => { finishStage = resolve }))
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'chat.thoughts.query') return { accountScope: 'test:11', items: [
        { id: 'chat-root-1:5', recordUid: 'chat-root-1', content: '私聊想法', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 1, replyTargetRef: 'signed-private-ref' },
      ] }
      if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [], recallMode: 'embedding' }
      if (operation === 'source.message-extension.context') return { parentRecordUid: 'chat-root-1', extensionCount: 0, extensions: [] }
      if (operation === 'provider.capabilities') return { features: { markdownQuickNotes: false } }
      throw new Error(`unexpected ${operation}`)
    })
    let view!: ReactTestRenderer
    await act(async () => {
      view = renderTree(<RecordThoughtsProvider accountScope="test:11" sourceRef="private-source" sourceKey="private-key" chat enabled>
        <ArkmeTimelineDetailDrawer
          item={ownChatMessage} sourceRef="private-source" sourceIdentityKey="private-key" sourceKind="private_chat"
          showOriginal={false} onClose={() => {}} onToggleOriginal={() => {}}
        />
      </RecordThoughtsProvider>)
    })
    await act(async () => vi.advanceTimersByTimeAsync(32))

    // Start staging in public mode, then immediately switch to private mode BEFORE stageFile resolves.
    const fileInput = view.root.findByProps({ 'data-arkme-detail-extension-file-input': 'true' })
    await act(async () => {
      void fileInput.props.onChange({ currentTarget: { files: [{ name: 'in-flight.png', type: 'image/png', size: 16 }], value: '' } })
      await Promise.resolve()
    })
    await act(async () => { view.root.findByProps({ 'data-arkme-thought-reply-action': 'chat-root-1:5' }).props.onClick({ stopPropagation() {} }) })
    expect(view.root.findAllByProps({ 'aria-label': 'in-flight.png，第 1 个附件' })).toHaveLength(0)

    // Staging resolves while still in private mode -> must NOT appear in private mode, MUST appear when returning to public mode!
    await act(async () => {
      finishStage({ fileRef: 'arkme-file-v1.99999999-9999-4999-8999-999999999999', fileName: 'in-flight.png', mimeType: 'image/png', size: 16, fileKind: 1 })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(view.root.findAllByProps({ 'aria-label': 'in-flight.png，第 1 个附件' })).toHaveLength(0)
    await act(async () => { view.root.findByProps({ 'aria-label': '取消回复' }).props.onClick() })
    expect(view.root.findAllByProps({ 'aria-label': 'in-flight.png，第 1 个附件' })).toHaveLength(1)
  })
})
