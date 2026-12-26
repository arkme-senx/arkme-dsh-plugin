import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeConversationMemberItem, ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))

import {
  ArkmeMemberMessagesPurgeDialog,
  ArkmeMessageWithdrawalDialog,
  arkmeCanPurgeMemberTimelineMessages,
  arkmeCanWithdrawTimelineMessage,
} from '../src/client/ArkmeMessageWithdrawalDialog.js'
import { ArkmeGroupMemberRemoveDialog } from '../src/client/ArkmeChatMemberActions.js'

const group: ArkmeSourceItem = {
  sourceRef: 'group-ref', sourceKey: 'chat:group', kind: 'group_chat', displayName: '群聊',
  activeAtMillis: 1, unreadCount: 0,
}
const message: ArkmeTimelineItem = {
  itemUid: 'record-1', timelineItemKey: 'timeline-key-1',
  messageWithdrawalRef: 'arkme-message-withdrawal-v1.payload.signature',
  senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '需要撤回的消息', status: 1,
}
const member: ArkmeConversationMemberItem = {
  memberRef: 'member-ref-1', displayName: '小林', role: 'member', status: 'active',
  isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
}

describe('group owner governance UI', () => {
  let renderer: ReactTestRenderer | undefined
  beforeEach(() => { mocks.callArkme.mockReset() })
  afterEach(async () => { await act(async () => { renderer?.unmount() }); renderer = undefined })

  it('offers withdrawal only to the group owner for another member message', () => {
    expect(arkmeCanWithdrawTimelineMessage(group, message, 'owner')).toBe(true)
    expect(arkmeCanWithdrawTimelineMessage(group, message, 'member')).toBe(false)
    expect(arkmeCanWithdrawTimelineMessage({ ...group, kind: 'private_chat' }, message, 'owner')).toBe(false)
    expect(arkmeCanWithdrawTimelineMessage(group, { ...message, isMe: true }, 'owner')).toBe(false)
    expect(arkmeCanWithdrawTimelineMessage(group, { ...message, messageWithdrawalRef: undefined }, 'owner')).toBe(false)
  })

  it('explains the exact scope and submits only the opaque withdrawal reference', async () => {
    const result = {
      messageWithdrawalRef: message.messageWithdrawalRef!, timelineItemKey: 'timeline-key-1',
      withdrawnAtMillis: 123, alreadyWithdrawn: false,
    }
    mocks.callArkme.mockResolvedValue(result)
    const onWithdrawn = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeMessageWithdrawalDialog onSubmitting={vi.fn()} onUnavailable={vi.fn()} item={message} onClose={vi.fn()} onWithdrawn={onWithdrawn} />)
    })
    const text = JSON.stringify(renderer!.toJSON())
    expect(text).toContain('所有群成员都无法再查看')
    expect(text).toContain('不会移除或限制发送者')
    expect(renderer!.root.findByProps({ role: 'dialog' }).props['aria-busy']).toBeUndefined()
    await act(async () => {
      renderer!.root.findAllByType('button').filter(node => node.children.includes('确认撤回'))[0]!.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-withdraw', {
      messageWithdrawalRef: message.messageWithdrawalRef,
    }, expect.any(AbortSignal))
    expect(onWithdrawn).toHaveBeenCalledWith(result)
  })

  it('preserves the selected team source when submitting owner withdrawal', async () => {
    mocks.callArkme.mockResolvedValue({ withdrawnAtMillis: 123, alreadyWithdrawn: false })
    await act(async () => { renderer = create(<ArkmeMessageWithdrawalDialog onSubmitting={vi.fn()} onUnavailable={vi.fn()} item={message} sourceRef="original-team-source" onClose={vi.fn()} onWithdrawn={vi.fn()} />) })
    await act(async () => { renderer!.root.findAllByType('button').find(node => node.children.includes('确认撤回'))!.props.onClick(); await Promise.resolve() })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-withdraw', { sourceRef: 'original-team-source', messageWithdrawalRef: message.messageWithdrawalRef }, expect.any(AbortSignal))
  })

  it('keeps removal separate from the optional future-join restriction and deduplicates submit', async () => {
    mocks.callArkme.mockImplementation(async () => await new Promise(() => undefined))
    const onClose = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeGroupMemberRemoveDialog
        sourceRef="group-ref"
        member={member}
        onClose={onClose}
        onRemoved={vi.fn()}
      />)
    })
    const text = JSON.stringify(renderer!.toJSON())
    expect(text).toContain('同时撤回其在本群的全部消息')
    expect(text).toContain('禁止其再次加入本群')
    expect(text).toContain('可在群聊设置中解除')
    expect(text).toContain('邀请、添加或入群审批')
    expect(renderer!.root.findByProps({ role: 'dialog' }).props['aria-modal']).toBe('true')
    const purgeCheckbox = renderer!.root.findByProps({ 'data-arkme-remove-purge-messages': 'true' })
    const preventCheckbox = renderer!.root.findByProps({ 'data-arkme-remove-prevent-rejoin': 'true' })
    expect(purgeCheckbox.props.checked).toBe(false)
    expect(preventCheckbox.props.checked).toBe(false)
    await act(async () => { preventCheckbox.props.onChange({ currentTarget: { checked: true } }) })
    const confirm = renderer!.root.findAllByType('button').find(node => node.children.includes('确认移除'))!
    await act(async () => {
      confirm.props.onClick()
      confirm.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('group.member-remove', {
      sourceRef: 'group-ref', memberRef: member.memberRef, preventRejoin: true, purgeMessages: false,
    }, expect.any(AbortSignal))
    const buttons = renderer!.root.findAllByType('button')
    expect(buttons.every(button => button.props.disabled === true)).toBe(true)
    const backdrop = renderer!.root.findByProps({ 'data-arkme-confirm-dialog-backdrop': 'true' })
    await act(async () => {
      const target = {}
      backdrop.props.onMouseDown({ target, currentTarget: target })
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('auto-checks preventRejoin when purgeMessages is checked while allowing manual uncheck', async () => {
    mocks.callArkme.mockResolvedValue({
      sourceRef: 'group-ref',
      memberRef: member.memberRef,
      status: 'removed',
      joinRestricted: true,
      purgeMessages: true,
      purgeStatus: 'completed',
      recalledMessageCount: 3,
    })
    const onRemoved = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeGroupMemberRemoveDialog
        sourceRef="group-ref"
        member={member}
        onClose={vi.fn()}
        onRemoved={onRemoved}
      />)
    })
    const purgeCheckbox = () => renderer!.root.findByProps({ 'data-arkme-remove-purge-messages': 'true' })
    const preventCheckbox = () => renderer!.root.findByProps({ 'data-arkme-remove-prevent-rejoin': 'true' })
    await act(async () => { purgeCheckbox().props.onChange({ currentTarget: { checked: true } }) })
    expect(purgeCheckbox().props.checked).toBe(true)
    expect(preventCheckbox().props.checked).toBe(true)
    const confirm = renderer!.root.findAllByType('button').find(node => node.children.includes('确认移除'))!
    await act(async () => {
      confirm.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('group.member-remove', {
      sourceRef: 'group-ref', memberRef: member.memberRef, preventRejoin: true, purgeMessages: true,
    }, expect.any(AbortSignal))
    expect(onRemoved).toHaveBeenCalledTimes(1)
  })

  it('offers batch purge of a member messages to group moderators and submits opaque memberRef', async () => {
    const withMemberRef = { ...message, memberRef: 'member-ref-1' }
    expect(arkmeCanPurgeMemberTimelineMessages(group, withMemberRef, 'owner')).toBe(true)
    expect(arkmeCanPurgeMemberTimelineMessages(group, withMemberRef, 'member', false)).toBe(false)
    expect(arkmeCanPurgeMemberTimelineMessages(group, withMemberRef, 'member', true)).toBe(true)
    expect(arkmeCanPurgeMemberTimelineMessages(group, { ...withMemberRef, senderKind: 'bot' }, 'owner')).toBe(false)

    mocks.callArkme.mockResolvedValue({
      sourceRef: 'group-ref',
      memberRef: 'member-ref-1',
      operationUid: 'gov-op-1',
      purgeStatus: 'completed',
      recalledMessageCount: 2,
      alreadyPurged: false,
    })
    const onPurged = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeMemberMessagesPurgeDialog
        item={withMemberRef}
        sourceRef="group-ref"
        onClose={vi.fn()}
        onPurged={onPurged}
      />)
    })
    await act(async () => {
      renderer!.root.findAllByType('button').find(node => node.children.includes('确认撤回全部'))!.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('group.moderation.purge-member-messages', {
      sourceRef: 'group-ref',
      memberRef: 'member-ref-1',
    }, expect.any(AbortSignal))
    expect(onPurged).toHaveBeenCalledTimes(1)
  })
})
