// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeArchiveManagementPanel } from '../src/client/ArkmeArchive.js'
import { ArkmeArchivedTopicRecordsDrawer, ArkmeArchivedTopicRecordsView } from '../src/client/ArkmeArchivedRecords.js'
import { messageSelectionTarget } from '../src/client/ArkmeMessageTextSelection.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { conversationMessageMenu } from '../src/client/conversation-message-actions.js'
import { recordArchiveStore } from '../src/client/record-archive-store.js'
import { resetSelfTopicDirectories } from '../src/client/self-topic-directory-cache.js'
import { quoteDigest } from '../src/client/message-quote-selection.js'
import type { ArkmeArchivedRecordPage, ArkmeArchivedRecordTopic } from '../src/archive-contract.js'
import type { ArkmeSourceItem } from '../src/types.js'

const mock = vi.hoisted(() => ({ call: vi.fn(), copy: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mock.call }))
vi.mock('../src/client/clipboard-text.js', () => ({ copyText: mock.copy }))

let host: HTMLDivElement
let root: Root

const topicsResponse: ArkmeArchivedRecordTopic[] = [
  {
    sourceRef: 'topic-reading',
    topicHierarchyKey: 'key-reading',
    title: '读书笔记',
    privacyLocked: false,
    count: 2,
    latestArchivedAt: 1700000000100,
  },
  {
    sourceRef: 'topic-secret',
    topicHierarchyKey: 'key-secret',
    title: '隐私主题',
    privacyLocked: true,
    count: 1,
    latestArchivedAt: 1700000000050,
  },
]

const recordsPage: ArkmeArchivedRecordPage = {
  sourceRef: 'topic-reading',
  topicTitle: '读书笔记',
  hasMore: false,
  entries: [
    {
      item: {
        itemUid: 'rec-1',
        title: '',
        textContent: '这是一条已归档的读书笔记',
        sendAtMillis: 1700000000000,
        isMe: true,
        senderName: '我',
        messageActionRef: 'signed-action-rec-1',
      },
      state: {
        entityType: 'record',
        recordUid: 'rec-1',
        ownerAvailable: true,
        archived: true,
        revision: 4,
        displayArchiveAt: 1700000000100,
      },
    },
  ],
}

async function clickButton(match: string | RegExp) {
  const buttons = [...document.body.querySelectorAll('button')]
  const target = buttons.find(button => {
    const text = button.textContent?.trim() ?? ''
    const label = button.getAttribute('aria-label') ?? ''
    return typeof match === 'string'
      ? text === match || label === match
      : match.test(text) || match.test(label)
  })
  expect(target, `button ${String(match)}`).toBeDefined()
  await act(async () => { target!.click() })
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  recordArchiveStore.resetForTest()
  mock.call.mockReset()
  mock.copy.mockReset().mockResolvedValue(undefined)
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  recordArchiveStore.resetForTest()
  resetSelfTopicDirectories()
  vi.useRealTimers()
})

