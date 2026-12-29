import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { tr, useArkmeLocale } from './locale.js'
import { IconNewChatOutlineMedium, IconPlusOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { PhoneCall } from '@phosphor-icons/react/dist/icons/PhoneCall'
import { Microphone } from '@phosphor-icons/react/dist/icons/Microphone'
import { FileText } from '@phosphor-icons/react/dist/icons/FileText'
import { createPortal } from 'react-dom'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkmeNewLongArticleDialog } from './ArkmeNewLongArticleDialog.js'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'

import type { ArkmeBotSummary, ArkmeSourceItem, ArkmeTeam } from '../types.js'
import arkmeBotIconBase64 from '../../assets/icons/cpu-linear.svg'
import arkmeGroupIconBase64 from '../../assets/icons/profile-2user-linear.svg'
import arkmeUserAddIconBase64 from '../../assets/icons/user-add-linear.svg'
import { callArkme } from './api.js'
import { PublicSocialDirectory } from './PublicSocialDirectory.js'
import { ArkmeBotCreateDialog } from './ArkmeBotCreateDialog.js'
import { ArkmeCallSurface } from './ArkmeCallSurface.js'
import { arkmeTheme } from './arkme-theme.js'
import { directorySearchLayout } from './directory-search-layout.js'
import { directRecordingStore } from './recordings/direct-recording-store.js'
import { arkmeUi } from './ui-controller.js'


type QuickAddDialogKind = 'group' | 'call' | 'bot' | 'article'

const style: Record<string, CSSProperties> = {
  // Keep the menu above later sidebar rows without escaping the frame-wide overlay layer.
  anchor: { position: 'relative', zIndex: 10, flex: 'none' },
  // Align the directory action with its search field, retaining the host's
  // icon and feedback tokens. Avoid a background shorthand that resets hover.
  trigger: {
    width: directorySearchLayout.field.height, height: directorySearchLayout.field.height,
    flex: 'none', padding: 0, display: 'grid', placeItems: 'center', boxSizing: 'border-box',
    border: 0, borderRadius: directorySearchLayout.field.borderRadius, backgroundColor: 'var(--dsw-specific-selector, transparent)',
    color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', font: 'inherit', outline: 0,
  },

  overlay: {
    position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', padding: 16,
    boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(19, 22, 26, 0.34))',
    backdropFilter: 'var(--dsw-mask-blur, blur(2px))', WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(2px))',
  },
  dialog: {
    width: 420, maxWidth: 'calc(100vw - 32px)', padding: 16, boxSizing: 'border-box', borderRadius: 12,
    border: '1px solid var(--dsw-alias-border-inverted, rgba(0, 0, 0, 0.04))',
    background: arkmeTheme.menu, color: arkmeTheme.text,
    boxShadow: 'var(--dsw-shadow-lv3, 0 18px 50px rgba(18, 22, 27, 0.24))',
  },
  dialogHeader: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 },
  heading: { flex: 1, margin: 0, fontSize: 18, lineHeight: '25px', fontWeight: 600 },
  close: {
    width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: arkmeTheme.text,
    cursor: 'pointer', font: 'inherit', fontSize: 24, lineHeight: 1,
  },
  label: { display: 'grid', gap: 8, marginBottom: 12, color: arkmeTheme.secondary, fontSize: 13, lineHeight: '18px' },
  input: {
    width: '100%', height: 40, padding: '0 12px', boxSizing: 'border-box', outline: 0,
    border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8,
    background: arkmeTheme.input, color: arkmeTheme.text, font: 'inherit', fontSize: 14,
  },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 20 },
  button: {
    minWidth: 65, height: 36, padding: '0 14px', border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 8, background: 'transparent', color: arkmeTheme.text, cursor: 'pointer', font: 'inherit', fontSize: 14, fontWeight: 500,
  },
  primary: { borderColor: arkmeTheme.primaryAction, background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction },
  error: { margin: '10px 0 0', color: arkmeTheme.danger, fontSize: 12, lineHeight: '18px' },
}

