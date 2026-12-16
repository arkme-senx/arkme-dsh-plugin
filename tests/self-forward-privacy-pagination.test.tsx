// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnifiedForwardDialog } from '../src/client/UnifiedForwardDialog.js'
import { forwardTargetDirectory } from '../src/client/forward-target-directory.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import { reconcileSelfPrivacyHardInvalidation } from '../src/client/self-privacy-coordinator.js'
import { SourceForwardAttempt } from '../src/client/source-forward-attempt.js'
import { RecordingTranscriptForward } from '../src/client/recordings/RecordingTranscriptForward.js'
import { RecordingForwardAttempt } from '../src/client/recordings/recording-forward-attempt.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../src/types.js'

const mocks = vi.hoisted(() => ({ call: vi.fn(), phone: vi.fn(), refresh: vi.fn() }))
const selfEntry: ArkmeSourceItem = {
  kind: 'send_to_self', sourceRef: 'ref-self', displayName: '发给自己', activeAtMillis: 100, unreadCount: 0,
}
const chatEntry: ArkmeSourceItem = {
  kind: 'private_chat', sourceKey: 'chat-1', sourceRef: 'ref-chat-1', displayName: '好友会话', activeAtMillis: 200, unreadCount: 0,
}

vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
vi.mock('../src/client/social-action-guard.js', () => ({ requirePhoneForSocialAction: mocks.phone }))
vi.mock('../src/client/direct-message-admission.js', () => ({ requireDirectMessageSendAllowed: vi.fn(async () => {}) }))
vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => ({ auth: { status: 'authenticated', environment: 'test', userId: 42 } }),
    subscribe: () => () => {},
  },
}))
vi.mock('../src/client/unified-forward-directory.js', () => ({
  useUnifiedForwardDirectory: () => ({
    rows: [
      { kind: 'target', target: { kind: 'source', source: selfEntry }, pinned: false, activeAtMillis: 100 },
      { kind: 'target', target: { kind: 'source', source: chatEntry }, pinned: false, activeAtMillis: 200 },
    ],
    preferences: {},
    loading: false,
    hasMore: false,
    error: '',
    refresh: mocks.refresh,
  }),
}))
vi.mock('../src/client/ArkmeAvatar.js', () => ({ ArkmeDirectorySourceAvatar: () => null, ArkmeUserAvatar: () => null }))
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamChannelAvatar: () => null }))
vi.mock('../src/client/team-avatar-image-runtime.js', () => ({ teamAvatarImages: {} }))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.call.mockReset()
  mocks.phone.mockReset().mockResolvedValue(undefined)
  mocks.refresh.mockReset().mockResolvedValue(undefined)
  arkmeSelfPrivacyAuthority.reset()
  arkmeChatDirectory.activateAccount('test:42')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  arkmeChatDirectory.activateAccount(undefined)
  arkmeSelfPrivacyAuthority.reset()
  vi.unstubAllGlobals()
})