describe('Single-record archive UI & store', () => {
  it('switches between 主题 and 快记 tabs, groups archived records by topic, and disables locked topics', async () => {
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.list') return { items: [], hasMore: false }
      if (operation === 'archives.records.topics') return topicsResponse
      if (operation === 'archives.records.page') return recordsPage
      return {}
    })

    await act(async () => { root.render(<ArkmeArchiveManagementPanel />) })
    expect(host.querySelector('[data-arkme-archive-tab="topics"]')?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-arkme-archive-tab="records"]')?.getAttribute('aria-selected')).toBe('false')

    await clickButton('快记')
    expect(host.querySelector('[data-arkme-archive-tab="records"]')?.getAttribute('aria-selected')).toBe('true')
    expect(mock.call).toHaveBeenCalledWith('archives.records.topics', {}, expect.any(AbortSignal))
    expect(host.textContent).toContain('读书笔记')
    expect(host.textContent).toContain('2 条快记')
    expect(host.textContent).toContain('隐私主题')

    const privateBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-topic="key-secret"]')
    expect(privateBtn?.disabled).toBe(true)

    const readingBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-topic="key-reading"]')
    expect(readingBtn?.disabled).toBe(false)
    await act(async () => { readingBtn!.click() })

    expect(mock.call).toHaveBeenCalledWith('archives.records.page', { sourceRef: 'topic-reading', limit: 50 }, expect.any(AbortSignal))
    expect(host.textContent).toContain('「读书笔记」中已归档的快记')
    expect(host.textContent).toContain('这是一条已归档的读书笔记')
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(true)
  })

  it('unarchives a record without confirmation, removes it immediately, notifies listeners, and shows empty state', async () => {
    const events: Array<{ recordUid: string; archived: boolean }> = []
    const unsub = recordArchiveStore.subscribeChanges(event => {
      events.push({ recordUid: event.recordUid, archived: event.archived })
    })
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') return recordsPage
      if (operation === 'archives.records.unarchive') {
        return { entityType: 'record', recordUid: 'rec-1', ownerAvailable: true, archived: false, revision: 5, displayArchiveAt: 0 }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })

    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
    await clickButton('取消归档')

    expect(mock.call).toHaveBeenCalledWith('archives.records.unarchive', {
      sourceRef: 'topic-reading',
      messageActionRef: 'signed-action-rec-1',
      expectedRevision: 4,
    }, expect.any(AbortSignal))
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).toBeNull()
    expect(host.querySelector('[data-arkme-archived-topic-records-empty]')).not.toBeNull()
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(false)
    expect(events).toEqual([{ recordUid: 'rec-1', archived: false }])
    unsub()
  })

  it('reloads archived topic records automatically on 40921 revision conflict', async () => {
    let pageReads = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') {
        pageReads += 1
        return {
          ...recordsPage,
          entries: [{
            ...recordsPage.entries[0]!,
            state: { ...recordsPage.entries[0]!.state, revision: pageReads === 1 ? 4 : 6 },
          }],
        }
      }
      if (operation === 'archives.records.unarchive') {
        const error = new Error('操作未确认，请刷新当前状态后重试') as Error & { body?: { code: string } }
        error.body = { code: 'record-archive-conflict' }
        throw error
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
      )
    })
    expect(pageReads).toBe(1)
    await clickButton('取消归档')
    expect(pageReads).toBe(2)
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
  })

  it('supports right-click context menu with 复制文本 and 取消归档 and copies text', async () => {
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') return recordsPage
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
      )
    })

    const card = host.querySelector<HTMLElement>('[data-arkme-archived-record-id="rec-1"]')!
    await act(async () => {
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    })
    const menuItems = [...document.body.querySelectorAll('[role="menuitem"]')].map(node => node.textContent?.trim())
    expect(menuItems).toEqual(['复制文本', '取消归档'])

    const copyItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === '复制文本')!
    await act(async () => { copyItem.click() })
    expect(mock.copy).toHaveBeenCalledExactlyOnceWith('这是一条已归档的读书笔记')
  })

  it('renders drawer mode via portal, reloads on new archive event, and closes on Escape', async () => {
    let pageReads = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') {
        pageReads += 1
        return recordsPage
      }
      return {}
    })
    const portalHost = createRef<HTMLDivElement>()
    const onClose = vi.fn()
    const source: ArkmeSourceItem = {
      sourceRef: 'topic-reading',
      kind: 'topic',
      topicHierarchyKey: 'key-reading',
      displayName: '读书笔记',
      activeAtMillis: 1700000000000,
      unreadCount: 0,
    }

    await act(async () => {
      root.render(
        <div ref={portalHost}>
          <ArkmeArchivedTopicRecordsDrawer source={source} host={portalHost} open onClose={onClose} />
        </div>,
      )
    })

    const drawer = host.querySelector<HTMLElement>('[data-arkme-archived-records-drawer="true"]')
    expect(drawer).not.toBeNull()
    expect(pageReads).toBe(1)

    await act(async () => {
      recordArchiveStore.notifyChanged({
        scope: 'test:42',
        sourceRef: 'topic-reading',
        topicHierarchyKey: 'key-reading',
        recordUid: 'rec-2',
        archived: true,
      })
    })
    expect(pageReads).toBe(2)

    await act(async () => {
      drawer!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('throttles archived record UID sync to 60s and reconciles marks', async () => {
    vi.useFakeTimers()
    mock.call.mockResolvedValue(['rec-a', 'rec-b'])

    recordArchiveStore.refresh('test:42', () => true)
    await act(async () => { await Promise.resolve() })
    expect(mock.call).toHaveBeenCalledTimes(1)
    expect([...recordArchiveStore.archivedUids('test:42')].sort()).toEqual(['rec-a', 'rec-b'])

    // Throttled within 60s
    recordArchiveStore.refresh('test:42', () => true)
    await act(async () => { await Promise.resolve() })
    expect(mock.call).toHaveBeenCalledTimes(1)

    // Server topic page returning rec-a clears its local archive mark
    recordArchiveStore.mark('test:42', ['rec-a'], false)
    expect([...recordArchiveStore.archivedUids('test:42')]).toEqual(['rec-b'])

    // After 60s, refreshes authoritatively
    mock.call.mockResolvedValue(['rec-c'])
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    recordArchiveStore.refresh('test:42', () => true)
    await act(async () => { await Promise.resolve() })
    expect(mock.call).toHaveBeenCalledTimes(2)
    expect([...recordArchiveStore.archivedUids('test:42')]).toEqual(['rec-c'])
  })

  it('orders the archive command in conversationMessageMenu before detail and withdraw', () => {
    const items = conversationMessageMenu([
      { id: 'detail', onSelect: () => {} },
      { id: 'archive', onSelect: () => {} },
      { id: 'copy', onSelect: () => {} },
      { id: 'withdraw', onSelect: () => {} },
    ])
    expect(items.map(item => item.id)).toEqual(['copy', 'archive', 'withdraw', 'detail'])
  })

  it('renders existing reactions in strictly read-only mode without an add trigger', async () => {
    mock.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
      if (operation === 'archives.records.page') return recordsPage
      if (operation === 'reactions' && params.action === 'query') {
        const targets = params.targets as Array<{ id: string }>
        return {
          items: targets.map(target => ({
            target_id: target.id,
            groups: [{
              key: 'a'.repeat(64),
              expression: { text: '👍' },
              count: 1,
              actorIds: [42],
              actors: [{ userId: 42, displayName: '用户' }],
            }],
            has_more: false,
            actors_visible: true,
            mine: {
              revision: 1,
              selections: [{ key: 'a'.repeat(64), expression: { text: '👍' }, at: 1700000000000 }],
            },
          })),
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)) })

    const reactionContainer = host.querySelector('[data-arkme-message-reactions]')
    expect(reactionContainer).not.toBeNull()
    expect(reactionContainer?.textContent).toContain('👍')
    expect(reactionContainer?.textContent).toContain('我')
    expect(reactionContainer?.textContent).not.toContain('用户')
    const toggleBtn = reactionContainer?.querySelector<HTMLButtonElement>('button[aria-pressed]')
    expect(toggleBtn?.disabled).toBe(true)
    expect(host.querySelector('[data-arkme-reaction-toggle]')).toBeNull()
  })

  it('refreshes topic groups when navigating back from a topic archived-records subview', async () => {
    let topicReads = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.list') return { items: [], hasMore: false }
      if (operation === 'archives.records.topics') {
        topicReads += 1
        return topicReads === 1 ? topicsResponse : [topicsResponse[1]!]
      }
      if (operation === 'archives.records.page') return recordsPage
      return {}
    })

    await act(async () => { root.render(<ArkmeArchiveManagementPanel initialTab="records" />) })
    expect(topicReads).toBe(1)
    const readingBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-topic="key-reading"]')!
    await act(async () => { readingBtn.click() })
    expect(host.textContent).toContain('「读书笔记」中已归档的快记')

    await clickButton('返回已归档快记主题列表')
    expect(topicReads).toBe(2)
    expect(host.textContent).not.toContain('读书笔记')
    expect(host.textContent).toContain('隐私主题')
  })

  it('immediately clears loaded content, actions, and menus when refresh reports topic-privacy-locked (P1 #1)', async () => {
    const onAccessRevoked = vi.fn()
    let pageReads = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') {
        pageReads += 1
        if (pageReads === 1) return recordsPage
        const err = new Error('隐私锁主题不能在 Arkme 插件中查看') as Error & { body?: { code: string; httpStatus: number } }
        err.body = { code: 'topic-privacy-locked', httpStatus: 403 }
        throw err
      }
      return []
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
          onAccessRevoked={onAccessRevoked}
        />,
      )
    })

    expect(host.textContent).toContain('这是一条已归档的读书笔记')
    const card = host.querySelector<HTMLElement>('[data-arkme-archived-record-id="rec-1"]')!
    await act(async () => {
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 90 }))
    })
    expect(document.body.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0)

    await clickButton('刷新已归档快记')
    expect(onAccessRevoked).toHaveBeenCalledOnce()
    expect(host.textContent).not.toContain('这是一条已归档的读书笔记')
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).toBeNull()
    expect(host.querySelector('[data-arkme-archived-record-unarchive="rec-1"]')).toBeNull()
    expect(document.body.querySelectorAll('[role="menuitem"]').length).toBe(0)
    expect(host.textContent).toContain('隐私锁主题不能在 Arkme 插件中查看')
  })

  it('exits selected archived topic immediately when topic group refresh reports privacyLocked=true (P1 #1)', async () => {
    let topicReads = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.list') return { items: [], hasMore: false }
      if (operation === 'archives.records.topics') {
        topicReads += 1
        return topicReads === 1
          ? topicsResponse
          : [{ ...topicsResponse[0]!, title: '隐私主题', privacyLocked: true }, topicsResponse[1]!]
      }
      if (operation === 'archives.records.page') return recordsPage
      return []
    })

    await act(async () => { root.render(<ArkmeArchiveManagementPanel initialTab="records" />) })
    const readingBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-topic="key-reading"]')!
    await act(async () => { readingBtn.click() })
    expect(host.textContent).toContain('这是一条已归档的读书笔记')

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(topicReads).toBe(2)
    expect(host.textContent).not.toContain('这是一条已归档的读书笔记')
    const lockedBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-topic="key-reading"]')
    expect(lockedBtn?.disabled).toBe(true)
  })

  it('keeps archived cards strictly read-only for text selection and long articles (P1 #3)', async () => {
    const longArticlePage: ArkmeArchivedRecordPage = {
      sourceRef: 'topic-reading',
      topicTitle: '读书笔记',
      hasMore: false,
      entries: [
        recordsPage.entries[0]!,
        {
          item: {
            itemUid: 'rec-article',
            title: '已归档长文标题',
            textContent: '长文正文内容第一段',
            textFormat: 'plain',
            sendAtMillis: 1700000000010,
            isMe: true,
            senderName: '我',
            status: 1,
            templateKind: 8,
            displayKind: 1,
            messageActionRef: 'signed-action-rec-article',
          },
          state: {
            entityType: 'record',
            recordUid: 'rec-article',
            ownerAvailable: true,
            archived: true,
            revision: 2,
            displayArchiveAt: 1700000000200,
          },
        },
      ],
    }
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') return longArticlePage
      return []
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
      )
    })

    // Selection target must have NO writable reply authority (only copy/select-all allowed)
    const selectable = host.querySelector<HTMLElement>('[data-arkme-archived-record-id="rec-1"] [data-arkme-text-selection]')
    expect(selectable).not.toBeNull()
    expect(messageSelectionTarget(selectable!)).toBeUndefined()

    // Clicking archived long article must open read-only snapshot dialog without editing inputs or detail mutation calls
    const articleBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-id="rec-article"] button')
    expect(articleBtn).not.toBeNull()
    await act(async () => { articleBtn!.click() })

    const snapshotDialog = document.body.querySelector('[data-arkme-long-article-dialog="snapshot"]')
    expect(snapshotDialog).not.toBeNull()
    expect(snapshotDialog?.textContent).toContain('已归档长文标题')
    expect(snapshotDialog?.textContent).toContain('长文正文内容第一段')
    expect(snapshotDialog?.querySelector('input, textarea')).toBeNull()
    expect(mock.call).not.toHaveBeenCalledWith('source.long-article.detail', expect.anything(), expect.anything())
  })

  it('highlights intact annotations inline on the note text and falls back read-only only for stale marks (P1 #4)', async () => {
    const validDigest = await quoteDigest(recordsPage.entries[0]!.item)
    const highlightsMap = new Map<string, { ranges: Range[] }>()
    const originalCss = globalThis.CSS
    const originalHighlight = (globalThis as { Highlight?: unknown }).Highlight
    class MockHighlight {
      readonly ranges: Range[]
      constructor(...ranges: Range[]) { this.ranges = ranges }
    }
    ;(globalThis as { CSS?: unknown }).CSS = {
      ...(originalCss ?? {}),
      highlights: highlightsMap,
    }
    ;(globalThis as { Highlight?: unknown }).Highlight = MockHighlight

    try {
      const intactMark = {
        id: 'ann-1',
        actorId: 42,
        actorName: '你',
        mine: true,
        state: 'available' as const,
        anchor: {
          version: 1 as const,
          projection: 'arkme-text-v1' as const,
          start: 0,
          end: 4,
          text: '这是一条',
          prefix: '',
          suffix: '已归档的读书笔记',
          sourceDigest: validDigest,
        },
      }
      const staleMark = {
        id: 'ann-2',
        actorId: 42,
        actorName: '你',
        mine: true,
        state: 'stale' as const,
        anchor: {
          version: 1 as const,
          projection: 'arkme-text-v1' as const,
          start: 0,
          end: 3,
          text: '旧片段',
          prefix: '',
          suffix: '',
          sourceDigest: 'outdated-digest',
        },
      }

      // 1) Intact-only mark: highlights inline on text directly with NO extra pill/blockquote
      mock.call.mockImplementation(async (operation: string) => {
        if (operation === 'archives.records.page') return recordsPage
        if (operation === 'source.message-underline.list') {
          return [{
            actionRef: 'signed-action-rec-1',
            snapshot: { revision: 3, accessible: true, items: [intactMark] },
          }]
        }
        return []
      })

      await act(async () => {
        root.render(
          <ArkmeArchivedTopicRecordsView key="intact-only" sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
        )
      })
      await vi.waitFor(() => {
        const contentBox = host.querySelector<HTMLElement>('[data-arkme-archived-record-id="rec-1"] .arkme-archived-record-content')
        expect(contentBox?.getAttribute('data-arkme-archived-inline-marks-count')).toBe('1')
      })
      expect(host.querySelector('[data-arkme-archived-record-annotations="rec-1"]')).toBeNull()
      const registeredRanges = [...highlightsMap.values()].flatMap(item => item.ranges)
      expect(registeredRanges).toHaveLength(1)
      expect(registeredRanges[0]!.toString()).toBe('这是一条')

      // 2) Mixed intact + stale marks: intact stays inline only, stale renders compact read-only fallback
      mock.call.mockImplementation(async (operation: string) => {
        if (operation === 'archives.records.page') return recordsPage
        if (operation === 'source.message-underline.list') {
          return [{
            actionRef: 'signed-action-rec-1',
            snapshot: { revision: 4, accessible: true, items: [intactMark, staleMark] },
          }]
        }
        return []
      })

      await act(async () => {
        root.render(
          <ArkmeArchivedTopicRecordsView key="mixed" sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
        )
      })
      await vi.waitFor(() => {
        const mixedContentBox = host.querySelector<HTMLElement>('[data-arkme-archived-record-id="rec-1"] .arkme-archived-record-content')
        expect(mixedContentBox?.getAttribute('data-arkme-archived-inline-marks-count')).toBe('1')
      })
      const toggle = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-annotations="rec-1"] button')
      expect(toggle).not.toBeNull()
      expect(toggle?.textContent).toContain('原文已修改 · 查看未定位标记')

      await act(async () => { toggle!.click() })
      const list = host.querySelector('[data-arkme-archived-record-annotations-list="rec-1"]')
      expect(list).not.toBeNull()
      expect(list?.textContent).not.toContain('“这是一条”')
      expect(list?.textContent).toContain('“旧片段”')
      expect(list?.textContent).toContain('原文已修改，定位已失效')
      expect(list?.querySelectorAll('button').length).toBe(0)

      // 3) Unmount cleans up CSS.highlights cleanly
      await act(async () => { root.unmount() })
      root = createRoot(host)
      expect(highlightsMap.size).toBe(0)
    } finally {
      ;(globalThis as { CSS?: unknown }).CSS = originalCss
      ;(globalThis as { Highlight?: unknown }).Highlight = originalHighlight
    }
  })

  it('preserves local archive and unarchive mutations made while UID sync is in flight (P1 #5)', async () => {
    vi.useFakeTimers()
    let resolveFirst!: (uids: string[]) => void
    mock.call.mockImplementationOnce(() => new Promise<string[]>(resolve => { resolveFirst = resolve }))

    // Direction 1: local archive during in-flight refresh
    recordArchiveStore.refresh('test:42', () => true)
    recordArchiveStore.mark('test:42', ['rec-new'], true)
    resolveFirst(['rec-server'])
    await act(async () => { await Promise.resolve() })
    expect([...recordArchiveStore.archivedUids('test:42')].sort()).toEqual(['rec-new', 'rec-server'])

    // Throttle was NOT locked because mutations occurred during flight, so next refresh can reconcile
    let resolveSecond!: (uids: string[]) => void
    mock.call.mockImplementationOnce(() => new Promise<string[]>(resolve => { resolveSecond = resolve }))
    recordArchiveStore.refresh('test:42', () => true)
    expect(mock.call).toHaveBeenCalledTimes(2)

    // Direction 2: local unarchive during in-flight refresh
    recordArchiveStore.mark('test:42', ['rec-server'], false)
    resolveSecond(['rec-new', 'rec-server'])
    await act(async () => { await Promise.resolve() })
    expect([...recordArchiveStore.archivedUids('test:42')]).toEqual(['rec-new'])
  })

  it('completes unarchive reconciliation even when list refreshes concurrently or drawer closes (P1 #6)', async () => {
    const events: Array<{ recordUid: string; archived: boolean }> = []
    const unsub = recordArchiveStore.subscribeChanges(event => {
      events.push({ recordUid: event.recordUid, archived: event.archived })
    })

    let resolveUnarchive!: (value: unknown) => void
    let pageReads = 0
    mock.call.mockImplementation((operation: string) => {
      if (operation === 'archives.records.page') {
        pageReads += 1
        return Promise.resolve(recordsPage)
      }
      if (operation === 'archives.records.unarchive') {
        return new Promise(resolve => { resolveUnarchive = resolve })
      }
      return Promise.resolve([])
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })
    expect(pageReads).toBe(1)

    // Start unarchive and trigger a concurrent list refresh before it resolves
    const unarchiveBtn = host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-unarchive="rec-1"]')!
    await act(async () => { unarchiveBtn.click() })
    await clickButton('刷新已归档快记')
    expect(pageReads).toBe(2)

    await act(async () => {
      resolveUnarchive({ entityType: 'record', recordUid: 'rec-1', ownerAvailable: true, archived: false, revision: 5, displayArchiveAt: 0 })
    })

    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).toBeNull()
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(false)
    expect(events).toEqual([{ recordUid: 'rec-1', archived: false }])

    // Also verify completion after unmount reconciles global store under same account
    await act(async () => { root.unmount() })
    root = createRoot(host)
    let resolveAfterUnmount!: (value: unknown) => void
    mock.call.mockImplementation((operation: string) => {
      if (operation === 'archives.records.page') return Promise.resolve(recordsPage)
      if (operation === 'archives.records.unarchive') {
        return new Promise(resolve => { resolveAfterUnmount = resolve })
      }
      return Promise.resolve([])
    })
    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          key="unmount-case"
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(true)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-unarchive="rec-1"]')!.click() })
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await act(async () => {
      resolveAfterUnmount({ entityType: 'record', recordUid: 'rec-1', ownerAvailable: true, archived: false, revision: 6, displayArchiveAt: 0 })
    })
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(false)
    expect(events).toHaveLength(2)

    // And verify completion after account switch is ignored completely
    let resolveAfterSwitch!: (value: unknown) => void
    mock.call.mockImplementation((operation: string) => {
      if (operation === 'archives.records.page') return Promise.resolve(recordsPage)
      if (operation === 'archives.records.unarchive') {
        return new Promise(resolve => { resolveAfterSwitch = resolve })
      }
      return Promise.resolve([])
    })
    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          key="switch-case"
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })
    expect(recordArchiveStore.archivedUids('test:42').has('rec-1')).toBe(true)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-archived-record-unarchive="rec-1"]')!.click() })
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
    })
    await act(async () => {
      resolveAfterSwitch({ entityType: 'record', recordUid: 'rec-1', ownerAvailable: true, archived: false, revision: 7, displayArchiveAt: 0 })
    })
    expect(events).toHaveLength(2)
    unsub()
  })

  it('removes multi-topic record from all open archived lists when unarchived from another topic (P1 #7)', async () => {
    const topicAPage: ArkmeArchivedRecordPage = {
      sourceRef: 'topic-a',
      topicTitle: '主题 A',
      hasMore: false,
      entries: recordsPage.entries,
    }
    const topicBPage: ArkmeArchivedRecordPage = {
      sourceRef: 'topic-b',
      topicTitle: '主题 B',
      hasMore: false,
      entries: recordsPage.entries,
    }
    mock.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
      if (operation === 'archives.records.page') {
        return params.sourceRef === 'topic-a' ? topicAPage : topicBPage
      }
      if (operation === 'archives.records.unarchive') {
        return { entityType: 'record', recordUid: 'rec-1', ownerAvailable: true, archived: false, revision: 5, displayArchiveAt: 0 }
      }
      return []
    })

    await act(async () => {
      root.render(
        <>
          <div data-panel="a">
            <ArkmeArchivedTopicRecordsView sourceRef="topic-a" topicTitle="主题 A" topicHierarchyKey="key-a" mode="embedded" />
          </div>
          <div data-panel="b">
            <ArkmeArchivedTopicRecordsView sourceRef="topic-b" topicTitle="主题 B" topicHierarchyKey="key-b" mode="embedded" />
          </div>
        </>,
      )
    })

    expect(host.querySelector('[data-panel="a"] [data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
    expect(host.querySelector('[data-panel="b"] [data-arkme-archived-record-id="rec-1"]')).not.toBeNull()

    const unarchiveInA = host.querySelector<HTMLButtonElement>('[data-panel="a"] [data-arkme-archived-record-unarchive="rec-1"]')!
    await act(async () => { unarchiveInA.click() })

    expect(host.querySelector('[data-panel="a"] [data-arkme-archived-record-id="rec-1"]')).toBeNull()
    expect(host.querySelector('[data-panel="b"] [data-arkme-archived-record-id="rec-1"]')).toBeNull()
  })

  it('captures focus on drawer open, closes via Escape on activeElement, and restores focus on close (P2 #1)', async () => {
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') return recordsPage
      return []
    })
    const portalHost = createRef<HTMLDivElement>()
    const triggerRef = createRef<HTMLButtonElement>()
    const source: ArkmeSourceItem = {
      sourceRef: 'topic-reading',
      kind: 'topic',
      topicHierarchyKey: 'key-reading',
      displayName: '读书笔记',
      activeAtMillis: 1700000000000,
      unreadCount: 0,
    }
    const onClose = vi.fn()

    await act(async () => {
      root.render(
        <div ref={portalHost}>
          <button ref={triggerRef} type="button">触发按钮</button>
          <ArkmeArchivedTopicRecordsDrawer source={source} host={portalHost} open={false} onClose={onClose} returnFocusTo={triggerRef} />
        </div>,
      )
    })
    triggerRef.current!.focus()
    expect(document.activeElement).toBe(triggerRef.current)

    await act(async () => {
      root.render(
        <div ref={portalHost}>
          <button ref={triggerRef} type="button">触发按钮</button>
          <ArkmeArchivedTopicRecordsDrawer source={source} host={portalHost} open onClose={onClose} returnFocusTo={triggerRef} />
        </div>,
      )
    })
    const drawer = host.querySelector<HTMLElement>('[data-arkme-archived-records-drawer="true"]')!
    expect(document.activeElement).toBe(drawer)

    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledOnce()

    await act(async () => {
      root.render(
        <div ref={portalHost}>
          <button ref={triggerRef} type="button">触发按钮</button>
          <ArkmeArchivedTopicRecordsDrawer source={source} host={portalHost} open={false} onClose={onClose} returnFocusTo={triggerRef} />
        </div>,
      )
    })
    expect(document.activeElement).toBe(triggerRef.current)
  })

  it('retries failed initial refresh as reset instead of appending next cursor page (P2 #2)', async () => {
    const pageCalls: Array<Record<string, unknown>> = []
    let attempt = 0
    mock.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
      if (operation === 'archives.records.page') {
        pageCalls.push(params)
        attempt += 1
        if (attempt === 1) {
          return {
            ...recordsPage,
            hasMore: true,
            nextCursor: { sendAtMillis: 1700000000000, itemUid: 'rec-1' },
          }
        }
        if (attempt === 2) {
          throw new Error('network failed')
        }
        return recordsPage
      }
      return []
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView sourceRef="topic-reading" topicTitle="读书笔记" mode="embedded" />,
      )
    })
    expect(pageCalls).toHaveLength(1)

    await clickButton('刷新已归档快记')
    expect(pageCalls).toHaveLength(2)
    expect(pageCalls[1]!.cursor).toBeUndefined()
    expect(host.textContent).toContain('暂时无法刷新，请重试')

    await clickButton('重试')
    expect(pageCalls).toHaveLength(3)
    expect(pageCalls[2]!.cursor).toBeUndefined()
  })

  it('implements roving tabIndex, aria-controls/tabpanel, and arrow/Home/End keys on archive tabs (P2 #3)', async () => {
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.list') return { items: [], hasMore: false }
      if (operation === 'archives.records.topics') return topicsResponse
      return []
    })

    await act(async () => { root.render(<ArkmeArchiveManagementPanel />) })
    const topicsTab = host.querySelector<HTMLButtonElement>('[data-arkme-archive-tab="topics"]')!
    const recordsTab = host.querySelector<HTMLButtonElement>('[data-arkme-archive-tab="records"]')!
    expect(topicsTab.tabIndex).toBe(0)
    expect(recordsTab.tabIndex).toBe(-1)
    expect(topicsTab.getAttribute('aria-controls')).toBeTruthy()
    const topicsPanel = document.getElementById(topicsTab.getAttribute('aria-controls')!)
    expect(topicsPanel?.getAttribute('role')).toBe('tabpanel')
    expect(topicsPanel?.getAttribute('aria-labelledby')).toBe(topicsTab.id)

    topicsTab.focus()
    await act(async () => {
      topicsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(recordsTab.getAttribute('aria-selected')).toBe('true')
    expect(recordsTab.tabIndex).toBe(0)
    expect(topicsTab.tabIndex).toBe(-1)
    expect(document.activeElement).toBe(recordsTab)
    const recordsPanel = document.getElementById(recordsTab.getAttribute('aria-controls')!)
    expect(recordsPanel?.getAttribute('role')).toBe('tabpanel')
    expect(recordsPanel?.getAttribute('aria-labelledby')).toBe(recordsTab.id)

    await act(async () => {
      recordsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(topicsTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(topicsTab)

    await act(async () => {
      topicsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(recordsTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(recordsTab)
  })

  it('protects in-flight optimistic archive marks from stale timeline reads and rolls back cleanly on failure', () => {
    const scope = 'test:42'
    const settle = recordArchiveStore.beginOptimistic(scope, 'rec-optimistic', true)
    expect(recordArchiveStore.archivedUids(scope).has('rec-optimistic')).toBe(true)

    // Stale server page returning rec-optimistic before the write lands must NOT undo the optimistic hide.
    recordArchiveStore.reconcileVisible(scope, ['rec-optimistic', 'rec-other'])
    expect(recordArchiveStore.archivedUids(scope).has('rec-optimistic')).toBe(true)

    // Remote snapshot replace during an in-flight optimistic write keeps the optimistic hide active,
    // without baking the unconfirmed UID into durable marks so rollback still restores cleanly.
    recordArchiveStore.replace(scope, ['rec-remote'])
    expect(recordArchiveStore.archivedUids(scope).has('rec-optimistic')).toBe(true)
    expect(recordArchiveStore.archivedUids(scope).has('rec-remote')).toBe(true)

    // Rolling back restores immediate visibility without writing to durable marks.
    settle(false)
    expect(recordArchiveStore.archivedUids(scope).has('rec-optimistic')).toBe(false)
    expect(recordArchiveStore.archivedUids(scope).has('rec-remote')).toBe(true)

    // Confirming persists the archived mark durably.
    const settleConfirm = recordArchiveStore.beginOptimistic(scope, 'rec-confirmed', true)
    expect(recordArchiveStore.archivedUids(scope).has('rec-confirmed')).toBe(true)
    settleConfirm(true)
    expect(recordArchiveStore.archivedUids(scope).has('rec-confirmed')).toBe(true)
  })

  it('optimistically removes a record card on unarchive click and restores it if the server write fails', async () => {
    let rejectUnarchive: (reason: Error) => void = () => {}
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') return recordsPage
      if (operation === 'archives.records.unarchive') {
        return await new Promise((_resolve, reject) => { rejectUnarchive = reject })
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
        />,
      )
    })

    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
    await clickButton('取消归档')
    // Card is gone immediately before RPC completes.
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).toBeNull()

    await act(async () => { rejectUnarchive(new Error('network')) })
    // Card is cleanly rolled back on write failure.
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
  })

  it('clears protected archived content and notifies revocation on final HTTP 401 / auth-http-401 (R1-007)', async () => {
    let pageCalls = 0
    mock.call.mockImplementation(async (operation: string) => {
      if (operation === 'archives.records.page') {
        pageCalls += 1
        if (pageCalls === 1) return recordsPage
        throw Object.assign(new Error('login expired'), { status: 401, code: 'auth-http-401' })
      }
      return {}
    })
    const onRevoked = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeArchivedTopicRecordsView
          sourceRef="topic-reading"
          topicTitle="读书笔记"
          topicHierarchyKey="key-reading"
          mode="embedded"
          onAccessRevoked={onRevoked}
        />,
      )
    })
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).not.toBeNull()
    await clickButton('刷新已归档快记')
    expect(host.querySelector('[data-arkme-archived-record-id="rec-1"]')).toBeNull()
    expect(onRevoked).toHaveBeenCalledOnce()
  })
})
