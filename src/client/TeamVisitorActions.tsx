import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TeamConversation, TeamIdentity } from '../team-app-contract.js'
import type { ArkmeOpenPrivateChatResult } from '../types.js'
import { ArkmeMemberProfileCard } from './ArkmeChatMemberActions.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { callArkme } from './api.js'
import { teamAvatarImages } from './team-avatar-image-runtime.js'
import { arkmeUi } from './ui-controller.js'
import { tr } from './locale.js'
import { ContactRemarkTargetDialog } from './ContactRemarkTargetDialog.js'

/** All people use the same card/menu; identity is bound to the authorized conversation. */
export function useTeamVisitorActions({ conversation, accountKey, onRecords, onOpen, resolveIdentity, onMention, onError }: {
  conversation: TeamConversation; accountKey: string; onRecords(person?: TeamIdentity, mode?: 'owner' | 'mentioned'): void; onMention?(person: TeamIdentity): void; onOpen(): void
  resolveIdentity?(identity: TeamIdentity): TeamIdentity
  onError?(message: string): void
}) {
  const [selected, setSelected] = useState<{ identity: TeamIdentity; visitor: boolean }>()
  const [profile, setProfile] = useState(false), [menu, setMenu] = useState<{ x: number; y: number }>()
  const [remarkTarget, setRemarkTarget] = useState<{ conversationRef: string; personRef?: string; personKey?: string; nickname: string; remark: string }>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const request = useRef<AbortController>()
  const close = () => { request.current?.abort(); request.current = undefined; setBusy(false); setProfile(false); setMenu(undefined); setRemarkTarget(undefined) }
  useEffect(() => {
    close(); setError('')
    return () => { request.current?.abort() }
  }, [conversation.key, accountKey])
  const chosen = selected?.visitor ? conversation.visitor : selected?.identity ?? conversation.visitor
  const visitor = chosen && resolveIdentity ? resolveIdentity(chosen) : chosen, name = visitor?.nickname || tr('用户')
  const openPrivate = async () => {
    if (request.current) return
    const controller = new AbortController(); request.current = controller
    setBusy(true); setError('')
    try {
      const internal = selected?.visitor === false
      const result = await callArkme<ArkmeOpenPrivateChatResult>(internal ? 'team.app.person.private.open' : 'team.app.visitor.private.open', {
        conversationRef: conversation.ref, expectedAccountKey: accountKey,
        ...(internal ? { personRef: visitor?.personRef } : {}),
      }, controller.signal)
      if (!controller.signal.aborted) { setProfile(false); arkmeUi.activateNotificationSource(result.source) }
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : tr('打开私聊失败，请重试'))
    } finally {
      if (request.current === controller) { request.current = undefined; setBusy(false) }
    }
  }
  const openWorld = async () => {
    if (request.current) return
    const controller = new AbortController(); request.current = controller
    setBusy(true); setError('')
    try {
      const internal = selected?.visitor === false
      const result = await callArkme<{ userId: number | string }>(internal ? 'team.app.person.world-target' : 'team.app.visitor.world-target', {
        conversationRef: conversation.ref, expectedAccountKey: accountKey,
        ...(internal ? { personRef: visitor?.personRef } : {}),
      }, controller.signal)
      if (!controller.signal.aborted) {
        const uid = Number(result.userId)
        if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error(tr('当前世界接口暂不支持此用户标识'))
        setProfile(false)
        arkmeUi.showUserWorld({ userId: uid, displayName: name, ...(visitor?.imageRef ? { avatarRef: visitor.imageRef } : {}) })
      }
    } catch (caught) {
      if (!controller.signal.aborted) {
        const message = caught instanceof Error ? caught.message : tr('暂时无法打开TA的世界')
        setError(message)
        if (onError) onError(message)
        else setProfile(true)
      }
    } finally {
      if (request.current === controller) { request.current = undefined; setBusy(false) }
    }
  }
  const openProfile = (identity?: TeamIdentity) => {
    if (conversation.side !== 'team' || identity && !identity.personRef) return
    document.getSelection()?.removeAllRanges()
    close(); onOpen(); setSelected({ identity: identity ?? conversation.visitor ?? { nickname: tr('用户') }, visitor: !identity }); setError(''); setProfile(true)
  }
  const openMenu = (point: { x: number; y: number }, identity?: TeamIdentity) => {
    if (conversation.side !== 'team' || identity && !identity.personRef) return
    document.getSelection()?.removeAllRanges()
    close(); onOpen(); setSelected({ identity: identity ?? conversation.visitor ?? { nickname: tr('用户') }, visitor: !identity }); setProfile(false); setMenu(point)
  }
  const canEditVisitorRemark = conversation.side === 'team'
    && conversation.channelKind !== 'team_subscription'
    && conversation.isExternalEmail !== true
    && Boolean(visitor?.personRef)
    && visitor?.isMe !== true
  return {
    close, openProfile, openMenu,
    avatar: (image: ReactNode, identity?: TeamIdentity) => conversation.side !== 'team' || identity && !identity.personRef ? image : <button type="button"
      aria-label={tr('{v0} 的用户卡片', { v0: identity?.nickname ?? conversation.visitor?.nickname ?? tr('用户') })}
      style={{ display: 'inline-flex', flex: 'none', padding: 0, border: 0, background: 'transparent', borderRadius: '50%', cursor: 'pointer' }}
      onClick={event => { event.stopPropagation(); openProfile(identity) }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); close(); onOpen(); setSelected({ identity: identity ?? conversation.visitor ?? { nickname: tr('用户') }, visitor: !identity }); setProfile(false); setMenu({ x: event.clientX, y: event.clientY }) }}
      onKeyDown={event => { if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
        event.preventDefault(); event.stopPropagation(); close(); onOpen(); setSelected({ identity: identity ?? conversation.visitor ?? { nickname: tr('用户') }, visitor: !identity }); setProfile(false)
        const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom })
      } }}>{image}</button>,
    layer: conversation.side !== 'team' ? null : <>
      {menu && <div style={{ position: 'fixed', width: 0, height: 0 }}><ArkmeActionMenu
        label={tr('{v0} 的成员操作', { v0: name })} point={menu} autoFocus onClose={() => setMenu(undefined)}
        actions={[...(visitor?.personRef && !visitor.isMe && onMention ? [{id:'mention',label:`@${name}`,onSelect:()=>{setMenu(undefined);onMention(visitor)}}] : []), ...(visitor?.personRef ? [{id:'mentioned-records',label:tr(visitor.isMe ? '@我的快记' : '@TA的快记'),onSelect:()=>{setMenu(undefined);onRecords(visitor,'mentioned')}}] : []), { id: 'owner-records', label: tr(visitor?.isMe ? '看我的快记' : '看TA的快记'), onSelect: () => { setMenu(undefined); onRecords(selected?.visitor === false ? visitor : undefined) } }, ...(!visitor?.isMe && (selected?.visitor !== false || visitor?.personRef) ? [{ id: 'world', label: tr('TA的世界'), onSelect: () => { setMenu(undefined); void openWorld() } }] : [])]} /></div>}
      {profile && <ArkmeMemberProfileCard copyLinkTarget={{ kind: 'team-person', conversationRef: conversation.ref, ...(selected?.visitor === false && visitor?.personRef ? { personRef: visitor.personRef } : {}) }} member={{ displayName: name, ...(visitor?.imageRef ? { avatarRef: visitor.imageRef } : {}) }}
        remark={canEditVisitorRemark ? (visitor?.remark ?? '') : undefined}
        onEditRemark={canEditVisitorRemark ? () => {
          const originalNick = visitor?.publicNickname ?? visitor?.nickname ?? tr('用户')
          const currentRemark = visitor?.remark ?? ''
          setProfile(false)
          setRemarkTarget({
            conversationRef: conversation.ref,
            ...(selected?.visitor === false && visitor?.personRef ? { personRef: visitor.personRef } : {}),
            ...(visitor?.personKey ? { personKey: visitor.personKey } : {}),
            nickname: originalNick,
            remark: currentRemark,
          })
        } : undefined}
        imagePort={teamAvatarImages} imageKey={visitor?.imageKey} hideSend={visitor?.isMe === true} busy={busy} closeWhileBusy error={error} onClose={close} onSend={() => { void openPrivate() }} />}
      {remarkTarget && conversation.side === 'team' && <ContactRemarkTargetDialog
        accountScope={accountKey}
        target={{
          kind: 'team-person',
          conversationRef: remarkTarget.conversationRef,
          ...(remarkTarget.personRef ? { personRef: remarkTarget.personRef } : {}),
        }}
        initialNickname={remarkTarget.nickname}
        initialRemark={remarkTarget.remark}
        title={tr(remarkTarget.remark.trim() === '' ? '设置个人备注' : '修改个人备注')}
        teamConversationKey={conversation.key}
        {...(remarkTarget.personKey ? { personKey: remarkTarget.personKey } : {})}
        onClose={() => setRemarkTarget(undefined)}
      />}
    </>,
  }
}
