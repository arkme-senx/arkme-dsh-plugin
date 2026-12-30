import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple'
import { MapPin } from '@phosphor-icons/react/dist/icons/MapPin'
import { Prohibit } from '@phosphor-icons/react/dist/icons/Prohibit'
import { Waveform } from '@phosphor-icons/react/dist/icons/Waveform'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { isGroupAiPolishMembershipRequired } from '../group-ai-polish-access.js'
import type { GroupOwnerTransferResult } from '../team-group-contract.js'
import type {
  ArkmeGroupActionTarget,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupCommandResult,
  ArkmeGroupMemberRole,
  ArkmeGroupNotificationResult,
  ArkmeGroupProjectionResult,
  ArkmeGroupSettingsSnapshot,
  ArkmeSourceItem,
  ArkmeTeam,
} from '../types.js'
import { callArkme } from './api.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { recallPolicyMenuItem } from './ArkmeConversationRecall.js'
import { ArkmeDshMenu } from './ArkmeDshMenu.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { registerClientAccountReset } from './client-account-reset.js'
import { useConversationRecognitionAction } from './ConversationRecognitionControl.js'
import {
  ArkmeConversationHeaderIconButton,
  ArkmeConversationMoreIcon,
  ClientIcon,
  errorMessage,
  groupControlColors as colors,
  groupControlIcons as icons,
  groupControlStyles as styles,
  MagicWandIcon,
  MessageDndSwitch,
} from './group-chat-controls-shared.js'
import { tr, useArkmeLocale } from './locale.js'
import { isArkmeRequestAbort, retryArkmeRead } from './read-retry.js'
import { refreshTeamDirectory } from './team-conversation-directory.js'
import { invalidateTeamWorkspace } from './team-messaging-events.js'

function currentAuthAccountKey(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' && auth.userId !== undefined
    ? `${auth.environment}:${String(auth.userId)}`
    : undefined
}

const pendingGroupDndWrites = new Map<string, {
  accountScope: string | undefined
  authAccount: string | undefined
  controller: AbortController
}>()

function abortGroupDndWritesForAccount(accountKey: string): void {
  for (const [key, entry] of pendingGroupDndWrites) {
    if (entry.accountScope === accountKey || entry.authAccount === accountKey) {
      entry.controller.abort()
      pendingGroupDndWrites.delete(key)
    }
  }
}

function abortOtherAccountGroupDndWrites(accountScope: string | undefined): void {
  for (const [key, entry] of pendingGroupDndWrites) {
    if (entry.accountScope !== accountScope) {
      entry.controller.abort()
      pendingGroupDndWrites.delete(key)
    }
  }
}

registerClientAccountReset(abortGroupDndWritesForAccount)

