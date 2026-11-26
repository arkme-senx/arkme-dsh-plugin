// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as clientApi from '../src/client/api.js'
import { ArkoDestinationPicker, ArkoHomeHero } from '../src/client/ArkmeArkoHomeChrome.js'
import { ArkmeDshEnginePanel } from '../src/client/ArkmeDshEnginePanel.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import { ArkmeWebRemoteSessionSurface } from '../src/client/ArkmeWebRemoteSessionSurface.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import {
  arkoDestinationKey,
  isRemoteArkoDestination,
  type ArkoHomeDestination,
} from '../src/client/arko-home-visit.js'
import { ArkoWorkroomsStore, arkoWorkroomsStore, mergeDesktopTargets } from '../src/client/arko-workrooms-store.js'
import type { DshAccountDesktopList } from '../src/dsh-remote/account-session-types.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

function renderNode(node: ReactNode): HTMLDivElement {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  const el = document.createElement('div')
  document.body.appendChild(el)
  container = el
  root = createRoot(el)
  act(() => { root!.render(node) })
  return el
}

  afterEach(() => {
  vi.restoreAllMocks()
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  container = undefined
})

describe('Phase 4 — Multi-Computer DSH Naming & Direct Selection', () => {
  it('merges remote.desktops.list including 0-session online computers with local computer pinned first', () => {
    const desktopsList: DshAccountDesktopList = {
      contractVersion: 1,
      localRuntimeRef: 'rt-local',
      localDesktopName: 'Tison的MacBook Pro',
      items: [
        {
          runtimeRef: 'rt-offline',
          desktopRef: 'd-off',
          desktopName: '家里台式机',
          runtimeName: 'default',
          presence: 'offline',
          online: false,
          local: false,
          sameDesktop: false,
          capabilities: [],
          workspaces: [],
        },
        {
          runtimeRef: 'rt-studio',
          desktopRef: 'd-studio',
          desktopName: '办公室 Mac Studio',
          runtimeName: 'default',
          presence: 'online',
          online: true,
          local: false,
          sameDesktop: false,
          capabilities: ['session.create', 'session.prompt'],
          defaultWorkspaceRef: 'ws-studio-1',
          workspaces: [{ workspaceRef: 'ws-studio-1', title: 'arkme-repo' }],
        },
        {
          runtimeRef: 'rt-local',
          desktopRef: 'd-local',
          desktopName: 'Tison的MacBook Pro',
          runtimeName: 'default',
          presence: 'online',
          online: true,
          local: true,
          sameDesktop: true,
          capabilities: ['session.create', 'session.prompt'],
          defaultWorkspaceRef: 'ws-local-1',
          workspaces: [{ workspaceRef: 'ws-local-1', title: 'workspace' }],
        },
      ],
    }

    const merged = mergeDesktopTargets(desktopsList, [], [])
    expect(merged.localDesktopName).toBe('Tison的MacBook Pro')
    expect(merged.targets.map(item => item.desktopName)).toEqual([
      'Tison的MacBook Pro',
      '办公室 Mac Studio',
      '家里台式机',
    ])
    expect(merged.targets[1]?.workspaceRef).toBe('ws-studio-1')
  })

  it('shows local computer real name + other online/offline computers and lets user select an online remote computer', () => {
    let selected: ArkoHomeDestination = 'local'
    const onChange = vi.fn((next: ArkoHomeDestination) => { selected = next })
    const onOpenRemoteDesktop = vi.fn()

    const targets = [
      {
        runtimeRef: 'rt-local',
        desktopName: 'Tison的MacBook Pro',
        local: true,
        online: true,
        workspaceRef: 'ws-local',
      },
      {
        runtimeRef: 'rt-studio',
        desktopName: '办公室 Mac Studio',
        local: false,
        online: true,
        workspaceRef: 'ws-studio',
        workspaces: [{ workspaceRef: 'ws-studio', title: 'arkme' }],
      },
      {
        runtimeRef: 'rt-home',
        desktopName: '家里 Windows',
        local: false,
        online: false,
      },
    ]

    const el = renderNode(<ArkoDestinationPicker
      destination={selected}
      localReady={true}
      localDesktopName="Tison的MacBook Pro"
      remoteDesktopTargets={targets}
      onChange={onChange}
      onOpenRemoteDesktop={onOpenRemoteDesktop}
    />)

    // Trigger displays real local computer name
    const trigger = el.querySelector<HTMLButtonElement>('[data-arkme-arko-destination="local"]')
    expect(trigger?.textContent).toContain('Tison的MacBook Pro')
    expect(trigger?.textContent).toContain('本机')

    // Open menu and verify local + online computers are listed while offline historical peers are hidden
    act(() => { trigger?.click() })
    expect(el.textContent).toContain('Tison的MacBook Pro')
    expect(el.textContent).toContain('办公室 Mac Studio')
    expect(el.textContent).not.toContain('家里 Windows')

    // Selecting an online remote computer updates destination directly (does not force-navigate away)
    const remoteOption = el.querySelector<HTMLButtonElement>('[data-arkme-arko-dest-option="remote:rt-studio"]')
    act(() => { remoteOption?.click() })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(isRemoteArkoDestination(selected)).toBe(true)
    expect(arkoDestinationKey(selected)).toBe('remote:rt-studio')
    expect(onOpenRemoteDesktop).not.toHaveBeenCalled()

    // Re-render with selected remote destination and verify trigger displays remote computer name
    const el2 = renderNode(<ArkoDestinationPicker
      destination={selected}
      localReady={true}
      localDesktopName="Tison的MacBook Pro"
      remoteDesktopTargets={targets}
      onChange={onChange}
      onOpenRemoteDesktop={onOpenRemoteDesktop}
    />)
    const remoteTrigger = el2.querySelector<HTMLButtonElement>('[data-arkme-arko-destination="remote:rt-studio"]')
    expect(remoteTrigger?.textContent).toContain('办公室 Mac Studio')
  })

  it('displays local computer name and online peer count on ArkoHomeHero', () => {
    const el = renderNode(<ArkoHomeHero
      displayName="Arko"
      accountKey="prod:11"
      localReady={true}
      localDesktopName="Tison的MacBook Pro"
      onlineRemoteCount={2}
    />)
    expect(el.textContent).toContain('Tison的MacBook Pro')
    expect(el.textContent).toContain('另有 2 台电脑在线')
  })

  it('renders Web-mode desktop download prompt in ArkmeDshEnginePanel when runtimeMode is web', () => {
    const onReturnHome = vi.fn()
    const el = renderNode(<ArkmeDshEnginePanel
      engine={{ upright: true, status: 'idle', lazy: true, runtimeMode: 'web', localDshSupported: false }}
      onStart={async () => undefined}
      onRestart={async () => undefined}
      onRepairSafeMode={async () => undefined}
      onReturnHome={onReturnHome}
    />)
    expect(el.textContent).toContain('下载即我桌面端以开启本机电脑')
    expect(el.querySelector('[data-arkme-dsh-download-desktop="true"]')?.getAttribute('href')).toBe('https://jiwo.cc/download')
  })

  it('parses top-level sessionId from remote session.create and sends initial session.prompt', async () => {
    const calls: Array<{ operation: string; params: Record<string, unknown> }> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation, params) => {
      const record = (params ?? {}) as Record<string, unknown>
      calls.push({ operation, params: record })
      if (operation === 'remote.session.command' && record.operation === 'session.create') {
        return { sessionId: 'remote-created-session' }
      }
      if (operation === 'remote.session.command' && record.operation === 'session.prompt') {
        return { accepted: true }
      }
      return {}
    })

    const store = new ArkoWorkroomsStore()
    const created = await store.createAndPromptRemoteSession({
      runtimeRef: 'rt-studio',
      desktopName: '办公室 Mac Studio',
      workspaceRef: 'ws-studio-1',
      text: '帮我跑一下集成测试',
    })

    expect(created).toEqual({
      runtimeRef: 'rt-studio',
      sessionRef: 'remote-created-session',
    })
    expect(calls.map(item => `${item.operation}:${String(item.params.operation ?? '')}`)).toEqual([
      'remote.session.command:session.create',
      'remote.session.command:session.prompt',
    ])
    expect(calls[1]?.params.sessionRef).toBe('remote-created-session')
    expect((calls[1]?.params.body as { content?: { text?: string } })?.content?.text).toBe('帮我跑一下集成测试')
  })

  it('renders and prompts a remote computer session via ArkmeWebRemoteSessionSurface without local DSH iframe', async () => {
    const calls: Array<{ operation: string; params: Record<string, unknown> }> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation, params) => {
      const record = (params ?? {}) as Record<string, unknown>
      calls.push({ operation, params: record })
      if (operation === 'remote.session.read') {
        return {
          online: true,
          complete: true,
          nodes: [
            {
              node_ref: 'n1',
              kind: 'user',
              ordinal: 1,
              anchor_seq: 1,
              time: 1000,
              source_seq_start: 1,
              source_seq_end: 1,
              data: { text: '检查构建状态' },
              presentation: { version: 1, format: 'message', tone: 'neutral' },
            },
            {
              node_ref: 'n2',
              kind: 'assistant',
              ordinal: 2,
              anchor_seq: 2,
              time: 1001,
              source_seq_start: 2,
              source_seq_end: 2,
              data: { text: '全部 150 项测试通过' },
              presentation: { version: 1, format: 'message', tone: 'neutral' },
            },
          ],
        }
      }
      return { ok: true }
    })

    const el = renderNode(<ArkmeWebRemoteSessionSurface
      runtimeRef="rt-studio"
      sessionRef="sess-99"
    />)
    await act(async () => { await Promise.resolve() })

    expect(el.textContent).toContain('检查构建状态')
    expect(el.textContent).toContain('全部 150 项测试通过')
    expect(el.querySelector('iframe')).toBeNull()

    const textarea = el.querySelector<HTMLTextAreaElement>('[data-arkme-web-remote-input="true"]')!
    const sendBtn = el.querySelector<HTMLButtonElement>('[data-arkme-web-remote-send="true"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '继续打包发版')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { sendBtn.click() })
    await act(async () => { await Promise.resolve() })

    const promptCall = calls.find(item => item.operation === 'remote.session.command' && item.params.operation === 'session.prompt')
    expect(promptCall?.params.runtimeRef).toBe('rt-studio')
    expect(promptCall?.params.sessionRef).toBe('sess-99')
    expect((promptCall?.params.body as { content?: { text?: string } })?.content?.text).toBe('继续打包发版')
  })

  it('keeps remote composer enabled when local history reports online:false for an online computer and supports older pagination (R2-F1, R2-F5)', async () => {
    const readCalls: Array<Record<string, unknown>> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation, params) => {
      const record = (params ?? {}) as Record<string, unknown>
      if (operation === 'remote.desktops.list') {
        return {
          contractVersion: 1,
          items: [{
            runtimeRef: 'rt-studio',
            desktopRef: 'd-studio',
            desktopName: '办公室 Mac Studio',
            runtimeName: 'default',
            presence: 'online',
            online: true,
            local: false,
            sameDesktop: false,
            capabilities: ['session.create', 'session.prompt'],
            workspaces: [],
          }],
        }
      }
      if (operation === 'remote.sessions.list') return { sessions: [] }
      if (operation === 'arko.conversations.list') return { items: [], hasMore: false, summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, activeCount: 0, totalCount: 0 } }
      if (operation === 'remote.session.read') {
        readCalls.push(record)
        if (record.cursor) {
          return {
            local: true,
            online: false,
            complete: true,
            nodes: [{
              node_ref: 'n-old',
              kind: 'user',
              ordinal: 1,
              anchor_seq: 1,
              time: 500,
              source_seq_start: 1,
              source_seq_end: 1,
              data: { text: '更早一页的任务记录' },
              presentation: { version: 1, format: 'message', tone: 'neutral' },
            }],
          }
        }
        return {
          local: true,
          online: false,
          complete: false,
          nextCursor: { source: 'local', before: 10 },
          nodes: [{
            node_ref: 'n-latest',
            kind: 'assistant',
            ordinal: 1,
            anchor_seq: 10,
            time: 1000,
            source_seq_start: 10,
            source_seq_end: 10,
            data: { text: '最新一页的结果' },
            presentation: { version: 1, format: 'message', tone: 'neutral' },
          }],
        }
      }
      return { ok: true }
    })

    await arkoWorkroomsStore.refresh('prod:77', { silent: true })
    const el = renderNode(<ArkmeWebRemoteSessionSurface
      runtimeRef="rt-studio"
      sessionRef="sess-paged"
      accountScope="prod:77"
    />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    // Composer stays enabled even though history.local returned online:false
    const textarea = el.querySelector<HTMLTextAreaElement>('[data-arkme-web-remote-input="true"]')!
    expect(textarea.disabled).toBe(false)
    expect(el.textContent).toContain('最新一页的结果')

    // Click "加载更早记录" to load previous page using nextCursor
    const loadOlderBtn = el.querySelector<HTMLButtonElement>('[data-arkme-web-remote-load-older="true"]')!
    expect(loadOlderBtn).not.toBeNull()
    await act(async () => { loadOlderBtn.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(readCalls).toHaveLength(2)
    expect(readCalls[1]?.cursor).toEqual({ source: 'local', before: 10 })
    expect(el.textContent).toContain('更早一页的任务记录')
    expect(el.textContent).toContain('最新一页的结果')
    expect(el.querySelector('[data-arkme-web-remote-load-older="true"]')).toBeNull()
  })

  it('displays online desktop device count badge on cloud destination trigger and invokes onOpenMenu for live refresh', () => {
    const onOpenMenu = vi.fn()
    const el = renderNode(<ArkoDestinationPicker
      destination="cloud"
      localReady={true}
      localDesktopName="Tison的MacBook Pro"
      remoteDesktopTargets={[
        { runtimeRef: 'rt-local', desktopName: 'Tison的MacBook Pro', local: true, online: true },
        { runtimeRef: 'rt-studio', desktopName: '办公室 Mac Studio', local: false, online: true },
      ]}
      onChange={vi.fn()}
      onOpenMenu={onOpenMenu}
    />)

    const badge = el.querySelector('[data-arkme-arko-online-devices="2"]')
    expect(badge?.textContent).toContain('2台电脑')

    // Legacy mode with localReady=false and no online peers should NOT show "1台电脑"
    const elNotReady = renderNode(<ArkoDestinationPicker
      destination="cloud"
      localReady={false}
      remoteDesktopTargets={[]}
      onChange={vi.fn()}
    />)
    expect(elNotReady.querySelector('[data-arkme-arko-online-devices]')).toBeNull()

    const elReadyAgain = renderNode(<ArkoDestinationPicker
      destination="cloud"
      localReady={true}
      localDesktopName="Tison的MacBook Pro"
      remoteDesktopTargets={[
        { runtimeRef: 'rt-local', desktopName: 'Tison的MacBook Pro', local: true, online: true },
        { runtimeRef: 'rt-studio', desktopName: '办公室 Mac Studio', local: false, online: true },
      ]}
      onChange={vi.fn()}
      onOpenMenu={onOpenMenu}
    />)
    const trigger = elReadyAgain.querySelector<HTMLButtonElement>('[data-arkme-arko-destination="cloud"]')!
    act(() => { trigger.click() })
    expect(onOpenMenu).toHaveBeenCalledTimes(1)
    expect(elReadyAgain.textContent).toContain('办公室 Mac Studio')
    expect(elReadyAgain.textContent).toContain('Tison的MacBook Pro')
  })

  it('replies in the current branch and creates a new branch from the top conversation switcher', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 77 })
    const calls: Array<{ operation: string; params: Record<string, unknown> }> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation, params) => {
      const record = (params ?? {}) as Record<string, unknown>
      calls.push({ operation, params: record })
      if (operation === 'arko.messages') return { items: [], hasMore: false, consistency: 'live' }
      if (operation === 'arko.new-session') return { sessionId: 888, name: '' }
      if (operation === 'arko.ask') return { sessionId: 555, userMsgId: 1, assistantMsgId: 2, status: 'completed', text: '已回复', createdRecordUids: [] }
      if (operation === 'arko.conversations.list') return { items: [], hasMore: false, summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, activeCount: 0, totalCount: 0 } }
      if (operation === 'remote.desktops.list') return { contractVersion: 1, items: [] }
      if (operation === 'remote.sessions.list') return { sessions: [] }
      return {}
    })

    const el = renderNode(<ArkmeArkoThreadPane sessionId={555} title="原分支" />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(el.querySelector('[data-arkme-arko-destination]')).toBeNull()

    const textarea = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="在分支对话中回复"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '继续当前分支')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const sendBtn = el.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!
    await act(async () => { sendBtn.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(calls.some(item => item.operation === 'arko.ask' && item.params.sessionId === 555 && item.params.text === '继续当前分支')).toBe(true)
    expect(calls.some(item => item.operation === 'arko.new-session')).toBe(false)

    const trigger = el.querySelector<HTMLButtonElement>('header [data-arkme-arko-session-dropdown]')!
    expect(trigger.textContent).toContain('原分支')
    act(() => { trigger.click() })
    const newBranchOption = document.querySelector<HTMLButtonElement>('[data-arkme-switcher-new-cloud]')!
    expect(newBranchOption).not.toBeNull()
    await act(async () => { newBranchOption.click() })
    expect(calls.filter(item => item.operation === 'arko.new-session' && item.params.thread === true)).toHaveLength(1)
    expect(arkmeUi.getViewSnapshot().arkoThreadSessionId).toBe(888)
  })

  it('deduplicates stale offline runtimes while preserving distinct computers with real sessions or placeholder names', () => {
    const merged = mergeDesktopTargets({
      contractVersion: 1,
      localRuntimeRef: 'rt-local',
      localDesktopName: 'ts’s MacBook Pro',
      items: [
        { runtimeRef: 'rt-local', desktopRef: 'd-local', desktopName: 'ts’s MacBook Pro', runtimeName: 'web:1', presence: 'online', online: true, local: true, sameDesktop: true, capabilities: [], workspaces: [] },
        { runtimeRef: 'rt-air-on', desktopRef: 'd-air', desktopName: 'aits2deMacBook-Air.local', runtimeName: 'web:2', presence: 'online', online: true, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        // Same desktopRef offline duplicate -> collapsed
        { runtimeRef: 'rt-air-stale', desktopRef: 'd-air', desktopName: 'aits2deMacBook-Air.local', runtimeName: 'web:old', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        // Different desktopRef, same name, 0 sessions -> stale dev registration, collapsed
        { runtimeRef: 'rt-air-stale-empty', desktopRef: 'd-air-legacy', desktopName: 'aits2deMacBook-Air.local', runtimeName: 'web:legacy', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        // Different desktopRef, same name, HAS real synced session -> preserved!
        { runtimeRef: 'rt-air-real-peer', desktopRef: 'd-air-other', desktopName: 'aits2deMacBook-Air.local', runtimeName: 'web:peer', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        // Two offline stale registrations with same desktopName & 0 sessions -> keep 1
        { runtimeRef: 'rt-old-1', desktopRef: 'd-old-1', desktopName: 'aits3deMacBook-Air.local', runtimeName: 'web:a', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        { runtimeRef: 'rt-old-2', desktopRef: 'd-old-2', desktopName: 'aits3deMacBook-Air.local', runtimeName: 'web:b', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        // Distinct computers with generic placeholder name '未命名电脑' -> both preserved
        { runtimeRef: 'rt-unnamed-1', desktopRef: 'd-un-1', desktopName: '未命名电脑', runtimeName: 'web:u1', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
        { runtimeRef: 'rt-unnamed-2', desktopRef: 'd-un-2', desktopName: '未命名电脑', runtimeName: 'web:u2', presence: 'offline', online: false, local: false, sameDesktop: false, capabilities: [], workspaces: [] },
      ],
    }, [
      // Session-derived fallback without desktopRef matching online name -> collapsed
      { runtimeRef: 'rt-session-fallback', desktopName: 'aits2deMacBook-Air.local', local: false, online: false },
    ], [
      {
        key: 'rt-air-real-peer:s1',
        runtimeRef: 'rt-air-real-peer',
        sessionRef: 's1',
        title: '历史任务',
        desktopName: 'aits2deMacBook-Air.local',
        local: false,
        sameDesktop: false,
        online: false,
        status: 'completed',
        unread: false,
        updatedAtMillis: 1000,
      },
    ])

    expect(merged.targets.map(item => `${item.runtimeRef}:${item.desktopName}:${item.online ? 'on' : 'off'}`)).toEqual([
      'rt-local:ts’s MacBook Pro:on',
      'rt-air-on:aits2deMacBook-Air.local:on',
      'rt-air-real-peer:aits2deMacBook-Air.local:off',
      'rt-old-1:aits3deMacBook-Air.local:off',
      'rt-unnamed-1:未命名电脑:off',
      'rt-unnamed-2:未命名电脑:off',
    ])

    // When desktopsList is unavailable, two same-named offline targets that both have real synced sessions are both preserved
    const fallbackMerged = mergeDesktopTargets(undefined, [
      { runtimeRef: 'rt-a', desktopName: 'MacBook', local: false, online: false },
      { runtimeRef: 'rt-b', desktopName: 'MacBook', local: false, online: false },
    ], [
      { key: 'rt-a:s1', runtimeRef: 'rt-a', sessionRef: 's1', title: '任务A', desktopName: 'MacBook', local: false, sameDesktop: false, online: false, status: 'completed', unread: false, updatedAtMillis: 1000 },
      { key: 'rt-b:s2', runtimeRef: 'rt-b', sessionRef: 's2', title: '任务B', desktopName: 'MacBook', local: false, sameDesktop: false, online: false, status: 'completed', unread: false, updatedAtMillis: 900 },
    ])
    expect(fallbackMerged.targets.map(item => item.runtimeRef)).toEqual(['rt-a', 'rt-b'])
  })
})
