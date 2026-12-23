// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildMiniAppPageDeepLink,
  parseMiniAppPageDeepLink,
} from '../../src/miniapp-deeplink.js'
import { buildMiniAppWindowKey } from '../../src/client/miniapp-window.js'
import { ArkmeLinkText } from '../../src/client/ArkmeLinkText.js'
import { ArkmeMarkdownBody } from '../../src/client/ArkmeMarkdownBody.js'
import { ArkmeMiniAppPlayerHost } from '../../src/client/ArkmeMiniAppPlayerHost.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import {
  enhanceHarnessMiniAppLinks,
  miniAppDeepLinkDisplayLabel,
} from '../../src/client/miniapp-deeplink-open.js'
import {
  TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
  TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
} from '../../src/client/team-ai-miniapp-config.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

const mountedRoots: Array<{ root: Root; container: HTMLElement }> = []

function renderElement(element: ReactElement): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(element)
  })
  mountedRoots.push({ root, container })
  return container
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop()!
    act(() => {
      entry.root.unmount()
    })
    entry.container.remove()
  }
  arkmeUi.dismissMiniAppLaunch()
  vi.restoreAllMocks()
})

function mockAuth(environment: 'prod' | 'test', userId = 11) {
  vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
    auth: {
      status: 'authenticated',
      environment,
      userId,
      nickname: 'Tison',
      sessionId: 'sess-1',
    },
  } as unknown as ReturnType<typeof arkmeAuthStore.getSnapshot>)
}

