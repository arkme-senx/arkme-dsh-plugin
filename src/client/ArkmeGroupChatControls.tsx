import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type {
  ArkmeConversationMemberItem,
  ArkmeGroupActionTarget,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupMemberRole,
  ArkmeGroupNotificationResult,
  ArkmeSourceItem,
} from '../types.js'
import { AddMembersDrawer, InviteCollaboratorsDialog } from './ArkmeAddMembersDrawer.js'
import { arkmeInvalidateBotAvatarResolution } from './ArkmeBotAvatarActions.js'
import { GroupAiPolishPanel } from './ArkmeGroupAiPolishPanel.js'
import { GroupJoinRestrictionsPanel } from './ArkmeGroupJoinRestrictionsPanel.js'
import { GroupModerationLogsPanel } from './ArkmeGroupModerationLogsPanel.js'
import { GroupMembersDrawer } from './ArkmeGroupMembersDrawer.js'
import { ArkmeGroupSelfNicknameDialog } from './ArkmeGroupSelfNicknameDialog.js'
import { GroupSettingsMenu, RenameDialog } from './ArkmeGroupSettingsMenu.js'
import { arkmeConversationMembers } from './conversation-members-store.js'
import {
  ArkmeConversationHeaderIconButton,
  ClientIcon,
  errorMessage,
  groupControlIcons as icons,
  groupControlStyles as styles,
  type GroupBotActions,
} from './group-chat-controls-shared.js'
import { copyIdentityShareLink } from './IdentityCopyLinkButton.js'
import { tr, useArkmeLocale } from './locale.js'
import { PublicGroupSettingsDialog } from './PublicSocialDialogs.js'
import { invalidateTeamGroupContext } from './TeamGroupControls.js'
import { TeamInternalGroupDialog } from './TeamInternalGroupDialog.js'
import { arkmeGroupBotsChanged } from './use-group-bots.js'

export {
  ARKME_GROUP_HEADER_ICON_COLOR,
  ARKME_CONVERSATION_HEADER_ACTIONS_STYLE,
  ARKME_CONVERSATION_HEADER_BUTTON_STYLE,
  ARKME_CONVERSATION_SETTINGS_MENU_WIDTH,
  ARKME_CONVERSATION_SETTINGS_MENU_SCRIM_STYLE,
  ARKME_CONVERSATION_SETTINGS_POPOVER_STYLE,
  ARKME_CONVERSATION_SETTINGS_MENU_ROW_STYLE,
  ARKME_CONVERSATION_SETTINGS_MENU_STATUS_STYLE,
  ArkmeConversationMoreIcon,
  ArkmeConversationHeaderIconButton,
  MessageDndSwitch,
} from './group-chat-controls-shared.js'
export { GroupMemberRow, GroupBotRow, GroupMembersDrawer } from './ArkmeGroupMembersDrawer.js'
export { AddMembersDrawer, InviteCollaboratorsDialog } from './ArkmeAddMembersDrawer.js'