function maskIcon(base64: string, iconStyle: CSSProperties): CSSProperties {
  const source = `url(data:image/svg+xml;base64,${base64})`
  return {
    ...iconStyle,
    display: 'inline-block', background: 'currentColor',
    WebkitMaskImage: source, maskImage: source,
    WebkitMaskPosition: 'center', maskPosition: 'center',
    WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
    WebkitMaskSize: 'contain', maskSize: 'contain',
  }
}

export function ArkmeQuickAddMenu({ onContactAdd, onCreateGroup, onStartCall, onAddBot, onNewDshSession, onAddLongArticle, error,
  anchor, open = true, onClose = () => {}, getAnchorRect, hoverAnchor, recordingAction,
}: {
  onContactAdd(): void
  onCreateGroup(): void
  onStartCall?: () => void
  onAddBot(): void
  onNewDshSession?: (() => void) | undefined
  onAddLongArticle?: (() => void) | undefined
  error?: string
  open?: boolean
  anchor?: ReactNode
  onClose?: () => void
  getAnchorRect?: () => DOMRect | null
  /** Hover entry point: the trigger and the menu stay one hover target. */
  hoverAnchor?: HTMLElement | undefined
  recordingAction?: { label: string; disabled: boolean; onSelect(): void } | undefined
}) {
  const icon = (base64: string) => <span aria-hidden style={maskIcon(base64, { width: 16, height: 16 })} />
  return <span data-arkme-notification-blocking-overlay={open ? 'true' : undefined}>
    <ArkmeActionMenu label={tr("添加")} open={open} anchor={anchor} align="end" onClose={onClose}
      hoverCloseDelayMs={500}
      {...(getAnchorRect === undefined ? {} : { getAnchorRect })}
      {...(hoverAnchor === undefined ? {} : { hoverAnchor })}
      actions={[
        onNewDshSession !== undefined && { id: 'dsh', label: '新建 DSH 会话', icon: <IconNewChatOutlineMedium />, onSelect: onNewDshSession },
        onAddLongArticle !== undefined && { id: 'article', label: '添加长文', icon: <FileText size={16} aria-hidden />, onSelect: onAddLongArticle },
        { id: 'contact', label: '添加联系人', icon: icon(arkmeUserAddIconBase64), onSelect: onContactAdd },
        { id: 'write-email', label: '写邮件', icon: <FileText size={16} aria-hidden />, onSelect: () => arkmeMailMiniApp.open({ route: 'compose' }) },
        { id: 'group', label: '创建群聊', icon: icon(arkmeGroupIconBase64), onSelect: onCreateGroup },
        { id: 'bot', label: '添加 Bot', icon: icon(arkmeBotIconBase64), onSelect: onAddBot },
        onStartCall !== undefined && { id: 'call', label: '发起通话', icon: <PhoneCall size={16} />, onSelect: onStartCall },
        recordingAction !== undefined && { id: 'recording', ...recordingAction, icon: <Microphone size={16} aria-hidden /> },
        error ? { id: 'error', label: <span role="alert">{error}</span>, disabled: true, onSelect: () => {} } : false,
      ]}
    />
  </span>
}

