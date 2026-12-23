// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：左下角头像菜单登录设备管理切换为拉起官方系统小程序 account-devices)
import { LoginDeviceEntry } from './ArkmeLoginDevices.js'
import { currentClientVersionCode, formatProductVersion } from './product-version.js'
import { IdentityCopyLinkButton } from './IdentityCopyLinkButton.js'
import { ArkmeDeviceLockIcon } from './ArkmeDeviceLockIcon.js'
import { ExploreNavigation } from './explore/ExploreNavigation.js'
import { usePhoneBindingStatus, socialAccessStore } from './social-access-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ChatCircleText } from '@phosphor-icons/react/dist/icons/ChatCircleText'
import { CalendarBlank } from '@phosphor-icons/react/dist/icons/CalendarBlank'
import { ListChecks } from '@phosphor-icons/react/dist/icons/ListChecks'
import { PhoneCall } from '@phosphor-icons/react/dist/icons/PhoneCall'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { Waveform } from '@phosphor-icons/react/dist/icons/Waveform'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Database } from '@phosphor-icons/react/dist/icons/Database'
import { GearSix } from '@phosphor-icons/react/dist/icons/GearSix'
import { DownloadSimple } from '@phosphor-icons/react/dist/icons/DownloadSimple'
import { GlobeHemisphereWest } from '@phosphor-icons/react/dist/icons/GlobeHemisphereWest'
import { AddressBook } from '@phosphor-icons/react/dist/icons/AddressBook'
import { FileText } from '@phosphor-icons/react/dist/icons/FileText'
import { DotsThree } from '@phosphor-icons/react/dist/icons/DotsThree'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
import { PushPin } from '@phosphor-icons/react/dist/icons/PushPin'
import { resolveSceneThemeTokens, type UserShortcutPin } from '../team-phase1-contract.js'
import { hydrateShortcutPins, isShortcutPinned, openShortcutPinTarget, readShortcutPinsState, removeShortcutPinById, subscribeShortcutPins, toggleShortcutPin } from './team-phase1/team-shortcut-pins-store.js'
import type { ArkmeTeam } from '../types.js'
import type { Icon } from '@phosphor-icons/react/lib'
import type { ArkmeUserProfile, ArkmeUserProfileSnapshot } from '../types.js'
import pluginManifest from '../../package.json' with { type: 'json' }
import { useArkmeBrand } from './product-brand.js'
import { ArkmeJiwoBrandMark } from './ArkmeJiwoBrandMark.js'
import { useProfileRevision } from './profile-change-store.js'
import { ArkmeMembershipDialog } from './ArkmeMembershipDialog.js'
import { ArkmeAccountUsage } from './ArkmeAccountUsage.js'
import { membershipLabel, membershipDescription, useMembership } from './arkme-membership.js'
import { callArkme } from './api.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmePersonalDayCalendar } from './ArkmePersonalDayCalendar.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAppUpdateStore, hasPendingDesktopUpdate } from './app-update-store.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmeSourceIdentityKey } from './source-identity.js'
import { computeDelegatedTeamGroupBadgeCount, readTeamDirectory, subscribeTeamDirectory } from './team-conversation-directory.js'
import { arkmeUi } from './ui-controller.js'
import { openDocsTarget } from './docs-open.js'
import { ARKME_NAVIGATION_WIDTH, ARKME_PROFILE_AVATAR_SIZE } from './arkme-layout.js'
import { arkmeTheme as theme } from './arkme-theme.js'
import { directRecordingStore } from './recordings/direct-recording-store.js'
import { ArkmeRecordingNavigationHint } from './recordings/ArkmeRecordingNavigationHint.js'
import { useRecordingBreathStyle } from './recordings/recording-breath.js'
import { useArkmeNavigationTooltip } from './ArkmeNavigationTooltip.js'
import { arkoWorkroomsStore } from './arko-workrooms-store.js'
import { useHarnessActivity } from './use-harness-activity.js'

export interface ArkmeProductNavigationProps {
  compact: boolean
  hosted?: boolean
  taskExpanded?: boolean
  hidden?: boolean
  locked?: boolean
  currentSessionId?: string | undefined
}

type NavigationItem = {
  id: 'conversations' | 'contacts' | 'calls' | 'recordings' | 'calendar' | 'arrangements' | 'world' | 'explore' | 'docs' | 'extensions'
  label: string
  icon: Icon
}

const items: NavigationItem[] = [
  { id: 'conversations', get label() { return tr("对话") }, icon: ChatCircleText },
  { id: 'contacts', get label() { return tr("联系人") }, icon: AddressBook },
  { id: 'calls', get label() { return tr("通话") }, icon: PhoneCall },
  { id: 'recordings', get label() { return tr("录音") }, icon: Waveform },
  { id: 'calendar', get label() { return tr("日历") }, icon: CalendarBlank },
  { id: 'arrangements', get label() { return tr("安排") }, icon: ListChecks },
  { id: 'world', get label() { return tr("世界") }, icon: GlobeHemisphereWest },
  { id: 'explore', get label() { return tr("探索") }, icon: GlobeHemisphereWest },
  { id: 'docs', get label() { return tr("文档") }, icon: FileText },
  { id: 'extensions', get label() { return tr("市集") }, icon: PuzzlePiece },
]

