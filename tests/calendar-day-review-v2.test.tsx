import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer'
import { DAY_REVIEW_SOURCES, formatDayReviewMarkdown, parseDayReviewMonthQuery, parseDayReviewMonthStatus, parseDayReviewResult, parseDayReviewState, reviewKinds } from '../src/calendar-day-review.js'
import { CalendarDayReviewService } from '../src/services/calendar-day-review-service.js'
import { dayReviewReadTool, dayReviewWriteTool } from '../src/tools/business/calendar/day-review.js'
import { ArkmeCalendarDayReview } from '../src/client/ArkmeCalendarDayReview.js'
import { callArkme } from '../src/client/api.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))

const query = { accountScope: 'prod:11', bucketDate: '2026-12-03', timezone: 'Asia/Shanghai' }
const envelope = { schema_version: 1, scope: 'calendar_day', date: query.bucketDate, time_zone: query.timezone }

function textOf(node: ReactTestRenderer): string {
  const walk = (item: unknown): string => {
    if (typeof item === 'string' || typeof item === 'number') return String(item)
    if (Array.isArray(item)) return item.map(walk).join(' ')
    if (item && typeof item === 'object' && 'children' in item) return walk((item as { children?: unknown }).children)
    return ''
  }
  return walk(node.toJSON())
}