const click = async (button: HTMLElement) => {
  await act(async () => { button.click() })
}

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('forward target pagination privacy-snapshot-changed recovery', () => {
  it('UnifiedForwardDialog clears stale topic previews & cursor on privacy-snapshot-changed, restarts from page 1, and keeps Retry visible even with an existing selection', async () => {
    const staleTopic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'topic-1', topicHierarchyKey: 't1', displayName: '项目主题',
      latestPreview: '转发旧明文', activeAtMillis: 1000, unreadCount: 0,
    }
    const hiddenTopic: ArkmeSourceItem = { ...staleTopic, latestPreview: '已隐藏' }
    const page2Topic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'topic-2', topicHierarchyKey: 't2', displayName: '第二页主题',
      latestPreview: '公开内容', activeAtMillis: 900, unreadCount: 0,
    }
    let callIndex = 0
    const receivedCursors: Array<string | undefined> = []
    mocks.call.mockImplementation(async (op: string, payload?: { cursor?: string; refresh?: boolean }): Promise<ArkmeSourceList> => {
      expect(op).toBe('sources.list')
      receivedCursors.push(payload?.cursor)
      callIndex += 1
      if (callIndex === 1) return { directory: 'send_to_self', items: [selfEntry, staleTopic], hasMore: true, nextCursor: 'stale-cursor' }
      if (callIndex === 2) throw Object.assign(new Error('隐私状态已变化，请重新读取'), { body: { code: 'privacy-snapshot-changed' } })
      if (callIndex === 3) return { directory: 'send_to_self', items: [selfEntry, hiddenTopic], hasMore: true, nextCursor: 'fresh-cursor' }
      if (callIndex === 4) return { directory: 'send_to_self', items: [selfEntry, page2Topic], hasMore: false }
      throw Object.assign(new Error('隐私状态已变化，请重新读取'), { body: { code: 'privacy-snapshot-changed' } })
    })

    const attempt = new SourceForwardAttempt('source', ['action'], 42, vi.fn())
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="test:42"
          attempt={attempt}
          preflightSelection={false}
          previewTitle="消息"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })

    // Select an existing chat target first so selected.size > 0, then enter self topics folder.
    const chatButton = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
      .find(button => button.textContent?.includes('好友会话'))!
    await click(chatButton)
    const enterTopics = document.querySelector<HTMLButtonElement>('button[aria-label="选择本人主题"]')!
    await click(enterTopics)
    await flush()
    expect(document.body.textContent).toContain('转发旧明文')

    // Paginate with stale cursor -> Host rejects with privacy-snapshot-changed -> dialog automatically clears & reloads page 1 -> then paginates page 2 cleanly.
    const moreButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更多')!
    await click(moreButton)
    await flush()
    expect(receivedCursors).toEqual([undefined, 'stale-cursor', undefined])
    expect(document.body.textContent).not.toContain('转发旧明文')
    expect(document.body.textContent).toContain('已隐藏')

    const freshMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更多')!
    await click(freshMore)
    await flush()
    expect(receivedCursors).toEqual([undefined, 'stale-cursor', undefined, 'fresh-cursor'])
    expect(document.body.textContent).toContain('第二页主题')

    // Re-enter when page 1 itself fails with privacy-snapshot-changed: Retry button MUST stay visible despite selected chat target.
    const back = document.querySelector<HTMLButtonElement>('button[aria-label="返回转发对象"]')!
    await click(back)
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="选择本人主题"]')!)
    await flush()
    expect(document.body.textContent).not.toContain('转发旧明文')
    expect(document.body.textContent).not.toContain('隐私状态已变化')
    const retryButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重试')
    expect(retryButton).toBeDefined()
  })

  it('RecordingTranscriptForward clears stale targets, cursor, and unsent topic selection on privacy-snapshot-changed and advances after page-1 restart', async () => {
    const staleTopic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'rec-topic-1', topicHierarchyKey: 'rt1', displayName: '录音主题一',
      latestPreview: '录音旧明文', activeAtMillis: 1000, unreadCount: 0,
    }
    const hiddenTopic: ArkmeSourceItem = { ...staleTopic, latestPreview: '已隐藏' }
    const page2Topic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'rec-topic-2', topicHierarchyKey: 'rt2', displayName: '录音主题二',
      latestPreview: '公开录音', activeAtMillis: 900, unreadCount: 0,
    }
    let selfCalls = 0
    const selfCursors: Array<string | undefined> = []
    mocks.call.mockImplementation(async (op: string, payload?: { directory?: string; cursor?: string }) => {
      if (op === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (op === 'sources.list' && payload?.directory === 'root') {
        return { directory: 'root', items: [chatEntry], hasMore: false }
      }
      if (op === 'sources.list' && payload?.directory === 'send_to_self') {
        selfCalls += 1
        if (selfCalls === 1) return { directory: 'send_to_self', items: [selfEntry], hasMore: false }
        selfCursors.push(payload.cursor)
        if (selfCalls === 2) return { directory: 'send_to_self', items: [selfEntry, staleTopic], hasMore: true, nextCursor: 'stale-rec-cursor' }
        if (selfCalls === 3) throw Object.assign(new Error('隐私状态已变化，请重新读取'), { body: { code: 'privacy-snapshot-changed' } })
        if (selfCalls === 4) return { directory: 'send_to_self', items: [selfEntry, hiddenTopic], hasMore: true, nextCursor: 'fresh-rec-cursor' }
        return { directory: 'send_to_self', items: [selfEntry, page2Topic], hasMore: false }
      }
      throw new Error(`unexpected op: ${op}`)
    })

    const attempt = new RecordingForwardAttempt(
      'rec-1',
      [{ itemId: 's1', speakerLabel: '说话人 1', text: '录音文本', startMillis: 0, endMillis: 1000 }],
      vi.fn(),
    )
    await act(async () => {
      root.render(<RecordingTranscriptForward attempt={attempt} onClose={() => {}} onComplete={() => {}} />)
    })
    await flush()

    // Enter send_to_self directory.
    const openSelf = document.querySelector<HTMLButtonElement>('button[aria-label="选择自己和主题"]')!
    await click(openSelf)
    await flush()
    expect(document.body.textContent).toContain('录音旧明文')

    // Select stale topic before pagination fails.
    const topicCheckbox = document.querySelector<HTMLInputElement>('input[aria-label="选择发送对象 录音主题一"]')!
    await click(topicCheckbox)
    expect(topicCheckbox.checked).toBe(true)

    // Load more -> Host rejects stale cursor -> clears stale targets/cursor/selection and automatically restarts from page 1.
    const loadMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '加载更多目标')!
    await click(loadMore)
    await flush()
    expect(selfCursors).toEqual([undefined, 'stale-rec-cursor', undefined])
    expect(document.body.textContent).not.toContain('录音旧明文')
    expect(document.body.textContent).toContain('已隐藏')
    const refreshedCheckbox = document.querySelector<HTMLInputElement>('input[aria-label="选择发送对象 录音主题一"]')!
    expect(refreshedCheckbox.checked).toBe(false)

    // Now load more with fresh cursor -> succeeds and displays page 2.
    const freshLoadMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '加载更多目标')!
    await click(freshLoadMore)
    await flush()
    expect(selfCursors).toEqual([undefined, 'stale-rec-cursor', undefined, 'fresh-rec-cursor'])
    expect(document.body.textContent).toContain('录音主题二')
  })

  it('UnifiedForwardDialog immediately withdraws open personal topic summaries on privacy revocation without user pagination and rejects late pre-revocation responses', async () => {
    const oldTopic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'topic-secret', topicHierarchyKey: 'ts1', displayName: '隐私主题',
      latestPreview: '普通转发锁前密文', activeAtMillis: 1000, unreadCount: 0,
    }
    const freshTopic: ArkmeSourceItem = { ...oldTopic, latestPreview: '已隐藏' }
    let callNum = 0
    let resolveLatePreRevocation!: (page: ArkmeSourceList) => void
    let resolvePostRevocation!: (page: ArkmeSourceList) => void
    mocks.call.mockImplementation(async (op: string, payload?: { cursor?: string }): Promise<ArkmeSourceList> => {
      expect(op).toBe('sources.list')
      callNum += 1
      if (callNum === 1) {
        return { directory: 'send_to_self', items: [selfEntry, oldTopic], hasMore: true, nextCursor: 'c-old', selfPrivacyEpoch: '0:0:0' }
      }
      if (callNum === 2) {
        // Pre-revocation in-flight page 2 that will resolve LATE with epoch 0:0:0!
        return await new Promise<ArkmeSourceList>(resolve => { resolveLatePreRevocation = resolve })
      }
      return await new Promise<ArkmeSourceList>(resolve => { resolvePostRevocation = resolve })
    })

    const attempt = new SourceForwardAttempt('source', ['action'], 42, vi.fn())
    await act(async () => {
      root.render(
        <UnifiedForwardDialog
          accountKey="test:42"
          attempt={attempt}
          preflightSelection={false}
          previewTitle="消息"
          previewSubtitle=""
          onClose={() => {}}
          onComplete={() => {}}
        />,
      )
    })

    // Enter personal topics folder -> renders epoch 0:0:0 preview.
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="选择本人主题"]')!)
    await flush()
    expect(document.body.textContent).toContain('普通转发锁前密文')

    // Start a page-2 request before revocation so it stays in flight.
    const moreBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更多')!
    await click(moreBtn)
    await vi.waitFor(() => { expect(resolveLatePreRevocation).toBeDefined() })

    // Deliver hard privacy withdrawal while dialog stays open (user does NOT click anything!).
    await act(async () => {
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
      }, { userId: 42 })
      await Promise.resolve()
      await Promise.resolve()
    })
    // Pre-revocation summary MUST disappear immediately even before the post-revocation reload resolves!
    expect(document.body.textContent).not.toContain('普通转发锁前密文')
    await vi.waitFor(() => { expect(resolvePostRevocation).toBeDefined() })

    // Late pre-revocation response (epoch 0:0:0) resolves -> MUST be rejected and never resurrect old plaintext!
    await act(async () => {
      resolveLatePreRevocation({
        directory: 'send_to_self',
        items: [{ ...oldTopic, sourceRef: 'topic-late', latestPreview: '迟到普通转发旧明文' }],
        hasMore: false,
        selfPrivacyEpoch: '0:0:0',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('迟到普通转发旧明文')
    expect(document.body.textContent).not.toContain('普通转发锁前密文')

    // Post-revocation page 1 (epoch 0:0:1) resolves cleanly.
    await act(async () => {
      resolvePostRevocation({
        directory: 'send_to_self',
        items: [selfEntry, freshTopic],
        hasMore: false,
        selfPrivacyEpoch: '0:0:1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('已隐藏')

    // Also verify forwardTargetDirectory drops stale root sendToSelf preview immediately on withdrawal.
    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 1,
        cachedAtMillis: 1,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfEntry, latestPreview: '根转发旧摘要' },
        sendToSelfPrivacyEpoch: '0:0:1',
      },
    })
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'sources.self-target') return await new Promise(() => {})
      return { directory: 'root', items: [], hasMore: false }
    })
    const observed: Array<string | undefined> = []
    const stopObserve = forwardTargetDirectory.observe('test:42', snapshot => {
      observed.push(snapshot.self?.latestPreview)
    })
    expect(observed.at(-1)).toBe('根转发旧摘要')
    reconcileSelfPrivacyHardInvalidation('test:42', {
      accountScope: 'test:42', epoch: '0:0:2', fresh: false, unverified: true,
    }, { userId: 42 })
    expect(observed.at(-1)).toBeUndefined()
    stopObserve()
  })

  it('RecordingTranscriptForward immediately withdraws both root selfTarget and open send_to_self topic summaries on privacy revocation and rejects late pre-revocation responses', async () => {
    const oldSelf: ArkmeSourceItem = { ...selfEntry, latestPreview: '录音根锁前密文' }
    const freshSelf: ArkmeSourceItem = { ...selfEntry, latestPreview: '录音根锁后公开' }
    const oldTopic: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 'rec-t1', topicHierarchyKey: 'rt-1', displayName: '录音私密主题',
      latestPreview: '录音主题锁前密文', activeAtMillis: 1000, unreadCount: 0,
    }
    const freshTopic: ArkmeSourceItem = { ...oldTopic, latestPreview: '已隐藏' }
    let selfListPhase: 'root-init' | 'root-after-revoke' | 'topics-init' | 'topics-late' | 'topics-after-revoke' = 'root-init'
    let resolveLateTopic!: (page: ArkmeSourceList) => void
    let resolveFreshRootSelf!: (page: ArkmeSourceList) => void
    let resolveFreshTopics!: (page: ArkmeSourceList) => void
    mocks.call.mockImplementation(async (op: string, payload?: { directory?: string; cursor?: string }) => {
      if (op === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (op === 'sources.list' && payload?.directory === 'root') {
        return { directory: 'root', items: [chatEntry], hasMore: false }
      }
      if (op === 'sources.list' && payload?.directory === 'send_to_self') {
        if (selfListPhase === 'root-init') {
          return { directory: 'send_to_self', items: [oldSelf], hasMore: false, selfPrivacyEpoch: '0:0:0' }
        }
        if (selfListPhase === 'root-after-revoke') {
          return await new Promise<ArkmeSourceList>(resolve => { resolveFreshRootSelf = resolve })
        }
        if (selfListPhase === 'topics-init') {
          selfListPhase = 'topics-late'
          return { directory: 'send_to_self', items: [freshSelf, oldTopic], hasMore: true, nextCursor: 'rec-c-old', selfPrivacyEpoch: '0:0:1' }
        }
        if (selfListPhase === 'topics-late') {
          return await new Promise<ArkmeSourceList>(resolve => { resolveLateTopic = resolve })
        }
        return await new Promise<ArkmeSourceList>(resolve => { resolveFreshTopics = resolve })
      }
      throw new Error(`unexpected op: ${op}`)
    })

    const attempt = new RecordingForwardAttempt(
      'rec-2',
      [{ itemId: 's1', speakerLabel: '说话人 1', text: '录音文本', startMillis: 0, endMillis: 1000 }],
      vi.fn(),
    )
    await act(async () => {
      root.render(<RecordingTranscriptForward attempt={attempt} onClose={() => {}} onComplete={() => {}} />)
    })
    await flush()
    expect(document.body.textContent).toContain('录音根锁前密文')

    // 1) Privacy withdrawal while on root directory withdraws selfTarget preview immediately without user action.
    selfListPhase = 'root-after-revoke'
    await act(async () => {
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
      }, { userId: 42 })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('录音根锁前密文')
    await vi.waitFor(() => { expect(resolveFreshRootSelf).toBeDefined() })
    await act(async () => {
      resolveFreshRootSelf({ directory: 'send_to_self', items: [freshSelf], hasMore: false, selfPrivacyEpoch: '0:0:1' })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('录音根锁后公开')

    // 2) Enter send_to_self topic directory -> loads epoch 0:0:1 topic -> start in-flight page 2 -> privacy withdraws to 0:0:2!
    selfListPhase = 'topics-init'
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="选择自己和主题"]')!)
    await flush()
    expect(document.body.textContent).toContain('录音主题锁前密文')

    const loadMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '加载更多目标')!
    await click(loadMore)
    await vi.waitFor(() => { expect(resolveLateTopic).toBeDefined() })

    selfListPhase = 'topics-after-revoke'
    await act(async () => {
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:2', fresh: false, unverified: true,
      }, { userId: 42 })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('录音主题锁前密文')
    await vi.waitFor(() => { expect(resolveFreshTopics).toBeDefined() })

    // Late pre-revocation 0:0:1 response MUST be rejected!
    await act(async () => {
      resolveLateTopic({
        directory: 'send_to_self',
        items: [{ ...oldTopic, sourceRef: 'rec-late', latestPreview: '录音迟到旧明文' }],
        hasMore: false,
        selfPrivacyEpoch: '0:0:1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('录音迟到旧明文')

    await act(async () => {
      resolveFreshTopics({
        directory: 'send_to_self',
        items: [freshSelf, freshTopic],
        hasMore: false,
        selfPrivacyEpoch: '0:0:2',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('已隐藏')
  })
})