describe('parseMiniAppPageDeepLink & buildMiniAppPageDeepLink', () => {
  it('parses canonical /app/miniapp/<id>?page=... and strips reserved/team_id keys', () => {
    const url = buildMiniAppPageDeepLink({
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      page: 'task',
      teamId: 2,
      params: {
        ticket_uid: 'tk_a06beb89310c4ed7',
        user_id: 11,
        task_id: '247f7fb5f46ccf0715f196ee9effa747',
      },
    })
    expect(url).toContain(`/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}`)

    const intent = parseMiniAppPageDeepLink(
      `${url}&launch_source=evil&notification_uid=n1&token=secret123`,
      { accountKey: 'prod:11' },
    )
    expect(intent).toBeDefined()
    expect(intent?.kind).toBe('direct_miniapp')
    expect(intent?.extensionId).toBe(TEAM_AI_MINIAPP_PROD_EXTENSION_ID)
    expect(intent?.page).toBe('task')
    expect(intent?.launchSource).toBe('miniapp_deeplink')
    expect(intent?.launchTeamHint).toEqual({ teamId: 2, expectedEnvironment: 'prod' })
    expect(intent?.launchParams).toEqual({
      page: 'task',
      ticket_uid: 'tk_a06beb89310c4ed7',
      user_id: '11',
      task_id: '247f7fb5f46ccf0715f196ee9effa747',
    })
    expect(intent?.launchParams).not.toHaveProperty('team_id')
    expect(intent?.launchParams).not.toHaveProperty('launch_source')
    expect(intent?.launchParams).not.toHaveProperty('notification_uid')
    expect(intent?.launchParams).not.toHaveProperty('token')
  })

  it('parses legacy /team/ai-activity deep links and normalizes tab=activity -> realtime', () => {
    const legacy = 'https://app.jotmo.cc/team/ai-activity?team_id=2&ticket_uid=tk_123&user_id=11&task_id=abc123&tab=activity'
    const intent = parseMiniAppPageDeepLink(legacy, { accountKey: 'prod:11' })
    expect(intent).toBeDefined()
    expect(intent?.kind).toBe('team_ai_alias')
    expect(intent?.extensionId).toBe(TEAM_AI_MINIAPP_PROD_EXTENSION_ID)
    expect(intent?.launchSource).toBe('team_ai_deeplink')
    expect(intent?.launchTeamHint).toEqual({ teamId: 2, expectedEnvironment: 'prod' })
    expect(intent?.launchParams).toEqual({
      ticket_uid: 'tk_123',
      user_id: '11',
      task_id: 'abc123',
      tab: 'realtime',
    })
    expect(intent?.fallbackWebUrl).toContain('https://app.jiwo.cc/team/ai-activity')
    expect(miniAppDeepLinkDisplayLabel(intent!)).toBe('团队 AI 作战看板 · 任务实况')
  })

  it('excludes team invite links and normalizes camelCase Team AI params while rejecting conflicts and invalid user_id', () => {
    // Team invite acceptance stays on Web (Official Team AI MiniApp v1.3.3 has no invite flow).
    expect(parseMiniAppPageDeepLink('https://app.jotmo.cc/team/ai-activity?invite=INV123', { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink('https://app.jotmo.cc/team/ai-activity?invite_code=INV123', { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink('https://app.jotmo.cc/team/ai-activity?inviteCode=INV123', { accountKey: 'prod:11' })).toBeUndefined()
    expect(
      parseMiniAppPageDeepLink(
        `https://app.jiwo.cc/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}?invite=INV123`,
        { accountKey: 'prod:11' },
      ),
    ).toBeUndefined()

    const camel = parseMiniAppPageDeepLink(
      'https://app.jotmo.cc/team/ai-activity?teamId=2&ticketUid=tk_camel&taskId=task_9&turnId=turn_3&userId=11',
      { accountKey: 'prod:11' },
    )
    expect(camel?.launchTeamHint).toEqual({ teamId: 2, expectedEnvironment: 'prod' })
    expect(camel?.launchParams).toEqual({
      ticket_uid: 'tk_camel',
      task_id: 'task_9',
      turn_id: 'turn_3',
      user_id: '11',
    })

    // Conflicting alias keys or non-numeric user_id on Team AI links must be rejected.
    expect(
      parseMiniAppPageDeepLink(
        'https://app.jotmo.cc/team/ai-activity?team_id=2&ticket_uid=tk_a&ticketUid=tk_b',
        { accountKey: 'prod:11' },
      ),
    ).toBeUndefined()
    expect(
      parseMiniAppPageDeepLink(
        'https://app.jotmo.cc/team/ai-activity?team_id=2&user_id=not_a_number',
        { accountKey: 'prod:11' },
      ),
    ).toBeUndefined()
  })

  it('rejects duplicate keys, case-folded collisions, traversal, proto pollution, oversize values, and cross-env links', () => {
    const base = `https://app.jiwo.cc/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}`
    expect(parseMiniAppPageDeepLink(`${base}?page=task&page=member`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`${base}?page=task&PAGE=member`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`${base}?page=../secret`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`${base}?ticket_uid=%2e%2e%2fetc`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`${base}?__proto__=polluted`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`${base}?ticket_uid=${'a'.repeat(300)}`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`https://evil.example.com/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}`, { accountKey: 'prod:11' })).toBeUndefined()
    // Cross-env isolation: test host or test extension ID must not open under prod account.
    expect(parseMiniAppPageDeepLink(`https://jotmo-app.senguo.me/app/miniapp/${TEAM_AI_MINIAPP_TEST_EXTENSION_ID}?page=task`, { accountKey: 'prod:11' })).toBeUndefined()
    expect(parseMiniAppPageDeepLink(`https://app.jiwo.cc/app/miniapp/${TEAM_AI_MINIAPP_TEST_EXTENSION_ID}?page=task`, { accountKey: 'prod:11' })).toBeUndefined()
    // Conflicting team_id vs team_ref rejected.
    expect(parseMiniAppPageDeepLink(`${base}?team_id=2&team_ref=9`, { accountKey: 'prod:11' })).toBeUndefined()
  })

  it('supports jotmo:// and arkme-miniapp:// adapters', () => {
    const jotmo = parseMiniAppPageDeepLink(
      `jotmo://action?type=openMiniApp&extension_id=${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}&page=alerts&team_ref=2`,
      { accountKey: 'prod:11' },
    )
    expect(jotmo?.page).toBe('alerts')
    expect(jotmo?.launchTeamHint).toEqual({ teamId: 2, expectedEnvironment: 'prod' })

    const custom = parseMiniAppPageDeepLink(
      `arkme-miniapp://open/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}?page=member&user_id=11`,
      { accountKey: 'prod:11' },
    )
    expect(custom?.page).toBe('member')
    expect(custom?.launchParams.user_id).toBe('11')
  })
})

describe('buildMiniAppWindowKey cross-team isolation', () => {
  it('separates window keys for different launchTeamHint targets even when team_id is stripped from launchParams', () => {
    const k1 = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { page: 'dashboard' },
      launchTeamHint: { teamId: 2 },
    })
    const k2 = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { page: 'dashboard' },
      launchTeamHint: { teamId: 9 },
    })
    expect(k1).not.toBe(k2)
  })

  it('converges legacy numeric team_id windowKey onto canonical team_jotmo_id once Host resolves team_jotmo_id', () => {
    const legacyResolved = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { ticket_uid: 'tk_n683', team_jotmo_id: 'arkme_cn' },
      launchTeamHint: { teamId: 2, expectedEnvironment: 'prod' },
    })
    const canonicalHandle = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { ticket_uid: 'tk_n683', team_jotmo_id: 'arkme_cn' },
      launchTeamHint: { teamJotmoId: 'arkme_cn', expectedEnvironment: 'prod' },
    })
    const otherTeam = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { ticket_uid: 'tk_n683', team_jotmo_id: 'senguoyun' },
      launchTeamHint: { teamId: 1, expectedEnvironment: 'prod' },
    })
    expect(legacyResolved).toBe(canonicalHandle)
    expect(legacyResolved).not.toBe(otherTeam)
  })
})

