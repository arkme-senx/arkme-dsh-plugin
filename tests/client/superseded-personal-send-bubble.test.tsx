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

import { ArkmeActionMenu } from '../../src/client/ArkmeDshMenu.js'
import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeChatDirectory } from '../../src/client/chat-directory-store.js'
import { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../../src/client/composer-draft-store.js'
import { ArkmeConversationMessageMergeOwner, applyConversationSendResult } from '../../src/client/conversation-message-merge.js'
import { wakeArkmeFileTask } from '../../src/client/file-send-tasks.js'
import { recordArchiveStore } from '../../src/client/record-archive-store.js'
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
    recordArchiveStore.replace('test:42', [])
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

  it.each(['queued', 'uploading', 'failed'] as const)('suppresses superseded progressive attachment bubble while task is %s (R5-001)', async taskState => {
    let timelineReads = 0
    const progressiveTask: ArkmeFileSendTask = {
      taskRef: `arkme-send-v1.progressive-superseded-${taskState}`,
      sourceRef: 'self-source',
      recordUid: '00000000-0000-4000-8000-0000000000d1',
      relationUid: '00000000-0000-4000-8000-0000000000d1',
      delivery: 'progressive',
      fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-0000000000e1'],
      files: [{
        fileRef: 'arkme-file-v1.00000000-0000-4000-8000-0000000000e1',
        fileName: 'progressive.png',
        mimeType: 'image/png',
        size: 128,
        fileKind: 1,
        progress: { phase: 'queued', sentBytes: 0, totalBytes: 128 },
      }],
      content: { textContent: '渐进附件旧版正文不应该渲染', sendAtMillis: baseTime },
      createdAtMillis: baseTime,
      state: 'uncertain',
      revision: 1,
    }
    const supersededProgressive: ArkmeFileSendTask = {
      ...progressiveTask,
      state: taskState,
      revision: 2,
      ...(taskState === 'failed' ? { error: '附件核对失败', retryable: true } : {}),
      result: {
        sourceRef: 'self-source',
        itemUid: progressiveTask.recordUid,
        status: 1,
        sendAtMillis: baseTime,
        contentSuperseded: true,
        localState: 'synced',
      },
    }
    let currentTasks: ArkmeFileSendTask[] = [progressiveTask]
    state.callArkme.mockImplementation((operation: string) => {
      if (operation === 'sources.list') return Promise.resolve({ directory: 'root', items: [selfSource], hasMore: false })
      if (operation === 'files.capabilities') return Promise.resolve({ version: 2 })
      if (operation === 'files.policy') return Promise.resolve({ maxAttachments: 20, maxUploadBytes: 100 * 1024 * 1024, textMessagesVersion: 1 })
      if (operation === 'files.send.tasks') return Promise.resolve(currentTasks)
      if (operation === 'source.timeline') {
        timelineReads += 1
        return Promise.resolve({ source: selfSource, items: [existingItem], hasMore: false })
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
    expect(renderedText(renderer!.toJSON())).toContain('渐进附件旧版正文不应该渲染')
    const readsBeforeSupersede = timelineReads

    currentTasks = [supersededProgressive]
    await act(async () => {
      wakeArkmeFileTask(42, supersededProgressive.taskRef, supersededProgressive)
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 350))
    })

    const text = renderedText(renderer!.toJSON())
    expect(text).toContain('中间已有快记')
    expect(text).not.toContain('渐进附件旧版正文不应该渲染')
    expect(timelineReads).toBeGreaterThan(readsBeforeSupersede)
  })

  it('keeps an already-loaded authoritative v2 record visible when a late direct send returns active contentSuperseded, removes v1/v2 on matching delete receipt, and preserves restored v3 (R5-002/R6-001)', async () => {
    // Merge owner monotonic version checks across cache, view, refreshes, and late pagination:
    const mergeOwner = new ArkmeConversationMessageMergeOwner()
    const uid = '00000000-0000-4000-8000-0000000000f1'
    const pendingV1: ArkmeTimelineItem = {
      itemUid: uid, title: '', textContent: '本地待投影旧v1正文', sendAtMillis: baseTime,
      senderName: '我', isMe: true, status: 1, version: 1, recordVersion: 1,
      localState: 'pending', awaitingTimelineProjection: true,
    }
    const authV2: ArkmeTimelineItem = {
      itemUid: uid, title: '', textContent: '远端权威v2正文', sendAtMillis: baseTime,
      senderName: '我', isMe: true, status: 1, version: 2, recordVersion: 2,
    }
    const restoredV3: ArkmeTimelineItem = {
      itemUid: uid, title: '', textContent: '回收站恢复后的v3正文', sendAtMillis: baseTime,
      senderName: '我', isMe: true, status: 1, version: 3, recordVersion: 3,
    }
    // Active v2 receipt evicts pending v1 immediately and blocks late stale v1 page reads while keeping v2.
    expect(mergeOwner.settleSuperseded('record:self', uid, { itemUid: uid, status: 1, recordVersion: 2 }, [existingItem, pendingV1]).map(i => i.itemUid)).toEqual(['remote-middle-item'])
    expect(mergeOwner.merge('record:self', [existingItem, pendingV1]).map(i => i.itemUid)).toEqual(['remote-middle-item'])
    expect(mergeOwner.filterSuperseded('record:self', [existingItem, pendingV1]).map(i => i.itemUid)).toEqual(['remote-middle-item'])
    expect(mergeOwner.merge('record:self', [existingItem, authV2]).map(i => i.textContent)).toEqual(['远端权威v2正文', '中间已有快记'])
    // Stale v2 deletion receipt evicts v2 but MUST preserve restored v3 (v3 > v2).
    expect(mergeOwner.settleSuperseded('record:self', uid, { itemUid: uid, status: 2, recordVersion: 2 }, [existingItem, authV2]).map(i => i.itemUid)).toEqual(['remote-middle-item'])
    expect(mergeOwner.settleSuperseded('record:self', uid, { itemUid: uid, status: 2, recordVersion: 2 }, [existingItem, restoredV3]).map(i => i.textContent)).toEqual(['中间已有快记', '回收站恢复后的v3正文'])
    expect(mergeOwner.merge('record:self', [existingItem, authV2]).map(i => i.itemUid)).toEqual(['remote-middle-item'])
    expect(mergeOwner.merge('record:self', [existingItem, restoredV3]).map(i => i.textContent)).toEqual(['回收站恢复后的v3正文', '中间已有快记'])

    for (const variant of ['v1-pending-omitted', 'v2-active', 'deleted-v2', 'restored-v3-vs-deleted-v2'] as const) {
      if (renderer) {
        await act(async () => { renderer!.unmount() })
        renderer = undefined
      }
      let resolveSend!: (value: ArkmeSourceSendResult) => void
      let sentUid = ''
      let currentRemoteItems: ArkmeTimelineItem[] = [existingItem]
      state.callArkme.mockImplementation((operation: string, params?: Record<string, unknown>) => {
        if (operation === 'sources.list') return Promise.resolve({ directory: 'root', items: [selfSource], hasMore: false })
        if (operation === 'files.capabilities') return Promise.resolve({ version: 1 })
        if (operation === 'files.policy') return Promise.resolve({ maxAttachments: 20, maxUploadBytes: 100 * 1024 * 1024, textMessagesVersion: 1 })
        if (operation === 'files.send.tasks') return Promise.resolve([])
        if (operation === 'source.timeline') {
          return Promise.resolve({ source: selfSource, items: currentRemoteItems, hasMore: false })
        }
        if (operation === 'source.send-text') {
          sentUid = String(params?.recordUid ?? '')
          return new Promise<ArkmeSourceSendResult>(resolve => { resolveSend = resolve })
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

      const draftKey = arkmeSourceComposerDraftKey(42, selfSource)!
      act(() => {
        arkmeComposerDraftStore.setText(draftKey, '发出的旧v1正文')
      })
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
        await Promise.resolve()
      })
      expect(sentUid).not.toBe('')

      const loadedRemoteItem: ArkmeTimelineItem = variant === 'v1-pending-omitted'
        ? {
          itemUid: sentUid, title: '', textContent: '本地待投影的旧v1正文', sendAtMillis: baseTime + 120_000,
          senderName: '我', isMe: true, status: 1, version: 1, recordVersion: 1,
          localState: 'pending', awaitingTimelineProjection: true,
        }
        : variant === 'restored-v3-vs-deleted-v2'
          ? {
            itemUid: sentUid, title: '', textContent: '回收站恢复后的新版v3正文', sendAtMillis: baseTime + 120_000,
            senderName: '我', isMe: true, status: 1, version: 3, recordVersion: 3,
          }
          : {
            itemUid: sentUid, title: '',
            textContent: variant === 'v2-active' ? '他端已保存的新版v2正文' : '删除前缓存的旧版v2正文',
            sendAtMillis: baseTime + 120_000, senderName: '我', isMe: true, status: 1, version: 2, recordVersion: 2,
          }
      currentRemoteItems = [existingItem, loadedRemoteItem]
      await act(async () => {
        arkmeUi.recordChanged()
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      expect(renderedText(renderer!.toJSON())).toContain(loadedRemoteItem.textContent)

      // On v1-pending-omitted and deleted-v2, subsequent server page omits sentUid.
      if (variant === 'v1-pending-omitted' || variant === 'deleted-v2') currentRemoteItems = [existingItem]
      await act(async () => {
        resolveSend({
          sourceRef: 'self-source',
          itemUid: sentUid,
          status: variant === 'deleted-v2' || variant === 'restored-v3-vs-deleted-v2' ? 2 : 1,
          recordVersion: 2,
          sendAtMillis: baseTime,
          contentSuperseded: true,
          localState: 'synced',
        })
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 350))
      })

      const finalText = renderedText(renderer!.toJSON())
      expect(finalText).toContain('中间已有快记')
      expect(finalText).not.toContain('发出的旧v1正文')
      // Composer draft must stay cleared (not restored on superseded settlement).
      expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
      if (variant === 'v1-pending-omitted') {
        expect(finalText).not.toContain('本地待投影的旧v1正文')
      } else if (variant === 'v2-active') {
        expect(finalText).toContain('他端已保存的新版v2正文')
      } else if (variant === 'deleted-v2') {
        expect(finalText).not.toContain('删除前缓存的旧版v2正文')
      } else {
        expect(finalText).toContain('回收站恢复后的新版v3正文')
      }
    }
  })

  it.each(['absent-from-page', 'v2-present-on-page', 'single-record-archived'] as const)('preserves manual retry & discard entry for failed superseded progressive attachment without rendering stale or archived body (%s, R6-002/R7-002)', async layout => {
    const uid = '00000000-0000-4000-8000-0000000000e9'
    const failedProgressive: ArkmeFileSendTask = {
      taskRef: `arkme-send-v1.failed-progressive-${layout}`,
      sourceRef: 'self-source',
      recordUid: uid,
      relationUid: uid,
      delivery: 'progressive',
      fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-0000000000f9'],
      files: [{
        fileRef: 'arkme-file-v1.00000000-0000-4000-8000-0000000000f9',
        fileName: 'surviving-slot.png',
        mimeType: 'image/png',
        size: 256,
        fileKind: 1,
        progress: { phase: 'failed', sentBytes: 0, totalBytes: 256 },
      }],
      content: { textContent: '绝不能露出的旧版提交正文', sendAtMillis: baseTime },
      createdAtMillis: baseTime,
      state: 'failed',
      retryable: true,
      error: '附件上传失败，请重试',
      revision: 3,
      result: {
        sourceRef: 'self-source',
        itemUid: uid,
        status: 1,
        recordVersion: 2,
        sendAtMillis: baseTime,
        contentSuperseded: true,
        localState: 'synced',
      },
    }
    const v2RemoteItem: ArkmeTimelineItem = {
      itemUid: uid,
      title: '',
      textContent: '当前页已展示的新版v2正文',
      sendAtMillis: baseTime + 120_000,
      senderName: '我',
      isMe: true,
      status: 1,
      version: 2,
      recordVersion: 2,
    }
    let currentTasks: ArkmeFileSendTask[] = [failedProgressive]
    const retriedTaskRefs: string[] = []
    const discardedTaskRefs: string[] = []
    state.callArkme.mockImplementation((operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.list') return Promise.resolve({ directory: 'root', items: [selfSource], hasMore: false })
      if (operation === 'files.capabilities') return Promise.resolve({ version: 2 })
      if (operation === 'files.policy') return Promise.resolve({ maxAttachments: 20, maxUploadBytes: 100 * 1024 * 1024, textMessagesVersion: 1 })
      if (operation === 'files.send.tasks') return Promise.resolve(currentTasks)
      if (operation === 'files.send.retry') {
        retriedTaskRefs.push(String(params?.taskRef ?? ''))
        const sentTask: ArkmeFileSendTask = { ...failedProgressive, state: 'sent', revision: 4 }
        delete sentTask.error
        currentTasks = [sentTask]
        return Promise.resolve(sentTask)
      }
      if (operation === 'files.send.discard') {
        discardedTaskRefs.push(String(params?.taskRef ?? ''))
        currentTasks = []
        return Promise.resolve({})
      }
      if (operation === 'source.timeline') {
        return Promise.resolve({
          source: selfSource,
          // In single-record-archived, even if the page still returns v2RemoteItem (before server refresh),
          // archive filtering hides its body while preserving the sanitized attachment-recovery trigger.
          items: layout === 'absent-from-page' ? [existingItem] : [existingItem, v2RemoteItem],
          hasMore: false,
        })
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

    if (layout === 'single-record-archived') {
      // Confirm v2RemoteItem was loaded first, then archive the single record locally while it remains in timeline cache.
      expect(renderedText(renderer!.toJSON())).toContain('当前页已展示的新版v2正文')
      await act(async () => {
        recordArchiveStore.replace('test:42', [uid])
        await Promise.resolve()
      })
    }

    const initialText = renderedText(renderer!.toJSON())
    expect(initialText).not.toContain('绝不能露出的旧版提交正文')
    expect(initialText).not.toContain('surviving-slot.png')
    expect(initialText).toContain('附件上传失败，消息已发送')
    if (layout === 'absent-from-page' || layout === 'single-record-archived') {
      expect(initialText).not.toContain('当前页已展示的新版v2正文')
      expect(renderer!.root.findAllByProps({ 'data-arkme-send-placeholder': 'attachment-recovery' })).toHaveLength(1)
    } else {
      expect(initialText).toContain('当前页已展示的新版v2正文')
      expect(renderer!.root.findAllByProps({ 'data-arkme-send-placeholder': 'attachment-recovery' })).toHaveLength(0)
    }

    const trigger = renderer!.root.findByProps({ 'data-arkme-send-recovery-trigger': true })
    await act(async () => {
      trigger.props.onClick({
        stopPropagation: vi.fn(),
        currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 20, right: 80, bottom: 40 }) },
      })
      await Promise.resolve()
    })

    const menu = renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.label === '消息操作')
    expect(menu).toBeDefined()
    const actions = menu!.props.actions as Array<{ id: string; onSelect: () => void } | false>
    const retryAction = actions.find(action => action && action.id === 'retry-send')
    const discardAction = actions.find(action => action && action.id === 'discard-send')
    expect(retryAction).toBeTruthy()
    expect(discardAction).toBeTruthy()

    if (layout === 'single-record-archived') {
      // Verify discard also invokes files.send.discard with the original taskRef on archived record.
      await act(async () => {
        if (discardAction) discardAction.onSelect()
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 30))
      })
      expect(discardedTaskRefs).toEqual([failedProgressive.taskRef])
      expect(renderer!.root.findAllByProps({ 'data-arkme-send-recovery-trigger': true })).toHaveLength(0)
      expect(renderer!.root.findAllByProps({ 'data-arkme-send-placeholder': 'attachment-recovery' })).toHaveLength(0)
      expect(renderedText(renderer!.toJSON())).not.toContain('当前页已展示的新版v2正文')
      return
    }

    await act(async () => {
      if (retryAction) retryAction.onSelect()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    expect(retriedTaskRefs).toEqual([failedProgressive.taskRef])
    expect(renderer!.root.findAllByProps({ 'data-arkme-send-recovery-trigger': true })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-send-placeholder': 'attachment-recovery' })).toHaveLength(0)
    const afterRetryText = renderedText(renderer!.toJSON())
    expect(afterRetryText).not.toContain('绝不能露出的旧版提交正文')
    if (layout === 'v2-present-on-page') {
      expect(afterRetryText).toContain('当前页已展示的新版v2正文')
    }
  })
})
