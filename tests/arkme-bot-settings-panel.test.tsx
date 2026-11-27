import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))

import { ArkmeBotSettingsPanel } from '../src/client/ArkmeBotSettingsPanel.js'

const source = readFileSync(new URL('../src/client/ArkmeBotSettingsPanel.tsx', import.meta.url), 'utf8')
const bot = {
  botRef: 'chat-bot', name: 'Chat Bot', provider: 'webhook', description: '', status: 'online',
  directChatAvailable: true, privateChatOutboundEnabled: true, conversationProjection: 'chat',
  chatSourceKey: 'opaque-source-key',
} as const
const profile = {
  ...bot,
  mentionEntryEnabled: true,
  tokenPreview: '', canRevealToken: false, tokenRevealEnabled: false,
  gatewayUrl: '', webhookUrl: '', recordCount: 0,
  webhookSecurity: { keywordEnabled: false, keyword: '', tokenEnabled: false, ipWhitelistEnabled: false, ipWhitelist: [] },
  joinedGroups: [],
}

describe('ArkmeBotSettingsPanel owner-neutral notification operations', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    mocks.callArkme.mockReset()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'bots.manage.profile') return profile
      if (operation === 'bots.private-chat.notification.status') return { muted: false }
      if (operation === 'bots.private-chat.notification.update') return { muted: true }
      throw new Error(`unexpected operation: ${operation}`)
    })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
  })

  it('keeps owner and endpoint facts out of the settings UI', () => {
    expect(source).not.toContain('conversationOwner')
    expect(source).not.toContain('subject_uid')
    expect(source).not.toContain('chat_session_uid')
    expect(source).not.toContain('/api/v1/')
    expect(source).not.toContain('window.prompt')
  })

  it('confirms bot deletion through an in-app dialog instead of window.prompt', async () => {
    const onDeleted = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'bots.manage.profile') return profile
      if (operation === 'bots.private-chat.notification.status') return { muted: false }
      if (operation === 'bots.manage.delete') return undefined
      throw new Error(`unexpected operation: ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={onDeleted} />)
      await Promise.resolve()
    })

    const deleteTrigger = renderer!.root.findAllByProps({ type: 'button', 'data-arkme-feedback': 'danger' })[0]!
    await act(async () => { deleteTrigger.props.onClick() })

    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'bots.manage.delete')).toHaveLength(0)
    const dialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    const confirmInput = dialog.findByProps({ type: 'text' })
    const findConfirmButton = () => dialog.findAllByType('button').find(button => button.props['data-arkme-feedback'] === 'primary')!

    expect(findConfirmButton().props.disabled).toBe(true)

    await act(async () => { confirmInput.props.onChange({ target: { value: 'Wrong Bot' } }) })
    expect(findConfirmButton().props.disabled).toBe(true)

    await act(async () => { confirmInput.props.onChange({ target: { value: '  Chat Bot  ' } }) })
    expect(findConfirmButton().props.disabled).toBe(false)

    // Destructive confirmation must require explicit button click, never Enter/IME submission.
    expect(confirmInput.props.onKeyDown).toBeUndefined()
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'bots.manage.delete')).toHaveLength(0)

    await act(async () => { findConfirmButton().props.onClick(); await Promise.resolve() })

    expect(mocks.callArkme).toHaveBeenCalledWith('bots.manage.delete', { botRef: 'chat-bot', confirmationName: 'Chat Bot' })
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })

  it('keeps the delete dialog open with an inline error when deletion fails and prevents duplicate writes', async () => {
    let rejectDelete: ((reason: Error) => void) | undefined
    const onDeleted = vi.fn()
    mocks.callArkme.mockImplementation((operation: string) => {
      if (operation === 'bots.manage.profile') return Promise.resolve(profile)
      if (operation === 'bots.private-chat.notification.status') return Promise.resolve({ muted: false })
      if (operation === 'bots.manage.delete') {
        return new Promise((_resolve, reject) => { rejectDelete = reject })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={onDeleted} />)
      await Promise.resolve()
    })

    const deleteTrigger = renderer!.root.findAllByProps({ type: 'button', 'data-arkme-feedback': 'danger' })[0]!
    await act(async () => { deleteTrigger.props.onClick() })

    const dialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    const confirmInput = dialog.findByProps({ type: 'text' })
    const findConfirmButton = () => dialog.findAllByType('button').find(button => button.props['data-arkme-feedback'] === 'primary')!
    await act(async () => { confirmInput.props.onChange({ target: { value: 'Chat Bot' } }) })

    await act(async () => {
      findConfirmButton().props.onClick()
      findConfirmButton().props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'bots.manage.delete')).toHaveLength(1)

    await act(async () => {
      rejectDelete?.(new Error('删除请求失败'))
      await Promise.resolve()
    })

    expect(onDeleted).not.toHaveBeenCalled()
    const alert = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' }).findByProps({ role: 'alert' })
    expect(alert.children).toContain('删除请求失败')
  })

  it('loads and updates mute state through the unified Bot conversation contract', async () => {
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={() => undefined} />)
      await Promise.resolve()
    })
    const notificationSwitch = renderer!.root.findAllByProps({ role: 'switch' })[0]!
    await act(async () => { notificationSwitch.props.onClick(); await Promise.resolve() })

    expect(mocks.callArkme).toHaveBeenCalledWith(
      'bots.private-chat.notification.status', { botRef: 'chat-bot' }, expect.any(AbortSignal),
    )
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'bots.private-chat.notification.update', { botRef: 'chat-bot', muted: true },
    )
  })

  it('admits only one notification policy write while the owner acknowledgement is pending', async () => {
    let completeUpdate: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation((operation: string) => {
      if (operation === 'bots.manage.profile') return Promise.resolve(profile)
      if (operation === 'bots.private-chat.notification.status') return Promise.resolve({ muted: false })
      if (operation === 'bots.private-chat.notification.update') {
        return new Promise(resolve => { completeUpdate = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={() => undefined} />)
      await Promise.resolve()
    })
    const click = renderer!.root.findAllByProps({ role: 'switch' })[0]!.props.onClick

    await act(async () => {
      click()
      click()
      await Promise.resolve()
    })

    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'bots.private-chat.notification.update')).toHaveLength(1)
    await act(async () => {
      completeUpdate?.({ muted: true })
      await Promise.resolve()
    })
  })

  it('mutually excludes mute updates and bot deletion while either operation is active', async () => {
    let completeMute: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation((operation: string) => {
      if (operation === 'bots.manage.profile') return Promise.resolve(profile)
      if (operation === 'bots.private-chat.notification.status') return Promise.resolve({ muted: false })
      if (operation === 'bots.private-chat.notification.update') {
        return new Promise(resolve => { completeMute = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={() => undefined} />)
      await Promise.resolve()
    })

    const notificationSwitch = renderer!.root.findAllByProps({ role: 'switch' })[0]!
    const deleteTrigger = () => renderer!.root.findAllByProps({ type: 'button', 'data-arkme-feedback': 'danger' })[0]!

    await act(async () => { notificationSwitch.props.onClick(); await Promise.resolve() })
    expect(deleteTrigger().props.disabled).toBe(true)
    await act(async () => { deleteTrigger().props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-confirm-dialog': 'true' })).toHaveLength(0)

    await act(async () => { completeMute?.({ muted: true }); await Promise.resolve() })
    expect(deleteTrigger().props.disabled).toBe(false)

    await act(async () => { deleteTrigger().props.onClick() })
    const switchAfterOpen = renderer!.root.findAllByProps({ role: 'switch' })[0]!
    expect(switchAfterOpen.props.disabled).toBe(true)
    await act(async () => { switchAfterOpen.props.onClick(); await Promise.resolve() })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'bots.private-chat.notification.update')).toHaveLength(1)
  })

  it('propagates confirmed deletion even if the settings panel unmounts while the delete request is in flight', async () => {
    let resolveDelete: (() => void) | undefined
    const onDeleted = vi.fn()
    mocks.callArkme.mockImplementation((operation: string) => {
      if (operation === 'bots.manage.profile') return Promise.resolve(profile)
      if (operation === 'bots.private-chat.notification.status') return Promise.resolve({ muted: false })
      if (operation === 'bots.manage.delete') {
        return new Promise<void>(resolve => { resolveDelete = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeBotSettingsPanel bot={bot} onClose={() => undefined} onUpdated={() => undefined} onDeleted={onDeleted} />)
      await Promise.resolve()
    })

    const deleteTrigger = renderer!.root.findAllByProps({ type: 'button', 'data-arkme-feedback': 'danger' })[0]!
    await act(async () => { deleteTrigger.props.onClick() })
    const dialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    await act(async () => { dialog.findByProps({ type: 'text' }).props.onChange({ target: { value: 'Chat Bot' } }) })
    const confirmButton = dialog.findAllByType('button').find(button => button.props['data-arkme-feedback'] === 'primary')!

    await act(async () => { confirmButton.props.onClick(); await Promise.resolve() })
    await act(async () => { renderer?.unmount() })
    renderer = undefined

    await act(async () => { resolveDelete?.(); await Promise.resolve() })
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })
})