export function ArkmeGroupChatControls(props: {
  accountScope: string | undefined
  selfRole?: ArkmeGroupMemberRole | undefined
  membersOpen?: boolean
  onMembersOpenChange?: (open: boolean) => void
  source: ArkmeSourceItem
  overlayHostRef: RefObject<HTMLElement>
  onSourceProjectionUpdated: (source: ArkmeSourceItem) => void
  onMembershipChanged: (target: ArkmeGroupActionTarget) => void
  onMessageDndUpdated: (target: ArkmeGroupActionTarget, result: ArkmeGroupNotificationResult) => boolean
  onMemberOpen: (member: ArkmeConversationMemberItem) => void
  onMemberContextMenu: (member: ArkmeConversationMemberItem, anchorRect: DOMRect) => void
  onMemberHover?: ((member: ArkmeConversationMemberItem, anchor: HTMLElement, side: 'left') => void) | undefined
  aiPolishSettings?: ArkmeGroupAiPolishSnapshot | undefined
  onAiPolishSettingsChanged?: (settings: ArkmeGroupAiPolishSnapshot) => void
  onStatus?: (message: string) => void
  onModerationPurged?: () => void
  onCapabilitiesResolved?: (capabilities: import('../team-group-contract.js').GroupGovernanceCapabilities | undefined) => void
  onError: (message: string) => void
  onExport?: () => void
  onLocation?: () => void
  onOfflineContext?: () => void
  onRecallPolicy?: () => void
  exportBusy?: boolean
  exportProcessed?: number
} & GroupBotActions) {
  useArkmeLocale()
  const [localMembersOpen, setLocalMembersOpen] = useState(false)
  const membersOpen = props.membersOpen ?? localMembersOpen
  const setMembersOpen = (open: boolean) => {
    setLocalMembersOpen(open)
    props.onMembersOpenChange?.(open)
  }
  const [inviteOpen, setInviteOpen] = useState(false)
  const [addMembersOpen, setAddMembersOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [publicSettingsOpen, setPublicSettingsOpen] = useState(false)
  const [aiPolishOpen, setAiPolishOpen] = useState(false)
  const [restrictionsOpen, setRestrictionsOpen] = useState(false)
  const [moderationLogsOpen, setModerationLogsOpen] = useState(false)
  const [internalGroupDialog, setInternalGroupDialog] = useState<{ mode: 'link' | 'unbind'; teamName?: string }>()
  const [selfNicknameOpen, setSelfNicknameOpen] = useState(false)
  const [renameSource, setRenameSource] = useState<ArkmeGroupActionTarget>()
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    setRestrictionsOpen(false)
    setModerationLogsOpen(false)
    setSelfNicknameOpen(false)
    setPublicSettingsOpen(false)
    setInternalGroupDialog(undefined)
  }, [props.source.sourceRef, props.accountScope])
  const reportError = useCallback((message: string) => {
    if (mountedRef.current) props.onError(message)
  }, [props.onError])

  const openMembers = useCallback(() => {
    setSettingsOpen(false)
    setMembersOpen(true)
  }, [props.onMembersOpenChange])

  const overlayHost = props.overlayHostRef.current

  const toggleSettings = useCallback(() => {
    if (settingsOpen) {
      setSettingsOpen(false)
      return
    }
    setMembersOpen(false)
    setAiPolishOpen(false)
    setRestrictionsOpen(false)
    setModerationLogsOpen(false)
    setSettingsOpen(true)
  }, [props.overlayHostRef, settingsOpen])

  const openAiPolish = useCallback(() => {
    setSettingsOpen(false)
    setAiPolishOpen(true)
  }, [])

  const openRestrictions = useCallback(() => {
    setSettingsOpen(false)
    setRestrictionsOpen(true)
  }, [])

  const closeRestrictions = useCallback(() => {
    setRestrictionsOpen(false)
    globalThis.queueMicrotask(() => { settingsButtonRef.current?.focus({ preventScroll: true }) })
  }, [])

  const openModerationLogs = useCallback(() => {
    setSettingsOpen(false)
    setModerationLogsOpen(true)
  }, [])

  const closeModerationLogs = useCallback(() => {
    setModerationLogsOpen(false)
    globalThis.queueMicrotask(() => { settingsButtonRef.current?.focus({ preventScroll: true }) })
  }, [])

  return <>
    <div style={styles.headerActions}>
      <ArkmeConversationHeaderIconButton label={tr("查看群成员")} onClick={openMembers}><ClientIcon src={icons.members} size={24} /></ArkmeConversationHeaderIconButton>
      <GroupSettingsMenu
        accountScope={props.accountScope}
        selfRole={props.selfRole}
        key={JSON.stringify([props.accountScope, props.source.sourceRef])}
        source={props.source}
        open={settingsOpen}
        buttonRef={settingsButtonRef}
        onOpenChange={open => {
          if (open) toggleSettings()
          else setSettingsOpen(false)
        }}
        aiPolishSettings={props.aiPolishSettings}
        onAiPolishSettingsChanged={settings => { props.onAiPolishSettingsChanged?.(settings) }}
        onClose={() => { setSettingsOpen(false) }}
        onRename={setRenameSource}
        onSelfNickname={() => { setSelfNicknameOpen(true) }}
        {...(props.accountScope ? { onPublicSettingsOpen: () => setPublicSettingsOpen(true) } : {})}
        {...(props.accountScope ? { onCopyLink: () => { void copyIdentityShareLink(props.accountScope!, { kind: 'source', sourceRef: props.source.sourceRef }).then(() => props.onStatus?.(tr('链接已复制'))).catch(error => reportError(errorMessage(error))) } } : {})}
        onAiPolishOpen={openAiPolish}
        onRestrictionsOpen={openRestrictions}
        onModerationLogsOpen={openModerationLogs}
        {...(props.onCapabilitiesResolved ? { onCapabilitiesResolved: props.onCapabilitiesResolved } : {})}
        {...(props.accountScope ? { onInternalGroupOpen: (mode = 'link', teamName) => setInternalGroupDialog({ mode, ...(teamName ? { teamName } : {}) }) } : {})}
        onSourceProjectionUpdated={props.onSourceProjectionUpdated}
        onMembershipChanged={props.onMembershipChanged}
        onMessageDndUpdated={props.onMessageDndUpdated}
        onError={reportError}
        onExport={() => { props.onExport?.() }}
        {...(props.onLocation ? { onLocation: props.onLocation } : {})}
        {...(props.onOfflineContext ? { onOfflineContext: props.onOfflineContext } : {})}
        {...(props.onRecallPolicy ? { onRecallPolicy: props.onRecallPolicy } : {})}
        exportBusy={props.exportBusy === true}
        exportProcessed={props.exportProcessed ?? 0}
      />
    </div>
    {internalGroupDialog && props.accountScope && <TeamInternalGroupDialog
      accountKey={props.accountScope}
      target={internalGroupDialog.mode === 'unbind'
        ? { mode: 'unbind', source: props.source, ...(internalGroupDialog.teamName ? { internalTeamName: internalGroupDialog.teamName } : {}) }
        : { mode: 'link', source: props.source }}
      onCompleted={() => {
        if (props.accountScope) invalidateTeamGroupContext(props.accountScope, props.source.sourceRef)
        props.onMembershipChanged({
          sourceRef: props.source.sourceRef,
          ...(props.source.sourceKey === undefined ? {} : { sourceKey: props.source.sourceKey }),
          kind: 'group_chat',
          displayName: props.source.displayName,
        })
      }}
      onClose={() => { setInternalGroupDialog(undefined); settingsButtonRef.current?.focus({ preventScroll: true }) }}
    />}
    {overlayHost !== null && createPortal(<>
      <GroupAiPolishPanel
        source={props.source}
        open={aiPolishOpen}
        initialSettings={props.aiPolishSettings}
        onClose={() => { setAiPolishOpen(false) }}
        onSettingsChanged={settings => { props.onAiPolishSettingsChanged?.(settings) }}
        onError={reportError}
      />
      <GroupJoinRestrictionsPanel
        source={props.source}
        open={restrictionsOpen}
        onClose={closeRestrictions}
        onStatus={message => { props.onStatus?.(message) }}
      />
      <GroupModerationLogsPanel
        source={props.source}
        open={moderationLogsOpen}
        onClose={closeModerationLogs}
        onStatus={message => { props.onStatus?.(message) }}
        {...(props.onModerationPurged ? { onPurged: props.onModerationPurged } : {})}
      />
      {membersOpen && <GroupMembersDrawer
        source={props.source}
        open={membersOpen}
        accountScope={props.accountScope}
        onClose={() => { setMembersOpen(false) }}
        onAdd={() => { setInviteOpen(true) }}
        onMemberOpen={props.onMemberOpen}
        onMemberContextMenu={props.onMemberContextMenu}
        onMemberHover={props.onMemberHover}
        onBotOpen={props.onBotOpen}
        onBotContextMenu={props.onBotContextMenu}
        onBotHover={props.onBotHover}
        onError={reportError}
      />}
      <InviteCollaboratorsDialog
        source={props.source}
        open={inviteOpen}
        onClose={() => { setInviteOpen(false) }}
        onAddMembers={() => { setAddMembersOpen(true) }}
        onError={reportError}
      />
      <AddMembersDrawer
        key={JSON.stringify([props.accountScope, props.source.sourceRef])}
        source={props.source}
        accountScope={props.accountScope}
        open={addMembersOpen}
        onClose={() => { setAddMembersOpen(false) }}
        onAdded={() => {
          arkmeConversationMembers.invalidate(props.accountScope, props.source)
          if (props.accountScope !== undefined) arkmeInvalidateBotAvatarResolution(props.accountScope, props.source.sourceRef)
          arkmeGroupBotsChanged(props.accountScope, props.source.sourceRef)
        }}
        onError={reportError}
      />
      {selfNicknameOpen && <ArkmeGroupSelfNicknameDialog
        key={JSON.stringify([props.accountScope, props.source.sourceRef])}
        source={props.source} accountScope={props.accountScope}
        onClose={() => { setSelfNicknameOpen(false); settingsButtonRef.current?.focus({ preventScroll: true }) }}
        onSaved={() => { props.onStatus?.('群昵称已修改') }}
      />}
      <RenameDialog
        source={renameSource}
        open={renameSource !== undefined}
        onClose={() => { setRenameSource(undefined) }}
        onSourceProjectionUpdated={props.onSourceProjectionUpdated}
        onError={reportError}
      />
      {publicSettingsOpen && props.accountScope && <PublicGroupSettingsDialog key={`${props.accountScope}:${props.source.sourceRef}`} accountScope={props.accountScope} sourceRef={props.source.sourceRef} onClose={() => { setPublicSettingsOpen(false); settingsButtonRef.current?.focus({ preventScroll: true }) }} onSaved={() => props.onStatus?.(tr('公开展示设置已保存'))} />}
    </>, overlayHost)}
  </>
}
