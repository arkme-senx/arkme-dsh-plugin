import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSourceItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  refresh: vi.fn(),
  directoryRows: [] as Array<{ kind: 'target'; target: { kind: 'source'; source: ArkmeSourceItem }; pinned: boolean; activeAtMillis: number }>,
  auth: { status: 'authenticated' as const, environment: 'test' as const, userId: 11 },
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
  ArkmeClientError: class ArkmeClientError extends Error { body = { message: this.message } },
}))
vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => ({ auth: mocks.auth }),
    subscribe: () => () => {},
  },
}))
vi.mock('../src/client/direct-message-admission.js', () => ({
  requireDirectMessageSendAllowed: vi.fn(async () => {}),
}))
vi.mock('../src/client/unified-forward-directory.js', () => ({
  useUnifiedForwardDirectory: () => ({
    rows: mocks.directoryRows,
    searchableHiddenRows: [],
    preferences: {},
    loading: false,
    hasMore: false,
    workspaceSupported: false,
    conversations: [],
    error: '',
    refresh: mocks.refresh,
  }),
}))
vi.mock('../src/client/ArkmeAvatar.js', () => ({ ArkmeDirectorySourceAvatar: () => null, ArkmeUserAvatar: () => null }))
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamChannelAvatar: () => null }))
vi.mock('../src/client/team-avatar-image-runtime.js', () => ({ teamAvatarImages: {} }))

import { ArkmeActionMenu } from '../src/client/ArkmeDshMenu.js'
import { useArkmeMessageActions, type ArkmeMessageActionViewItem } from '../src/client/ArkmeMessageActions.js'

const message: ArkmeMessageActionViewItem = {
  id: 'message-one',
  actionRef: 'opaque-action-one',
  conversationRef: 'agent-session-one',
  copyText: '可见正文',
  copyLinkAvailable: true,
  forwardAvailable: true,
}

function makeTargetRow(source: ArkmeSourceItem) {
  return { kind: 'target' as const, target: { kind: 'source' as const, source }, pinned: false, activeAtMillis: source.activeAtMillis ?? 1 }
}

function Harness({ conversationRef }: { conversationRef: string }) {
  const actions = useArkmeMessageActions({ scopeKey: conversationRef, items: [message] })
  return <>
    <div data-message="one" onContextMenu={event => { actions.openMenu(message, event) }}>可见正文</div>
    {actions.selectionBar}
    {actions.overlay}
  </>
}

function LocalImageHarness() {
  const image = { ...message, actionRef: '', copyLinkAvailable: false, forwardAvailable: false }
  const actions = useArkmeMessageActions({ scopeKey: 'arko-image', items: [image], selectionItems: [image] })
  return <><div data-message="image" onContextMenu={event => actions.openMenu(image, event)}>图片</div>{actions.selectionBar}{actions.overlay}</>
}

function MixedOwnerHarness() {
  const second = { ...message, id: 'message-two', actionRef: 'opaque-action-two', conversationRef: 'bot-conversation-two' }
  const actions = useArkmeMessageActions({ scopeKey: 'mixed-owner-test', items: [message, second] })
  return <>
    <div data-message="one" onContextMenu={event => { actions.openMenu(message, event) }}>第一条</div>
    <div data-message="two" onClick={() => { actions.toggle(second) }} onContextMenu={event => { actions.openMenu(second, event) }}>第二条</div>
    {actions.selectionBar}
    {actions.overlay}
  </>
}

function button(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType('button').find(node => node.props['aria-label'] === label || node.children.join('') === label)
}

function targetButtons(renderer: ReactTestRenderer) {
  return renderer.root.findAllByType('button').filter(node => node.props['aria-pressed'] !== undefined)
}

function submitForwardButton(renderer: ReactTestRenderer) {
  return renderer.root.findAllByType('button').find(node => ['发送转发', '转发中'].includes(node.props['aria-label']))
}