const CORE_IDS = new Set<NavigationItem['id']>(['conversations', 'contacts', 'recordings', 'calendar', 'docs'])
const MORE_ITEMS = items.filter(item => !CORE_IDS.has(item.id))

const styles: Record<string, CSSProperties> = {
  rail: {
    position: 'relative',
    width: ARKME_NAVIGATION_WIDTH,
    minWidth: ARKME_NAVIGATION_WIDTH,
    height: '100%',
    padding: '24px 8px 14px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
    borderRight: `1px solid ${theme.borderSoft}`,
    background: theme.sidebar,
    color: theme.text,
  },
  compactRail: {
    width: '100%',
    minWidth: 0,
    height: 58,
    padding: '6px 10px',
    flexDirection: 'row',
    alignItems: 'center',
    borderRight: 0,
    borderBottom: `1px solid ${theme.borderSoft}`,
  },
  hostedRail: {
    width: '100%', minWidth: 0, padding: '28px 8px 12px', borderRight: 0,
  },
  taskExpandedRail: { width: ARKME_NAVIGATION_WIDTH, minWidth: ARKME_NAVIGATION_WIDTH },
  brand: {
    width: '100%', minHeight: 44, flex: 'none', display: 'flex', flexDirection: 'column',
    alignItems: 'center', justifyContent: 'flex-start', gap: 2,
    overflow: 'visible', borderRadius: 10, background: 'transparent',
  },
  brandVersion: { color: theme.tertiary, fontSize: 10, lineHeight: '13px', whiteSpace: 'nowrap' },
  primary: {
    minHeight: 0, flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
    // Keep keyboard focus outlines inside the scroll viewport.
    margin: '-4px -4px', padding: '4px', overflowY: 'auto', scrollbarWidth: 'none',
  },
  button: {
    position: 'relative',
    width: 36,
    minWidth: 36,
    minHeight: 36,
    height: 36,
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    border: 0,
    borderRadius: 10,
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    boxShadow: 'none',
  },
  compactButton: { width: 'auto', minWidth: 0, minHeight: 42, height: 42, flex: 1, flexDirection: 'row', gap: 6, padding: '0 8px', borderRadius: 12 },
  activeButton: { background: theme.active, color: theme.text },
  icon: { position: 'relative', display: 'inline-flex' },
  unreadIndicator: {
    position: 'absolute', top: -7, right: -10, minWidth: 16, height: 16,
    padding: '0 4px', boxSizing: 'border-box', display: 'inline-flex',
    alignItems: 'center', justifyContent: 'center', borderRadius: 8,
    background: theme.danger, color: theme.onPrimaryAction, boxShadow: `0 0 0 2px ${theme.sidebar}`,
    fontSize: 10, fontWeight: 600, lineHeight: '16px', fontVariantNumeric: 'tabular-nums',
  },
  label: { fontSize: 11, lineHeight: '15px', whiteSpace: 'nowrap' },
}