export function ArkmeQuickAddButton({
  accountScope,
  onContactAdd,
  onSourceCreated,
  onBotCreated,
  onNewDshSession,
  longArticleAccountKey,
  recordingAccountKey,
  notificationActivationRevision = 0,
  onBlockingOverlayChange,
}: {
  accountScope?: string | undefined
  onContactAdd(): void
  onSourceCreated(source: ArkmeSourceItem): void | Promise<void>
  onBotCreated?(bot: ArkmeBotSummary): void | Promise<void>
  onNewDshSession?: (() => void) | undefined
  /** Conversation-directory shortcut; the destination is always send-to-self. */
  longArticleAccountKey?: string | undefined
  /** Offered by the conversation directory, using its authenticated account scope. */
  recordingAccountKey?: string | undefined
  notificationActivationRevision?: number
  onBlockingOverlayChange?(open: boolean): void
}) {
  useArkmeLocale()
  const [menuMode, setMenuMode] = useState<'hover' | 'pinned'>()
  const menuOpen = menuMode !== undefined
  const closeMenu = () => setMenuMode(undefined)
  const [menuError, setMenuError] = useState('')
  // Only phase changes affect this menu; microphone levels and elapsed time do not.
  const recordingPhase = useSyncExternalStore(directRecordingStore.subscribe, () => {
    const state = directRecordingStore.getSnapshot()
    return recordingAccountKey && state.accountKey === recordingAccountKey ? state.phase : undefined
  }, () => undefined)
  const recordingScope = useRef<{ accountKey: string | undefined; active: boolean }>({ accountKey: recordingAccountKey, active: true })
  useEffect(() => {
    const scope = { accountKey: recordingAccountKey, active: true }
    recordingScope.current = scope
    return () => { scope.active = false }
  }, [recordingAccountKey])
  const startRecording = async () => {
    const scope = recordingScope.current
    const state = directRecordingStore.getSnapshot()
    if (!scope.accountKey || state.accountKey !== scope.accountKey) return
    if (state.phase === 'recording') { closeMenu(); arkmeUi.showRecordings(); return }
    if (state.phase !== 'idle') return
    closeMenu(); setMenuError('')
    let error = ''
    try { await directRecordingStore.start(); error = directRecordingStore.getSnapshot().error }
    catch (reason) { error = reason instanceof Error ? reason.message : tr('录音操作失败，请重试') }
    // A permission failure must remain visible even though the floating capture controls close.
    if (error && scope.active && directRecordingStore.getSnapshot().accountKey === scope.accountKey) {
      setMenuError(error); setMenuMode('pinned')
    }
  }
  const [dialogKind, setDialogKind] = useState<QuickAddDialogKind>()
  const [dialogBusy, setDialogBusy] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const restoreCallFocus = useRef(false)
  useEffect(() => {
    if (dialogKind === undefined && restoreCallFocus.current) {
      restoreCallFocus.current = false
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [dialogKind])

  const notificationRevisionRef = useRef(notificationActivationRevision)
  const pendingNotificationDismissRef = useRef(false)
  const blockingOverlayOpen = menuOpen || dialogKind !== undefined


  useLayoutEffect(() => {
    onBlockingOverlayChange?.(blockingOverlayOpen)
  }, [blockingOverlayOpen, onBlockingOverlayChange])

  useEffect(() => {
    if (notificationRevisionRef.current === notificationActivationRevision) return
    notificationRevisionRef.current = notificationActivationRevision
    pendingNotificationDismissRef.current = true
    closeMenu()
    if (!dialogBusy) {
      pendingNotificationDismissRef.current = false
      setDialogKind(undefined)
    }
  }, [notificationActivationRevision])
  useEffect(() => {
    if (dialogBusy || !pendingNotificationDismissRef.current) return
    pendingNotificationDismissRef.current = false
    setDialogKind(undefined)
  }, [dialogBusy])


  const chooseDialog = (kind: QuickAddDialogKind) => {
    closeMenu()
    setDialogBusy(false)
    setDialogKind(kind)
  }

  const openMenu = () => { setMenuError(''); setMenuMode(current => current ?? 'hover') }

  const menu = <ArkmeQuickAddMenu
      open={menuOpen} onClose={closeMenu}
      hoverAnchor={menuMode === 'hover' ? triggerRef.current ?? undefined : undefined}
      anchor={<button data-arkme-feedback="neutral"
        ref={triggerRef} type="button" aria-label={`${onNewDshSession ? '新建 DSH 会话、' : ''}${longArticleAccountKey ? '添加长文、' : ''}添加联系人、群聊、发起通话或添加 Bot${recordingAccountKey ? '、开始录音' : ''}`} title={tr("添加")}
        aria-haspopup="menu" aria-expanded={menuOpen} style={style.trigger}
        // A click pins an already-hovered menu as well as opening a closed one.
        // Removing hoverAnchor also cancels any pending hover-close timer.
        // Re-entering the trigger must never demote a pinned menu to hover mode.
        onPointerEnter={event => { if (event?.pointerType !== 'touch') openMenu() }}
        onClick={() => { setMenuError(''); setMenuMode('pinned') }}
      ><IconPlusOutlineMedium size={20} aria-hidden /></button>}
      error={menuError}
      recordingAction={recordingAccountKey === undefined ? undefined : {
        label: recordingPhase === 'recording' ? '查看录音' : recordingPhase === 'starting' ? '正在准备录音…'
          : recordingPhase === 'saving' ? '正在保存录音…' : recordingPhase === 'uploading' ? '正在上传录音…' : '开始录音',
        disabled: recordingPhase !== 'idle' && recordingPhase !== 'recording',
        onSelect: () => { void startRecording() },
      }}
      onNewDshSession={onNewDshSession === undefined ? undefined : () => {
        try { onNewDshSession(); setMenuError(''); closeMenu() }
        catch (error) { setMenuError(error instanceof Error ? error.message : '暂时无法新建 DSH 会话，请稍后再试') }
      }}
      onAddLongArticle={longArticleAccountKey === undefined ? undefined : () => { chooseDialog('article') }}
      onContactAdd={() => {
        closeMenu()
        onContactAdd()
      }}
      onCreateGroup={() => { chooseDialog('group') }}
      onStartCall={() => { chooseDialog('call') }}
      onAddBot={() => { chooseDialog('bot') }}
    />
  return <div ref={anchorRef} style={style.anchor}>
    {menu}
    {dialogKind === 'article' && longArticleAccountKey && (() => {
      const dialog = <ArkmeNewLongArticleDialog accountKey={longArticleAccountKey} onClose={() => {
        restoreCallFocus.current = true; setDialogKind(undefined)
      }} />
      return typeof document !== 'undefined' && document.body ? createPortal(dialog, document.body) : dialog
    })()}
    {dialogKind === 'call' && <ArkmeCallSurface presentation="dialog" initialPickerOpen onClose={() => {
      pendingNotificationDismissRef.current = false
      restoreCallFocus.current = true
      setDialogKind(undefined)
    }} />}
    {dialogKind === 'group' && <ArkmeGroupCreateDialog
      key={accountScope ?? recordingAccountKey ?? longArticleAccountKey}
      accountScope={accountScope ?? recordingAccountKey ?? longArticleAccountKey}
      onClose={() => {
        pendingNotificationDismissRef.current = false
        setDialogBusy(false)
        setDialogKind(undefined)
        triggerRef.current?.focus()
      }}
      onBusyChange={setDialogBusy}
      onSourceCreated={onSourceCreated}
    />}
    {dialogKind === 'bot' && <ArkmeBotCreateDialog
      onClose={() => {
        pendingNotificationDismissRef.current = false
        setDialogBusy(false)
        setDialogKind(undefined)
        triggerRef.current?.focus()
      }}
      onBusyChange={setDialogBusy}
      {...(onBotCreated === undefined ? {} : { onBotCreated })}
    />}
  </div>
}

export function ArkmeGroupCreateDialog({ onClose, onSourceCreated, onBusyChange, accountScope }: {
  accountScope?: string | undefined
  onClose(): void
  onSourceCreated(source: ArkmeSourceItem): void | Promise<void>
  onBusyChange?(busy: boolean): void
}) {
  useArkmeLocale()
  const [name, setName] = useState('')
  const [isPublic, setPublic] = useState(true), [introduction, setIntroduction] = useState(''), [browsing, setBrowsing] = useState(false)
  const nonInternalPublicRef = useRef(true)
  const [memberTeams, setMemberTeams] = useState<ArkmeTeam[]>([])
  const [manageableTeams, setManageableTeams] = useState<ArkmeTeam[]>([])
  const [groupOwnershipChoice, setGroupOwnershipChoice] = useState('') // "" | "internal:<teamRef>" | "owner:<teamRef>"
  const internalTeamRef = groupOwnershipChoice.startsWith('internal:') ? groupOwnershipChoice.slice('internal:'.length) : ''
  const ownerTeamRef = groupOwnershipChoice.startsWith('owner:') ? groupOwnershipChoice.slice('owner:'.length) : ''
  const requestUid = useRef(crypto.randomUUID()), submitting = useRef(false), active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    const controller = new AbortController()
    void Promise.resolve(callArkme<ArkmeTeam[]>('team.app.teams', {}, controller.signal))
      .then(teams => {
        if (!controller.signal.aborted && Array.isArray(teams)) {
          const nonPersonal = teams.filter(t => !t.jotmoId.toLowerCase().startsWith('agyp_'))
          setMemberTeams(nonPersonal)
          setManageableTeams(nonPersonal.filter(t => t.currentUserRole === 'owner' || t.currentUserRole === 'admin'))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [accountScope])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const firstInput = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = typeof document === 'undefined' ? null : document.activeElement
    return () => { if (typeof HTMLElement !== 'undefined' && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  useEffect(() => { if (browsing) dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus(); else firstInput.current?.focus() }, [browsing])
  useEffect(() => { if (busy) dialogRef.current?.focus({ preventScroll: true }) }, [busy])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => {
    if (typeof document === 'undefined') return
    const closeFromKeyboard = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', closeFromKeyboard)
    return () => { document.removeEventListener('keydown', closeFromKeyboard) }
  }, [busy, onClose])

  const submit = async () => {
    const normalizedName = name.trim()
    if (submitting.current || normalizedName === '' || Array.from(introduction).length > 500) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const source = await callArkme<ArkmeSourceItem>('group.create', {
        title: normalizedName,
        clientMutationId: requestUid.current,
        isPublic: internalTeamRef ? false : isPublic,
        introduction,
        ...(internalTeamRef ? { internalTeamRef } : ownerTeamRef ? { ownerTeamRef } : {}),
        ...(accountScope ? { accountScope } : {}),
      })
      if (!active.current) return
      await onSourceCreated(source)
      onClose()
    } catch (caught) {
      if (active.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      submitting.current = false
      if (active.current) setBusy(false)
    }
  }

  return <div
    data-arkme-notification-blocking-overlay="true"
    role="presentation" style={style.overlay}
    onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose() }}
  >
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={browsing ? undefined : 'arkme-quick-add-title'} aria-label={browsing ? tr('浏览公开群聊') : undefined} style={browsing ? { ...style.dialog, width: 960, height: 'min(720px, calc(100vh - 48px))', display: 'flex', flexDirection: 'column', padding: 0 } : { ...style.dialog, maxHeight: 'calc(100vh - 32px)', overflowY: 'auto' }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); return }
      if (event.key !== 'Tab') return
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')
      const first = focusable?.[0], last = focusable?.[focusable.length - 1]
      if (!first) { event.preventDefault(); dialogRef.current?.focus(); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }}>
      {browsing && accountScope ? <PublicSocialDirectory accountScope={accountScope} mode="groups" onBack={() => setBrowsing(false)} backLabel="返回创建群聊" onSourceActivated={async source => { await onSourceCreated(source); onClose() }} /> : <>
      <div style={style.dialogHeader}>
        <h2 id="arkme-quick-add-title" style={style.heading}>{tr("创建群聊")}</h2>
        <ArkmeCloseButton data-arkme-feedback="neutral" type="button" style={style.close} aria-label={tr("关闭")} disabled={busy} onClick={onClose} />
      </div>
      <label style={style.label}>{tr("群聊名称")}<input
          ref={firstInput} style={style.input} value={name} disabled={busy}
          maxLength={80}
          onChange={event => { setName(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void submit() }}
        />
      </label>
      {(memberTeams.length > 0 || manageableTeams.length > 0) && <label style={style.label}>{tr('群聊归属')}
        <select aria-label={tr('群聊归属')} value={groupOwnershipChoice} disabled={busy} style={style.input} onChange={event => {
          const next = event.target.value
          const wasInternal = groupOwnershipChoice.startsWith('internal:')
          const isNextInternal = next.startsWith('internal:')
          if (!wasInternal && isNextInternal) {
            nonInternalPublicRef.current = isPublic
            setPublic(false)
          } else if (wasInternal && !isNextInternal) {
            setPublic(nonInternalPublicRef.current)
          }
          setGroupOwnershipChoice(next)
        }}>
          <option value="">{tr('我（个人普通群）')}</option>
          {memberTeams.length > 0 && <optgroup label={tr('团队内部群（全员为同团队成员）')}>
            {memberTeams.map(team => <option key={`internal:${team.teamRef}`} value={`internal:${team.teamRef}`}>{tr('内部群：{v0}', { v0: team.name })}</option>)}
          </optgroup>}
          {manageableTeams.length > 0 && <optgroup label={tr('团队对外群（团队为群主）')}>
            {manageableTeams.map(team => <option key={`owner:${team.teamRef}`} value={`owner:${team.teamRef}`}>{tr('团队对外群：{v0}', { v0: team.name })}</option>)}
          </optgroup>}
        </select>
        {internalTeamRef !== '' && <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('仅该团队成员可加入；成员离开团队后自动退出，群主仍由你本人担任，群聊固定为私密群。')}</span>}
        {ownerTeamRef !== '' && <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('以团队名义建群后，团队成员均可在团队工作区参与，创建者与管理员共同管理群聊。')}</span>}
      </label>}
      {internalTeamRef === '' && <>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 0', fontSize: 14 }}><input type="checkbox" checked={isPublic} disabled={busy} onChange={event => setPublic(event.currentTarget.checked)} />{tr('公开群聊')}</label>
        <p style={{ ...style.label, marginBottom: 12 }}>{tr(ownerTeamRef ? '公开群可被发现，并展示在所属团队主页的公开群聊中。' : '公开群可以被其他用户发现，并显示在你创建的公开群中。')}</p>
      </>}
      <label style={style.label}>{tr('群介绍（选填）')}<textarea aria-label={tr('群介绍')} value={introduction} disabled={busy} maxLength={1000} style={{ ...style.input, height: 84, padding: '9px 12px', resize: 'vertical' }} onChange={event => setIntroduction(event.currentTarget.value)} /></label>
      <p style={{ ...style.label, textAlign: 'right' }}>{Array.from(introduction).length}/500</p>
      {accountScope && <button type="button" data-arkme-feedback="neutral" style={{ ...style.button, marginTop: 4 }} disabled={busy} onClick={() => setBrowsing(true)}>{tr('浏览公开群聊')}</button>}
      {error !== '' && <div role="alert" style={style.error}>{error}</div>}
      <div style={style.actions}>
        <button data-arkme-feedback="neutral" type="button" style={style.button} disabled={busy} onClick={onClose}>{tr("取消")}</button>
        <button data-arkme-feedback="primary"
          type="button" style={{ ...style.button, ...style.primary }} disabled={busy || name.trim() === '' || Array.from(introduction).length > 500}
          onClick={() => { void submit() }}
        >{busy ? tr("处理中…") : tr("确认")}</button>
      </div>
      </>}
    </div>
  </div>
}
