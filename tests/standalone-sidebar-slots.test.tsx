import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ArkmePersistentSidebarProps } from '../src/client/ArkmePersistentShell.js'
import StandaloneAuthenticatedWorkspace from '../src/client/StandaloneAuthenticatedWorkspace.js'
import { arkmeShellSlots } from '../src/client/arkme-shell-slots.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const captured = vi.hoisted(() => ({ renderSlot: undefined as ArkmePersistentSidebarProps['renderSlot'] | undefined }))

// Keep the actual sidebar and directory caller; only omit unrelated content panes.
vi.mock('../src/client/ArkmePersistentShell.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/ArkmePersistentShell.js')>()
  return {
    ...actual,
    ArkmePersistentSidebar: (props: ArkmePersistentSidebarProps) => {
      captured.renderSlot = props.renderSlot
      return createElement(actual.ArkmePersistentSidebar, props)
    },
    ArkmePersistentWorkspace: () => null,
    ArkmePersistentDetails: () => null,
  }
})

beforeEach(() => {
  captured.renderSlot = undefined
  arkmeShellSlots.clear()
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7012 })
  arkmeChatDirectory.activateAccount('test:7012')
  arkmeUi.showArkoHome()
})

afterEach(() => {
  arkmeShellSlots.clear()
  arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
})

function renderWorkspace() {
  return renderToStaticMarkup(<StandaloneAuthenticatedWorkspace preferences={{} as never} loginT={((key: string) => key) as never} gateEnabled />)
}

it('renders the real Send to Self entry through the standalone workspace and persistent sidebar', () => {
  const markup = renderWorkspace()
  expect(markup).toContain('data-arkme-builtin-entry="self"')
  expect(markup).toContain('发给自己')
  expect(markup).toContain('data-arkme-home-tour-target="send-to-self"')
})

it('passes owner callbacks to a registered self-entry extension', () => {
  renderWorkspace()
  const renderEntry = vi.fn(() => <button>原有发给自己入口</button>)
  const openTopicDirectory = vi.fn()
  const extension = vi.fn((props: { renderEntry(): ReturnType<typeof createElement>; openTopicDirectory(): void }) => props.renderEntry())
  arkmeShellSlots.register({ id: 'self-test', slot: 'arkme.send-to-self.entry', render: extension })

  const markup = renderToStaticMarkup(captured.renderSlot!('arkme.send-to-self.entry', { renderEntry, openTopicDirectory }))
  expect(markup).toContain('原有发给自己入口')
  expect(extension.mock.calls[0]![0].renderEntry).toBe(renderEntry)
  expect(extension.mock.calls[0]![0].openTopicDirectory).toBe(openTopicDirectory)
})

it('preserves the default topic action when no extension occupies its slot', () => {
  renderWorkspace()
  const renderDefault = vi.fn(() => <button>创建子主题</button>)
  const markup = renderToStaticMarkup(captured.renderSlot!('arkme.topic.actions', {
    renderDefault, source: { kind: 'topic', sourceRef: 'topic-test', displayName: '主题', activeAtMillis: 0, unreadCount: 0 },
    onCreateChild: vi.fn(), onChanged: vi.fn(),
  }))
  expect(markup).toContain('创建子主题')
  expect(renderDefault).toHaveBeenCalledOnce()
})
