import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeFileSendTask } from '../../src/file-transfer-contract.js'
import type { ArkmeSourceItem, ArkmeSourceSendResult, ArkmeTimelineItem } from '../../src/types.js'

vi.mock('../../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditor: () => null }
})

const state = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }))
vi.mock('../../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.js')>()
  const { memberPageFixture, emptyTimelineCacheFixture } = await import('../helpers/member-page-fixture.js')
  return { ...actual, callArkme: emptyTimelineCacheFixture(memberPageFixture(state.callArkme)) }
})

import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeChatDirectory } from '../../src/client/chat-directory-store.js'
import { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../../src/client/composer-draft-store.js'
import { applyConversationSendResult } from '../../src/client/conversation-message-merge.js'
import { wakeArkmeFileTask } from '../../src/client/file-send-tasks.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

function renderedText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(renderedText).join('')
  if (value !== null && typeof value === 'object' && 'children' in value) {
    return renderedText((value as { children?: unknown }).children)
  }
  return ''
}

describe('ArkmeSurface superseded personal send bubble suppression & authoritative sendAtMillis ordering (R2-004/R4-002)', () => {
  const baseTime = 1_700_000_000_000
  const refreshedTime = baseTime + 10 * 60 * 1000
  const selfSource: ArkmeSourceItem = {
    sourceRef: 'self-source',
    sourceKey: 'record:self',
    kind: 'send_to_self',
    displayName: '发给自己',
    activeAtMillis: refreshedTime,
  }
  const existingItem: ArkmeTimelineItem = {
    itemUid: 'remote-middle-item',
    title: '',
    textContent: '中间已有快记',
    sendAtMillis: baseTime + 60_000,
    senderName: '我',
    isMe: true,
    status: 1,
  }

  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      location: { protocol: 'http:', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
      cancelAnimationFrame: clearTimeout,
    }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.clearAllMocks()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([selfSource])
    arkmeUi.selectSource(selfSource)
  })

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer!.unmount()
      })
      renderer = undefined
    }
    arkmeUi.showLogin()
    vi.unstubAllGlobals()
  })

  it('propagates refreshed result.sendAtMillis in applyConversationSendResult', () => {
    const optimistic: ArkmeTimelineItem = {
      itemUid: 'local-1',
      title: '',
      textContent: '久违重发正文',
      sendAtMillis: baseTime,
      senderName: '我',
      isMe: true,
      status: 0,
    }
    const result: ArkmeSourceSendResult = {
      sourceRef: 'self-source',
      itemUid: 'local-1',
      status: 1,
      sendAtMillis: refreshedTime,
      localState: 'synced',
    }
    const merged = applyConversationSendResult([existingItem, optimistic], 'local-1', result, optimistic)
    expect(merged.map(item => item.itemUid)).toEqual(['remote-middle-item', 'local-1'])
    expect(merged[1]?.sendAtMillis).toBe(refreshedTime)
  })

  it('suppresses superseded v2/deleted sent attachment bubbles while sorting active v1 sent attachment by authoritative result.sendAtMillis', async () => {
    const sendingTasks: ArkmeFileSendTask[] = [
      {
        taskRef: 'arkme-send-v1.superseded-v2-attachment',
        sourceRef: 'self-source',
        recordUid: '00000000-0000-4000-8000-0000000000a1',
        relationUid: '00000000-0000-4000-8000-0000000000a1',
        fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-0000000000b1'],
        files: [{
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-0000000000b1',
          fileName: 'stale-v2.png',
          mimeType: 'image/png',
          size: 100,
          fileKind: 1,
          progress: { phase: 'ready', sentBytes: 100, totalBytes: 100 },
        }],
        content: { textContent: '已编辑前的旧附件正文', sendAtMillis: baseTime },
        createdAtMillis: baseTime,
        state: 'sending',
        revision: 1,
      },
      {
        taskRef: 'arkme-send-v1.superseded-deleted-attachment',
        sourceRef: 'self-source',
        recordUid: '00000000-0000-4000-8000-0000000000a2',
        relationUid: '00000000-0000-4000-8000-0000000000a2',
        fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-0000000000b2'],
        files: [{
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-0000000000b2',
          fileName: 'deleted.png',
          mimeType: 'image/png',
          size: 100,
          fileKind: 1,
          progress: { phase: 'ready', sentBytes: 100, totalBytes: 100 },
        }],
        content: { textContent: '已删除的旧附件正文', sendAtMillis: baseTime },
        createdAtMillis: baseTime,
        state: 'sending',
        revision: 1,
      },
      {
        taskRef: 'arkme-send-v1.active-v1-refreshed-attachment',
        sourceRef: 'self-source',
        recordUid: '00000000-0000-4000-8000-0000000000a3',
        relationUid: '00000000-0000-4000-8000-0000000000a3',
        fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-0000000000b3'],
        files: [{
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-0000000000b3',
          fileName: 'fresh-v1.png',
          mimeType: 'image/png',
          size: 100,
          fileKind: 1,
          progress: { phase: 'ready', sentBytes: 100, totalBytes: 100 },
        }],
        content: { textContent: '活跃v1刷新时间附件', sendAtMillis: baseTime },
        createdAtMillis: baseTime,
        state: 'sending',
        revision: 1,
      },
    ]

    const sentTasks: ArkmeFileSendTask[] = [
      {
        ...sendingTasks[0]!,
        state: 'sent',
        revision: 2,
        result: {
          sourceRef: 'self-source',
          itemUid: sendingTasks[0]!.recordUid,
          status: 1,
          sendAtMillis: baseTime,
          contentSuperseded: true,
          localState: 'synced',
        },
      },
      {
        ...sendingTasks[1]!,
        state: 'sent',
        revision: 2,
        result: {
          sourceRef: 'self-source',
          itemUid: sendingTasks[1]!.recordUid,
          status: 2,
          sendAtMillis: baseTime,
          contentSuperseded: true,
          localState: 'synced',
        },
      },
      {
        ...sendingTasks[2]!,
        state: 'sent',
        revision: 2,
        result: {
          sourceRef: 'self-source',
          itemUid: sendingTasks[2]!.recordUid,
          status: 1,
          sendAtMillis: refreshedTime,
          localState: 'synced',
        },
      },
    ]

    let currentTasks = sendingTasks
    state.callArkme.mockImplementation((operation: string) => {
      if (operation === 'sources.list') return Promise.resolve({ directory: 'root', items: [selfSource], hasMore: false })
      if (operation === 'files.capabilities') return Promise.resolve({ version: 2 })
      if (operation === 'files.policy') return Promise.resolve({ maxAttachments: 20, maxUploadBytes: 100 * 1024 * 1024, textMessagesVersion: 1 })
      if (operation === 'files.send.tasks') return Promise.resolve(currentTasks)
      if (operation === 'source.timeline') return Promise.resolve({ source: selfSource, items: [existingItem], hasMore: false })
      if (operation === 'self-roles.list') return Promise.resolve([])
      if (operation === 'records.pending') return Promise.resolve({ items: [] })
      if (operation === 'topics.list') return Promise.resolve([])
      if (operation === 'conversation.viewport.read') return Promise.resolve([])
      return Promise.resolve({})
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const sendingText = renderedText(renderer!.toJSON())
    expect(sendingText).toContain('已编辑前的旧附件正文')
    expect(sendingText).toContain('已删除的旧附件正文')
    expect(sendingText).toContain('活跃v1刷新时间附件')

    currentTasks = sentTasks
    await act(async () => {
      for (const task of sentTasks) wakeArkmeFileTask(42, task.taskRef, task)
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const finalText = renderedText(renderer!.toJSON())
    expect(finalText).not.toContain('已编辑前的旧附件正文')
    expect(finalText).not.toContain('已删除的旧附件正文')
    expect(finalText).toContain('活跃v1刷新时间附件')
    // Active v1 refreshed item (refreshedTime > baseTime + 60_000) must appear AFTER existingItem.
    expect(finalText.indexOf('中间已有快记')).toBeGreaterThan(-1)
    expect(finalText.indexOf('活跃v1刷新时间附件')).toBeGreaterThan(finalText.indexOf('中间已有快记'))
  })

  it('forgets stale optimistic direct text bubble when source.send-text returns contentSuperseded', async () => {
    let timelineReads = 0
    state.callArkme.mockImplementation((operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.list') return Promise.resolve({ directory: 'root', items: [selfSource], hasMore: false })
      if (operation === 'files.capabilities') return Promise.resolve({ version: 1 })
      if (operation === 'files.policy') return Promise.resolve({ maxAttachments: 20, maxUploadBytes: 100 * 1024 * 1024, textMessagesVersion: 1 })
      if (operation === 'files.send.tasks') return Promise.resolve([])
      if (operation === 'source.timeline') {
        timelineReads += 1
        return Promise.resolve({ source: selfSource, items: [existingItem], hasMore: false })
      }
      if (operation === 'source.send-text') {
        return Promise.resolve({
          sourceRef: 'self-source',
          itemUid: String(params?.recordUid ?? 'direct-1'),
          status: 1,
          sendAtMillis: baseTime,
          contentSuperseded: true,
          localState: 'synced',
        } satisfies ArkmeSourceSendResult)
      }
      if (operation === 'self-roles.list') return Promise.resolve([])
      if (operation === 'records.pending') return Promise.resolve({ items: [] })
      if (operation === 'topics.list') return Promise.resolve([])
      if (operation === 'conversation.viewport.read') return Promise.resolve([])
      return Promise.resolve({})
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const readsBeforeSend = timelineReads
    act(() => {
      arkmeComposerDraftStore.setText(arkmeSourceComposerDraftKey(42, selfSource)!, '已被他端编辑的旧直发文本')
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 350))
    })

    const text = renderedText(renderer!.toJSON())
    expect(text).toContain('中间已有快记')
    expect(text).not.toContain('已被他端编辑的旧直发文本')
    expect(timelineReads).toBeGreaterThan(readsBeforeSend)
  })
})
