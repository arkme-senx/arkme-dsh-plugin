// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeArkoConversation, ArkmeArkoWorkroomReportCard } from '../src/types.js'
import { ArkoService } from '../src/services/arko-service.js'
import { ArkmePluginError } from '../src/services/service-error.js'
import {
  ArkoWorkroomsStore,
  buildUnifiedSwitcherEntries,
  buildUnifiedWorkroomStripItems,
  mapDshAccountSessionsToDesktopWorkrooms,
  mergeDesktopWorkroomsWithActivity,
  resolveDesktopWorkroomReportTarget,
  resolveDesktopWorkroomReportTargetAsync,
} from '../src/client/arko-workrooms-store.js'
import * as clientApi from '../src/client/api.js'
import {
  ArkoDelegatedHandoffCardView,
  ArkoUnifiedSwitcherDrawer,
  ArkoWorkroomReportCardView,
  ArkoWorkroomStrip,
} from '../src/client/ArkmeArkoWorkroomUI.js'
import { ArkoDestinationPicker } from '../src/client/ArkmeArkoHomeChrome.js'
import { ArkmeUiController } from '../src/client/ui-controller.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createFakeArkoService(postHandler: (path: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>) {
  const runtime = {
    config: { environment: 'test', intelligentBaseUrl: 'https://intelligent.test' },
    stateStore: {
      uniqueCode: vi.fn().mockResolvedValue('unit-test-secret-key'),
      arkoPendingTurns: vi.fn().mockResolvedValue([]),
      arkoTurn: vi.fn().mockResolvedValue(undefined),
      prepareArkoTurn: vi.fn().mockResolvedValue(undefined),
      acknowledgeArkoTurn: vi.fn().mockResolvedValue(undefined),
    },
    requireSession: vi.fn().mockResolvedValue({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
    authenticatedIntelligentPost: vi.fn(async (path: string, body: Record<string, unknown>) => await postHandler(path, body)),
    runCompositeOwnerRead: vi.fn(async (_op: string, _key: unknown, fn: (signal?: AbortSignal) => Promise<unknown>) => await fn()),
    fetchImpl: vi.fn(),
  }
  const profile = {} as unknown as import('../src/services/profile-service.js').ProfileService
  return {
    service: new ArkoService(runtime as unknown as import('../src/services/service.js').ServiceRuntime, profile),
    runtime,
  }
}

describe('Phase 2 backend Arko Workrooms protocol', () => {
  it('parses workroom_report (type 4) and delegated_from_main in strict arkoMessages and forwards lane/sessionId', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const { service } = createFakeArkoService(async (path, body) => {
      calls.push({ path, body })
      if (path === '/api/v1/arko/messages/query') {
        return {
          items: [
            {
              id: 101,
              session_id: 900,
              role: 3,
              source_type: 2,
              type: 4,
              status: 1,
              content: 'fallback summary text',
              created_at_ms: 1_760_000_000_000,
              order_at_ms: 1_760_000_000_000,
              extra: JSON.stringify({
                card_kind: 'workroom_report',
                workroom_report: {
                  source_kind: 'workroom',
                  target_session_id: 955,
                  title: '整理本周产品反馈',
                  status: 'completed',
                  summary: '已归类 14 条核心反馈并生成优先级清单。',
                  completed_at: 1_760_000_120,
                  target_deleted: false,
                },
              }),
            },
            {
              id: 102,
              session_id: 955,
              role: 2,
              source_type: 2,
              type: 1,
              status: 1,
              content: '请帮我汇总本周产品反馈并按紧急程度排序',
              created_at_ms: 1_760_000_050_000,
              order_at_ms: 1_760_000_050_000,
              extra: JSON.stringify({
                delegated_from_main: true,
                handoff_brief: '汇总本周产品反馈',
              }),
            },
          ],
          has_more: false,
          scanned: 2,
          consistency: 'live',
        }
      }
      return {}
    })

    const page = await service.arkoMessages({ lane: 'session', sessionId: 955, limit: 20 })
    expect(calls[0]?.body).toMatchObject({ lane: 'session', session_id: 955, limit: 20 })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]?.workroomReport).toEqual({
      sourceKind: 'workroom',
      targetSessionId: 955,
      taskUid: '',
      occurrenceUid: '',
      sourceRunUid: '',
      title: '整理本周产品反馈',
      status: 'completed',
      summary: '已归类 14 条核心反馈并生成优先级清单。',
      completedAtMillis: 1_760_000_120_000,
      targetDeleted: false,
    })
    expect(page.items[1]?.delegatedFromMain).toEqual({
      handoffBrief: '汇总本周产品反馈',
      instruction: '请帮我汇总本周产品反馈并按紧急程度排序',
      origin: {
        surface: 'arko_main',
        label: 'Arko 主对话',
      },
    })
  })

  it('supports arkoCreateSession({ thread: true }) and all arko.conversations.* endpoints with 404 fallback', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const { service } = createFakeArkoService(async (path, body) => {
      calls.push({ path, body })
      if (path === '/api/v1/qa/new-session') return { session_id: 778 }
      if (path === '/api/v1/arko/conversations/list') {
        return {
          items: [
            {
              session_id: 778,
              title: '市场竞品调研',
              created_at: 1_760_000_000,
              updated_at: 1_760_000_300,
              status: 'waiting_user',
              waiting_reason: 'client_approval',
              progress_hint: '等你确认是否发送周报',
              summary_preview: '已整理 3 家竞品',
              run_uid: 'run-778',
              assistant_msg_id: 8801,
              unread_in_main: true,
              origin: 'main_spawned',
              executor_kind: 'cloud_camellia',
            },
          ],
          has_more: false,
          next_offset: 1,
          summary: {
            running_count: 0,
            waiting_user_count: 1,
            unread_completed_count: 0,
            unread_failed_count: 0,
          },
        }
      }
      if (path === '/api/v1/arko/conversations/rename') return { title: '重命名后的调研' }
      return {}
    })

    const created = await service.arkoCreateSession(undefined, { thread: true })
    expect(created.sessionId).toBe(778)
    expect(calls[0]).toEqual({ path: '/api/v1/qa/new-session', body: { name: '', type: 2, lane: 'thread' } })

    const list = await service.arkoConversationsList(0, 30)
    expect(list.items).toHaveLength(1)
    expect(list.items[0]?.origin).toBe('main_spawned')
    expect(list.items[0]?.status).toBe('waiting_user')
    expect(list.summary.waitingUserCount).toBe(1)

    const renamed = await service.arkoConversationRename(778, '重命名后的调研')
    expect(renamed.title).toBe('重命名后的调研')

    await service.arkoConversationPresence(778, true)
    await service.arkoConversationsMarkRead([778, 778])
    await service.arkoConversationDelete(778)

    expect(calls.map(item => item.path)).toEqual([
      '/api/v1/qa/new-session',
      '/api/v1/arko/conversations/list',
      '/api/v1/arko/conversations/rename',
      '/api/v1/arko/conversations/presence',
      '/api/v1/arko/conversations/mark-read',
      '/api/v1/arko/conversations/delete',
    ])

    const fallback = createFakeArkoService(async () => {
      throw new ArkmePluginError('arkme-http-error', 'Not Found', false, 404, { upstreamStatus: 404 })
    })
    const unsupported = await fallback.service.arkoConversationsList(0, 30)
    expect(unsupported.unsupported).toBe(true)
    expect(unsupported.items).toEqual([])
  })
})