describe('calendar day review V2 full-data support', () => {
  let tree: ReactTestRenderer | undefined

  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    tree?.unmount()
    tree = undefined
  })

  it('parses V2 6-source result including activity, parallel_actions, badges, self_active and section_title', () => {
    const start = Date.parse('2026-12-03T16:55:00+08:00')
    const end = Date.parse('2026-12-03T17:13:00+08:00')
    const parsed = parseDayReviewResult({
      ...envelope,
      id: 'res-v2',
      snapshot_id: 'snap-v2',
      generated_at: end,
      model_name: 'deepseek-v4-flash',
      engine_version: 'v2',
      summary_markdown: '# 我的这一天（2026-12-03）\n\n## 一、今日概览\n全天主线清晰。',
      source_kinds: [...DAY_REVIEW_SOURCES],
      coverage: DAY_REVIEW_SOURCES.map(kind => ({ kind, status: 'complete', count: 1 })),
      sources: [
        { ref: 'src-audio', kind: 'audio', label: '16:55 · 录音' },
        { ref: 'src-act', kind: 'activity', label: '17:02 · 小程序 对话待办' },
        { ref: 'src-grp', kind: 'chat', label: '17:05 · 群聊旁观' },
      ],
      summary: [
        { section_title: '一、今日概览', text: '全天主线清晰。', source_refs: ['src-audio', 'src-act'] },
      ],
      timeline: [
        {
          title: '接待谭军并现场演示新版即我App',
          text: '陪谭军演示群聊生成小程序与记忆闭环。',
          source_refs: ['src-audio', 'src-act'],
          start_at: start,
          end_at: end,
          badges: ['🎙录音', '📱操作足迹'],
          parallel_actions: ['17:02 在 iOS 端打开小程序「对话待办」'],
          importance: 'high',
          self_active: true,
          details: {
            scene: '公司办公室',
            roles: ['我（本人）', '谭军'],
            events: ['17:02 在 iOS 端打开小程序「对话待办」'],
            mood: '非常兴奋自豪',
            todos: ['跟进华焱提速录音器上传'],
            quotes: ['这套闭环今天终于真正跑通了'],
            other_info: [],
          },
        },
        {
          title: '内部群自动化构建播报',
          text: '桌面端构建完成播报。',
          source_refs: ['src-grp'],
          start_at: end,
          end_at: end,
          badges: ['👥群聊'],
          importance: 'low',
          self_active: false,
        },
      ],
    }, query)

    expect(parsed.engineVersion).toBe('v2')
    expect(parsed.sourceKinds).toEqual(DAY_REVIEW_SOURCES)
    expect(parsed.summary[0]?.sectionTitle).toBe('一、今日概览')
    expect(parsed.timeline[0]?.badges).toEqual(['🎙录音', '📱操作足迹'])
    expect(parsed.timeline[0]?.parallelActions).toEqual(['17:02 在 iOS 端打开小程序「对话待办」'])
    expect(parsed.timeline[0]?.selfActive).toBe(true)
    expect(parsed.timeline[1]?.selfActive).toBe(false)
    expect(reviewKinds(['chat', 'activity'])).toEqual(['chat', 'activity'])
  })

  it('negotiates extended activity source in service and exposes activity in write tool enum', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({
        supported: true, schema_version: 1, scope: 'calendar_day', resume: true, freshness_v1: true,
        durable_jobs: true, source_navigation: true, idempotent_create: true,
        source_kinds: ['chat', 'location', 'self', 'call', 'audio'],
        extended_source_kinds: ['chat', 'location', 'self', 'call', 'audio', 'activity'],
        activity_source_v1: true,
      })
      .mockResolvedValueOnce({
        ...envelope, supported: true, job: null, result: null, freshness: 'unknown', versions: [],
      })
    const runtime = {
      config: { environment: 'prod' },
      subscribeAccountScope: () => () => {},
      requireSession: async () => ({ userId: '11', accessToken: 'tok' }),
      authenticatedIntelligentPost: post,
      stateStore: {
        readDayReviewPending: async () => undefined,
        prepareDayReview: async () => {},
        acknowledgeDayReview: async () => {},
      },
    }
    const svc = new CalendarDayReviewService(runtime as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const st = await svc.state(query)
    expect(st.availableSourceKinds).toEqual(['chat', 'location', 'self', 'call', 'audio', 'activity'])

    // Verify write tool accepts 'activity' in source_kinds and delegates to Host owner
    const createDayReview = vi.fn().mockResolvedValue({ ...st })
    const tool = dayReviewWriteTool.create({ createDayReview } as never)
    await tool.execute({
      account_scope: query.accountScope,
      date: query.bucketDate,
      timezone: query.timezone,
      action: 'create',
      source_kinds: ['audio', 'activity'],
      request_id: '12345678-1234-1234-1234-1234567890ab',
    }, { signal: new AbortController().signal } as never)
    expect(createDayReview).toHaveBeenCalledWith(expect.objectContaining({ sourceKinds: ['audio', 'activity'] }), expect.any(AbortSignal))
  })

  it('defaults timeline to mainline view and toggles bystander cards cleanly while rendering parallel actions and details', async () => {
    const start = Date.parse('2026-12-03T16:55:00+08:00')
    const end = Date.parse('2026-12-03T17:13:00+08:00')
    const v2State = parseDayReviewState({
      ...envelope,
      supported: true,
      job: null,
      freshness: 'unchanged',
      versions: [{ id: 'res-v2', generated_at: end }],
      result: {
        ...envelope,
        id: 'res-v2',
        snapshot_id: 'snap-v2',
        generated_at: end,
        model_name: 'deepseek-v4-flash',
        engine_version: 'v2',
        source_kinds: ['audio', 'activity', 'chat'],
        coverage: [
          { kind: 'chat', status: 'complete', count: 1 },
          { kind: 'audio', status: 'complete', count: 1 },
          { kind: 'activity', status: 'complete', count: 1 },
        ],
        sources: [
          { ref: 'src-audio', kind: 'audio', label: '16:55 · 录音' },
          { ref: 'src-act', kind: 'activity', label: '17:02 · 对话待办' },
          { ref: 'src-grp', kind: 'chat', label: '17:05 · 群播报' },
        ],
        summary: [
          { section_title: '一、今日概览', text: '全天主线清晰。', source_refs: ['src-audio'] },
        ],
        timeline: [
          {
            title: '接待谭军演示新版App',
            text: '陪谭军现场演示新版即我App。',
            source_refs: ['src-audio', 'src-act'],
            start_at: start,
            end_at: end,
            badges: ['🎙录音', '📱操作足迹'],
            parallel_actions: ['17:02 打开小程序对话待办'],
            importance: 'high',
            self_active: true,
            details: {
              scene: '公司办公室',
              roles: ['我（本人）', '谭军'],
              events: [],
              mood: '非常兴奋',
              todos: ['推进录音器提速至300K'],
              quotes: ['这套闭环跑通了'],
              other_info: [],
            },
          },
          {
            title: '旁观内部群构建播报',
            text: '自动构建播报内容。',
            source_refs: ['src-grp'],
            start_at: end,
            end_at: end,
            badges: ['👥群聊'],
            importance: 'low',
            self_active: false,
          },
        ],
      },
    }, query)
    v2State.availableSourceKinds = [...DAY_REVIEW_SOURCES]

    vi.mocked(callArkme).mockImplementation(async (op: string) => {
      if (op === 'calendar.day-review.state') return v2State
      if (op === 'calendar.day-review.prompts') return { supported: false, snapshotReuse: false }
      return {}
    })

    await act(async () => {
      tree = renderer.create(<ArkmeCalendarDayReview query={query} view="timeline" />)
    })

    const initialText = textOf(tree!)
    expect(initialText).toContain('我的主线')
    expect(initialText).toContain('接待谭军演示新版App')
    expect(initialText).toContain('17:02 打开小程序对话待办')
    expect(initialText).toContain('推进录音器提速至300K')
    expect(initialText).toContain('非常兴奋')
    expect(initialText).not.toContain('旁观内部群构建播报')

    // Click "全部动态" toggle -> bystander card becomes visible!
    const allBtn = tree!.root.findAllByType('button').find(b => b.children.join('').includes('全部动态'))
    expect(allBtn).toBeDefined()
    await act(async () => { allBtn!.props.onClick() })
    expect(textOf(tree!)).toContain('旁观内部群构建播报')

    // Switch to summary view -> section_title heading renders!
    await act(async () => { tree!.update(<ArkmeCalendarDayReview query={query} view="summary" />) })
    expect(textOf(tree!)).toContain('一、今日概览')
    expect(textOf(tree!)).toContain('全天主线清晰。')
  })

  it('enforces explicit activity capability flag, reconciles persisted 6-source pending after rollback, and opens activity evidence', async () => {
    const baseCaps = {
      supported: true, schema_version: 1, scope: 'calendar_day', resume: true, freshness_v1: true,
      durable_jobs: true, source_navigation: true, idempotent_create: true, unified_models_v1: true,
      source_kinds: ['chat', 'location', 'self', 'call', 'audio', 'activity'],
      activity_source_v1: false,
    }
    const emptyState = { ...envelope, supported: true, job: null, result: null, freshness: 'unknown', versions: [] }
    let storedPending: Record<string, unknown> | undefined
    const post = vi.fn()
      // 1. state() with activity_source_v1: false must stay at 5 legacy kinds even if source_kinds lists activity
      .mockResolvedValueOnce(baseCaps)
      .mockResolvedValueOnce(emptyState)
      // 2. reconcile() for an already-persisted 6-source + modelRoute pending must NOT fail pre-check on 5-source backend
      .mockResolvedValueOnce({ ...baseCaps, source_kinds: ['chat', 'location', 'self', 'call', 'audio'] })
      .mockResolvedValueOnce({
        ...emptyState,
        job: { id: 'job-reconcile', status: 'queued', message: '', failure_code: '', resumable: false },
        submission: {
          request_id: '12345678-1234-1234-1234-1234567890ab',
          job_id: 'job-reconcile',
          model_route: 'managed-ai/deepseek-v4-flash',
          source_kinds: [...DAY_REVIEW_SOURCES],
          outputs: ['summary', 'timeline'],
          prompt_config: {
            baseVersion: 'calendar-day-v13',
            summary: { instruction: 's', chunk: 'c', aggregate: 'a' },
            timeline: { instruction: 't', chunk: 'c', aggregate: 'a' },
          },
          reuse_result_id: '',
        },
      })
      // 3. source() for activity opens via evidence endpoint
      .mockResolvedValueOnce({
        ...envelope, available: true, result_id: 'res-v2', source_ref: 'src-act',
        owner_ref: {
          window: { date: query.bucketDate, timeZone: query.timezone },
          kind: 'activity', subtype: 'miniapp:close',
          locator: { event_id: 'ev-1', domain: 'miniapp', target_name: '对话待办' },
          start_at: 1796284800000, end_at: 1796284830000, text: '使用小程序「对话待办」',
        },
      })
      .mockResolvedValueOnce({
        ...envelope, ref: 'src-act', result_id: 'res-v2', kind: 'activity', subtype: 'miniapp:close',
        label: '小程序 · 对话待办', text: '在 iOS 端使用小程序「对话待办」（停留 30 秒）',
        start_at: 1796284800000, end_at: 1796284830000,
      })

    const ack = vi.fn(async () => { storedPending = undefined })
    const runtime = {
      config: { environment: 'prod' },
      subscribeAccountScope: () => () => {},
      requireSession: async () => ({ userId: '11', accessToken: 'tok' }),
      authenticatedIntelligentPost: post,
      stateStore: {
        readDayReviewPending: async () => storedPending,
        prepareDayReview: async (_scope: string, _day: string, value: Record<string, unknown>) => { storedPending = value },
        acknowledgeDayReview: ack,
      },
    }
    const svc = new CalendarDayReviewService(runtime as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    const st = await svc.state(query)
    expect(st.availableSourceKinds).toEqual(['chat', 'location', 'self', 'call', 'audio'])

    storedPending = {
      ...query,
      requestId: '12345678-1234-1234-1234-1234567890ab',
      modelRoute: 'managed-ai/deepseek-v4-flash',
      sourceKinds: [...DAY_REVIEW_SOURCES],
    }
    const reconciled = await svc.reconcile(query)
    expect(reconciled.job?.id).toBe('job-reconcile')
    expect(ack).toHaveBeenCalledTimes(1)

    const opened = await svc.source({ ...query, resultId: 'res-v2', sourceRef: 'src-act' })
    expect(opened.kind).toBe('evidence')
    if (opened.kind === 'evidence') {
      expect(opened.evidence.kind).toBe('activity')
      expect(opened.evidence.text).toContain('对话待办')
    }
  })

  it('rejects fresh create with activity on legacy 5-source backend and falls back when extended_source_kinds is malformed', async () => {
    const prepare = vi.fn()
    const ack = vi.fn()
    const legacyCaps = {
      supported: true, schema_version: 1, scope: 'calendar_day', resume: true, freshness_v1: true,
      durable_jobs: true, source_navigation: true, idempotent_create: true,
      source_kinds: ['chat', 'location', 'self', 'call', 'audio'],
    }
    const emptyState = { ...envelope, supported: true, job: null, result: null, freshness: 'unknown', versions: [] }
    const post = vi.fn()
      // 1. fresh create() with activity against 5-source backend -> reject 409 without persisting pending
      .mockResolvedValueOnce({ ...legacyCaps, activity_source_v1: false })
      // 2. malformed extended_source_kinds (missing legacy kinds / unknown kind / non-array) -> fall back to 5 legacy kinds
      .mockResolvedValueOnce({ ...legacyCaps, activity_source_v1: true, extended_source_kinds: ['activity'] })
      .mockResolvedValueOnce(emptyState)
      .mockResolvedValueOnce({ ...legacyCaps, activity_source_v1: true, extended_source_kinds: ['chat', 'unknown_kind'] })
      .mockResolvedValueOnce(emptyState)
      .mockResolvedValueOnce({ ...legacyCaps, activity_source_v1: true, extended_source_kinds: 'not-array' })
      .mockResolvedValueOnce(emptyState)

    const runtime = {
      config: { environment: 'prod' },
      subscribeAccountScope: () => () => {},
      requireSession: async () => ({ userId: '11', accessToken: 'tok' }),
      authenticatedIntelligentPost: post,
      stateStore: {
        readDayReviewPending: async () => undefined,
        prepareDayReview: prepare,
        acknowledgeDayReview: ack,
      },
    }
    const svc = new CalendarDayReviewService(runtime as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    await expect(svc.create({
      ...query,
      requestId: '12345678-1234-1234-1234-1234567890cd',
      sourceKinds: ['audio', 'activity'],
    })).rejects.toMatchObject({ code: 'calendar-review-not-accepted' })
    expect(prepare).not.toHaveBeenCalled()
    expect(ack).not.toHaveBeenCalled()

    for (let i = 0; i < 3; i++) {
      const st = await svc.state(query)
      expect(st.availableSourceKinds).toEqual(['chat', 'location', 'self', 'call', 'audio'])
    }
  })

  it('supports month-status across parser, host service (with legacy fallback), and read tool', async () => {
    const mq = parseDayReviewMonthQuery({ accountScope: 'prod:11', month: '2026-12', timezone: 'Asia/Shanghai' })
    expect(mq).toEqual({ accountScope: 'prod:11', month: '2026-12', timezone: 'Asia/Shanghai' })
    expect(() => parseDayReviewMonthQuery({ accountScope: 'prod:11', month: '2026-13', timezone: 'Asia/Shanghai' })).toThrow()

    const parsed = parseDayReviewMonthStatus({
      schema_version: 1,
      scope: 'calendar_day',
      month: '2026-12',
      time_zone: 'Asia/Shanghai',
      days: [
        { date: '2026-12-03', status: 'ready', has_result: true, running: false, latest_result_id: 'r3', generated_at: 1796284800000 },
        { date: '2026-12-01', status: 'running', has_result: true, running: true, latest_result_id: 'r1', generated_at: 1796100000000 },
      ],
    }, mq)
    expect(parsed.supported).toBe(true)
    expect(parsed.days.map(d => d.date)).toEqual(['2026-12-01', '2026-12-03'])

    const baseCaps = {
      supported: true, schema_version: 1, scope: 'calendar_day', resume: true, freshness_v1: true,
      durable_jobs: true, source_navigation: true, idempotent_create: true,
      source_kinds: ['chat', 'location', 'self', 'call', 'audio'],
    }
    const post = vi.fn()
      .mockResolvedValueOnce({ ...baseCaps }) // legacy without month_status_v1 -> graceful unsupported
      .mockResolvedValueOnce({ ...baseCaps, month_status_v1: true })
      .mockResolvedValueOnce({
        schema_version: 1, scope: 'calendar_day', month: '2026-12', time_zone: 'Asia/Shanghai',
        days: [{ date: '2026-12-03', status: 'ready', has_result: true, running: false, latest_result_id: 'r3', generated_at: 1796284800000 }],
      })
    const runtime = {
      config: { environment: 'prod' },
      subscribeAccountScope: () => () => {},
      requireSession: async () => ({ userId: '11', accessToken: 'tok' }),
      authenticatedIntelligentPost: post,
    }
    const svc = new CalendarDayReviewService(runtime as never, {} as never, {} as never, {} as never, {} as never, {} as never)

    const fallback = await svc.monthStatus(mq)
    expect(fallback).toEqual({ supported: false, month: '2026-12', timezone: 'Asia/Shanghai', days: [] })

    const live = await svc.monthStatus(mq)
    expect(live.supported).toBe(true)
    expect(live.days).toHaveLength(1)
    expect(live.days[0]?.latestResultId).toBe('r3')

    const readPort = { dayReviewMonthStatus: vi.fn(async () => live) }
    const tool = dayReviewReadTool.create(readPort as never)
    const out = await tool.execute({ account_scope: 'prod:11', month: '2026-12', timezone: 'Asia/Shanghai', action: 'month_status' }, { signal: new AbortController().signal } as never)
    expect(readPort.dayReviewMonthStatus).toHaveBeenCalledWith(mq, expect.any(AbortSignal))
    expect(String(out)).toContain('2026-12-03')
  })

  it('renders split overview, Ask Arko, Copy Markdown, +Arrangement on todos, and emits live month status', async () => {
    const start = Date.parse('2026-12-03T16:55:00+08:00')
    const end = Date.parse('2026-12-03T17:13:00+08:00')
    const v2State = parseDayReviewState({
      ...envelope,
      supported: true,
      job: null,
      freshness: 'unchanged',
      versions: [{ id: 'res-v2', generated_at: end }],
      result: {
        ...envelope,
        id: 'res-v2',
        snapshot_id: 'snap-v2',
        generated_at: end,
        model_name: 'deepseek-v4-flash',
        engine_version: 'v2',
        source_kinds: [...DAY_REVIEW_SOURCES],
        coverage: DAY_REVIEW_SOURCES.map(kind => ({ kind, status: 'complete', count: 1 })),
        sources: [{ ref: 'src-audio', kind: 'audio', label: '16:55 · 录音' }],
        summary: [{ section_title: '一、今日概览', text: '全天主线清晰。', source_refs: ['src-audio'] }],
        timeline: [{
          title: '接待谭军演示新版App',
          text: '陪谭军现场演示。',
          source_refs: ['src-audio'],
          start_at: start,
          end_at: end,
          parallel_actions: ['17:02 打开小程序对话待办'],
          self_active: true,
          details: { scene: '办公', roles: ['我', '谭军'], events: [], mood: '', todos: ['跟进录音提速'], quotes: [], other_info: [] },
        }],
      },
    }, query)
    v2State.availableSourceKinds = [...DAY_REVIEW_SOURCES]

    vi.mocked(callArkme).mockImplementation(async (op: string) => {
      if (op === 'calendar.day-review.state') return v2State
      if (op === 'calendar.day-review.prompts') return { supported: false, snapshotReuse: false }
      return {}
    })

    const onAskArko = vi.fn()
    const onCreateArrangement = vi.fn()
    const onStatusChange = vi.fn()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    try {
      await act(async () => {
        tree = renderer.create(<ArkmeCalendarDayReview query={query} view="overview" onAskArko={onAskArko} onCreateArrangement={onCreateArrangement} onStatusChange={onStatusChange} />)
      })

      const full = textOf(tree!)
      expect(full).toContain('一、今日概览')
      expect(full).toContain('接待谭军演示新版App')
      expect(onStatusChange).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-12-03', status: 'ready', hasResult: true, latestResultId: 'res-v2' }))

      const findBtn = (label: string) => tree!.root.findAllByType('button').find(b => b.children.join('').trim() === label)
      await act(async () => { findBtn('复制 Markdown')!.props.onClick() })
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('接待谭军演示新版App'))
      expect(formatDayReviewMarkdown(v2State.result!, query.bucketDate, query.timezone)).toContain('跟进录音提速')

      const summaryTodoOnly = {
        ...v2State.result!,
        summary: [{ sectionTitle: '五、待办清单', text: '本周重点跟进事项', sourceRefs: ['src-audio'], details: { scene: '', roles: [], events: [], mood: '', todos: ['核对 iOS 真机全数据回放'], quotes: [], otherInfo: [] } }],
        timeline: [],
      }
      expect(formatDayReviewMarkdown(summaryTodoOnly, query.bucketDate, query.timezone)).toContain('- [ ] 核对 iOS 真机全数据回放')
      expect(formatDayReviewMarkdown({ ...summaryTodoOnly, summaryMarkdown: '## 总结\n摘要正文' }, query.bucketDate, query.timezone)).toContain('- [ ] 核对 iOS 真机全数据回放')

      await act(async () => { findBtn('问 Arko')!.props.onClick() })
      expect(onAskArko).toHaveBeenCalledWith('day-review:2026-12-03:res-v2', expect.stringContaining('2026-12-03'))

      await act(async () => { findBtn('+ 转安排')!.props.onClick() })
      expect(onCreateArrangement).toHaveBeenCalledWith('跟进录音提速')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