describe('Desktop conversation UI click interception', () => {
  it('does NOT swallow clicks when no ArkmeMiniAppPlayerHost is mounted, and respects selecting mode & React stopPropagation', () => {
    mockAuth('prod', 11)
    const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
    const url = 'https://app.jotmo.cc/team/ai-activity?team_id=2&ticket_uid=tk_n683&user_id=11&task_id=deadbeef'

    // 1. Detached non-opener window (no ArkmeMiniAppPlayerHost mounted): click must fall through untouched.
    expect(arkmeUi.hasMiniAppHost()).toBe(false)
    const noHostContainer = renderElement(<ArkmeLinkText text={`查看：${url}`} />)
    const noHostAnchor = noHostContainer.querySelector('a')!
    const noHostEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    act(() => {
      noHostAnchor.dispatchEvent(noHostEvt)
    })
    expect(noHostEvt.defaultPrevented).toBe(false)
    expect(openSpy).not.toHaveBeenCalled()

    // 2. Mount real ArkmeMiniAppPlayerHost -> registers host; selecting mode must NOT intercept; normal click stops React parent propagation.
    let parentBubbled = false
    const withHostContainer = renderElement(
      <div onClick={() => { parentBubbled = true }}>
        <ArkmeMiniAppPlayerHost />
        <div data-testid="normal"><ArkmeLinkText text={`查看：${url}`} /></div>
        <div data-arkme-message-selecting="true" data-testid="selecting"><ArkmeLinkText text={`查看：${url}`} /></div>
      </div>,
    )
    expect(arkmeUi.hasMiniAppHost()).toBe(true)

    const selectingAnchor = withHostContainer.querySelector('[data-testid="selecting"] a')!
    const selectingEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    act(() => {
      selectingAnchor.dispatchEvent(selectingEvt)
    })
    expect(selectingEvt.defaultPrevented).toBe(false)
    expect(openSpy).not.toHaveBeenCalled()

    parentBubbled = false
    const normalAnchor = withHostContainer.querySelector('[data-testid="normal"] a')!
    const normalEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    act(() => {
      normalAnchor.dispatchEvent(normalEvt)
    })
    expect(normalEvt.defaultPrevented).toBe(true)
    expect(parentBubbled).toBe(false)
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('reactively enables interception in ArkmeLinkText once auth hydrates after first paint', () => {
    const unregisterHost = arkmeUi.registerMiniAppHost()
    try {
      arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      const url = 'https://app.jotmo.cc/team/ai-activity?team_id=2&ticket_uid=tk_hydrated'
      const container = renderElement(<ArkmeLinkText text={`进展：${url}`} />)
      const anchor = container.querySelector('a')!
      expect(anchor.getAttribute('data-arkme-miniapp-deeplink')).toBeNull()

      // Auth finishes hydrating after first paint (e.g. cached timeline startup).
      act(() => {
        arkmeAuthStore.setAuth({
          status: 'authenticated',
          environment: 'prod',
          userId: 11,
          nickname: 'Tison',
        } as never)
      })
      const hydratedAnchor = container.querySelector('a')!
      expect(hydratedAnchor.getAttribute('data-arkme-miniapp-deeplink')).toBe(TEAM_AI_MINIAPP_PROD_EXTENSION_ID)
      const evt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      act(() => {
        hydratedAnchor.dispatchEvent(evt)
      })
      expect(evt.defaultPrevented).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(1)
    } finally {
      unregisterHost()
      arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
    }
  })

  it('intercepts plain clicks in ArkmeLinkText (Bot chat) and preserves Cmd+click', () => {
    mockAuth('prod', 11)
    const unregisterHost = arkmeUi.registerMiniAppHost()
    try {
      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      const url = 'https://app.jotmo.cc/team/ai-activity?team_id=2&ticket_uid=tk_n683&user_id=11&task_id=deadbeef'
      const container = renderElement(<ArkmeLinkText text={`查看实时作战进展：${url}`} />)
      const anchor = container.querySelector('a')!
      expect(anchor).not.toBeNull()
      expect(anchor.getAttribute('data-arkme-miniapp-deeplink')).toBe(TEAM_AI_MINIAPP_PROD_EXTENSION_ID)
      expect(anchor.textContent).toContain('团队 AI 作战看板 · 任务实况')

      // Cmd+click preserves default external open behavior.
      const metaEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: true })
      act(() => {
        anchor.dispatchEvent(metaEvt)
      })
      expect(metaEvt.defaultPrevented).toBe(false)
      expect(openSpy).not.toHaveBeenCalled()

      // Plain left click intercepts and calls arkmeUi.openMiniApp.
      const plainEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      act(() => {
        anchor.dispatchEvent(plainEvt)
      })
      expect(plainEvt.defaultPrevented).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy.mock.calls[0]?.[0]).toMatchObject({
        extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
        launchTeamHint: { teamId: 2, expectedEnvironment: 'prod' },
        launchSource: 'team_ai_deeplink',
        accountKey: 'prod:11',
        launchParams: {
          ticket_uid: 'tk_n683',
          user_id: '11',
          task_id: 'deadbeef',
        },
      })
    } finally {
      unregisterHost()
    }
  })

  it('intercepts markdown links in ArkmeMarkdownBody (Chat / Arko) and leaves normal external links untouched', () => {
    mockAuth('prod', 11)
    const unregisterHost = arkmeUi.registerMiniAppHost()
    try {
      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      const miniUrl = `https://app.jiwo.cc/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}?page=alerts&team_ref=2`
      const container = renderElement(
        <ArkmeMarkdownBody text={`点此查看 [安全告警](${miniUrl}) 或访问 [官网](https://example.com)`} />,
      )
      const anchors = container.querySelectorAll('a')
      expect(anchors.length).toBe(2)

      const miniEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      act(() => {
        anchors[0]!.dispatchEvent(miniEvt)
      })
      expect(miniEvt.defaultPrevented).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy.mock.calls[0]?.[0]).toMatchObject({
        extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
        launchTeamHint: { teamId: 2, expectedEnvironment: 'prod' },
        launchParams: { page: 'alerts' },
      })

      const extEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      act(() => {
        anchors[1]!.dispatchEvent(extEvt)
      })
      expect(extEvt.defaultPrevented).toBe(false)
      expect(openSpy).toHaveBeenCalledTimes(1)
    } finally {
      unregisterHost()
    }
  })

  it('intercepts embedded DSH harness anchor clicks via enhanceHarnessMiniAppLinks', () => {
    mockAuth('prod', 11)
    const unregisterHost = arkmeUi.registerMiniAppHost()
    const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
    const doc = document.implementation.createHTMLDocument('harness')
    const a = doc.createElement('a')
    a.setAttribute('href', `https://app.jiwo.cc/app/miniapp/${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}?page=member&team_ref=2&user_id=11`)
    a.textContent = '成员详情'
    doc.body.appendChild(a)

    const cleanupFn = enhanceHarnessMiniAppLinks(doc)
    try {
      const evt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      const notPrevented = a.dispatchEvent(evt)
      expect(notPrevented).toBe(false)
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy.mock.calls[0]?.[0]).toMatchObject({
        extensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
        launchTeamHint: { teamId: 2, expectedEnvironment: 'prod' },
        launchParams: { page: 'member', user_id: '11' },
      })
    } finally {
      cleanupFn()
      unregisterHost()
    }
  })
})