describe('Phase 2 unified workroom state, priority sorting, and controller', () => {
  it('orders unified WorkroomStrip strictly as waiting_user > running > desktop_offline > failed unread > completed unread', () => {
    const cloud: ArkmeArkoConversation[] = [
      {
        sessionId: 1, title: '已完成未读', createdAtMillis: 1000, updatedAtMillis: 5000,
        status: 'completed', waitingReason: '', progressHint: '', summaryPreview: 'ok',
        unreadInMain: true, origin: 'main_spawned', executorKind: 'cloud_camellia',
      },
      {
        sessionId: 2, title: '失败未读', createdAtMillis: 1000, updatedAtMillis: 4000,
        status: 'failed', waitingReason: '', progressHint: '', summaryPreview: 'err',
        unreadInMain: true, origin: 'main_spawned', executorKind: 'cloud_camellia',
      },
      {
        sessionId: 3, title: '云端进行中', createdAtMillis: 1000, updatedAtMillis: 3000,
        status: 'running', waitingReason: '', progressHint: '检索中', summaryPreview: '',
        runUid: 'r3', assistantMessageId: 301, unreadInMain: false, origin: 'main_spawned', executorKind: 'cloud_camellia',
      },
      {
        sessionId: 4, title: '云端等你确认', createdAtMillis: 1000, updatedAtMillis: 2000,
        status: 'waiting_user', waitingReason: 'client_approval', progressHint: '确认外发', summaryPreview: '',
        runUid: 'r4', assistantMessageId: 401, unreadInMain: false, origin: 'main_spawned', executorKind: 'cloud_camellia',
      },
    ]

    const mapped = mapDshAccountSessionsToDesktopWorkrooms({
      contractVersion: 1,
      localRuntimeRef: 'rt-local',
      items: [
        {
          runtimeRef: 'rt-remote', sessionRef: 's-off', workspaceRef: 'w1', workspaceName: 'Work',
          title: '办公室电脑离线任务', updatedAt: 1_760_000_004_500, capabilities: [], running: true, blank: false,
          archived: false, origin: 'user', desktopName: 'Office Mac', sameDesktop: false,
          runtimeName: 'mac', presence: 'offline', local: false,
        },
      ],
    })
    const desktop = mergeDesktopWorkroomsWithActivity(mapped.items, {
      scope: 'test:42',
      running: [],
      pending: [{ id: 's-local-wait', title: '本机等你审批命令' }],
      unread: [],
      latestAtMillis: 1_760_000_006_000,
    })

    const strip = buildUnifiedWorkroomStripItems(cloud, desktop)
    expect(strip.map(item => item.title)).toEqual([
      '本机等你审批命令',
      '云端等你确认',
      '云端进行中',
      '办公室电脑离线任务',
      '失败未读',
      '已完成未读',
    ])

    const entries = buildUnifiedSwitcherEntries(cloud, desktop, false)
    expect(entries[0]?.kind).toBe('desktop')
    expect(entries[0]?.item.title).toBe('本机等你审批命令')
    expect(entries.some(entry => entry.kind === 'cloud' && entry.item.sessionId === 4)).toBe(true)
  })

  it('tracks cloud thread and widescreen split drawer state in ArkmeUiController', () => {
    const controller = new ArkmeUiController()
    controller.authChanged(true, true)
    expect(controller.getSnapshot().mode).toBe('arko-home')

    controller.showArko()
    controller.openArkoSplitWorkroom(88, '周报子任务')
    expect(controller.getSnapshot().arkoSplitWorkroom).toEqual({ sessionId: 88, title: '周报子任务' })

    controller.updateArkoThreadTitle(88, '周报子任务 v2')
    expect(controller.getSnapshot().arkoSplitWorkroom?.title).toBe('周报子任务 v2')

    controller.showArkoThread(88, '周报子任务 v2')
    expect(controller.getSnapshot().mode).toBe('arko')
    expect(controller.getSnapshot().arkoThreadSessionId).toBe(88)
    expect(controller.getSnapshot().arkoSplitWorkroom).toBeUndefined()

    controller.setArkoSwitcherPinned(true)
    expect(controller.getSnapshot().arkoSwitcherPinned).toBe(true)

    controller.showArkoHome({ resetVisit: true })
    expect(controller.getSnapshot().mode).toBe('arko-home')
    expect(controller.getSnapshot().arkoThreadSessionId).toBeUndefined()
  })
})

