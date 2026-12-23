import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  ArkmeArkoSurface, arkoHistoryHasTerminalRun,
  arkoRunActivityLabel, latestActiveRun, mergeCachedMessages, mergeHistory, shouldShowArkoThinking,
} from '../src/client/ArkmeArkoSurface.js'
import type { ArkmeArkoHistoryItem } from '../src/types.js'

function historyItem(overrides: Partial<ArkmeArkoHistoryItem>): ArkmeArkoHistoryItem {
  return {
    messageId: 1,
    sessionId: 88,
    role: 'assistant',
    text: '',
    reasoning: '',
    createdAtMillis: 1_786_000_000_000,
    status: 2,
    createdRecordUids: [],
    ...overrides,
  }
}

describe('Arko surface', () => {
  it('keeps the header draggable and exposes shared history tools while leaving model selection in the composer', () => {
    const dom = new JSDOM(renderToStaticMarkup(<ArkmeArkoSurface />))
    try {
      const header = dom.window.document.querySelector('header')!
      expect(header.getAttribute('data-arkme-window-drag-region')).toBe('conversation')
      expect(header.querySelector('[data-arkme-arko-header-name]')?.textContent).toBe('Arko')
      expect(header.querySelector('[data-arkme-arko-header-hint]')?.textContent).toBe('内容由 AI 生成，仅供参考')
      expect(header.querySelectorAll('[role="tablist"] [role="tab"]')).toHaveLength(0)
      expect(header.querySelector('[aria-label="按日期查看 Arko 对话"]')).not.toBeNull()
      expect(header.querySelector('[aria-label="搜索 Arko 对话"]')).not.toBeNull()
      expect(header.querySelector('[aria-label="更多 Arko 操作"]')).not.toBeNull()
      expect(dom.window.document.querySelector('footer [data-arkme-arko-execution-pill="auto"]')).not.toBeNull()
      expect(dom.window.document.querySelector('footer [data-arkme-arko-thinking-pill="auto"]')).not.toBeNull()
      expect(dom.window.document.querySelector('footer button[aria-label="选择模型"]')).not.toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('renders an Arko chat panel with loading and send controls', () => {
    const markup = renderToStaticMarkup(<ArkmeArkoSurface />)

    expect(markup).toContain('Arko')
    expect(markup).toContain('正在恢复会话')
    expect(markup).toContain('data-arkme-composer-editor-box')
    expect(markup).toContain('aria-label="选择表情"')
    const dom = new JSDOM(markup)
    try {
      expect(dom.window.document.querySelector('[data-arkme-arko-header-name]')?.textContent).toBe('Arko')
    } finally {
      dom.window.close()
    }
    expect(markup).toContain('内容由 AI 生成，仅供参考')
    expect(markup).not.toContain('data-arkme-topic-tag="Agent"')
    expect(markup).not.toContain('aria-label="Arko 操作"')
    expect(markup).toContain('选择模型')
    expect(markup).toContain('更多 Arko 操作')
    expect(markup).not.toContain('aria-label="AI"')
    expect(markup).not.toContain('DeepSeek-R1满血版')
    expect(markup).not.toContain('状态同步失败')
    expect(markup).not.toContain('正在重试')
  })

  it('maps authoritative run states to the client-facing interaction labels', () => {
    expect(arkoRunActivityLabel('queued')).toBe('正在思考')
    expect(arkoRunActivityLabel('running')).toBe('正在处理')
    expect(arkoRunActivityLabel('waiting_tool')).toBe('等待客户端操作')
    expect(arkoRunActivityLabel('waiting_user')).toBe('等待你的补充')
    expect(arkoRunActivityLabel('completed')).toBe('已完成')
  })

  it('shows thinking only for an active message or real reasoning content', () => {
    expect(shouldShowArkoThinking('sending')).toBe(true)
    expect(shouldShowArkoThinking('done')).toBe(false)
    expect(shouldShowArkoThinking('done', '')).toBe(false)
    expect(shouldShowArkoThinking('done', '正在读取资料')).toBe(true)
  })

  it('uses matching terminal history as a silent fallback for status polling failures', () => {
    expect(arkoHistoryHasTerminalRun([
      historyItem({ messageId: 302, sessionId: 88, runUid: 'run-1', runStatus: 'completed', text: '最终回答' }),
    ], 88, 302, 'run-1')).toBe(true)
    expect(arkoHistoryHasTerminalRun([
      historyItem({ messageId: 302, sessionId: 88, runUid: 'run-1', runStatus: 'running', text: '正在处理' }),
    ], 88, 302, 'run-1')).toBe(false)
    expect(arkoHistoryHasTerminalRun([
      historyItem({ messageId: 302, sessionId: 77, runUid: 'run-1', runStatus: 'completed', text: '其他会话' }),
      historyItem({ messageId: 303, sessionId: 88, runUid: 'run-2', runStatus: 'completed', text: '其他任务' }),
    ], 88, 302, 'run-1')).toBe(false)
  })

  it('restores only the newest active run from the current session', () => {
    const items = [
      historyItem({ messageId: 401, sessionId: 77, runUid: 'old-session', runStatus: 'running', createdAtMillis: 3000 }),
      historyItem({ messageId: 302, sessionId: 88, runUid: 'current-new', runStatus: 'queued', createdAtMillis: 2000 }),
      historyItem({ messageId: 301, sessionId: 88, runUid: 'current-old', runStatus: 'running', createdAtMillis: 1000 }),
    ]

    expect(latestActiveRun(items, 88)).toEqual({
      sessionId: 88,
      assistantMsgId: 302,
      runUid: 'current-new',
    })
  })

  it('orders same-second history by message id so the question precedes the answer', () => {
    const sameSecond = 1_786_000_000_000
    const messages = mergeHistory([], [
      historyItem({ messageId: 102, role: 'assistant', text: '回答', createdAtMillis: sameSecond, status: 1 }),
      historyItem({ messageId: 101, role: 'user', text: '问题', createdAtMillis: sameSecond, status: 1 }),
    ])

    expect(messages.map(message => message.messageId)).toEqual([101, 102])
  })

  it('preserves restored pending local bubbles when disk timeline cache hydrates afterwards', () => {
    const merged = mergeCachedMessages(
      [
        { id: 'local-user-1', sessionId: 88, role: 'user', text: '带图消息', status: 'done', createdAtMillis: 2_000 },
        { id: 'local-assistant-1', sessionId: 88, role: 'assistant', text: '', status: 'error', createdAtMillis: 2_001 },
      ],
      [
        { id: 'history:10', messageId: 10, sessionId: 88, role: 'user', text: '旧消息', status: 'done', createdAtMillis: 1_000 },
        { id: 'history:11', messageId: 11, sessionId: 88, role: 'assistant', text: '旧回复', status: 'done', createdAtMillis: 1_001 },
      ],
    )

    expect(merged.map(item => item.id)).toEqual([
      'history:10',
      'history:11',
      'local-user-1',
      'local-assistant-1',
    ])
  })
})
