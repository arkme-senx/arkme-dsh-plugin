// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ArkoDelegatedHandoffCardView } from '../../src/client/ArkmeArkoWorkroomUI.js'
import {
  buildWorkroomOriginDeepLink,
  enhanceHarnessOriginLinks,
  parseWorkroomDelegatedPromptHeader,
  parseWorkroomOriginDeepLink,
} from '../../src/client/workroom-origin-link.js'

describe('workroom delegation origin hyperlinks', () => {
  it('parses canonical markdown deep links, follow-ups, legacy headers, and rejects non-arkme URLs', () => {
    const canonical = [
      '来自 [Arko 主对话](arkme://workroom-origin?surface=arko_main&session_id=18968&message_id=82048&run_uid=run-xyz) 的委托任务：修改11万行小程序',
      '',
      '背景摘要：用户在主对话请求改造',
    ].join('\n')
    const parsed = parseWorkroomDelegatedPromptHeader(canonical)
    expect(parsed).toEqual({
      origin: {
        surface: 'arko_main',
        label: 'Arko 主对话',
        sessionId: 18968,
        messageId: 82048,
        runUid: 'run-xyz',
      },
      kind: 'task',
      title: '修改11万行小程序',
      remainingBody: '背景摘要：用户在主对话请求改造',
    })

    const followUp = parseWorkroomDelegatedPromptHeader(
      '来自 [Arko 主对话](arkme://workroom-origin?surface=arko_main&session_id=18968&message_id=82099) 的补充指令：\n\n顺便优化深色主题',
    )
    expect(followUp?.kind).toBe('follow_up')
    expect(followUp?.origin.messageId).toBe(82099)
    expect(followUp?.remainingBody).toBe('顺便优化深色主题')

    const legacy = parseWorkroomDelegatedPromptHeader(
      '[来自手机主对话 Arko 的委托任务：ID11双桌面联动验收]\n\n任务指令：\npwd',
    )
    expect(legacy).toEqual({
      origin: { surface: 'arko_main', label: '手机主对话 Arko' },
      kind: 'task',
      title: 'ID11双桌面联动验收',
      remainingBody: '任务指令：\npwd',
    })

    expect(parseWorkroomOriginDeepLink('https://evil.example/workroom-origin')).toBeUndefined()
    expect(parseWorkroomDelegatedPromptHeader('普通用户输入')).toBeUndefined()
    expect(buildWorkroomOriginDeepLink({ surface: 'arko_main', label: 'Arko 主对话', sessionId: 18968, messageId: 82048 }))
      .toBe('arkme://workroom-origin?surface=arko_main&session_id=18968&message_id=82048')
  })

  it('upgrades plain-text delegation headers in embedded DSH document and routes clicks back to origin', () => {
    const onOpenOrigin = vi.fn()
    document.body.innerHTML = '<div class="user-msg">[来自手机主对话 Arko 的委托任务：ID11双桌面联动验收]\n\n任务指令：pwd</div>'
    const stop = enhanceHarnessOriginLinks(document, onOpenOrigin)
    try {
      const link = document.querySelector<HTMLAnchorElement>('a[data-arkme-origin-link="true"]')
      expect(link).not.toBeNull()
      expect(link?.textContent).toBe('手机主对话 Arko ↗')
      link?.click()
      expect(onOpenOrigin).toHaveBeenCalledTimes(1)
      expect(onOpenOrigin).toHaveBeenCalledWith({ surface: 'arko_main', label: '手机主对话 Arko' })
    } finally {
      stop()
      document.body.innerHTML = ''
    }
  })

  it('renders clickable origin backlink on ArkoDelegatedHandoffCardView', () => {
    const onOpenOrigin = vi.fn()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(
          <ArkoDelegatedHandoffCardView
            meta={{
              handoffBrief: '背景：用户要求核对目录',
              instruction: '请检查目录结构',
              origin: { surface: 'arko_main', label: 'Arko 主对话', sessionId: 18968, messageId: 82048, runUid: 'run-1' },
            }}
            onOpenOrigin={onOpenOrigin}
          />,
        )
      })
      const btn = host.querySelector<HTMLButtonElement>('[data-arkme-delegated-origin-link="true"]')
      expect(btn).not.toBeNull()
      expect(btn?.textContent).toContain('Arko 主对话 ↗')
      expect(btn?.textContent).toContain('查看原消息')
      act(() => { btn?.click() })
      expect(onOpenOrigin).toHaveBeenCalledWith({
        surface: 'arko_main',
        label: 'Arko 主对话',
        sessionId: 18968,
        messageId: 82048,
        runUid: 'run-1',
      })
    } finally {
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