/** Arkme-owned navigation rendered wholly inside the plugin surface. */
export function ArkmeProductNavigation({
  compact, hosted = false, taskExpanded = false, hidden = false, locked = false, currentSessionId,
}: ArkmeProductNavigationProps) {
  useArkmeLocale()
  const brand = useArkmeBrand()
  usePhoneBindingStatus()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const appUpdate = useSyncExternalStore(arkmeAppUpdateStore.subscribe, arkmeAppUpdateStore.getSnapshot, arkmeAppUpdateStore.getSnapshot)
  const directory = useSyncExternalStore(
    arkmeChatDirectory.subscribe,
    arkmeChatDirectory.getConversationSnapshot,
    arkmeChatDirectory.getConversationSnapshot,
  )
  const [profileOpen, setProfileOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreTriggerRef = useRef<HTMLButtonElement>(null)
  const morePopoverRef = useRef<HTMLDivElement>(null)
  const [railTeams, setRailTeams] = useState<ArkmeTeam[]>([])
  const lockAvailable = typeof window !== 'undefined'
    && (window as Window & { arkmeDesktop?: { deviceLock?: { version?: number } } }).arkmeDesktop?.deviceLock?.version === 1
  const [lockBusy, setLockBusy] = useState(false)
  const [lockError, setLockError] = useState('')
  const lockCurrentDevice = async () => {
    if (lockBusy) return
    setLockBusy(true); setLockError('')
    try { await callArkme('device.lock.lock'); setProfileOpen(false) }
    catch (error) { setLockError(error instanceof Error ? error.message : '锁定失败，请重试') }
    finally { setLockBusy(false) }
  }
  const navigationHint = useArkmeNavigationTooltip(!compact && !hidden)
  const [docsOpenError, setDocsOpenError] = useState('')
  const [membershipOpenScope, setMembershipOpenScope] = useState<string>()
  const memberUserId = authState.auth?.status === 'authenticated' ? authState.auth.userId : undefined
  const memberScope = authState.auth?.status === 'authenticated' ? `${authState.auth.environment}:${memberUserId}` : undefined
  const harnessActivity = useHarnessActivity(locked || hidden ? undefined : memberScope)
  const arkoWorkrooms = useSyncExternalStore(arkoWorkroomsStore.subscribe, arkoWorkroomsStore.getSnapshot, arkoWorkroomsStore.getSnapshot)
  const cloudWorkroomSummary = !locked && !hidden && memberScope !== undefined && arkoWorkrooms.accountKey === memberScope
    ? arkoWorkrooms.cloudSummary
    : undefined
  const hasPendingHarnessTask = (harnessActivity?.pending.length ?? 0) > 0 || (cloudWorkroomSummary?.waitingUserCount ?? 0) > 0
  const hasRunningHarnessTask = (harnessActivity?.running.length ?? 0) > 0 || (cloudWorkroomSummary?.runningCount ?? 0) > 0
  const recording = useSyncExternalStore(directRecordingStore.subscribe, directRecordingStore.getSnapshot, directRecordingStore.getSnapshot)
  const isRecording = !locked && !hidden && memberScope !== undefined
    && recording.accountKey === memberScope && recording.phase === 'recording'
  const recordingBreathStyle = useRecordingBreathStyle(isRecording, recording.startedAt)
  const recordingButtonRef = useRef<HTMLButtonElement>(null)
  const recordingHintId = useId()
  const [recordingHintOpen, setRecordingHintOpen] = useState(false)
  useEffect(() => { setRecordingHintOpen(false) }, [memberScope, isRecording])
  useEffect(() => {
    if (!recordingHintOpen) return
    const hide = () => setRecordingHintOpen(false)
    window.addEventListener('blur', hide)
    window.addEventListener('focus', hide)
    document.addEventListener('visibilitychange', hide)
    document.addEventListener('pointercancel', hide, true)
    document.addEventListener('pointerleave', hide)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('focus', hide)
      document.removeEventListener('visibilitychange', hide)
      document.removeEventListener('pointercancel', hide, true)
      document.removeEventListener('pointerleave', hide)
    }
  }, [recordingHintOpen])
  const membership = useMembership(memberScope, memberUserId, profileOpen)
  const [profile, setProfile] = useState<ArkmeUserProfile>()
  const profileRevision = useProfileRevision()
  const profileTriggerRef = useRef<HTMLButtonElement>(null)
  const profilePopoverRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (authState.auth?.status !== 'authenticated') { setProfile(undefined); return }
    let active = true
    const controller = new AbortController()
    void callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal)
      .then(async snapshot => snapshot.profile === null
        ? await callArkme<ArkmeUserProfileSnapshot>('user.profile.refresh', undefined, controller.signal)
        : snapshot)
      .then(snapshot => { if (active && snapshot.profile !== null) setProfile(snapshot.profile) })
      .catch(() => undefined)
    return () => { active = false; controller.abort() }
  }, [authState.auth?.status, authState.auth?.status === 'authenticated' ? authState.auth.userId : undefined, profileRevision])
  useEffect(() => {
    if (!profileOpen) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (profileTriggerRef.current?.contains(event.target) || profilePopoverRef.current?.contains(event.target)) return
      setProfileOpen(false)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileOpen(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [profileOpen])
  useEffect(() => {
    if ((ui.notificationActivationRevision ?? 0) > 0) setProfileOpen(false)
  }, [ui.notificationActivationRevision])
  const activeId = locked ? 'conversations'
    : ui.mode === 'login' ? undefined
    : ui.mode === 'team-hub' ? 'team'
    : ui.calendarOpen === true ? 'calendar'
    : ui.mode === 'arrangements' ? 'arrangements'
    : ui.mode === 'extensions' ? 'extensions'
    : ui.mode === 'world' ? 'world'
    : ui.mode === 'explore' || ui.mode === 'statistics' ? 'explore'
    : ui.mode === 'calls' ? 'calls'
    : ui.mode === 'recordings' || ui.mode === 'recording-favorites' || ui.mode === 'recognized-speakers' || ui.mode === 'voiceprint' ? 'recordings'
      : ui.mode === 'source' && ui.productMode === 'contacts' ? 'contacts' : 'conversations'
  // Utility pages also highlight Conversations, but hide its directory/header.
  // Only relinquish the native fallback when the adapted conversation UI is active.
  const conversationDragActive = !hidden && !locked && activeId === 'conversations'
    && (ui.mode === 'source' || ui.mode === 'bot' || ui.mode === 'arko' || ui.mode === 'arko-home' || ui.mode === 'harness' || ui.mode === 'dingtalk-archive')
  const windowDragMode = conversationDragActive ? 'conversation'
    : !hidden && !locked && activeId === 'extensions' ? 'marketplace' : 'fallback'
  const authenticatedAccountScope = authState.auth?.status === 'authenticated'
    ? `${authState.auth.environment}:${String(authState.auth.userId)}`
    : ''
  const teamDirectory = useSyncExternalStore(
    subscribeTeamDirectory,
    () => readTeamDirectory(authenticatedAccountScope),
    () => readTeamDirectory(authenticatedAccountScope),
  )
  const shortcutPins = useSyncExternalStore(
    subscribeShortcutPins,
    () => readShortcutPinsState(authenticatedAccountScope),
    () => readShortcutPinsState(authenticatedAccountScope),
  )
  useEffect(() => {
    setRailTeams([])
    if (!authenticatedAccountScope || locked) return
    void hydrateShortcutPins(authenticatedAccountScope)
    const controller = new AbortController()
    const loadTeams = () => {
      void callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: authenticatedAccountScope }, controller.signal)
        .then(list => { if (!controller.signal.aborted && Array.isArray(list)) setRailTeams(list) })
        .catch(() => undefined)
    }
    loadTeams()
    const onMembershipChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ accountKey?: string; teams?: ArkmeTeam[] }>).detail
      if (detail?.accountKey !== authenticatedAccountScope) return
      if (Array.isArray(detail.teams)) {
        setRailTeams(detail.teams)
      } else {
        loadTeams()
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('arkme:team-membership-changed', onMembershipChanged)
    }
    return () => {
      controller.abort()
      if (typeof window !== 'undefined') {
        window.removeEventListener('arkme:team-membership-changed', onMembershipChanged)
      }
    }
  }, [authenticatedAccountScope, locked])
  useEffect(() => {
    if (!moreOpen || typeof document === 'undefined') return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (moreTriggerRef.current?.contains(event.target) || morePopoverRef.current?.contains(event.target)) return
      setMoreOpen(false)
    }
    const dismissEsc = (event: KeyboardEvent) => { if (event.key === 'Escape') setMoreOpen(false) }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', dismissEsc)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', dismissEsc)
    }
  }, [moreOpen])
  const visibleCoreItems = (compact || locked)
    ? items.map(item => ({ ...item, label: tr(item.label) }))
    : items.filter(item => CORE_IDS.has(item.id)).map(item => ({ ...item, label: tr(item.label) }))
  const topFrequentTeams = railTeams.slice(0, 2)
  const pinnedDockItems: UserShortcutPin[] = shortcutPins.items
  const conversationUnreadCount = authenticatedAccountScope !== '' && directory.accountScope === authenticatedAccountScope
    ? directory.badgeCount + computeDelegatedTeamGroupBadgeCount(
      teamDirectory.workspaceFolders,
      new Set(arkmeChatDirectory.getSnapshot().sources.map(arkmeSourceIdentityKey)),
    )
    : 0
  const conversationUnreadLabel = conversationUnreadCount > 99 ? '99+' : String(conversationUnreadCount)
  const navigationItems = visibleCoreItems
  const productVersion = formatProductVersion(pluginManifest.version, currentClientVersionCode())
  const profileHint = `${tr("个人资料")} · ${membershipLabel(membership.state)}\n${membershipDescription(membership.state)}`
  useEffect(() => { navigationHint.hide() }, [navigationHint.hide, memberScope, activeId, isRecording, profileOpen, locked])

  const activate = (id: NavigationItem['id']) => {
    setDocsOpenError('')
    if (locked) {
      if (id === 'conversations') arkmeUi.showHarness()
      else arkmeUi.openWebLoginDialog()
      return
    }
    if (id === 'extensions') {
      arkmeUi.showExtensions()
      return
    }
    if (id === 'docs') {
      void openDocsTarget({}, {
        onError: err => {
          if (err.message.includes('登录') || err.message.includes('login-required')) {
            arkmeUi.openWebLoginDialog()
          } else {
            setDocsOpenError(err.message)
          }
        },
      })
      return
    }
    if (id === 'contacts') arkmeUi.showContacts()
    else if (id === 'calls') arkmeUi.showCalls()
    else if (id === 'recordings') arkmeUi.showRecordings()
    else if (id === 'world') arkmeUi.showWorld()
    else if (id === 'explore') arkmeUi.showExplore('profile')
    else if (id === 'calendar') arkmeUi.showCalendar()
    else if (id === 'arrangements') arkmeUi.showArrangements()
    else arkmeUi.activateConversationsTab()
  }

  return <nav
      data-arkme-owned="product-navigation"
      data-arkme-window-drag-mode={windowDragMode}
      aria-label={tr("Arkme 功能导航").replace('Arkme', brand.name)}
      aria-hidden={hidden ? true : undefined}
      style={{
        ...styles.rail,
        ...(compact ? styles.compactRail : {}),
        ...(hosted ? styles.hostedRail : {}),
        ...(taskExpanded ? styles.taskExpandedRail : {}),
        ...(hidden ? { display: 'none' } : {}),
      }}
    >
      {!compact && <div data-arkme-owned="product-brand"
        style={styles.brand} tabIndex={0} aria-label={`${brand.name} ${productVersion}`}
        aria-describedby={navigationHint.describedBy('brand')}
        onMouseEnter={event => { navigationHint.show(event.currentTarget, 'brand', `${brand.name} ${productVersion}`) }}
        onMouseMove={event => { navigationHint.show(event.currentTarget, 'brand', `${brand.name} ${productVersion}`) }}
        onMouseLeave={navigationHint.hide}
        onFocus={event => { navigationHint.show(event.currentTarget, 'brand', `${brand.name} ${productVersion}`, true) }}
        onBlur={navigationHint.hide}>
        <ArkmeJiwoBrandMark />
        <span data-arkme-plugin-version={pluginManifest.version} style={styles.brandVersion}>{productVersion}</span>
      </div>}
      <div style={{ ...styles.primary,
        ...(compact ? { flexDirection: 'row' as const, margin: 0, padding: 0, overflowY: 'visible' as const } : {}),
      }} data-arkme-home-tour-scroll-container="navigation">
      {navigationItems.map(item => {
        const ItemIcon = item.icon
        const active = item.id === activeId
        if (item.id === 'explore') return <ExploreNavigation key={item.id} active={active} current={ui.mode === 'statistics' ? 'statistics' : ui.exploreModule} locked={locked} compact={compact} style={{...styles.button, ...(compact ? styles.compactButton : {}), ...(active ? styles.activeButton : {})}} />
        const showsUnread = item.id === 'conversations' && conversationUnreadCount > 0
        const showsRecording = item.id === 'recordings' && isRecording
        const showsHarnessPulse = item.id === 'conversations' && !locked && (hasPendingHarnessTask || hasRunningHarnessTask)
        const conversationsCanReturnHome = active && arkmeUi.isEscapableToArkoHome()
        const hint = item.id === 'conversations' && !locked
          ? `${item.label}${conversationsCanReturnHome ? `\n${tr('点击回到 Arko 首页')}` : ` · ${tr('Arko 首页')}`}${showsUnread ? `\n${tr('点击红点或 Shift+Enter 定位下一个未读对话')}` : ''}`
          : item.label
        return <button data-arkme-feedback="neutral"
          key={item.id}
          ref={item.id === 'recordings' ? recordingButtonRef : undefined}
          data-arkme-home-tour-target={item.id}
          data-arkme-hover="button"
          type="button"
          aria-current={active ? 'page' : undefined}
          aria-label={showsRecording ? tr("录音，本机正在录音，点击查看") : showsUnread ? tr("{v0}，{v1} 条未读", { v0: item.label, v1: String(conversationUnreadCount) }) : item.label}
          aria-describedby={showsRecording && recordingHintOpen ? recordingHintId : navigationHint.describedBy(item.id)}
          {...(showsRecording ? { 'data-arkme-navigation-recording': 'local' } : {})}
          {...(showsUnread ? { 'data-arkme-conversation-unread': conversationUnreadCount } : {})}
          style={{
            ...styles.button,
            ...(compact ? styles.compactButton : {}),
            ...(active ? styles.activeButton : {}),
            ...(showsRecording ? recordingBreathStyle : {}),
          }}
          onClick={event => {
            void socialAccessStore.refreshIfStale()
            navigationHint.hide()
            setRecordingHintOpen(false)
            if (item.id === 'conversations' && !locked
              && typeof Element !== 'undefined'
              && event?.target instanceof Element
              && event.target.closest('[data-arkme-unread-indicator]') !== null) {
              arkmeUi.locateNextUnreadConversation()
              return
            }
            activate(item.id)
          }}
          onMouseEnter={event => {
            if (showsRecording) { navigationHint.hide(); setRecordingHintOpen(navigationHint.canHover(event.currentTarget)) }
            else navigationHint.show(event.currentTarget, item.id, hint)
          }}
          onMouseMove={event => {
            if (showsRecording) setRecordingHintOpen(navigationHint.canHover(event.currentTarget))
            else navigationHint.show(event.currentTarget, item.id, hint)
          }}
          onMouseLeave={() => { navigationHint.hide(); setRecordingHintOpen(false) }}
          onFocus={event => {
            if (showsRecording) { navigationHint.hide(); setRecordingHintOpen(navigationHint.takeKeyboardFocus(event.currentTarget)) }
            else navigationHint.show(event.currentTarget, item.id, hint, true)
          }}
          onBlur={() => { navigationHint.hide(); setRecordingHintOpen(false) }}
          title={compact && item.id === 'conversations' && !locked ? tr('点击回到 Arko 首页（Shift+Enter 定位下一条未读）') : undefined}
          aria-keyshortcuts={item.id === 'conversations' && !locked ? 'Shift+Enter' : undefined}
          onKeyDown={event => {
            if (item.id === 'recordings' && event.key === 'Escape') setRecordingHintOpen(false)
            if (item.id === 'conversations' && !locked && event.shiftKey && event.key === 'Enter') {
              event.preventDefault()
              arkmeUi.locateNextUnreadConversation()
            }
          }}
        >
          {showsRecording && <span data-arkme-recording-breath="surface" aria-hidden />}
          <span style={styles.icon}>
            <ItemIcon size={20} weight="regular" aria-hidden />
            {showsRecording && <span data-arkme-recording-indicator data-arkme-recording-breath="dot" aria-hidden style={{
              position: 'absolute', top: -3, right: -5, width: 7, height: 7, borderRadius: '50%', background: theme.danger,
            }} />}
            {showsHarnessPulse && <span
              data-arkme-harness-nav-indicator={hasPendingHarnessTask ? 'pending' : 'running'}
              aria-hidden
              style={{
                position: 'absolute', bottom: -3, left: -5, width: 7, height: 7, borderRadius: '50%',
                background: hasPendingHarnessTask ? '#f57c00' : '#5686fe',
                boxShadow: `0 0 0 2px ${theme.sidebar}`,
              }}
            />}
            {showsUnread && <span
              data-arkme-unread-indicator
              data-arkme-unread-count={conversationUnreadCount}
              title={tr('定位下一个未读对话')}
              style={{ ...styles.unreadIndicator, cursor: 'pointer' }}
            >{conversationUnreadLabel}</span>}
          </span>
          {compact && <span style={styles.label}>{showsRecording ? tr("录音中") : item.label}</span>}
        </button>
      })}
      {!compact && !locked && (
        <button
          ref={moreTriggerRef}
          type="button"
          data-arkme-nav-more="true"
          data-arkme-hover="button"
          aria-label={tr('更多功能')}
          aria-expanded={moreOpen}
          aria-current={!moreOpen && MORE_ITEMS.some(m => m.id === activeId) ? 'page' : undefined}
          style={{
            ...styles.button,
            ...(MORE_ITEMS.some(m => m.id === activeId) ? styles.activeButton : {}),
          }}
          onMouseEnter={e => navigationHint.show(e.currentTarget, 'more', tr('更多功能'))}
          onMouseLeave={navigationHint.hide}
          onClick={() => { navigationHint.hide(); setMoreOpen(v => !v) }}
        >
          <DotsThree size={20} weight="bold" aria-hidden />
        </button>
      )}
      {/* Zone 2: All-member visible primary Team entry (0 teams -> showcase, >=1 -> space + top 1-2 avatars) */}
      <div
        data-arkme-nav-zone="team"
        style={compact
          ? { display: 'flex', alignItems: 'center', gap: 4 }
          : { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, width: '100%', paddingTop: 6, marginTop: 2, borderTop: `1px solid ${theme.borderSoft}` }}
      >
        <button
          type="button"
          data-arkme-nav-team="true"
          data-arkme-hover="button"
          aria-label={railTeams.length > 0 ? tr('团队空间') : tr('团队 — 体验家庭/工作样板')}
          aria-current={activeId === 'team' ? 'page' : undefined}
          style={{
            ...styles.button,
            ...(compact ? styles.compactButton : {}),
            ...(activeId === 'team' ? styles.activeButton : {}),
          }}
          onMouseEnter={e => navigationHint.show(e.currentTarget, 'team', railTeams.length > 0 ? tr('团队空间') : tr('团队（点进体验样板橱窗）'))}
          onMouseLeave={navigationHint.hide}
          onClick={() => {
            navigationHint.hide()
            if (locked) { arkmeUi.openWebLoginDialog(); return }
            arkmeUi.showTeamHub({ tab: railTeams.length > 0 ? 'space' : 'showcase' })
          }}
        >
          <UsersThree size={20} weight={activeId === 'team' ? 'fill' : 'regular'} aria-hidden />
          {compact && <span style={styles.label}>{tr('团队')}</span>}
        </button>
        {!compact && !locked && topFrequentTeams.map(team => {
          const tokens = resolveSceneThemeTokens(team.scene)
          const selectedTeam = ui.mode === 'team-hub' && ui.teamHub?.teamJotmoId === team.jotmoId
          return (
            <button
              key={team.teamRef}
              type="button"
              data-arkme-nav-team-avatar={team.jotmoId}
              aria-label={team.name}
              title={team.name}
              onMouseEnter={e => navigationHint.show(e.currentTarget, `team:${team.jotmoId}`, `${team.name} · ${tokens.label}`)}
              onMouseLeave={navigationHint.hide}
              onClick={() => {
                navigationHint.hide()
                arkmeUi.showTeamHub({ tab: 'space', teamJotmoId: team.jotmoId })
              }}
              style={{
                width: 30,
                height: 30,
                padding: 0,
                borderRadius: 9,
                border: `1.5px solid ${selectedTeam ? tokens.accentHex : tokens.borderHex}`,
                background: tokens.surfaceHex,
                color: tokens.badgeText,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              {Array.from(team.name.trim())[0] ?? '团'}
            </button>
          )
        })}
      </div>
      {/* Zone 3: Personal autonomous shortcut pin dock (768px zero-overflow scrollable) */}
      {!compact && !locked && pinnedDockItems.length > 0 && (
        <div
          data-arkme-nav-zone="pins"
          aria-label={tr('个人快捷钉选')}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 5,
            width: '100%',
            paddingTop: 6,
            marginTop: 2,
            borderTop: `1px solid ${theme.borderSoft}`,
            maxHeight: 220,
            overflowY: 'auto',
            scrollbarWidth: 'none',
          }}
        >
          {pinnedDockItems.map(pin => {
            const isTeamPin = Boolean(pin.team_jotmo_id || pin.team_id)
            const tokens = resolveSceneThemeTokens(pin.team_scene)
            return (
              <button
                key={pin.id}
                type="button"
                data-arkme-nav-pin={pin.id}
                aria-label={pin.team_name ? `${pin.title}（${pin.team_name}）` : pin.title}
                onMouseEnter={e => navigationHint.show(e.currentTarget, `pin:${pin.id}`, `${pin.title}${pin.team_name ? ` · ${pin.team_name}` : ''}\n${tr('右键取消钉选')}`)}
                onMouseLeave={navigationHint.hide}
                onClick={() => { navigationHint.hide(); openShortcutPinTarget(pin, authenticatedAccountScope) }}
                onContextMenu={e => { e.preventDefault(); void removeShortcutPinById(authenticatedAccountScope, pin.id) }}
                style={{
                  position: 'relative',
                  width: 32,
                  height: 32,
                  flexShrink: 0,
                  padding: 0,
                  borderRadius: 9,
                  border: `1px solid ${isTeamPin ? tokens.borderHex : theme.borderSoft}`,
                  background: isTeamPin ? tokens.surfaceHex : theme.layer1,
                  color: isTeamPin ? tokens.badgeText : theme.text,
                  fontSize: 12,
                  fontWeight: 650,
                  cursor: 'pointer',
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                <span>{Array.from(pin.title.trim())[0] ?? '•'}</span>
                {isTeamPin && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute', right: -2, bottom: -2, width: 8, height: 8, borderRadius: '50%',
                      background: tokens.accentHex, boxShadow: `0 0 0 1.5px ${theme.sidebar}`,
                    }}
                  />
                )}
              </button>
            )
          })}
        </div>
      )}
      {moreOpen && !compact && !locked && (() => {
        const morePopoverNode = (
        <div
          ref={morePopoverRef}
          role="dialog"
          aria-label={tr('更多模块')}
          data-arkme-nav-more-popover="true"
          style={{
            position: 'fixed',
            left: 68,
            top: 120,
            zIndex: 10000,
            width: 210,
            padding: 8,
            borderRadius: 12,
            border: `1px solid ${theme.borderSoft}`,
            background: theme.layer1,
            boxShadow: '0 12px 32px rgba(15, 23, 42, 0.16)',
            display: 'grid',
            gap: 3,
          }}
        >
          {MORE_ITEMS.map(item => {
            const ItemIcon = item.icon
            const pinned = isShortcutPinned(authenticatedAccountScope, { kind: 'system_module', target: item.id })
            return (
              <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  data-arkme-home-tour-target={item.id}
                  aria-label={tr(item.label)}
                  aria-current={item.id === activeId ? 'page' : undefined}
                  onClick={() => { setMoreOpen(false); activate(item.id) }}
                  style={{
                    flex: 1, height: 32, padding: '0 8px', borderRadius: 8, border: 0,
                    background: item.id === activeId ? theme.active : 'transparent',
                    color: theme.text, display: 'flex', alignItems: 'center', gap: 8,
                    font: 'inherit', fontSize: 13, cursor: 'pointer', textAlign: 'left',
                  }}
                >
                  <ItemIcon size={17} aria-hidden />
                  <span>{tr(item.label)}</span>
                </button>
                <button
                  type="button"
                  title={pinned ? tr('从左栏取消钉选') : tr('钉回左栏')}
                  aria-label={pinned ? tr('取消钉选 {v0}', { v0: tr(item.label) }) : tr('钉回左栏 {v0}', { v0: tr(item.label) })}
                  onClick={() => {
                    void toggleShortcutPin(authenticatedAccountScope, {
                      kind: 'system_module', title: tr(item.label), target: item.id,
                    })
                  }}
                  style={{
                    width: 26, height: 26, borderRadius: 6, border: 0,
                    background: pinned ? theme.active : 'transparent',
                    color: pinned ? theme.accent : theme.secondary,
                    display: 'grid', placeItems: 'center', cursor: 'pointer',
                  }}
                >
                  <PushPin size={13} weight={pinned ? 'fill' : 'regular'} aria-hidden />
                </button>
              </div>
            )
          })}
        </div>
        )
        return typeof document !== 'undefined' ? createPortal(morePopoverNode, document.body) : morePopoverNode
      })()}
      </div>
      {navigationHint.tooltip}
      {docsOpenError && !hidden && !locked && (
        <div
          role="alert"
          data-arkme-docs-error="true"
          onClick={() => setDocsOpenError('')}
          style={{
            position: 'fixed',
            left: compact ? 84 : 76,
            top: 16,
            zIndex: 9999,
            maxWidth: 300,
            padding: '8px 12px',
            borderRadius: 8,
            background: theme.danger,
            color: theme.onPrimaryAction,
            fontSize: 12,
            lineHeight: 1.4,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.18)',
            cursor: 'pointer',
          }}
        >
          {docsOpenError}
        </div>
      )}
      {isRecording && recordingHintOpen && <ArkmeRecordingNavigationHint anchor={recordingButtonRef} elapsedMillis={recording.elapsedMillis} startedAt={recording.startedAt} id={recordingHintId} />}
      {ui.calendarOpen === true && typeof document !== 'undefined' && createPortal(<ArkmePersonalDayCalendar
        accountScope={authState.auth?.status === 'authenticated' ? `${authState.auth.environment}:${authState.auth.userId}` : undefined}
        initialDate={ui.calendarInitialDate}
        onClose={() => { arkmeUi.hideCalendar() }}
      />, document.body)}
      {!compact && !locked && <div className="arkme-redesign-rail-footer">
        {authState.auth?.status === 'authenticated' && <>
        {profileOpen && typeof document !== 'undefined' && createPortal(<div
          ref={profilePopoverRef}
          className="arkme-redesign-profile-popover"
          data-arkme-notification-blocking-overlay="true"
          role="dialog"
          aria-label={tr("个人菜单")}
        >
          <div className="arkme-profile-identity-row">
            <button type="button" className="arkme-redesign-profile-head" aria-label={tr("我的账户")} onClick={() => { setProfileOpen(false); arkmeUi.openDshSettings('arkme-account') }}>
              <ArkmeUserAvatar {...(profile?.avatarRef ? { avatarRef: profile.avatarRef } : {})} size={40} label={tr("当前用户头像")} />
              <span className="arkme-profile-identity-copy"><strong><span>{profile?.displayName || profile?.nickname || tr("Arkme 用户")}</span><CaretRight size={14} aria-hidden /></strong><small>{profile?.arkmeId ? `@${profile.arkmeId}` : tr('Arkme 账号')}</small></span>
            </button>
            <button type="button" className="arkme-profile-world-entry" onClick={() => { setProfileOpen(false); arkmeUi.showWorld('mine') }}>{tr("我的世界")}<CaretRight size={13} aria-hidden /></button>
          </div>
          <button type="button" className="arkme-member-entry" aria-label={tr("查看会员权益")} onClick={() => { setProfileOpen(false); setMembershipOpenScope(memberScope) }}>
            <span><strong>{membershipLabel(membership.state)}</strong><small>{membershipDescription(membership.state)}</small></span>
            <span>{tr(membership.state.status === 'ready' && membership.state.value.memberType === 0 ? '升级会员' : '查看权益')} ›</span>
          </button>
          {memberScope && <ArkmeAccountUsage key={memberScope} accountScope={memberScope} onOpenDetails={() => { setProfileOpen(false); arkmeUi.openDshSettings('arkme-usage') }} />}
          <div className="arkme-redesign-profile-menu">
            <IdentityCopyLinkButton target={{ kind: 'self' }} label="复制我的链接" style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', border: 0, background: 'transparent', padding: '10px 12px', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 13 }} />
            {memberScope && (
              <LoginDeviceEntry
                key={memberScope}
                accountScope={memberScope}
                onOpen={() => {
                  setProfileOpen(false)
                  arkmeUi.openMiniApp({
                    systemSlug: 'account-devices',
                    launchSource: 'avatar_menu',
                    launchParams: { tab: 'devices', entry: 'settings' },
                    accountKey: memberScope,
                  })
                }}
              />
            )}
            {lockAvailable && <button data-arkme-feedback="neutral" type="button" disabled={lockBusy} onClick={() => { void lockCurrentDevice() }}><ArkmeDeviceLockIcon size={19} /><span><strong>{tr('锁定')}</strong></span><CaretRight size={15} /></button>}
            {lockError && <p role="alert" style={{ color: theme.danger, fontSize: 12, margin: '4px 12px' }}>{lockError}</p>}
            <button data-arkme-feedback="neutral" type="button" onClick={() => { setProfileOpen(false); arkmeUi.openDshSettings('arkme-data') }}><Database size={19} /><span><strong>{tr("数据管理")}</strong></span><CaretRight size={15} /></button>
            <button data-arkme-feedback="neutral" type="button" onClick={() => { setProfileOpen(false); arkmeUi.openDshSettings() }}><GearSix size={19} /><span><strong>{tr("设置")}</strong></span><CaretRight size={15} /></button>
          </div>
        </div>, document.body)}
        {hasPendingDesktopUpdate(appUpdate) && <button
          type="button"
          aria-label={tr('版本更新')}
          aria-describedby={navigationHint.describedBy('app-update')}
          onMouseEnter={event => { navigationHint.show(event.currentTarget, 'app-update', tr('版本更新')) }}
          onMouseMove={event => { navigationHint.show(event.currentTarget, 'app-update', tr('版本更新')) }}
          onMouseLeave={navigationHint.hide}
          onFocus={event => { navigationHint.show(event.currentTarget, 'app-update', tr('版本更新'), true) }}
          onBlur={navigationHint.hide}
          onClick={() => { navigationHint.hide(); setProfileOpen(false); void arkmeAppUpdateStore.open() }}
        >
          <span style={styles.icon}>
            <DownloadSimple size={20} weight="regular" aria-hidden />
            <span aria-hidden style={{ position: 'absolute', top: -3, right: -5, width: 6, height: 6, borderRadius: '50%', background: theme.danger }} />
          </span>
        </button>}
        <button ref={profileTriggerRef} type="button" className={`arkme-redesign-profile${profileOpen ? ' is-active' : ''}`} aria-label={tr("个人资料")}
          aria-describedby={navigationHint.describedBy('profile')}
          onMouseEnter={event => { if (!profileOpen) navigationHint.show(event.currentTarget, 'profile', profileHint) }}
          onMouseMove={event => { if (!profileOpen) navigationHint.show(event.currentTarget, 'profile', profileHint) }}
          onMouseLeave={navigationHint.hide}
          onFocus={event => { if (!profileOpen) navigationHint.show(event.currentTarget, 'profile', profileHint, true) }}
          onBlur={navigationHint.hide}
          onClick={() => { navigationHint.hide(); setProfileOpen(value => !value) }}>
          <span className="arkme-member-label" data-tier={membership.state.status === 'ready' ? membership.state.value.memberType : undefined}>{membershipLabel(membership.state)}</span>
          <ArkmeUserAvatar {...(profile?.avatarRef ? { avatarRef: profile.avatarRef } : {})} size={ARKME_PROFILE_AVATAR_SIZE} label={tr("当前用户头像")} />
        </button>
        {memberScope && memberUserId !== undefined && membershipOpenScope === memberScope && <ArkmeMembershipDialog key={memberScope} userId={memberUserId} state={membership.state} onRefresh={membership.refresh} returnFocusRef={profileTriggerRef} onClose={() => { setMembershipOpenScope(undefined) }} />}
        </>}
      </div>}
    </nav>
}
