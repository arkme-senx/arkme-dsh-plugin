// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注入口与隐私隔离)
import { useEffect, useState } from 'react'
import type {
  ArkmeContactRemarkPreview,
  ArkmeContactRemarkSetResult,
  ArkmeContactRemarkTarget,
  ArkmeDirectoryContactProfile,
} from '../contracts/teams.js'
import { callArkme } from './api.js'
import { notifyContactRemarksInvalidated } from './contact-remark-events.js'
import { ContactRemarkDialog } from './redesign/contacts/ContactRemarkDialog.js'
import { tr } from './locale.js'

/**
 * Shared remark edit dialog for opaque private-chat, group-member, and
 * team-channel (side === 'team') targets. Always reuses ContactRemarkDialog.
 */
export function ContactRemarkTargetDialog({
  accountScope,
  target,
  initialNickname,
  initialRemark,
  title,
  teamConversationKey,
  personKey,
  sourceRef,
  onClose,
  onSaved,
}: {
  accountScope: string
  target: Exclude<ArkmeContactRemarkTarget, { kind: 'user' }>
  initialNickname: string
  initialRemark: string
  title?: string
  teamConversationKey?: string
  personKey?: string
  sourceRef?: string
  onClose(): void
  onSaved?(result: { remark: string; revision: number; targetUserId: number }): void
}) {
  const [loaded, setLoaded] = useState<{ nickname: string; remark: string; targetUserId?: number }>()

  useEffect(() => {
    const controller = new AbortController()
    void callArkme<ArkmeContactRemarkPreview>('contacts.remark.get', { target }, controller.signal)
      .then(preview => {
        if (controller.signal.aborted) return
        setLoaded({
          nickname: preview.nickname || initialNickname,
          remark: preview.remark,
          targetUserId: preview.targetUserId,
        })
      })
      .catch(() => { /* Keep initial values if background preview fails; save still hits authoritative backend. */ })
    return () => controller.abort()
  }, [accountScope, JSON.stringify(target)])

  const effectiveNickname = loaded?.nickname ?? initialNickname
  const effectiveRemark = loaded?.remark ?? initialRemark
  const key = `${accountScope}:${JSON.stringify(target)}:${loaded ? 'loaded' : 'init'}`
  const refId = target.kind === 'contact'
    ? target.contactRef
    : target.kind === 'source'
      ? target.sourceRef
      : target.kind === 'member'
        ? `${target.sourceRef}:${target.memberRef}`
        : `${target.conversationRef}:${target.personRef ?? 'visitor'}`

  const profile: ArkmeDirectoryContactProfile = {
    contactRef: refId,
    displayName: effectiveRemark || effectiveNickname || tr('联系人'),
    nickname: effectiveNickname,
    remark: effectiveRemark,
  }

  return <ContactRemarkDialog
    key={key}
    profile={profile}
    {...(title === undefined ? {} : { title })}
    onClose={onClose}
    saveRemark={async (_ref, remark, signal) => {
      const action = remark.trim() === '' ? 'clear' : 'set'
      const result = await callArkme<ArkmeContactRemarkSetResult>('contacts.remark.set', {
        target,
        action,
        remark: action === 'clear' ? '' : remark.trim(),
      }, signal)
      if (result.outcome === 'revision_conflict') {
        throw new Error(tr('备注已被其他设备更新，请刷新后重试'))
      }
      const savedRemark = result.item.cleared ? '' : result.item.remark
      notifyContactRemarksInvalidated({
        accountScope,
        origin: 'local',
        targetUserId: result.item.targetUserId,
        remark: savedRemark,
        revision: result.item.revision,
        ...(sourceRef === undefined ? {} : { sourceRef }),
        ...(target.kind === 'contact' ? { contactRef: target.contactRef } : {}),
        ...(teamConversationKey === undefined ? {} : { teamConversationKey }),
        ...(personKey === undefined ? {} : { personKey }),
      })
      onSaved?.({ remark: savedRemark, revision: result.item.revision, targetUserId: result.item.targetUserId })
      return {
        contactRef: refId,
        displayName: savedRemark || effectiveNickname || tr('联系人'),
        nickname: effectiveNickname,
        remark: savedRemark,
        revision: result.item.revision,
      }
    }}
    onSaved={() => { onClose() }}
  />
}