describe('shared owner message action UI', () => {
  let renderer: ReactTestRenderer | undefined

  it('allows a visible Arko image message to enter local selection without a signed forwarding ref', async () => {
    await act(async () => { renderer = create(<LocalImageHarness />) })
    await act(async () => renderer!.root.findByProps({ 'data-message': 'image' }).props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10 }))
    await act(async () => button(renderer!, '多选')!.props.onClick())
    expect(button(renderer!, '退出多选')).toBeDefined()
    expect(button(renderer!, '复制链接')?.props.disabled).toBe(true)
  })

  beforeEach(() => {
    mocks.callArkme.mockReset()
    mocks.refresh.mockReset().mockResolvedValue(undefined)
    mocks.directoryRows = [makeTargetRow({
      sourceRef: 'target-ref', sourceKey: 'chat:target', kind: 'private_chat', displayName: '转发目标',
      latestPreview: '', activeAtMillis: 1, unreadCount: 0,
    })]
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'message-actions.forward') return {
        sourceRef: 'target-ref', itemUid: 'forwarded-record', status: 1, localState: 'synced',
      }
      throw new Error(`unexpected operation ${operation}`)
    })
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    })
    vi.stubGlobal('crypto', { randomUUID: vi.fn()
      .mockReturnValueOnce('request-id')
      .mockReturnValueOnce('record-id')
      .mockReturnValueOnce('comment-id') })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
    vi.unstubAllGlobals()
  })

  it('does not expose delete for message owners without a deletion flow', async () => {
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => { renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
      preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
    }) })
    await act(async () => { button(renderer!, '多选')?.props.onClick() })
    expect(button(renderer!, '退出多选')).toBeDefined()
    expect(button(renderer!, '删除')).toBeUndefined()
  })

  it('forwards the single message chosen directly from the right-click menu via UnifiedForwardDialog', async () => {
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    await act(async () => { targetButtons(renderer!)[0]?.props.onClick() })
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    expect(mocks.callArkme).toHaveBeenCalledWith('message-actions.forward', expect.objectContaining({
      conversationRef: 'agent-session-one',
      targetSourceRef: 'target-ref',
      actionRefs: ['opaque-action-one'],
      requestId: 'arkme-forward-request-id',
      recordUid: 'record-id',
      commentRecordUid: 'comment-id',
      sendAtMillis: expect.any(Number),
    }), expect.any(AbortSignal))
  })

  it('delegates pointer placement to the native viewport-fitting menu', async () => {
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })

    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1_199, clientY: 799,
      })
    })

    expect(renderer!.root.findByType(ArkmeActionMenu).props.point).toEqual({ x: 1199, y: 799 })
  })

  it('freezes forward targets and text inputs while the owner mutation is pending', async () => {
    let finishForward: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'message-actions.forward') return await new Promise(resolve => { finishForward = resolve })
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    await act(async () => { targetButtons(renderer!)[0]?.props.onClick() })
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    expect(renderer!.root.findByProps({ 'aria-label': '搜索转发对象' }).props.disabled).toBe(true)
    expect(renderer!.root.findByType('textarea').props.disabled).toBe(true)
    expect(renderer!.root.findByType('textarea').props.maxLength).toBeUndefined()
    expect(targetButtons(renderer!)[0]?.props.disabled).toBe(true)

    await act(async () => {
      finishForward?.({ sourceRef: 'target-ref', itemUid: 'forwarded-record', status: 1, localState: 'synced' })
      await Promise.resolve()
    })
  })

  it('clears multi-select immediately when the owner conversation changes', async () => {
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '多选')?.props.onClick() })
    expect(renderer!.root.findAllByProps({ role: 'toolbar' })).toHaveLength(1)
    expect(button(renderer!, '删除')).toBeUndefined()

    await act(async () => { renderer!.update(<Harness conversationRef="conversation-two" />) })

    expect(renderer!.root.findAllByProps({ role: 'toolbar' })).toHaveLength(0)
  })

  it('uses owner-neutral copy when a shared Agent or Bot selection crosses conversations', async () => {
    await act(async () => { renderer = create(<MixedOwnerHarness />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '多选')?.props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-message': 'two' }).props.onClick() })

    expect(renderer!.root.findByProps({ role: 'status' }).children.join('')).toBe('不能跨会话多选')
  })

  it('does not replace the active selection while a copy-link request is pending', async () => {
    let finishCopyLink: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'message-actions.copy-link') return await new Promise(resolve => { finishCopyLink = resolve })
      throw new Error(`unexpected operation ${operation}`)
    })
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } })
    await act(async () => { renderer = create(<MixedOwnerHarness />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '多选')?.props.onClick() })
    await act(async () => { button(renderer!, '复制链接')?.props.onClick(); await Promise.resolve() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'two' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 20, clientY: 20,
      })
    })

    expect(renderer!.root.findAllByProps({ role: 'menu' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ role: 'toolbar' }).props['aria-label']).toBe('已选择 1 条消息')

    await act(async () => {
      finishCopyLink?.({ sid: 'sid-1', url: 'https://jotmo.example/s/sid-1' })
      await Promise.resolve()
    })
  })

  it('keeps the picker and reuses all business idempotency ids when every target fails', async () => {
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'message-actions.forward') throw new Error('发送失败')
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    await act(async () => { targetButtons(renderer!)[0]?.props.onClick() })
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
    expect(renderer!.root.findByType('textarea').props.disabled).toBe(true)
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })
    const forwards = mocks.callArkme.mock.calls.filter(call => call[0] === 'message-actions.forward')
    expect(forwards).toHaveLength(2)
    expect(forwards[1]?.[1]).toEqual(forwards[0]?.[1])
  })

  it('keeps a target retryable when its forward succeeds but its optional comment fails', async () => {
    let attempts = 0
    mocks.directoryRows = [makeTargetRow({
      sourceRef: 'target-ref', sourceKey: 'record:target', kind: 'send_to_self', displayName: '转发目标',
      latestPreview: '', activeAtMillis: 1, unreadCount: 0,
    })]
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'message-actions.forward') {
        attempts += 1
        return {
          sourceRef: 'target-ref', itemUid: 'forwarded-record', status: 1, localState: 'synced',
          ...(attempts === 1 ? { warningText: '转发已完成，附言发送失败' } : {}),
        }
      }
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    await act(async () => { targetButtons(renderer!)[0]?.props.onClick() })
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).toContain('转发已完成，附言发送失败')
    const firstAttempt = mocks.callArkme.mock.calls.find(call => call[0] === 'message-actions.forward')

    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    const forwards = mocks.callArkme.mock.calls.filter(call => call[0] === 'message-actions.forward')
    expect(forwards).toHaveLength(2)
    expect(forwards[1]?.[1]).toEqual(firstAttempt?.[1])
    expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it('skips already-succeeded targets and reuses failed target identity after a partial success', async () => {
    vi.stubGlobal('crypto', { randomUUID: vi.fn()
      .mockReturnValueOnce('request-a').mockReturnValueOnce('record-a').mockReturnValueOnce('comment-a')
      .mockReturnValueOnce('request-b').mockReturnValueOnce('record-b').mockReturnValueOnce('comment-b') })
    mocks.directoryRows = [
      makeTargetRow({ sourceRef: 'target-a', sourceKey: 'chat:a', kind: 'private_chat', displayName: '目标 A', latestPreview: '', activeAtMillis: 2, unreadCount: 0 }),
      makeTargetRow({ sourceRef: 'target-b', sourceKey: 'chat:b', kind: 'private_chat', displayName: '目标 B', latestPreview: '', activeAtMillis: 1, unreadCount: 0 }),
    ]
    mocks.callArkme.mockImplementation(async (operation: string, params: { targetSourceRef?: string }) => {
      if (operation === 'message-actions.forward' && params.targetSourceRef === 'target-a') return {
        sourceRef: 'target-a', itemUid: 'forwarded-record', status: 1, localState: 'synced',
      }
      if (operation === 'message-actions.forward') throw new Error('目标 B 发送失败')
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    const targets = targetButtons(renderer!)
    await act(async () => { targets[0]?.props.onClick() })
    await act(async () => { targets[1]?.props.onClick() })
    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ role: 'toolbar' })).toHaveLength(0)
    const firstAttempt = mocks.callArkme.mock.calls.filter(call => call[0] === 'message-actions.forward')
    expect(firstAttempt).toHaveLength(2)

    await act(async () => { submitForwardButton(renderer!)?.props.onClick(); await Promise.resolve() })

    const allAttempts = mocks.callArkme.mock.calls.filter(call => call[0] === 'message-actions.forward')
    expect(allAttempts).toHaveLength(3)
    expect(allAttempts[2]?.[1]).toEqual(firstAttempt[1]?.[1])
  })

  it('matches the normal conversation limit of five forward targets', async () => {
    mocks.directoryRows = Array.from({ length: 6 }, (_, index) => makeTargetRow({
      sourceRef: `target-${String(index)}`, sourceKey: `chat:${String(index)}`, kind: 'private_chat',
      displayName: `目标 ${String(index)}`, latestPreview: '', activeAtMillis: 6 - index, unreadCount: 0,
    }))
    await act(async () => { renderer = create(<Harness conversationRef="conversation-one" />) })
    await act(async () => {
      renderer!.root.findByProps({ 'data-message': 'one' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 10, clientY: 10,
      })
    })
    await act(async () => { button(renderer!, '转发')?.props.onClick(); await Promise.resolve() })
    for (const target of targetButtons(renderer!)) {
      await act(async () => { target.props.onClick() })
    }

    expect(targetButtons(renderer!).filter(node => node.props['aria-pressed'] === true)).toHaveLength(5)
    expect(JSON.stringify(renderer!.toJSON())).toContain('最多选择 5 个转发对象')
  })
})