export function GroupSettingsMenu(props: {
  accountScope: string | undefined
  source: ArkmeSourceItem
  selfRole?: ArkmeGroupMemberRole | undefined
  open: boolean
  buttonRef: RefObject<HTMLButtonElement>
  onOpenChange: (open: boolean) => void
  onClose: () => void
  onRename: (target: ArkmeGroupActionTarget) => void
  onSelfNickname: () => void
  onPublicSettingsOpen?: () => void
  onCopyLink?: () => void
  aiPolishSettings?: ArkmeGroupAiPolishSnapshot | undefined
  onAiPolishSettingsChanged: (settings: ArkmeGroupAiPolishSnapshot) => void
  onAiPolishOpen: () => void
  onRestrictionsOpen: () => void
  onModerationLogsOpen?: () => void
  onCapabilitiesResolved?: (capabilities: import('../team-group-contract.js').GroupGovernanceCapabilities | undefined) => void
  onInternalGroupOpen?: (mode?: 'link' | 'unbind', internalTeamName?: string) => void
  onSourceProjectionUpdated: (source: ArkmeSourceItem) => void
  onMembershipChanged: (target: ArkmeGroupActionTarget) => void
  onMessageDndUpdated: (target: ArkmeGroupActionTarget, result: ArkmeGroupNotificationResult) => boolean
  onError: (message: string) => void
  onExport: () => void
  onLocation?: () => void
  onOfflineContext?: () => void
  onRecallPolicy?: () => void
  exportBusy: boolean
  exportProcessed: number
}) {
  useArkmeLocale()
  const recognitionAction = useConversationRecognitionAction(props.accountScope ?? '', props.source.conversationRef ?? props.source.sourceRef, 'chat', props.open)
  const [snapshot, setSnapshot] = useState<ArkmeGroupSettingsSnapshot>()
  const [managementOpen, setManagementOpen] = useState(false)
  const managementFocusRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    managementFocusRef.current?.closest('button')?.focus({ preventScroll: true })
  }, [managementOpen])
  const [notification, setNotification] = useState<ArkmeGroupNotificationResult>({
    messageDnd: props.source.isMuted === true,
    chatNotificationPolicyUpdatedAtMillis: props.source.chatNotificationPolicyUpdatedAtMillis ?? 0,
  })
  const messageDnd = (props.source.chatNotificationPolicyUpdatedAtMillis ?? 0) > notification.chatNotificationPolicyUpdatedAtMillis
    ? props.source.isMuted === true : notification.messageDnd
  const [busy, setBusy] = useState(false)
  const [leaveConfirm, setLeaveConfirm] = useState<{ target: ArkmeGroupActionTarget; canDissolve: boolean }>()
  const [leaveError, setLeaveError] = useState('')
  const [localAiPolishSettings, setLocalAiPolishSettings] = useState(props.aiPolishSettings)
  const [aiPolishLoadState, setAiPolishLoadState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const dndControllerRef = useRef<AbortController>()
  const leaveControllerRef = useRef<AbortController>()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // Do NOT abort an already-committed message DND write on menu unmount or group switch;
      // only account switches/resets or a newer toggle for the same group may abort it.
      dndControllerRef.current = undefined
      leaveControllerRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    abortOtherAccountGroupDndWrites(props.accountScope)
  }, [props.accountScope])

  useEffect(() => {
    dndControllerRef.current = undefined
    leaveControllerRef.current?.abort()
    leaveControllerRef.current = undefined
    setLeaveConfirm(undefined)
    setLeaveError('')
    setBusy(false)
  }, [props.source.sourceRef])

  useEffect(() => {
    if (!props.open) return
    const controller = new AbortController()
    let active = true
    void callArkme<ArkmeGroupSettingsSnapshot>('group.settings', {
      sourceRef: props.source.sourceRef,
    }, controller.signal)
      .then(value => {
        if (!active) return
        setSnapshot(value)
        props.onCapabilitiesResolved?.(value.capabilities)
        setNotification(current => current.chatNotificationPolicyUpdatedAtMillis > (value.chatNotificationPolicyUpdatedAtMillis ?? 0)
          ? current : { messageDnd: value.messageDnd, chatNotificationPolicyUpdatedAtMillis: value.chatNotificationPolicyUpdatedAtMillis ?? 0 })
      })
      .catch(caught => {
        if (active && !isArkmeRequestAbort(caught, controller.signal)) {
          setSnapshot(undefined)
          props.onError(errorMessage(caught))
        }
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [props.open, props.source.sourceRef])

  useEffect(() => {
    if (props.open) return
    setManagementOpen(false)
    setNotification({
      messageDnd: props.source.isMuted === true,
      chatNotificationPolicyUpdatedAtMillis: props.source.chatNotificationPolicyUpdatedAtMillis ?? 0,
    })
  }, [props.open, props.source.isMuted, props.source.chatNotificationPolicyUpdatedAtMillis])

  useEffect(() => {
    if (props.aiPolishSettings !== undefined) setLocalAiPolishSettings(props.aiPolishSettings)
  }, [props.aiPolishSettings])

  useEffect(() => {
    if (!props.open) return
    const controller = new AbortController()
    let active = true
    let timedOut = false
    setLocalAiPolishSettings(props.aiPolishSettings)
    setAiPolishLoadState('loading')
    const timeout = globalThis.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 12_000)
    void retryArkmeRead(() => callArkme<ArkmeGroupAiPolishSnapshot>('source.ai-polish.settings', {
      sourceRef: props.source.sourceRef,
    }, controller.signal), { signal: controller.signal })
      .then(value => {
        if (!active) return
        setLocalAiPolishSettings(value)
        setAiPolishLoadState('ready')
        props.onAiPolishSettingsChanged(value)
      })
      .catch(caught => {
        if (!active || (controller.signal.aborted && !timedOut)) return
        if (props.source.accessKind === 'team_delegation' && isGroupAiPolishMembershipRequired(caught)) {
          setLocalAiPolishSettings(undefined)
          setAiPolishLoadState('idle')
          return
        }
        setAiPolishLoadState('error')
        props.onError(timedOut ? 'AI 润色设置读取超时，请重试' : errorMessage(caught))
      })
      .finally(() => { globalThis.clearTimeout(timeout) })
    return () => {
      active = false
      globalThis.clearTimeout(timeout)
      controller.abort()
    }
  }, [props.open, props.source.sourceRef])

  const effective: ArkmeGroupSettingsSnapshot = snapshot ?? {
    target: {
      sourceRef: props.source.sourceRef,
      ...(props.source.sourceKey === undefined ? {} : { sourceKey: props.source.sourceKey }),
      kind: 'group_chat',
      displayName: props.source.displayName,
    },
    selfRole: 'unknown' as const,
    selfStatus: 'unknown' as const,
    canRename: false,
    canDissolve: false,
    canLeave: false,
    messageDnd,
    chatNotificationPolicyUpdatedAtMillis: 0,
  }
  const actionTarget: ArkmeGroupActionTarget = {
    sourceRef: effective.target.sourceRef,
    ...(effective.target.sourceKey === undefined ? {} : { sourceKey: effective.target.sourceKey }),
    kind: effective.target.kind,
    displayName: effective.target.displayName,
  }

  const [transferOpen, setTransferOpen] = useState(false)
  const [transferTeams, setTransferTeams] = useState<ArkmeTeam[]>([])
  const [transferTeamRef, setTransferTeamRef] = useState('')
  const [shareHistoryWithTeam, setShareHistoryWithTeam] = useState(true)
  const [keepPersonalMember, setKeepPersonalMember] = useState(true)
  const [keepOldTeamMember, setKeepOldTeamMember] = useState(true)
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferError, setTransferError] = useState('')
  useEffect(() => {
    if (!transferOpen || effective.ownerDisplay?.kind === 'team') return
    const controller = new AbortController()
    void Promise.resolve(callArkme<ArkmeTeam[]>('team.app.teams', {}, controller.signal))
      .then(list => {
        if (!controller.signal.aborted && Array.isArray(list)) {
          const owned = list.filter(t => t.currentUserRole === 'owner')
          setTransferTeams(owned)
          if (owned.length > 0 && !transferTeamRef) setTransferTeamRef(owned[0]!.teamRef)
        }
      }).catch(() => {})
    return () => controller.abort()
  }, [transferOpen, effective.ownerDisplay?.kind, transferTeamRef])

  const submitTransfer = async () => {
    if (transferBusy) return
    const toPersonal = effective.ownerDisplay?.kind === 'team'
    if (!toPersonal && !transferTeamRef) { setTransferError(tr('请选择要转入的团队')); return }
    setTransferBusy(true); setTransferError('')
    try {
      await callArkme<GroupOwnerTransferResult>('group.owner.transfer', {
        sourceRef: actionTarget.sourceRef,
        targetOwnerKind: toPersonal ? 'user' : 'team',
        ...(toPersonal ? { keepOldTeamMember } : { targetTeamRef: transferTeamRef, shareHistoryWithTeam, keepPersonalMember }),
      })
      setTransferOpen(false)
      const authSnapshot = arkmeAuthStore.getSnapshot().auth
      if (authSnapshot?.status === 'authenticated') {
        const accountKey = `${authSnapshot.environment}:${String(authSnapshot.userId)}`
        invalidateTeamWorkspace(accountKey, actionTarget.sourceKey)
        void refreshTeamDirectory(accountKey)
      }
      props.onMembershipChanged(actionTarget)
    } catch (caught) {
      setTransferError(errorMessage(caught))
    } finally {
      setTransferBusy(false)
    }
  }

  const confirmLeaveOrDissolve = useCallback(async () => {
    if (!leaveConfirm || busy) return
    const { target, canDissolve } = leaveConfirm
    const operation = canDissolve ? 'group.dissolve' : 'group.leave'
    leaveControllerRef.current?.abort()
    const controller = new AbortController()
    leaveControllerRef.current = controller
    setBusy(true)
    setLeaveError('')
    try {
      await callArkme<ArkmeGroupCommandResult>(operation, { sourceRef: target.sourceRef }, controller.signal)
      if (!mountedRef.current || controller.signal.aborted || leaveControllerRef.current !== controller) return
      setLeaveConfirm(undefined)
      props.onMembershipChanged(target)
      props.onClose()
    } catch (caught) {
      if (!mountedRef.current || controller.signal.aborted || isArkmeRequestAbort(caught, controller.signal) || leaveControllerRef.current !== controller) return
      const message = errorMessage(caught)
      setLeaveError(message)
      props.onError(message)
    } finally {
      if (leaveControllerRef.current === controller) {
        leaveControllerRef.current = undefined
        if (mountedRef.current) setBusy(false)
      }
    }
  }, [busy, leaveConfirm, props.onClose, props.onError, props.onMembershipChanged])

  const changeMessageDnd = (next: boolean) => {
    const target = { ...actionTarget }
    const targetAccountScope = props.accountScope
    const authAccountAtStart = currentAuthAccountKey()
    const writeKey = `${targetAccountScope ?? ''}:${target.sourceKey ?? target.sourceRef}`
    const onMessageDndUpdated = props.onMessageDndUpdated
    const onError = props.onError
    pendingGroupDndWrites.get(writeKey)?.controller.abort()
    const controller = new AbortController()
    pendingGroupDndWrites.set(writeKey, {
      accountScope: targetAccountScope,
      authAccount: authAccountAtStart,
      controller,
    })
    dndControllerRef.current = controller
    setBusy(true)
    void callArkme<ArkmeGroupNotificationResult>('group.notification.set', {
      sourceRef: target.sourceRef,
      enabled: next,
    }, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (authAccountAtStart !== undefined && currentAuthAccountKey() !== authAccountAtStart) return
      const accepted = onMessageDndUpdated(target, result)
      if (mountedRef.current && dndControllerRef.current === controller) {
        setNotification(current => current.chatNotificationPolicyUpdatedAtMillis > result.chatNotificationPolicyUpdatedAtMillis
          ? current : { ...result, messageDnd: accepted })
      }
    }).catch(caught => {
      if (controller.signal.aborted || isArkmeRequestAbort(caught, controller.signal)) return
      if (authAccountAtStart !== undefined && currentAuthAccountKey() !== authAccountAtStart) return
      if (mountedRef.current && dndControllerRef.current === controller) {
        onError(errorMessage(caught))
      }
    }).finally(() => {
      if (pendingGroupDndWrites.get(writeKey)?.controller === controller) {
        pendingGroupDndWrites.delete(writeKey)
      }
      if (dndControllerRef.current === controller) {
        dndControllerRef.current = undefined
        if (mountedRef.current) setBusy(false)
      }
    })
  }

  const close = () => {
    props.onOpenChange(false)
    props.onClose()
  }

  const entries: MenuEntry[] = [
    ...(effective.isInternalGroup
      ? [{ type: 'label' as const, id: 'internal-team-label', text: tr('团队内部群：{v0}', { v0: effective.internalTeam?.name || '团队' }) }]
      : effective.ownerDisplay?.kind === 'team'
        ? [{ type: 'label' as const, id: 'team-owner-label', text: tr('团队群主：{v0}', { v0: effective.ownerDisplay.name || '团队' }) }]
        : []),
    { type: 'label', id: 'personal-label', text: '个人设置' },
    { id: recognitionAction.id, label: recognitionAction.label, icon: recognitionAction.icon, disabled: recognitionAction.disabled === true },
    ...(recognitionAction.error ? [{ id: 'recognition-error', label: <span role="status">{recognitionAction.error}</span>, disabled: true }] : []),
    { id: 'self-nickname', label: '修改群昵称', icon: <ClientIcon src={icons.selfNickname} size={16} /> },
  ]
  if (props.onPublicSettingsOpen && !effective.isInternalGroup) entries.push({ id: 'public-settings', label: '公开与展示', icon: <ClientIcon src={icons.members} size={16} /> })
  if (props.onCopyLink) entries.push({ id: 'copy-group-link', label: '复制群聊链接', icon: <ClientIcon src={icons.members} size={16} /> })
  entries.push({
    id: 'message-dnd',
    label: <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ flex: 1 }}>{tr("消息免打扰")}</span>
      <MessageDndSwitch checked={messageDnd} busy={busy} onChange={changeMessageDnd} />
    </span>,
    icon: <ClientIcon src={icons.notice} size={16} />,
    disabled: busy,
  })
  const polishStatus = localAiPolishSettings === undefined
    ? aiPolishLoadState === 'error' ? '加载失败' : '读取中'
    : localAiPolishSettings.enabled ? localAiPolishSettings.activeRuleName || '已开启' : '不润色'
  if (props.source.accessKind !== 'team_delegation' || localAiPolishSettings !== undefined || aiPolishLoadState === 'error') entries.push({
    id: 'ai-polish',
    label: <span
      data-arkme-group-ai-polish-entry="true"
      style={{ display: 'flex', alignItems: 'center', gap: 8 }}
      onClick={(event?: { stopPropagation(): void }) => {
        event?.stopPropagation()
        close()
        props.onAiPolishOpen()
      }}
    ><span style={{ flexShrink: 0 }}>{tr("AI 表达润色")}</span><span style={{ marginLeft: 'auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.secondary, fontSize: 13 }}>{polishStatus}</span><CaretRight size={12} color={colors.secondary} style={{ flexShrink: 0 }} aria-hidden /></span>,
    icon: <MagicWandIcon />,
  })
  const canManage = effective.capabilities ? effective.capabilities.hasGovernanceAccess : (effective.selfRole === 'owner' && effective.selfStatus === 'active')
  const canModerateSpam = effective.capabilities
    ? (effective.capabilities.canManageMembers && effective.capabilities.canWithdrawOthers)
    : (effective.selfRole === 'owner' && effective.selfStatus === 'active')
  const canTransferOwner = effective.canTransferOwner === true || effective.capabilities?.canTransferOwner === true || (!effective.capabilities && effective.selfRole === 'owner' && effective.selfStatus === 'active')
  const canManageRecall = props.source.accessKind !== 'team_delegation' && (snapshot ? canManage
    : props.selfRole && props.selfRole !== 'unknown' ? props.selfRole === 'owner' : props.source.viewerIsGroupOwner === true)
  entries.push(
    { type: 'separator', id: 'management-separator' },
    { id: 'management', label: <span ref={managementFocusRef} style={{ display: 'flex', alignItems: 'center' }}>{tr('群管理')}<CaretRight size={12} color={colors.secondary} style={{ marginLeft: 'auto' }} aria-hidden /></span>,
      icon: <ClientIcon src={icons.rename} size={16} />, disabled: !effective.canRename && !canManage },
  )
  const managementEntries: MenuEntry[] = [
    { id: 'back', label: <span ref={managementFocusRef}>{tr('返回群聊设置')}</span>, icon: <CaretRight size={16} style={{ transform: 'rotate(180deg)' }} aria-hidden /> },
    { type: 'separator', id: 'management-separator' },
    { id: 'rename', label: '修改群名称', icon: <ClientIcon src={icons.rename} size={16} />, disabled: !effective.canRename },
    { id: 'restrictions', label: '禁止加入名单', icon: <Prohibit size={16} aria-hidden />, disabled: !canManage },
    ...(props.onModerationLogsOpen ? [{ id: 'moderation-logs', label: '管理操作记录', icon: <ClientIcon src={icons.members} size={16} />, disabled: !canModerateSpam }] : []),
    ...(canTransferOwner && !effective.isInternalGroup ? [{ id: 'transfer-owner', label: tr(effective.ownerDisplay?.kind === 'team' ? '转回给我个人' : '转让给我的团队'), icon: <ClientIcon src={icons.members} size={16} /> }] : []),
    ...(props.onInternalGroupOpen && effective.ownerDisplay?.kind !== 'team'
      ? [{ id: 'internal-group', label: tr(effective.isInternalGroup ? '转为普通群' : '转为团队内部群'), icon: <ClientIcon src={icons.members} size={16} />, disabled: !canManage }]
      : []),
  ]
  entries.push(
    { type: 'separator', id: 'export-separator' },
    { type: 'label', id: 'export-label', text: '聊天记录' },
    ...(props.onRecallPolicy && canManageRecall ? [recallPolicyMenuItem(props.onRecallPolicy)] : []),
    ...(props.onOfflineContext ? [{ id: 'offline-context', label: tr('线下交流'), icon: <Waveform size={20} aria-hidden /> }] : []),
    ...(props.onLocation ? [{ id: 'location', label: tr('位置'), icon: <MapPin size={20} aria-hidden /> }] : []),
    { id: 'export', label: props.exportBusy
      ? `正在导出${props.exportProcessed > 0 ? ` · ${String(props.exportProcessed)} 条` : ''}`
      : '导出', icon: <DownloadSimple size={20} weight="regular" aria-hidden />, disabled: props.exportBusy },
  )
  if (effective.canLeave || effective.canDissolve) entries.push(
    { type: 'separator', id: 'leave-separator' },
    {
      id: 'leave', danger: true,
      label: <span style={{ color: arkmeTheme.danger }}>{effective.canDissolve ? tr('解散群聊') : tr("退出群聊")}</span>,
      icon: <span style={{ color: arkmeTheme.danger }}><ClientIcon src={icons.exit} size={16} /></span>,
      disabled: busy,
    },
  )

  return <><ArkmeDshMenu
    open={props.open}
    label={tr("群聊设置")}
    conversationAppearance
    align="end"
    portal
    items={managementOpen ? managementEntries : entries}
    onClose={close}
    onSelect={id => {
      if (id === recognitionAction.id) { recognitionAction.invoke(); return }
      if (id === 'management') { if (effective.canRename || canManage) setManagementOpen(true); return }
      if (id === 'back') { setManagementOpen(false); return }
      if (id === 'export') { close(); props.onExport(); return }
      if (id === 'recall-policy') { close(); props.onRecallPolicy?.(); return }
      if (id === 'offline-context') { close(); props.onOfflineContext?.(); return }
      if (id === 'location') { close(); props.onLocation?.(); return }
      if (id === 'self-nickname') { close(); props.onSelfNickname(); return }
      if (id === 'public-settings') { close(); props.onPublicSettingsOpen?.(); return }
      if (id === 'copy-group-link') { close(); props.onCopyLink?.(); return }
      if (id === 'message-dnd') {
        close()
        changeMessageDnd(!messageDnd)
        return
      }
      if (id === 'ai-polish') { close(); props.onAiPolishOpen(); return }
      if (id === 'rename') {
        if (effective.canRename) { close(); props.onRename(actionTarget) }
        return
      }
      if (id === 'restrictions') {
        if (canManage) { close(); props.onRestrictionsOpen() }
        return
      }
      if (id === 'moderation-logs') {
        if (canModerateSpam) { close(); props.onModerationLogsOpen?.() }
        return
      }
      if (id === 'internal-group') {
        if (canManage) {
          close()
          props.onInternalGroupOpen?.(effective.isInternalGroup ? 'unbind' : 'link', effective.internalTeam?.name)
        }
        return
      }
      if (id === 'transfer-owner') {
        if (canTransferOwner) { close(); setShareHistoryWithTeam(true); setKeepPersonalMember(true); setKeepOldTeamMember(true); setTransferError(''); setTransferOpen(true) }
        return
      }
      if (id === 'leave') {
        close()
        setLeaveError('')
        setLeaveConfirm({ target: actionTarget, canDissolve: effective.canDissolve })
      }
    }}
    anchor={<ArkmeConversationHeaderIconButton
      label={tr("群聊设置")}
      buttonRef={props.buttonRef}
      hasPopup
      expanded={props.open}
      busy={props.exportBusy}
      onClick={() => { props.onOpenChange(!props.open) }}
    ><ArkmeConversationMoreIcon /></ArkmeConversationHeaderIconButton>}
  />
    {leaveConfirm && <ArkmeConfirmDialog
      titleId="arkme-group-leave-confirm-title"
      title={leaveConfirm.canDissolve ? tr('解散群聊') : tr('退出群聊')}
      description={leaveConfirm.canDissolve ? tr('解散后将移出群内全部活跃成员及协作团队，且无法恢复，确定解散吗？') : tr('确定要退出群聊吗？')}
      confirmLabel={leaveConfirm.canDissolve ? tr('确认解散') : tr('确认退出')}
      busyLabel={tr('处理中…')}
      confirmTone="danger"
      busy={busy}
      error={leaveError}
      onClose={() => { if (!busy) { setLeaveConfirm(undefined); setLeaveError('') } }}
      onConfirm={() => { void confirmLeaveOrDissolve() }}
    />}
    {transferOpen && createPortal(<div style={styles.dialogScrim} role="presentation" onMouseDown={e => { if (e.target === e.currentTarget && !transferBusy) setTransferOpen(false) }}>
      <div role="dialog" aria-modal="true" style={styles.dialog}>
        <h3 style={styles.dialogTitle}>{tr(effective.ownerDisplay?.kind === 'team' ? '将群主转回给我个人' : '转让群主给我的团队')}</h3>
        {effective.ownerDisplay?.kind !== 'team' ? <div style={{ display: 'grid', gap: 10 }}>
          {transferTeams.length === 0
            ? <p style={{ fontSize: 13, color: colors.secondary, margin: 0 }}>{tr('你目前没有作为创建者拥有的团队，无法转给团队。')}</p>
            : <>
              <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                <span>{tr('选择接收团队')}</span>
                <select value={transferTeamRef} disabled={transferBusy} style={styles.dialogInput} onChange={e => setTransferTeamRef(e.target.value)}>
                  {transferTeams.map(t => <option key={t.teamRef} value={t.teamRef}>{t.name} (@{t.jotmoId})</option>)}
                </select>
              </label>
              <fieldset style={{ border: `1px solid ${colors.border}`, borderRadius: 8, padding: 10, margin: 0, display: 'grid', gap: 8 }}>
                <legend style={{ fontSize: 12, color: colors.secondary, padding: '0 4px' }}>{tr('历史消息可见范围')}</legend>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input type="radio" name="share-history" checked={shareHistoryWithTeam} disabled={transferBusy} onChange={() => setShareHistoryWithTeam(true)} />
                  <span>{tr('所有历史消息一并转给团队（默认）')}</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input type="radio" name="share-history" checked={!shareHistoryWithTeam} disabled={transferBusy} onChange={() => setShareHistoryWithTeam(false)} />
                  <span>{tr('仅开放转让后新消息')}</span>
                </label>
              </fieldset>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={keepPersonalMember} disabled={transferBusy} style={{ marginTop: 3 }} onChange={e => setKeepPersonalMember(e.target.checked)} />
                <span style={{ display: 'grid', gap: 2 }}>
                  <span>{tr('保留我的个人群成员身份')}</span>
                  <span style={{ fontSize: 11, color: colors.secondary, lineHeight: 1.5 }}>{tr('默认开启以保留移动推送与个人发言切换，侧边栏仅在团队通道保留唯一入口；关闭后将退出个人成员身份，不再接收个人推送与个人发言。')}</span>
                </span>
              </label>
            </>}
        </div> : <div style={{ display: 'grid', gap: 10 }}>
          <p style={{ fontSize: 13, color: colors.secondary, margin: 0 }}>{tr('转回个人后，你将成为该群聊的个人群主。')}</p>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={keepOldTeamMember} disabled={transferBusy} onChange={e => setKeepOldTeamMember(e.target.checked)} />
            <span>{tr('原群主团队保留为参与团队')}</span>
          </label>
        </div>}
        {transferError && <p role="alert" style={{ color: arkmeTheme.danger, fontSize: 12, margin: '8px 0 0' }}>{transferError}</p>}
        <div style={styles.dialogActions}>
          <button type="button" style={{ ...styles.dialogButton, background: colors.subtle, color: colors.text }} disabled={transferBusy} onClick={() => setTransferOpen(false)}>{tr('取消')}</button>
          <button type="button" style={{ ...styles.dialogButton, background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction }} disabled={transferBusy || (effective.ownerDisplay?.kind !== 'team' && !transferTeamRef)} onClick={() => { void submitTransfer() }}>{tr(transferBusy ? '处理中…' : '确认转让')}</button>
        </div>
      </div>
    </div>, document.body)}
  </>
}

export function RenameDialog(props: {
  source: ArkmeGroupActionTarget | undefined
  open: boolean
  onClose: () => void
  onSourceProjectionUpdated: (source: ArkmeSourceItem) => void
  onError: (message: string) => void
}) {
  useArkmeLocale()
  const [title, setTitle] = useState(props.source?.displayName ?? '')
  const [busy, setBusy] = useState(false)
  const controllerRef = useRef<AbortController>()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    controllerRef.current?.abort()
    controllerRef.current = undefined
    setBusy(false)
    if (props.open && props.source !== undefined) setTitle(props.source.displayName)
  }, [props.open, props.source?.sourceRef, props.source?.displayName])

  const source = props.source
  if (!props.open || source === undefined) return null
  return <div style={styles.dialogScrim} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) props.onClose()
  }}>
    <section style={styles.dialog} role="dialog" aria-modal="true" aria-label={tr("重命名")}>
      <h3 style={styles.dialogTitle}>{tr("重命名")}</h3>
      <input
        style={styles.dialogInput}
        value={title}
        maxLength={80}
        autoFocus
        aria-label={tr("群聊名称")}
        disabled={busy}
        onChange={event => { setTitle(event.target.value) }}
      />
      <div style={styles.dialogActions}>
        <button data-arkme-feedback="neutral" type="button" style={{ ...styles.dialogButton, background: colors.subtle, color: colors.text }} disabled={busy} onClick={props.onClose}>{tr("取消")}</button>
        <button data-arkme-feedback="primary"
          type="button"
          style={{ ...styles.dialogButton, background: colors.primary, color: arkmeTheme.foreground, opacity: busy || title.trim() === '' ? .55 : 1 }}
          disabled={busy || title.trim() === ''}
          onClick={() => {
            controllerRef.current?.abort()
            const controller = new AbortController()
            controllerRef.current = controller
            setBusy(true)
            void callArkme<ArkmeGroupProjectionResult>('group.rename', {
              sourceRef: source.sourceRef,
              title,
            }, controller.signal)
              .then(result => {
                if (!mountedRef.current || controller.signal.aborted || controllerRef.current !== controller) return
                props.onSourceProjectionUpdated(result.source)
                props.onClose()
              })
              .catch(caught => {
                if (!mountedRef.current || controller.signal.aborted || isArkmeRequestAbort(caught, controller.signal) || controllerRef.current !== controller) return
                props.onError(errorMessage(caught))
              })
              .finally(() => {
                if (controllerRef.current === controller) {
                  controllerRef.current = undefined
                  if (mountedRef.current) setBusy(false)
                }
              })
          }}
        >{tr("保存")}</button>
      </div>
    </section>
  </div>
}