describe('Phase 2 Workroom UI components', () => {
  let root: Root | undefined
  let host: HTMLDivElement | undefined

  afterEach(() => {
    if (root) {
      act(() => { root!.unmount() })
      root = undefined
    }
    host?.remove()
    host = undefined
  })

  function mount(node: React.ReactElement) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => { root!.render(node) })
    return host
  }

  it('renders workroom_report and delegated_from_main cards and triggers target open', () => {
    const onOpen = vi.fn()
    const report: ArkmeArkoWorkroomReportCard = {
      sourceKind: 'workroom',
      targetSessionId: 501,
      taskUid: '',
      occurrenceUid: '',
      sourceRunUid: '',
      title: '生成季度复盘大纲',
      status: 'completed',
      summary: '已完成 5 个核心模块梳理。',
      completedAtMillis: Date.now() - 120_000,
      targetDeleted: false,
    }
    const container = mount(<div>
      <ArkoWorkroomReportCardView card={report} onOpenTarget={onOpen} />
      <ArkoDelegatedHandoffCardView meta={{ handoffBrief: '梳理季度复盘', instruction: '请按产品与研发维度总结' }} />
    </div>)

    expect(container.textContent).toContain('生成季度复盘大纲')
    expect(container.textContent).toContain('已完成 5 个核心模块梳理。')
    expect(container.textContent).toContain('来自')
    expect(container.textContent).toContain('Arko 主对话')
    expect(container.textContent).toContain('梳理季度复盘')

    const openBtn = container.querySelector<HTMLButtonElement>('[data-arkme-workroom-report-open="501"]')!
    act(() => { openBtn.click() })
    expect(onOpen).toHaveBeenCalledWith(501, '生成季度复盘大纲')

    const onOpenDesktop = vi.fn()
    const desktopReport: ArkmeArkoWorkroomReportCard = {
      sourceKind: 'workroom',
      executorKind: 'desktop_dsh',
      workroomId: 'dsh:rt-mac-1:sess-42',
      runtimeRef: 'rt-mac-1',
      sessionRef: 'sess-42',
      desktopName: 'Tison Mac',
      taskUid: '',
      occurrenceUid: '',
      sourceRunUid: '',
      title: '修改11万行小程序',
      status: 'completed',
      summary: '已完成重构并发布预览草稿 v1.4.0。',
      completedAtMillis: Date.now() - 30_000,
      targetDeleted: false,
    }
    const desktopContainer = mount(<ArkoWorkroomReportCardView
      card={desktopReport}
      onOpenTarget={onOpen}
      onOpenDesktopTarget={onOpenDesktop}
    />)
    expect(desktopContainer.textContent).toContain('电脑端 · Tison Mac')
    expect(desktopContainer.textContent).toContain('在工作台打开 ↗')
    const desktopOpenBtn = desktopContainer.querySelector<HTMLButtonElement>('[data-arkme-workroom-report-open="dsh:rt-mac-1:sess-42"]')!
    act(() => { desktopOpenBtn.click() })
    expect(onOpenDesktop).toHaveBeenCalledWith('rt-mac-1', 'sess-42', '修改11万行小程序', 'Tison Mac')

    // Local runtime normalization: mapDshAccountSessionsToDesktopWorkrooms sets local runtimeRef=""
    const localMatched = resolveDesktopWorkroomReportTarget({
      runtimeRef: 'rt-local-1',
      sessionRef: 'sess-local-9',
      title: '本机任务',
      desktopName: 'Tison Mac',
      localRuntimeRef: 'rt-local-1',
      desktopItems: [
        {
          key: 'local:sess-local-9',
          runtimeRef: '',
          sessionRef: 'sess-local-9',
          title: '本机任务',
          desktopName: 'Tison Mac',
          local: true,
          sameDesktop: true,
          online: true,
          status: 'completed',
          unread: false,
          updatedAtMillis: 1000,
        },
      ],
    })
    expect(localMatched.local).toBe(true)
    expect(localMatched.runtimeRef).toBe('')
    expect(localMatched.sessionRef).toBe('sess-local-9')

    // Fallback when local session hasn't loaded into desktopItems yet still marks local=true & runtimeRef=""
    const localFallback = resolveDesktopWorkroomReportTarget({
      runtimeRef: 'rt-local-1',
      sessionRef: 'sess-local-new',
      title: '新本机任务',
      desktopName: 'Tison Mac',
      localRuntimeRef: 'rt-local-1',
      desktopItems: [],
    })
    expect(localFallback.local).toBe(true)
    expect(localFallback.runtimeRef).toBe('')

    // Remote desktop session preserves remote runtimeRef and local=false
    const remoteFallback = resolveDesktopWorkroomReportTarget({
      runtimeRef: 'rt-other-2',
      sessionRef: 'sess-remote-7',
      title: '远端任务',
      desktopName: 'Office PC',
      localRuntimeRef: 'rt-local-1',
      desktopItems: [],
    })
    expect(remoteFallback.local).toBe(false)
    expect(remoteFallback.runtimeRef).toBe('rt-other-2')
  })

  it('renders unified WorkroomStrip drawer with cancel and mark-all-read actions', () => {
    const onSelect = vi.fn()
    const onCancel = vi.fn()
    const onMarkAll = vi.fn()
    const container = mount(<ArkoWorkroomStrip
      items={[
        {
          id: 'cloud:10', source: 'cloud', group: 'waiting_user', priority: 0,
          title: '等待审批发布', subtitle: '等你确认后继续', status: 'waiting_user',
          updatedAtMillis: 2000, sessionId: 10, assistantMessageId: 1001, runUid: 'run-10',
        },
        {
          id: 'cloud:11', source: 'cloud', group: 'unread', priority: 4,
          title: '日报总结', subtitle: '已完成', status: 'completed',
          updatedAtMillis: 1000, sessionId: 11, unreadInMain: true,
        },
      ]}
      onSelectItem={onSelect}
      onCancelCloudItem={onCancel}
      onMarkAllRead={onMarkAll}
    />)

    const trigger = container.querySelector<HTMLButtonElement>('[data-arkme-workroom-strip-trigger="true"]')!
    act(() => { trigger.click() })
    expect(container.querySelector('[data-arkme-workroom-drawer="true"]')).not.toBeNull()

    const cancelBtn = container.querySelector<HTMLButtonElement>('[data-arkme-workroom-cancel="10"]')!
    act(() => { cancelBtn.click() })
    expect(onCancel).toHaveBeenCalledTimes(1)

    const markBtn = container.querySelector<HTMLButtonElement>('[data-arkme-workroom-mark-all-read="true"]')!
    act(() => { markBtn.click() })
    expect(onMarkAll).toHaveBeenCalledWith([11])
  })

  it('renders unified switcher drawer with main_spawned badge, computer presence, and inline rename', async () => {
    const onRename = vi.fn().mockResolvedValue(undefined)
    const onDelete = vi.fn().mockResolvedValue(undefined)
    const onSelectCloud = vi.fn()
    const onSelectDesktop = vi.fn()
    const container = mount(<ArkoUnifiedSwitcherDrawer
      displayName="Arko"
      floating={false}
      pinned={true}
      activeHome={false}
      activeMain={false}
      activeThreadSessionId={20}
      entries={[
        {
          kind: 'cloud',
          id: 'cloud-20',
          updatedAtMillis: 3000,
          item: {
            sessionId: 20, title: '主对话派发任务', createdAtMillis: 1000, updatedAtMillis: 3000,
            status: 'running', waitingReason: '', progressHint: '', summaryPreview: '',
            unreadInMain: false, origin: 'main_spawned', executorKind: 'cloud_camellia',
          },
        },
        {
          kind: 'desktop',
          id: 'desktop-local:s1',
          updatedAtMillis: 2500,
          item: {
            key: 'local:s1', runtimeRef: '', sessionRef: 's1', title: '本地构建排查',
            desktopName: 'MacBook Pro', local: true, sameDesktop: true, online: true,
            status: 'completed', unread: false, updatedAtMillis: 2500,
          },
        },
      ]}
      loading={false}
      hasMore={false}
      error={undefined}
      actionError={undefined}
      onClose={vi.fn()}
      onSelectHome={vi.fn()}
      onSelectMain={vi.fn()}
      onCreateCloudThread={vi.fn()}
      onCreateLocalDsh={vi.fn()}
      onSelectCloudThread={onSelectCloud}
      onSelectDesktopSession={onSelectDesktop}
      onRenameCloudThread={onRename}
      onDeleteCloudThread={onDelete}
      onLoadMore={vi.fn()}
      onRefresh={vi.fn()}
    />)

    expect(container.textContent).toContain('主对话派发')
    expect(container.textContent).toContain('MacBook Pro')

    const desktopBtn = container.querySelector<HTMLButtonElement>('[data-arkme-switcher-desktop-session="s1"]')!
    act(() => { desktopBtn.click() })
    expect(onSelectDesktop).toHaveBeenCalledTimes(1)

    const renameBtn = container.querySelector<HTMLButtonElement>('[data-arkme-thread-rename="20"]')!
    act(() => { renameBtn.click() })
    const input = container.querySelector<HTMLInputElement>('[data-arkme-thread-rename-form="20"] input')!
    expect(input).not.toBeNull()
  })

  it('supports switching destination to cloud-thread in ArkoDestinationPicker', () => {
    const onChange = vi.fn()
    const container = mount(<ArkoDestinationPicker
      destination="cloud"
      localReady={true}
      onChange={onChange}
    />)
    const trigger = container.querySelector<HTMLButtonElement>('[data-arkme-arko-destination="cloud"]')!
    act(() => { trigger.click() })
    const threadOption = container.querySelector<HTMLButtonElement>('[data-arkme-arko-dest-option="cloud-thread"]')!
    act(() => { threadOption.click() })
    expect(onChange).toHaveBeenCalledWith('cloud-thread')
  })

  it('resolves cold-start local desktop report targets by coalescing desktop identity refresh', async () => {
    let resolveDesktopsList!: (val: unknown) => void
    const desktopsPromise = new Promise(resolve => { resolveDesktopsList = resolve })
    const callSpy = vi.spyOn(clientApi, 'callArkme').mockImplementation((method: string) => {
      if (method === 'arko.conversations.list') {
        return Promise.resolve({ items: [], hasMore: false, nextOffset: 0 })
      }
      if (method === 'remote.sessions.list') {
        return Promise.resolve({ items: [], localRuntime: { runtimeRef: 'rt-local-cold', desktopName: 'Tison Mac' } })
      }
      if (method === 'remote.desktops.list') {
        return desktopsPromise as Promise<unknown>
      }
      return Promise.resolve({})
    })
    try {
      const store = new ArkoWorkroomsStore()
      // Simulate cold start: refresh is in-flight, localRuntimeRef is still undefined.
      const initialRefresh = store.refresh('test:42', { silent: true })
      expect(store.getSnapshot().localRuntimeRef).toBeUndefined()

      // Clicking a cached local report card awaits the in-flight refresh without launching duplicate RPCs.
      const resolvedPromise = resolveDesktopWorkroomReportTargetAsync(
        'test:42',
        { runtimeRef: 'rt-local-cold', sessionRef: 'sess-cold-1', title: '本地任务', desktopName: 'Tison Mac' },
        store,
      )
      resolveDesktopsList({
        localRuntimeRef: 'rt-local-cold',
        localDesktopName: 'Tison Mac',
        items: [{ runtimeRef: 'rt-local-cold', desktopName: 'Tison Mac', local: true, online: true, presence: 'online' }],
      })
      await initialRefresh
      const target = await resolvedPromise
      expect(target.local).toBe(true)
      expect(target.runtimeRef).toBe('')
      expect(target.sessionRef).toBe('sess-cold-1')
      expect(target.key).toBe('local:sess-cold-1')
      // Only 1 remote.desktops.list call across both concurrent refresh + click.
      const desktopListCalls = callSpy.mock.calls.filter(([method]) => method === 'remote.desktops.list')
      expect(desktopListCalls).toHaveLength(1)
    } finally {
      callSpy.mockRestore()
    }
  })
})
