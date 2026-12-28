import { describe, expect, it } from 'vitest'
import vm from 'node:vm'
import {
  COMPANION_DOM_PROBE_PROTOCOL_VERSION,
  buildDesktopCompanionDOMProbeEvaluatorSource,
  composeMiniAppCompanionContextParts,
  createCompanionActivitySignalBuffer,
  mergeCompanionRecentSignals,
  redactCompanionFreeText,
  sanitizeCompanionStatePayload,
  sanitizeSemanticDOMProbeResult,
} from '../../src/miniapp-companion-perception.js'
import { buildDesktopBridgeScript } from '../../src/miniapps/desktop-runtime.js'
import { buildDesktopCompanionScreenContext } from '../../src/client/ArkmeFloatingArkoCompanion.js'

describe('miniapp-companion-perception', () => {
  it('redacts obvious PII and escapes XML brackets by rune length', () => {
    const out = redactCompanionFreeText(
      '联系人 13812345678 email test@example.com 身份证 11010119900101123X token sk-1234567890abcdefgh 卡号 6222021234567890 <script>',
      200,
    )
    expect(out).not.toContain('13812345678')
    expect(out).not.toContain('test@example.com')
    expect(out).not.toContain('11010119900101123X')
    expect(out).not.toContain('sk-1234567890abcdefgh')
    expect(out).not.toContain('6222021234567890')
    expect(out).not.toContain('<script>')
    expect(out).toContain('＜script＞')
    expect(out).toContain('[redacted]')
    // 16-digit card starting with 139 must be fully redacted without leftover tail digits
    expect(redactCompanionFreeText('卡号 1391234567812345 完毕', 80)).toBe('卡号 [redacted] 完毕')
    expect(redactCompanionFreeText('证件 11010119900101123X', 80)).toBe('证件 [redacted]')
    expect(Array.from(redactCompanionFreeText('😀'.repeat(20), 5))).toHaveLength(5)
  })

  it('sanitizes Layer 2 declarative state atomically and skips sensitive keys', () => {
    const clean = sanitizeCompanionStatePayload({
      view: '  看板总览  ',
      summary: '当前筛选本周订单 13800138000',
      state: {
        tab: 'overview',
        count: 12,
        live: true,
        password: 'secret',
        apiKey: 'abc',
        验证码: '123456',
        nested: { nope: true },
        badNum: Number.NaN,
      },
    })
    expect(clean).not.toBeNull()
    expect(clean?.view).toBe('看板总览')
    expect(clean?.summary).toContain('[redacted]')
    expect(clean?.state).toEqual({
      tab: 'overview',
      count: '12',
      live: 'true',
    })
    expect(sanitizeCompanionStatePayload({ state: { token: 'x' } })).toMatchObject({
      view: '',
      summary: '',
      state: {},
    })
    expect(sanitizeCompanionStatePayload({})).toMatchObject({
      view: '',
      summary: '',
      state: {},
    })
    expect(sanitizeCompanionStatePayload('invalid')).toBeNull()
    expect(sanitizeCompanionStatePayload(null)).toBeNull()
  })

  it('sanitizes untrusted Layer 1 DOM probe results and strips route query strings', () => {
    const clean = sanitizeSemanticDOMProbeResult({
      route: '/items?token=secret#tab=all?foo=1',
      title: '订单页 <x>',
      render_mode: 'unknown_mode',
      modal_summary: '确认弹窗',
      screen_summary: '共 3 条',
      visible_actions: ['保存', '保存', 'password输入框', '导出'],
      state_snapshot: { view: 'list', authToken: 'leak' },
      has_large_canvas: true,
      truncated: false,
    })
    expect(clean).toEqual({
      route: '/items#tab=all',
      title: '订单页 ＜x＞',
      render_mode: 'dom',
      modal_summary: '确认弹窗',
      screen_summary: '共 3 条',
      visible_actions: ['保存', '导出'],
      state_snapshot: { view: 'list' },
      has_large_canvas: true,
      truncated: false,
    })
  })

  it('maintains session activity signal ring buffer with TTL, cap, 2s adjacent collapse, and ok/queued/granted gate', () => {
    const buf = createCompanionActivitySignalBuffer()
    // Rejected / denied / unqueued calls must never enter buffer.
    expect(buf.append({ method: 'mp.activity.emit', params: { kind: 'tab.switch' }, ok: true, queued: false, granted: true, nowMs: 1000 })).toBe(false)
    expect(buf.append({ method: 'mp.activity.emit', params: { kind: 'tab.switch' }, ok: true, queued: true, granted: false, nowMs: 1000 })).toBe(false)
    expect(buf.append({ method: 'mp.activity.capabilities', params: {}, ok: true, queued: true, granted: true, nowMs: 1000 })).toBe(false)

    // Adjacent identical within 2s collapses with (×N)
    buf.append({ method: 'mp.activity.emit', params: { kind: 'tab.switch', summary: '切换统计' }, ok: true, queued: true, granted: true, nowMs: 10_000 })
    buf.append({ method: 'mp.activity.emit', params: { kind: 'tab.switch', summary: '切换统计' }, ok: true, queued: true, granted: true, nowMs: 11_500 })
    // Interleaved different event prevents merging with earlier item
    buf.append({ method: 'mp.activity.emit', params: { kind: 'filter.change', metrics: { days: 7, token: 'no' } }, ok: true, queued: true, granted: true, nowMs: 12_000 })
    buf.append({ method: 'mp.activity.emit', params: { kind: 'tab.switch', summary: '切换统计' }, ok: true, queued: true, granted: true, nowMs: 12_500 })
    // activity.end has no kind in real MiniAppActivityEndInput; buffer must recover kind from begin via activity_id.
    buf.append({ method: 'mp.activity.begin', params: { kind: 'task.run', summary: '开始整理' }, responseData: { activity_id: 'act_1' }, ok: true, queued: true, granted: true, nowMs: 12_800 })
    buf.append({ method: 'mp.activity.end', params: { activity_id: 'act_1', status: 'completed', summary: '整理完成' }, ok: true, queued: true, granted: true, nowMs: 13_000 })

    const snap = buf.snapshot(15_000)
    expect(snap).toHaveLength(5)
    expect(snap[0]).toContain('(×2)')
    expect(snap[1]).toContain('days=7')
    expect(snap[1]).not.toContain('token')
    expect(snap[4]).toContain('结束 task.run；状态=completed')

    // TTL prunes stale entries (>120s)
    expect(buf.snapshot(140_000)).toEqual([])

    // Cap at 8 items
    for (let i = 0; i < 12; i += 1) {
      buf.append({ method: 'mp.activity.emit', params: { kind: `step.${i}` }, ok: true, queued: true, granted: true, nowMs: 200_000 + i * 3_000 })
    }
    const capped = buf.snapshot(240_000)
    expect(capped).toHaveLength(8)
    expect(capped[0]).toContain('step.4')
    expect(capped[7]).toContain('step.11')

    buf.clear()
    expect(buf.snapshot(240_000)).toEqual([])
  })

  it('merges recent signals reserving at most 2 proactive remark slots', () => {
    const acts = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']
    const proactive = ['p1', 'p2', 'p3']
    const merged = mergeCompanionRecentSignals(acts, proactive, 8, 2)
    expect(merged).toEqual(['a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'p1', 'p2'])
  })

  it('evaluates DOM probe safely with data-arko-ignore, sensitive inputs, canvas detection, and declarative merge', () => {
    type MockEl = {
      nodeType: number
      tagName: string
      hidden?: boolean
      type?: string
      name?: string
      id?: string
      placeholder?: string
      value?: string
      checked?: boolean
      textContent?: string
      firstChild?: { nodeType: number; nodeValue: string; nextSibling?: unknown } | null
      children: MockEl[]
      attrs: Record<string, string>
      rect: { width: number; height: number; top: number; bottom: number; left: number; right: number }
      getAttribute: (k: string) => string | null
      hasAttribute: (k: string) => boolean
      getBoundingClientRect: () => MockEl['rect']
    }
    const makeEl = (tagName: string, opts: Partial<MockEl> = {}): MockEl => {
      const attrs = opts.attrs ?? {}
      const text = opts.textContent ?? ''
      return {
        nodeType: 1,
        tagName,
        children: opts.children ?? [],
        attrs,
        rect: opts.rect ?? { width: 200, height: 40, top: 0, bottom: 40, left: 0, right: 200 },
        textContent: text,
        firstChild: text ? { nodeType: 3, nodeValue: text, nextSibling: null } : null,
        getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k]! : null),
        hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
        getBoundingClientRect: function () { return this.rect },
        ...opts,
      }
    }
    const body = makeEl('BODY', {
      children: [
        makeEl('H1', {
          textContent: '',
          firstChild: null,
          children: [
            makeEl('SPAN', { attrs: { 'data-arko-ignore': 'true' }, textContent: '隐藏标题秘密' }),
            makeEl('SPAN', { textContent: '安全标题' }),
          ],
        }),
        makeEl('DIV', { attrs: { 'data-arko-ignore': 'true' }, textContent: '绝密聊天原文 13800138000' }),
        makeEl('DIV', { attrs: { contenteditable: '' }, children: [makeEl('P', { textContent: '富文本私密输入' })] }),
        makeEl('svg', { namespaceURI: 'http://www.w3.org/2000/svg', children: [makeEl('path', { textContent: 'SVG噪声' })] } as unknown as Partial<MockEl>),
        makeEl('INPUT', { type: 'password', value: 'super-secret', placeholder: '密码' }),
        makeEl('INPUT', { type: 'email', value: 'alice@corp.com', placeholder: '邮箱' }),
        makeEl('DIV', { attrs: { 'data-arko-context': '本周已完成 5 项' } }),
        makeEl('BUTTON', {
          textContent: '',
          firstChild: null,
          children: [
            makeEl('SPAN', { attrs: { 'data-arko-ignore': 'true' }, textContent: '按钮私密原文' }),
            makeEl('SPAN', { textContent: '刷新' }),
          ],
        }),
        makeEl('CANVAS', { rect: { width: 320, height: 400, top: 50, bottom: 450, left: 10, right: 330 } }),
      ],
    })
    const fn = vm.runInNewContext(`(${buildDesktopCompanionDOMProbeEvaluatorSource()})`, {
      window: {
        innerWidth: 390,
        innerHeight: 844,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        __jotmoCompanionState: { view: '习惯总览', summary: '连续打卡 7 天', state: { streak: 7 } },
      },
      document: {
        body,
        title: 'Doc',
        documentElement: { clientWidth: 390, clientHeight: 844 },
        querySelectorAll: () => [],
      },
      location: { pathname: '/habits', hash: '#week?token=abc' },
      performance: { now: () => 0 },
    }) as (opts: Record<string, unknown>) => Record<string, unknown>

    const snap = fn({ maxNodes: 500, maxText: 1050, maxActions: 18, maxTimeMs: 10, includeDeclarative: true })
    expect(snap.route).toBe('/habits#week')
    expect(snap.title).toBe('习惯总览')
    expect(snap.has_large_canvas).toBe(true)
    expect(snap.visible_actions).toContain('刷新')
    expect(String(snap.visible_actions)).not.toContain('按钮私密原文')
    expect(String(snap.screen_summary)).toContain('连续打卡 7 天')
    expect(String(snap.screen_summary)).toContain('本周已完成 5 项')
    expect(String(snap.screen_summary)).not.toContain('绝密聊天原文')
    expect(String(snap.screen_summary)).not.toContain('隐藏标题秘密')
    expect(String(snap.screen_summary)).not.toContain('富文本私密输入')
    expect(String(snap.screen_summary)).not.toContain('SVG噪声')
    expect(String(snap.screen_summary)).not.toContain('super-secret')
    expect(String(snap.screen_summary)).not.toContain('alice@corp.com')
    expect(snap.state_snapshot).toEqual({ streak: 7 })

    // Default desktop probe mode excludes window.__jotmoCompanionState so stale keys cannot resurrect.
    const pureDomSnap = fn({ maxNodes: 500, maxText: 1050, maxActions: 18, maxTimeMs: 10 })
    expect(pureDomSnap.state_snapshot).toEqual({})
    expect(String(pureDomSnap.screen_summary)).not.toContain('连续打卡 7 天')
    expect(String(pureDomSnap.screen_summary)).toContain('本周已完成 5 项')

    // Host composition never duplicates decl.summary and treats declarative state as authoritative.
    const composed = composeMiniAppCompanionContextParts({
      declarative: { view: '新视图', summary: '新摘要', state: { tab: 'new' }, updatedAt: 1 },
      probeSnapshot: {
        route: '/r',
        title: '旧标题',
        render_mode: 'dom',
        modal_summary: '',
        screen_summary: '新摘要；DOM节点',
        visible_actions: [],
        state_snapshot: { old_key: 'stale' },
        has_large_canvas: false,
        truncated: false,
      },
      fallbackTitle: '兜底',
    })
    expect(composed.summary).toBe('新摘要；DOM节点')
    expect(composed.stateSnapshot).toEqual({ tab: 'new' })
    const cleared = composeMiniAppCompanionContextParts({
      declarative: null,
      probeSnapshot: {
        route: '/r',
        title: 'DOM标题',
        render_mode: 'dom',
        modal_summary: '',
        screen_summary: 'DOM节点',
        visible_actions: [],
        state_snapshot: { stale_key: 'never' },
        has_large_canvas: false,
        truncated: false,
      },
      fallbackTitle: '兜底',
    })
    expect(cleared.stateSnapshot).toEqual({})
  })

  it('desktop bridge script injects window.mp.companion and enforces strict_isolated block', async () => {
    const runBridge = (privacyTier: 'standard' | 'strict_isolated') => {
      const posted: Array<Record<string, unknown>> = []
      const listeners = new Map<string, Array<(e: unknown) => void>>()
      const parentWin = {
        postMessage: (msg: Record<string, unknown>) => { posted.push(msg) },
      }
      const winObj: Record<string, unknown> = {
        location: { protocol: 'http:' },
        parent: parentWin,
        innerWidth: 390,
        innerHeight: 844,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        addEventListener: (name: string, fn: (e: unknown) => void) => {
          const list = listeners.get(name) ?? []
          list.push(fn)
          listeners.set(name, list)
        },
        removeEventListener: () => {},
        webkit: {},
      }
      winObj.window = winObj
      const ctx = {
        window: winObj,
        document: {
          documentElement: { clientWidth: 390, clientHeight: 844, getAttribute: () => '', setAttribute: () => {}, style: { setProperty: () => {} } },
          body: { nodeType: 1, tagName: 'BODY', children: [], getAttribute: () => null, hasAttribute: () => false },
          title: 'Mini',
          addEventListener: () => {},
          querySelector: () => null,
          querySelectorAll: () => [],
        },
        location: { protocol: 'http:', pathname: '/p', hash: '' },
        navigator: { userAgent: 'test' },
        performance: { now: () => 0 },
        setTimeout,
        clearTimeout,
        console,
      }
      const script = buildDesktopBridgeScript('sess-1', {}, undefined, { privacyTier })
      vm.runInNewContext(script, ctx)
      return { win: winObj, posted, listeners, parentWin }
    }

    const std = runBridge('standard')
    const stdMp = std.win.mp as { companion: { setState: (p: unknown) => Promise<{ ok: boolean }>; clearState: () => Promise<{ ok: boolean }> } }
    expect(await stdMp.companion.setState({ view: '首页', summary: '概览', state: { count: 3, ' tab ': 'week', token: 'hide' } })).toEqual({ ok: true })
    const setMsg = std.posted.find((m) => m.__arkme_miniapp_companion__ === true && m.method === 'mp.companion.setState')
    expect(setMsg).toBeDefined()
    expect((setMsg?.params as { state?: Record<string, string> })?.state).toEqual({ count: '3', tab: 'week' })
    const msgListeners = std.listeners.get('message') ?? []
    for (const fn of msgListeners) {
      fn({
        source: std.parentWin,
        data: {
          __arkme_miniapp_companion_probe__: true,
          sessionId: 'sess-1',
          protocolVersion: COMPANION_DOM_PROBE_PROTOCOL_VERSION,
          requestId: 7,
          docGen: 2,
        },
      })
    }
    const probeRes = std.posted.find((m) => m.__arkme_miniapp_companion_probe_result__ === true)
    expect(probeRes?.requestId).toBe(7)
    expect(probeRes?.docGen).toBe(2)
    expect(probeRes?.blocked).toBeUndefined()
    expect(await stdMp.companion.clearState()).toEqual({ ok: true })
    expect(std.posted.some((m) => m.__arkme_miniapp_companion__ === true && m.method === 'mp.companion.clearState')).toBe(true)

    const strict = runBridge('strict_isolated')
    const strictMp = strict.win.mp as { companion: { setState: (p: unknown) => Promise<{ ok: boolean; reason?: string }>; clearState: () => Promise<{ ok: boolean; reason?: string }> } }
    expect(await strictMp.companion.setState({ view: '钉钉', summary: '秘密' })).toEqual({ ok: false, reason: 'strict_isolated' })
    expect(await strictMp.companion.clearState()).toEqual({ ok: false, reason: 'strict_isolated' })
    expect(strict.win.__jotmoCompanionState).toBeUndefined()
    expect(strict.posted.some((m) => m.__arkme_miniapp_companion__ === true)).toBe(false)
    for (const fn of strict.listeners.get('message') ?? []) {
      fn({
        source: strict.parentWin,
        data: {
          __arkme_miniapp_companion_probe__: true,
          sessionId: 'sess-1',
          protocolVersion: COMPANION_DOM_PROBE_PROTOCOL_VERSION,
          requestId: 9,
          docGen: 1,
        },
      })
    }
    const strictProbe = strict.posted.find((m) => m.__arkme_miniapp_companion_probe_result__ === true)
    expect(strictProbe?.blocked).toBe(true)
    expect(strictProbe?.snapshot).toBeNull()
  })

  it('extends buildDesktopCompanionScreenContext with all 14 wire fields', () => {
    const out = buildDesktopCompanionScreenContext({
      surface: 'miniapp',
      webMode: false,
      targetId: 'mp-1',
      targetName: '统计',
      pageId: 'desktop:miniapp:mp-1:home',
      route: '/stats#week',
      title: '周报',
      renderMode: 'hybrid',
      summary: '本周完成 5 项',
      modalSummary: '筛选弹窗',
      visibleActions: ['刷新', '导出'],
      stateSnapshot: { tab: 'week' },
      semanticCardHint: '图表页',
      recentSignals: ['操作 tab.switch'],
      isPuzzle: true,
    })
    expect(out).toMatchObject({
      domain: 'desktop',
      target_id: 'mp-1',
      target_name: '统计',
      page_id: 'desktop:miniapp:mp-1:home',
      route: '/stats#week',
      title: '周报',
      render_mode: 'hybrid',
      screen_summary: '本周完成 5 项',
      modal_summary: '筛选弹窗',
      visible_actions: ['刷新', '导出'],
      state_snapshot: { tab: 'week' },
      semantic_card_hint: '图表页',
      recent_signals: ['操作 tab.switch'],
      is_puzzle: true,
    })
  })
})
