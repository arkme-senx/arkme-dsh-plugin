// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { HARNESS_SESSION_CATALOG_EVENT, HARNESS_SESSION_NAVIGATION_KEY, type HarnessSessionCatalog, type HarnessSessionWindow } from '../src/harness-embed-contract.js'
import { ArkoLocalSessionDropdown } from '../src/client/ArkoLocalSessionDropdown.js'
import { ArkmeUiController } from '../src/client/ui-controller.js'

describe('Arko execution navigation', () => {
  it('keeps home execution changes on home, but switches environments inside a conversation after entering native DSH', () => {
    const ui = new ArkmeUiController()
    ui.showArkoHome()
    const visit = ui.getViewSnapshot().arkoHomeVisitRevision
    ui.setArkoHomeExecutionMode('local')
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko-home', arkoHomeExecutionMode: 'local', arkoHomeVisitRevision: visit })
    ui.setArkoHomeExecutionMode('cloud')
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko-home', arkoHomeExecutionMode: 'cloud', arkoHomeVisitRevision: visit })
    ui.setArkoHomeExecutionMode('local')
    ui.showHarness()
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko', arkoHomeExecutionMode: 'cloud', arkoHomeVisitRevision: visit })
    expect(ui.getViewSnapshot().arkoThreadSessionId).toBeUndefined()
  })

  it('retains the last cloud thread across home and native conversation entry', () => {
    const ui = new ArkmeUiController()
    ui.showArkoThread(42, '原来的对话')
    ui.showArkoHome()
    ui.setArkoHomeExecutionMode('local')
    ui.showHarness()
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko', arkoThreadSessionId: 42, arkoThreadTitle: '原来的对话' })
  })

  it('restores the main cloud conversation after it replaces an earlier cloud thread', () => {
    const ui = new ArkmeUiController()
    ui.showArkoThread(42, '先前的对话')
    ui.showArko()
    ui.showArkoHome()
    ui.showHarness()
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot().mode).toBe('arko')
    expect(ui.getViewSnapshot().arkoThreadSessionId).toBeUndefined()
    expect(ui.getViewSnapshot().arkoThreadTitle).toBeUndefined()
  })

  it('restores the latest title when the remembered cloud thread is renamed while native mode is visible', () => {
    const ui = new ArkmeUiController()
    ui.showArkoThread(42, '旧标题')
    ui.showHarness()
    ui.updateArkoThreadTitle(42, '新标题')
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko', arkoThreadSessionId: 42, arkoThreadTitle: '新标题' })
  })

  it('returns to the selected cloud thread and forgets it after an account change', () => {
    const ui = new ArkmeUiController()
    ui.showArkoThread(42, '原来的对话')
    ui.showHarness()
    ui.showHarness()
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot()).toMatchObject({ mode: 'arko', arkoThreadSessionId: 42, arkoThreadTitle: '原来的对话' })
    ui.setArkoHomeExecutionMode('local')
    ui.authChanged(false)
    ui.authChanged(true, true)
    ui.resumeCloudArko()
    expect(ui.getViewSnapshot().arkoThreadSessionId).toBeUndefined()
    expect(ui.getViewSnapshot().arkoHomeExecutionMode).toBe('cloud')
  })
})

it('keeps the local picker account scoped, updates live native rows, and dismisses with Escape', async () => {
  const host = document.createElement('div')
  const surface = document.createElement('section')
  surface.setAttribute('data-arkme-owned', 'deepseek-harness-surface')
  surface.setAttribute('data-arkme-runtime', '')
  surface.setAttribute('data-arkme-account-scope', 'prod:1')
  const frame = document.createElement('iframe')
  surface.append(frame)
  document.body.append(host, surface)
  let snapshot: HarnessSessionCatalog = { ready: true, current: 'one', items: [{ id: 'one', title: '录音分析' }, { id: 'two', title: '界面设计' }] }
  ;(frame.contentWindow as HarnessSessionWindow)[HARNESS_SESSION_NAVIGATION_KEY] = {
    open: vi.fn(), has: async () => true, catalog: { getSnapshot: () => snapshot },
  }
  const onSelect = vi.fn()
  const root = createRoot(host)
  try {
    await act(async () => { root.render(<ArkoLocalSessionDropdown displayName="Arko" accountScope="prod:2" onSelect={onSelect} onNew={vi.fn()} />) })
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-session-dropdown]')!.click() })
    expect(document.body.textContent).not.toContain('录音分析')
    expect(document.body.textContent).not.toContain('界面设计')
    await act(async () => { root.render(<ArkoLocalSessionDropdown displayName="Arko" accountScope="prod:1" onSelect={onSelect} onNew={vi.fn()} />) })
    expect(document.body.textContent).toContain('录音分析')
    snapshot = { ...snapshot, items: [...snapshot.items, { id: 'three', title: '新的本机对话' }] }
    await act(async () => { document.dispatchEvent(new Event(HARNESS_SESSION_CATALOG_EVENT)) })
    expect(document.body.textContent).toContain('新的本机对话')
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-arkme-local-session="two"]')!.click() })
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('two')
    expect(document.querySelector('[data-arkme-arko-session-popover]')).toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-session-dropdown]')!.click() })
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[data-arkme-arko-session-popover]')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('[data-arkme-arko-session-dropdown]'))
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-session-dropdown]')!.click() })
    const input = document.querySelector<HTMLInputElement>('[data-arkme-arko-session-popover] input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '设计')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.querySelector('[data-arkme-arko-session-popover]')!.textContent).toContain('界面设计')
    expect(document.querySelector('[data-arkme-arko-session-popover]')!.textContent).not.toContain('录音分析')
    await act(async () => { frame.contentDocument!.dispatchEvent(new frame.contentWindow!.Event('pointerdown', { bubbles: true })) })
    expect(document.querySelector('[data-arkme-arko-session-popover]')).toBeNull()
  } finally {
    await act(async () => { root.unmount() })
    host.remove(); surface.remove()
  }
})
